"""Le rotte della revisione dell'import.

Una sola decisione per chiamata, e ogni decisione materializza subito le ricette che
aspettavano quel termine: il numero che torna — «sbloccate dodici ricette» — è ciò
che rende la revisione un lavoro con un risultato visibile invece di un modulo da
compilare.

Il riconoscimento con l'AI sta in una rotta separata dall'elenco di proposito: la coda
deve caricarsi subito, e un guasto del modello non deve poter svuotare una schermata
che funziona anche senza. Quella rotta applica, non propone: la revisione umana viene
dopo, dall'elenco «Decisioni recenti», con un annullamento per ognuna.
"""

import uuid
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import JSONResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.core.db import get_session
from app.api.llm_refusal import llm_refusal
from app.core.security import require_session
from app.db.models.ingredient import Ingredient
from app.db.models.recipe_import import GIALLOZAFFERANO, ImportTerm, RecipeImport, TermDecision
from app.domain.rules import IngredientKind
from app.repositories.imports import (
    counts,
    decided_terms,
    get_page,
    get_term,
    lock_term,
    pending_terms,
    search_decided_terms,
    skipped_pages,
    waiting_titles,
)
from app.schemas.recipe_import import (
    BlockingTermOut,
    DecideOut,
    DecideRequest,
    DecisionOut,
    ImportStatusOut,
    RequeueOut,
    SkippedPageOut,
    SkippedPagesOut,
    SuggestionOut,
    TermDecisionIn,
    TermOut,
    UndoOut,
)
from app.services.ingredient_match import match_name
from app.services.llm import SYNC_PROFILE, LlmUnavailable, profile_worst_seconds
from app.services.recipe_import.decide import decide_terms
from app.services.recipe_import.manual import (
    DecisionRefused,
    ManualDecision,
    Refusal,
    decide_by_hand,
)
from app.services.recipe_import.materialize import (
    COOKING_EVENTS_KEY,
    blocking_terms,
    explain_skip,
    materialize_ready,
)
from app.services.recipe_import.requeue import NotRequeueable, requeue_page
from app.services.recipe_import.undo import undo_decision

router = APIRouter(
    prefix="/api/v1/imports", tags=["imports"], dependencies=[Depends(require_session)]
)

# Quanti termini in un giro della rotta. Una chiamata a termine: il tetto è
# sull'attesa di chi ha premuto il bottone, non sulla correttezza.
MAX_TERMS_PER_CALL = 40


def questions_deadline_seconds(settings: Settings) -> float:
    """Il tempo delle domande di «Riprova con l'AI»: la scadenza della rotta meno il caso
    peggiore di una chiamata col profilo sincrono, che resta al collasso dopo di loro."""
    return settings.llm_sync_deadline_seconds - profile_worst_seconds(SYNC_PROFILE, settings)


def deadline_notice(timed_out: int) -> str:
    """La frase della scadenza: quanti termini di questo giro restano in coda."""
    if timed_out == 1:
        return "L'AI ci ha messo troppo: 1 termine resta in coda. Decidilo a mano qui sotto, o riprova."
    return (
        f"L'AI ci ha messo troppo: {timed_out} termini restano in coda. "
        "Decidili a mano qui sotto, o riprova."
    )

_REFUSAL_STATUS = {
    Refusal.INVALID: status.HTTP_422_UNPROCESSABLE_CONTENT,
    Refusal.NOT_FOUND: status.HTTP_404_NOT_FOUND,
    Refusal.CONFLICT: status.HTTP_409_CONFLICT,
}


@router.get("/status", response_model=ImportStatusOut)
async def read_status(session: AsyncSession = Depends(get_session)) -> ImportStatusOut:
    numbers = await counts(session, GIALLOZAFFERANO)
    return ImportStatusOut(**vars(numbers))


@router.get("/terms", response_model=list[TermOut])
async def read_terms(
    limit: int = Query(default=20, le=50),
    decided_by: Literal["ai", "human", "auto"] | None = Query(default=None),
    session: AsyncSession = Depends(get_session),
) -> list[TermOut]:
    """Senza `decided_by`, la coda da decidere. Con, l'elenco di chi l'ha già deciso.

    Una rotta e una forma sola: due rotte con due schemi quasi uguali si scollano, e
    la prima cosa a scollarsi sarebbe il campo che dice cosa è stato deciso.
    """
    if decided_by is not None:
        terms = await decided_terms(session, GIALLOZAFFERANO, decided_by, limit=limit)
        return [await _decided_out(session, term) for term in terms]

    terms = await pending_terms(session, GIALLOZAFFERANO, limit=limit)
    titles = await waiting_titles(
        session, GIALLOZAFFERANO, [term.term_key for term in terms]
    )
    return [
        await _pending_out(session, term, titles.get(term.term_key, [])) for term in terms
    ]


