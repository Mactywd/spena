import { useEffect, useRef, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useSearchParams } from "react-router-dom";
import { ApiError } from "../../api/client";
import { aiNoticeOf } from "../../api/aiNotice";
import { useDebounced } from "../../hooks/useDebounced";
import { defaultQueryRetryPredicate } from "../../lib/queryRetry";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { Screen } from "../../components/ui/Screen";
import { useNotice } from "../../components/ui/noticeContext";
import type { DecideResult, ImportTerm } from "../../domain/types";
import {
  decideTerm,
  DECISIONS_LIMIT,
  decideWithAi,
  fetchImportStatus,
  fetchImportTerm,
  fetchImportTerms,
  searchDecidedTerms,
  undoTerm,
} from "./api";
import { DecidedTermRow } from "./DecidedTermRow";
import { SkippedPages } from "./SkippedPages";
import { TermCard, type Decision } from "./TermCard";

/** Il messaggio da mostrare quando una decisione fallisce.
 *
 * Un 4xx porta nel suo `detail` (già in `ApiError.message` grazie ad
 * `apiFetch`) il motivo vero — per esempio un 409 che dice "collega il termine
 * invece di creare un duplicato" quando l'utente rinomina "Sale fino" nel
 * generico "sale". Mostrarlo è l'unica cosa che gli dice dov'è l'uscita: la
 * frase generica ("riprova") lo rimanda a riprovare la stessa azione che ha
 * già fallito. Un 5xx o una rete caduta non hanno un `detail` utile, quindi
 * restano sulla frase generica — che lì è vera.
 */
function decisionErrorMessage(error: unknown): string {
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
    return error.message;
  }
  return "Non sono riuscito a registrare la decisione. Niente è andato perso: riprova.";
}

/** Il messaggio da mostrare quando annullare una decisione fallisce.
 *
 * Dalla S9 non c'è più un 409 che chiede conferma: le cotture delle ricette rifatte
 * si ri-legano, quindi annullare non scollega niente. Da qui passano i rifiuti veri —
 * il 409 del termine già in coda, che nel suo `detail` dice perché — e i guasti. È un
 * 4xx come quello di `decisionErrorMessage`: stessa forma, stesso motivo per
 * mostrarlo verbatim.
 */
function undoErrorMessage(error: unknown): string {
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
    return error.message;
  }
  return "Non sono riuscito ad annullare la decisione. Niente è andato perso: riprova.";
}

/** Cosa dire dopo un giro dell'AI sulla coda.
 *
 * `applied` conta le decisioni prese in QUESTO giro; `still_pending` quante delle
 * proposte il modello non ha saputo giudicare. Uno zero in `applied` letto come "il
 * bottone non ha fatto niente" spinge a ripremerlo — un'altra chiamata a pagamento —
 * quando invece l'AI è girata e ha rinunciato su tutto quel che le era davanti: la
 * frase lo dice chiaro, e dice anche che i termini restano decidibili a mano qui
 * sotto, che è la via d'uscita che "mai un vicolo cieco" richiede.
 */
function unlockedSentence(unlocked: number): string {
  return unlocked === 0
    ? "Nessuna ricetta era in attesa solo di queste decisioni."
    : unlocked === 1
      ? "Sbloccata 1 ricetta."
      : `Sbloccate ${unlocked} ricette.`;
}

function decidedPart(applied: number): string {
  return applied === 1 ? "L'AI ha deciso 1 termine" : `L'AI ha deciso ${applied} termini`;
}

/** Quel che un giro fermato ha comunque fatto: i termini decisi e le ricette sbloccate,
 * senza dire cosa resta (lo dice la frase del server). */
function stoppedRunDone(result: DecideResult): string {
  return `${decidedPart(result.applied)}. ${unlockedSentence(result.unlocked)}`;
}

