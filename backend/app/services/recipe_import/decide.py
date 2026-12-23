"""Il riconoscimento degli ingredienti sconosciuti, con un LLM che decide.

Quattro passi, e l'ordine di esecuzione non è quello in cui si leggono qui:

1. il filtro deterministico sta in `terms.py`, in `sync_terms`: un termine che
   coincide con un nostro nome o alias si decide da sé, senza chiamare nessuno. Solo
   ciò che resta `pending` arriva qui;
2. **fan-out** — `decide_one` per ogni termine, in parallelo, senza scrivere;
3. **collasso** — una chiamata sola sui soli `create`, senza scrivere;
4. **fan-in** — le scritture, in sequenza.

Una chiamata per termine e non un lotto unico: era la misura su Gemma, un MoE da 3,8
miliardi di parametri attivi che su un array di 40 elementi si sfaldava. Su Haiku il lotto
potrebbe reggere, ma è da misurare (idea nel backlog); con la cache sull'anagrafica la
chiamata per termine costa poco più del termine stesso.
"""

import asyncio
import json
import logging
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime

from anthropic import AsyncAnthropic
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.db.models.ingredient import NAME_MAX_LENGTH, Ingredient, IngredientCategory
from app.db.models.recipe_import import ImportTerm, TermDecision
from app.domain.rules import IngredientKind, kind_for_category
from app.repositories.llm_calls import record_llm_call
from app.services.llm import (
    CLASSIFY,
    CallProfile,
    LlmCallSite,
    LlmUnavailable,
    LlmUsage,
    complete_json,
    ensure_llm_configured,
    open_client,
)

logger = logging.getLogger(__name__)

TERM_MAX_TOKENS = 300  # una decisione sola: qui sopra c'è solo spazio per divagare

TERM_SYSTEM_PROMPT = """Sei un aiuto per mettere in ordine un'anagrafica di ingredienti. Ricevi UN nome di ingrediente preso da un sito di cucina, e l'anagrafica di un'app di dispensa. Scegli UNA delle tre azioni.

- "map": è lo stesso ingrediente di uno che esiste già in anagrafica, scritto più in dettaglio. "Rigatoni" è pasta, "Latte intero" è latte. Metti in "ingredient" il nome canonico esistente, scritto identico.
- "create": è un ingrediente generico che l'anagrafica non ha. Metti in "name" il nome canonico in italiano minuscolo e singolare, in "display_name" il nome da mostrare, in "category" una delle categorie che ti passo, scritta identica.
- "ignore": non è qualcosa che si tiene in dispensa. L'acqua, il ghiaccio, l'acqua per la cottura.

Regole:
- Preferisci "map" quando l'ingrediente esiste già: un'anagrafica con venti formati di pasta non sa più dire cosa c'è in casa.
- I campi che non servono all'azione scelta valgono null.
- Non inserire valori nutrizionali, calorie o macronutrienti.
"""

TERM_SCHEMA = {
    "type": "object",
    "properties": {
        "action": {"type": "string", "enum": ["map", "create", "ignore"]},
        "ingredient": {"anyOf": [{"type": "string"}, {"type": "null"}]},
        "name": {"anyOf": [{"type": "string"}, {"type": "null"}]},
        "display_name": {"anyOf": [{"type": "string"}, {"type": "null"}]},
        "category": {"anyOf": [{"type": "string"}, {"type": "null"}]},
    },
    # Vincolo delle structured outputs: ogni proprietà in `required`, `additionalProperties`
    # a false; i campi di una sola azione sono un `anyOf` con `null`, non opzionali.
    "required": ["action", "ingredient", "name", "display_name", "category"],
    "additionalProperties": False,
}

# Solo alimentari: questo modulo decide i termini di un ricettario, e una voce non
# alimentare qui sarebbe un ingrediente che nessuna ricetta potrà mai usare (la
# guardia sta in create_recipe). L'elenco si restringe qui, dove è già costruito,
# e non nel prompt: la stessa costante è insieme l'offerta al modello (riga 124) e
# il controllo della risposta (riga 213), e due elenchi separati si scollerebbero —
# a scollarsi per prima sarebbe la validazione, cioè la metà che protegge.
CATEGORIES = frozenset(
    str(value)
    for value in IngredientCategory
    if kind_for_category(str(value)) is IngredientKind.FOOD
)


