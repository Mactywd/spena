import uuid
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from fastapi.responses import JSONResponse
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_session, is_missing_reference, is_unique_violation
from app.core.security import require_session
from app.db.models.meal import Meal
from app.db.models.recipe import Recipe
from app.domain.meals import MealSlot
from app.domain.recipe_changes import snapshot_from_json
from app.domain.quantities import (
    ANCHOR_AMOUNT_CEILING,
    decimal_text,
    render_quantity,
    scale_quantity,
    with_gradation,
    with_qb_tail,
)
from app.domain.rules import (
    Availability,
    IngredientRole,
    is_cookable,
    is_satisfied,
    main_department,
    missing_count,
)
from app.api.llm_refusal import llm_refusal
from app.api.refusals import meal_refusal_response
from app.repositories.meals import get_meal, meal_of_recipe
from app.repositories.pantry import availability_map
from app.repositories.imports import adopt_import_page, owned_by_import
from app.repositories.recipes import (
    NonFoodInRecipe,
    VariantCopy,
    create_recipe,
    get_recipe,
    recipe_categories,
    recipe_origin,
    variant_copy,
    write_recipe_ingredients,
)
from app.schemas.ai import DraftIngredientOut, DraftOut, DraftRequest
from app.schemas.recipe import (
    AnchorOut,
    RecipeCreate,
    RecipeFields,
    RecipeIngredientOut,
    RecipeOriginOut,
    RecipeOut,
    RecipeReplace,
    RecipeSummaryOut,
    RecipeUpdate,
    SearchModeOut,
)
from app.schemas.meal import MealRefOut
from app.services.ai_recipes import RecipeDraft, draft_recipe, draft_variant
from app.services.embeddings import get_embedding_provider
from app.services.llm import LlmUnavailable
from app.domain.recipe_changes import recipe_version
from app.services.meal_recipes import (
    MEAL_GONE_MESSAGE,
    UNSET,
    DraftLine,
    MealRecipeDraft,
    RecipeWriteRefused,
    WriteRefusalCode,
    finish_replacement,
    recipe_snapshot,
    untouched_ai_change,
    write_meal_recipe,
)
from app.services.meals import (
    HAS_RECIPE_MESSAGE,
    MealRefusal,
    MealRefusalCode,
    check_can_take_recipe,
    link_recipe,
    lock_meal_of_recipe,
    refuse_if_no_recipe_here,
)
from app.services.recipe_writing import RepeatedIngredient, embedding_for, resolve_lines
from app.services.recipe_search import search_recipes, semantic_search_usable
from app.services.rescale import (
    AnchorRefused,
    anchor_unit,
    is_anchorable,
    resolve_anchor,
    unit_forms,
)

router = APIRouter(
    prefix="/api/v1/recipes", tags=["recipes"], dependencies=[Depends(require_session)]
)

RECIPE_ARCHIVED = "Questa ricetta è stata eliminata: ripristinala prima di modificarla."
# il 409 del `PUT` su una ricetta eliminata a modulo aperto: il modulo offre «Ripristina e
# salva la mia»
RECIPE_ARCHIVED_CODE = "recipe_archived"
# il 404 del `POST` su un pasto che non c'è più: il modulo offre «Salva nel ricettario»
MEAL_GONE_CODE = "meal_gone"
NOT_A_MEAL_RECIPE = (
    "Questa ricetta non è di un pasto: per toglierla dal ricettario eliminala."
)

MEAL_RECIPE_KEPT = "È la ricetta di un pasto: si elimina insieme al pasto."

# Il 409 di un `PUT` partito da una versione vecchia: il modulo lo riconosce dal codice e
# offre le sue due strade, «Salva comunque la mia» e «Ricarica la ricetta»
RECIPE_CHANGED_CODE = "recipe_changed"
# una frase sola, chiunque l'abbia cambiata: Claude o un altro telefono (2026-11-23)
RECIPE_CHANGED = "La ricetta è cambiata mentre la correggevi."

def _version_of(recipe: Recipe) -> str:
    """La versione che il dettaglio manda al modulo e che il `PUT` confronta."""
    return recipe_version(recipe_snapshot(recipe), cost=recipe.cost, category=recipe.category)


