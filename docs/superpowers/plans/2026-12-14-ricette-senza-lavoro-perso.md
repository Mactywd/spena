# Ricette senza lavoro perso: il modulo che resta, la ricetta a mano che si annulla davvero, la coda che non riscrive, le spese che contano le scadenze — piano di implementazione

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** chiudere i macro task **B** («Il modulo della ricetta e i Pasti, senza lavoro perso») e **D** («L'AI, la coda e le spese») di `next-steps.md`, con le decisioni di Mattia del 2026-12-14. Sono correzioni, non funzioni nuove: nessuna schermata nuova.
- **Modifica della ricetta.** Un `PUT` che trova la ricetta eliminata (il pasto eliminato a modulo aperto) offre «Ripristina e salva la mia». Una rilettura in sottofondo che fallisce, o che trova la ricetta eliminata, non toglie più il modulo con quanto scritto.
- **La ricetta a mano al posto di quella di Claude.**
  - I rifiuti arrivano al modulo con le frasi del modulo, non con quelle scritte per Claude.
  - Dopo «Annulla» la chat del piatto si rilegge.
  - «Annulla» rimette tempi, foto, reparto e costo della ricetta di Claude.
  - Gli ingredienti creati per la ricetta di Claude e rimasti senza uso si tolgono, solo se nient'altro li usa, e «Annulla» li rimette.
  - C'è il test del pasto fuori casa con ricetta.
  - Un rifiuto che dice che il pasto non può più avere la ricetta lascia salvare nel ricettario quanto scritto.
- **La coda dell'import.** Un termine deciso a mano mentre l'AI decide la coda non viene riscritto dalla risposta dell'AI. Una decisione a mano su un termine che l'AI ha già deciso si rifiuta con una strada.
- **Le spese.** Una chiamata all'AI fermata dalla scadenza scrive la sua riga in `llm_calls`, senza costo, come le altre fallite.

**Architecture:**
- **Il `PUT` della ricetta eliminata** risponde come il 409 `recipe_changed`: un corpo con `code` (`recipe_archived`) e `detail`, dopo il rollback che libera il pasto. Il modulo lo riconosce dal codice (`isRecipeArchived`, accanto a `isRecipeChanged`). «Ripristina e salva la mia» fa il `PATCH {archived: false}` di sempre, poi il `PUT` senza versione, come «Salva comunque la mia». Il server, per la decisione 18 del 2026-11-21, rimette nel ricettario la ricetta di un pasto che non c'è più.
- **Il modulo che resta.** `RecipeEditScreen` ricorda la ricetta della prima lettura buona dopo l'apertura. Da lì in poi nessuna lettura lo smonta: né un errore, né una ricetta diventata eliminata. Le schermate di caricamento, errore, 404 ed eliminata valgono solo finché il modulo non c'è.
- **I rifiuti della sostituzione.** `RecipeWriteRefused` porta un codice (`WriteRefusalCode`) e, dove serve, il nome dell'ingrediente (`subject`). `message` resta la frase per Claude, e gli strumenti di Claude non cambiano. Il `POST` che sostituisce traduce il codice nelle frasi di `_writing_recipe`, estratte in funzioni comuni. Il pasto sparito è un 404 con `code: "meal_gone"`, nei due rami del `POST`.
- **«Annulla» della sostituzione.**
  - Una colonna nuova, `recipe_changes.replaced` (JSONB, nullable, migrazione `0029`). Sta solo sulla modifica scritta dal `POST` che sostituisce, e porta due cose: quel che sta fuori dall'istantanea (`outside`: reparto, costo, tempi, foto, com'erano nella ricetta di Claude) e gli ingredienti tolti (`removed_ingredients`).
  - `finish_replacement` (in `meal_recipes.py`) scrive la colonna, applica i campi del modulo e toglie con `delete_ingredient_if_unused` gli ingredienti che la modifica di Claude aveva creato.
  - `undo_recipe_change` legge la colonna. Ricrea gli ingredienti tolti con lo stesso id, così l'istantanea di Claude torna uguale. Poi rimette `outside`.
  - `untouched_ai_change` non conta le modifiche annullate. Così, dopo «Annulla», la ricetta di Claude torna sostituibile.
- **La coda.** La passata che scrive le decisioni dell'AI rilegge i termini del giro col lucchetto (`SELECT … FOR UPDATE`, `populate_existing`), e salta chi non è più `pending`. La rotta della decisione a mano prende il termine col lucchetto (`lock_term`). `decide_by_hand` rifiuta un termine già deciso (`Refusal.CONFLICT`, 409). L'interfaccia non si blocca: rilegge la coda su un 409.
- **Le spese.** In `decide_terms`, una domanda cancellata in volo dalla scadenza aggiunge una `Spesa` `ok=False` con `LlmUsage()`. Anche il collasso scaduto e `decide_pair` scaduto scrivono la loro riga. Una domanda mai partita non scrive niente, e un collasso con la scadenza già passata non parte.

**Tech Stack:** FastAPI, SQLAlchemy 2 async, Alembic, pytest su Postgres vero (anche con due sessioni); React 19, TanStack Query 5, Vitest + Testing Library; Playwright per l'e2e.

**Spec e piani da cui si parte:**
- `docs/superpowers/specs/2026-11-12-pasti-claude-design.md` §4.2, §6.3, §9;
- `docs/superpowers/specs/2026-09-27-modifica-ricette-design.md` (il modulo, R10);
- `docs/superpowers/specs/2026-11-21-llm-haiku-design.md` (le spese, la scadenza della coda);
- i piani `2026-11-22-ricetta-pasto-lucchetto.md` (il 409 `recipe_changed`, la versione congelata), `2026-11-22-ricetta-a-mano-vince.md` (la sostituzione, `untouched_ai_change`), `2026-11-22-tempi-ai.md` (le scadenze), `2026-11-23-pasti-quarto-giro.md` («Annulla» e gli ingredienti creati) e `2026-11-23-varianti.md` (tempi e foto nel modulo).

Le voci sono quelle di `next-steps.md` che cominciano per «P3 · B. Il modulo della ricetta e i Pasti, senza lavoro perso» e «P3 · D. L'AI, la coda e le spese».

## Global Constraints

- **Dove si lavora.** Worktree `/home/mactyws/coding/ais/spena/.worktrees/ricette-senza-lavoro-perso`, ramo `night/ricette-senza-lavoro-perso`, creato da `master` **dopo** il merge della revisione dei sette rami del 2026-12-01 (`review/notte-2026-12-01`, testa `0da581e`). Nel piano `<worktree>` è quel percorso, e ogni comando parte da lì. **Nessun push, nessun merge, nessun deploy. Mai `git stash`. Niente letture o scritture sulla produzione, e mai il `.env` del checkout principale. Nessuna chiamata vera a Claude o a Haiku.** L'LLM gira sui finti di `tests/llm_fakes.py` e dei file di test (`ScriptedLlm`, `LentoLlm`, `FakeLlm`), l'SDK sui finti di sempre.
- **Se nella stessa notte gira un altro piano** (per esempio quello del macro task C), resta su un ramo suo, da `master`. Questo piano tocca:
  - `backend/app/api/recipes.py`, `backend/app/services/meal_recipes.py` e `backend/app/db/models/recipe_change.py`;
  - `backend/app/services/recipe_import/decide.py`, `manual.py` e `backend/app/services/substitutions.py`;
  - `backend/app/api/imports.py` e `backend/app/repositories/imports.py`;
  - la migrazione `0029`.

  Nel report scrivi le funzioni toccate anche dall'altro ramo, dove il merge dovrà cucire, e il numero della migrazione se anche l'altro ne ha una.
- **Mai un vicolo cieco** (CLAUDE.md, «"Never a dead end" is violated most often by a fix»). Ogni rifiuto nuovo o tradotto lascia una strada scritta nel piano:
  - il `PUT` sulla ricetta eliminata → «Ripristina e salva la mia»;
  - il `POST` sul pasto sparito o che non può più avere la ricetta → «Salva nel ricettario»;
  - la decisione a mano su un termine già deciso → la coda si rilegge, e la decisione si annulla da «Decisioni recenti».
