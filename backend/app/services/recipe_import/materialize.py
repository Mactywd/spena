"""Da pagina in attesa a ricetta vera.

Una pagina diventa ricetta solo quando **tutti** i suoi termini hanno una decisione.
L'alternativa — far entrare la ricetta con la riga non agganciata — richiederebbe di
dire alla cucinabilità cosa risponde su un ingrediente ignoto: «sì» è una bugia che
si scopre a metà cottura, «no» nasconde ricette fattibili. Aspettare è la sola
risposta onesta, ed è sopportabile perché la coda è ordinata per quante ricette
sblocca.
"""

import uuid
from collections.abc import Mapping, Set
from dataclasses import dataclass
from enum import StrEnum

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.ingredient import Ingredient
from app.db.models.recipe import CookingEvent, Recipe, RecipeSource
from app.db.models.recipe_import import (
    GIALLOZAFFERANO,
    ImportState,
    ImportTerm,
    RecipeImport,
    TermDecision,
)
from app.domain.quantities import clean_dose, merge_notes
from app.domain.rules import IngredientRole, cost_in_scale, default_role
from app.repositories.imports import pending_pages, terms_by_key
from app.repositories.recipes import NonFoodInRecipe, create_recipe
from app.services.embeddings import (
    EmbeddingUnavailable,
    get_embedding_provider,
    log_degradation_once,
    recipe_document,
)

MAX_QUANTITY_CHARS = 100  # il limite di recipe_ingredients.quantity_text
EMPTY_REASON = (
    "ogni ingrediente è stato ignorato: la ricetta resterebbe senza righe, "
    "e una ricetta senza ingredienti risulterebbe sempre cucinabile"
)

# L'inizio del motivo di una pagina scartata per una riga non alimentare. Lo scrive
# `materialize_ready` e lo rilegge `explain_skip`: una costante sola, perché la stringa
# scritta e quella letta non possano scollarsi.
NON_FOOD_PREFIX = "riga non alimentare: "


class SkipCause(StrEnum):
    """Perché una pagina è scartata, in un codice. Le parole le scrive la schermata."""

    # scartata allo scarico (`store_unparsable`): niente righe da materializzare
    UNREADABLE = "unreadable"
    # ogni riga ignorata: resterebbe una ricetta senza ingredienti (`EMPTY_REASON`)
    ALL_IGNORED = "all_ignored"
    # `create_recipe` ha rifiutato una riga non alimentare (`NON_FOOD_PREFIX`)
    NON_FOOD = "non_food"
    # un motivo che questa versione non scrive più: le righe ci sono, si può riprovare
    OTHER = "other"


@dataclass(frozen=True)
class SkipExplained:
    cause: SkipCause
    # la voce non alimentare com'era scritta allo scarto; None per le altre cause, o se il
    # taglio a 200 caratteri del motivo non ne ha lasciato niente
    non_food_name: str | None
    # se rimetterla in coda può cambiare qualcosa
    requeueable: bool


def explain_skip(payload: dict, reason: str | None) -> SkipExplained:
    """Perché questa pagina è scartata, da quel che conserva (spec 2026-10-09 §3.1).

    Le righe prima del motivo: una pagina illeggibile ha il `payload` vuoto qualunque
    cosa dica il suo motivo, e rimessa in coda tornerebbe scartata subito — con
    `EMPTY_REASON`, che per lei sarebbe falso. Per questo non si rimette.
    """
    if not payload.get("ingredients"):
        return SkipExplained(SkipCause.UNREADABLE, None, requeueable=False)
    if reason == EMPTY_REASON[:200]:
        return SkipExplained(SkipCause.ALL_IGNORED, None, requeueable=True)
    if reason is not None and reason.startswith(NON_FOOD_PREFIX):
        name = reason[len(NON_FOOD_PREFIX):].strip().removeprefix("«").removesuffix("»").strip()
        return SkipExplained(SkipCause.NON_FOOD, name or None, requeueable=True)
    return SkipExplained(SkipCause.OTHER, None, requeueable=True)