# R2: le due regole dei parametri del dettaglio. Il frontend non le viola mai, quindi
# non sono frasi a video: dicono il contratto a chi chiama la rotta a mano
ANCHOR_NEEDS_AMOUNT = "La dose di un ingrediente vuole `anchor` e `amount` insieme."
ONE_SCALE_AT_A_TIME = (
    "Un modo alla volta: le porzioni (`servings`) oppure la dose di un ingrediente "
    "(`anchor` con `amount`)."
)


async def _to_out(
    session: AsyncSession,
    recipe: Recipe,
    servings: int | None = None,
    anchor: tuple[uuid.UUID, Decimal] | None = None,
) -> RecipeOut:
    ingredient_ids = [ri.ingredient_id for ri in recipe.ingredients]
    availability = await availability_map(session, ingredient_ids)

    # Il fattore sta qui e non nel client: la pluralizzazione e l'aritmetica sono
    # logica di dominio, ed è la riga di CLAUDE.md che tiene in piedi la porta a
    # Capacitor. In TypeScript vorrebbe dire spedire il registro delle unità al
    # client e tenere le stesse regole in due lingue.
    factor: Decimal | None = None
    # R2, secondo modo: una dose fissata su una riga. `resolve_anchor` solleva
    # `AnchorRefused` oltre le 50 volte (la rotta ne fa un 422 con la frase); un'ancora
    # che la ricetta non ha più si ignora, come `servings` su una ricetta senza porzioni
    resolved = resolve_anchor(recipe, *anchor) if anchor is not None else None
    if resolved is not None:
        factor = resolved.factor
    # `is not None` e non la verità: che `servings=0` non arrivi mai qui lo garantisce
    # `Query(ge=1)` in fondo a questo file, e una condizione che dipende da un
    # validatore scritto altrove smette di valere il giorno in cui quello cambia
    elif servings is not None and recipe.servings is not None:
        factor = Decimal(servings) / Decimal(recipe.servings)
    if factor == 1:
        factor = None  # chiedere quel che la ricetta dice già è come non chiedere niente

    lines: list[RecipeIngredientOut] = []
    requirements: list[tuple[IngredientRole, Availability]] = []
    missing_names: list[str] = []
    # Il conto della copertura si fa sulle righe che una dose ce l'hanno. «aglio» e
    # «basilico» senza `quantity_text` non sono dosi che non si riscalano: sono righe
    # senza dose, e contarle farebbe leggere «4 dosi su 12 non si riscalano» a chi di
    # dosi non riuscite ne ha due. La spec §5.4 promette la stessa onestà dei
    # nutrienti mancanti, e gonfiare il numero è il modo opposto di mancarla.
    # Il denominatore lo manda il server: qui si sa quali righe hanno una dose, nel
    # client si sa solo quante righe ci sono.
    dose_lines = 0
    unscalable = 0
    for ri in recipe.ingredients:
        have = availability.get(ri.ingredient_id, Availability.MISSING)
        role = IngredientRole(ri.role)
        requirements.append((role, have))
        if not is_satisfied(role, have):
            missing_names.append(ri.ingredient.display_name)
        if ri.quantity_text is not None:
            dose_lines += 1
        if factor is not None and ri.quantity_value is not None:
            # la riga dell'ancora dice la dose scritta, non il suo ricalcolo: chi
            # ha scritto 150 deve leggere 150, anche quando 150 / 400 × 400 non torna esatto
            value = (
                resolved.amount
                if resolved is not None and ri is resolved.line
                else scale_quantity(ri.quantity_value, factor)
            )
            # «50 g + q.b.» riscalata è «100 g + q.b.»: il q.b. resta scritto accanto,
            # anche sulla riga dell'ancora
            display = with_gradation(
                with_qb_tail(render_quantity(value, unit_forms(ri)), ri.quantity_text),
                ri.quantity_text,
            )
            scaled = True
        else:
            display = ri.quantity_text
            scaled = False
            if factor is not None and ri.quantity_text is not None:
                unscalable += 1
        lines.append(
            RecipeIngredientOut(
                ingredient_id=ri.ingredient_id,
                ingredient_name=ri.ingredient.name,
                role=role,
                quantity_text=ri.quantity_text,
                note=ri.note,
                availability=have,
                satisfied=is_satisfied(role, have),
                quantity_display=display,
                quantity_scaled=scaled,
                anchorable=is_anchorable(ri),
                anchor_unit=anchor_unit(ri) if is_anchorable(ri) else None,
            )
        )
    # il conteggio e il verdetto arrivano da app/domain/rules.py, non da un `sum`
    # qui: ricalcolarli in linea fa sì che il test a tabella difenda una copia che
    # non gira, ed è la metà aggregata della regola del capitolo 7 della spec
    origin = await recipe_origin(session, recipe)
    meal = await meal_of_recipe(session, recipe.id)
    return RecipeOut(
        id=recipe.id, title=recipe.title, description=recipe.description,
        instructions=recipe.instructions, servings=recipe.servings, source=recipe.source,
        source_ref=recipe.source_ref, ingredients=lines,
        missing=missing_count(requirements), cookable=is_cookable(requirements),
        missing_names=sorted(missing_names),
        main_department=main_department(
            (IngredientRole(ri.role), ri.ingredient.category) for ri in recipe.ingredients
        ),
        image_url=recipe.image_url, prep_minutes=recipe.prep_minutes,
        cook_minutes=recipe.cook_minutes, category=recipe.category, cost=recipe.cost,
        scaled_to=servings if factor is not None and resolved is None else None,
        unscalable_lines=unscalable, dose_lines=dose_lines,
        anchor=(
            AnchorOut(
                ingredient_id=resolved.line.ingredient_id,
                amount=decimal_text(resolved.amount),
                equivalent_servings=(
                    float(resolved.equivalent_servings)
                    if resolved.equivalent_servings is not None
                    else None
                ),
            )
            if resolved is not None
            else None
        ),
        archived_at=recipe.archived_at,
        owned_by_import=await owned_by_import(session, recipe.id),
        derived_from=(
            RecipeOriginOut(id=origin.id, title=origin.title, archived=origin.archived)
            if origin is not None
            else None
        ),
        in_book=recipe.in_book,
        version=_version_of(recipe),
        meal=(
            None
            if meal is None
            else MealRefOut(
                id=meal.id, day=meal.day, slot=MealSlot(meal.slot), dish=meal.dish,
                recipe_id=meal.recipe_id,
            )
        ),
    )