- **Il frontend non decide** se una ricetta è eliminata, se un pasto può avere la ricetta, quali ingredienti restano: lo dicono i codici e le frasi del server.
- **«Claude propone, Mattia applica» non cambia.** Nessuna scrittura nuova su dispensa o lista. Le frasi che `RecipeWriteRefused.message` dà a Claude restano parola per parola (i test degli strumenti le controllano).
- **Ordine dei lucchetti**: prima il pasto (`lock_meal`), poi la ricetta, come oggi. Nella coda, i termini si bloccano in ordine di `id`. Nessuna chiamata di rete col pasto bloccato o coi termini bloccati.
- Le parole a video **si copiano esatte** da questo piano (fra «»). Gli identificatori in inglese, i commenti in italiano.
- **Colore e primitive**: solo token di `frontend/src/index.css`, **nessun token nuovo**; `grep -rn "emerald\|neutral-" frontend/src` resta vuoto; primitive da `frontend/src/components/ui/` (`Alert`, `Button`, `buttonClasses`); bersagli alti almeno 44 px; a 375 px niente scorre di lato.
- **Il type check è `npm run typecheck`**, mai `tsc --noEmit`. Controlli del frontend, da `<worktree>/frontend`: `npx vitest run --maxWorkers=4`, `npm run typecheck`, `npm run lint`, `npm run build`.
- **Il carico sulla macchina**: al massimo 6 thread e 8 GB (Mattia, 2026-11-22). Le suite intere (pytest, vitest, e2e) girano dentro `systemd-run --user --scope -p MemoryMax=8G -p CPUQuota=600% …`, **mai due insieme**. Vitest gira con `--maxWorkers=4`, pytest senza parallelismo. I test di un file solo si possono lanciare fuori dallo scope.
- **Sottoagenti**: un implementatore e un revisore per task, **al più due agenti insieme** (Mattia). Nessun task parte mentre un altro è ancora in revisione, salvo i due solo frontend (Task 3 e 4) dopo i backend da cui dipendono.
- **Backend su Postgres vero**: `spena-db-1` (porta 5433), con il database `spena_test_ricette_senza_lavoro_perso`. Mai `docker compose up` dal worktree. Si usa il `.venv` del checkout principale. Il comando di pytest, da `<worktree>/backend`:
  ```bash
  TEST_DATABASE_URL=postgresql+asyncpg://spena:spena@localhost:5433/spena_test_ricette_senza_lavoro_perso \
    PATH="/home/mactyws/coding/ais/spena/backend/.venv/bin:$PATH" python -m pytest -q
  ```
  La suite intera:
  ```bash
  systemd-run --user --scope -p MemoryMax=8G -p CPUQuota=600% env TEST_DATABASE_URL=… PATH=… python -m pytest -q
  ```
- **e2e** sullo stack `spena-e2e`, con i comandi delle Global Constraints di `docs/superpowers/plans/2026-11-18-pasti-correzioni.md`:
  - il `.env` da `.env.example`, cancellato alla fine;
  - `-p spena-e2e -f docker-compose.yml -f docker-compose.e2e.yml` in ogni comando;
  - il seme con le ricette e le due righe della fixture CIQUAL;
  - `down -v` e `rm .env`, sempre;
  - se lo stack c'è e non l'hai alzato tu, aspetta che sparisca.
- **Nessuna dipendenza nuova.** **Una migrazione sola**, la `0029` (Task 2), additiva e nullable.
- **I test di oggi si cambiano solo dove il piano lo dice**:
  - `test_un_pasto_inesistente_e_404_e_niente_si_crea` (Task 1: la frase e il codice nuovi);
  - le due docstring/commenti che citano «decisione 4: reparto, costo, tempi e foto stanno fuori dall'istantanea di «Annulla», che li lascia» (Task 2).

  Se un test che decide **dalla rotta** un termine già deciso risulta in `tests/api/` (Task 5), descrive il difetto che questa voce corregge: cambialo perché si aspetti il 409, e scrivilo nel report. Se cade altro, il comportamento è cambiato: si corregge il codice, non il test.

## Review Focus

1. **Il modulo non si perde mai** (Task 3).
   - Dopo l'apertura, nessuna rilettura smonta il modulo: né un errore di rete, né una ricetta diventata eliminata. All'apertura, invece, errore, 404 ed eliminata restano le schermate di oggi.
   - «Ripristina e salva la mia» manda il `PATCH {archived:false}` e poi il `PUT` **senza** `expected_version`, con i valori scritti.
   - Se il `PATCH` fallisce non parte nessun `PUT`, e il modulo è com'era.
2. **I rifiuti della sostituzione parlano a Mattia, non a Claude** (Task 1).
   - Non alimentare, riga doppia e ingrediente sparito danno le frasi di `_writing_recipe`, con gli stessi status (422, 409, 404).
   - Il pasto sparito dà 404 `meal_gone`.
   - Ogni altro rifiuto dà il 409 `has_recipe` di oggi.
   - Le frasi per Claude non cambiano.
3. **«Annulla» della sostituzione rimette tutto** (Task 2).
   - Tornano le righe, gli ingredienti tolti (stesso id, nome, reparto, figura, alias), i tempi, la foto, il reparto e il costo. La modifica di Claude torna annullabile, e la ricetta di nuovo sostituibile.
   - Un ingrediente di Claude che qualcos'altro usa non si toglie mai: la ricetta a mano, la dispensa, la lista, una scheda proposta.
   - Un nome ripreso da un altro ingrediente fa rifiutare «Annulla» **prima** di scrivere.
4. **La coda e l'anagrafica restano d'accordo** (Task 5).
   - Un termine deciso a mano durante il giro dell'AI resta `decided_by = "human"`, senza l'alias dell'AI.
   - Una decisione a mano su un termine già deciso è un 409 che non tocca niente.
   - La rotta a mano aspetta il lucchetto del giro dell'AI.
   - Provato con due sessioni vere.
5. **Ogni chiamata partita è nelle spese** (Task 6). La domanda cancellata in volo, il collasso scaduto e «Sostituisci» o «Chiedi all'AI» scaduti scrivono una riga `ok=False` senza token né costo, che «Spese dell'AI» conta fra le «senza costo». Una domanda mai partita non scrive niente.

### Preparazione (una volta, prima del Task 1)

- [ ] **Il punto di partenza.** `master` contiene la revisione:
  ```bash
  git -C /home/mactyws/coding/ais/spena merge-base --is-ancestor 0da581e master && echo ok
  ```
  Expected: `ok`. **Se non stampa `ok`**, il merge della revisione non c'è ancora: non creare niente, fermati e scrivilo nel messaggio finale della notte. Se il worktree esiste già, fermati e scrivilo.
- [ ] Il worktree, con `node_modules` collegato e nessun `.env`:
  ```bash
  cd /home/mactyws/coding/ais/spena
  git worktree add .worktrees/ricette-senza-lavoro-perso -b night/ricette-senza-lavoro-perso master
  ln -s /home/mactyws/coding/ais/spena/frontend/node_modules .worktrees/ricette-senza-lavoro-perso/frontend/node_modules
  ls .worktrees/ricette-senza-lavoro-perso/backend/alembic/versions | tail -1
  ```
  Expected: l'ultima migrazione è `0028_via_composition_ref.py`. Se è un'altra, la nuova di questo piano prende il numero dopo, e il report lo dice.
- [ ] Il database dei test:
  ```bash
  docker ps --format '{{.Names}}' | grep -x spena-db-1 || docker start spena-db-1
  docker exec spena-db-1 psql -U spena -d postgres -c 'DROP DATABASE IF EXISTS spena_test_ricette_senza_lavoro_perso WITH (FORCE)'
  docker exec spena-db-1 psql -U spena -d postgres -c 'CREATE DATABASE spena_test_ricette_senza_lavoro_perso'
  ```
- [ ] Le due voci B e D di `next-steps.md` passano a `in corso` (`[in corso] P3 · B. … → in corso su night/ricette-senza-lavoro-perso`, lo stesso per D) e si spostano in «In corso». Commit: `next-steps: ricette senza lavoro perso, in corso`.
- [ ] La linea di partenza: pytest e vitest dal worktree, uno dopo l'altro, dentro lo scope, tutto verde. **Annota** i numeri. Se non è verde, fermati e scrivilo nel report.

---

## Decisioni prese

1. **Di Mattia (2026-12-14): gli ingredienti di Claude rimasti senza uso si tolgono, solo se nient'altro li usa.**
   - Si tolgono con `delete_ingredient_if_unused`, la regola di «Annulla» di una modifica (piano `2026-11-23-pasti-quarto-giro.md`, decisione 6, schede proposte comprese).
   - Sono quelli che la modifica di Claude aveva creato (`created_ingredient_ids` della modifica che `untouched_ai_change` trova), quando la ricetta scritta a mano li sostituisce.
   - **«Annulla» della sostituzione li rimette.**