@router.get("/terms/search", response_model=list[TermOut])
async def search_terms(
    q: str = Query(min_length=2, max_length=120),
    limit: int = Query(default=50, ge=1, le=50),
    session: AsyncSession = Depends(get_session),
) -> list[TermOut]:
    """Cerca fra tutte le decisioni, di chiunque, mai fra i termini in coda.

    Scritta prima di `/terms/{term_id:uuid}`: «search» non è un uuid, ma tenere le
    rotte fisse sopra quelle con parametro evita che un domani una le oscuri.
    """
    terms = await search_decided_terms(session, GIALLOZAFFERANO, q, limit=limit)
    return [await _decided_out(session, term) for term in terms]


@router.get("/terms/{term_id:uuid}", response_model=TermOut)
async def read_term(
    term_id: uuid.UUID, session: AsyncSession = Depends(get_session)
) -> TermOut:
    """Un termine solo, deciso o no: quello a cui porta un rifiuto dell'anagrafica.

    «Decisioni recenti» ne mostra al più cento, e nessuno deciso `auto`: senza questa
    rotta un termine deciso tempo fa non si ritroverebbe in coda, e il rifiuto che
    dice «annullalo lì» sarebbe un vicolo cieco. La forma è quella dell'elenco a cui il
    termine appartiene, così la schermata lo disegna con la stessa riga.

    `:uuid` nel percorso: senza, `/terms/proposals` — la vecchia rotta tolta, che deve
    restare un 404 — combacerebbe con questa e risponderebbe 405.
    """
    term = await get_term(session, term_id)
    if term is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "termine inesistente")
    if term.decision != TermDecision.PENDING:
        return await _decided_out(session, term)
    titles = await waiting_titles(session, GIALLOZAFFERANO, [term.term_key])
    return await _pending_out(session, term, titles.get(term.term_key, []))


async def _decided_out(session: AsyncSession, term: ImportTerm) -> TermOut:
    return TermOut(
        id=term.id, display_name=term.display_name, occurrences=term.occurrences,
        suggestion=None, waiting_titles=[], decided_by=term.decided_by,
        decided_action=_decided_action(term),
        decided_name=await _ingredient_name(session, term.ingredient_id),
        created_ingredient=term.created_ingredient,
        decided_at=term.decided_at,
    )


async def _pending_out(
    session: AsyncSession, term: ImportTerm, titles: list[str]
) -> TermOut:
    match = await match_name(session, term.display_name)
    # Una voce non alimentare non si propone mai come scorciatoia: il tasto
    # «Collega» chiamerebbe comunque la guardia 4.4 più sotto e tornerebbe un
    # 422 garantito (finding 2 della revisione finale). Meglio nessuna
    # scorciatoia che una che non porta da nessuna parte.
    suggestion = (
        SuggestionOut(
            ingredient_id=match.ingredient_id, name=match.name, certain=match.certain
        )
        if match.ingredient_id is not None
        and match.name is not None
        and match.kind != IngredientKind.NON_FOOD
        else None
    )
    return TermOut(
        id=term.id, display_name=term.display_name, occurrences=term.occurrences,
        suggestion=suggestion, waiting_titles=titles,
    )


def _decided_action(term: ImportTerm) -> str | None:
    """«map» per ogni decisione che punta a un ingrediente, «ignored» per chi non lo
    tiene in dispensa. Se il «map» possiede l'ingrediente nato dall'import — l'ha creato,
    o l'ha ereditato dal creatore annullato — non lo dice questa etichetta ma
    `created_ingredient`, accanto a lei in `TermOut`.

    Quel fatto si scrive alla decisione dal 2026-09-28 (`import_terms.created_ingredient`,
    migrazione 0011): prima esisteva solo nell'istante di `decide_terms` o della
    decisione a mano, e per le decisioni di allora resta NULL. Non si ricava dopo.
    Sembrerebbe: «un ingrediente il cui unico alias dell'import è il nome di questo
    termine è nato con questa decisione». Non regge: «Rigatoni» agganciato a «pasta»,
    che c'era da prima, scrive comunque l'alias `rigatoni` con `source="import"`, e le
    due storie lasciano lo stesso segno. Per questo il NULL resta un «non si sa», e
    `undo_decision` su NULL non cancella niente.
    """
    if term.decision == TermDecision.IGNORED:
        return "ignored"
    if term.decision == TermDecision.MAPPED:
        return "map"
    return None