function aiRunMessage(result: DecideResult): string {
  const unlockedPart = unlockedSentence(result.unlocked);

  if (result.applied === 0) {
    return result.still_pending === 1
      ? "L'AI ha risposto ma non ha deciso il termine che le hai sottoposto: resta in coda, e si decide a mano qui sotto. Riprovare con l'AI costa un'altra chiamata al modello."
      : `L'AI ha risposto ma non ha deciso nessuno dei ${result.still_pending} termini che le hai sottoposto: restano in coda, e si decidono a mano qui sotto. Riprovare con l'AI costa un'altra chiamata al modello.`;
  }

  if (result.still_pending === 0) {
    return `L'AI ha deciso tutti i termini che le hai sottoposto. ${unlockedPart}`;
  }

  const decisePart = decidedPart(result.applied);
  const pendingPart =
    result.still_pending === 1
      ? "1 resta in coda: non l'ha saputo giudicare."
      : `${result.still_pending} restano in coda: non li ha saputi giudicare.`;
  return `${decisePart}, ${pendingPart} ${unlockedPart}`;
}

/** Cosa dire quando chiedere all'AI non riesce. Il `detail` di un 503 dell'AI è ora una
 * frase da schermo scritta nel backend, una per tipo di guasto (spec llm-haiku §5): se
 * c'è, si mostra seguita dalla strada a mano. Il nome della variabile non c'è più: è
 * nei log. Senza frase (un 503 d'altra origine, la rete) valgono le frasi di prima. */
function aiFailureMessage(error: unknown): string {
  const notice = aiNoticeOf(error);
  if (notice) return `${notice} Decidi a mano qui sotto: la coda funziona.`;
  if (error instanceof ApiError && error.status === 503)
    return "L'AI non è disponibile: decidi a mano qui sotto, la coda funziona.";
  return "Non sono riuscito a chiedere all'AI. Decidi a mano: la coda funziona.";
}

interface UndoSummary {
  recipesRequeued: number;
  ingredientDeleted: boolean;
  adoptedUntouched: number;
  ingredientKeptForAdopted: boolean;
}

/** L'esito di un annullamento riuscito: quante ricette sono tornate in coda, quante
 * ricette tue non ha toccato (R10), e che fine ha fatto l'ingrediente. Il backend lo
 * cancella solo se il termine ne possiede la cancellazione (`created_ingredient`: l'ha
 * creato, o l'ha ereditato dal creatore annullato) e niente altro lo usa, quindi
 * `ingredient_deleted` vero vuol dire proprio questo; e `ingredient_kept_for_adopted`
 * vuol dire che l'avrebbe cancellato, e che resta perché lo usa una ricetta resa tua
 * (spec R10 §4). «Creato dall'import» e non «creato da questa decisione»: vero in tutti
 * e due i casi. È l'unica cosa che dice cosa ha mosso l'unico
 * gesto distruttivo di questa schermata: senza dirlo qui, si scopre solo
 * nell'anagrafica o nel ricettario.
 */
function undoResultMessage({
  recipesRequeued,
  ingredientDeleted,
  adoptedUntouched,
  ingredientKeptForAdopted,
}: UndoSummary): string {
  const recipesPart =
    recipesRequeued === 0
      ? "Nessuna ricetta è tornata in coda."
      : recipesRequeued === 1
        ? "1 ricetta è tornata in coda."
        : `${recipesRequeued} ricette sono tornate in coda.`;
  const adoptedPart =
    adoptedUntouched === 0
      ? ""
      : adoptedUntouched === 1
        ? " 1 ricetta tua non è stata toccata."
        : ` ${adoptedUntouched} ricette tue non sono state toccate.`;
  const ingredientPart = ingredientDeleted
    ? " L'ingrediente creato dall'import è stato eliminato, perché nessun'altra cosa lo usava."
    : ingredientKeptForAdopted
      ? " L'ingrediente creato dall'import resta in anagrafica: lo usa una ricetta tua."
      : "";
  return `${recipesPart}${adoptedPart}${ingredientPart}`;
}

/** L'attesa prima che il testo cercato parta (la stessa dell'anagrafica). */
const SEARCH_DEBOUNCE_MS = 180;

/** Le decisioni dell'AI e quelle a mano in un elenco solo, dalla più recente.
 *
 * Ciascun elenco arriva già ordinato e tagliato a 50 dal backend; fusi, se ne
 * tengono di nuovo 50, così il tetto resta quello di prima e non raddoppia. Le 50
 * più recenti dell'unione stanno per forza fra le 50 più recenti di ciascun autore,
 * quindi il taglio non perde niente che dovrebbe vedersi. Una decisione senza data
 * (le più vecchie potrebbero non averla) va in fondo, come la mette il backend.
 */