2. **Di Mattia (2026-12-14): correzioni, non funzioni nuove.** Niente schermate nuove: solo avvisi e pulsanti dentro le schermate che ci sono, con le primitive di oggi.
3. **Di Mattia: mai un vicolo cieco.** Ogni rifiuto lascia una strada (Global Constraints).
4. **Il `PUT` sulla ricetta eliminata offre «Ripristina e salva la mia»** (Claude, su delega).
   - La proposta era salvare quanto scritto come ricetta nuova nel ricettario, come fa «Scrivi la ricetta» quando arriva quella di Claude. Ripristinare è meglio qui, perché la ricetta c'è ancora (archiviata), e la strada esiste già: è il `PATCH {archived:false}` di «Annulla» dopo un'eliminazione, e la decisione 18 del 2026-11-21 rimette nel ricettario una ricetta senza pasto.
   - Ripristinandola si tengono l'id, le cotture (`cooking_events`), le varianti (`derived_from_id`) e la pagina d'import presa in carico. Una ricetta nuova lascerebbe una lapide accanto a un doppione.
   - Il modello della ricetta nuova nel ricettario si usa dove una ricetta da ripristinare non c'è: in «Scrivi la ricetta» (decisione 10).
   - Costo se è sbagliata: Mattia preferisce la copia nuova, e si cambia una funzione di `EditForm` (`createRecipe` con `meal_id: null`), senza toccare il backend.
5. **La rilettura fallita lascia il modulo, senza avviso** (Claude, su delega). Il ricettario (`isRefetchError`) tiene le righe e dice che sono dell'ultimo caricamento, perché a video ci sono **dati del server** che potrebbero essere vecchi. Nel modulo, invece, a video c'è quello che Mattia sta scrivendo: i valori e la versione sono congelati all'apertura (piano del lucchetto) e la rilettura non li usa. Il controllo vero è il `PUT` con la versione, che dice `recipe_changed` o `recipe_archived`. Un avviso «non sono riuscito ad aggiornare» su qualcosa che non si vede confonderebbe. La stessa regola vale per una rilettura che trova la ricetta eliminata: il modulo resta, e il salvataggio lo dirà con la sua strada. Costo se è sbagliata: una riga d'avviso in più sotto il titolo.
6. **La coda si protegge sul server** (Claude, su delega, come proposto).
   - La passata che scrive le decisioni dell'AI rilegge col lucchetto, in ordine di `id`, **tutti** i termini del giro, e scrive solo su quelli ancora `pending`. Si rileggono tutti, anche quelli senza proposta, perché `still_pending` conti giusto.
   - La rotta a mano prende il suo termine col lucchetto, e `decide_by_hand` rifiuta un termine già deciso. La guardia sta lì perché la usano tutti (rotta, `fix_registry`, fusione), e le altre strade arrivano già con un termine `pending`.
   - Il termine conteso va a chi committa per primo, e l'altro lo sa: l'AI lo salta, la persona riceve il 409.
   - Bloccare le schede durante i 4 minuti sarebbe un vicolo cieco proprio quando la coda manuale deve funzionare.
   - Costo se è sbagliata: una persona che voleva davvero riscrivere una decisione dell'AI dalla scheda deve annullarla prima. La frase lo dice.
7. **La riga della chiamata scaduta** (Claude, su delega).
   - `ok=False` con `LlmUsage()` (nessun modello, token o costo), come le fallite di oggi senza risposta: «Spese dell'AI» (H1) le conta in `unpriced_calls`, «senza costo», mai come zero.
   - Si scrive solo se la chiamata è partita: una domanda ferma al semaforo quando scade il tempo non è una chiamata.
   - Il collasso con la scadenza già passata non parte, invece di partire e cancellarsi subito.
   - Le strade dell'SDK di Claude (chat, pianificazione, coda delle ricette) scrivono già la riga del tempo massimo (`_fail`, `_settle_meal`, `test_un_tempo_massimo_non_ha_costo`): non si toccano.
8. **«Annulla» della sostituzione rimette anche reparto e costo** (Claude, su delega). Cambia la decisione 4 del piano `2026-11-22-ricetta-a-mano-vince.md`, che non era di Mattia. Allora l'istantanea non li portava, e lasciarli costava niente. Ora `replaced.outside` li porta comunque, e «Annulla» vuol dire la ricetta di Claude com'era: con il reparto e il costo scritti a mano, la ricetta di Claude sarebbe un ibrido. Costo se è sbagliata: due campi da togliere da `outside`.
9. **Gli ingredienti tolti si ricreano con lo stesso id** (Claude, su delega).
   - Lo stesso id è quel che fa tornare l'istantanea di Claude uguale. Così la sua modifica torna annullabile, e la ricetta torna «intatta».
   - Si salvano `name`, `display_name`, `category`, `emoji` e gli alias (`alias`, `source`). Non si salvano la scelta CIQUAL, i pesi per unità e i sostituti, che la cancellazione porta via in CASCADE: per un ingrediente nato minuti prima dalla coda sono quasi sempre vuoti. Il costo è un `decide_ciqual` o un `decide_grams` da rifare su quell'ingrediente, se nel frattempo li aveva.
   - Un nome che intanto un altro ingrediente ha preso fa rifiutare «Annulla» con `INGREDIENT_GONE_MESSAGE` («Un ingrediente della versione di prima non c'è più: correggi la ricetta dal modulo.»), prima di scrivere. Resta la ricetta a mano, che si corregge dal modulo.
   - La migrazione serve perché questi dati non hanno un posto: l'istantanea (`before`) dice solo gli id.
10. **«Scrivi la ricetta» salva nel ricettario anche quando il pasto non può più averla** (Claude, su delega). Il 409 `no_recipe_here` (diventato un avanzo, fuori casa, una bozza) e il 404 `meal_gone` oggi mostrano la frase e lasciano il modulo senza uscita: quanto scritto si perde. Si offre la strada che c'è già per `has_recipe`, `keepInBook`. Per avere il codice, il `POST` sul pasto inesistente risponde `{"code": "meal_gone", "detail": "Il pasto non esiste più."}`, con lo status 404 di oggi. Costo se è sbagliata: due righe del modulo.
11. **La ricetta di Claude torna sostituibile dopo «Annulla»** (Claude, su delega). `untouched_ai_change` conta solo le modifiche non annullate. Un «Annulla» rimette la ricetta esattamente come l'ha lasciata Claude, e `change_is_undoable` della sua modifica lo verifica come oggi. Senza questo, un secondo «Scrivi la ricetta» direbbe «Nel frattempo è arrivata la ricetta di Claude», che è falso.
12. **Dove si torna dopo «Ripristina e salva la mia»** (Claude, su delega). Al pasto solo se la ricetta salvata ha ancora quel pasto (`saved.meal?.id === mealId`), altrimenti al dettaglio della ricetta. L'avviso è «Ripristinata e salvata.». Se la ricetta era fuori dal ricettario e ora ci sta (il suo pasto non c'è più), l'avviso è «Il suo pasto non c'è più: ripristinata e salvata nel ricettario.».

## Margine di autonomia

- **Liberi**: i nomi interni e dei test; i valori di `WriteRefusalCode` (suggeriti `stale`, `invalid`, `unknown_name`, `line_without_ingredient`, `ingredient_missing`, `non_food`, `repeated`, `meal_gone`, `create_only`, `recipe_deleted`); i nomi delle funzioni estratte da `_writing_recipe`; come `RecipeEditScreen` ricorda la ricetta di apertura (suggerito: uno `useState` impostato durante il rendering alla prima lettura buona, il modello «storing information from previous renders» di React).
- **Fissi**: le parole fra «»; i codici `recipe_archived` e `meal_gone`; la colonna `recipe_changes.replaced` con le chiavi `outside` e `removed_ingredients`; `finish_replacement`; `lock_term`; `isRecipeArchived`.
- **Fermati** (voce `bloccato` nel report):
  - se un test di concorrenza va in stallo: non allungare le attese per farlo passare;
  - se ricreare un ingrediente con lo stesso id urta un vincolo che il piano non dice;
  - se `delete_ingredient_if_unused` risulta chiamata dalla sostituzione su un ingrediente che la ricetta a mano usa (vorrebbe dire che le righe nuove non sono ancora scritte nel punto in cui la chiami);
  - se `decide_by_hand` risulta chiamata, da una strada che il piano non nomina, su un termine non `pending`.

---

### Task 1: i rifiuti che arrivano al modulo