@router.get("/search", response_model=list[RecipeSummaryOut])
async def search(
    response: Response,
    q: str | None = None,
    # quante cose si è disposti a comprare; assente vuol dire «tutto il ricettario»
    max_missing: int | None = Query(default=None, ge=0),
    # Sinonimo di `max_missing=0`, e non un residuo da togliere alla prossima
    # occasione. Il service worker della PWA può servire per giorni una copia vecchia
    # dello schermo, che manda ancora questo parametro: ignorarlo significherebbe
    # mostrarle il ricettario intero sotto l'etichetta di un filtro che sembra acceso
    # — lo stesso guasto silenzioso che il commento su `ingredient_id` qui sotto
    # esiste per evitare.
    only_cookable: bool = False,
    category: str | None = None,
    # ripetibile: `?ingredient_id=a&ingredient_id=b` vuol dire «che li contenga
    # tutti e due». Il nome resta al singolare — è il nome di ogni ripetizione, non
    # dell'insieme — e questo ha un secondo effetto utile: una copia vecchia del
    # frontend, servita dal service worker dalla sua cache, manda ancora un solo
    # `ingredient_id` e continua a filtrare bene, invece di vedersi ignorare il
    # parametro e mostrare il ricettario intero sotto l'etichetta di un filtro acceso.
    ingredient_id: list[uuid.UUID] = Query(default=[]),
    limit: int = Query(default=30, le=100),
    # «Mostra altre» nel ricettario (R4). Una lista resta una lista: un frontend
    # vecchio non manda `offset` e vede la prima pagina, come prima.
    offset: int = Query(default=0, ge=0),
    session: AsyncSession = Depends(get_session),
) -> list[RecipeSummaryOut]:
    # esplicito batte sinonimo: se arrivano entrambi vince quello che la persona ha scelto
    budget = max_missing if max_missing is not None else (0 if only_cookable else None)
    page = await search_recipes(
        session,
        q,
        # per nome, non per posizione: il terzo argomento posizionale era un `bool` e
        # adesso è un `int | None`, e in Python `True == 1` — un `only_cookable`
        # rimasto posizionale diventerebbe in silenzio «al massimo un mancante»
        max_missing=budget,
        limit=limit,
        category=category,
        ingredient_ids=ingredient_id,
        offset=offset,
    )
    # Quante ricette rispondono a questa domanda, prima del limite (T3 Consegna 4). In
    # un'intestazione e non nel corpo: il corpo resta una lista, e una copia vecchia del
    # frontend servita dal service worker continua a leggerla com'era.
    response.headers["X-Total-Count"] = str(page.total)
    if page.total_is_lower_bound:
        # La piscina dei candidati era piena: il numero qui sopra è quanto si è
        # visto, non quante ricette rispondono davvero (R-A, sesta lezione di
        # CLAUDE.md). Il client la legge per dire «almeno N» invece di «N».
        response.headers["X-Total-Count-Lower-Bound"] = "1"
    return [
        RecipeSummaryOut(
            id=r.recipe.id, title=r.recipe.title, description=r.recipe.description,
            source=r.recipe.source, missing=r.missing, cookable=r.cookable,
            missing_names=r.missing_names,
            main_department=r.main_department,
            image_url=r.recipe.image_url, prep_minutes=r.recipe.prep_minutes,
            cook_minutes=r.recipe.cook_minutes, category=r.recipe.category,
            cost=r.recipe.cost,
            archived_at=r.recipe.archived_at,
        )
        for r in page.results
    ]