def blocking_terms(
    cause: SkipCause,
    lines: list[dict],
    terms: Mapping[str, ImportTerm],
    non_food_ids: Set[uuid.UUID],
) -> list[ImportTerm]:
    """I termini che tengono scartata una pagina, nell'ordine delle sue righe.

    Pura: i termini e gli id non alimentari li legge chi chiama, in due query per tutta la
    risposta. Un termine in coda non entra mai: è tornato in coda dopo lo scarto, e
    annullarlo non c'è. Una pagina illeggibile o di causa `other` non ne ha.
    """
    if cause == SkipCause.NON_FOOD:
        def blocks(term: ImportTerm) -> bool:
            return (
                term.decision == TermDecision.MAPPED and term.ingredient_id in non_food_ids
            )
    elif cause == SkipCause.ALL_IGNORED:
        def blocks(term: ImportTerm) -> bool:
            return term.decision == TermDecision.IGNORED
    else:
        return []
    found: list[ImportTerm] = []
    seen: set[str] = set()
    for line in lines:
        key = line.get("key")
        term = terms.get(key) if key is not None else None
        if term is None or key in seen or not blocks(term):
            continue
        seen.add(key)
        found.append(term)
    return found


# La chiave del `payload` dove `undo_decision` lascia gli id delle cotture della ricetta
# che ha cancellato. La ricetta rifatta da questa pagina le riprende (S9 §5.2).
COOKING_EVENTS_KEY = "cooking_event_ids"
# R8: le varianti di una ricetta cancellata per rifarla aspettano qui, come le cotture.
VARIANTS_KEY = "variant_recipe_ids"


@dataclass(frozen=True)
class Materialized:
    created: int
    skipped: int
    # le cotture che hanno ritrovato la loro ricetta in questo giro
    relinked: int


def merge_quantities(first: str | None, second: str | None) -> str | None:
    """Due dosi sullo stesso ingrediente diventano una stringa sola.

    Il gruppo di appartenenza («per la frolla», «per la crema») non entra nel nostro
    modello, quindi unire è il massimo di verità che si può conservare: si legge
    «500 g + 50 g», che è meno informativo dei due gruppi separati ma non è falso.
    """
    parts = [part for part in (first, second) if part]
    if not parts:
        return None
    return " + ".join(parts)[:MAX_QUANTITY_CHARS]


def stronger(first: IngredientRole, second: IngredientRole) -> IngredientRole:
    """`primary` vince: la farina della frolla serve anche se la spolverata è «q.b.»."""
    if IngredientRole.PRIMARY in (first, second):
        return IngredientRole.PRIMARY
    return IngredientRole.SECONDARY


async def _relink_cooking_events(
    session: AsyncSession, page: RecipeImport, recipe_id: uuid.UUID
) -> int:
    """Rimette sulla ricetta rifatta le cotture che aspettavano nel `payload`.

    `recipe_id IS NULL` nella condizione: una cottura che nel frattempo qualcuno ha
    legato ad altro non si ruba. La chiave si toglie riassegnando il dizionario —
    SQLAlchemy non vede le mutazioni dentro un JSONB, e una `pop` sparirebbe al flush
    senza un errore.
    """
    waiting = page.payload.get(COOKING_EVENTS_KEY)
    if not waiting:
        return 0
    result = await session.execute(
        update(CookingEvent)
        .where(
            CookingEvent.id.in_([uuid.UUID(str(value)) for value in waiting]),
            CookingEvent.recipe_id.is_(None),
        )
        .values(recipe_id=recipe_id)
    )
    page.payload = {key: value for key, value in page.payload.items() if key != COOKING_EVENTS_KEY}
    return result.rowcount or 0


async def _relink_variants(
    session: AsyncSession, page: RecipeImport, recipe_id: uuid.UUID
) -> None:
    """Rimette sulla ricetta rifatta il legame delle sue varianti (R8).

    Stessa forma di `_relink_cooking_events`: `derived_from_id IS NULL` nella condizione,
    perché una variante che nel frattempo qualcuno ha legato ad altro non si ruba; la
    chiave si toglie riassegnando il dizionario, perché SQLAlchemy non vede le mutazioni
    dentro un JSONB.
    """
    waiting = page.payload.get(VARIANTS_KEY)
    if not waiting:
        return
    await session.execute(
        update(Recipe)
        .where(
            Recipe.id.in_([uuid.UUID(str(value)) for value in waiting]),
            Recipe.derived_from_id.is_(None),
        )
        .values(derived_from_id=recipe_id)
    )
    page.payload = {key: value for key, value in page.payload.items() if key != VARIANTS_KEY}