function recentDecisions(byAi: ImportTerm[], byHand: ImportTerm[]): ImportTerm[] {
  const time = (term: ImportTerm) =>
    term.decided_at === null ? Number.NEGATIVE_INFINITY : Date.parse(term.decided_at);
  return [...byAi, ...byHand]
    .sort(
      (a, b) => time(b) - time(a) || a.display_name.localeCompare(b.display_name, "it")
    )
    .slice(0, DECISIONS_LIMIT);
}

/** La revisione dei termini dell'import.
 *
 * Una decisione per volta, e ogni decisione materializza subito le ricette che
 * aspettavano quel termine: il numero che torna è ciò che rende questa schermata un
 * lavoro con un risultato visibile invece di un modulo da compilare.
 *
 * L'AI decide in blocco su richiesta (`decideWithAi`), non termine per termine: le
 * sue decisioni si rivedono dall'elenco «Decisioni recenti» qui sotto, ognuna con il
 * suo annulla, invece che come proposte da confermare una a una. Nello stesso elenco
 * stanno le decisioni prese a mano, con lo stesso annulla (R11): si sbagliano
 * altrettanto, e una decisione a mano che sparisse dalla schermata si correggerebbe
 * solo dall'anagrafica.
 */
// Che una decisione l'abbia presa una persona o l'AI in blocco cambia cosa c'è da
// dire dopo: una sola frase condivisa tra le due o mostrerebbe contatori dell'AI
// dopo un tocco a mano, o appiattirebbe un giro dell'AI alla sola frase sbloccata,
// perdendo esattamente la distinzione che il punto 2 della revisione chiede.
type LastRun = { kind: "manual"; unlocked: number } | { kind: "ai"; result: DecideResult };