@router.get("/search-mode", response_model=SearchModeOut)
async def search_mode(session: AsyncSession = Depends(get_session)) -> SearchModeOut:
    """Dichiarata prima di `/{recipe_id}`, altrimenti la rotta col parametro la mangia.

    La sessione serve dalla terza condizione di `semantic_search_usable`: la risposta
    parla anche del ricettario, non solo del fornitore di vettori.
    """
    return SearchModeOut(semantic=await semantic_search_usable(session))


@router.get("/categories", response_model=list[str])
async def categories(session: AsyncSession = Depends(get_session)) -> list[str]:
    """Le categorie presenti nel ricettario, per il filtro (vedi `recipe_categories`)."""
    return await recipe_categories(session)


@router.get("/{recipe_id}", response_model=RecipeOut)
async def detail(
    recipe_id: uuid.UUID,
    servings: int | None = Query(default=None, ge=1, le=50),
    # R2, secondo modo: la riga (per ingrediente) e la dose scritta, col punto. Tre
    # decimali come la colonna `quantity_value`
    anchor: uuid.UUID | None = Query(default=None),
    amount: Decimal | None = Query(
        default=None, gt=0, lt=ANCHOR_AMOUNT_CEILING, decimal_places=3
    ),
    session: AsyncSession = Depends(get_session),
) -> RecipeOut:
    if (anchor is None) != (amount is None):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, ANCHOR_NEEDS_AMOUNT)
    if anchor is not None and servings is not None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, ONE_SCALE_AT_A_TIME)
    recipe = await get_recipe(session, recipe_id)
    if recipe is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "ricetta inesistente")
    try:
        return await _to_out(
            session,
            recipe,
            servings=servings,
            anchor=(anchor, amount) if anchor is not None and amount is not None else None,
        )
    except AnchorRefused as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, exc.sentence) from exc