async def materialize_ready(
    session: AsyncSession, source: str = GIALLOZAFFERANO
) -> Materialized:
    """Tutte le pagine in attesa i cui termini sono decisi diventano ricette."""
    terms = await terms_by_key(session, source)
    categories = dict(
        (await session.execute(select(Ingredient.id, Ingredient.category))).all()
    )
    provider = get_embedding_provider()

    created = 0
    skipped = 0
    relinked = 0
    for page in await pending_pages(session, source):
        lines = page.payload.get("ingredients") or []
        decisions = [terms.get(line.get("key")) for line in lines]
        if any(
            term is None or term.decision == TermDecision.PENDING for term in decisions
        ):
            continue  # aspetta: è la decisione presa nello spec §2

        # collasso per ingrediente, nell'ordine di prima comparsa
        collapsed: dict[uuid.UUID, tuple[IngredientRole, str | None, str | None]] = {}
        for line, term in zip(lines, decisions, strict=True):
            if term.decision == TermDecision.IGNORED:
                continue
            arrived = line.get("quantity_text")
            # Il ruolo si legge dal testo come è arrivato, come prima della pulizia: la
            # pulizia non cambia ruoli (spec 2026-10-13, §3.10), così una ricetta rifatta
            # da qui è uguale a quella che il comando `clean_doses` ha ripulito sul posto.
            role = IngredientRole(
                term.role_override
                or default_role(categories.get(term.ingredient_id, "altro"), arrived)
            )
            # La dose pulita all'ingresso: le parole davanti nella nota, gli spazi
            # dell'HTML a uno (Mattia, 2026-10-13). Il `payload` resta com'è arrivato.
            cleaned = clean_dose(arrived)
            quantity, note = cleaned.quantity_text, cleaned.note
            key = term.ingredient_id
            if key in collapsed:
                previous_role, previous_quantity, previous_note = collapsed[key]
                collapsed[key] = (
                    stronger(previous_role, role),
                    merge_quantities(previous_quantity, quantity),
                    merge_notes(previous_note, note),
                )
            else:
                collapsed[key] = (
                    role,
                    quantity[:MAX_QUANTITY_CHARS] if quantity else None,
                    note,
                )

        if not collapsed:
            page.state = ImportState.SKIPPED
            page.skipped_reason = EMPTY_REASON[:200]
            skipped += 1
            continue

        text = recipe_document(page.payload.get("title", ""), page.payload.get("description"))
        try:
            embedding = (await provider.embed_passages([text]))[0]
        except EmbeddingUnavailable as exc:
            # il vettore è un ornamento: la ricetta vale anche senza. `app.cli.reindex`
            # li calcola dopo, quando il modello c'è.
            embedding = None
            log_degradation_once(exc)

        try:
            recipe = await create_recipe(
                session,
                title=str(page.payload.get("title") or "Senza titolo")[:200],
                description=page.payload.get("description"),
                instructions=str(page.payload.get("instructions") or ""),
                servings=page.payload.get("servings"),
                source=RecipeSource.DATASET,
                source_ref=page.url,
                ingredients=[
                    (ingredient_id, role, quantity, note)
                    for ingredient_id, (role, quantity, note) in collapsed.items()
                ],
                embedding=embedding,
            )
        except NonFoodInRecipe as exc:
            # Per pagina, non per lotto: `create_recipe` è l'ultima linea di difesa e
            # solleva forte apposta (vedi la sua docstring). Senza questo `except`,
            # una sola riga non alimentare — arrivata qui solo perché una guardia più
            # a monte ha un buco — farebbe fallire con un errore non gestito la
            # materializzazione di tutte le pagine pronte di questa chiamata, buone
            # comprese, e senza che nessuna delle loro scritture venisse salvata. La
            # pagina resta visibile e recuperabile: SKIPPED col nome della voce
            # incriminata, non un buco silenzioso.
            page.state = ImportState.SKIPPED
            page.skipped_reason = f"{NON_FOOD_PREFIX}«{exc.display_name}»"[:200]
            skipped += 1
            continue
        recipe.category = (page.payload.get("category") or None) and str(page.payload["category"])[:60]
        recipe.image_url = (page.payload.get("image_url") or None) and str(page.payload["image_url"])[:500]
        recipe.prep_minutes = page.payload.get("prep_minutes")
        recipe.cook_minutes = page.payload.get("cook_minutes")
        # Assente sulle pagine scaricate prima di R9, e un valore fuori scala non
        # deve arrivare al CHECK di `recipes.cost`: lì farebbe fallire il flush di
        # tutte le pagine pronte di questa chiamata, non solo di questa.
        recipe.cost = cost_in_scale(page.payload.get("cost"))
        page.state = ImportState.IMPORTED
        page.recipe_id = recipe.id
        created += 1
        relinked += await _relink_cooking_events(session, page, recipe.id)
        await _relink_variants(session, page, recipe.id)

    await session.flush()
    return Materialized(created=created, skipped=skipped, relinked=relinked)
