"""Le correzioni dell'anagrafica, in un posto solo (S9).

Due porte le chiamano: le schede dell'anagrafica (`app/api/ingredients.py`,
`app/api/products.py`) e il comando `app.cli.fix_registry`, che corregge a lotti da un
piano scritto. La logica stava nel comando; è stata spostata qui e non ricopiata,
perché una guardia provata su una copia non protegge l'originale (prima lezione di
CLAUDE.md).

Ogni funzione prende la sessione e argomenti tipizzati, e **non fa commit**: chi chiama
decide. È questo che permette all'anteprima della fusione di essere la fusione stessa,
dentro un SAVEPOINT annullato, e al comando di provare un piano intero senza salvarlo.

Un rifiuto è un `RegistryRefusal`: un codice, un messaggio in italiano da mostrare e,
dove serve, l'oggetto che fa da ostacolo — l'omonimo, il prodotto che ha già il codice,
le ricette che usano l'ingrediente. Lo schermo ne ricava il passo dopo invece di un
errore (spec §7). Un id che non esiste è un `LookupError`, come nei repository.
"""

import uuid
from dataclasses import dataclass
from enum import StrEnum

from sqlalchemy import delete, func, inspect, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.change_card import ChangeCardRow
from app.db.models.ingredient import Ingredient, IngredientAlias, IngredientCategory
from app.db.models.nutrition import IngredientNutrition, IngredientUnitGrams
from app.db.models.pantry import PantryItem
from app.db.models.product import Product
from app.db.models.recipe import Recipe, RecipeIngredient
from app.db.models.recipe_import import (
    GIALLOZAFFERANO,
    ImportState,
    ImportTerm,
    RecipeImport,
    TermDecision,
)
from app.db.models.shopping import ShoppingListItem, ShoppingStatus
from app.domain.barcodes import has_valid_check_digit
from app.domain.emoji import NO_EMOJI, canonical_emoji
from app.domain.quantities import merge_notes
from app.domain.rules import IngredientKind, IngredientRole, kind_for_category
from app.repositories.ingredients import (
    canonical_name,
    delete_ingredient_if_unused,
    find_by_name,
    remember_alias,
)
from app.repositories.products import find_by_barcode
from app.repositories.substitutions import (
    count_substitutions_of,
    drop_substitutions_of,
    move_substitutions,
)
from app.services.ingredient_nutrition import inherit_choice
from app.services.recipe_import.manual import DecisionRefused, ManualDecision, decide_by_hand
from app.services.recipe_import.materialize import (
    materialize_ready,
    merge_quantities,
    stronger,
)
from app.services.recipe_import.undo import undo_decision
from app.services.unit_grams import inherit_grams

# La fonte degli alias che nascono da una correzione a mano. Non sono la metà di una
# decisione della coda, quindi l'anagrafica li può spostare e togliere.
MANUAL_ALIAS_SOURCE = "manual"

# Quante ricette porta con sé il rifiuto «non alimentare con ricette»: abbastanza per
# riconoscerle, non tutte — «sale» è in migliaia di ricette, e il conto le dice.
RECIPES_SHOWN = 20
# Quanti termini porta il rifiuto per le ricette dell'import in attesa, ciascuno col
# suo link alla coda; il conto dice il resto.
PENDING_TERMS_SHOWN = 10


class RefusalCode(StrEnum):
    SAME_INGREDIENT = "same_ingredient"
    EMPTY_NAME = "empty_name"
    NAME_TAKEN = "name_taken"
    UNKNOWN_CATEGORY = "unknown_category"
    NON_FOOD_IN_RECIPES = "non_food_in_recipes"
    KIND_MISMATCH = "kind_mismatch"
    IMPORT_ALIAS = "import_alias"
    DECISION_REFUSED = "decision_refused"
    STILL_USED = "still_used"
    BARCODE_TAKEN = "barcode_taken"
    BAD_CHECKSUM = "bad_checksum"
    UNKNOWN_EMOJI = "unknown_emoji"