@dataclass(frozen=True)
class Registry:
    """L'anagrafica in una forma che sta in un prompt e si interroga senza database.

    Si carica una volta per lotto e non una per termine: con N chiamate in parallelo
    sarebbero N letture identiche della stessa tabella.
    """

    by_name: dict[str, uuid.UUID]
    name_by_id: dict[uuid.UUID, str]
    entries: list[tuple[str, str]]  # (nome, categoria), ordinati per nome
    # La stessa lettura che popola `entries`, indicizzata per id: serve a
    # `_verified_proposal` per dedurre il `kind` di un ingrediente esistente senza
    # un secondo giro sul database. Non un secondo elenco di reparti — la sola
    # partizione vera resta `kind_for_category`.
    category_by_id: dict[uuid.UUID, str]


async def load_registry(session: AsyncSession) -> Registry:
    rows = list(
        (
            await session.execute(
                select(Ingredient.id, Ingredient.name, Ingredient.category).order_by(
                    Ingredient.name
                )
            )
        ).all()
    )
    return Registry(
        by_name={name: ingredient_id for ingredient_id, name, _ in rows},
        name_by_id={ingredient_id: name for ingredient_id, name, _ in rows},
        entries=[(name, category) for _, name, category in rows],
        category_by_id={ingredient_id: category for ingredient_id, _, category in rows},
    )


@dataclass(frozen=True)
class TermDecisionProposal:
    term_id: uuid.UUID
    action: str
    ingredient_id: uuid.UUID | None = None
    name: str | None = None
    display_name: str | None = None
    category: str | None = None


TERM_CONTEXT_INTRO = "L'anagrafica e le categorie, in JSON. Il nome da decidere arriva nel messaggio."


def term_system(registry: Registry) -> str:
    """Il prompt di sistema dei termini: le regole, l'anagrafica e le categorie.

    Uguale per ogni termine del lotto, ed è per questo che sta qui e non nella
    domanda: è il prefisso che si mette in cache.
    """
    contesto = json.dumps(
        {
            "anagrafica": [{"nome": name, "categoria": category} for name, category in registry.entries],
            "categorie": sorted(CATEGORIES),
        },
        ensure_ascii=False,
    )
    return f"{TERM_SYSTEM_PROMPT}\n{TERM_CONTEXT_INTRO}\n{contesto}"


def term_question(term: ImportTerm) -> str:
    return json.dumps({"termine": term.display_name}, ensure_ascii=False)


@dataclass(frozen=True)
class Spesa:
    """Una chiamata avvenuta e quel che è costata. `ok` distingue il modello giù."""

    call_site: LlmCallSite
    usage: LlmUsage
    ok: bool


@dataclass(frozen=True)
class TermAnswer:
    """Quel che una domanda ha prodotto: la proposta, e quanto è costata.

    Le due cose viaggiano insieme perché una risposta inapplicabile costa esattamente
    come una buona: se l'uso tornasse solo con le proposte valide, la torta delle spese
    nasconderebbe proprio i giri che si vogliono scoprire, quelli che pagano e non
    concludono.
    """

    proposal: "TermDecisionProposal | None"
    usage: LlmUsage


async def decide_one(
    session: AsyncSession,
    term: ImportTerm,
    registry: Registry,
    client: AsyncAnthropic | None = None,
    *,
    profile: CallProfile = CLASSIFY,
) -> TermAnswer:
    """Una decisione verificata per questo termine, o `None` se non è verificabile.

    `None` non è un guasto: è «il modello ha risposto qualcosa che non posso
    applicare», e il termine resta in coda. `LlmUnavailable` invece risale: chi
    orchestra deve poter distinguere «il modello è giù» da «il modello ha detto una
    cosa inutilizzabile», perché la prima si ritenta e la seconda no.

    `session` non serve oggi alla verifica — il registro basta — ed è nella firma
    perché il chiamante ce l'ha già e perché il collasso e l'applicazione la vogliono:
    una firma diversa per ognuno dei tre passi renderebbe il fan-out più difficile da
    leggere di quanto valga.
    """
    esito = await complete_json(
        call_site=LlmCallSite.TERM_DECISION,
        system=term_system(registry),
        user=term_question(term),
        schema=TERM_SCHEMA,
        max_tokens=TERM_MAX_TOKENS,
        profile=profile,
        cache_system=True,
        client=client,
    )
    return TermAnswer(
        proposal=_verified_proposal(esito.data, term, registry), usage=esito.usage
    )


def _mapped_proposal(
    term_id: uuid.UUID, ingredient_id: uuid.UUID, registry: Registry
) -> TermDecisionProposal | None:
    """La proposta «map» su un ingrediente esistente, o `None` se non è alimentare.

    Punto unico per le due strade che finiscono su un ingrediente già in anagrafica:
    il `map` diretto del modello, e il `create` che qui sotto si scopre essere un
    doppione e si riscrive come `map`. Un `map` su una voce non alimentare non è
    diverso da un `create` sotto un reparto non alimentare — è la stessa risposta
    non verificabile, e la stessa regola di CLAUDE.md la rifiuta: il termine resta
    in coda.
    """
    if kind_for_category(registry.category_by_id.get(ingredient_id, "")) is IngredientKind.NON_FOOD:
        return None
    return TermDecisionProposal(
        term_id=term_id, action="map", ingredient_id=ingredient_id,
        name=registry.name_by_id.get(ingredient_id),
    )


