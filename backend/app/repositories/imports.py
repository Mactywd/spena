"""Interrogazioni sulle due tabelle dell'import.

Le pagine in attesa si leggono più volte per giro (sincronizzazione dei termini,
materializzazione, titoli in attesa): stanno tutte qui perché la stessa query
scritta tre volte si scolla tre volte.
"""

import uuid
from collections.abc import Collection
from dataclasses import dataclass

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.ingredient import Ingredient
from app.db.models.recipe_import import ImportState, ImportTerm, RecipeImport, TermDecision


@dataclass(frozen=True)
class ImportCounts:
    fetched: int
    pending_recipes: int
    imported: int
    skipped: int
    pending_terms: int


async def known_urls(session: AsyncSession, source: str) -> set[str]:
    """Gli indirizzi già presi. Non si riscarica mai una pagina due volte."""
    rows = await session.execute(
        select(RecipeImport.url).where(RecipeImport.source == source)
    )
    return set(rows.scalars())


async def store_page(
    session: AsyncSession, *, source: str, url: str, payload: dict
) -> RecipeImport:
    page = RecipeImport(
        source=source, url=url, payload=payload, state=ImportState.PENDING
    )
    session.add(page)
    await session.flush()
    return page


async def store_unparsable(
    session: AsyncSession, *, source: str, url: str, reason: str
) -> RecipeImport:
    """Una pagina illeggibile si conserva col suo motivo.

    Un import che perde in silenzio il tre per cento delle pagine è un import di cui
    non si può dire niente.
    """
    page = RecipeImport(
        source=source, url=url, payload={}, state=ImportState.SKIPPED,
        skipped_reason=reason[:200],
    )
    session.add(page)
    await session.flush()
    return page


async def pending_pages(session: AsyncSession, source: str) -> list[RecipeImport]:
    rows = await session.execute(
        select(RecipeImport)
        .where(RecipeImport.source == source, RecipeImport.state == ImportState.PENDING)
        .order_by(RecipeImport.fetched_at)
    )
    return list(rows.scalars())


async def skipped_pages(
    session: AsyncSession, source: str, *, limit: int, offset: int
) -> tuple[int, list[RecipeImport]]:
    """Le pagine scartate, dalla scaricata per ultima, col loro totale.

    A parità di `fetched_at` (una transazione sola scrive lo stesso istante) decide
    l'indirizzo: senza un secondo ordine stabile, `offset` potrebbe mostrare due volte
    la stessa pagina e mai un'altra.
    """
    where = (RecipeImport.source == source, RecipeImport.state == ImportState.SKIPPED)
    total = (
        await session.execute(select(func.count()).select_from(RecipeImport).where(*where))
    ).scalar_one()
    rows = await session.execute(
        select(RecipeImport)
        .where(*where)
        .order_by(RecipeImport.fetched_at.desc(), RecipeImport.url)
        .limit(limit)
        .offset(offset)
    )
    return total, list(rows.scalars())


async def count_pending_recipes_with_key(session: AsyncSession, source: str, key: str) -> int:
    """Le ricette in attesa della fonte che nominano `key` in almeno una riga.

    È il numero che `count_pending_keys` (services/recipe_import/terms.py) dà per quella
    chiave, contato dal database: `payload->'ingredients' @> '[{"key": …}]'` è vero una
    volta per pagina, anche se la chiave sta in due righe, e mai per una riga senza chiave.
    Lo usa `undo_decision`, che riconta un termine solo e prima leggeva tutte le pagine in
    attesa col loro JSONB intero (tests/repositories/test_imports_count.py tiene uguali i
    due conti).
    """
    return (
        await session.execute(
            select(func.count())
            .select_from(RecipeImport)
            .where(
                RecipeImport.source == source,
                RecipeImport.state == ImportState.PENDING,
                RecipeImport.payload["ingredients"].contains([{"key": key}]),
            )
        )
    ).scalar_one()


async def counts(session: AsyncSession, source: str) -> ImportCounts:
    by_state = dict(
        (
            await session.execute(
                select(RecipeImport.state, func.count())
                .where(RecipeImport.source == source)
                .group_by(RecipeImport.state)
            )
        ).all()
    )
    waiting = (
        await session.execute(
            select(func.count())
            .select_from(ImportTerm)
            .where(ImportTerm.source == source, ImportTerm.decision == TermDecision.PENDING)
        )
    ).scalar_one()
    return ImportCounts(
        fetched=sum(by_state.values()),
        pending_recipes=by_state.get(ImportState.PENDING, 0),
        # una pagina presa in carico (R10) è stata importata una volta come le altre: senza,
        # «M sono già dentro» perderebbe le ricette rese tue e i conti per stato non
        # tornerebbero a `fetched`
        imported=by_state.get(ImportState.IMPORTED, 0) + by_state.get(ImportState.ADOPTED, 0),
        skipped=by_state.get(ImportState.SKIPPED, 0),
        pending_terms=waiting,
    )


async def pending_terms(
    session: AsyncSession,
    source: str,
    limit: int = 20,
    exclude: Collection[uuid.UUID] = (),
) -> list[ImportTerm]:
    """I termini da decidere, da quello che sblocca più ricette.

    È l'unico ordine in cui vale la pena revisionare: più della metà dei termini
    compare in una ricetta sola, e decidere prima i frequenti è ciò che fa vedere il
    ricettario crescere.

    `exclude` serve a `import_gz --tutto`: un termine a cui l'AI ha già risposto
    qualcosa di non verificabile resta in coda e resta primo per frequenza, e senza
    esclusione ogni giro rifarebbe le stesse domande mentre il resto della coda non
    verrebbe mai chiesto.
    """
    statement = select(ImportTerm).where(
        ImportTerm.source == source, ImportTerm.decision == TermDecision.PENDING
    )
    if exclude:
        statement = statement.where(ImportTerm.id.not_in(list(exclude)))
    rows = await session.execute(
        statement.order_by(ImportTerm.occurrences.desc(), ImportTerm.display_name).limit(limit)
    )
    return list(rows.scalars())