**Files:**
- Modify: `backend/app/services/meal_recipes.py` (`WriteRefusalCode`; `RecipeWriteRefused(message, code, subject=None)`; ogni `raise RecipeWriteRefused(…)` col suo codice, `_invalid` compreso)
- Modify: `backend/app/api/recipes.py`:
  - `RECIPE_ARCHIVED_CODE = "recipe_archived"`: il `PUT` sulla ricetta eliminata risponde con un `JSONResponse` 409, dopo `session.rollback()`;
  - `MEAL_GONE_CODE = "meal_gone"`: il `POST` sul pasto inesistente risponde con un `JSONResponse` 404 `{"code": "meal_gone", "detail": MEAL_GONE_MESSAGE}`;
  - le frasi di `_writing_recipe` in funzioni comuni (il non alimentare, la riga doppia con e senza nome, il riferimento sparito);
  - `_replace_untouched_ai_recipe` traduce i codici.
- Test: `backend/tests/api/test_recipes_meal.py`, `backend/tests/db/test_meal_lock.py`, `backend/tests/services/test_meal_recipes.py`

**Interfaces:**
- Produces:
  - `class WriteRefusalCode(StrEnum)`;
  - `RecipeWriteRefused.code: WriteRefusalCode`, e `RecipeWriteRefused.subject: str | None`, il `display_name` per il non alimentare e la riga doppia;
  - nel `POST` che sostituisce, la tabella:

    | codice | risposta |
    |---|---|
    | `non_food` | 422, ««X» non è un alimento: una ricetta non può averlo fra gli ingredienti. Toglilo dalla riga, poi salva.» |
    | `repeated` | 409, «Due righe puntano allo stesso ingrediente, «X»: togline una, poi salva.» |
    | `ingredient_missing` | 404, «Un ingrediente agganciato è inesistente, forse unito a un altro: togli quella riga e aggiungilo di nuovo, poi salva.» |
    | `meal_gone` | 404, `{"code": "meal_gone", "detail": "Il pasto non esiste più."}` |
    | ogni altro (`stale` compreso) | il 409 `has_recipe` di oggi (`_has_recipe()`) |

    Le tre frasi sono quelle di oggi in `_writing_recipe`, che le usa dalle stesse funzioni.
- Il confronto `exc.message == STALE_WRITE_MESSAGE` sparisce: si guarda il codice.