async def _ingredient_name(
    session: AsyncSession, ingredient_id: uuid.UUID | None
) -> str | None:
    if ingredient_id is None:
        return None
    ingredient = await session.get(Ingredient, ingredient_id)
    return ingredient.name if ingredient is not None else None


@router.post("/terms/decide", response_model=DecideOut)
async def decide_with_ai(
    payload: DecideRequest, session: AsyncSession = Depends(get_session)
) -> DecideOut | JSONResponse:
    """Fa decidere all'AI i termini in coda, e applica.

    Non torna proposte da confermare: le decisioni si applicano, con `decided_by="ai"`,
    e si rivedono dall'elenco «Decisioni recenti» con un annullamento per ognuna. Un
    termine la cui risposta non passa la verifica resta in coda, e la coda manuale è
    identica a prima.
    """
    if payload.term_ids is not None:
        # `term_ids` accetta fino a 200 id (vedi lo schema): senza un limite qui, un
        # chiamante che ne manda 200 spende 200 chiamate al modello a pagamento in una
        # sola richiesta. Lo stesso `MAX_TERMS_PER_CALL` del ramo «tutti i pendenti».
        rows = await session.execute(
            select(ImportTerm).where(
                ImportTerm.id.in_(payload.term_ids),
                ImportTerm.decision == TermDecision.PENDING,
                ImportTerm.source == GIALLOZAFFERANO,
            ).limit(MAX_TERMS_PER_CALL)
        )
        terms = list(rows.scalars())
    else:
        terms = await pending_terms(session, GIALLOZAFFERANO, limit=MAX_TERMS_PER_CALL)

    settings = get_settings()
    try:
        outcome = await decide_terms(
            session, terms, profile=SYNC_PROFILE,
            ask_deadline_seconds=questions_deadline_seconds(settings),
            deadline_seconds=settings.llm_sync_deadline_seconds,
        )
    except LlmUnavailable as exc:
        return llm_refusal(exc)

    if outcome.stopped is not None and outcome.applied == 0:
        # il giro si è fermato prima di decidere qualcosa: le righe di spesa delle
        # chiamate fatte restano, e la coda resta com'era (si decide a mano)
        await session.commit()
        return llm_refusal(outcome.stopped)

    # La scadenza con `applied=0` non è un 503: l'AI non è giù, è il tempo che è finito,
    # e quel che non ha deciso resta in coda. Un guasto terminale, quando c'è, è il
    # motivo più forte, e la sua frase vince.
    notice = None
    if outcome.stopped is not None:
        notice = outcome.stopped.notice
    elif outcome.timed_out:
        notice = deadline_notice(outcome.still_pending)

    materialized = await materialize_ready(session, GIALLOZAFFERANO)
    numbers = await counts(session, GIALLOZAFFERANO)
    await session.commit()
    return DecideOut(
        applied=outcome.applied, created=outcome.created, ignored=outcome.ignored,
        still_pending=outcome.still_pending, unlocked=materialized.created,
        remaining_terms=numbers.pending_terms,
        stopped_notice=notice,
    )


@router.post("/terms/{term_id}/decision", response_model=DecisionOut)
async def decide(
    term_id: uuid.UUID,
    payload: TermDecisionIn,
    session: AsyncSession = Depends(get_session),
) -> DecisionOut:
    # col lucchetto: se una passata dell'AI tiene questo termine, si aspetta il suo
    # commit, e un termine che intanto ha deciso lei `decide_by_hand` lo rifiuta (409)
    term = await lock_term(session, term_id)
    if term is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "termine inesistente")

    try:
        await decide_by_hand(
            session,
            term,
            ManualDecision(
                action=payload.action,
                ingredient_id=payload.ingredient_id,
                name=payload.name,
                display_name=payload.display_name,
                category=payload.category,
                role_override=payload.role_override,
            ),
        )
    except DecisionRefused as exc:
        raise HTTPException(_REFUSAL_STATUS[exc.refusal], exc.message) from exc

    materialized = await materialize_ready(session, GIALLOZAFFERANO)
    numbers = await counts(session, GIALLOZAFFERANO)
    await session.commit()
    return DecisionOut(unlocked=materialized.created, remaining_terms=numbers.pending_terms)