@router.patch("/{recipe_id}", response_model=RecipeOut)
async def update(
    recipe_id: uuid.UUID, payload: RecipeUpdate, session: AsyncSession = Depends(get_session)
) -> RecipeOut:
    """Cambia quel che `RecipeUpdate` dichiara, e solo i campi mandati davvero.

    `archived` elimina e ripristina (R10 §5). Eliminare prende in carico la pagina
    d'import, come il primo salvataggio di una modifica; ripristinare no, e la pagina
    resta `adopted`. Il costo di una ricetta eliminata non si cambia, come il resto: il
    409 lo dice prima di toccare qualunque cosa.
    """
    recipe = await get_recipe(session, recipe_id)
    if recipe is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "ricetta inesistente")
    # Il pasto per primo, come `delete_meal` (F-R6): chi elimina il pasto e chi cambia la
    # ricetta si mettono in fila, e i controlli sotto leggono pasto e ricetta dopo l'attesa
    meal = await lock_meal_of_recipe(session, recipe)
    archived_after = (
        recipe.archived_at is not None if payload.archived is None else payload.archived
    )
    if "cost" in payload.model_fields_set and archived_after:
        raise HTTPException(status.HTTP_409_CONFLICT, RECIPE_ARCHIVED)
    # «Salva» e «Togli dal ricettario» si decidono prima di scrivere qualunque cosa
    in_book_change = payload.in_book
    if in_book_change is not None:
        if archived_after:
            raise HTTPException(status.HTTP_409_CONFLICT, RECIPE_ARCHIVED)
        if not in_book_change and meal is None:
            raise HTTPException(status.HTTP_409_CONFLICT, NOT_A_MEAL_RECIPE)
    # «Elimina» su una ricetta che ha un pasto (decisione di Mattia del 2026-11-21): resta
    # l'invariante «una ricetta viva fuori dal ricettario ha sempre un pasto». Nel
    # ricettario la toglie dal ricettario e il pasto la tiene; fuori, si elimina col pasto.
    takes_out_of_book = False
    if payload.archived is True and recipe.archived_at is None:
        if meal is not None:
            if not recipe.in_book:
                raise HTTPException(status.HTTP_409_CONFLICT, MEAL_RECIPE_KEPT)
            takes_out_of_book = True
    if takes_out_of_book:
        recipe.in_book = False
    elif payload.archived is True:
        # la prima data resta: eliminare due volte non sposta l'eliminazione
        if recipe.archived_at is None:
            recipe.archived_at = datetime.now(UTC)
        await adopt_import_page(session, recipe.id)
    elif payload.archived is False:
        # decisione 18: una ricetta viva fuori dal ricettario ha sempre un pasto; se il
        # pasto non c'è più (eliminato), ripristinarla la rimette nel ricettario
        if (
            recipe.archived_at is not None
            and not recipe.in_book
            and meal is None
        ):
            recipe.in_book = True
        recipe.archived_at = None
    if in_book_change is not None:
        recipe.in_book = in_book_change
    if "cost" in payload.model_fields_set:
        recipe.cost = payload.cost
    await session.commit()
    return await _to_out(session, recipe)


def _apply_times_and_image(recipe: Recipe, payload: RecipeFields) -> None:
    """Tempi e foto dal modulo: un tempo si scrive solo se arriva (anche `null`);
    `remove_image` vero toglie la foto; il resto resta com'è."""
    for campo in ("prep_minutes", "cook_minutes"):
        if campo in payload.model_fields_set:
            setattr(recipe, campo, getattr(payload, campo))
    if payload.remove_image:
        recipe.image_url = None


@router.put("/{recipe_id}", response_model=RecipeOut)
async def replace(
    recipe_id: uuid.UUID, payload: RecipeReplace, session: AsyncSession = Depends(get_session)
) -> RecipeOut | JSONResponse:
    """La ricetta intera, righe comprese (R10 §5).

    Le righe passano dalla stessa strada della creazione: stessi nomi risolti
    (`resolve_lines`), stesso imbuto e stesse quantità (`write_recipe_ingredients`),
    stessi errori (`_writing_recipe`). Se la ricetta viene dall'import e la sua pagina è
    ancora `imported`, passa ad `adopted` in questa transazione: da qui l'import non la
    rifà più.

    Con `expected_version` scrive solo se la ricetta, letta col pasto bloccato, ha ancora
    quella versione; altrimenti 409 `recipe_changed`, senza scrivere niente.
    """
    recipe = await get_recipe(session, recipe_id)
    if recipe is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "ricetta inesistente")
    await _check_category(session, payload.category, current=recipe.category)
    # il vettore nasce da titolo e descrizione: solo se cambiano va rifatto, e senza
    # modello va a NULL — un vettore del testo vecchio mentirebbe sulla ricetta nuova.
    # Si calcola qui, prima del lucchetto: nessuna chiamata di rete col pasto bloccato.
    # Se il testo non cambia, il vettore di adesso è già quello del testo del modulo, e
    # si tiene da parte: la chat può riscrivere il titolo mentre si aspetta il pasto
    new_text = (payload.title, payload.description) != (recipe.title, recipe.description)
    embedding = await embedding_for(
        payload.title, payload.description, provider=get_embedding_provider()
    ) if new_text else recipe.embedding
    # Il pasto per primo, come `delete_meal` e la chat (F-R6): chi scrive col pasto bloccato
    # si mette in fila, e i controlli sotto leggono la ricetta com'è dopo l'attesa
    meal = await lock_meal_of_recipe(session, recipe)
    if recipe.archived_at is not None:
        await session.rollback()  # libera il pasto subito
        return JSONResponse(
            status_code=status.HTTP_409_CONFLICT,
            content={"code": RECIPE_ARCHIVED_CODE, "detail": RECIPE_ARCHIVED},
        )
    # La versione la decide il server: il modulo rimanda quella del dettaglio da cui è
    # partito, e se la ricetta intanto è cambiata non si scrive niente
    if (
        payload.expected_version is not None
        and payload.expected_version != _version_of(recipe)
    ):
        await session.rollback()  # libera il pasto subito
        return JSONResponse(
            status_code=status.HTTP_409_CONFLICT,
            content={
                "code": RECIPE_CHANGED_CODE,
                "detail": RECIPE_CHANGED,
            },
        )
    async with _writing_recipe(session):
        await write_recipe_ingredients(
            session, recipe, await resolve_lines(session, payload.ingredients)
        )
        # il confronto si rifà sulla ricetta riletta: è col suo testo che il vettore va d'accordo
        if (payload.title, payload.description) != (recipe.title, recipe.description):
            recipe.embedding = embedding
        recipe.title = payload.title
        recipe.description = payload.description
        recipe.category = payload.category
        recipe.instructions = payload.instructions
        recipe.servings = payload.servings
        recipe.cost = payload.cost
        _apply_times_and_image(recipe, payload)
        await adopt_import_page(session, recipe.id)
        await session.commit()
    # Le righe appena scritte non hanno l'ingrediente caricato: si rilegge la ricetta
    # intera invece di scoprirlo con un caricamento pigro, che in una sessione async è un
    # MissingGreenlet.
    session.expire(recipe)
    stored = await get_recipe(session, recipe_id)
    return await _to_out(session, stored)