async def decided_terms(
    session: AsyncSession, source: str, decided_by: str, limit: int = 50
) -> list[ImportTerm]:
    """I termini decisi da chi si chiede, i più recenti in cima.

    L'ordine è per data di decisione e non per `occurrences` come la coda: qui si
    rivede quel che è appena stato fatto, e ciò che è appena stato fatto è la cosa che
    più probabilmente si vuole correggere.
    """
    rows = await session.execute(
        select(ImportTerm)
        .where(
            ImportTerm.source == source,
            ImportTerm.decided_by == decided_by,
            ImportTerm.decision != TermDecision.PENDING,
        )
        .order_by(ImportTerm.decided_at.desc().nullslast(), ImportTerm.display_name)
        .limit(limit)
    )
    return list(rows.scalars())


async def search_decided_terms(
    session: AsyncSession, source: str, q: str, limit: int = 50
) -> list[ImportTerm]:
    """Le decisioni il cui testo contiene `q`, di chiunque, le più recenti in cima.

    Cerca fra tutte le decisioni, le automatiche comprese: anche una decisione
    automatica si annulla, e un aggancio automatico sbagliato è proprio quello che non
    sta fra le «Decisioni recenti». Si cerca nel nome a video del termine e nel nome e
    nel nome a video dell'ingrediente (un ignorato non ne ha: si trova per il termine),
    senza badare a maiuscole e minuscole. `%` e `_` nel testo sono lettere, non jolly
    (`icontains` con `autoescape`). Mai un termine in coda, e l'ordine è quello di `decided_terms`.
    """
    rows = await session.execute(
        select(ImportTerm)
        .outerjoin(Ingredient, Ingredient.id == ImportTerm.ingredient_id)
        .where(
            ImportTerm.source == source,
            ImportTerm.decision != TermDecision.PENDING,
            or_(
                ImportTerm.display_name.icontains(q, autoescape=True),
                Ingredient.name.icontains(q, autoescape=True),
                Ingredient.display_name.icontains(q, autoescape=True),
            ),
        )
        .order_by(ImportTerm.decided_at.desc().nullslast(), ImportTerm.display_name)
        .limit(limit)
    )
    return list(rows.scalars())


async def terms_by_key(session: AsyncSession, source: str) -> dict[str, ImportTerm]:
    rows = await session.execute(select(ImportTerm).where(ImportTerm.source == source))
    return {term.term_key: term for term in rows.scalars()}


async def get_term(session: AsyncSession, term_id: uuid.UUID) -> ImportTerm | None:
    return await session.get(ImportTerm, term_id)


async def lock_term(session: AsyncSession, term_id: uuid.UUID) -> ImportTerm | None:
    """Il termine col lucchetto della riga, riletto dal database.

    Chi decide a mano aspetta qui una passata dell'AI che tiene lo stesso termine, e
    dopo lo legge com'è stato committato: `populate_existing`, perché un oggetto già
    nella sessione terrebbe i valori di prima del lucchetto.
    """
    return (
        await session.execute(
            select(ImportTerm)
            .where(ImportTerm.id == term_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalars().first()


async def get_page(session: AsyncSession, page_id: uuid.UUID) -> RecipeImport | None:
    return await session.get(RecipeImport, page_id)


async def waiting_titles(
    session: AsyncSession, source: str, keys: list[str], per_term: int = 3
) -> dict[str, list[str]]:
    """Qualche titolo in attesa per ogni termine chiesto.

    Serve a decidere: «Scorza di limone» si giudica diversamente in una torta e in
    un arrosto. Si scorre in Python sulle pagine in attesa, che sono le sole che
    contano e che calano a ogni decisione.
    """
    wanted = set(keys)
    titles: dict[str, list[str]] = {key: [] for key in keys}
    for page in await pending_pages(session, source):
        title = str(page.payload.get("title") or "")
        for line in page.payload.get("ingredients") or []:
            key = line.get("key")
            if key in wanted and len(titles[key]) < per_term and title not in titles[key]:
                titles[key].append(title)
    return titles


async def adopt_import_page(session: AsyncSession, recipe_id: uuid.UUID) -> bool:
    """La pagina da cui la ricetta è nata passa ad `adopted`, se è ancora `imported`.

    Si chiama nella stessa transazione del primo salvataggio di una modifica e
    dell'eliminazione (R10 §4). Non torna mai indietro: una pagina già `adopted` resta
    tale, e ripristinare la ricetta non la rende di nuovo dell'import. Vero se l'ha
    cambiata adesso.
    """
    page = (
        await session.execute(select(RecipeImport).where(RecipeImport.recipe_id == recipe_id))
    ).scalars().first()
    if page is None or page.state != ImportState.IMPORTED:
        return False
    page.state = ImportState.ADOPTED
    await session.flush()
    return True


async def owned_by_import(session: AsyncSession, recipe_id: uuid.UUID) -> bool:
    """Vero se una pagina dell'import rifà ancora questa ricetta: è `imported`, non
    presa in carico (R10 §4)."""
    found = await session.scalar(
        select(RecipeImport.id)
        .where(RecipeImport.recipe_id == recipe_id, RecipeImport.state == ImportState.IMPORTED)
        .limit(1)
    )
    return found is not None