@router.post("/terms/{term_id}/undo", response_model=UndoOut)
async def undo(
    term_id: uuid.UUID,
    session: AsyncSession = Depends(get_session),
) -> UndoOut:
    """Rimette un termine deciso in coda, e con lui il mondo che quella decisione ha mosso.

    Non è un editor: dopo questo, il termine si decide a mano con la scheda di sempre.
    Non chiede conferma per le ricette già cucinate: le loro cotture aspettano nel
    `payload` della pagina e tornano sulla ricetta rifatta (S9 §5.2). Un corpo con
    `force`, mandato da una PWA con la cache di prima, si ignora.
    """
    term = await get_term(session, term_id)
    if term is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "termine inesistente")
    if term.decision == TermDecision.PENDING:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"«{term.display_name}» è già in coda: non c'è nessuna decisione da disfare.",
        )

    undone = await undo_decision(session, term)
    numbers = await counts(session, GIALLOZAFFERANO)
    await session.commit()
    return UndoOut(
        recipes_requeued=undone.recipes_requeued,
        ingredient_deleted=undone.ingredient_deleted,
        remaining_terms=numbers.pending_terms,
        adopted_untouched=undone.adopted_untouched,
        ingredient_kept_for_adopted=undone.ingredient_kept_for_adopted,
    )


def _page_title(page: RecipeImport) -> str | None:
    return str(page.payload.get("title") or "").strip() or None


@router.get("/pages/skipped", response_model=SkippedPagesOut)
async def read_skipped_pages(
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    session: AsyncSession = Depends(get_session),
) -> SkippedPagesOut:
    """Le pagine scaricate che non sono diventate ricette, col perché in un codice.

    `skipped_reason` fino a qui non affiorava da nessuna parte: chi voleva sapere perché
    una ricetta mancava doveva aprire il database (Parte X). Il codice e non il motivo
    scritto, che per una pagina illeggibile è una frase del lettore di HTML.
    """
    total, pages = await skipped_pages(session, GIALLOZAFFERANO, limit=limit, offset=offset)
    # due query per tutta la risposta, mai una per pagina: i termini delle `key` di ogni
    # riga, poi quali dei loro ingredienti sono non alimentari
    keys = {
        line["key"]
        for page in pages
        for line in page.payload.get("ingredients") or []
        if line.get("key")
    }
    terms: dict[str, ImportTerm] = {}
    non_food_ids: set[uuid.UUID] = set()
    if keys:
        rows = await session.execute(
            select(ImportTerm).where(
                ImportTerm.source == GIALLOZAFFERANO, ImportTerm.term_key.in_(keys)
            )
        )
        terms = {term.term_key: term for term in rows.scalars()}
        ingredient_ids = {t.ingredient_id for t in terms.values() if t.ingredient_id}
        if ingredient_ids:
            non_food_ids = set(
                (
                    await session.scalars(
                        select(Ingredient.id).where(
                            Ingredient.id.in_(ingredient_ids), Ingredient.kind == IngredientKind.NON_FOOD
                        )
                    )
                ).all()
            )
    out = []
    for page in pages:
        explained = explain_skip(page.payload, page.skipped_reason)
        blocking = blocking_terms(
            explained.cause, page.payload.get("ingredients") or [], terms, non_food_ids
        )
        out.append(
            SkippedPageOut(
                id=page.id, url=page.url, title=_page_title(page),
                cause=explained.cause.value, non_food_name=explained.non_food_name,
                requeueable=explained.requeueable,
                waiting_cooking_events=len(page.payload.get(COOKING_EVENTS_KEY) or []),
                blocking_terms=[
                    BlockingTermOut(id=t.id, name=t.display_name) for t in blocking[:3]
                ],
                blocking_total=len(blocking),
            )
        )
    return SkippedPagesOut(total=total, pages=out)


@router.post("/pages/{page_id:uuid}/requeue", response_model=RequeueOut)
async def requeue_skipped(
    page_id: uuid.UUID, session: AsyncSession = Depends(get_session)
) -> RequeueOut:
    """Rimette in coda una pagina scartata, la materializza subito, e dice com'è finita.

    La risposta si costruisce prima del `commit`: dopo, la pagina potrebbe essere
    scaduta nella sessione, e rileggerla in un contesto asincrono fallirebbe.
    """
    page = await get_page(session, page_id)
    if page is None or page.source != GIALLOZAFFERANO:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "pagina inesistente")
    try:
        done = await requeue_page(session, page)
    except NotRequeueable as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, exc.message) from exc
    out = RequeueOut(
        outcome=done.outcome, title=_page_title(page), url=page.url,
        recipe_id=done.recipe_id, cooking_relinked=done.cooking_relinked,
        cause=done.skip.cause.value if done.skip else None,
        non_food_name=done.skip.non_food_name if done.skip else None,
        waiting_terms=done.waiting_terms,
    )
    await session.commit()
    return out