async def _check_category(
    session: AsyncSession, category: str | None, *, current: str | None = None
) -> None:
    """Una categoria che il ricettario ha già, o nessuna (R10, deviazione 3).

    `current` è quella che la ricetta ha già: tenerla non si rifiuta mai.
    """
    if category is None or category == current:
        return
    if category not in await recipe_categories(session):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f"«{category}» non è una categoria del ricettario: scegline una dall'elenco, "
            "o nessuna.",
        )


def _non_food_message(display_name: str) -> str:
    return (
        f"«{display_name}» non è un alimento: una ricetta non può averlo fra gli "
        "ingredienti. Toglilo dalla riga, poi salva."
    )


def _repeated_named_message(display_name: str) -> str:
    return (
        f"Due righe puntano allo stesso ingrediente, «{display_name}»: togline una, poi salva."
    )


# Le frasi si mostrano così come sono: il modulo fa vedere il `detail` di un rifiuto 4xx
# (Task 9), quindi dicono il passo dopo invece del solo guasto.
MISSING_INGREDIENT_MESSAGE = (
    "Un ingrediente agganciato è inesistente, forse unito a un altro: togli quella riga e "
    "aggiungilo di nuovo, poi salva."
)
REPEATED_MESSAGE = "Due righe puntano allo stesso ingrediente: togline una, poi salva."


@asynccontextmanager
async def _writing_recipe(session: AsyncSession):
    """Gli errori di una scrittura di ricetta, uguali per la creazione e la modifica."""
    try:
        yield
    except NonFoodInRecipe as exc:
        await session.rollback()
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, _non_food_message(exc.display_name)
        ) from exc
    except RepeatedIngredient as exc:
        # un ingrediente creato da una riga precedente se ne va con la ricetta
        await session.rollback()
        raise HTTPException(
            status.HTTP_409_CONFLICT, _repeated_named_message(exc.display_name)
        ) from exc
    except IntegrityError as exc:
        await session.rollback()
        if is_missing_reference(exc):
            raise HTTPException(status.HTTP_404_NOT_FOUND, MISSING_INGREDIENT_MESSAGE) from exc
        # solo un duplicato è un "ripetuto": qualunque altra violazione è un difetto
        # nostro e deve restare visibile come 500, come in shopping.py e pantry.py
        if not is_unique_violation(exc):
            raise
        raise HTTPException(status.HTTP_409_CONFLICT, REPEATED_MESSAGE) from exc