- [ ] **Step 1: I test che falliscono.**
  - `test_meal_recipes.py`, `test_ogni_rifiuto_ha_il_suo_codice`, parametrizzato sui casi raggiungibili con i servizi veri:
    - una riga su un ingrediente `casa` → `non_food`, con `subject` il suo `display_name`;
    - due righe sullo stesso ingrediente → `repeated`;
    - un `ingredient_id` inventato → `ingredient_missing`;
    - `expected` diverso → `stale`;
    - `allowed_recipe_ids=frozenset({None})` su un pasto con ricetta → `create_only`;
    - `lock_meal` finto che torna `None` → `meal_gone`.

    In tutti, `message` è la frase di oggi (le costanti del modulo, o il testo che i test degli strumenti già controllano).
  - `test_recipes_meal.py`, sul modello di `test_scrivi_la_ricetta_dopo_la_coda_prende_il_suo_posto` (`_della_coda` e poi il `POST` con `meal_id`):
    - `test_la_sostituzione_con_un_non_alimentare_dice_la_frase_del_modulo`: una riga su «Detersivo» (`casa`) → 422 con la frase della tabella, e la ricetta del pasto ha ancora il titolo «Pasta della coda»;
    - `test_la_sostituzione_con_una_riga_doppia_dice_la_frase_del_modulo` → 409 con la frase, senza `code`;
    - `test_la_sostituzione_con_un_ingrediente_sparito_dice_la_frase_del_modulo` (un `ingredient_id` casuale) → 404 con la frase;
    - `test_la_sostituzione_col_pasto_sparito_e_meal_gone`: `monkeypatch` di `app.services.meal_recipes.lock_meal` che torna `None` → 404, `code == "meal_gone"`, `detail == "Il pasto non esiste più."`;
    - `test_un_pasto_fuori_casa_con_la_ricetta_di_claude_non_si_sostituisce`: dopo `_della_coda`, `update_meal(session, meal, {"away": True})` dal servizio (la ricetta resta, nascosta: decisione di Mattia del 2026-11-18), commit. Il `POST` dà 409 `no_recipe_here` con «Un pasto fuori casa non ha una ricetta.». Il conto delle ricette e dei `RecipeChange` del pasto non cambia, e la ricetta ha ancora il titolo della coda.
  - `test_un_pasto_inesistente_e_404_e_niente_si_crea` **cambia** (Global Constraints): `code == "meal_gone"` e `detail == "Il pasto non esiste più."`.
  - `test_meal_lock.py`, `test_il_put_mentre_si_elimina_il_pasto_e_recipe_archived` (oggi nessun test copre il `PUT` su una ricetta eliminata a modulo aperto; quello che legge `RECIPE_ARCHIVED` è del `PATCH`). Sul modello di `test_salva_nel_ricettario_mentre_si_elimina_il_pasto`, con il `PUT` di `test_il_put_aspetta_la_chat_e_poi_dice_che_e_cambiata`: A elimina il pasto col pasto bloccato, il `PUT` (con la versione letta all'apertura) aspetta, A committa. La risposta è 409 `{"code": "recipe_archived", "detail": RECIPE_ARCHIVED}`, la ricetta è ancora eliminata con il titolo di prima, e nessuna ricetta resta orfana (`_orfane`).
- [ ] **Step 2: Falliscono**: il comando di pytest con i tre file. Expected: `AttributeError` su `code`, e le frasi per Claude al posto di quelle del modulo.
- [ ] **Step 3: Il codice.**
  1. In `meal_recipes.py`, `code` è un argomento **obbligatorio** di `RecipeWriteRefused`: ogni `raise` dice il suo, e nessuno resta senza.
  2. Le conversioni di `NonFoodInRecipe` e `RepeatedIngredient` passano `subject=exc.display_name`.
  3. In `recipes.py`, `_writing_recipe` chiama le funzioni estratte, e il suo comportamento non cambia.
  4. In `_replace_untouched_ai_recipe`, un `match exc.code` sulla tabella, sempre dopo `session.rollback()`, come oggi.
  5. Il `PUT`: `if recipe.archived_at is not None:` → `await session.rollback()`, poi il `JSONResponse` con `code` e `detail` (`RECIPE_ARCHIVED`, la frase di oggi). Le altre risposte con `RECIPE_ARCHIVED` (il `PATCH`, `ai_variant`) restano come sono.
- [ ] **Step 4: Passano**, con `tests/services/test_claude_tools.py` e `tests/services/test_recipe_jobs.py` (le frasi per Claude), poi la suite intera dentro lo scope.
- [ ] **Step 5: Commit**: `fix(ricette): i rifiuti della sostituzione e del modulo con le frasi del modulo e un codice; la ricetta eliminata e il pasto sparito si riconoscono`.

### Task 2: «Annulla» della sostituzione rimette tutto, e gli ingredienti di Claude senza uso se ne vanno

**Files:**
- Create: `backend/alembic/versions/0029_sostituzione_annullabile.py` (`recipe_changes.replaced`, JSONB, nullable, senza default; `downgrade` la toglie)
- Modify: `backend/app/db/models/recipe_change.py` (`replaced: Mapped[dict[str, Any] | None]`, con un commento: c'è solo sulla modifica del `POST` che sostituisce)
- Modify: `backend/app/services/meal_recipes.py`:
  - `outside_snapshot(recipe) -> dict`;
  - `finish_replacement`;
  - `undo_recipe_change`: ricrea gli ingredienti, rimette `outside`;
  - `untouched_ai_change`: conta solo le modifiche non annullate.
- Modify: `backend/app/api/recipes.py` (`_replace_untouched_ai_recipe` chiama `finish_replacement`; il commento «decisione 4» si riscrive)
- Test: `backend/tests/db/test_migration_0029.py` (sul modello di `test_migration_0028.py`), `backend/tests/api/test_recipes_meal.py`, `backend/tests/services/test_meal_recipes.py`; `tests/db/test_metadata_matches_migrations.py` deve passare com'è.

**Interfaces:**
- Produces:
  - `def outside_snapshot(recipe: Recipe) -> dict[str, Any]`: `{"category", "cost", "prep_minutes", "cook_minutes", "image_url"}`, i valori della ricetta.
  - `async def finish_replacement(session, *, change: RecipeChange, ai_change: RecipeChange, apply_form: Callable[[Recipe], None]) -> None`. La chiama la rotta dopo `write_meal_recipe`, col pasto ancora bloccato da quella. Nell'ordine:
    1. rilegge la ricetta;
    2. salva `outside_snapshot`;
    3. chiama `apply_form`: la rotta scrive reparto e costo e chiama `_apply_times_and_image`;
    4. per ogni id di `ai_change.created_ingredient_ids` che esiste ancora, fotografa `{"id", "name", "display_name", "category", "emoji", "aliases": [{"alias", "source"}]}` e chiama `delete_ingredient_if_unused`. Le fotografie degli ingredienti davvero cancellati vanno in `removed_ingredients`;
    5. scrive `change.replaced = {"outside": …, "removed_ingredients": […]}` (assegnato, non mutato: è JSONB) e fa `flush`.
  - In `undo_recipe_change`, se `change.replaced` non è `None`:
    1. **Prima di scrivere**, gli ingredienti di `removed_ingredients` che non esistono si cercano per nome (`find_by_name`). Se un altro ingrediente ha quel nome, `ChangeRefusal(STALE, INGREDIENT_GONE_MESSAGE)`.
    2. Il controllo `wanted` salta gli id che si stanno per ricreare.
    3. Dentro il SAVEPOINT, per primi, si ricreano gli ingredienti: `Ingredient(id=…, name=…, display_name=…, category=…, emoji=…)` più i loro `IngredientAlias`, con `flush`.
    4. Poi la versione di prima, come oggi, e `outside` sulla ricetta.
    5. Per ultimi, come oggi, gli `created_ingredient_ids` della modifica (quelli della ricetta a mano) se nient'altro li usa.
  - `untouched_ai_change`: la query delle modifiche filtra `RecipeChange.undone_at.is_(None)`. Le altre condizioni (una sola, di creazione, annullabile) non cambiano.

- [ ] **Step 1: I test che falliscono.**
  - `test_migration_0029.py`: dopo l'upgrade la colonna c'è, nullable, e le righe di prima hanno `NULL`; il downgrade la toglie.
  - `test_recipes_meal.py`, con una coda che crea un ingrediente: un `_della_coda` con anche `DraftLine(None, "spinaci novelli", IngredientCategory.VERDURA, "secondary", "100 g", None)`.
    - `test_la_sostituzione_toglie_gli_ingredienti_di_claude_rimasti_senza_uso`: la ricetta a mano ha solo la pasta. Dopo il `POST`, «spinaci novelli» non c'è più, e `replaced["removed_ingredients"]` della modifica ha la sua fotografia.
    - `@pytest.mark.parametrize("uso", ["ricetta a mano", "dispensa", "lista", "scheda proposta"])`, `test_la_sostituzione_tiene_un_ingrediente_di_claude_che_altro_usa`. L'uso si prepara con i servizi veri:
      - la riga nella ricetta a mano;
      - `add_pantry_item` per la dispensa;
      - `add_item` per la lista;
      - `propose_card` con `ListProposal` per la scheda.

      L'ingrediente resta, e non è in `removed_ingredients`.
    - `test_annulla_della_sostituzione_rimette_gli_ingredienti_tolti`: prima della sostituzione, l'ingrediente ha `emoji` «🥬» e un alias «spinacini» (`add_alias`, `source="manual"`). Dopo «Annulla» dalla rotta:
      - l'ingrediente c'è, con lo **stesso id**, nome, `display_name`, reparto, figura e alias;
      - la ricetta del pasto ha le righe della coda;
      - `change_is_undoable` della modifica della coda è vero.
    - `test_annulla_della_sostituzione_rimette_tempi_foto_reparto_e_costo`:
      1. la ricetta della coda prende `prep_minutes=99`, `image_url` e `category` con un `update` diretto, come `test_i_tempi_e_la_foto_del_modulo_restano_al_posto_di_quella_di_claude`, e `cost=1` col `PATCH {cost: 1}` della rotta;
      2. il `POST` a mano manda `prep_minutes=10`, `cook_minutes=0`, `remove_image=True`, un altro reparto del ricettario e `cost=3`;
      3. dopo «Annulla» i cinque campi sono quelli del punto 1.
    - `test_annulla_col_nome_preso_da_un_altro_ingrediente_si_rifiuta`: dopo la sostituzione, `create_ingredient(… "spinaci novelli" …)`. «Annulla» → 409 `change_stale` con `INGREDIENT_GONE_MESSAGE`. La ricetta a mano è intatta, e la modifica non è annullata.
    - `test_dopo_annulla_la_ricetta_di_claude_si_sostituisce_di_nuovo`: sostituzione, «Annulla», un secondo `POST` a mano → 201 con `undo_change_id`.
    - `test_i_test_di_oggi_della_sostituzione_restano`: nessun test nuovo. `test_il_reparto_e_il_costo_del_modulo_restano`, `test_i_tempi_e_la_foto_del_modulo_restano_al_posto_di_quella_di_claude` e `test_senza_i_tempi_nel_corpo_la_sostituzione_li_lascia` passano **com'erano**: parlano del dopo-sostituzione, non del dopo-«Annulla».
  - `test_meal_recipes.py`:
    - `test_una_modifica_della_chat_non_ha_replaced`: `write_meal_recipe` lascia `replaced` a `None`, e il suo «Annulla» è quello di oggi (`test_annulla_toglie_l_ingrediente_creato` e gli altri restano com'erano);
    - `test_intatta_dopo_una_modifica_annullata`: coda, poi una modifica della chat, poi «Annulla» della chat → `untouched_ai_change` torna la modifica della coda.
- [ ] **Step 2: Falliscono**: il comando di pytest con quei file. Expected: la colonna che non c'è, poi l'ingrediente che resta.
- [ ] **Step 3: Il codice.**
  - La migrazione come la `0028`: `op.add_column("recipe_changes", sa.Column("replaced", postgresql.JSONB(), nullable=True))`.
  - Nella rotta, `finish_replacement` prende il posto delle righe dopo `write_meal_recipe` che oggi scrivono reparto, costo, tempi e foto. Il commento della decisione 4 si riscrive: «reparto, costo, tempi e foto stanno fuori dall'istantanea: `finish_replacement` li salva in `replaced.outside`, e «Annulla» li rimette (decisione 8 del piano 2026-12-14)».
  - La docstring di `undo_recipe_change` dice in che ordine si ricrea e si cancella, e perché lo stesso id.
- [ ] **Step 4: Passano**, con `tests/services/test_meal_chat_turn.py`, `tests/api/test_meal_chat.py` (le modifiche nella chat, `kept_note`) e `tests/db/test_meal_lock.py`, poi la suite intera dentro lo scope.
- [ ] **Step 5: Commit**: `fix(pasti): la ricetta a mano toglie gli ingredienti di Claude rimasti senza uso, e «Annulla» rimette ingredienti, tempi, foto, reparto e costo`.

### Task 3: il modulo della modifica resta, e la ricetta eliminata si ripristina col tuo testo

**Files:**
- Modify: `frontend/src/features/recipes/api.ts` (`isRecipeArchived(error): error is ApiError`, accanto a `isRecipeChanged`)
- Modify: `frontend/src/features/recipe-form/RecipeForm.tsx` (la frase sotto il pulsante non ripete un `recipe_archived`, come non ripete un `recipe_changed`)
- Modify: `frontend/src/features/recipe-form/RecipeEditScreen.tsx`:
  - la ricetta di apertura ricordata;
  - in `EditForm`, lo stato `archived`, l'avviso con «Ripristina e salva la mia», `restoreAndSave`;
  - `overwrite` riconosce anche `recipe_archived`.
- Test: `frontend/src/features/recipe-form/RecipeEditScreen.test.tsx`

**Interfaces:**
- Consumes: il 409 `{code: "recipe_archived", detail}` (Task 1); `setRecipeArchived` e `updateRecipe` di oggi; `RecipeDetail.in_book` e `meal` (facoltativi: si leggono `in_book ?? true` e `meal ?? null`).
- Produces:
  - l'avviso `Alert tone="note"` con il `detail` del server, poi sotto la riga «Quello che hai scritto non è perso: ripristinala e salva la tua versione.»;
  - i pulsanti `Button variant="primary"` «Ripristina e salva la mia» (`busy` mentre lavora) e `Link` con `buttonClasses("secondary")` «Vai alla ricetta» (`/ricette/:id`).
  - `restoreAndSave`:
    1. `setRecipeArchived(id, false)`;
    2. `updateRecipe(id, recipeBody(values))`, senza versione;
    3. l'avviso della decisione 12 e il posto dove tornare.

    Un `PATCH` fallito mostra l'avviso di oggi, «Non sono riuscito a completare l'operazione. Il modulo è com'era: riprova.», senza `PUT`. Un `PUT` fallito dopo il ripristino toglie l'avviso dell'eliminata (non lo è più) e mostra lo stesso avviso: il prossimo «Salva le modifiche» fa il `PUT` di sempre, con la sua frase.

- [ ] **Step 1: I test che falliscono**, sul modello di quelli di oggi del file (`stubFetch`, `renderEdit`):
  - «una rilettura che fallisce lascia il modulo con quello che hai scritto»:
    1. aperto il modulo, si scrive «Pasta al pomodoro fresco» nel titolo;
    2. il `GET` della ricetta risponde 500 (o la `fetch` rifiuta), e si fa partire la rilettura col client del test (`refetchQueries({ queryKey: ["recipe", "r1", null] })` dentro `act`);
    3. il campo ha ancora il testo scritto, e «Non sono riuscito a caricare questa ricetta.» non c'è.
  - «una rilettura che trova la ricetta eliminata lascia il modulo»: lo stesso, con il `GET` che risponde la ricetta con `archived_at` pieno. Il modulo resta, e «Vai alla ricetta» non c'è.
  - «all'apertura, l'errore e l'eliminata restano le schermate di oggi»: i test di oggi su quei rami passano com'erano. Se non ce n'è uno per l'eliminata all'apertura, aggiungilo.
  - «la ricetta eliminata a modulo aperto: Ripristina e salva la mia»:
    1. il `PUT` risponde 409 `{ code: "recipe_archived", detail: "Questa ricetta è stata eliminata: ripristinala prima di modificarla." }`;
    2. si leggono il `detail`, una volta sola (non anche sotto «Salva le modifiche»), e «Quello che hai scritto non è perso: ripristinala e salva la tua versione.»;
    3. premuto «Ripristina e salva la mia», la `fetch` vede, in ordine, il `PATCH` con `{ archived: false }` e il `PUT` con il titolo scritto e **senza** `expected_version`;
    4. l'avviso dell'app è «Ripristinata e salvata.» e la pagina è `/ricette/r1`.
  - «dal pasto, se il pasto non c'è più si va nel ricettario»: aperto da `/ricette/r1/modifica?pasto=m1`, con la ricetta di apertura `in_book: false`. Il `PUT` dopo il ripristino risponde `in_book: true, meal: null` → «Il suo pasto non c'è più: ripristinata e salvata nel ricettario.», e la pagina è `/ricette/r1`, non `/pasti/m1`.
  - «dal pasto, col pasto ancora lì si torna al pasto»: il `PUT` risponde `meal: { id: "m1", … }` → la pagina è `/pasti/m1`.
  - «il ripristino che fallisce non salva e non perde niente»: il `PATCH` risponde 500. Si legge l'avviso di oggi, nessun `PUT` è partito, e il titolo scritto c'è ancora.
  - «Salva comunque la mia su una ricetta intanto eliminata»: il primo `PUT` dà `recipe_changed`, quello di «Salva comunque la mia» dà `recipe_archived`. Al posto dell'avviso «La ricetta è cambiata…» c'è quello dell'eliminata, con «Ripristina e salva la mia».
- [ ] **Step 2: Falliscono**: `npx vitest run --maxWorkers=4 src/features/recipe-form`.
- [ ] **Step 3: Il codice.**
  - In `RecipeEditScreen`, le schermate «Carico…», 404, errore ed eliminata si mostrano solo se il modulo non è ancora stato costruito. Da quando c'è, `current = fresh ?? opened`. La chiave di `EditForm` resta `reloads`.
  - Un commento cita la decisione 5: la rilettura non smonta il modulo, il `PUT` con la versione è il controllo.
  - Niente colore nuovo, niente primitive nuove.
- [ ] **Step 4: Passano**, poi `npx vitest run --maxWorkers=4` dentro lo scope, `npm run typecheck`, `npm run lint`, `npm run build`.
- [ ] **Step 5: Commit**: `fix(ricette): il modulo della modifica non si perde in una rilettura, e una ricetta eliminata a modulo aperto si ripristina col tuo testo`.

### Task 4: «Scrivi la ricetta»: la chat che si rilegge, e il ricettario quando il pasto non può più averla

**Files:**
- Modify: `frontend/src/features/meals/MealRecipeNewScreen.tsx`
- Test: `frontend/src/features/meals/MealRecipeNewScreen.test.tsx`

**Interfaces:**
- Consumes:
  - `dishChatKey(mealId)` da `../meal-chat/api`;
  - la risposta di `undoRecipeChange`, che è la chat del piatto (`DishChat`);
  - i codici `has_recipe` e `no_recipe_here` (409) e `meal_gone` (404, Task 1).
- Produces:
  - Dopo una sostituzione (`saved.undo_change_id`), `invalidateQueries({ queryKey: dishChatKey(id) })`: la modifica di Claude nella chat non è più annullabile.
  - Dopo «Annulla» riuscito, `setQueryData(dishChatKey(id), next)` con la risposta, come fa `DishChat.undoChange`.
  - Lo stato `arrived` diventa il tipo di rifiuto: `"arrived" | "no_recipe_here" | "meal_gone" | null`.
    - Per `arrived` restano l'avviso e i due pulsanti di oggi.
    - Per gli altri due: `Alert tone="note"` con «Quella che hai scritto non è persa: puoi salvarla nel ricettario.», il pulsante «Salva nel ricettario» (`keepInBook` di oggi) e un `Link` `buttonClasses("secondary")`. Il link è «Torna al pasto» (`/pasti/:id`) per `no_recipe_here`, «Vai ai pasti» (`/pasti`) per `meal_gone`.
    - La frase del server resta quella che `RecipeForm` mostra sotto il pulsante, come oggi per `has_recipe`.

- [ ] **Step 1: I test che falliscono.**
  - «dopo Annulla la chat del piatto è quella che risponde il server»:
    1. il client del test ha in cache una chat del piatto per `m1`;
    2. il `POST` dell'annullamento risponde una chat diversa (un messaggio in più);
    3. premuto «Annulla» nell'avviso, `getQueryData(dishChatKey("m1"))` è la risposta.
  - «salvata al posto di quella di Claude, la chat del piatto si rilegge»: dopo il `POST` con `undo_change_id`, la query `dishChatKey("m1")` in cache è invalidata (`getQueryState(…)?.isInvalidated`).
  - «un pasto andato fuori casa intanto: quel che hai scritto va nel ricettario»:
    1. il `POST` risponde 409 `{ code: "no_recipe_here", detail: "Un pasto fuori casa non ha una ricetta." }`;
    2. si leggono la frase e «Quella che hai scritto non è persa: puoi salvarla nel ricettario.»;
    3. «Salva nel ricettario» manda un `POST` con `meal_id: null` e `source: "manual"`;
    4. «Torna al pasto» porta a `/pasti/m1`.
  - «il pasto eliminato intanto»: 404 `{ code: "meal_gone", detail: "Il pasto non esiste più." }` → lo stesso avviso, e «Vai ai pasti» porta a `/pasti`.
  - Il test di oggi su `has_recipe` passa com'era.
- [ ] **Step 2: Falliscono**: `npx vitest run --maxWorkers=4 src/features/meals`.
- [ ] **Step 3: Il codice.** Nel `catch` di `save`, il codice si legge per `status === 409 || status === 404`. Niente colore nuovo.
- [ ] **Step 4: Passano**, poi `npx vitest run --maxWorkers=4` dentro lo scope, `npm run typecheck`, `npm run lint`, `npm run build`.
- [ ] **Step 5: Commit**: `fix(pasti): dopo la ricetta a mano e il suo «Annulla» la chat del piatto si rilegge; un pasto che non può più averla lascia salvare nel ricettario`.

### Task 5: la coda dell'import non riscrive una decisione presa a mano

**Files:**
- Modify: `backend/app/repositories/imports.py` (`lock_term`)
- Modify: `backend/app/services/recipe_import/manual.py` (la guardia del termine già deciso, `ALREADY_DECIDED`)
- Modify: `backend/app/services/recipe_import/decide.py` (`decide_terms`: la rilettura col lucchetto prima della passata che scrive)
- Modify: `backend/app/api/imports.py` (la rotta `/terms/{term_id}/decision` usa `lock_term`)
- Modify: `frontend/src/features/recipe-import/ImportQueueScreen.tsx` (su un 409 della decisione, la coda e lo stato si rileggono)
- Test: `backend/tests/db/test_decisione_concorrente.py` (nuovo; `maker`, `_client` e `_aspetta` importati da `tests/db/test_meal_lock.py`, o copiati se l'import dei fixture non funziona), `backend/tests/api/test_imports.py`, `frontend/src/features/recipe-import/ImportQueueScreen.test.tsx`

**Interfaces:**
- Produces:
  - `async def lock_term(session, term_id) -> ImportTerm | None`: `select(ImportTerm).where(ImportTerm.id == term_id).with_for_update().execution_options(populate_existing=True)`.
  - In `decide_by_hand`, prima di tutto: se `term.decision != TermDecision.PENDING`, `DecisionRefused(Refusal.CONFLICT, ALREADY_DECIDED.format(name=term.display_name))`, con `ALREADY_DECIDED = "«{name}» è già stato deciso nel frattempo: lo trovi fra le decisioni, e da lì si annulla."`.
  - In `decide_terms`, dopo le righe di spesa e prima del ciclo delle proposte, una query sola rilegge **tutti** i termini del giro: `id in […]`, `order_by(ImportTerm.id)`, `with_for_update()`, `populate_existing`. Nel ciclo, un termine non più `PENDING` si salta (`continue`), con un commento che cita la decisione 6. `still_pending` si conta sugli oggetti riletti.
  - Il frontend: nella `useMutation` `decide`, `onError` con un `ApiError` 409 invalida `["import-terms"]` e `["import-status"]`. La frase la mostra già `decisionErrorMessage`.

- [ ] **Step 1: I test che falliscono.**
  - `test_decisione_concorrente.py`, `test_un_termine_deciso_a_mano_durante_il_giro_dell_ai_resta_della_persona`:
    1. Il setup, committato con `maker`: «pasta» e due termini `pending`, «Rigatoni» e «Speck».
    2. Un finto LLM (sul modello di `ScriptedLlm` di `tests/llm_fakes.py`) risponde `llm_map("pasta")` a tutti e due. Prima di rispondere per «Speck», apre un'altra sessione `maker()`, rilegge il termine, chiama `decide_by_hand(…, ManualDecision(action="ignore"))` e committa.
    3. `decide_terms` gira in una terza sessione, con quel client, e committa.

    In una sessione di controllo:
    - «Speck» è `IGNORED`, `decided_by == "human"`, e «pasta» non ha l'alias «speck»;
    - «Rigatoni» è `MAPPED` dall'AI;
    - l'esito ha `applied == 1` e `still_pending == 0`.
  - `test_la_decisione_a_mano_aspetta_il_giro_dell_ai_e_poi_si_rifiuta`:
    1. la sessione A prende `lock_term` su «Speck» e lo decide come farebbe l'AI (`MAPPED`, `decided_by="ai"`, alias), senza committare;
    2. il `POST /api/v1/imports/terms/{id}/decision` (`ignore`) parte in un task col client di `_client(maker, …)`;
    3. `_aspetta(task)`: il task è fermo sul lucchetto;
    4. A committa.

    La rotta risponde 409 con la frase di `ALREADY_DECIDED`. Il termine è ancora `MAPPED` dall'AI, con un alias solo.
  - `test_imports.py`, `test_decidere_un_termine_gia_deciso_e_409_e_non_tocca_niente`: un termine deciso dall'AI (con i servizi, o come nei test di `test_imports_decided_list.py`). Il `POST` della decisione → 409 con la frase; `decision`, `decided_by`, `ingredient_id` e il numero di alias non cambiano.
  - Cerca in `backend/tests/api/` un test di oggi che decide dalla rotta un termine già deciso (Global Constraints).
  - `ImportQueueScreen.test.tsx`, «una decisione su un termine già deciso rilegge la coda»: la `POST` della decisione risponde 409 con il `detail` di `ALREADY_DECIDED`. Si legge la frase, e la `fetch` dei termini in coda parte di nuovo.
- [ ] **Step 2: Falliscono**: il comando di pytest con i due file, poi `npx vitest run --maxWorkers=4 src/features/recipe-import`. Expected: il primo test trova «Speck» `MAPPED` dall'AI.
- [ ] **Step 3: Il codice.**
  - La rotta: `term = await lock_term(session, term_id)` al posto di `get_term`; il 409 viene da `_REFUSAL_STATUS[Refusal.CONFLICT]`.
  - La docstring di `decide_terms` aggiunge, dopo il paragrafo delle scritture in sequenza: «Le scritture rileggono i termini col lucchetto, e uno deciso a mano intanto non si tocca: la persona vince su una risposta arrivata dopo di lei.»
  - Le guardie di `fix_registry.decide` e `remap` restano: la nuova le ripete in un posto che le copre tutte.
- [ ] **Step 4: Passano**, con `tests/api/test_imports_decide.py`, `tests/api/test_imports_undo.py`, `tests/services/test_registry_merge*.py` (la fusione ridecide i termini dopo averli annullati) e `tests/test_fix_registry_cli.py`, poi la suite intera e vitest intera, una dopo l'altra, dentro lo scope.
- [ ] **Step 5: Commit**: `fix(import): una decisione presa a mano durante il giro dell'AI resta, e una decisione su un termine già deciso si rifiuta`.

### Task 6: le chiamate fermate dalla scadenza nelle «Spese dell'AI»

**Files:**
- Modify: `backend/app/services/recipe_import/decide.py`:
  - `ask` dentro `decide_terms`: `except asyncio.CancelledError` intorno a `decide_one`, che aggiunge la `Spesa` e rilancia;
  - `collapse_creates`: la `Spesa` fallita sulla scadenza, e niente chiamata se la scadenza è già passata.
- Modify: `backend/app/services/substitutions.py` (`decide_pair`: `record_llm_call(… ok=False, usage=LlmUsage())` nel ramo `TimeoutError`)
- Test: `backend/tests/api/test_imports_decide.py`, `backend/tests/api/test_substitutions_recipe.py`, `backend/tests/api/test_substitutions_registry.py` («Chiedi all'AI» in Anagrafica), `backend/tests/services/test_collapse.py`

**Interfaces:**
- Produces:
  - `Spesa(LlmCallSite.TERM_DECISION, LlmUsage(), ok=False)` per ogni domanda cancellata **dopo** essere entrata nel semaforo e aver passato il controllo di `stopped`. La cancellazione che arriva mentre si aspetta il semaforo resta fuori dal `try`, e non scrive niente.
  - `collapse_creates`:
    - con `deadline_at` già passato (`asyncio.get_running_loop().time() >= deadline_at`) torna `(list(proposals), None)` senza chiamare;
    - su `TimeoutError` torna `(list(proposals), Spesa(LlmCallSite.TERM_COLLAPSE, LlmUsage(), ok=False))`.
  - `decide_pair` su `TimeoutError` registra la riga `INGREDIENT_SUBSTITUTES` fallita, poi torna `PairOutcome(failed=True, notice=TOO_SLOW_NOTICE)` come oggi.

- [ ] **Step 1: I test che falliscono.**
  - `test_imports_decide.py`:
    - `test_la_scadenza_scrive_nelle_spese_le_domande_fermate`: lo schema di `test_la_scadenza_lascia_in_coda_chi_non_ha_risposto` («Speck» e «Guanciale» lenti). Dopo la rotta, `llm_calls` ha per `term_decision` una riga `ok` con costo e due `ok=False` con `cost_usd`, `prompt_tokens` e `completion_tokens` a `NULL`. `spend_by_section` sullo stesso intervallo dà, per quella sezione, `calls == 3` e `unpriced_calls == 2`.
    - `test_una_domanda_mai_partita_non_si_scrive`: `LLM_MAX_CONCURRENCY=1` (`monkeypatch.setenv` e `get_settings.cache_clear()`, come fanno i test della scadenza). Tre termini: il primo risponde subito, il secondo è lento e tiene il semaforo fino alla scadenza, il terzo non parte mai. Le righe di `term_decision` sono due, una `ok` e una `ok=False`.
    - `test_la_scadenza_del_collasso_tiene_le_decisioni_separate` riceve un'asserzione in più: una riga `term_collapse` con `ok=False` e costo `NULL`. Le asserzioni di oggi restano.
  - `test_collapse.py`, `test_il_collasso_con_la_scadenza_passata_non_parte`: `deadline_at` un secondo nel passato → le proposte tornano come sono, la spesa è `None`, e il finto non ha ricevuto chiamate.
  - `test_substitutions_recipe.py`, `test_sostituisci_oltre_la_scadenza_lascia_la_strada_a_mano`, riceve un'asserzione in più: una riga `ingredient_substitutes` con `ok=False` e costo `NULL`. Lo stesso, per «Chiedi all'AI» in Anagrafica, in `test_substitutions_registry.py`: se lì non c'è un test della scadenza, scrivilo sul modello di questo.
- [ ] **Step 2: Falliscono**: il comando di pytest con quei file. Expected: le righe fallite mancano.
- [ ] **Step 3: Il codice.**
  - Commenti brevi in italiano, al posto delle spiegazioni di oggi che dicono «chi non ha risposto resta in coda»: la chiamata è partita e forse pagata, e la riga la conta come le altre fallite (decisione 7).
  - Le righe si scrivono dove si scrivono oggi le altre: la passata sequenziale di `decide_terms` e il `record_llm_call` di `decide_pair`. Nessun `commit` nuovo, perché le rotte committano già in ogni ramo.
- [ ] **Step 4: Passano**, con tutti i test di `test_imports_decide.py` e `tests/api/test_llm_spending.py` (le «Spese dell'AI»), poi la suite intera dentro lo scope.
- [ ] **Step 5: Commit**: `fix(spese): una chiamata all'AI fermata dalla scadenza scrive la sua riga, senza costo`.

### Task 7: e2e, la verifica nel browser, i documenti, il backlog, il report

- [ ] **Step 1: Le prove nuove nel browser vero**, in `frontend/e2e/modifica-ricette.spec.ts`, sul modello delle prove di oggi del file (le ricette del seme, `page.request` per le rotte con la stessa sessione):
  - «una ricetta eliminata a modulo aperto si ripristina col tuo testo»:
    1. si apre la modifica di una ricetta del seme e si cambia il titolo;
    2. `page.request.patch('/api/v1/recipes/<id>', { data: { archived: true } })`;
    3. «Salva le modifiche» → si leggono il `detail` e «Ripristina e salva la mia»;
    4. premuto, si arriva al dettaglio, che ha il titolo nuovo e non è eliminato.

    La ricetta resta com'era prima della prova: alla fine, un `PUT` rimette il titolo del seme.
  - «senza rete al rientro il modulo resta»:
    1. si apre la modifica e si scrive nel titolo;
    2. `page.context().setOffline(true)`;
    3. si fa partire la rilettura col ritorno alla pagina (`document.dispatchEvent(new Event("visibilitychange"))`, o il `focus` della finestra);
    4. dopo un secondo il campo ha ancora il testo, e «Non sono riuscito a caricare questa ricetta.» non c'è;
    5. `setOffline(false)`.

    Se la prova non riesce a far partire la rilettura nel browser, toglila, lascia la copertura a vitest (Task 3) e scrivilo nel report.
  - In `style.spec.ts`, «l'avviso della ricetta eliminata a modulo aperto, a 375 px nei due temi»: lo stato della prima prova, poi `testiIlleggibili(page)` è `[]`, `scrollWidth <= clientWidth`, e «Ripristina e salva la mia» è visibile e alto almeno 44 px. Alla fine la ricetta torna com'era.
- [ ] **Step 2: e2e intera**, coi comandi delle Global Constraints, dentro lo scope e senza altre suite in corso. Expected: tutto verde. **Annota** il numero. Se cade `dosi-pulite.spec.ts:67` per il tempo (voce nota del macro task A), rilancialo da solo e scrivilo nel report.
- [ ] **Step 3: I documenti.**
  - `docs/superpowers/specs/2026-11-12-pasti-claude-design.md` §6.3, dopo il punto sulla ricetta scritta a mano che prende il posto di quella di Claude (se non c'è, in fondo a §6.3): ««Annulla» di quella sostituzione rimette la ricetta di Claude com'era: righe, tempi, foto, reparto, costo, e gli ingredienti che la sostituzione aveva tolto perché nient'altro li usava (deciso da Mattia il 2026-12-14). Un pasto che intanto non può più avere la ricetta lascia salvare nel ricettario quanto scritto.»
  - `docs/superpowers/specs/2026-11-21-llm-haiku-design.md`, al punto sul tempo della richiesta alla coda dell'import: «Una chiamata partita e fermata dalla scadenza si scrive in «Spese dell'AI» come fallita e senza costo; un termine deciso a mano mentre l'AI decide non viene riscritto dalla sua risposta (2026-12-14).»
  - `CLAUDE.md`, dopo la frase «A recipe written by hand while Claude's arrives is not lost: the form offers to save it in the recipe book.», aggiungi: «When it replaces Claude's untouched recipe instead, the ingredients only Claude's version used are deleted, and «Annulla» brings them back with the same ids, together with times, photo, category and cost (`recipe_changes.replaced`). An edit form, once built, is never unmounted by a background read: the `PUT` with the version is the check, and a recipe deleted meanwhile answers 409 `recipe_archived`, which the form turns into «Ripristina e salva la mia».»
- [ ] **Step 4: Il backlog** (`next-steps.md`, sul ramo). Cerca le voci per il testo, non per numero di riga.
  - Le voci B e D (con le loro sottovoci) passano da «In corso» a «Fatti (recenti)», come `[fatto] <data di oggi> · …`, il testo di oggi, e in fondo: « — risolte col piano `2026-12-14-ricette-senza-lavoro-perso.md` → branch night/ricette-senza-lavoro-perso (da revisionare)». Dopo la freccia, in una riga, quel che è cambiato: il modulo resta e «Ripristina e salva la mia»; i rifiuti col testo del modulo; «Annulla» rimette tutto e gli ingredienti senza uso se ne vanno; la coda non riscrive; le scadenze nelle spese.
  - In «Da approfondire (giorno)», due voci nuove `[idea] P3`:
    - «Modifica della ricetta: la versione del `PUT` (`recipe_version`) non comprende tempi e foto, che il modulo ora scrive: un tempo cambiato da un altro telefono a modulo aperto torna com'era al salvataggio, senza il 409 [R10, Parte IV]»;
    - «Modifica della ricetta: una ricetta cancellata a modulo aperto (l'annullamento di una decisione dell'import, su una ricetta non ancora presa in carico) risponde al `PUT` con un 404 «ricetta inesistente» senza codice, che lo status 404 del riferimento sparito non distingue: il modulo non offre una strada (forse «Salva come ricetta nuova») [R10, Parte IV]».
  - Aggiorna la data in testa.
  - Commit: `next-steps: ricette senza lavoro perso, fatto`.
- [ ] **Step 5: Il report**, `docs/night-reports/<data di oggi>.md` sul ramo (in fondo, se c'è già). Dentro:
  - il ramo e i conti veri (pytest, vitest, e2e) contro la Preparazione;
  - le funzioni da cucire con un altro ramo della stessa notte, se c'è, e il numero della migrazione;
  - le decisioni 4–12 che Mattia può voler rivedere, in particolare la 4 (ripristinare invece di una ricetta nuova), la 5 (nessun avviso sulla rilettura fallita), la 8 (reparto e costo tornano con «Annulla») e la 9 (cosa non torna di un ingrediente ricreato);
  - l'esito dello Step 1;
  - la sezione «Dopo il deploy (solo Mattia)»: la migrazione `0029` gira col deploy come le altre. Al telefono:
    - un pasto con la ricetta di Claude, «Scrivi la ricetta» con un ingrediente in meno e «Annulla»: torna la ricetta di Claude, con i suoi ingredienti in Anagrafica;
    - la modifica di una ricetta aperta, il telefono in aereo e di nuovo in rete: il modulo è ancora lì.

  Niente push, niente merge, niente deploy.

## Fuori scope

- I due difetti nuovi trovati scrivendo il piano: la versione del `PUT` senza tempi e foto, e il 404 del `PUT` sulla ricetta cancellata a modulo aperto. Vanno in `next-steps.md` come idee (Task 7).
- Le altre righe della revisione dei tempi: `timeout = timeout_seconds` di troppo in `api/meal_chat.py`, e il test di scadenza ed errore finale insieme.
- Le strade dell'SDK di Claude, che scrivono già la riga del tempo massimo (decisione 7).
- La scelta CIQUAL, i pesi per unità e i sostituti di un ingrediente ricreato (decisione 9).
- Il macro task C (dosi, tempi oltre 24 ore, unità) e le correzioni del macro task A.
- Ogni schermata nuova (decisione 2 di Mattia).

## Comandi di verifica

- Backend: il comando di pytest delle Global Constraints, dentro lo scope, tutto verde, con i test nuovi e `tests/db/test_metadata_matches_migrations.py`.
- Frontend, da `<worktree>/frontend`: `npx vitest run --maxWorkers=4` (dentro lo scope), `npm run typecheck`, `npm run lint`, `npm run build`.
- e2e: la suite intera, verde.
- `grep -rn "emerald\|neutral-" frontend/src` resta vuoto.
- `git -C <worktree> diff master --stat` tocca solo i file dei task, più `next-steps.md`, le due spec, `CLAUDE.md` e il report.