def _verified_proposal(
    payload: dict, term: ImportTerm, registry: Registry
) -> TermDecisionProposal | None:
    """La proposta che questa risposta autorizza, o `None`.

    Separata dalla domanda perché sono due cose diverse: una fa rete e costa, l'altra
    è pura e si prova senza. La verifica contro l'anagrafica vera è la regola che
    sopravvive intatta dalla spec del 2026-09-12: una risposta che non si può
    verificare non si applica.
    """
    action = payload.get("action")

    if action == "ignore":
        return TermDecisionProposal(term_id=term.id, action="ignore")

    if action == "map":
        name = str(payload.get("ingredient") or "").strip().lower()
        ingredient_id = registry.by_name.get(name)
        if ingredient_id is None:
            return None  # un ingrediente che non esiste non è una proposta
        return _mapped_proposal(term.id, ingredient_id, registry)

    if action == "create":
        name = str(payload.get("name") or "").strip().lower()
        category = str(payload.get("category") or "").strip().lower()
        if not name or category not in CATEGORIES:
            return None
        existing = registry.by_name.get(name)
        if existing is not None:
            # Un `create` di un nome che l'anagrafica ha già: il 409 lo rifiuterebbe a
            # ogni tentativo. Ma la carta verificata non è il `create` sbagliato, è il
            # `map` che il modello avrebbe dovuto scegliere — e id e nome canonico li
            # abbiamo già, dalla stessa ricerca che verifica un `map` vero.
            return _mapped_proposal(term.id, existing, registry)
        return TermDecisionProposal(
            term_id=term.id, action="create", name=name,
            display_name=str(payload.get("display_name") or name).strip(),
            category=category,
        )

    return None  # un'azione che non conosco


COLLAPSE_MAX_TOKENS = 800

COLLAPSE_SYSTEM_PROMPT = """Sei un aiuto per mettere in ordine un'anagrafica di ingredienti di un'app di dispensa, che serve a rispondere «ce l'ho in casa?».

Ricevi una lista di nomi di ingredienti che stanno per essere aggiunti, e per ognuno i nomi già presenti in anagrafica che gli assomigliano. Raggruppa i nomi che sono lo stesso ingrediente.

Per ogni gruppo:
- "canonical": il nome che sopravvive. Deve essere uno dei nomi che ti passo — fra quelli nuovi o fra quelli già in anagrafica. Non inventarne uno terzo.
- "merge": i nomi nuovi che diventano varianti di quel canonico. Solo nomi presenti nella lista che ti ho dato.

Regole:
- Raggruppa solo ciò che in cucina è la stessa cosa. "Salmone" e "Salmone selvaggio" sì. "Cipolla" e "Cipollotto" NO: sono ingredienti diversi.
- Nel dubbio non raggruppare: due ingredienti in più si correggono, una distinzione perduta no.
- Se non c'è niente da raggruppare, torna una lista vuota.
- Non inserire valori nutrizionali.
"""

COLLAPSE_SCHEMA = {
    "type": "object",
    "properties": {
        "groups": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "canonical": {"type": "string"},
                    "merge": {"type": "array", "items": {"type": "string"}},
                },
                "required": ["canonical", "merge"],
                "additionalProperties": False,
            },
        }
    },
    "required": ["groups"],
    "additionalProperties": False,
}

NEIGHBOURS_PER_NAME = 3