@router.post("", response_model=RecipeOut, status_code=status.HTTP_201_CREATED)
async def create(
    payload: RecipeCreate, session: AsyncSession = Depends(get_session)
) -> RecipeOut:
    # il pasto si cerca e si controlla prima di scrivere: un rifiuto non lascia ricette
    meal = None
    if payload.meal_id is not None:
        meal = await get_meal(session, payload.meal_id)
        if meal is None:
            return JSONResponse(
                status_code=status.HTTP_404_NOT_FOUND,
                content={"code": MEAL_GONE_CODE, "detail": MEAL_GONE_MESSAGE},
            )
        if meal.recipe_id is not None:
            return await _replace_untouched_ai_recipe(session, meal, payload)
        try:
            check_can_take_recipe(meal)
        except MealRefusal as exc:
            return meal_refusal_response(exc)
    await _check_category(session, payload.category)
    embedding = await embedding_for(
        payload.title, payload.description, provider=get_embedding_provider()
    )
    # R8: un'originale che nel frattempo non c'è più (l'import l'ha rifatta mentre si
    # correggeva la variante) non ferma il salvataggio: la variante nasce senza legame.
    # Rifiutarla butterebbe il lavoro, e dal modulo il legame non si toglie — sarebbe un
    # vicolo cieco. Un'originale eliminata c'è ancora, e tiene il legame.
    # La variante parte con la foto e i tempi dell'originale (Mattia, 2026-10-13: «Sì,
    # copiali»), li copia qui il server. Decisione 3 (2026-11-23): un tempo che il modulo
    # manda vince su quello copiato (lo propone l'AI, lo corregge Mattia). Decisione 2: la
    # foto non si sceglie, si toglie soltanto, con `remove_image`.
    derived_from_id, copied = None, VariantCopy()
    if payload.derived_from_id is not None:
        found = await variant_copy(session, payload.derived_from_id)
        if found is not None:
            derived_from_id, copied = payload.derived_from_id, found
    async with _writing_recipe(session):
        recipe = await create_recipe(
            session, title=payload.title, description=payload.description,
            instructions=payload.instructions, servings=payload.servings,
            source=payload.source, source_ref=payload.source_ref,
            ingredients=await resolve_lines(session, payload.ingredients),
            embedding=embedding,
            cost=payload.cost,
            category=payload.category,
            derived_from_id=derived_from_id,
            image_url=None if payload.remove_image else copied.image_url,
            prep_minutes=(
                payload.prep_minutes if "prep_minutes" in payload.model_fields_set
                else copied.prep_minutes
            ),
            cook_minutes=(
                payload.cook_minutes if "cook_minutes" in payload.model_fields_set
                else copied.cook_minutes
            ),
            in_book=meal is None,
        )
        if meal is not None:
            try:
                # col pasto bloccato: se intanto la coda o un'altra scheda gli ha dato una
                # ricetta, si rifiuta, e la ricetta appena creata se ne va col rollback
                await link_recipe(session, meal, recipe)
            except MealRefusal as exc:
                response = meal_refusal_response(exc)
                await session.rollback()
                return response
        await session.commit()
    stored = await get_recipe(session, recipe.id)
    return await _to_out(session, stored)


REPLACED_SUMMARY = "Scritta a mano al posto di quella di Claude"


def _has_recipe() -> JSONResponse:
    return meal_refusal_response(MealRefusal(MealRefusalCode.HAS_RECIPE, HAS_RECIPE_MESSAGE))


