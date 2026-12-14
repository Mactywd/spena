# Le code della revisione dei sette rami: la piega uguale anche nel database, il commento della `query()`, il ricettario vuoto che non dice «qui sotto», la scrittura in volo seguita fino in fondo, l'avviso d'errore che resta, la cornice della foto rotta, la prova delle dosi che non scade — piano di implementazione

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** chiudere le sei sottovoci del macro task **A** di `next-steps.md` («Revisione e merge dei sette rami della notte del 2026-12-01 … poi le correzioni rimaste dalle loro revisioni finali»). Il merge l'ha già fatto Mattia (Preparazione); qui restano le correzioni. Sono correzioni, non funzioni nuove: nessuna schermata nuova (Mattia, 2026-12-14: «Spena va bene così com'è»).
- **Suggerimenti** [revisione finale di night/suggerimenti-code]: il lato database della piega (`_folded`) normalizza in NFC e riduce ogni spazio Unicode, come `fold_for_match`.
- **Pasti con Claude** [Parte IV]: il commento di `SdkClaudeClient.run` e la docstring di `test_chi_smette_di_leggere_chiude_subito_la_query_dell_sdk` dicono il vero: con `aclosing` si chiude subito solo il primo dei tre generatori della `query()` dell'SDK; gli altri, col CLI, li chiude il finalizzatore di asyncio in un task suo.
- **Ricettario** [T3 Consegna 4]: un aggiornamento fallito su un elenco vuoto è l'errore pieno, non «Le ricette qui sotto…» sopra «Nessuna ricetta».
- **Ingresso diretto, la scrittura in volo** [S3]: «Cambia» e «Annulla» della scheda mentre «Metti in dispensa» è in volo non staccano più l'esito: dal + il pannello si chiude quando la voce entra, in serie la nota «L'hai appena messo» scatta; una scheda nuova non scrive di nuovo finché la scrittura di prima non è finita. Il «Riprova» dell'avviso d'ingresso fallito (e quello dell'«Annulla» fallito) dice che sta riprovando, e l'avviso d'errore resta finché non lo si tocca.
- **La foto nel modulo** [Pasti, R10]: una foto che non si carica non lascia la cornice vuota accanto a «Togli la foto». La prima metà della voce (la copia dal ricettario sostituita da «Scrivi la ricetta» con la foto che resta) è descritta male: non succede, e una prova lo fissa (decisione 2).
- **e2e** [Parte X]: `dosi-pulite.spec.ts` lancia la CLI due volte invece di tre e ha un tempo suo di 60 s.

**Architecture:**
- **La piega.** `FOLD_SPACES` in `backend/app/domain/suggestions.py`, accanto a `FOLD_FROM`/`FOLD_TO`: tutti i caratteri per cui `str.isspace()` è vero, cioè quelli su cui spezza `str.split()` in `fold_for_match`. `_folded` (`backend/app/repositories/ingredients.py`) diventa `" " || regexp_replace(translate(normalize(col, NFC), FOLD_FROM, FOLD_TO), '[FOLD_SPACES]+', ' ', 'g')`. Una classe esplicita e non `\s`: in Postgres `\s` fuori dall'ASCII dipende dalla localizzazione del database. Nessuna riscrittura dei dati, nessun indice toccato (`_folded` non sta in nessun indice).
- **Il commento.** Solo parole: `backend/app/services/claude/client.py` e `backend/tests/services/test_claude_client.py`. `check_claude._prova` dice già il vero, e non cambia.
- **Il ricettario.** In `RecipeBookScreen`, `searchFailed = isLoadingError || (isRefetchError && recipes.length === 0)` e `refreshFailed = isRefetchError && recipes.length > 0`. Con zero righe non c'è niente da tenere a video: l'errore è quello di una ricerca fallita, e il vuoto «Nessuna ricetta», che direbbe una cosa non saputa, non compare.
- **La scrittura in volo.** In `DirectEntry` il seguito di un ingresso riuscito passa dalle opzioni di `useMutation` (che scattano anche dopo `reset()` e a componente smontato, la stessa premessa dell'`onError` di oggi), non più dalla `mutate`, che `reset()` stacca. Dal +, a pannello ancora a video, il pannello si chiude in ogni caso. In serie, `lastEntered` si scrive in ogni caso, e `scanAgain` solo se la scheda guarda ancora quella scrittura (`watched.current === ticket`). Uno stato `inFlight` (con un ref per la guardia) tiene `busy` il «Metti in dispensa» di ogni scheda finché la scrittura partita non è finita. «Codice a barre» e «Cerca a catalogo» della scheda sfusa staccano la scrittura (`releaseWrite`) come «Cambia», così un errore arrivato mentre la scheda non c'è va all'avviso.
- **L'avviso che resta.** `NoticeInput` impara `sticky?: boolean`: niente timer, niente barra del tempo, e una ✕ «Chiudi l'avviso». Se ne va con la sua azione, con la ✕, o quando un avviso nuovo prende il suo posto (uno alla volta, come oggi). `PantryScreen` lo usa per l'ingresso perso (`lostEntry`) e per l'annullamento d'ingresso fallito (`undoEntry`). I due «Riprova» mostrano prima un avviso normale «Riprovo a …».
- **La cornice della foto.** `RecipeImage` impara `frameClassName` (la cornice, disegnata solo quando la foto si vede) e `fallback` (al posto di `null` quando la foto non c'è o non si carica). `RecipeForm` gli passa la cornice di oggi e la frase «La foto non si carica.». La logica del guasto resta una sola, in `RecipeImage`.
- **La prova delle dosi.** Esce la terza chiamata alla CLI (il «rilanciato non trova più niente», che `test_rilanciato_non_cambia_niente` prova già su Postgres vero), e `test.setTimeout(60_000)`.

**Tech Stack:** Python 3.12, SQLAlchemy 2 async, Postgres 16, pytest su Postgres vero; React 19, TanStack Query 5, Vitest + Testing Library, Playwright.

**Spec e fonti:**
- `docs/night-reports/2026-12-01.md` (le revisioni finali dei sette rami, da cui vengono le sei voci);
- i piani `2026-11-23-suggerimenti-code.md` (la piega nei due lati), `2026-11-23-pulizie.md` (Task 1, `check_claude --prova` e i tre generatori dell'SDK), `2026-11-23-ricettario-rifiniture.md` (`isRefetchError`), `2026-11-23-dispensa-rifiniture.md` (`onLost`, `watched`, `entryBody`), `2026-11-23-varianti.md` («Togli la foto»);
- `docs/superpowers/specs/2026-10-06-ingresso-diretto-bozza.md` (l'ingresso diretto), `docs/superpowers/specs/2026-09-28-ridisegno-design.md` §3.5 (l'avviso unico).

## Global Constraints

- **Dove si lavora.** Worktree `/home/mactyws/coding/ais/spena/.worktrees/code-della-revisione`, ramo `night/code-della-revisione`, creato da `master` **dopo** il merge della revisione dei sette rami del 2026-12-01 (Preparazione). Nel piano `<worktree>` è quel percorso, e ogni comando parte da lì. **Nessun push, nessun merge, nessun deploy. Mai `git stash`. Niente letture o scritture sulla produzione, e mai il `.env` del checkout principale. Nessuna chiamata vera a Claude o a Haiku**: `check_claude --prova` non si lancia, nei test `query` è finta.
- **Gli altri due piani della stessa notte** (rami loro, da `master`): `2026-12-14-ricette-senza-lavoro-perso.md` (B e D) e `2026-12-14-letture-import.md` (C). Nessuna dipendenza di codice in nessuna direzione. **Ordine: questo piano per primo** (è P1 ed è il più corto); gli altri due dopo, nell'ordine che dicono loro. Al merge, qualunque ordine. File in comune, da dire nel report:
  - `frontend/src/features/recipe-form/RecipeForm.tsx`: qui il blocco della foto (Task 6); in B (Task 3) la frase sotto il pulsante per `recipe_archived`. Pezzi lontani, nessun conflitto atteso.
  - `frontend/e2e/dosi-pulite.spec.ts`: lo cambia solo questo piano (Task 7). B e C lo nominano nel loro margine («se cade per tempo, rilancialo da solo e scrivilo»): su un ramo nato da `master` prima del merge di questo, la loro e2e può ancora cadere lì, ed è atteso.
  - `next-steps.md` e il report `docs/night-reports/<data>.md`: tutti e tre. Al merge si tiene `next-steps.md` di `master` più le righe di ogni ramo; il report riceve le sezioni di tutti.
  - Nessun altro file in comune: B tocca `backend/tests/api/test_recipes_meal.py`, e per questo la prova del Task 6 sta in `backend/tests/api/test_meals.py`.
- **Mai un vicolo cieco** (`CLAUDE.md`). Ogni cambio lascia una strada: il ricettario vuoto con l'errore ha «Riprova» e i filtri sopra; la scheda che aspetta la scrittura di prima ha la ✕ del pannello; l'avviso che resta ha «Riprova» e la ✕; la foto rotta ha «Togli la foto».
- **Prima lezione di `CLAUDE.md`: l'oggetto provato è quello che gira.** La piega del database si prova con `_folded` vero su Postgres vero; l'ingresso con `DirectEntry` e `PantryScreen` veri e `NoticeProvider` vero; la cornice con `RecipeForm` vero e dentro `RecipeImage` vera.
- **Mai `disabled` nativo su un controllo che salva**: `busy`, come la regola di `Button.tsx`.
- **Colore e primitive**: solo i token di `frontend/src/index.css`, **nessun token nuovo**. Le coppie nuove a video sono `page` su `ink` (la ✕ dell'avviso, la stessa del testo dell'avviso) e `ink-soft` sulla pagina («La foto non si carica.»), già in `src/theme.test.ts`. `grep -rn "emerald\|neutral-" frontend/src` resta vuoto. Bersagli alti almeno 44 px; a 375 px niente scorre di lato.
- Le parole a video **si copiano esatte** da questo piano (fra «»). Gli identificatori in inglese, i commenti in italiano.
- **Il type check è `npm run typecheck`**, mai `tsc --noEmit`. Controlli del frontend, da `<worktree>/frontend`: `npx vitest run --maxWorkers=4`, `npm run typecheck`, `npm run lint`, `npm run build`. Nei test dei componenti si usa `createTestQueryClient`.
- **Il carico sulla macchina**: al massimo 6 thread e 8 GB (Mattia, 2026-11-22). Le suite intere (pytest, vitest, e2e) girano dentro `systemd-run --user --scope -p MemoryMax=8G -p CPUQuota=600% …`, **mai due insieme**. Vitest con `--maxWorkers=4` (un file solo: `--maxWorkers=1`), pytest senza parallelismo, Playwright col suo `workers: 1`. I test di un file solo si possono lanciare fuori dallo scope.
- **Sottoagenti**: un implementatore e un revisore per task, **al più due agenti insieme** (Mattia). Il task dopo parte quando la revisione del task prima è chiusa.
- **Backend su Postgres vero**: `spena-db-1` (porta 5433), con il database `spena_test_code_della_revisione`. Mai `docker compose up` dal worktree se non per l'e2e. Si usa il `.venv` del checkout principale. Il comando di pytest, da `<worktree>/backend`:
  ```bash
  TEST_DATABASE_URL=postgresql+asyncpg://spena:spena@localhost:5433/spena_test_code_della_revisione \
    PATH="/home/mactyws/coding/ais/spena/backend/.venv/bin:$PATH" python -m pytest -q <file…>
  ```
  La suite intera:
  ```bash
  systemd-run --user --scope -p MemoryMax=8G -p CPUQuota=600% \
    env TEST_DATABASE_URL=postgresql+asyncpg://spena:spena@localhost:5433/spena_test_code_della_revisione \
    PATH="/home/mactyws/coding/ais/spena/backend/.venv/bin:$PATH" python -m pytest -q
  ```
- **e2e** sullo stack `spena-e2e`, con i comandi delle Global Constraints di `docs/superpowers/plans/2026-11-18-pasti-correzioni.md`:
  - il `.env` del worktree copiato da `.env.example` (è gitignorato: il worktree non ne ha uno), cancellato alla fine;
  - `-p spena-e2e -f docker-compose.yml -f docker-compose.e2e.yml` in ogni comando;
  - il seme con le ricette e le due righe della fixture CIQUAL;
  - sempre `down -v` e `rm .env`;
  - se lo stack c'è e non l'hai alzato tu, aspetta che sparisca.
- **Nessuna dipendenza nuova, nessuna migrazione.**
- **I test di oggi si cambiano solo dove il piano lo dice**:
  - `_TESTI_DELLA_PIEGA` in `backend/tests/domain/test_suggestions.py` prende righe nuove (Task 1);
  - la docstring di `test_chi_smette_di_leggere_chiude_subito_la_query_dell_sdk` (Task 2; il nome e il corpo restano);
  - `dosi-pulite.spec.ts` (Task 7).

  Se cade altro, il comportamento è cambiato: si corregge il codice, non il test.

## Review Focus

1. **I due lati della piega sono uguali anche sull'accento scomposto e sugli spazi Unicode**, provato su Postgres vero con `_folded` di produzione; la regola di Python non cambia. Task 1.
2. **Con «Cambia» o «Annulla» premuti mentre «Metti in dispensa» è in volo, nessuna voce entra due volte senza che lo si sappia**: dal + il pannello si chiude quando la voce entra; la scheda nuova non scrive finché quella di prima non è finita; in serie la nota «L'hai appena messo» scatta. Un errore arrivato a scheda cambiata, anche dopo «Codice a barre» o «Cerca a catalogo», arriva all'avviso. Task 4.
3. **Un ingresso fallito non sparisce da solo**: l'avviso resta oltre i sei secondi, con «Riprova» e la ✕; «Riprova» dice «Riprovo a …» mentre gira. Lo stesso per l'«Annulla» d'ingresso fallito. Gli altri avvisi dell'app non cambiano. Task 5.
4. **Il ricettario**: aggiornamento fallito con righe → le righe e l'avviso di oggi; con zero righe → l'errore pieno, senza «Nessuna ricetta» e senza «qui sotto». Task 3.
5. **La foto rotta nel modulo**: niente cornice vuota; la frase e «Togli la foto» restano. Le altre due viste della foto (elenco e dettaglio) non cambiano. Task 6.

### Preparazione (una volta, prima del Task 1)

- [ ] **Il punto di partenza.** `master` contiene la revisione:
  ```bash
  git -C /home/mactyws/coding/ais/spena merge-base --is-ancestor 0da581e master && echo ok
  git -C /home/mactyws/coding/ais/spena merge-base --is-ancestor 1b27a50 master && echo ok
  ```
  Expected: `ok` due volte. **Se la prima non stampa `ok`**, il merge della revisione non c'è ancora: non creare niente, fermati e scrivilo nel messaggio finale della notte («code-della-revisione non partito: attende il merge di review/notte-2026-12-01»). Se manca solo la seconda (il commit dei tipi), vai avanti: lo dirà `npm run typecheck` della linea di partenza. Se il worktree esiste già, fermati e scrivilo.
- [ ] Il worktree, con `node_modules` collegato e nessun `.env`:
  ```bash
  cd /home/mactyws/coding/ais/spena
  git worktree add .worktrees/code-della-revisione -b night/code-della-revisione master
  ln -s /home/mactyws/coding/ais/spena/frontend/node_modules .worktrees/code-della-revisione/frontend/node_modules
  ```
- [ ] Il database dei test:
  ```bash
  docker ps --format '{{.Names}}' | grep -x spena-db-1 || docker start spena-db-1
  docker exec spena-db-1 psql -U spena -d postgres -c 'DROP DATABASE IF EXISTS spena_test_code_della_revisione WITH (FORCE)'
  docker exec spena-db-1 psql -U spena -d postgres -c 'CREATE DATABASE spena_test_code_della_revisione'
  ```
- [ ] La voce A di `next-steps.md` («[tbd] P1 · A. Revisione e merge dei sette rami …», con le sei sottovoci rientrate) passa a `in corso` (`[in corso] P1 · A. … → in corso su night/code-della-revisione`) e si sposta in «In corso», con le sottovoci. Commit: `next-steps: le code della revisione, in corso`.
- [ ] La linea di partenza: pytest, poi vitest, poi `npm run typecheck`, dal worktree, uno dopo l'altro, dentro lo scope. Tutto verde. **Annota** i numeri. Se non è verde, fermati e scrivilo nel report.

---

## Decisioni prese

1. **L'ordine con gli altri due piani** (Claude, su delega): questo per primo, perché è il P1 della notte e il più corto; i tre rami nascono tutti da `master` e non si aspettano. Nessuno dei tre ha bisogno del codice di un altro: B cambia la sostituzione e «Annulla» (con la foto dentro `replaced.outside`), questo piano solo la cornice della foto nel modulo. Costo se è sbagliata: nessuno, l'ordine del merge è libero.
2. **La prima metà della voce della foto è descritta male, e non si corregge niente** (Claude, su delega). La voce dice che «Scrivi la ricetta» sostituisce a mano la copia di una ricetta del ricettario, e la foto del libro resta. Non succede:
   - il `POST /recipes` con `meal_id` su un pasto che ha già una ricetta va in `_replace_untouched_ai_recipe` (`backend/app/api/recipes.py`, righe 578–579), che sostituisce solo se `untouched_ai_change` trova la modifica con cui **Claude** ha creato la ricetta (`backend/app/services/meal_recipes.py`, righe 411–439: una sola `RecipeChange` del pasto, `created_recipe`, non annullata);
   - la copia dal ricettario (`copy_recipe_to_meal`, `backend/app/services/meals.py`, righe 339–348) non scrive nessuna `RecipeChange`, quindi su una copia la risposta è il 409 `has_recipe` e la copia resta com'è;
   - la ricetta che Claude crea non ha foto (`write_meal_recipe`, `meal_recipes.py` righe 316–327: `create_recipe` senza `image_url`), quindi quella che «Scrivi la ricetta» sostituisce davvero non ne ha mai una, e il modulo che parte vuoto non ha niente da togliere;
   - «Scrivi la ricetta» compare solo su un pasto senza ricetta (`MealScreen.tsx`, righe 242–287).

   Una prova sulla rotta lo fissa (Task 6), e passa subito. Se invece cade, la voce è vera: fermati su quella metà (voce `bloccato` nel report, con la prova che cade) e fai comunque la cornice. Costo se è sbagliata: nessuno, la prova lo direbbe.
3. **Una foto che non si carica, nel modulo** (Claude, su delega; estetica): la cornice sparisce e al suo posto c'è «La foto non si carica.» in `text-ink-soft`, sulla stessa riga di «Togli la foto». Senza la frase, «Togli la foto» accanto al niente non direbbe di quale foto parla. «Togli la foto», «La foto si toglie salvando.» e «Tienila» restano come oggi. Costo se è sbagliata: una riga di testo.
4. **La scrittura in volo si segue fino in fondo, invece di spegnere «Cambia»** (Claude, su delega; la voce offriva le due strade). Spegnere «Cambia» e «Annulla» col `busy` disegnerebbe il segno d'attesa sull'icona di «Cambia», che non sta facendo niente, e lascerebbe aperto lo stesso buco su «Codice a barre» e «Cerca a catalogo». Seguire l'esito non cambia niente a video:
   - **dal +**, se la voce entra mentre il pannello c'è ancora, il pannello si chiude, qualunque passo sia a video dopo «Cambia»: la voce è entrata, e l'avviso «In dispensa: …» con «Annulla» lo dice;
   - **in serie**, `lastEntered` si scrive sempre; lo scanner del giro dopo parte da solo solo se la scheda guarda ancora quella scrittura: dopo «Annulla» o «Cambia» lo scanner c'è già;
   - **la scheda nuova aspetta**: il suo «Metti in dispensa» è `busy` finché la scrittura di prima non è finita. Riuscita: dal + il pannello si chiude; in serie la scheda nuova si scrive dopo. Fallita: l'avviso con «Riprova», e la scheda nuova scrive.

   Costo se è sbagliata: dal +, chi tocca «Cambia» mentre la voce entra vede il pannello chiudersi sotto il dito (con l'avviso e «Annulla»).
5. **L'avviso d'errore che si perderebbe resta** (Claude, su delega). `sticky` solo per i due avvisi d'errore dell'ingresso: «Non sono riuscito a mettere ‹etichetta› in dispensa.» e «Non sono riuscito a togliere ‹etichetta› dalla dispensa.». Sono i due errori di una scrittura che nessuna riga della Dispensa mostra: la voce non c'è, o c'è e non dovrebbe. Gli altri avvisi restano di sei secondi, compreso «In dispensa: …» con «Annulla», che è una finestra per ripensarci e non un errore. Un avviso nuovo prende il posto anche di quello che resta: uno alla volta, come la spec T3 §3.5; chi intanto ha fatto altro l'ha avuto a video. Costo se è sbagliata: un avviso in basso che copre la fine dell'elenco finché non si tocca la ✕.
6. **«Riprova» dice che sta riprovando** con un avviso normale, senza azione: «Riprovo a mettere ‹etichetta› in dispensa…» e «Riprovo a togliere ‹etichetta› dalla dispensa…». Il risultato lo sostituisce: «In dispensa: …» con «Annulla», oppure di nuovo l'errore che resta. Il primo «Annulla» dell'avviso «In dispensa: …» non cambia (la riga che sparisce lo dice già).
7. **Il ricettario vuoto con l'aggiornamento fallito mostra l'errore pieno** (Claude, su delega; la voce offriva le due strade): «Non sono riuscito a cercare nel ricettario.» con «Riprova», la stessa di una ricerca fallita senza dati. Una frase nuova senza «qui sotto» lascerebbe sotto «Nessuna ricetta», che dopo un errore non si sa. Costo se è sbagliata: chi ha un elenco vuoto e una rete che cade vede l'errore invece del vuoto; «Riprova» lo rimette.
8. **La piega**: `FOLD_SPACES` è una costante scritta, non calcolata all'avvio (sarebbero 1,1 milioni di caratteri a ogni import del modulo). Una prova la confronta con `str.isspace()` su tutti i caratteri Unicode, così non si scolla da `str.split()`. `fold_for_match` non cambia.
9. **Il commento della `query()`** si corregge senza una prova nuova: è una frase, e il comportamento che descrive (i tre generatori, il finalizzatore) lo prova già `test_la_prova_chiude_il_flusso_prima_di_uscire`. Il nome del test resta: «chiude subito la query» è vero per la `query()` finta di un solo generatore che il test usa.
10. **La prova delle dosi**: meno chiamate **e** un tempo suo (Claude, su delega). Da sola passava in 22–24 s con tre chiamate da circa 6 s; con due resta intorno a 16–18 s, ma sotto carico il margine dai 30 s sarebbe ancora stretto. 60 s è il doppio del tempo di oggi e la metà dei 120 s delle altre prove che lanciano comandi nel container (`import-review.spec.ts`, `scartate.spec.ts`). Costo se è sbagliata: una CLI bloccata si vede dopo 60 s invece di 30.

## Margine di autonomia

- **Liberi**: i nomi interni e dei test; il nome del ref della guardia di `inFlight`; l'ordine delle prove dentro un file; dove sta nel file la costante `FOLD_SPACES`, purché accanto a `FOLD_FROM`.
- **Fissi**: `FOLD_SPACES`, `sticky`, `frameClassName`, `fallback`, `inFlight`, le parole a video, il tempo di 60 s.
- **Fermati** (voce `bloccato` nel report, e il task dopo parte):
  - Task 1: se `normalize(…, NFC)` su Postgres risponde che serve la codifica UTF8 del server. Non sostituirlo con una normalizzazione in Python dei dati;
  - Task 4: se le opzioni di `useMutation` non chiamano `onSuccess` dopo `reset()` nella versione installata di react-query (è la premessa della decisione 4, la stessa dell'`onError` di oggi);
  - Task 6: se la prova della decisione 2 cade (vedi lì).

---

### Task 1: la piega del database uguale a quella di Python

**Files:**
- Modify: `backend/app/domain/suggestions.py` (`FOLD_SPACES` accanto a `FOLD_FROM`/`FOLD_TO`, col commento; la docstring di `fold_for_match` nomina `FOLD_SPACES`)
- Modify: `backend/app/repositories/ingredients.py` (`_folded` e la sua docstring)
- Test: `backend/tests/domain/test_suggestions.py`

**Interfaces:**
- Produces: `FOLD_SPACES: str`, i 25 caratteri per cui `str.isspace()` è vero (`\t \n \v \f \r`, `\x1c`–`\x1f`, lo spazio, `\x85`, `\xa0`, ` `, ` `–` `, ` `, ` `, ` `, ` `, `　`), scritti con le sequenze `\x…`/`\u…` e non a mano.
- `_folded(column)`:
  ```python
  func.concat(
      " ",
      func.regexp_replace(
          func.translate(
              func.normalize(column, literal_column("NFC"), type_=String),
              FOLD_FROM, FOLD_TO, type_=String,
          ),
          f"[{FOLD_SPACES}]+", " ", "g", type_=String,
      ),
  )
  ```
  `+` e non più `{2,}`: anche una tabulazione sola diventa uno spazio, come fa `split()`. La normalizzazione viene **prima** di `translate`, perché `FOLD_FROM` ha le lettere accentate composte.

- [ ] **Step 1: I test che falliscono.** In `test_suggestions.py`:
  - `test_gli_spazi_della_piega_sono_quelli_di_python`: `set(FOLD_SPACES) == {chr(c) for c in range(sys.maxunicode + 1) if chr(c).isspace()}`, e `len(FOLD_SPACES) == len(set(FOLD_SPACES))`;
  - `_TESTI_DELLA_PIEGA` prende sei righe: `"caffè"`, `"caffè d'orzo"`, `"olio di semi"`, `"olio\tdi semi"`, `"sott' olio"`, `"pan　　grattato"`. `test_i_due_lati_della_piega_sono_uguali`, che chiama `_folded` vera su Postgres vero, cade su queste.
- [ ] **Step 2: Falliscono**: il comando di pytest delle Global Constraints con `tests/domain/test_suggestions.py`.
- [ ] **Step 3: Il codice.** La docstring di `_folded` si riscrive: normalizza in NFC (`normalize` di Postgres, senza riscrivere i dati) e riduce ogni spazio di `FOLD_SPACES`, con una classe esplicita perché `\s` di Postgres fuori dall'ASCII dipende dalla localizzazione; resta vero che lo spazio in testa e in coda non si tocca, e perché. Il commento di `FOLD_SPACES` dice che è l'elenco di `str.isspace()`, che `fold_for_match` usa attraverso `split()`, e che la prova lo tiene così.
- [ ] **Step 4: Passano**, poi `tests/domain/test_suggestions.py`, `tests/api/test_ingredients.py`, `tests/test_measure_suggestions_cli.py`; poi la suite intera dentro lo scope.
- [ ] **Step 5: Commit**: `suggerimenti: il lato database della piega normalizza in NFC e riduce ogni spazio Unicode, come fold_for_match`.

### Task 2: il commento della `query()` dice il vero

**Files:**
- Modify: `backend/app/services/claude/client.py` (il commento sopra `contextlib.aclosing` in `SdkClaudeClient.run`)
- Modify: `backend/tests/services/test_claude_client.py` (la docstring di `test_chi_smette_di_leggere_chiude_subito_la_query_dell_sdk`)

- [ ] **Step 1: Prima di scrivere, verifica.** `grep -n "nel task del giro\|garbage collector" backend/app/services/claude/client.py backend/tests/services/test_claude_client.py`. Se non trova niente, la frase è già stata corretta: scrivilo nel report e salta al commit vuoto (nessun commit).
- [ ] **Step 2: Le parole.** Nel client, al posto delle tre righe di oggi:
  ```python
  # `aclosing`: un `async for` non chiude il generatore interno quando chi legge
  # esce (PEP 533). Con `aclosing`, uscire dal giro chiude subito, in questo task, la
  # `query()` dell'SDK: ma è il primo di tre generatori (`query` → `process_query` →
  # `_process_query_inner`, che chiude il CLI). Gli altri due li chiude il finalizzatore
  # dei generatori di asyncio, in un task suo, appena restano senza riferimenti. Nel
  # server il ciclo resta vivo e quel task finisce; dove il ciclo si chiude subito
  # dopo, va aspettato: lo fa `check_claude._prova`.
  ```
  Nel test, la docstring:
  ```python
  """Il giro esce dal flusso al primo `TurnFinished` (o al tempo massimo) e chiude il
  nostro generatore, e con lui, grazie ad `aclosing`, la `query()`: qui, dove la `query`
  finta è un generatore solo, si chiude subito, nel task del giro. Nell'SDK vero la
  `query()` è il primo di tre generatori, e gli altri due, col processo del CLI, li
  chiude il finalizzatore di asyncio in un task suo (vedi
  `test_la_prova_chiude_il_flusso_prima_di_uscire`)."""
  ```
  Nient'altro cambia nei due file.
- [ ] **Step 3: Passano** i test del file: il comando di pytest con `tests/services/test_claude_client.py`.
- [ ] **Step 4: Commit**: `pasti: il commento della query() dice quale generatore si chiude subito e quali no`.

### Task 3: il ricettario vuoto con l'aggiornamento fallito

**Files:**
- Modify: `frontend/src/features/recipes/RecipeBookScreen.tsx` (`searchFailed`, `refreshFailed` e il commento sopra)
- Test: `frontend/src/features/recipes/RecipeBookScreen.test.tsx`

- [ ] **Step 1: Il test che fallisce.** «una rilettura fallita su un elenco vuoto è l'errore pieno, non «qui sotto»», sullo schema di «una rilettura fallita tiene le ricette e lo dice»: la ricerca risponde `[]` (`X-Total-Count: 0`), si legge «Nessuna ricetta»; poi la ricerca risponde 500 e `client.invalidateQueries({ queryKey: ["recipes"] })`. Si legge «Non sono riuscito a cercare nel ricettario.»; `queryByText(/qui sotto/)` e `queryByText("Nessuna ricetta")` sono nulli. Tornata la rete, «Riprova» rimette «Nessuna ricetta». Il test «una rilettura fallita tiene le ricette e lo dice» passa com'è.
- [ ] **Step 2: Fallisce**: `npx vitest run --maxWorkers=1 src/features/recipes/RecipeBookScreen.test.tsx`.
- [ ] **Step 3: Il codice**, secondo la decisione 7:
  ```ts
  const searchFailed = isLoadingError || (isRefetchError && recipes.length === 0);
  const refreshFailed = isRefetchError && recipes.length > 0;
  ```
  Il commento sopra dice anche il caso nuovo: con zero righe non c'è niente da tenere, e «Nessuna ricetta» dopo un errore non si sa.
- [ ] **Step 4: Passano**, poi `npx vitest run --maxWorkers=4 src/features/recipes`.
- [ ] **Step 5: Commit**: `ricettario: un aggiornamento fallito su un elenco vuoto è l'errore pieno, non «qui sotto»`.

### Task 4: la scrittura in volo si segue anche a scheda cambiata

**Files:**
- Modify: `frontend/src/features/pantry/DirectEntry.tsx`
- Test: `frontend/src/features/pantry/DirectEntry.test.tsx`, `frontend/src/features/pantry/PantryScreen.test.tsx`

**Interfaces:**
- Consumes: `tickets`, `watched`, `shown`, `releaseWrite`, `scanAgain` di oggi.
- Produces: in `DirectEntry`, `const [inFlight, setInFlight] = useState(false)` e un ref accanto per la guardia di `submit` (due tocchi nello stesso giro non devono partire tutti e due). Nessuna prop nuova.

- [ ] **Step 1: I test che falliscono.** In `DirectEntry.test.tsx`, nel `describe` «un errore a pannello chiuso» (che ha già `stubPendingPost` e `Host`), un `describe` nuovo «la scrittura in volo»:
  - «dal +, «Cambia» mentre entra e la scrittura riesce: il pannello si chiude, la voce entra una volta»: `Host` con un `onEntered` spiato; scelto «Yogurt greco», «Metti in dispensa», «Cambia», `settle(201)`. `onEntered` chiamato una volta, e il pannello non c'è più (`queryByRole("button", { name: "Chiudi l'aggiunta" })` nullo).
  - «dal +, dopo «Cambia» in volo «Metti in dispensa» aspetta la scrittura di prima»: come sopra fino a «Cambia», poi di nuovo «Yogurt greco». Il nuovo «Metti in dispensa» ha `aria-disabled="true"`; toccato, non parte un secondo `POST /pantry` (uno solo nelle chiamate della `fetch`). `settle(500)`: `onLost` chiamato una volta, e il pulsante non è più `aria-disabled`.
  - «nella serie, «Annulla» mentre entra e la scrittura riesce: rilette, la scheda dice «L'hai appena messo»»: `door: scan`, `readCode("52010")`, «Metti in dispensa», «Annulla» (lo scanner c'è), `settle(201)`, `readCode("52010")`. Si legge «L'hai appena messo in dispensa: se è un'altra confezione, mettila pure.».
  - «dal + sfuso, «Codice a barre» mentre entra e la scrittura fallisce: lo passa a chi ospita»: scelto «Yogurt greco», «Metti in dispensa», «Codice a barre per Yogurt greco», `settle(500)`. `onLost` chiamato una volta.
  - In `PantryScreen.test.tsx`, «dal +, «Cambia» mentre entra: la voce entra, il pannello si chiude e l'avviso lo dice»: con lo schermo vero e `NoticeProvider` vero, il `POST` in sospeso, «Cambia: Mela», poi il `POST` riesce. Si legge «In dispensa: Mela» con «Annulla», e «Chiudi l'aggiunta» non c'è più.

  I test di oggi del file passano com'erano.
- [ ] **Step 2: Falliscono**: `npx vitest run --maxWorkers=1 src/features/pantry/DirectEntry.test.tsx src/features/pantry/PantryScreen.test.tsx`.
- [ ] **Step 3: Il codice**, secondo la decisione 4:
  ```ts
  const add = useMutation({
    mutationFn: …, // com'è
    // Il seguito sta tutto qui, nelle opzioni, e non nella `mutate`: `reset()` («Cambia»,
    // «Annulla» in serie, il codice e il catalogo della scheda sfusa) stacca i callback
    // della `mutate`, non questi. Senza, una voce entrata a scheda cambiata lasciava il
    // pannello aperto dal + (e si poteva mettere due volte), e in serie la nota
    // «L'hai appena messo» non scattava
    onSuccess: (created, { choice, ticket }) => {
      onEntered(created, entryLabel(choice));
      if (!shown.current) return;
      if (door.kind === "plus") {
        onClose();
        return;
      }
      setLastEntered({ itemId: created.id, productId: choice.product?.id ?? null });
      // dopo «Annulla» o «Cambia» lo scanner è già a video
      if (watched.current === ticket) scanAgain();
    },
    onError: …, // com'è
    onSettled: () => {
      flying.current = false;
      setInFlight(false);
    },
  });
  ```
  `submit` guarda `flying.current` al posto di `add.isPending`, lo accende con `setInFlight(true)`, e chiama `add.mutate({ choice, expiresOn: expiry || null, ticket })` senza callback. `EntryCard` riceve `busy={inFlight}`; `failed={add.isError}` resta. `onCode` e `onCatalog` della scheda sfusa chiamano `releaseWrite()` prima di `setStage`. Il commento sopra `tickets`/`watched` nomina anche il codice e il catalogo.
- [ ] **Step 4: Passano**, poi `npx vitest run --maxWorkers=4 src/features/pantry src/features/stocking`.
- [ ] **Step 5: Commit**: `dispensa: una scrittura in volo si segue anche a scheda cambiata, e la scheda nuova aspetta che finisca`.

### Task 5: l'avviso d'errore dell'ingresso resta, e «Riprova» dice che sta riprovando

**Files:**
- Modify: `frontend/src/components/ui/noticeContext.ts` (`NoticeInput.sticky`, col commento)
- Modify: `frontend/src/components/ui/NoticeProvider.tsx` (niente timer né barra per `sticky`; la ✕)
- Modify: `frontend/src/features/pantry/PantryScreen.tsx` (`lostEntry`, `retryEntry`, `undoEntry`)
- Test: `frontend/src/components/ui/NoticeProvider.test.tsx`, `frontend/src/features/pantry/PantryScreen.test.tsx`

**Interfaces:**
- Produces: `export type NoticeInput = { text: string; action?: { label: string; onClick: () => void }; sticky?: boolean }`. Il commento: «Resta finché non si tocca la sua azione o la ✕, o finché un avviso nuovo non prende il suo posto. Solo per un errore che, sparito, nessuna schermata direbbe più».
- La ✕: un `<button type="button">` dopo l'azione, `aria-label="Chiudi l'avviso"`, con `IconX` (`aria-hidden`, `size-5`, `stroke={1.8}`), classi `flex min-h-11 min-w-11 shrink-0 items-center justify-center text-page`. Chiude con lo stesso confronto di chiave dell'azione (`setCurrent((prev) => (prev?.key === key ? null : prev))`). C'è solo sugli avvisi `sticky`.

- [ ] **Step 1: I test che falliscono.**
  - `NoticeProvider.test.tsx` (ha già i timer finti):
    - «un avviso che resta non se ne va col tempo, e non ha la barra»: `sticky: true`, `advanceTimersByTime(NOTICE_MS * 3)`; il testo c'è, e nel contenitore non c'è `.notice-timer`;
    - «la ✕ chiude l'avviso che resta»: toccata «Chiudi l'avviso», il testo non c'è più;
    - «un avviso nuovo prende il posto anche di quello che resta»;
    - «un avviso normale non ha la ✕».
  - `PantryScreen.test.tsx`:
    - «il «Riprova» dell'ingresso perso dice che sta riprovando, e un secondo errore resta», sullo schema di «un ingresso fallito a pannello chiuso lo dice l'avviso, e «Riprova» lo rimette»: il primo `POST` fallisce dopo la ✕; l'avviso ha «Chiudi l'avviso». Il secondo `POST` resta in sospeso: toccato «Riprova», si legge «Riprovo a mettere Mela in dispensa…». Il secondo `POST` risponde 500: di nuovo «Non sono riuscito a mettere Mela in dispensa.», con «Riprova» e «Chiudi l'avviso».
    - «il «Riprova» di un «Annulla» d'ingresso fallito dice che sta riprovando, e l'errore resta», sullo schema di «un Annulla fallito lascia la nota»: il `PATCH` fallisce, l'avviso «Non sono riuscito a togliere Fage Total 0% dalla dispensa.» ha «Chiudi l'avviso»; toccato «Riprova» col `PATCH` in sospeso si legge «Riprovo a togliere Fage Total 0% dalla dispensa…».
  - Il test di oggi «un ingresso fallito a pannello chiuso lo dice l'avviso, e «Riprova» lo rimette» passa com'è.
- [ ] **Step 2: Falliscono**: `npx vitest run --maxWorkers=1 src/components/ui/NoticeProvider.test.tsx src/features/pantry/PantryScreen.test.tsx`.
- [ ] **Step 3: Il codice**, secondo le decisioni 5 e 6. In `NoticeProvider`, l'effetto del timer esce subito se `current.sticky`, e la barra (`notice-timer`) non si disegna. In `PantryScreen`:
  ```ts
  function lostEntry(choice: EntryChoice, expiresOn: string | null) {
    notice({
      text: `Non sono riuscito a mettere ${entryLabel(choice)} in dispensa.`,
      action: { label: "Riprova", onClick: () => retryEntry(choice, expiresOn) },
      // nessuna riga lo dice: se sparisse col tempo, la voce persa non la saprebbe nessuno
      sticky: true,
    });
  }
  function retryEntry(choice: EntryChoice, expiresOn: string | null) {
    notice({ text: `Riprovo a mettere ${entryLabel(choice)} in dispensa…` });
    addPantryItem(entryBody(choice, expiresOn)).then(…); // com'è
  }
  ```
  `undoEntry` prende un terzo argomento `retry = false`: se è vero, prima della chiamata mostra «Riprovo a togliere ‹etichetta› dalla dispensa…»; il suo avviso d'errore è `sticky: true`, e il suo «Riprova» chiama `undoEntry(created, label, true)`. Il commento sopra `undoEntry` lo dice. `NoticeProvider` mostra il «Riprovo…» perché l'azione chiude solo l'avviso che l'ha chiamata (il confronto di chiave di oggi).
- [ ] **Step 4: Passano**, poi `npx vitest run --maxWorkers=4 src/components src/features/pantry`.
- [ ] **Step 5: Commit**: `dispensa: l'errore di un ingresso o del suo annullamento resta finché non lo tocchi, e «Riprova» dice che sta riprovando`.

### Task 6: la foto rotta nel modulo, e la copia dal ricettario che non si sostituisce

**Files:**
- Modify: `frontend/src/features/recipes/RecipeImage.tsx` (`frameClassName`, `fallback`, e la docstring: i posti che la usano sono tre)
- Modify: `frontend/src/features/recipe-form/RecipeForm.tsx` (il blocco della foto, intorno a «Togli la foto»)
- Test: `frontend/src/features/recipes/RecipeImage.test.tsx`, `frontend/src/features/recipe-form/RecipeForm.test.tsx`, `backend/tests/api/test_meals.py`

**Interfaces:**
- Produces:
  ```ts
  export function RecipeImage({ url, alt, className = "", frameClassName, fallback = null }: {
    url: string | null;
    alt: string;
    className?: string;
    /** La cornice intorno alla foto: si disegna solo quando la foto si vede, così una
     * foto che non si carica non lascia un riquadro vuoto (il modulo della ricetta). */
    frameClassName?: string;
    /** Al posto di niente, quando la foto non c'è o non si carica. */
    fallback?: ReactNode;
  })
  ```
  Senza `frameClassName` e senza `fallback` il comportamento è quello di oggi: `RecipeThumb` e `RecipeDetailScreen` non cambiano.

- [ ] **Step 1: I test che falliscono.**
  - `RecipeImage.test.tsx`: «con la cornice, una foto che non carica porta via anche la cornice e mostra il ripiego»: `frameClassName="cornice"`, `fallback={<span>niente</span>}`; prima dell'errore c'è `.cornice` con dentro l'`img`; dopo `fireEvent.error` non c'è `.cornice` e si legge «niente». E «senza indirizzo mostra il ripiego».
  - `RecipeForm.test.tsx`, nel `describe` «i tempi e la foto nel modulo»: «una foto che non si carica non lascia la cornice: lo dice, e «Togli la foto» resta»: `fireEvent.error` su «La foto della ricetta»; si legge «La foto non si carica.», c'è «Togli la foto», e `queryByRole("img", { name: "La foto della ricetta" })` è nullo. Che la cornice se ne vada lo prova il test di `RecipeImage` qui sopra; questo prova che il modulo la passa a `RecipeImage` e non la disegna più da sé (`grep -n "ring-line" src/features/recipe-form/RecipeForm.tsx` non trova la cornice fuori da `frameClassName`). «togliere la foto» e «senza foto non c'è nessuno dei due» passano com'erano.
  - `backend/tests/api/test_meals.py`, dopo `test_copiare_in_un_pasto_che_ha_gia_la_ricetta_e_409`: `test_scrivi_la_ricetta_non_sostituisce_una_copia_dal_ricettario`. Una ricetta del ricettario con `image_url="https://esempio.invalid/libro.jpg"` (scritta con un `update` diretto, come i test della sostituzione), copiata nel pasto con `POST /meals/{id}/recipe/copy`; poi `POST /api/v1/recipes` con `meal_id` del pasto, `source: "manual"` e una riga. La risposta è 409 con `code == "has_recipe"`, e la ricetta del pasto ha ancora l'id, il titolo e la `image_url` della copia. Il docstring cita la decisione 2 di questo piano.
- [ ] **Step 2: Falliscono** i due frontend (`npx vitest run --maxWorkers=1 src/features/recipes/RecipeImage.test.tsx src/features/recipe-form/RecipeForm.test.tsx`). La prova del backend **passa subito**: `… python -m pytest -q tests/api/test_meals.py -k copia_dal_ricettario`. **Se cade**, fermati su quella metà (decisione 2): il test resta nel commit come `xfail` con la ragione, la voce va nel report come `bloccato` («la copia dal ricettario si sostituisce davvero: serve un piano»), e il resto del task va avanti.
- [ ] **Step 3: Il codice.** In `RecipeImage`: se `url === null || failedUrl === url` rende `fallback`; altrimenti l'`img` di oggi, dentro `<div className={frameClassName}>` quando `frameClassName` c'è. In `RecipeForm`, al posto del `div` della cornice e della `RecipeImage` dentro:
  ```tsx
  <RecipeImage
    url={values.imageUrl}
    alt="La foto della ricetta"
    frameClassName="relative size-16 shrink-0 overflow-hidden rounded-card bg-card ring-1 ring-line ring-inset"
    className="absolute inset-0 size-full object-cover"
    fallback={<span className="min-w-0 flex-1 text-ink-soft">La foto non si carica.</span>}
  />
  ```
  sempre dentro `!values.removeImage &&`. Il resto del blocco non cambia.
- [ ] **Step 4: Passano**, poi `npx vitest run --maxWorkers=4 src/features/recipes src/features/recipe-form src/features/ai-variant src/features/cooking`, e il file del backend.
- [ ] **Step 5: Commit**: `ricette: una foto che non si carica non lascia la cornice vuota nel modulo; una copia dal ricettario non la sostituisce «Scrivi la ricetta» (prova)`.

### Task 7: la prova delle dosi con due chiamate e un tempo suo

**Files:**
- Modify: `frontend/e2e/dosi-pulite.spec.ts`

- [ ] **Step 1: Il codice**, secondo la decisione 10:
  - in testa al test, `test.setTimeout(60_000);` con un commento: due chiamate alla CLI col `docker exec` (circa 6 s l'una), e la macchina che fa girare l'e2e insieme ad altro; da sola la prova sta sotto i 20 s;
  - esce il blocco «rilanciato, il comando non trova più niente da pulire» (`expect(pulisciDosi("--dry-run")).toContain("Ripulite: 0.")`), con una riga di commento al suo posto: «rilanciato non cambia niente» lo prova `tests/test_clean_doses_cli.py::test_rilanciato_non_cambia_niente`, su Postgres vero.
  - Il resto del file non cambia.
- [ ] **Step 2: Si prova nel Task 8**, con lo stack alzato una volta sola: da sola (`npx playwright test e2e/dosi-pulite.spec.ts`) e dentro la suite intera. **Annota** i due tempi.
- [ ] **Step 3: Commit**: `e2e: la prova delle dosi lancia la CLI due volte, con un tempo suo di 60 s`.

### Task 8: e2e, la verifica nel browser, il backlog, il report

**Files:**
- Modify: `next-steps.md`; il report `docs/night-reports/<data di oggi>.md` (se c'è già sul ramo, una sezione in fondo); le schermate in `docs/night-reports/img/`

- [ ] **Step 1: Le suite intere**, una dopo l'altra dentro lo scope: pytest, vitest, `npm run typecheck`, `npm run lint`, `npm run build`. **Annota** i numeri.
- [ ] **Step 2: e2e intera**, coi comandi delle Global Constraints (il `.env` copiato da `.env.example`), dentro lo scope e senza altre suite in corso. Poi `dosi-pulite.spec.ts` da sola. Expected: tutto verde, e i due tempi della prova delle dosi nel report.
- [ ] **Step 3: Nel browser**, sullo stack e2e prima del `down`, a **375 px** e nei **due temi** (`prefers-color-scheme` chiaro e scuro), con uno script Playwright o il pannello del browser:
  - **la foto rotta**: il modulo di modifica di una ricetta con una `image_url` che non risponde (una del seme, se ne ha; altrimenti scritta sul database dello **stack e2e** con `$E2E exec -T db psql …`, mai altrove): «La foto non si carica.» e «Togli la foto» sulla stessa riga, nessuna cornice vuota;
  - **l'avviso che resta**: in Dispensa, dal +, una voce; il `POST /pantry` trattenuto (`page.route`, un'attesa di un secondo e mezzo, poi 500); «Metti in dispensa» e la ✕ del pannello. L'avviso «Non sono riuscito a mettere … in dispensa.» con «Riprova» e la ✕, ancora a video dopo dieci secondi; la ✕ alta 44 px e leggibile nei due temi;
  - **«Riprovo…»**: «Riprova» con il secondo `POST` trattenuto: si legge «Riprovo a mettere … in dispensa…»;
  - **il ricettario vuoto**: una ricerca senza risultati, poi la ricerca bloccata (`page.route` che risponde 500) e un'invalidazione (tornare sulla scheda o rimettere a fuoco la finestra): «Non sono riuscito a cercare nel ricettario.», senza «qui sotto». Se la rilettura nel browser non parte, lascia la copertura a vitest (Task 3) e scrivilo nel report.

  Niente scorre di lato. Una schermata per tema dell'avviso che resta e del modulo con la foto rotta: `docs/night-reports/img/<data>-code-{avviso,foto}-{light,dark}.png`.
- [ ] **Step 4: Il backlog.** In `next-steps.md`:
  - la voce A esce da «In corso» e va in «Fatti (recenti)», in cima:
    `- [fatto] <data> · A. Revisione e merge dei sette rami della notte del 2026-12-01 (fatti da Mattia), poi le sei code delle loro revisioni finali: la piega dei suggerimenti uguale nei due lati anche su NFC e spazi Unicode; il commento della query() dell'SDK corretto; il ricettario vuoto con l'aggiornamento fallito mostra l'errore pieno; la scrittura in volo dell'ingresso diretto seguita anche a scheda cambiata, la scheda nuova che aspetta, l'avviso d'errore dell'ingresso e del suo annullamento che resta, «Riprovo…» mentre riprova; la foto rotta senza cornice vuota nel modulo (la copia dal ricettario sostituita da «Scrivi la ricetta» non succede: una prova lo fissa); la prova e2e delle dosi con due chiamate e 60 s [Parte IV, Parte X, S3, Pasti, R10, T3 Consegna 4] → `docs/superpowers/plans/2026-12-14-code-della-revisione.md`, branch night/code-della-revisione (da revisionare)`
    con le sei sottovoci rientrate sotto, ognuna col suo esito in una riga (e, per una fermata del margine, `bloccato` con il perché);
  - due idee nuove in «Da approfondire (giorno)», `[idea] P3`:
    - «Dispensa: l'errore dell'«Annulla» di una ✕ di riga («Non sono riuscito a rimettere … in dispensa.») sparisce dopo sei secondi e il suo «Riprova» non dice niente mentre gira: come per l'ingresso, `sticky` e «Riprovo…» (visto scrivendo il piano 2026-12-14-code-della-revisione) [T3]»;
    - «Scrivi la ricetta: se intanto il pasto ha preso una ricetta dal ricettario (un altro telefono), il 409 `has_recipe` fa dire «Nel frattempo è arrivata la ricetta di Claude», che non è vero (visto scrivendo il piano 2026-12-14-code-della-revisione) [Pasti]»;
  - la data in testa al file.

  Commit: `next-steps: le code della revisione, fatte`.
- [ ] **Step 5: Il report**, `docs/night-reports/<data di oggi>.md` sul ramo (in fondo, se c'è già). Dentro: il ramo e da dove parte; i numeri della linea di partenza e di arrivo; per task cosa è stato fatto e le scelte prese nel margine; i due tempi della prova delle dosi; le schermate; le fermate, se ce ne sono state; i file in comune con gli altri due piani della notte (Global Constraints), da cucire al merge. Commit: `notte <data>: il report delle code della revisione`.

  Niente push, niente merge, niente deploy.

## Fuori scope

- L'avviso dell'«Annulla» di una ✕ di riga (`undoRemove`) e gli altri avvisi d'errore dell'app: restano di sei secondi (idea nuova, Task 8).
- Il 409 `has_recipe` di «Scrivi la ricetta» che parla di Claude anche quando il pasto ha preso una copia dal ricettario (idea nuova, Task 8): il piano B cambia lo stesso avviso (`arrived`) per altri due codici, e due mani sullo stesso stato nella stessa notte si pesterebbero.
- «Annulla» della sostituzione che rimette tempi e foto: è del piano B (`replaced.outside`).
- Una ricetta copiata dal ricettario che la chat del piatto riscrive in un altro piatto tiene la foto del libro: il modulo di modifica ha «Togli la foto», quindi non è un vicolo cieco. È una domanda per Mattia, non una correzione.
- La piega di CIQUAL (`_folded_name` in `backend/app/repositories/ciqual.py`): è un'altra regola, sui nomi francesi.
- Due «Metti in dispensa» dopo aver chiuso e riaperto il pannello mentre il primo è in volo: due istanze, due voci, due avvisi.
- La terza classe della dose di R2 e le rifiniture parcheggiate il 2026-12-14.

## Comandi di verifica

- Backend: il comando di pytest delle Global Constraints, dentro lo scope, tutto verde.
- Frontend, da `<worktree>/frontend`: `npx vitest run --maxWorkers=4` (dentro lo scope), `npm run typecheck`, `npm run lint`, `npm run build`.
- e2e: la suite intera, verde; `dosi-pulite.spec.ts` da sola, sotto i 30 s.
- `grep -n "nel task del giro" backend/app/services/claude/client.py` non trova niente; in `backend/tests/services/test_claude_client.py` lo trova solo dentro la frase sulla `query` finta.
- `grep -n "{2,}" backend/app/repositories/ingredients.py` non trova niente.
- `grep -c "pulisciDosi(" frontend/e2e/dosi-pulite.spec.ts` dà 3 (la funzione e due chiamate).
- `grep -rn "emerald\|neutral-" frontend/src` resta vuoto.
- `git -C <worktree> diff master --stat` tocca solo i file dei task, più `next-steps.md`, il report e le schermate.