async def collapse_creates(
    session: AsyncSession,
    proposals: list[TermDecisionProposal],
    registry: Registry,
    client: AsyncAnthropic | None = None,
    *,
    profile: CallProfile = CLASSIFY,
    deadline_at: float | None = None,
) -> tuple[list[TermDecisionProposal], Spesa | None]:
    """Unisce i `create` che sono lo stesso ingrediente. Non scrive niente.

    Torna anche la spesa della chiamata, o `None` quando non ne ha fatta nessuna: un
    collasso saltato non deve comparire nella torta come un costo a zero, perché non
    è un costo — è un'assenza di chiamata.

    Copre due rischi in una chiamata: nuovo contro nuovo (che nessuna delle chiamate
    parallele poteva vedere) e nuovo contro esistente (che `decide_one` avrebbe dovuto
    prendere, e che un modello con 3,8 miliardi di parametri attivi a volte non
    prende).

    I vicini si trovano con `search_ingredients`, la ricerca per trigrammi che è già
    la primitiva di somiglianza del progetto: al modello arriva un input minuscolo e
    non l'anagrafica intera.

    Zero chiamate quando non c'è niente da chiedere: nessun `create`, oppure un solo
    `create` la cui ricerca per trigrammi non trova nessun vicino — né fra i nuovi (non
    ce ne sono altri) né in anagrafica (nessuna riga simile). Un solo `create` con un
    vicino in anagrafica invece chiama comunque: è esattamente il caso «nuovo contro
    esistente» che `decide_one` avrebbe dovuto prendere e a volte non prende.

    Un guasto del modello non perde il lotto: si tornano le proposte come sono
    arrivate. Il collasso è una rifinitura, e far cadere N decisioni buone per una
    chiamata andata male sarebbe il contrario di quel che serve.

    `deadline_at` (l'ora del ciclo di eventi) limita la sola chiamata, non la ricerca dei
    vicini: una lettura cancellata a metà lascerebbe la sessione rotta. Allo scadere è
    come il guasto: le proposte tornano come sono arrivate, con la spesa fallita e senza
    costo, perché la chiamata è partita e forse è pagata (decisione 7 del piano
    2026-12-14). Con la scadenza già passata la chiamata non parte, e non c'è spesa.
    """
    from app.repositories.ingredients import search_ingredients

    creates = [p for p in proposals if p.action == "create" and p.name]
    if not creates:
        return list(proposals), None

    proposed = {p.name: p for p in creates if p.name}
    neighbours: dict[str, list[str]] = {}
    for name in proposed:
        found = await search_ingredients(session, name, limit=NEIGHBOURS_PER_NAME)
        neighbours[name] = [ingredient.name for ingredient in found]

    if len(proposed) < 2 and not any(neighbours.values()):
        return list(proposals), None  # niente con cui collassare, né fra i nuovi né in anagrafica

    question = json.dumps(
        {
            "nuovi": [
                {"nome": name, "simili_in_anagrafica": neighbours[name]} for name in proposed
            ]
        },
        ensure_ascii=False,
    )

    if deadline_at is not None and asyncio.get_running_loop().time() >= deadline_at:
        # il tempo è finito prima di cominciare: niente chiamata, invece di una che parte
        # e si cancella subito
        logger.warning("scadenza prima del collasso: le proposte restano separate")
        return list(proposals), None

    try:
        async with asyncio.timeout_at(deadline_at):
            esito = await complete_json(
                call_site=LlmCallSite.TERM_COLLAPSE,
                system=COLLAPSE_SYSTEM_PROMPT,
                user=question,
                schema=COLLAPSE_SCHEMA,
                max_tokens=COLLAPSE_MAX_TOKENS,
                profile=profile,
                client=client,
            )
    except TimeoutError:
        # partita e fermata: forse pagata, e la riga la conta senza costo (decisione 7)
        logger.warning("scadenza del collasso: le proposte restano separate")
        return list(proposals), Spesa(LlmCallSite.TERM_COLLAPSE, LlmUsage(), ok=False)
    except LlmUnavailable as exc:
        return list(proposals), Spesa(LlmCallSite.TERM_COLLAPSE, exc.usage, ok=False)

    spesa = Spesa(LlmCallSite.TERM_COLLAPSE, esito.usage, ok=True)
    payload = esito.data
    groups = payload.get("groups")
    if not isinstance(groups, list):
        return list(proposals), spesa

    # Chiave per `term_id`, non per nome: due termini distinti possono proporre lo
    # stesso `create` («Salmone selvaggio» e «Filetto di salmone selvaggio» riducono
    # entrambi a `name="salmone selvaggio"`). Con una chiave per nome, se quel nome
    # perde in un gruppo, entrambe le proposte verrebbero sostituite dallo stesso
    # oggetto: uno dei due `term_id` sparirebbe dal risultato e l'altro comparirebbe
    # due volte, facendo applicare — e contare — la stessa decisione due volte al
    # passo che scrive.
    merged: dict[uuid.UUID, TermDecisionProposal] = {}
    for group in groups:
        if not isinstance(group, dict):
            continue
        canonical = str(group.get("canonical") or "").strip().lower()
        names = group.get("merge")
        if not canonical or not isinstance(names, list):
            continue

        # il canonico deve essere qualcosa che esiste o che stiamo creando: un terzo
        # nome inventato fa scartare il gruppo, e i nomi restano separati
        existing_id = registry.by_name.get(canonical)
        if canonical not in proposed and existing_id is None:
            continue

        winner = proposed.get(canonical)
        for raw in names:
            name = str(raw or "").strip().lower()
            if name == canonical or name not in proposed:
                continue  # un nome che nessuno ha proposto non si accorpa
            # Il gruppo del modello parla di nomi, non di `term_id`: `proposed[name]`
            # ne indicherebbe uno solo, ma più termini possono aver proposto lo stesso
            # `create` (sopra). Il merge va scritto per ciascuno di essi, non per uno
            # a caso — altrimenti il secondo resterebbe un `create` con un nome che il
            # collasso ha appena deciso di non tenere.
            for losing in (p for p in creates if p.name == name):
                merged[losing.term_id] = TermDecisionProposal(
                    term_id=losing.term_id,
                    action="merge",
                    ingredient_id=existing_id,  # None quando il canonico è un `create` del lotto
                    name=canonical,
                    # Nome visibile e categoria sono quelli del **vincitore**, non del nome
                    # che perde. Quando il canonico è un `create` dello stesso lotto, il
                    # fan-in può trovarsi a creare l'ingrediente partendo da questa
                    # proposta — dipende da quale delle due incontra prima — e con
                    # l'etichetta del perdente nascerebbe «salmone» con nome visibile
                    # «Salmone selvaggio». Prenderli dal vincitore rende il risultato
                    # indipendente dall'ordine, che è la sola forma in cui è corretto.
                    display_name=(
                        winner.display_name if winner is not None else canonical.capitalize()
                    ),
                    category=winner.category if winner is not None else losing.category,
                )

    out: list[TermDecisionProposal] = []
    for proposal in proposals:
        replacement = merged.get(proposal.term_id) if proposal.action == "create" else None
        out.append(replacement if replacement is not None else proposal)
    return out, spesa