async def _replace_untouched_ai_recipe(
    session: AsyncSession, meal: Meal, payload: RecipeCreate
) -> RecipeOut | JSONResponse:
    """«Scrivi la ricetta» su un pasto che ha già quella di Claude (decisione 1 di Mattia,
    2026-11-22): vince la ricetta a mano, se quella di Claude non è stata toccata.

    Si riscrive la ricetta di Claude al suo posto, da `write_meal_recipe` (decisione 3): il
    lucchetto, il SAVEPOINT, l'imbuto delle righe e il `RecipeChange` per «Annulla» sono i
    suoi. Una ricetta toccata, o che cambia fra la lettura e la scrittura (`expected`),
    resta il 409 `has_recipe` di oggi, e il modulo offre le sue due strade.
    """
    # il rifiuto di oggi, prima di ogni sostituzione: un avanzo, un fuori casa, una bozza
    try:
        refuse_if_no_recipe_here(meal)
    except MealRefusal as exc:
        return meal_refusal_response(exc)
    change = await untouched_ai_change(session, meal)
    if change is None:
        return _has_recipe()
    await _check_category(session, payload.category)
    draft = MealRecipeDraft(
        title=payload.title,
        description=payload.description,
        instructions=payload.instructions,
        servings=payload.servings,
        lines=tuple(
            DraftLine(
                ingredient_id=line.ingredient_id, name=line.name, category=line.category,
                role=line.role, quantity_text=line.quantity_text, note=line.note,
            )
            for line in payload.ingredients
        ),
        summary=REPLACED_SUMMARY,
        dish=None,
        sides=UNSET,
    )
    try:
        async with _writing_recipe(session):
            replaced = await write_meal_recipe(
                session, meal, draft, expected=snapshot_from_json(change.after)
            )
    except MealRefusal as exc:
        # il pasto è diventato un avanzo, un fuori casa o una bozza intanto
        response = meal_refusal_response(exc)
        await session.rollback()
        return response
    except RecipeWriteRefused as exc:
        await session.rollback()
        # le frasi sono quelle del modulo, non quelle per Claude
        match exc.code:
            case WriteRefusalCode.NON_FOOD:
                raise HTTPException(
                    status.HTTP_422_UNPROCESSABLE_CONTENT,
                    _non_food_message(exc.subject or ""),
                ) from exc
            case WriteRefusalCode.REPEATED:
                raise HTTPException(
                    status.HTTP_409_CONFLICT, _repeated_named_message(exc.subject or "")
                ) from exc
            case WriteRefusalCode.INGREDIENT_MISSING:
                raise HTTPException(
                    status.HTTP_404_NOT_FOUND, MISSING_INGREDIENT_MESSAGE
                ) from exc
            case WriteRefusalCode.MEAL_GONE:
                return JSONResponse(
                    status_code=status.HTTP_404_NOT_FOUND,
                    content={"code": MEAL_GONE_CODE, "detail": MEAL_GONE_MESSAGE},
                )
            case _:
                # `stale` compreso: la ricetta di Claude è cambiata a metà, non è più
                # quella intatta
                return _has_recipe()
    undo_change_id, recipe_id = replaced.id, replaced.recipe_id

    def apply_form(recipe: Recipe) -> None:
        recipe.category = payload.category
        recipe.cost = payload.cost
        _apply_times_and_image(recipe, payload)

    # reparto, costo, tempi e foto stanno fuori dall'istantanea: `finish_replacement` li
    # salva in `replaced.outside`, e «Annulla» li rimette (decisione 8 del piano 2026-12-14).
    # Toglie anche gli ingredienti di Claude che nient'altro usa (decisione 1), col pasto
    # ancora bloccato da `write_meal_recipe`
    await finish_replacement(
        session, change=replaced, ai_change=change, apply_form=apply_form
    )
    recipe = await get_recipe(session, recipe_id)
    assert recipe is not None
    await session.commit()
    session.expire(recipe)
    stored = await get_recipe(session, recipe_id)
    out = await _to_out(session, stored)
    out.undo_change_id = undo_change_id
    return out


def _draft_out(draft: RecipeDraft) -> DraftOut:
    """La bozza come la legge il modulo: la stessa forma per la stesura e per la variante."""
    return DraftOut(
        title=draft.title, description=draft.description, instructions=draft.instructions,
        servings=draft.servings,
        ingredients=[DraftIngredientOut(**vars(i)) for i in draft.ingredients],
        cost=draft.cost, prep_minutes=draft.prep_minutes, cook_minutes=draft.cook_minutes,
    )


@router.post("/ai-draft", response_model=DraftOut)
async def ai_draft(
    payload: DraftRequest, session: AsyncSession = Depends(get_session)
) -> DraftOut | JSONResponse:
    """Propone, non salva. Il salvataggio passa da POST /recipes come le altre."""
    try:
        draft = await draft_recipe(session, payload.prompt)
    except LlmUnavailable as exc:
        return llm_refusal(exc)
    return _draft_out(draft)


@router.post("/{recipe_id}/ai-variant", response_model=DraftOut)
async def ai_variant(
    recipe_id: uuid.UUID, payload: DraftRequest, session: AsyncSession = Depends(get_session)
) -> DraftOut | JSONResponse:
    """Propone una variante della ricetta, e non salva niente (R8).

    La variante si salva con `POST /recipes` e `derived_from_id`: una ricetta nuova,
    mentre questa resta com'è. Un'eliminata risponde come alla modifica (R10): prima
    si ripristina.
    """
    recipe = await get_recipe(session, recipe_id)
    if recipe is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "ricetta inesistente")
    if recipe.archived_at is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, RECIPE_ARCHIVED)
    try:
        draft = await draft_variant(session, recipe, payload.prompt)
    except LlmUnavailable as exc:
        return llm_refusal(exc)
    return _draft_out(draft)
