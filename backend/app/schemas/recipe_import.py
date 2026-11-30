import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

from app.db.models.ingredient import IngredientCategory
from app.domain.rules import IngredientRole


class ImportStatusOut(BaseModel):
    fetched: int
    pending_recipes: int
    imported: int
    skipped: int
    pending_terms: int


class SuggestionOut(BaseModel):
    ingredient_id: uuid.UUID
    name: str
    certain: bool


class TermOut(BaseModel):
    id: uuid.UUID
    display_name: str
    occurrences: int
    suggestion: SuggestionOut | None
    # qualche titolo in attesa: «Scorza di limone» si giudica diversamente in una
    # torta e in un arrosto
    waiting_titles: list[str]
    # Valorizzati solo per un termine già deciso. Servono all'elenco della revisione,
    # che deve dire in una riga cosa è stato fatto: «Rigatoni → pasta», «Acqua →
    # ignorato». `decided_action` distingue solo "map" da "ignored"; se annullare un
    # "map" cancella l'ingrediente nato dall'import lo dice `created_ingredient` —
    # scritto alla decisione dal 2026-09-28, NULL per quelle di prima, e passato a un
    # altro termine quando il creatore viene annullato (vedi la colonna in
    # `app/db/models/recipe_import.py` e `_decided_action` in `app/api/imports.py`).
    decided_by: str | None = None
    decided_action: Literal["map", "ignored"] | None = None
    decided_name: str | None = None
    created_ingredient: bool | None = None
    # Quando la decisione è stata presa. La schermata mette in un elenco solo le
    # decisioni dell'AI e quelle a mano (R11), e le ordina con questa data: senza,
    # due elenchi già ordinati ciascuno per conto suo non si fondono.
    decided_at: datetime | None = None


class DecideRequest(BaseModel):
    """`term_ids` assente significa «tutti quelli in coda».

    È il caso normale: il bottone della schermata non ha una selezione da mandare, e
    obbligarlo a costruirla lo farebbe sbagliare appena la coda si accorcia sotto di
    lui. La lista esiste per chi vuole insistere su un termine preciso.
    """

    term_ids: list[uuid.UUID] | None = Field(default=None, max_length=200)


class DecideOut(BaseModel):
    applied: int
    created: int
    ignored: int
    still_pending: int
    # le ricette entrate grazie a queste decisioni: è il numero che rende il
    # riconoscimento un lavoro con un risultato visibile
    unlocked: int
    remaining_terms: int
    # il giro si è fermato a metà per un guasto terminale dell'AI (credito, chiave,
    # limite di frequenza): la frase da mostrare accanto a quel che è stato deciso
    stopped_notice: str | None = None


class TermDecisionIn(BaseModel):
    """Le tre azioni in un solo corpo: l'API le distingue su `action`.

    Un corpo per azione avrebbe significato tre rotte per una decisione sola, e tre
    posti da cui far partire la materializzazione.
    """

    action: Literal["map", "create", "ignore"]
    ingredient_id: uuid.UUID | None = None
    name: str | None = Field(default=None, max_length=120)
    display_name: str | None = Field(default=None, max_length=120)
    category: IngredientCategory | None = None
    role_override: IngredientRole | None = None


class DecisionOut(BaseModel):
    unlocked: int
    remaining_terms: int


class UndoOut(BaseModel):
    recipes_requeued: int
    ingredient_deleted: bool
    remaining_terms: int
    # R10: le ricette tue che contengono il termine, lasciate come sono
    adopted_untouched: int = 0
    ingredient_kept_for_adopted: bool = False


# Perché una pagina è scartata, in un codice (spec 2026-10-09-scartate-in-coda §3.1): i
# valori di `SkipCause` in `app/services/recipe_import/materialize.py`. Le parole le
# scrive la schermata.
SkipCauseName = Literal["unreadable", "all_ignored", "non_food", "other"]


class BlockingTermOut(BaseModel):
    id: uuid.UUID
    # il `display_name` del termine
    name: str


class SkippedPageOut(BaseModel):
    id: uuid.UUID
    url: str
    # il titolo della ricetta; None per una pagina illeggibile, che non ne ha
    title: str | None
    cause: SkipCauseName
    non_food_name: str | None
    # falso per una pagina illeggibile: rimetterla in coda non cambierebbe niente
    requeueable: bool
    # le cotture registrate che aspettano nel `payload` la ricetta di questa pagina
    waiting_cooking_events: int
    # i termini che la tengono scartata (al più tre) e quanti sono in tutto: annullare
    # la decisione di uno solo basta a sbloccarla
    blocking_terms: list[BlockingTermOut]
    blocking_total: int


class SkippedPagesOut(BaseModel):
    total: int
    pages: list[SkippedPageOut]


class RequeueOut(BaseModel):
    """Com'è finita la pagina rimessa in coda: entrata, di nuovo scartata, o in attesa
    di termini ancora da decidere."""

    outcome: Literal["imported", "skipped", "waiting"]
    title: str | None
    url: str
    recipe_id: uuid.UUID | None
    cooking_relinked: int
    cause: SkipCauseName | None
    non_food_name: str | None
    waiting_terms: list[str]