# `ingredients.name` e `ingredients.display_name` sono `String(NAME_MAX_LENGTH)`. Non è
# una preferenza di stile: oltre quel limite l'insert è un errore del database in mezzo
# alla passata che scrive, e niente a monte lo rifiuta — `decide_one` controlla che il
# nome non sia vuoto e che la categoria sia una delle dodici, e si ferma. Il limite si
# legge dal modello, dove la colonna è dichiarata: due 120 scritti a mano si
# scollerebbero al primo allargamento.
def _fits(text: str | None) -> bool:
    return bool(text) and len(text.strip()) <= NAME_MAX_LENGTH


@dataclass(frozen=True)
class Decided:
    applied: int
    created: int
    ignored: int
    still_pending: int
    # il guasto terminale che ha fermato il giro (chiave, credito, limite di frequenza):
    # chi chiama lo mostra, perché «0 decisi» senza motivo è un vicolo cieco
    stopped: LlmUnavailable | None = None
    # i termini rimasti senza risposta perché la scadenza delle domande è arrivata prima:
    # cancellati in volo, o mai partiti. Restano in coda, e chi chiama lo dice
    timed_out: int = 0


async def decide_terms(
    session: AsyncSession,
    terms: list[ImportTerm],
    client: AsyncAnthropic | None = None,
    *,
    profile: CallProfile = CLASSIFY,
    ask_deadline_seconds: float | None = None,
    deadline_seconds: float | None = None,
) -> Decided:
    """Decide i termini in attesa e applica: fan-out, collasso, fan-in.

    Le domande partono insieme sotto un semaforo (`LLM_MAX_CONCURRENCY`); le
    **scritture** si applicano dopo, in sequenza e in ordine, rifacendo `match_name`
    prima di ogni `create`. Il parallelo è sulla rete, non sul database: due `create`
    dello stesso nome scritti insieme sarebbero un doppione o una violazione del
    vincolo, e in sequenza il secondo trova quello che il primo ha appena creato.
    Le scritture rileggono i termini col lucchetto, e uno deciso a mano intanto non si
    tocca: la persona vince su una risposta arrivata dopo di lei.

    Un guasto su un termine lascia in coda solo quel termine. `LlmUnavailable`
    risale solo quando **nessuna** chiamata è partita — manca la chiave — perché
    quello non è un intoppo: è una configurazione assente, e chi chiama la traduce in
    «decidi a mano».

    `ask_deadline_seconds` è il tempo delle **domande**, e solo loro: allo scadere quelle
    ancora in volo si cancellano, quelle non partite non partono, e i loro termini
    restano in coda (`Decided.timed_out`). Ognuna di quelle in volo ha la sua riga di
    spesa, fallita e senza costo; quelle mai partite no. Le risposte arrivate si tengono,
    e il collasso e le scritture vengono dopo, come senza scadenza. Si può cancellare a metà
    perché le domande non scrivono: tutto quel che tocca il database sta nella passata
    sequenziale più sotto. `None`, per i comandi, è nessuna scadenza.

    `deadline_seconds` è il tempo di domande e collasso insieme, contato dallo stesso
    istante: il collasso ha quel che resta. Un `retry-after` del server l'SDK lo
    rispetta senza tetto, e solo questa scadenza lo copre. Allo scadere le proposte
    restano come sono arrivate, come quando il collasso fallisce.
    """
    from app.repositories.ingredients import create_ingredient, remember_alias
    from app.services.ingredient_match import match_name

    if not terms:
        return Decided(applied=0, created=0, ignored=0, still_pending=0)

    # le due scadenze contano dallo stesso istante, l'ingresso qui
    started_at = asyncio.get_running_loop().time()

    def at(seconds: float | None) -> float | None:
        return started_at + seconds if seconds is not None else None

    # senza chiave si esce prima di aprire qualunque cosa: è la configurazione, non
    # un intoppo, e N fallimenti identici non sono più informativi di uno
    ensure_llm_configured()

    registry = await load_registry(session)
    # `max(1, ...)`: `LLM_MAX_CONCURRENCY` si scrive in `.env`, e a 0 (o negativo) il
    # semaforo non si aprirebbe mai — l'import resterebbe appeso per sempre, senza
    # timeout e senza errore, che è il guasto peggiore perché non si presenta. Un valore
    # assurdo degrada a una domanda per volta: lento, ma finisce e si vede.
    semaphore = asyncio.Semaphore(max(1, get_settings().llm_max_concurrency))

    # Raccolte durante il fan-out, scritte nella passata sequenziale più sotto. Una
    # `append` non fa I/O, quindi non si interlaccia con le altre coroutine; scrivere
    # sulla sessione da qui invece romperebbe l'invariante dichiarata in testa al
    # modulo, cioè che il fan-out non scrive.
    spese: list[Spesa] = []
    # il primo guasto terminale: dopo di lui le domande che non sono ancora partite non
    # partono, perché darebbero lo stesso esito (credito finito, chiave revocata)
    stopped: LlmUnavailable | None = None

    async def ask(term: ImportTerm, api: AsyncAnthropic) -> TermDecisionProposal | None:
        nonlocal stopped
        async with semaphore:
            if stopped is not None:
                return None
            try:
                answer = await decide_one(session, term, registry, client=api, profile=profile)
            except asyncio.CancelledError:
                # fermata dalla scadenza dopo essere partita: forse pagata, e la riga la
                # conta come le altre fallite, senza costo (decisione 7 del piano
                # 2026-12-14). Una domanda cancellata mentre aspetta il semaforo non è
                # una chiamata, e da qui non passa
                spese.append(Spesa(LlmCallSite.TERM_DECISION, LlmUsage(), ok=False))
                raise
            except LlmUnavailable as exc:
                spese.append(Spesa(LlmCallSite.TERM_DECISION, exc.usage, ok=False))
                if exc.terminal and stopped is None:
                    stopped = exc
                # questo termine resta in coda; gli altri non ne sanno niente. Il
                # livello resta warning e non error: un modello giù è un evento
                # atteso (timeout, 429), non un difetto nostro — ma deve pur
                # comparire da qualche parte, perché un lotto intero che fallisce
                # così riporta `applied=0` senza dire perché.
                logger.warning(
                    "termine %r (%s) non deciso, resta in coda: %s",
                    term.display_name, term.id, exc,
                )
                return None
            spese.append(Spesa(LlmCallSite.TERM_DECISION, answer.usage, ok=True))
            return answer.proposal

    owned = client is None
    api = client if client is not None else open_client()
    try:
        # `return_exceptions=True`: `ask` assorbe `LlmUnavailable`, ma il resto del
        # corpo di `decide_one` (e la lettura del termine per costruire la domanda) non
        # è coperto da niente, e un errore qualsiasi che risalisse dal gather
        # butterebbe le decisioni buone di tutto il lotto e chiuderebbe il client
        # condiviso nel `finally` con le altre chiamate ancora in volo — l'opposto
        # dell'isolamento del guasto per cui il fan-out esiste. Ciò che non è una
        # proposta vale «nessuna decisione»: quel termine resta in coda.
        #
        # Il primo termine parte da solo: richieste parallele con lo stesso prefisso non
        # leggono la cache che le altre stanno scrivendo (si legge solo dopo che la prima
        # risposta è cominciata), e otto scritture al primo giro costerebbero otto volte.
        # Il primo la scrive, gli altri la leggono.
        #
        # I task e non le coroutine, perché allo scadere servono uno per uno: la scadenza
        # cancella il `gather` in corso, che cancella i task ancora vivi, e un `gather`
        # cancellato non torna i risultati di quelli già finiti. Li tiene il task.
        tasks: list[asyncio.Task[TermDecisionProposal | None]] = []

        async def wave(batch: list[ImportTerm]) -> None:
            started = [asyncio.create_task(ask(term, api)) for term in batch]
            tasks.extend(started)
            await asyncio.gather(*started, return_exceptions=True)

        try:
            async with asyncio.timeout_at(at(ask_deadline_seconds)):
                await wave(terms[:1])
                # Se la prima non ha dato una proposta la cache dell'anagrafica non è
                # scritta: parte da sola anche la seconda. Non oltre, perché con l'AI
                # davvero giù una fila di domande una alla volta allungherebbe i
                # comandi a riga di comando, che non hanno scadenza.
                first = tasks[0] if tasks else None
                got_one = (
                    first is not None
                    and not first.cancelled()
                    and first.exception() is None
                    and isinstance(first.result(), TermDecisionProposal)
                )
                if not got_one and stopped is None:
                    await wave(terms[1:2])
                    await wave(terms[2:])
                else:
                    await wave(terms[1:])
        except TimeoutError:
            # chi non ha risposto resta in coda, e si conta qui sotto; la spesa delle
            # domande partite l'ha già raccolta `ask`
            pass
        # `tasks` segue l'ordine di `terms`; i termini oltre la sua lunghezza non sono
        # mai partiti. Un task cancellato e un termine mai chiesto sono la stessa cosa:
        # senza risposta per il tempo, e in coda.
        raw: list[object] = []
        timed_out = 0
        for n in range(len(terms)):
            task = tasks[n] if n < len(tasks) else None
            if task is not None and not task.done():
                # difensivo: dopo la `gather` ogni task è concluso. Uno vivo non si lascia
                # girare dietro le scritture: si cancella e si aspetta che lo sia
                task.cancel()
                await asyncio.wait([task])
            if task is None or task.cancelled():
                timed_out += 1
                raw.append(None)
            else:
                raw.append(task.exception() or task.result())
        if timed_out:
            logger.warning(
                "scadenza delle domande (%s s): %d termini senza risposta restano in coda",
                ask_deadline_seconds, timed_out,
            )
        # Un'eccezione qui non è un guasto del modello, è un difetto nostro — il
        # solo assorbimento sopra non la copre — e senza questo log un `decide_one`
        # rotto produce lo stesso `applied=0, still_pending=N` di un modello giù,
        # indistinguibile nei log perché finora non ce n'erano.
        for term, esito in zip(terms, raw):
            if isinstance(esito, BaseException):
                logger.error(
                    "errore inatteso decidendo il termine %r (%s)",
                    term.display_name, term.id, exc_info=esito,
                )
        proposals = [p for p in raw if isinstance(p, TermDecisionProposal)]
        if stopped is None:
            proposals, spesa_collasso = await collapse_creates(
                session, proposals, registry, client=api, profile=profile,
                deadline_at=at(deadline_seconds),
            )
            if spesa_collasso is not None:
                spese.append(spesa_collasso)
    finally:
        if owned:
            await api.close()

    # Prima riga della passata sequenziale: lo storico della spesa si scrive comunque,
    # anche se nessuna decisione risulterà applicabile. Le chiamate sono avvenute e
    # sono state pagate — legarle all'esito le nasconderebbe proprio nel caso che si
    # vuole scoprire, cioè un giro che costa e non conclude.
    for spesa in spese:
        await record_llm_call(
            session, call_site=spesa.call_site, usage=spesa.usage, ok=spesa.ok
        )

    # Tutti i termini del giro, riletti col lucchetto e in ordine di `id` (l'ordine dei
    # lucchetti della coda): le domande sono durate secondi o minuti, e intanto la persona
    # può averne deciso qualcuno dalla sua scheda. Tutti, anche quelli senza proposta,
    # perché `still_pending` conti su quel che il database dice ora. Qui sotto non parte
    # più nessuna chiamata di rete: i termini restano bloccati solo per le scritture.
    locked = list(
        (
            await session.execute(
                select(ImportTerm)
                .where(ImportTerm.id.in_([term.id for term in terms]))
                .order_by(ImportTerm.id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        ).scalars()
    )
    by_id = {term.id: term for term in locked}
    applied = created = ignored = 0

    for proposal in proposals:
        term = by_id.get(proposal.term_id)
        if term is None:
            continue
        if term.decision != TermDecision.PENDING:
            # decisione 6 del piano 2026-12-14: deciso a mano mentre l'AI rispondeva. Il
            # termine va a chi committa per primo, e la persona è arrivata prima
            continue

        if proposal.action == "ignore":
            term.decision = TermDecision.IGNORED
            term.ingredient_id = None
            term.created_ingredient = False
            # nessun alias: punterebbe a niente, e resterebbe
            ignored += 1
        else:
            # `merge` e `map` chiedono entrambi un ingrediente esistente; `create` lo
            # fa nascere. `match_name` si rifà qui, per ogni `create`, e il suo esito
            # vince sul registro caricato in cima: quel registro è stato letto prima
            # che partissero N chiamate parallele, quindi qui è già vecchio — e
            # `decide_one` confronta un nome nuovo solo con `ingredients.name`, mai
            # con gli alias, mentre `match_name` guarda entrambi. È così che un
            # `create: rigatoni` su un'anagrafica che ha «rigatoni» come alias di
            # «pasta» torna a essere il `map` che doveva essere, e così che il secondo
            # dei due `create` dello stesso nome trova quello che il primo ha appena
            # scritto.
            ingredient_id = proposal.ingredient_id
            created_here = False
            if ingredient_id is None and proposal.name:
                match = await match_name(session, proposal.name)
                if match.certain:
                    ingredient_id = match.ingredient_id
            if ingredient_id is None:
                if proposal.action not in ("create", "merge") or not proposal.name:
                    continue
                if not _fits(proposal.name) or not _fits(
                    proposal.display_name or proposal.name
                ):
                    # si rifiuta come ogni altra risposta non verificabile: il termine
                    # resta `pending` e lo raccoglie la coda umana
                    continue
                ingredient = await create_ingredient(
                    session,
                    name=proposal.name,
                    display_name=proposal.display_name or proposal.name,
                    category=proposal.category or "altro",
                )
                ingredient_id = ingredient.id
                created += 1
                created_here = True
                # Nasce qui, non in `load_registry`: senza questa riga la guardia
                # sotto non troverebbe il suo stesso id e rifiuterebbe un `create`
                # onesto di questa stessa passata. È quel che rende vero, un rigo
                # più sotto, che «assente da `category_by_id`» voglia dire proprio
                # «né nel registro né nato qui» — e non più «nato qui e non ancora
                # registrato».
                registry.category_by_id[ingredient_id] = ingredient.category

            # Collo di bottiglia comune alle due rotte che scavalcano
            # `_mapped_proposal`: il `merge` del collasso (`existing_id` preso da
            # `registry.by_name` senza controllo di kind) e il `create` che qui sopra
            # `match_name` ha appena risolto su un **alias**, cosa che
            # `registry.by_name` non vede mai perché è costruito solo su
            # `Ingredient.name`. Un id assente da `category_by_id` a questo punto non
            # è mai «nato in questa passata e non ancora registrato» — il ramo sopra
            # lo registra nell'istante in cui nasce — quindi è un id che questa
            # passata non ha mai visto: né nell'istantanea di `load_registry`, presa
            # prima che il fan-out partisse, né tra le proprie creazioni. `match_name`
            # rifà una SELECT dal vivo senza lock, quindi può risolvere su un
            # ingrediente nato per una scrittura concorrente fra le due letture — e di
            # quello questa passata non può dire il reparto. Si rifiuta come ogni
            # risposta non verificabile: il termine resta `pending` e lo raccoglie la
            # coda umana.
            categoria = registry.category_by_id.get(ingredient_id)
            if categoria is None or kind_for_category(categoria) is IngredientKind.NON_FOOD:
                continue

            term.decision = TermDecision.MAPPED
            term.ingredient_id = ingredient_id
            # l'annullamento cancella l'ingrediente solo se è nato qui
            term.created_ingredient = created_here
            # `import_terms.display_name` è `String(200)` e `alias` è `String(120)`: un
            # termine lunghissimo si decide comunque e l'alias si salta, perché la
            # decisione vive su `import_terms` e perderla sarebbe sproporzionato —
            # l'aggancio è buono, è l'etichetta permanente che non entra nella colonna.
            # Il rifiuto lo fa `remember_alias`, che torna `False`: farlo qui lascerebbe
            # scoperta la decisione umana, che chiama la stessa funzione.
            await remember_alias(session, ingredient_id, term.display_name)

        # `role_override` sta nell'elenco della spec §4.3 dei campi che ogni decisione
        # applicata scrive, e il Task 10 lo riporta a `NULL` annullando: l'AI non
        # propone ruoli, quindi il valore è `None` — scritto e non solo lasciato stare,
        # perché chi confronta i due elenchi non deve trovarci una differenza da
        # spiegare.
        term.role_override = None
        term.decided_by = "ai"
        term.decided_at = datetime.now(UTC)
        applied += 1

    await session.flush()
    still_pending = sum(1 for term in locked if term.decision == TermDecision.PENDING)
    return Decided(
        applied=applied,
        created=created,
        ignored=ignored,
        still_pending=still_pending,
        stopped=stopped,
        timed_out=timed_out,
    )