export function ImportQueueScreen() {
  const queryClient = useQueryClient();
  const notice = useNotice();
  const [lastRun, setLastRun] = useState<LastRun | null>(null);
  const [undoError, setUndoError] = useState<string | null>(null);
  // il termine appena annullato, finché la sua scheda non ha preso il fuoco (TermCard)
  const [arriving, setArriving] = useState<string | null>(null);

  const { data: queue = [], isLoading, isError } = useQuery({
    queryKey: ["import-terms"],
    queryFn: () => fetchImportTerms(),
  });

  // `?termine=<id>`: il termine a cui porta un rifiuto dell'anagrafica («annullalo in
  // coda»). Si legge per id e non si cerca fra quelli caricati: «Decisioni recenti»
  // ne tiene al più cento e nessuno deciso `auto`, e un termine deciso tempo fa non
  // ci sarebbe. Sotto la chiave `import-terms`, così ogni decisione e ogni
  // annullamento lo rileggono, e dopo un annulla la stessa riga diventa la scheda
  // per decidere di nuovo.
  const [searchParams] = useSearchParams();
  const focusId = searchParams.get("termine");
  const focus = useQuery({
    queryKey: ["import-terms", "focus", focusId],
    queryFn: () => fetchImportTerm(focusId ?? ""),
    enabled: focusId !== null,
    // un 404 è già la risposta — quel termine non c'è — e ritentarlo terrebbe la riga
    // che lo dice fuori vista per secondi; il resto si ritenta come ovunque
    retry: (count, error) =>
      !(error instanceof ApiError && error.status === 404) &&
      defaultQueryRetryPredicate(count, error),
  });
  const focused = focus.data ?? null;
  // il titolo della scheda a fuoco prende il fuoco una volta per ogni `?termine`
  // nuovo, non a ogni rilettura della stessa scheda
  const focusTitleRef = useRef<HTMLHeadingElement>(null);
  const focusedDone = useRef<string | null>(null);
  // la chiave cambia a ogni navigazione, anche verso lo stesso `?termine`: un secondo
  // clic su «Annulla «x»» per il termine già a fuoco lo riporta in vista
  const locationKey = useLocation().key;
  const focusedReady = focused !== null && focused.id === focusId;
  useEffect(() => {
    if (focusId === null) {
      focusedDone.current = null;
      return;
    }
    if (!focusedReady || focusedDone.current === locationKey) return;
    focusedDone.current = locationKey;
    const title = focusTitleRef.current;
    if (!title) return;
    title.focus();
    title.scrollIntoView?.({ block: "start" });
  }, [focusId, focusedReady, locationKey]);
  // una volta in cima, non anche più sotto: due schede dello stesso termine
  const terms = queue.filter((term) => term.id !== focused?.id);

  const { data: status } = useQuery({
    queryKey: ["import-status"],
    queryFn: fetchImportStatus,
  });

  // Le decisioni dell'AI e quelle a mano, le 50 più recenti di ciascuna: il
  // backend non ne conta il totale, quindi il sottotitolo qui sotto lo dice invece
  // di lasciare credere che l'elenco sia tutta la storia. Due richieste e non una
  // perché la rotta filtra per un autore solo; un guasto di una delle due lascia
  // comunque l'altra in vista.
  const { data: decidedByAi = [] } = useQuery({
    queryKey: ["import-terms", "ai"],
    queryFn: () => fetchImportTerms("ai"),
  });
  const { data: decidedByHand = [] } = useQuery({
    queryKey: ["import-terms", "human"],
    queryFn: () => fetchImportTerms("human"),
  });
  const decided = recentDecisions(decidedByAi, decidedByHand).filter(
    (term) => term.id !== focused?.id
  );

  // La ricerca fra tutte le decisioni, automatiche comprese. Quali combaciano lo dice il
  // server; qui si manda il testo pulito e da 2 lettere. Sotto `import-terms`, così ogni
  // decisione e ogni annullamento la rileggono.
  const [searchText, setSearchText] = useState("");
  const debounced = useDebounced(searchText, SEARCH_DEBOUNCE_MS).trim();
  const searching = debounced.length >= 2;
  const found = useQuery({
    queryKey: ["import-terms", "search", debounced],
    queryFn: () => searchDecidedTerms(debounced),
    enabled: searching,
    // fra una ricerca e la successiva resta l'elenco di prima, senza tornare alle recenti
    placeholderData: keepPreviousData,
  });
  // l'elenco trovato prende il posto delle recenti solo se è arrivato: se la ricerca non
  // risponde restano le recenti, mai un vuoto
  const showFound = searching && found.data !== undefined;
  const foundTerms = (found.data ?? []).filter((term) => term.id !== focused?.id);

  const askAi = useMutation({
    mutationFn: () => decideWithAi(),
    onSuccess: (result) => {
      setLastRun({ kind: "ai", result });
      queryClient.invalidateQueries({ queryKey: ["import-terms"] });
      queryClient.invalidateQueries({ queryKey: ["import-status"] });
      queryClient.invalidateQueries({ queryKey: ["recipes"] });
    },
  });

  const undo = useMutation({
    mutationFn: (termId: string) => undoTerm(termId),
    onMutate: () => {
      // un nuovo tentativo non deve restare sull'errore del precedente: senza
      // questo, annullare un secondo termine con successo lascerebbe in vista
      // l'alert del primo tentativo fallito
      setUndoError(null);
      setArriving(null);
    },
    onSuccess: (result, termId) => {
      // l'esito passa dall'avviso unico (spec T3 §4.7, dal giro: «Annulla parte senza
      // lapide»): la riga annullata sparisce dall'elenco, e la frase che dice cosa ha
      // disfatto sta dove stanno tutte le conferme. Senza azione: rifare la decisione è
      // decidere di nuovo, dalla scheda del termine appena tornato in coda.
      // `?? 0` e `?? false`: una risposta di un backend di prima di R10 non li porta, e
      // un `undefined` finirebbe scritto nella frase
      notice({
        text: undoResultMessage({
          recipesRequeued: result.recipes_requeued,
          ingredientDeleted: result.ingredient_deleted,
          adoptedUntouched: result.adopted_untouched ?? 0,
          ingredientKeptForAdopted: result.ingredient_kept_for_adopted ?? false,
        }),
      });
      setLastRun(null);
      setArriving(termId);
      queryClient.invalidateQueries({ queryKey: ["import-terms"] });
      queryClient.invalidateQueries({ queryKey: ["import-status"] });
      queryClient.invalidateQueries({ queryKey: ["recipes"] });
    },
    // ogni esito diverso dal successo è un rifiuto vero, e si vede
    onError: (error) => setUndoError(undoErrorMessage(error)),
  });

  const decide = useMutation({
    mutationFn: ({ termId, decision }: { termId: string; decision: Decision }) =>
      decideTerm(termId, decision),
    onSuccess: (result) => {
      setLastRun({ kind: "manual", unlocked: result.unlocked });
      // la coda e lo stato cambiano entrambi, e il ricettario è appena cresciuto:
      // senza questa riga l'utente torna a Ricette e non vede quel che ha sbloccato
      queryClient.invalidateQueries({ queryKey: ["import-terms"] });
      queryClient.invalidateQueries({ queryKey: ["import-status"] });
      queryClient.invalidateQueries({ queryKey: ["recipes"] });
    },
    onError: (error) => {
      // un 409 dice che la coda a video è vecchia (per esempio l'AI ha deciso quel
      // termine intanto): si rilegge, e la frase del server dice dove trovarlo
      if (error instanceof ApiError && error.status === 409) {
        queryClient.invalidateQueries({ queryKey: ["import-terms"] });
        queryClient.invalidateQueries({ queryKey: ["import-status"] });
      }
    },
  });

  return (
    <Screen title="Ingredienti da abbinare" back={{ to: "/ricette", label: "Ricette" }}>
      <p className="text-sm text-ink-soft">
        Ogni nome deciso vale per sempre, e le ricette che lo aspettavano entrano nel
        ricettario da sé.
      </p>

      {status && status.pending_recipes > 0 && (
        <p className="pt-1 text-xs text-ink-faint">
          {status.pending_recipes === 1
            ? "1 ricetta scaricata aspetta"
            : `${status.pending_recipes} ricette scaricate aspettano`}
          ,{" "}
          {status.imported === 1 ? "1 è già dentro" : `${status.imported} sono già dentro`}.
        </p>
      )}

      {lastRun?.kind === "manual" && (
        <p className="pt-2 text-sm font-medium text-brand">
          {lastRun.unlocked === 0
            ? "Decisione registrata: nessuna ricetta era in attesa solo di questa."
            : lastRun.unlocked === 1
              ? "Sbloccata 1 ricetta."
              : `Sbloccate ${lastRun.unlocked} ricette.`}
        </p>
      )}

      {lastRun?.kind === "ai" && (
        <>
          {lastRun.result.stopped_notice ? (
            <Alert tone="degraded" className="pt-2">
              {lastRun.result.stopped_notice}
              {lastRun.result.applied > 0 && (
                <>
                  <br />
                  {stoppedRunDone(lastRun.result)}
                </>
              )}
            </Alert>
          ) : (
            <p className="pt-2 text-sm font-medium text-brand">{aiRunMessage(lastRun.result)}</p>
          )}
        </>
      )}

      {decide.isError && (
        <Alert className="pt-2">{decisionErrorMessage(decide.error)}</Alert>
      )}

      {undoError && <Alert className="pt-2">{undoError}</Alert>}

      {focused && (
        <section aria-labelledby="termine-a-fuoco" className="pt-4">
          <h2
            id="termine-a-fuoco"
            ref={focusTitleRef}
            tabIndex={-1}
            className="text-sm font-medium text-ink-soft outline-none"
          >
            Il termine che cercavi
          </h2>
          <ul className="pt-2">
            {focused.decided_action === null ? (
              <TermCard
                key={`${focused.id}-in-coda`}
                term={focused}
                suggestionName={focused.suggestion?.name ?? null}
                pending={decide.isPending}
                onDecide={(decision) => decide.mutate({ termId: focused.id, decision })}
                arriving={arriving === focused.id}
                onArrived={() => setArriving(null)}
              />
            ) : (
              <DecidedTermRow
                term={focused}
                pending={undo.isPending}
                onUndo={() => undo.mutate(focused.id)}
              />
            )}
          </ul>
        </section>
      )}

      {/* «non c'è» solo quando il server l'ha detto: un guasto dopo i tentativi non
          è un'assenza, e lì il passo è riprovare */}
      {focusId !== null && focus.isError && (
        focus.error instanceof ApiError && focus.error.status === 404 ? (
          <p className="pt-2 text-sm text-ink-soft">
            Non trovo quel termine. La coda e le decisioni recenti sono qui sotto.
          </p>
        ) : (
          <div role="alert" className="flex flex-wrap items-center gap-2 pt-2 text-sm">
            <span className="text-danger">
              Non sono riuscito a leggere quel termine. La coda è qui sotto.
            </span>
            <Button busy={focus.isFetching} onClick={() => void focus.refetch()}>
              Riprova
            </Button>
          </div>
        )
      )}

      {isLoading && <p className="pt-4 text-ink-soft">Carico la coda…</p>}

      {!isLoading && isError && (
        <Alert className="pt-4">
          Non sono riuscito a leggere la coda. Il ricettario funziona comunque: le
          ricette già importate sono al loro posto.
        </Alert>
      )}

      {!isLoading && !isError && queue.length === 0 && (
        <p className="pt-4 text-ink-soft">
          Niente da abbinare. Ogni ingrediente delle ricette scaricate ha la sua
          decisione.
        </p>
      )}

      {queue.length > 0 && (
        <Button shape="block" busy={askAi.isPending} onClick={() => askAi.mutate()}>
          {askAi.isPending ? "Sto chiedendo…" : "Riprova con l'AI"}
        </Button>
      )}

      {/* Il guasto dell'AI ha un colore solo in tutta l'app, l'ambra di `degraded`: la
          coda si decide a mano comunque (spec T3 §4.7). E a coda vuota non c'è niente da
          chiedere all'AI, quindi niente da dire: dal giro, il messaggio restava lì dopo
          aver deciso a mano l'ultimo termine */}
      {askAi.isError && queue.length > 0 && (
        <Alert tone="degraded" className="pt-2">
          {aiFailureMessage(askAi.error)}
        </Alert>
      )}

      {!isLoading && terms.length > 0 && (
        <ul className="flex flex-col gap-2 pt-2">
          {terms.map((term) => (
            <TermCard
              key={term.id}
              term={term}
              suggestionName={term.suggestion?.name ?? null}
              pending={decide.isPending}
              onDecide={(decision) => decide.mutate({ termId: term.id, decision })}
              arriving={arriving === term.id}
              onArrived={() => setArriving(null)}
            />
          ))}
        </ul>
      )}

      <label className="mt-6 block text-sm font-medium text-ink-soft">
        Cerca fra le decisioni
        <input
          value={searchText}
          onChange={(event) => setSearchText(event.target.value)}
          placeholder="Il termine o l'ingrediente"
          className="mt-1.5"
        />
      </label>

      {searching && found.isError && (
        <Alert className="pt-2">
          La ricerca fra le decisioni non risponde. Riprova tra poco.
        </Alert>
      )}

      {showFound && (
        <section className="pt-4">
          <h2 className="text-sm font-medium text-ink-soft">Decisioni trovate</h2>
          {foundTerms.length === 0 ? (
            // niente frase se l'unica trovata è il termine già in cima, nella sua scheda
            (found.data ?? []).length === 0 && (
              <p className="pt-2 text-sm text-ink-soft">Nessuna decisione con queste lettere.</p>
            )
          ) : (
            <>
              {(found.data ?? []).length >= DECISIONS_LIMIT && (
                <p className="pt-1 text-xs text-ink-faint">
                  Ne mostro {DECISIONS_LIMIT}: scrivi di più per restringere.
                </p>
              )}
              <ul className="pt-2">
                {foundTerms.map((term) => (
                  <DecidedTermRow
                    key={term.id}
                    term={term}
                    pending={undo.isPending}
                    onUndo={() => undo.mutate(term.id)}
                  />
                ))}
              </ul>
            </>
          )}
        </section>
      )}

      {!showFound && decided.length > 0 && (
        <section className="pt-6">
          <h2 className="text-sm font-medium text-ink-soft">Decisioni recenti</h2>
          <p className="pt-1 text-xs text-ink-faint">
            Le più recenti, tue e dell'AI, non tutte quelle prese. Ogni riga si può
            annullare: il termine torna in coda e le ricette che ne erano nate si
            rifanno. Quanto all'ingrediente: se l'ha creato l'import e niente altro lo usa
            — né un'altra decisione, né la dispensa, né una ricetta — l'annullamento lo
            cancella; altrimenti resta in anagrafica.
          </p>
          <ul className="pt-2">
            {decided.map((term) => (
              <DecidedTermRow
                key={term.id}
                term={term}
                pending={undo.isPending}
                onUndo={() => undo.mutate(term.id)}
              />
            ))}
          </ul>
        </section>
      )}
      {/* le pagine scartate, chiuse di partenza (spec 2026-10-09-scartate-in-coda): in
          fondo, perché la coda resta la cosa da fare; il numero è quello che lo stato porta
          già, e senza scartate la sezione non c'è */}
      <SkippedPages count={status?.skipped ?? 0} />
    </Screen>
  );
}