class RegistryRefusal(Exception):
    """Una correzione che non si può applicare così com'è, detta con il suo perché."""

    def __init__(
        self, code: RefusalCode, message: str, obstacle: object | None = None
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.obstacle = obstacle


@dataclass(frozen=True)
class RecipeRef:
    id: uuid.UUID
    title: str
    # eliminata (R10): conta ancora — ripristinata tornerebbe con la sua riga — e lo
    # schermo la segna, perché nel ricettario non si vede più
    archived: bool = False
    # fuori dal ricettario: la ricetta di un pasto (spec §4.2); conta per lo stesso
    # motivo delle eliminate
    from_meal: bool = False


@dataclass(frozen=True)
class TermRef:
    id: uuid.UUID
    display_name: str


@dataclass(frozen=True)
class PendingImports:
    pages: int
    terms: tuple[TermRef, ...]
    term_count: int


@dataclass(frozen=True)
class RecipesInUse:
    count: int
    recipes: tuple[RecipeRef, ...]
    # le pagine dell'import ancora in attesa che, materializzate, lo userebbero
    pending_imports: int = 0
    # i termini MAPPED che le legano qui, i primi `PENDING_TERMS_SHOWN` per nome, e
    # quanti sono: la strada per correggerle passa da loro, nella coda
    pending_terms: tuple["TermRef", ...] = ()
    pending_term_count: int = 0


@dataclass(frozen=True)
class MergeCounts:
    """Quel che una fusione ha mosso (spec §5.1). Gli stessi numeri escono
    dall'anteprima, perché l'anteprima è questa stessa fusione annullata."""

    loser_name: str
    winner_name: str
    recipes_rebuilt: int  # ricette dell'import rifatte dal loro `payload`
    recipe_lines_moved: int  # righe di ricette non importate, spostate sul vincitore
    pantry_items: int
    shopping_items: int
    # voci attive del perdente tolte (archiviate) perché il vincitore era già in lista
    shopping_items_dropped: int
    products: int
    aliases: int  # alias che il vincitore guadagna, nome del perdente compreso
    cooking_events_relinked: int
    # quel che il vincitore eredita dal perdente dove non ha niente (decisioni 1 e 2)
    inherited_emoji: bool = False
    inherited_food: bool = False
    inherited_weights: int = 0


async def _ingredient(session: AsyncSession, ingredient_id: uuid.UUID) -> Ingredient:
    ingredient = await session.get(Ingredient, ingredient_id)
    if ingredient is None:
        raise LookupError(f"nessun ingrediente {ingredient_id}")
    return ingredient


async def recipes_using(session: AsyncSession, ingredient_id: uuid.UUID) -> RecipesInUse:
    """Quante ricette usano l'ingrediente, e le prime `RECIPES_SHOWN` per titolo.

    Il conto è una query sua e non la lunghezza dell'elenco: l'elenco è tagliato, il
    conto no (sesta lezione di CLAUDE.md, un limite davanti a quel che si conta).
    """
    count = (
        await session.execute(
            select(func.count())
            .select_from(RecipeIngredient)
            .where(RecipeIngredient.ingredient_id == ingredient_id)
        )
    ).scalar_one()
    rows = await session.execute(
        select(Recipe.id, Recipe.title, Recipe.archived_at, Recipe.in_book)
        .join(RecipeIngredient, RecipeIngredient.recipe_id == Recipe.id)
        .where(RecipeIngredient.ingredient_id == ingredient_id)
        .order_by(Recipe.title, Recipe.id)
        .limit(RECIPES_SHOWN)
    )
    return RecipesInUse(
        count=count,
        recipes=tuple(
            RecipeRef(
                id=row.id,
                title=row.title,
                archived=row.archived_at is not None,
                from_meal=not row.in_book,
            )
            for row in rows
        ),
    )


# Una lettura sola delle pagine in attesa: le righe di ogni pagina si espandono una
# volta (`jsonb_array_elements`) e si uniscono per chiave ai termini decisi
# sull'ingrediente, raccolti prima in una CTE MATERIALIZED. Senza, Postgres rifaceva la
# scansione dei termini per ogni pagina: 0,23 s con 5 termini e 2 s con 50 su 8.000
# pagine sintetiche, contro 0,08 s costanti così. GROUPING SETS dà nello stesso giro le
# pagine per termine e il totale, che non è la loro somma: una pagina con due termini
# sullo stesso ingrediente conta una volta. Il CASE regge un `payload` senza elenco.
_PENDING_IMPORTS_SQL = text("""
    WITH keys AS MATERIALIZED (
        SELECT id, source, term_key, display_name
        FROM import_terms
        WHERE ingredient_id = :ingredient_id AND decision = :mapped
    )
    SELECT keys.id, keys.display_name, count(DISTINCT pages.id) AS pages
    FROM recipe_imports AS pages
    CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(pages.payload -> 'ingredients') = 'array'
             THEN pages.payload -> 'ingredients' ELSE '[]'::jsonb END
    ) AS line
    JOIN keys ON keys.source = pages.source AND keys.term_key = line.value ->> 'key'
    WHERE pages.state = :pending
    GROUP BY GROUPING SETS ((keys.id, keys.display_name), ())
""")


async def pending_imports_using(
    session: AsyncSession, ingredient_id: uuid.UUID
) -> PendingImports:
    """Le pagine dell'import in attesa con una riga il cui termine è deciso su questo
    ingrediente — ricette che arriveranno, e che lo useranno — e quei termini.

    I termini servono al rifiuto: un termine deciso da sé (`auto`) non scrive alias e
    non sta fra le decisioni recenti, e senza il suo id la coda non lo mostrerebbe mai.
    """
    rows = (
        await session.execute(
            _PENDING_IMPORTS_SQL,
            {
                "ingredient_id": ingredient_id,
                "mapped": TermDecision.MAPPED.value,
                "pending": ImportState.PENDING.value,
            },
        )
    ).all()
    total = next((row.pages for row in rows if row.id is None), 0)
    terms = sorted(
        (TermRef(id=row.id, display_name=row.display_name.strip()) for row in rows if row.id),
        key=lambda term: (term.display_name.lower(), term.id),
    )
    return PendingImports(
        pages=total, terms=tuple(terms[:PENDING_TERMS_SHOWN]), term_count=len(terms)
    )


def _recipes_phrase(count: int) -> str:
    return "1 ricetta" if count == 1 else f"{count} ricette"


async def rename_ingredient(
    session: AsyncSession,
    ingredient_id: uuid.UUID,
    *,
    name: str | None = None,
    display_name: str | None = None,
) -> Ingredient:
    """Il nome canonico e il nome a video. Il vecchio nome resta come alias, così chi
    lo scrive in lista trova ancora l'ingrediente.

    Tutti i controlli vengono prima di ogni scrittura: un rifiuto a metà lascerebbe
    un ingrediente col nome nuovo e il nome a video vecchio.
    """
    ingredient = await _ingredient(session, ingredient_id)
    new_name = canonical_name(name) if name is not None else None
    new_display = display_name.strip() if display_name is not None else None
    if new_name == "" or new_display == "":
        raise RegistryRefusal(RefusalCode.EMPTY_NAME, "Il nome non può essere vuoto.")
    if new_name is not None and new_name != ingredient.name:
        taken = await find_by_name(session, new_name)
        if taken is not None:
            raise RegistryRefusal(
                RefusalCode.NAME_TAKEN,
                f"«{new_name}» è già in anagrafica: uniscili invece di rinominare.",
                taken,
            )
        # Non solo un nome canonico: `new_name` è già normalizzato come
        # `remember_alias` normalizza (`canonical_name` fa lo stesso strip+lower), e un
        # alias di un ALTRO ingrediente è lo stesso doppione sotto altro nome — un
        # `rename` che lo ignorasse creerebbe due voci che l'autocomplete confonde.
        # L'alias della STESSA voce non è un ostacolo: rinominare al proprio vecchio
        # nome è la correzione inversa, legittima.
        alias_holder = (
            await session.execute(
                select(Ingredient)
                .join(IngredientAlias, IngredientAlias.ingredient_id == Ingredient.id)
                .where(
                    IngredientAlias.alias == new_name,
                    IngredientAlias.ingredient_id != ingredient.id,
                )
            )
        ).scalars().first()
        if alias_holder is not None:
            raise RegistryRefusal(
                RefusalCode.NAME_TAKEN,
                f"«{new_name}» è già alias di «{alias_holder.display_name}»: uniscili "
                "invece di rinominare.",
                alias_holder,
            )

    old_name = ingredient.name
    if new_name is not None and new_name != ingredient.name:
        # l'alias uguale al nome nuovo diventerebbe un doppione del nome
        await session.execute(
            delete(IngredientAlias).where(
                IngredientAlias.ingredient_id == ingredient.id,
                IngredientAlias.alias == new_name,
            )
        )
        ingredient.name = new_name
    if new_display is not None:
        ingredient.display_name = new_display
    await session.flush()
    if old_name != ingredient.name:
        await remember_alias(session, ingredient.id, old_name, source=MANUAL_ALIAS_SOURCE)
    return ingredient


async def recategorize_ingredient(
    session: AsyncSession, ingredient_id: uuid.UUID, category: str
) -> Ingredient:
    """Il reparto, e con lui `kind`, che il `@validates` del modello deriva.

    Un ingrediente che una ricetta usa non diventa non alimentare: le ricette puntano
    solo al cibo (decisione fondante 2), e il rifiuto porta le ricette perché lo
    schermo le elenchi, ciascuna col suo link. Contano anche le ricette che devono
    ancora arrivare: le pagine dell'import in attesa con un termine deciso qui.

    Un alimento che passa a non alimentare perde le sue voci dei sostituti (decisione di
    Mattia, 2026-12-14): le voci generali e le correzioni di ricetta con cui è
    `ingredient_id`, nella stessa transazione e solo dopo il controllo delle ricette, così
    un cambio rifiutato non toglie niente. Restano le opzioni dove è il sostituto di un
    altro ingrediente: `visible_options` le nasconde finché è non alimentare, e se torna
    alimentare tornano giuste. Un cambio fra due reparti dello stesso mondo non tocca nulla.
    """
    ingredient = await _ingredient(session, ingredient_id)
    if category not in {c.value for c in IngredientCategory}:
        raise RegistryRefusal(RefusalCode.UNKNOWN_CATEGORY, f"reparto sconosciuto: «{category}»")
    if kind_for_category(category) == IngredientKind.NON_FOOD:
        in_use = await recipes_using(session, ingredient.id)
        pending = await pending_imports_using(session, ingredient.id)
        waiting = pending.pages
        if in_use.count or waiting:
            where = [_recipes_phrase(in_use.count)] if in_use.count else []
            if waiting:
                where.append(f"{_recipes_phrase(waiting)} dell'import ancora in attesa")
            message = (
                f"«{ingredient.display_name}» è in {' e in '.join(where)}: non può "
                "diventare non alimentare finché una ricetta lo usa."
            )
            if waiting:
                # Le pagine in attesa non hanno ancora una ricetta da aprire: il passo
                # è nella coda, dove la decisione che le lega a questo ingrediente si
                # annulla. Altrimenti finirebbero scartate («riga non alimentare») il
                # giorno in cui si materializzano.
                message += (
                    " Se un termine dell'import è stato collegato qui per sbaglio, "
                    "annullane la decisione in «Ingredienti da abbinare»."
                )
            raise RegistryRefusal(
                RefusalCode.NON_FOOD_IN_RECIPES,
                message,
                RecipesInUse(
                    count=in_use.count,
                    recipes=in_use.recipes,
                    pending_imports=waiting,
                    pending_terms=pending.terms,
                    pending_term_count=pending.term_count,
                ),
            )
    if ingredient.kind == IngredientKind.FOOD and kind_for_category(category) == IngredientKind.NON_FOOD:
        await drop_substitutions_of(session, ingredient.id)
    ingredient.category = str(category)
    await session.flush()
    return ingredient


async def substitute_voices_lost(
    session: AsyncSession, ingredient_id: uuid.UUID, category: str
) -> int:
    """Quante voci dei sostituti toglierebbe `recategorize_ingredient` con questo reparto:
    0 se il cambio non va da alimento a non alimentare. Lo stesso conto della cancellazione."""
    ingredient = await _ingredient(session, ingredient_id)
    if not (
        ingredient.kind == IngredientKind.FOOD
        and category in {c.value for c in IngredientCategory}
        and kind_for_category(category) == IngredientKind.NON_FOOD
    ):
        return 0
    return await count_substitutions_of(session, ingredient.id)


async def set_ingredient_emoji(
    session: AsyncSession, ingredient_id: uuid.UUID, emoji: str | None
) -> Ingredient:
    """La figura delle righe di questo ingrediente in Dispensa (S12), scelta a mano.

    `None` è «Nessuna»: si scrive `NO_EMOJI` e non `NULL`, perché `NULL` vuol dire «non
    ancora deciso» e il comando dell'AI lo deciderebbe al giro dopo, riscrivendo una
    scelta fatta a mano (bozza S12 §3.A). Un'emoji fuori dall'elenco chiuso è un rifiuto,
    e la colonna resta com'era: la verifica è la stessa che fa il comando dell'AI
    (`canonical_emoji`), perché la colonna ha due scrittori e una regola sola.
    """
    ingredient = await _ingredient(session, ingredient_id)
    if emoji is None:
        ingredient.emoji = NO_EMOJI
    else:
        canonical = canonical_emoji(emoji)
        if canonical is None:
            raise RegistryRefusal(
                RefusalCode.UNKNOWN_EMOJI,
                f"«{emoji.strip()}» non è fra le figure che l'app mostra: scegline una "
                "dell'elenco.",
            )
        ingredient.emoji = canonical
    await session.flush()
    return ingredient


async def queue_terms_by_alias(
    session: AsyncSession, ingredient_id: uuid.UUID
) -> dict[str, ImportTerm]:
    """I termini della coda decisi su questo ingrediente, per l'alias che hanno scritto.

    La chiave è normalizzata come in `remember_alias` (strip e minuscole), in Python e
    non in SQL: è la stessa operazione che ha scritto l'alias, quindi le due non
    possono dare risposte diverse sullo stesso nome.
    """
    rows = await session.execute(
        select(ImportTerm).where(ImportTerm.ingredient_id == ingredient_id)
    )
    return {term.display_name.strip().lower(): term for term in rows.scalars()}


def queue_decision_for(
    alias: IngredientAlias, terms_by_alias: dict[str, ImportTerm]
) -> ImportTerm | None:
    """Il termine della coda che ha scritto `alias`, se ce n'è uno.

    Un alias è la metà di una decisione dell'import quando `source == "import"` **e**
    un termine in coda porta ancora il suo nome (normalizzato come `queue_terms_by_alias`).
    Regola scritta una volta sola: la usano sia la guardia qui sotto, che rifiuta di
    toccare l'alias da qui, sia le rotte dell'anagrafica (Task 9), che decidono se
    mostrare «Sposta» accanto a un alias.
    """
    if alias.source != "import":
        return None
    return terms_by_alias.get(alias.alias)


async def _alias(session: AsyncSession, alias_id: uuid.UUID) -> IngredientAlias:
    alias = await session.get(IngredientAlias, alias_id)
    if alias is None:
        raise LookupError(f"nessun alias {alias_id}")
    return alias


async def _refuse_import_alias(session: AsyncSession, alias: IngredientAlias) -> None:
    """Un alias `import` che ha il suo termine nella coda è la metà di una decisione.

    Spostarlo da qui lascerebbe la coda a dire una cosa e l'anagrafica un'altra: si
    corregge dalla coda, dove R11 mostra anche le decisioni prese a mano. Un alias
    `import` *senza* termine — il vecchio nome scritto da un `merge` o da un `rename`
    della CLI prima di S9 — non è la metà di niente, e si corregge da qui: rifiutarlo
    sarebbe un vicolo cieco, perché nella coda non c'è niente da correggere.
    """
    terms_by_alias = await queue_terms_by_alias(session, alias.ingredient_id)
    term = queue_decision_for(alias, terms_by_alias)
    if term is not None:
        raise RegistryRefusal(
            RefusalCode.IMPORT_ALIAS,
            f"«{alias.alias}» viene dalla decisione su «{term.display_name.strip()}» nella "
            "coda: si corregge da lì, così la coda e l'anagrafica dicono la stessa cosa.",
            term,
        )


async def move_alias(
    session: AsyncSession, alias_id: uuid.UUID, target_id: uuid.UUID
) -> IngredientAlias | None:
    """L'alias passa a `target_id`. Torna la riga che ora lo porta su quell'ingrediente,
    oppure `None`: se l'alias era il nome stesso dell'ingrediente d'arrivo (un alias
    uguale al nome è un doppione, e sparisce) o se un terzo ingrediente lo porta già.

    `remember_alias` e non un inserimento diretto: è la regola che impedisce lo stesso
    alias su due ingredienti, cioè un autocomplete con due risposte.
    """
    alias = await _alias(session, alias_id)
    target = await _ingredient(session, target_id)
    await _refuse_import_alias(session, alias)
    text = alias.alias
    await session.delete(alias)
    await session.flush()
    if text != target.name:
        await remember_alias(session, target.id, text, source=MANUAL_ALIAS_SOURCE)
    return (
        await session.execute(
            select(IngredientAlias).where(
                IngredientAlias.ingredient_id == target.id, IngredientAlias.alias == text
            )
        )
    ).scalars().first()


async def delete_alias(session: AsyncSession, alias_id: uuid.UUID) -> None:
    """Toglie un alias che non è la metà di una decisione della coda."""
    alias = await _alias(session, alias_id)
    await _refuse_import_alias(session, alias)
    await session.delete(alias)
    await session.flush()


async def _repoint(
    session: AsyncSession, model: type, loser_id: uuid.UUID, winner_id: uuid.UUID
) -> int:
    result = await session.execute(
        update(model).where(model.ingredient_id == loser_id).values(ingredient_id=winner_id)
    )
    return result.rowcount or 0


# «Già in lista»: da comprare o nel carrello, come per `active_item_for`
ACTIVE_SHOPPING = (ShoppingStatus.PENDING, ShoppingStatus.CHECKED)


async def _repoint_shopping(
    session: AsyncSession, loser_id: uuid.UUID, winner_id: uuid.UUID
) -> tuple[int, int]:
    """Le voci di lista passano al vincitore, senza metterlo in lista due volte.

    Se il vincitore ha già una voce attiva, quelle attive del perdente si tolgono come
    le toglie la X della lista — archiviate — e passano al vincitore con la storia.
    Resta la voce del vincitore col suo testo: il testo del perdente non vi si unisce,
    perché una voce di lista è una riga scritta da qualcuno, non un campo da fondere;
    lo stato sì, il più avanti dei due. Torna (spostate e ancora com'erano, tolte).
    """
    winner_listed = (
        await session.execute(
            select(
                select(ShoppingListItem.id)
                .where(
                    ShoppingListItem.ingredient_id == winner_id,
                    ShoppingListItem.status.in_(ACTIVE_SHOPPING),
                )
                .exists()
            )
        )
    ).scalar_one()
    dropped = 0
    if winner_listed:
        # La voce che resta prende lo stato più avanti: se quella del perdente era già
        # nel carrello e quella del vincitore ancora da comprare, resta nel carrello —
        # altrimenti si ricomprerebbe quel che è già in mano.
        loser_checked_at = (
            await session.execute(
                select(func.max(ShoppingListItem.checked_at)).where(
                    ShoppingListItem.ingredient_id == loser_id,
                    ShoppingListItem.status == ShoppingStatus.CHECKED,
                )
            )
        ).scalar_one_or_none()
        loser_checked = (
            await session.execute(
                select(
                    select(ShoppingListItem.id)
                    .where(
                        ShoppingListItem.ingredient_id == loser_id,
                        ShoppingListItem.status == ShoppingStatus.CHECKED,
                    )
                    .exists()
                )
            )
        ).scalar_one()
        if loser_checked:
            await session.execute(
                update(ShoppingListItem)
                .where(
                    ShoppingListItem.ingredient_id == winner_id,
                    ShoppingListItem.status == ShoppingStatus.PENDING,
                )
                .values(
                    status=ShoppingStatus.CHECKED,
                    checked_at=func.coalesce(loser_checked_at, func.now()),
                )
            )
        result = await session.execute(
            update(ShoppingListItem)
            .where(
                ShoppingListItem.ingredient_id == loser_id,
                ShoppingListItem.status.in_(ACTIVE_SHOPPING),
            )
            .values(status=ShoppingStatus.ARCHIVED)
        )
        dropped = result.rowcount or 0
    moved = await _repoint(session, ShoppingListItem, loser_id, winner_id)
    return moved - dropped, dropped


async def _alias_count(session: AsyncSession, ingredient_id: uuid.UUID) -> int:
    return (
        await session.execute(
            select(func.count())
            .select_from(IngredientAlias)
            .where(IngredientAlias.ingredient_id == ingredient_id)
        )
    ).scalar_one()


async def merge_ingredients(
    session: AsyncSession, loser_id: uuid.UUID, winner_id: uuid.UUID
) -> MergeCounts:
    """Tutto quel che punta al perdente passa al vincitore, e il perdente sparisce.

    Termini dell'import, dispensa, lista, prodotti, righe di ricetta, alias: i termini
    si annullano e si ridecidono sul vincitore, così le loro ricette si rifanno dal
    `payload` invece di una chirurgia su `recipe_ingredients`; le righe delle ricette
    scritte a mano o dall'AI si spostano. Il nome del perdente resta come alias del
    vincitore: chi lo scrive nella lista trova ancora qualcosa. Le pagine rimesse in
    attesa tornano ricette qui dentro, e le loro cotture con loro (§5.2).

    Eredita anche le scelte del perdente, dove il vincitore non ne ha una (Mattia,
    2026-11-23, decisioni 1 e 2): la figura se il vincitore ha `NULL` o «Nessuna»; l'alimento
    CIQUAL se il vincitore non ha la riga o ha un «nessuno» deciso dall'AI, con il
    `decided_by` del perdente; i pesi unità per unità con la stessa regola. Le scelte si
    fotografano prima dei termini, perché l'annullamento dell'ultimo termine può cancellare
    il perdente e le sue righe in CASCADE, e si scrivono alla fine, prima di rifare le
    ricette, che così leggono già l'alimento del vincitore.

    È l'unica correzione che non si annulla: per questo `preview_merge` la esegue
    tutta dentro un SAVEPOINT prima di chiedere conferma.

    Un `RegistryRefusal` sollevato a metà lascia la sessione parzialmente cambiata
    (termini annullati, righe spostate): chi chiama deve fare rollback, non salvare.
    """
    loser = await _ingredient(session, loser_id)
    winner = await _ingredient(session, winner_id)
    if loser.id == winner.id:
        raise RegistryRefusal(
            RefusalCode.SAME_INGREDIENT,
            f"«{loser.display_name}» non si unisce a sé stesso: scegli un altro ingrediente.",
        )
    if loser.kind != winner.kind:
        raise RegistryRefusal(
            RefusalCode.KIND_MISMATCH,
            f"«{loser.display_name}» e «{winner.display_name}» stanno in due metà diverse "
            "dell'anagrafica: un alimento e una voce non alimentare non si uniscono. "
            f"Prima porta «{loser.display_name}» nello stesso reparto di "
            f"«{winner.display_name}», poi uniscili.",
            winner,
        )
    loser_name, winner_name = loser.name, winner.name
    # I nomi si fotografano prima: l'annullamento dell'ultimo termine può cancellare
    # l'ingrediente, e i suoi alias con lui. Gli alias con una query e non con
    # `loser.aliases`: `session.get` restituisce l'oggetto che la sessione ha già, e se
    # quella collezione non è mai stata caricata leggerla è un caricamento pigro — in
    # una sessione async, un MissingGreenlet. La CLI non lo vedeva perché trovava
    # l'ingrediente con una `select`, che la carica.
    alias_names = list(
        (
            await session.execute(
                select(IngredientAlias.alias).where(IngredientAlias.ingredient_id == loser.id)
            )
        ).scalars()
    )
    names = [loser.name, loser.display_name, *alias_names]
    aliases_before = await _alias_count(session, winner.id)
    # le scelte del perdente, fotografate: dopo l'annullamento dei termini il perdente può
    # non esserci più, e le sue righe con lui
    loser_emoji = loser.emoji
    loser_food = (
        await session.execute(
            select(IngredientNutrition.ciqual_code, IngredientNutrition.decided_by).where(
                IngredientNutrition.ingredient_id == loser_id
            )
        )
    ).first()
    loser_weights = [
        (row.unit_id, row.grams, row.decided_by)
        for row in await session.execute(
            select(
                IngredientUnitGrams.unit_id, IngredientUnitGrams.grams, IngredientUnitGrams.decided_by
            ).where(IngredientUnitGrams.ingredient_id == loser_id)
        )
    ]

    terms = list(
        (await session.execute(select(ImportTerm).where(ImportTerm.ingredient_id == loser_id))).scalars()
    )
    for term in terms:
        role = term.role_override
        await undo_decision(session, term)
        try:
            await decide_by_hand(
                session, term,
                ManualDecision(action="map", ingredient_id=winner.id, role_override=role),
            )
        except DecisionRefused as exc:
            # `exc.message` qui è sempre quello di `decide_by_hand` sul non
            # alimentare («Scegline un'altra, oppure ignora il termine»): un vicolo
            # cieco dentro una fusione, dove non si sceglie un altro ingrediente per
            # il termine. Il passo vero è nella coda, dove il termine si annulla o si
            # ignora; `obstacle=term` lascia lo schermo linkarcela.
            raise RegistryRefusal(
                RefusalCode.DECISION_REFUSED,
                f"Il termine «{term.display_name}» dell'import non può finire su "
                f"«{winner.display_name}», che non è un alimento: annullalo o ignoralo "
                "in «Ingredienti da abbinare», poi riprova.",
                term,
            ) from exc

    pantry_items = await _repoint(session, PantryItem, loser_id, winner.id)
    shopping_items, shopping_dropped = await _repoint_shopping(session, loser_id, winner.id)
    # le righe delle schede dei cambi (piano 6c): l'ingrediente è una chiave debole
    # (SET NULL), ma una riga che ha perso il suo ingrediente non si aggancia più a niente
    await _repoint(session, ChangeCardRow, loser_id, winner.id)
    products = await _repoint(session, Product, loser_id, winner.id)

    # Le righe rimaste sono di ricette che non vengono dall'import (scritte a mano o
    # con l'AI): quelle non si rifanno da un payload, si spostano. Se la ricetta ha
    # già una riga del vincitore, le due diventano una come nella materializzazione.
    lines = list(
        (
            await session.execute(
                select(RecipeIngredient).where(RecipeIngredient.ingredient_id == loser_id)
            )
        ).scalars()
    )
    for line in lines:
        twin = (
            await session.execute(
                select(RecipeIngredient).where(
                    RecipeIngredient.recipe_id == line.recipe_id,
                    RecipeIngredient.ingredient_id == winner.id,
                )
            )
        ).scalars().first()
        if twin is None:
            line.ingredient_id = winner.id
            continue
        twin.role = stronger(IngredientRole(twin.role), IngredientRole(line.role))
        twin.quantity_text = merge_quantities(twin.quantity_text, line.quantity_text)
        # le note delle due righe, come le dosi: da quando l'import le scrive («da
        # grattugiare», «36 mesi») perderne una vuol dire perdere com'è l'ingrediente
        twin.note = merge_notes(twin.note, line.note)
        # «500 g + 50 g» non è una dose che il riporziona sappia leggere: la riga
        # smette di scalare, che è onesto, invece di scalare solo metà.
        twin.quantity_value = None
        twin.quantity_unit_id = None
        await session.delete(line)
    await session.flush()

    # I sostituti (R5): le voci, le correzioni di ricetta e i posti da sostituto del
    # perdente passano al vincitore — prima che il perdente sparisca, e le sue righe
    # (CASCADE) con lui. Dopo le righe di ricetta: una correzione segue la sua riga.
    await move_substitutions(session, loser_id, winner.id)
    await session.execute(delete(IngredientAlias).where(IngredientAlias.ingredient_id == loser_id))
    await session.flush()
    survivor = await session.get(Ingredient, loser_id)
    if survivor is not None:
        # la collezione in memoria ricorda ancora gli alias appena cancellati
        await session.refresh(survivor)
        if not await delete_ingredient_if_unused(session, loser_id):
            raise RegistryRefusal(
                RefusalCode.STILL_USED,
                f"«{loser_name}» è ancora usato dopo l'unione: niente è stato salvato.",
            )
    for name in names:
        if canonical_name(name) != winner_name:
            await remember_alias(session, winner.id, name, source=MANUAL_ALIAS_SOURCE)
    await session.flush()

    inherited_emoji = False
    canonical = canonical_emoji(loser_emoji) if loser_emoji else None
    if canonical is not None and not winner.emoji:
        # la stessa assegnazione di `set_ingredient_emoji`, dopo `canonical_emoji`
        winner.emoji = canonical
        inherited_emoji = True
        await session.flush()
    inherited_food = False
    inherited_weights = 0
    if winner.kind == IngredientKind.FOOD:
        if loser_food is not None:
            inherited_food = await inherit_choice(
                session, winner.id, loser_food.ciqual_code, loser_food.decided_by
            )
        inherited_weights = await inherit_grams(session, winner.id, loser_weights)

    materialized = await materialize_ready(session, GIALLOZAFFERANO)
    return MergeCounts(
        loser_name=loser_name,
        winner_name=winner_name,
        recipes_rebuilt=materialized.created,
        recipe_lines_moved=len(lines),
        pantry_items=pantry_items,
        shopping_items=shopping_items,
        shopping_items_dropped=shopping_dropped,
        products=products,
        aliases=await _alias_count(session, winner.id) - aliases_before,
        cooking_events_relinked=materialized.relinked,
        inherited_emoji=inherited_emoji,
        inherited_food=inherited_food,
        inherited_weights=inherited_weights,
    )


async def preview_merge(
    session: AsyncSession, loser_id: uuid.UUID, winner_id: uuid.UUID
) -> MergeCounts:
    """L'anteprima della fusione è la fusione stessa, dentro un SAVEPOINT annullato.

    Nessuna seconda funzione che stima: i numeri sono quelli dell'operazione, per
    costruzione (spec §5.1). Una stima scritta a parte sarebbe giusta finché i dati sono
    pochi — la lezione di `recipe_search.py` al contrario. Le ricette si rimaterializzano
    anche qui, embedding compresi: sono poche per fusione, ed è il prezzo della garanzia.

    Dopo il rollback del SAVEPOINT gli oggetti che la fusione ha toccato sono scaduti.
    Chi chiama non li rilegge di sfuggita (in una sessione async un attributo scaduto
    letto senza `await` è un MissingGreenlet): le rotte rispondono coi conteggi, che sono
    valori, e i test rileggono per id.

    Un `RegistryRefusal` con un `obstacle` (F12) fa eccezione a questa regola: il
    chiamante lo legge subito dopo — la rotta di Task 9 serializza `refusal.obstacle`
    nella risposta — e a quel punto il SAVEPOINT è già annullato. Se l'ostacolo è
    l'oggetto che la fusione ha modificato prima di rifiutare (il termine di
    DECISION_REFUSED, già passato per `undo_decision`), è fra quelli scaduti dal
    rollback. Per questo, prima di rilanciare, lo ricarichiamo con `session.refresh`:
    l'ostacolo torna leggibile con il suo valore precedente alla fusione, senza che chi
    chiama debba sapere di doverlo rileggere lui stesso. L'ostacolo non è sempre un
    oggetto mappato dall'ORM (`RecipesInUse` di `recategorize_ingredient` non lo è, per
    esempio, anche se qui dentro non compare mai): `inspect(obstacle, raiseerr=False)`
    distingue i due casi, così un ostacolo non-ORM non fa mai sollevare
    `UnmappedInstanceError` da `session.refresh` al posto del rifiuto vero.
    """
    savepoint = await session.begin_nested()
    try:
        counts = await merge_ingredients(session, loser_id, winner_id)
    except RegistryRefusal as refusal:
        await savepoint.rollback()
        if refusal.obstacle is not None and inspect(refusal.obstacle, raiseerr=False) is not None:
            await session.refresh(refusal.obstacle)
        raise
    except BaseException:
        await savepoint.rollback()
        raise
    await savepoint.rollback()
    return counts


async def _product(session: AsyncSession, product_id: uuid.UUID) -> Product:
    product = await session.get(Product, product_id)
    if product is None:
        raise LookupError(f"nessun prodotto {product_id}")
    return product


async def update_product(
    session: AsyncSession,
    product_id: uuid.UUID,
    *,
    name: str | None = None,
    brand: str | None = None,
) -> Product:
    """Nome e marca. `brand=""` toglie la marca; `None` la lascia com'è."""
    product = await _product(session, product_id)
    if name is not None:
        cleaned = name.strip()
        if not cleaned:
            raise RegistryRefusal(RefusalCode.EMPTY_NAME, "Il nome non può essere vuoto.")
        product.name = cleaned
    if brand is not None:
        product.brand = brand.strip() or None
    await session.flush()
    return product


async def move_product(
    session: AsyncSession, product_id: uuid.UUID, ingredient_id: uuid.UUID
) -> int:
    """Il prodotto passa sotto un altro ingrediente, e **tutti** i suoi elementi di
    dispensa con lui, attivi e archiviati: `add_pantry_item` rifiuta la coppia
    ingrediente–prodotto incoerente, e un archiviato lasciato indietro tornerebbe
    incoerente al primo annulla. Torna quanti degli attivi si sono spostati: sono quelli
    che chi guarda la dispensa vede.

    Nessun filtro sul `kind`: in anagrafica si corregge anche il non alimentare.
    """
    product = await _product(session, product_id)
    target = await _ingredient(session, ingredient_id)
    active = (
        await session.execute(
            select(func.count())
            .select_from(PantryItem)
            .where(PantryItem.product_id == product.id, PantryItem.archived_at.is_(None))
        )
    ).scalar_one()
    product.ingredient_id = target.id
    await session.execute(
        update(PantryItem).where(PantryItem.product_id == product.id).values(ingredient_id=target.id)
    )
    await session.flush()
    return active


async def set_barcode(
    session: AsyncSession,
    product_id: uuid.UUID,
    barcode: str | None,
    *,
    take: bool = False,
    accept_bad_checksum: bool = False,
) -> Product:
    """Il codice a barre, o nessun codice.

    Un codice che è già di un altro prodotto si rifiuta portando quel prodotto, e con
    `take=True` gli si toglie: spostarlo è una decisione di chi ha la confezione in
    mano, non un effetto collaterale. Un codice che la cifra di controllo non conferma
    si rifiuta finché non si dice `accept_bad_checksum=True` — l'avviso e «Usalo lo
    stesso» di S20, mai un rifiuto che non si supera. Chi prende un codice già in
    catalogo non passa dal controllo: qualcuno l'ha già confermato con la confezione in
    mano, come in «Sistema la spesa».
    """
    product = await _product(session, product_id)
    code = (barcode or "").strip()
    if not code:
        product.barcode = None
        await session.flush()
        return product
    if code == product.barcode:
        return product
    holder = await find_by_barcode(session, code)
    if holder is not None and holder.id != product.id:
        if not take:
            raise RegistryRefusal(
                RefusalCode.BARCODE_TAKEN, f"Il codice è di «{holder.name}».", holder
            )
        holder.barcode = None
        # il vincolo di unicità deve vedere il vuoto prima del codice nuovo
        await session.flush()
    elif not accept_bad_checksum and not has_valid_check_digit(code):
        raise RegistryRefusal(
            RefusalCode.BAD_CHECKSUM,
            "Il codice non torna con la sua cifra di controllo: controlla le cifre. "
            "Se è un codice del negozio, usalo lo stesso.",
        )
    product.barcode = code
    await session.flush()
    return product


async def delete_product(session: AsyncSession, product_id: uuid.UUID) -> int:
    """Cancella il prodotto. Gli elementi di dispensa restano, sfusi.

    `pantry_items.product_id` è già ON DELETE SET NULL; l'UPDATE esplicito prima del
    DELETE tiene d'accordo anche gli oggetti che la sessione ha in memoria. Torna quanti
    elementi attivi restano sfusi: è quel che la conferma ha promesso.
    """
    product = await _product(session, product_id)
    loose = (
        await session.execute(
            select(func.count())
            .select_from(PantryItem)
            .where(PantryItem.product_id == product.id, PantryItem.archived_at.is_(None))
        )
    ).scalar_one()
    await session.execute(
        update(PantryItem).where(PantryItem.product_id == product.id).values(product_id=None)
    )
    await session.delete(product)
    await session.flush()
    return loose
