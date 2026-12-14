# Le letture dell'import: «N di una tazza», la gradazione davanti alla dose, le unità inattive, il passaggio a non alimentare che toglie i sostituti — piano di implementazione

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** la macro voce C di `next-steps.md` («Le letture dell'import: dosi, tempi, unità e non alimentari»), tranne i tempi, chiusi senza codice. Quattro cose:
- **le dosi lette male** (S4 fetta 2): «1/4 di una tazza» si legge 0,25 «tazza» e non 0,25 «di»; «95% 400 g» e «96° 1 l» si leggono 400 g e 1 l, non 95 e 96 pezzi. Poi le righe già scritte si rileggono, e il peso della coppia «di» se ne va con l'unità;
- **la rilettura che si racconta**: `clean_doses`, che rilegge già tutte le righe, dice nella prova quali letture cambierebbero e quali pesi se ne andrebbero;
- **le unità già senza righe** (confezione, manciata, scatola, scatole, tazzine in produzione): `clean_doses --anche-inattive` le toglie, tenendo quelle che un'altra unità usa come canonica;
- **un ingrediente che diventa non alimentare perde le sue voci dei sostituti** (deciso da Mattia il 2026-12-14), e il modulo del reparto lo dice prima di salvare. Le voci rimaste dagli ingredienti già passati a non alimentare le toglie il comando delle voci in sospeso, `decide_substitutes`.

Le correzioni dei dati di produzione **non** si fanno qui: il piano costruisce e prova sul codice, e lascia a Mattia i comandi da lanciare in produzione, in ordine, prima con `--dry-run` (sezione «Dopo il deploy (solo Mattia)»).

**Architecture:**
- **La lettura.** `parse_quantity` (`backend/app/domain/quantities.py`, modulo puro) impara due cose, pezzo per pezzo:
  - «di» non è mai un'unità. Dopo il numero, «di» con un articolo («un», «uno», «una», «un'») porta all'unità vera, la parola dopo l'articolo; «di cui» lascia il numero senza unità («3 di cui 1 tuorlo» sono 3); ogni altro «di …», e «d'…», non si legge. La stessa regola per «d» (da «d'acqua»);
  - la gradazione davanti alla dose («95%», «96°», «96º») si salta, se subito dopo comincia una dose; da sola non è una dose.

  `quantity_text` non cambia mai: cambia la coppia strutturata. Il riporziona rimette la gradazione davanti alla dose riscalata («95% 800 g»), come rimette «+ q.b.» dietro.
- **La rilettura.** Non serve un comando nuovo: `python -m app.cli.clean_doses` legge già **tutte** le righe di `recipe_ingredients`, le rilegge con `parse_quantity` anche quando non hanno la forma dell'import (scrive solo `quantity_value` e `quantity_unit_id` su quelle), toglie le unità che restano senza righe, e ha `--dry-run`. Si aggiunge che lo racconta (le letture cambiate, i pesi che se ne vanno) e un flag per le unità già inattive.
- **I pesi.** Il peso di un'unità tolta se ne va da sé (`ingredient_unit_grams.unit_id` è `ON DELETE CASCADE`): ora il comando lo dice. Il peso dell'AI di una coppia che la rilettura ha lasciato senza righe («alcol puro» × pezzo, 400 g, pesato su «95% 400 g») si toglie, quello a mano resta e si elenca. Lo scrive `services/unit_grams.py`, l'unico che scrive quella tabella.
- **Il non alimentare.** `recategorize_ingredient` (`services/registry.py`, l'unico scrittore del reparto), dopo il controllo delle ricette e solo se il cambio passa, toglie le righe di `ingredient_substitutions` dell'ingrediente. La scheda dell'ingrediente porta quante sono (`usage.substitute_voices`), e `CategoryForm` lo dice quando il reparto scelto è non alimentare.

**Tech Stack:** Python 3.12, FastAPI, SQLAlchemy 2 async, Postgres 16, pytest su Postgres vero; React 19, TanStack Query 5, Vitest + Testing Library, Playwright.

**Spec e fonti:**
- `docs/superpowers/specs/2026-09-20-quantita-ricette-design.md` §4.1 (il contratto del parser: una dose che non si capisce non si scala);
- `docs/superpowers/specs/2026-10-13-pulizia-dosi-design.md` §4.1 e la decisione 12 (quali unità si tolgono) e §7 (le unità già senza righe: «il comando le elenca e non le toglie», che il flag di questo piano lascia vero per chi non lo passa);
- `docs/superpowers/plans/2026-10-13-pulizia-dosi.md`, «Dopo il deploy (solo Mattia)»: le regole d'arresto di allora, la lettura facoltativa `percentuale_davanti` («70% ⏎ 200 ⏎ g», «lette come 70 senza unità … resta da correggere»), e l'ordine con S4 (prima `clean_doses`, poi `decide_grams`);
- `docs/superpowers/specs/2026-10-13-r5-sostituti-design.md` §3 e §7 (i sostituti e le cancellazioni);
- le quattro sottovoci di C in `next-steps.md` [S4, R10, R8, Parte X, R5].

**Decisione di Mattia del 2026-12-14**: un ingrediente passato a non alimentare perde da sé le sue voci dei sostituti, e l'anteprima del cambio lo dice. Nessun rifiuto, nessun vicolo cieco.

## Global Constraints

- **Dove si lavora.** Worktree `/home/mactyws/coding/ais/spena/.worktrees/letture-import`, ramo `night/letture-import`, creato da `master` **dopo** il merge della revisione dei sette rami del 2026-12-01 (Preparazione). Nel piano `<worktree>` è quel percorso. Ogni comando parte da lì. **Nessun push, nessun merge, nessun deploy. Mai `git stash`. Niente letture o scritture sulla produzione, e mai il `.env` del checkout principale. Nessuna chiamata vera all'AI**: i test usano i finti della suite (`tests/llm_fakes.py`), come oggi.
- **`quantity_text` non si riscrive** (`CLAUDE.md`, decisione fondante 1). Questo piano non tocca `clean_dose` né il testo di nessuna riga: cambia solo come il testo si legge (`quantity_value`, `quantity_unit_id`). Ogni test di rilettura controlla anche che `quantity_text` e `note` restino quelli di prima.
- **Una dose che non si capisce non si scala** (spec 2026-09-20 §4.1): dove la regola nuova non sa leggere, torna `(None, None)`, mai un'unità inventata.
- **Prima lezione di `CLAUDE.md`: l'oggetto provato è quello che gira.** Le prove della lettura passano da `parse_quantity`; quelle della rilettura da `clean_doses` e dal suo `report`; quelle del non alimentare da `recategorize_ingredient`, dalla rotta `PATCH /api/v1/ingredients/{id}` e da `decide_substitutes.main`.
- **Gli unici scrittori restano uno**: i pesi solo `app/services/unit_grams.py`; le righe dei sostituti solo `app/repositories/substitutions.py`; il reparto solo `app/services/registry.py`. `app/cli/fix_registry.py` resta un guscio sul servizio (`tests/test_fix_registry_is_a_shell.py`: niente `kind_for_category` nel suo sorgente).
- **Mai un vicolo cieco** (`CLAUDE.md`): il cambio a non alimentare non diventa un rifiuto per i sostituti; una dose non più letta resta mostrata com'è scritta.
- Le parole a video e quelle stampate dai comandi **si copiano esatte** da questo piano (fra «»). Gli identificatori in inglese, i commenti in italiano.
- **Il type check è `npm run typecheck`**, mai `tsc --noEmit`. Controlli del frontend, da `<worktree>/frontend`: `npx vitest run --maxWorkers=4`, `npm run typecheck`, `npm run lint`, `npm run build`.
- **Il carico sulla macchina**: al massimo 6 thread e 8 GB (Mattia, 2026-11-22). Le suite intere girano dentro `systemd-run --user --scope -p MemoryMax=8G -p CPUQuota=600% …`, **mai due insieme** (né due suite, né una suite e l'e2e). Vitest con `--maxWorkers=4`, pytest senza parallelismo, Playwright con il suo `workers: 1`.
- **Al più due agenti insieme**: per ogni task un implementatore, poi una revisione; il task dopo parte quando la revisione è chiusa.
- **Backend su Postgres vero**: `spena-db-1` (porta 5433), con il database `spena_test_letture_import`. Mai `docker compose up` dal worktree se non per l'e2e. Si usa il `.venv` del checkout principale. Il comando di pytest, da `<worktree>/backend`:
  ```bash
  TEST_DATABASE_URL=postgresql+asyncpg://spena:spena@localhost:5433/spena_test_letture_import \
    PATH="/home/mactyws/coding/ais/spena/backend/.venv/bin:$PATH" python -m pytest -q <file…>
  ```
  La suite intera:
  ```bash
  systemd-run --user --scope -p MemoryMax=8G -p CPUQuota=600% \
    env TEST_DATABASE_URL=postgresql+asyncpg://spena:spena@localhost:5433/spena_test_letture_import \
    PATH="/home/mactyws/coding/ais/spena/backend/.venv/bin:$PATH" python -m pytest -q
  ```
- **e2e** sullo stack `spena-e2e`, con i comandi del README («e2e», righe con `E2E="docker compose -p spena-e2e …"`) e delle Global Constraints di `docs/superpowers/plans/2026-11-18-suggerimenti-elenco-intero.md`: il `.env` da `.env.example`, cancellato alla fine; `-p spena-e2e -f docker-compose.yml -f docker-compose.e2e.yml` in ogni comando; il seme con le ricette e le due righe della fixture CIQUAL; alla fine sempre `down -v` e `rm .env`. Se lo stack c'è e non l'hai alzato tu, aspetta che sparisca. `npm run e2e` dentro lo stesso `systemd-run` delle suite.
- Nessuna dipendenza nuova, **nessuna migrazione** (le colonne e le chiavi esterne che servono ci sono tutte).
- **I test di oggi si cambiano solo dove il piano lo dice**: `test_il_resoconto_dice_i_conti_e_il_campione` (Task 3, le righe nuove del resoconto), l'uguaglianza di `usage` in `tests/api/test_registry_ingredients.py` (Task 5, il campo nuovo), i finti di `IngredientDetail` nei test del frontend (Task 6, il campo nuovo). Ogni altro test che cambia esito è un difetto.

## Review Focus

1. **«di» non è mai un'unità, e niente si inventa**: con l'articolo l'unità è la parola dopo; «di cui» lascia il numero senza unità; ogni altro «di …» e «d'…» non si legge. Nessun caso della tabella di oggi in `tests/domain/test_quantities.py` cambia esito. Task 1.
2. **La gradazione si salta solo in testa e solo davanti a una dose**: «95% 400 g» → 400 g; «95%» da solo, «12° C» → non lette; «95 g» com'è; pezzi uniti con gradazioni diverse → non letti. Riscalata, la riga dice «95% 800 g». Task 1 e 2.
3. **La rilettura non tocca il testo**: dopo `clean_doses`, `quantity_text` e `note` delle righe rilette sono quelli di prima; cambiano solo valore e unità; «di» se ne va perché nessuna riga lo legge più. Task 3.
4. **I pesi**: quello sull'unità tolta se ne va e si nomina; quello dell'AI di una coppia svuotata dalla rilettura si toglie; quello a mano resta e si nomina; nessun altro peso cambia (in particolare quelli delle coppie che hanno ancora righe). Task 3.
5. **Le unità inattive** se ne vanno solo con `--anche-inattive`, e mai una che è la canonica di un'unità che resta. Senza il flag il comando fa quel che fa oggi. Task 4.
6. **Il non alimentare**: un cambio rifiutato (ricette che lo usano) non toglie niente; uno che passa toglie, nella stessa transazione, tutte le righe dei sostituti dell'ingrediente e nient'altro (non le righe dove è un sostituto di un altro); un cambio fra due reparti alimentari, o fra due non alimentari, non tocca i sostituti. Task 5.
7. **L'anteprima dice lo stesso numero che il cambio toglie**: è una funzione sola, con la stessa condizione, per il conto e per la cancellazione. Task 5 e 6.

### Preparazione (una volta, prima del Task 1)

- [ ] **Master ha la revisione.** Da `/home/mactyws/coding/ais/spena`:
  ```bash
  git merge-base --is-ancestor 0da581e master && echo "revisione su master"
  ```
  Se non stampa niente (il merge è stato fatto con uno squash o un rebase), basta che i file di questo piano siano quelli della revisione:
  ```bash
  git diff --quiet 0da581e master -- backend/app/domain/quantities.py backend/app/api/recipes.py \
    backend/app/cli/clean_doses.py backend/app/services/unit_grams.py \
    backend/app/repositories/substitutions.py backend/app/services/registry.py \
    backend/app/api/ingredients.py backend/app/schemas/ingredient.py backend/app/cli/fix_registry.py \
    backend/app/cli/decide_substitutes.py frontend/src/features/registry/CategoryForm.tsx \
    frontend/src/domain/types.ts && echo "file uguali alla revisione"
  ```
  Se nessuno dei due stampa la sua riga, **fermati**: voce `bloccato` nel report («master senza la revisione del 2026-12-01»), nessun task.
- [ ] Il worktree, con `node_modules` collegato e nessun `.env`:
  ```bash
  cd /home/mactyws/coding/ais/spena
  git worktree add .worktrees/letture-import -b night/letture-import master
  ln -s /home/mactyws/coding/ais/spena/frontend/node_modules .worktrees/letture-import/frontend/node_modules
  ```
- [ ] Il database dei test:
  ```bash
  docker ps --format '{{.Names}}' | grep -x spena-db-1 || docker start spena-db-1
  docker exec spena-db-1 psql -U spena -d postgres -c 'DROP DATABASE IF EXISTS spena_test_letture_import WITH (FORCE)'
  docker exec spena-db-1 psql -U spena -d postgres -c 'CREATE DATABASE spena_test_letture_import'
  ```
- [ ] La voce C di `next-steps.md` (in «Pronti per la notte», o dov'è) passa a `[in corso]`, con ` → in corso su night/letture-import` in fondo alla sua riga; le sottovoci restano. Commit: `next-steps: le letture dell'import, in corso`.
- [ ] La linea di partenza: pytest intero e vitest dal worktree, uno dopo l'altro, tutto verde. **Annota** i numeri. Se non è verde, fermati e scrivilo nel report.

---

## Decisioni prese

1. **Di Mattia (2026-12-14): il passaggio a non alimentare toglie da sé le voci dei sostituti**, e l'anteprima lo dice. Nessun rifiuto.
2. **«di» non è mai un'unità** (Claude, su delega). Dopo il numero:
   - «di» + articolo («un», «uno», «una», con uno spazio dopo, oppure «un'» attaccato) + parola: l'unità è quella parola. «1/4 di una tazza» è 0,25 «tazza». L'articolo dice che segue un contenitore o una misura;
   - «di cui …»: il numero è il totale, senza unità. «3 di cui 1 tuorlo» sono 3 (uova);
   - ogni altro «di …» («1/2 di tazza», «2 di sale», «1/2 di» da solo) e ogni «d'…» («1/2 d'acqua», che oggi legge l'unità «d»): **non si legge**. Senza l'articolo non si distingue una misura da un ingrediente, e indovinare creerebbe unità come «sale» o «cui» nel registro, in produzione, alla rilettura. Oggi quelle righe leggono «di» o «d», che non sono più giuste di niente.
   - La parola dopo l'articolo passa per lo stesso controllo di `UNIT_MAX_LENGTH`.
3. **La gradazione in testa** (Claude, su delega). Un numero (intero o decimale) seguito da «%», «°» o «º», con o senza spazio, all'inizio di un pezzo della dose:
   - se subito dopo (spazi a parte) comincia una dose (una cifra, o ½ ¼ ¾), si salta e si legge il resto: «95% 400 g» → 400 «g», «96° 1 l» → 1 «l», «70% 200 g + q.b.» → 200 «g»;
   - altrimenti il pezzo non si legge: «95%», «12° C», «95% q.b.». Oggi leggono 95 e 12 pezzi;
   - i pezzi uniti da «+» si sommano solo con la stessa gradazione (o nessuna) su tutti, come oggi si sommano solo con la stessa unità: «95% 400 g + 95% 100 g» → 500 g; «95% 400 g + 100 g» → non letta;
   - riscalata, la dose rimette davanti la sua gradazione, scritta senza spazio interno: «95% 800 g», «96° 2 l». È lo stesso gesto di `with_qb_tail` per «+ q.b.».
   - Le altre forme («95% vol. 400 g», una gradazione dopo la dose) restano come sono: non misurate.
4. **`clean_dose` non cambia** (Claude, su delega). Le righe di «alcol puro» e di «aceto di mele» non hanno più la forma dell'import (la produzione è pulita dal 2026-10-20: «Ripulite 0»), quindi `clean_dose` non le tocca e non deve; e su una dose dell'import nuova («95% ⏎ 400 ⏎ g») produce già «95% 400 g», che il parser nuovo legge. Leggere è il lavoro di `parse_quantity` (docstring di `clean_dose`: «Non legge numeri e non sa di unità»). Un caso nella tabella di `clean_dose` lo fissa.
5. **La rilettura è `clean_doses`**, non un comando nuovo e non `reparse_quantities` (Claude, su delega): `clean_doses` rilegge tutte le righe in una passata a tuple, ha `--dry-run`, scrive in una transazione, e toglie già le unità rimaste senza righe — cioè «di», quando nessuna riga lo legge più. `reparse_quantities` non ha `--dry-run` e lavora a oggetti.
6. **La prova racconta le letture cambiate** (Claude, su delega): quante righe cambiano valore o unità (comprese quelle che passano da lette a non lette e viceversa), e le prime 30, ordinate per ingrediente e dose, con l'ingrediente, la dose com'è scritta, la lettura di prima e quella di dopo. È quel che serve a Mattia per decidere prima di scrivere.
7. **I pesi che la rilettura lascia senza appoggio** (Claude, su delega):
   - sull'unità tolta («aceto di mele» × «di»): se ne vanno con lei per `CASCADE`, come oggi; il comando li elenca prima della cancellazione;
   - di una coppia che aveva righe prima della rilettura e non ne ha dopo («alcol puro» × pezzo): **si toglie se l'ha deciso l'AI**, perché era una stima sulle righe lette male, e `decide_grams` la richiede da sé se una riga torna a leggere quella coppia; **resta se è a mano** («il peso a mano vince sempre»), e il comando la elenca con il posto dove si toglie («Pesi per unità» in Anagrafica). `weights_of` dice «un peso scritto non sparisce di nascosto»: qui sparisce detto, nella prova e nella scrittura.
   - Nessun altro peso si tocca.
8. **Le unità già senza righe si tolgono solo con `--anche-inattive`** (Claude, su delega). Il 2026-10-13 Mattia aveva deciso che il comando le elenca e non le toglie; il 2026-12-14 ha chiesto di toglierle. Un flag tiene vere tutte e due: senza, il comando fa quel che fa oggi, e una rilettura dopo un import non toglie di nascosto unità che qualcuno potrebbe aspettarsi di trovare. Con il flag le inattive entrano nello stesso giro delle orfane, con la stessa regola della FK `RESTRICT`: un'unità che è la canonica di una che resta resta («scatola», se «scatole» punta a lei), e finisce fra «tenute, perché canoniche». I loro pesi se ne vanno per `CASCADE` e si elencano come quelli del punto 7.
9. **Cosa toglie il passaggio a non alimentare** (Claude, su delega, dentro la decisione 1): tutte le righe di `ingredient_substitutions` con `ingredient_id` dell'ingrediente — le voci generali (dolce, salato) e le correzioni di ricetta —, con le loro opzioni (`CASCADE`). **Non** le opzioni dove l'ingrediente è il sostituto di un altro: le nasconde già `visible_options` (`repositories/substitutions.py`), e se l'ingrediente torna alimentare tornano giuste; toglierle renderebbe senza risposta voci di altri ingredienti e le farebbe richiedere all'AI. La cancellazione sta dopo il controllo delle ricette: un cambio rifiutato non toglie niente.
10. **L'anteprima** (Claude, su delega): la scheda dell'ingrediente porta `usage.substitute_voices`, contato con la stessa condizione della cancellazione. In «Cambia reparto», se l'ingrediente è un alimento, il reparto scelto è non alimentare e il conto è sopra zero, sopra «Salva il reparto» si legge la frase della decisione. Nessun passo di conferma in più: la frase sta dove si tocca «Salva il reparto», e si annulla con «Lascia com'è».
11. **Le voci rimaste dagli ingredienti già non alimentari** (Claude, su delega: è come si legge «insieme al comando delle voci in sospeso» della voce del backlog). Le toglie `decide_substitutes`: la prova (`--dry-run`) le conta; un lancio vero le toglie per prime, prima di chiedere qualunque cosa all'AI, e le committa; `--solo-pulizia` toglie solo quelle e non chiede niente all'AI (è il lancio che serve in produzione, senza spesa).
12. **`fix_registry` dice cosa ha tolto** (Claude, su delega): la riga di un `recategorize` che toglie voci finisce con « (tolte ‹n› voci dei sostituti)», contate dal servizio (`registry.substitute_voices_lost`), così il guscio resta un guscio.

## Margine di autonomia

- Liberi: i nomi interni e dei test, la forma delle dataclass nuove (i nomi dei campi suggeriti sotto), le parole dei commenti, l'ordine dei controlli dentro `_parse_one`.
- Fissi: le regole delle decisioni 2, 3, 7, 8, 9; i flag `--anche-inattive` e `--solo-pulizia`; il campo `usage.substitute_voices`; le parole fra «»; il numero 30 della decisione 6.
- **Fermati** (voce `bloccato` nel report, e il resto del piano va avanti se non dipende da lì):
  - se un caso della tabella di oggi di `test_parse_quantity` cambia esito con le regole nuove (Task 1): la regola è sbagliata, non il caso;
  - se un test di oggi di `test_clean_doses_cli.py`, oltre a quello del resoconto, cambia esito (Task 3–4);
  - se `dosi-pulite.spec.ts` cade **per tempo** nell'e2e intera e passa da solo: è la voce nota della macro A («e2e: `dosi-pulite.spec.ts:67` …»), non di questo piano. Non allargare il suo `setTimeout`: scrivilo nel report con i due tempi.

---

### Task 1: «di» e la gradazione nella lettura di una dose

**Files:**
- Modify: `backend/app/domain/quantities.py` (`_parse_one`, `parse_quantity`, due regex nuove accanto a `_DOSE`, la docstring di `parse_quantity` con le regole delle decisioni 2 e 3)
- Test: `backend/tests/domain/test_quantities.py`, `backend/tests/domain/test_quantities_pulizia.py`
- Modify: `docs/superpowers/specs/2026-09-20-quantita-ricette-design.md` §4.1: una riga datata («2026-12-14: …») con le due regole

**Interfaces:**
- `parse_quantity(text) -> tuple[Decimal | None, str | None]`: stessa firma. Le regole lavorano dentro ogni pezzo (`text.split("+")`, i pezzi «q.b.» già esclusi come oggi).
- Una funzione privata, per esempio `_split_gradation(piece) -> tuple[str | None, str]` (la gradazione normalizzata — «95%», «96°» — e il resto del pezzo), che il Task 2 riusa.

- [ ] **Step 1: I test che falliscono.** In `test_parse_quantity`, nuove righe della tabella, con un commento per gruppo:

  | dose | atteso |
  |---|---|
  | «1/4 di una tazza» | 0.25, «tazza» |
  | «1/2 di un bicchiere» | 0.5, «bicchiere» |
  | «1 di uno spicchio» | 1, «spicchio» |
  | «1/4 di un'arancia» | 0.25, «arancia» |
  | «1/4 di una tazza abbondante» | 0.25, «tazza» |
  | «3 di cui 1 tuorlo» | 3, None |
  | «1/2 di tazza» | None, None |
  | «2 di sale» | None, None |
  | «1/2 di» | None, None |
  | «1/2 d'acqua» | None, None |
  | «95% 400 g» | 400, «g» |
  | «95 % 400 g» | 400, «g» |
  | «96° 1 l» | 1, «l» |
  | «96º 1 l» | 1, «l» |
  | «0,5% ½ cucchiaino» | 0.5, «cucchiaino» |
  | «70% 200 g + q.b.» | 200, «g» |
  | «95% 400 g + 95% 100 g» | 500, «g» |
  | «95% 400 g + 100 g» | None, None |
  | «95%» | None, None |
  | «12° C» | None, None |
  | «95% q.b.» | None, None |
  | i vicini che non cambiano: «1 tazza» | 1, «tazza» |
  | «95 g» | 95, «g» |
  | «1 kg di farina» | 1, «kg» |
  | «1 bicchiere d'acqua» | 1, «bicchiere» |

  Più `test_la_parola_dopo_l_articolo_rispetta_la_colonna`: «1 di una ‹31 lettere›» → `(None, None)`, «1 di una ‹30 lettere›» → `(1, ‹30 lettere›)` (lo stesso confine del test di oggi su `UNIT_MAX_LENGTH`).
  In `test_clean_dose` (`test_quantities_pulizia.py`), una riga che fissa la decisione 4: `("95%\n\t\t\t400\n\t\t\tg", "95% 400 g", None, DoseShape.SPACES)`.
- [ ] **Step 2: Falliscono** (il comando di pytest con i due file). Expected: «1/4 di una tazza» dà `(0.25, "di")`, «95% 400 g» dà `(95, None)`; la riga di `clean_dose` passa già (è la prova della decisione 4: se fallisce, fermati e scrivilo).
- [ ] **Step 3: Il codice.**
  - In `_parse_one`, dopo il match di `_DOSE`: se l'unità letta è «di», si guarda il resto del pezzo con una regex sola, ancorata all'inizio, che riconosce l'articolo e la parola (le stesse lettere di `_DOSE`, senza ½ ¼ ¾), oppure «cui» come parola intera; altrimenti `(None, None)`. Se l'unità è «d» e il carattere dopo è un apostrofo (`'` o `’`), `(None, None)`.
  - In `parse_quantity`, per ogni pezzo misurato prima `_split_gradation`, poi `_parse_one` sul resto; le gradazioni dei pezzi devono essere tutte uguali (`None` compreso), come le unità.
  - Il commento sopra `_DOSE` dice le due regole in quattro righe, citando le righe vere («1/4 di una tazza», «95% 400 g»; S4, guardato il 2026-11-22).
- [ ] **Step 4: Passano**, con `tests/domain/`, `tests/test_clean_doses_cli.py`, `tests/api/test_recipes_dosi_pulite.py`, `tests/services/test_materialize_dosi.py`. Poi la suite intera.
- [ ] **Step 5: Commit**: `dosi: «di» non è mai un'unità, e la gradazione davanti alla dose si salta`.

### Task 2: la dose riscalata tiene la gradazione

**Files:**
- Modify: `backend/app/domain/quantities.py` (`with_gradation(display, text) -> str`, accanto a `with_qb_tail`)
- Modify: `backend/app/api/recipes.py` (la riga di `display` riscalato, oggi `with_qb_tail(render_quantity(...), ri.quantity_text)`)
- Test: `backend/tests/domain/test_quantities.py`, `backend/tests/api/test_recipes_dosi_pulite.py`

**Interfaces:**
- `with_gradation(display: str, text: str | None) -> str`: se il primo pezzo misurato di `text` comincia con una gradazione (la stessa `_split_gradation` del Task 1), `f"{gradazione} {display}"`; altrimenti `display`. Si chiama solo su righe che `parse_quantity` ha letto, quindi le gradazioni dei pezzi sono uguali.
- In `api/recipes.py`: `display = with_gradation(with_qb_tail(render_quantity(value, unit_forms(ri)), ri.quantity_text), ri.quantity_text)`.

- [ ] **Step 1: I test che falliscono.**
  - `test_with_gradation`, tabellare: («800 g», «95% 400 g») → «95% 800 g»; («800 g», «95 % 400 g») → «95% 800 g»; («2 l», «96° 1 l») → «96° 2 l»; («400 g + q.b.», «70% 200 g + q.b.») → «70% 400 g + q.b.»; («800 g», «400 g») → «800 g»; («800 g», None) → «800 g».
  - In `test_recipes_dosi_pulite.py`, `test_la_dose_riscalata_tiene_la_gradazione`: una ricetta da 2 porzioni con «95% 400 g» e «1/4 di una tazza», letta a 4 porzioni (il parametro che usano gli altri test del file): `quantity_display` «95% 800 g» e «0,5 tazza» (l'unità «tazza» non decisa: si mostra la chiave), `quantity_scaled` vero per tutte e due; a 2 porzioni `quantity_display` è `quantity_text`.
- [ ] **Step 2: Falliscono** (il comando di pytest con i due file).
- [ ] **Step 3: Il codice.** La docstring di `with_gradation` cita la decisione 3 e `with_qb_tail`.
- [ ] **Step 4: Passano**, con `tests/api/test_recipes*.py`. Poi la suite intera.
- [ ] **Step 5: Commit**: `riporziona: la dose riscalata tiene la gradazione davanti`.

### Task 3: `clean_doses` racconta la rilettura, e i pesi che se ne vanno

**Files:**
- Modify: `backend/app/cli/clean_doses.py` (`Cleaned`, `clean_doses`, `_drop_orphaned_units`, `report`, la docstring del modulo: la rilettura vale anche quando il parser migliora, e quello che fa ai pesi)
- Modify: `backend/app/services/unit_grams.py` (`WeightNote`, `weights_on_units`, `Forgotten`, `forget_emptied_ai_weights`, e la frase della docstring del modulo sui modi in cui scrive: diventano quattro)
- Test: `backend/tests/test_clean_doses_cli.py`, `backend/tests/services/test_unit_grams.py`
- Modify: `docs/superpowers/specs/2026-10-13-pulizia-dosi-design.md`, sotto la decisione 12: una riga datata 2026-12-14 sulle letture cambiate e sui pesi

**Interfaces:**
- In `unit_grams.py`:
  - `@dataclass(frozen=True) class WeightNote: ingredient_name: str; unit_label: str; grams: Decimal | None; decided_by: str`;
  - `async def weights_on_units(session, unit_ids: Collection[uuid.UUID]) -> list[WeightNote]`: sola lettura, i pesi scritti su quelle unità, per nome e unità;
  - `@dataclass(frozen=True) class Forgotten: dropped: list[WeightNote]; kept: list[WeightNote]`;
  - `async def forget_emptied_ai_weights(session, before: Collection[tuple[uuid.UUID, uuid.UUID | None]]) -> Forgotten`: `before` sono le coppie di `used_pairs` prese prima della rilettura. Le coppie in `before` che `used_pairs` non dà più, e che hanno un peso: quelle dell'AI si cancellano (`dropped`), quelle a mano restano (`kept`). `flush`, non `commit`.
- In `clean_doses.py`:
  - `@dataclass(frozen=True) class Reread: ingredient_name: str; quantity_text: str | None; before: str; after: str` (le letture scritte per il resoconto, vedi sotto);
  - `Cleaned` guadagna `reread: list[Reread]` (le prime 30), `reread_count: int`, `weights_with_units: list[WeightNote]`, `weights_dropped: list[WeightNote]`, `weights_kept: list[WeightNote]`, tutti con un default;
  - l'ordine dentro `clean_doses`: le righe (con il nome dell'ingrediente, da una join), le coppie di `used_pairs` **prima**, il ciclo di oggi, le scritture, `_drop_orphaned_units` (che, prima della `DELETE`, riempie `weights_with_units` con `weights_on_units(deletable)`), poi `forget_emptied_ai_weights(before)`.
  - Una lettura si scrive: «0,25 di», «95 senza unità», «400 g», «non letta» (il valore con la virgola e senza zeri di coda, come `decimal_text` con la virgola; l'unità con la sua `key`). Una riga entra in `reread` se `(value, unit_id)` cambia, comprese quelle che cambiano per la pulizia della forma.

- Il resoconto (`report`), le righe di oggi più queste, in quest'ordine:
  1. dopo «Dosi lette: …»: «Letture cambiate: ‹n›.», poi una riga per ciascuna delle prime 30, «  ‹ingrediente›: «‹dose›» ‹prima› → ‹dopo›» (la dose passata per `_visible`), e se sono di più «  … e altre ‹m›.»;
  2. dopo le righe delle unità:
     - «Pesi tolti con le unità: ‹elenco›.»
     - «Pesi dell'AI tolti, la loro coppia non ha più righe: ‹elenco›.»
     - «Pesi a mano senza più righe, lasciati (si tolgono in Anagrafica, «Pesi per unità»): ‹elenco›.»

     Un elemento è «‹ingrediente› · ‹unità› ‹grammi›» — i grammi «400 g», oppure «nessun peso» per un `NULL` —, e nella prima riga con « (AI)» o « (a mano)» in coda; l'elenco vuoto è «nessuno».
  3. poi «Campione:» com'è oggi.

- [ ] **Step 1: I test che falliscono.** Un mondo nuovo nel file, `letture` (accanto a `mondo`, senza toccarlo): gli ingredienti «aceto di mele», «alcol puro», «grappa», «uova», «zucchero»; una ricetta con «1/4 di una tazza» (aceto), «95% 400 g» e «96° 1 l» (alcol), «40% 700 g» (grappa), «3 di cui 1 tuorlo» (uova), «2 cucchiai» (zucchero, il testimone). Le letture di prima si rimettono con una `update` di Core, com'erano col parser di prima: aceto 0,25 sull'unità «di» (`ensure_unit`), alcol 95 e 96 senza unità, grappa 40 senza unità, uova 3 su «di». I pesi: aceto × «di» 15 g dell'AI; alcol × pezzo 400 g dell'AI; grappa × pezzo 700 g a mano; zucchero × «cucchiai» 12 g dell'AI (scritti con `apply_ai_grams` e `set_grams`, gli scrittori veri).
  - `test_le_letture_sbagliate_si_rileggono_e_il_testo_resta`: dopo `clean_doses`, aceto 0,25 «tazza», alcol 400 «g» e 1 «l», grappa 700 «g», uova 3 senza unità, zucchero com'era; `quantity_text` e `note` di tutte e sei uguali a prima; «di» fra `removed_units` e non più fra le unità; `reread_count == 5`.
  - `test_i_pesi_della_rilettura`: `weights_with_units` ha «aceto di mele · di 15 g» dell'AI; `weights_dropped` ha «alcol puro · pezzo 400 g»; `weights_kept` ha «grappa · pezzo 700 g», che c'è ancora; il peso dello zucchero c'è ancora, uguale.
  - `test_il_resoconto_dice_le_letture_e_i_pesi`: `report` del risultato contiene «Letture cambiate: 5.», «  aceto di mele: «1/4 di una tazza» 0,25 di → 0,25 tazza», «  alcol puro: «95% 400 g» 95 senza unità → 400 g», «  uova: «3 di cui 1 tuorlo» 3 di → 3 senza unità», «Pesi tolti con le unità: aceto di mele · di 15 g (AI).», «Pesi dell'AI tolti, la loro coppia non ha più righe: alcol puro · pezzo 400 g.», «Pesi a mano senza più righe, lasciati (si tolgono in Anagrafica, «Pesi per unità»): grappa · pezzo 700 g.».
  - `test_oltre_trenta_letture_il_resoconto_le_conta`: 32 righe che cambiano; 30 elencate e «  … e altre 2.».
  - `test_rilanciato_non_cambia_niente` di oggi resta, e in più il secondo lancio sul mondo `letture` dà `reread_count == 0` e tre elenchi di pesi vuoti.
  - `test_il_resoconto_dice_i_conti_e_il_campione` (l'unico test di oggi che cambia): l'atteso guadagna «Letture cambiate: 0.» dopo «Dosi lette: …» e le tre righe dei pesi con «nessuno.» prima di «Campione:».
  - In `test_unit_grams.py`: `test_si_dimentica_il_peso_dell_ai_della_coppia_svuotata`, tabellare su chi ha deciso (AI → tolto, a mano → resta) e su una coppia che ha ancora righe (→ resta, in nessuno dei due elenchi).
- [ ] **Step 2: Falliscono** (il comando di pytest con i due file).
- [ ] **Step 3: Il codice**, con l'ordine delle Interfaces. `used_pairs` si chiama due volte in tutto: prima e dopo (dentro `forget_emptied_ai_weights`).
- [ ] **Step 4: Passano**, con `tests/services/test_unit_grams*.py`, `tests/api/test_nutrition_weights.py`, `tests/services/test_recipe_nutrition_service.py`. Poi la suite intera.
- [ ] **Step 5: Commit**: `pulizia delle dosi: la rilettura dice le letture cambiate e i pesi che se ne vanno`.

### Task 4: `clean_doses --anche-inattive`

**Files:**
- Modify: `backend/app/cli/clean_doses.py` (`clean_doses(session, *, include_idle: bool = False)`, `_drop_orphaned_units`, `Cleaned.idle_removed: bool = False`, `report`, `main`: il flag `--anche-inattive`, «toglie anche le unità che non avevano righe già prima»; la docstring del modulo con il terzo modo di lanciarlo)
- Test: `backend/tests/test_clean_doses_cli.py`

**Interfaces:**
- Con `include_idle`, in `_drop_orphaned_units` le candidate sono `(used_before - used_after) | idle`, dove `idle` sono le unità senza righe né prima né dopo. Il giro della FK `RESTRICT` di oggi resta com'è: un'inattiva che è la canonica di un'unità che resta finisce in `kept_units`. I pesi delle inattive tolte entrano in `weights_with_units`.
- Il resoconto: con il flag, la riga di oggi «Unità già senza righe prima, lasciate: …» diventa «Unità già senza righe prima, tolte: ‹quelle tolte›.»; senza il flag resta quella di oggi, con lo stesso contenuto.

- [ ] **Step 1: I test che falliscono.** Un mondo con: «manciata» senza righe e senza nessuno che punta a lei, con un peso dell'AI su un ingrediente; «scatola» senza righe ma canonica di «scatole», che ha righe; «tazzine» senza righe con `canonical_id` verso «tazzina», che ha righe.
  - `test_le_inattive_se_ne_vanno_con_il_flag`: con `include_idle=True` «manciata» e «tazzine» non ci sono più, «scatola», «scatole» e «tazzina» sì; «scatola» è in `kept_units`; il peso di «manciata» è in `weights_with_units`; il resoconto dice «Unità già senza righe prima, tolte: manciata, tazzine.».
  - `test_senza_il_flag_le_inattive_restano`: le tre ci sono ancora, e la riga «Unità già senza righe prima, lasciate: …» le nomina (come `test_le_unita_rimaste_senza_righe_se_ne_vanno_le_altre_restano` di oggi, che resta com'è).
  - `test_il_flag_si_legge_da_riga_di_comando`: `main` con `--dry-run --anche-inattive` accetta i due flag (argparse); `main(["--anche-inativve"])` esce con 2, come il test di oggi sul refuso.
- [ ] **Step 2: Falliscono** (il comando di pytest con il file).
- [ ] **Step 3: Il codice.**
- [ ] **Step 4: Passano**, poi la suite intera.
- [ ] **Step 5: Commit**: `pulizia delle dosi: --anche-inattive toglie le unità già senza righe, non le canoniche`.

### Task 5: il passaggio a non alimentare toglie le voci dei sostituti

**Files:**
- Modify: `backend/app/repositories/substitutions.py` (`_voices_of(ingredient_id)`, `count_substitutions_of`, `drop_substitutions_of`, `non_food_substitutions`, `drop_non_food_substitutions`)
- Modify: `backend/app/services/registry.py` (`recategorize_ingredient`: la cancellazione e la docstring; `substitute_voices_lost`)
- Modify: `backend/app/schemas/ingredient.py` (`IngredientUsageOut.substitute_voices: int = 0`), `backend/app/api/ingredients.py` (`_detail`)
- Modify: `backend/app/cli/fix_registry.py` (`recategorize`)
- Test: `backend/tests/services/test_registry.py`, `backend/tests/api/test_registry_ingredients.py`, `backend/tests/test_fix_registry_cli.py`
- Modify: `docs/superpowers/specs/2026-10-13-r5-sostituti-design.md` §7: una riga «Deciso da Mattia il 2026-12-14: …» con le decisioni 1 e 9

**Interfaces:**
- `repositories/substitutions.py`:
  - `_voices_of(ingredient_id)`: la condizione unica, `IngredientSubstitution.ingredient_id == ingredient_id`, che usano le due funzioni sotto (Review Focus 7);
  - `async def count_substitutions_of(session, ingredient_id) -> int`;
  - `async def drop_substitutions_of(session, ingredient_id) -> int`: `DELETE` delle righe (le opzioni vanno per `CASCADE`), e quante erano;
  - `async def non_food_substitutions(session) -> int` e `async def drop_non_food_substitutions(session) -> int`: le righe il cui ingrediente è `non_food`, contate e cancellate con la stessa condizione (per il Task 7).
- `services/registry.py`:
  - in `recategorize_ingredient`, dopo il blocco che solleva `NON_FOOD_IN_RECIPES` e prima di scrivere `ingredient.category`: se l'ingrediente è un alimento e il reparto nuovo è non alimentare, `drop_substitutions_of`. La firma e il ritorno non cambiano;
  - `async def substitute_voices_lost(session, ingredient_id, category) -> int`: quante voci toglierebbe quel cambio (0 se non passa da alimento a non alimentare). Per `fix_registry`.
- `_detail`: `IngredientUsageOut(**asdict(usage), substitute_voices=await count_substitutions_of(session, ingredient_id))`.
- `fix_registry.recategorize`: legge `substitute_voices_lost` prima del cambio; la riga di oggi «‹nome›: ‹prima› → ‹dopo›» finisce con « (tolte ‹n› voci dei sostituti)», con 1 « (tolta 1 voce dei sostituti)», con 0 com'è oggi.

- [ ] **Step 1: I test che falliscono.** Gli helper di scrittura sono quelli veri (`write_general`, `write_override`).
  - In `test_registry.py`:
    - `test_diventando_non_alimentare_perde_le_sue_voci`: «salvia» con le voci generali salato e dolce, più una correzione di ricetta su una ricetta che non la usa più; e «basilico» con una voce il cui sostituto è «salvia». Dopo `recategorize_ingredient(salvia, "casa")`: nessuna riga di `ingredient_substitutions` con la salvia come ingrediente; la voce del basilico c'è ancora, con l'opzione «salvia» (nascosta da `visible_options`, Decisione 9).
    - `test_un_cambio_rifiutato_non_toglie_le_voci`: «burro» in una ricetta e con una voce; `recategorize_ingredient(burro, "casa")` solleva `NON_FOOD_IN_RECIPES`, e la voce c'è ancora.
    - `test_fra_reparti_dello_stesso_mondo_le_voci_restano`, tabellare: alimento → alimento («verdura» → «spezie») e non alimentare → non alimentare («casa» → «igiene», con una riga scritta direttamente nel test, come fa `_scarta_con_non_alimentare` in `test_undo.py`): le righe restano.
    - `test_substitute_voices_lost`: 2 per «salvia» → «casa», 0 per «salvia» → «spezie».
  - In `test_registry_ingredients.py`:
    - l'uguaglianza di oggi su `corpo["usage"]` (riga 106) guadagna `"substitute_voices": 0`;
    - `test_la_scheda_conta_le_voci_dei_sostituti`: con due voci, `usage.substitute_voices == 2`; dopo `PATCH {"category": "casa"}`, la risposta ha `kind == "non_food"` e `substitute_voices == 0`.
  - In `test_fix_registry_cli.py`: un piano con `recategorize` della salvia (due voci) verso «casa»: la riga stampata finisce con « (tolte 2 voci dei sostituti)», sia nella prova sia con `--conferma`, e la prova non toglie niente.
  - `test_fix_registry_is_a_shell.py` resta com'è e passa.
- [ ] **Step 2: Falliscono** (il comando di pytest con i tre file).
- [ ] **Step 3: Il codice.** La docstring di `recategorize_ingredient` dice la decisione 1 e cosa resta (le opzioni dove è il sostituto di un altro). Il commento sopra `_voices_of` dice perché il conto e la cancellazione hanno una condizione sola.
- [ ] **Step 4: Passano**, con `tests/services/test_registry*.py`, `tests/api/test_substitutions*.py`, `tests/api/test_review.py`, `tests/services/test_undo.py`. Poi la suite intera.
- [ ] **Step 5: Commit**: `anagrafica: un ingrediente che diventa non alimentare perde le sue voci dei sostituti`.

### Task 6: «Cambia reparto» lo dice prima di salvare

**Files:**
- Modify: `frontend/src/domain/types.ts` (`IngredientUsage.substitute_voices: number`)
- Modify: `frontend/src/features/registry/CategoryForm.tsx`
- Test: `frontend/src/features/registry/IngredientScreen.test.tsx` (dove stanno le prove di «Cambia reparto»), e i finti di `IngredientDetail` che il type check segnala

**Interfaces:**
- Consumes: `ingredient.kind`, `ingredient.usage.substitute_voices`, `NON_FOOD_CATEGORIES` da `frontend/src/domain/categories.ts` (l'unico posto del frontend che nomina i reparti).
- La frase, sopra «Salva il reparto», nella colonna dei pulsanti, `text-sm text-ink-soft`, quando `ingredient.kind === "food"`, il reparto scelto è in `NON_FOOD_CATEGORIES` e `substitute_voices > 0`:
  - con 1: «Salvando, si toglie anche la sua voce dei sostituti: un non alimentare non ne ha.»
  - con n: «Salvando, si tolgono anche le sue ‹n› voci dei sostituti: un non alimentare non ne ha.»

- [ ] **Step 1: I test che falliscono**, in `IngredientScreen.test.tsx`, con il finto della scheda di oggi e `usage.substitute_voices: 2`:
  - «diventando non alimentare dice che perde i sostituti»: aperto «Cambia reparto», scelto «casa», si legge «Salvando, si tolgono anche le sue 2 voci dei sostituti: un non alimentare non ne ha.»; riscelto un reparto alimentare, la frase sparisce.
  - con `substitute_voices: 1` e «igiene», la frase al singolare.
  - con `substitute_voices: 0`, o con un ingrediente già `non_food`, nessuna frase.
  - il `PATCH` mandato da «Salva il reparto» è quello di oggi (`{ category: "casa" }`): la frase non cambia la richiesta.
  - Tutti i finti di `IngredientDetail` del frontend prendono `substitute_voices: 0` (il type check li trova).
- [ ] **Step 2: Falliscono**: `npx vitest run --maxWorkers=4 src/features/registry`.
- [ ] **Step 3: Il codice.** Il commento sopra la frase cita la decisione di Mattia del 2026-12-14 e dice che il numero lo dà il server.
- [ ] **Step 4: Passano**, poi i controlli interi del frontend.
- [ ] **Step 5: Commit**: `anagrafica: «Cambia reparto» dice che un non alimentare perde i suoi sostituti`.

### Task 7: `decide_substitutes` toglie le voci dei non alimentari rimaste

**Files:**
- Modify: `backend/app/cli/decide_substitutes.py` (`parse` con `--solo-pulizia`, `_dry_run`, `main`, la docstring del modulo con il quarto modo di lanciarlo)
- Test: `backend/tests/test_decide_substitutes_cli.py`

**Interfaces:**
- `parse(argv) -> tuple[bool, int | None, bool] | str`: `(dry_run, limit, only_cleanup)`. `--solo-pulizia` insieme a `--limit` è un errore: «--solo-pulizia non chiede niente all'AI: non va con --limit», uscita 2.
- La prova, come prima riga: con n > 0 «‹n› voci dei sostituti di ingredienti non alimentari: le toglie il prossimo lancio (anche --solo-pulizia, senza l'AI).» (con 1: «1 voce dei sostituti di un ingrediente non alimentare: …»); con 0 niente. Poi le righe di oggi.
- Un lancio vero, prima di tutto (prima anche del controllo della chiave): `drop_non_food_substitutions`, `commit`, e con n > 0 «Tolte ‹n› voci dei sostituti di ingredienti non alimentari.» (con 1 «Tolta 1 voce …»). Poi quel che fa oggi.
- `--solo-pulizia`: solo il passo sopra; con 0 stampa «Nessuna voce dei sostituti di ingredienti non alimentari.»; esce 0, senza aprire il client dell'AI.

- [ ] **Step 1: I test che falliscono**, con `_SessioneFinta` e `FakeLlm` del file. Un mondo con «detersivo» (non alimentare) che ha due voci scritte direttamente nel test (una riga di oggi non può più nascere dal codice: nasce così, come in `test_undo.py`) e le `due_voci` di oggi.
  - `test_la_prova_conta_le_voci_dei_non_alimentari`: la prima riga è «2 voci dei sostituti di ingredienti non alimentari: le toglie il prossimo lancio (anche --solo-pulizia, senza l'AI).», e le righe ci sono ancora.
  - `test_solo_pulizia_toglie_e_non_chiama`: `main(["--solo-pulizia"]) == 0`, stampa «Tolte 2 voci dei sostituti di ingredienti non alimentari.», le righe del detersivo non ci sono, quelle delle `due_voci` sì, `finto.bodies == []` e nessuna riga in `llm_calls`.
  - `test_il_lancio_vero_pulisce_anche_senza_chiave`: con `senza_chiave`, le righe del detersivo se ne vanno comunque, e poi la frase di oggi «sostituti non disponibili …».
  - `test_solo_pulizia_non_va_con_limit`: uscita 2 e la frase.
  - I test di oggi restano come sono.
- [ ] **Step 2: Falliscono** (il comando di pytest con il file).
- [ ] **Step 3: Il codice.**
- [ ] **Step 4: Passano**, con `tests/services/test_substitutions_ai.py`. Poi la suite intera.
- [ ] **Step 5: Commit**: `sostituti: decide_substitutes toglie le voci rimaste ai non alimentari`.

### Task 8: e2e, la verifica nel browser, il backlog, il report

**Files:**
- Create: `frontend/e2e/letture-import.spec.ts`
- Modify: `next-steps.md`; il report `docs/night-reports/<data di oggi>.md`

- [ ] **Step 1: La prova e2e**, `letture-import.spec.ts`, a 375×812, con `entra` e `ingrediente` scritti come in `dosi-pulite.spec.ts`:
  - «la gradazione e «di una tazza» si leggono, e la dose riscalata tiene la gradazione»: una ricetta da 2 porzioni creata con `page.request.post("/api/v1/recipes", …)`, con «cioccolato fondente» «70% 200 g» e «aceto di vino» «1/4 di una tazza» (tutti e due nel seme). Nel dettaglio a 2 porzioni le righe dicono «70% 200 g» e «1/4 di una tazza»; dopo «Una porzione in più», «70% 300 g» e «0,375 tazza». La ricetta si archivia nel `finally`, come in `dosi-pulite.spec.ts`.
  - «diventando non alimentare perde i sostituti, e lo dice prima»: un ingrediente nuovo con `POST /api/v1/ingredients` (`name` con `Date.now()`, reparto «verdura»; non c'è una rotta che lo cancelli, e lo stack si butta con `down -v`), una voce scritta con `PUT /api/v1/ingredients/{id}/substitutes/salato` (`{ verdict: "omit" }`). In Anagrafica, la sua scheda: «Cambia reparto», scelto «casa», si legge «Salvando, si toglie anche la sua voce dei sostituti: un non alimentare non ne ha.»; «Salva il reparto»; la sezione «Sostituti» non c'è più; `GET /api/v1/ingredients/{id}` dice `usage.substitute_voices == 0`. Nessuna riga scorre di lato (`nonScorreDiLato`).
- [ ] **Step 2: La e2e intera**, con i comandi delle Global Constraints, dentro il limite di carico. Vedi il Margine di autonomia per `dosi-pulite.spec.ts`.
- [ ] **Step 3: Nel browser**, sullo stack e2e prima del `down`, a 375 px: il modulo «Cambia reparto» con la frase, nei due temi; il dettaglio della ricetta della prova a 3 porzioni. Gli screenshot vanno nel report (`docs/night-reports/img/`).
- [ ] **Step 4: I comandi in produzione, provati sullo stack e2e** prima del `down` (non è la produzione: è la prova che i comandi della sezione «Dopo il deploy» partono così come sono scritti, con `$E2E exec -T backend` al posto di `ssh …`): `clean_doses --dry-run --anche-inattive`, `decide_substitutes --dry-run`, `decide_substitutes --solo-pulizia`. Il loro output va nel report.
- [ ] **Step 5: Il backlog**, rileggendo `next-steps.md` subito prima e con `Edit` mirati:
  - la voce C con le sue sottovoci esce da dove sta, e in cima a «Fatti (recenti)» va una riga:
    `- [fatto] <data> · C. Le letture dell'import: «N di una tazza» e la gradazione davanti alla dose lette (`quantity_text` intatto), la dose riscalata con la gradazione, `clean_doses` che racconta le letture cambiate e i pesi che se ne vanno, `--anche-inattive` per le unità già senza righe, il passaggio a non alimentare che toglie le voci dei sostituti e lo dice prima, `decide_substitutes --solo-pulizia` per quelle rimaste; i tempi oltre 24 ore chiusi senza codice (2026-12-14: in produzione nessuna ricetta oltre 1440 minuti, letto in sola lettura) [S4, R10, R8, Parte X, R5] → `docs/superpowers/plans/2026-12-14-letture-import.md`, branch night/letture-import (da revisionare)`
  - sotto la voce E di «Da fare a mano (solo Mattia)», come sua sottovoce (dal 2026-12-14 le voci aperte sono macro voci con le sottovoci rientrate):
    `  - Dopo il deploy di `night/letture-import`, in quest'ordine e ogni scrittura dopo la sua prova: il backup; `clean_doses --dry-run --anche-inattive` (letture cambiate, «di» fra le unità tolte, i pesi che se ne vanno), poi senza `--dry-run`; `decide_units` se ci sono unità nuove; `decide_grams --limit 40`; `decide_substitutes --dry-run`, poi `decide_substitutes --solo-pulizia`. I comandi esatti e le regole d'arresto: «Dopo il deploy (solo Mattia)» di `docs/superpowers/plans/2026-12-14-letture-import.md`. Nota: la regola d'arresto del 2026-10-13 («numero nel nome» oltre circa 220) era tarata male (in produzione furono 785, quasi tutte «(4 fette) ⏎ 400 ⏎ g» e giuste): se `clean_doses` si rilancia dopo un import, si giudica dal campione, non dal conto. Poi al telefono: una ricetta con «aceto di mele» e una con «alcol puro» riscalate, una con un formaggio stagionato («36 mesi» sotto il nome) e una con «+ q.b.» riscalate [S4, Parte X, R5]`
  - la data in testa: `_Ultimo aggiornamento: <data> (notte: la macro voce C fatta, da revisionare su night/letture-import; …)_`, tenendo il resto della riga di oggi dopo il punto e virgola.

  Commit: `next-steps: le letture dell'import, fatto`.
- [ ] **Step 6: Il report** `docs/night-reports/<data di oggi>.md` (se c'è già sul ramo, una sezione in fondo): il ramo e da dove parte; i numeri della linea di partenza e di arrivo; per task cosa è stato fatto e le scelte prese nel margine; l'output dei comandi dello Step 4; gli screenshot; i punti da cucire al merge (nessuno previsto: nessun altro piano della notte); le voci nuove viste di passaggio, come `idea` in `next-steps.md` (per esempio «95% vol. 400 g», se la e2e o i test ne mostrano la forma). Commit: `notte <data>: il report delle letture dell'import`.

## Dopo il deploy (solo Mattia)

La notte non tocca la produzione. Dopo revisione, merge e deploy (`docker compose -f docker-compose.prod.yml up -d --build --wait --wait-timeout 120`; nessuna migrazione), in un momento in cui nessuno modifica ricette (`clean_doses` tiene una transazione sola su tutte le righe). **Il `-f docker-compose.prod.yml` non è opzionale** (`CLAUDE.md`). Le letture e le scritture le fa Mattia, o Claude con il suo via esplicito, una per volta.

1. **Il backup**, come nel runbook (`docs/import-gz-runbook.md`, §3):
   ```bash
   ssh hetznerserver "cd ~/sites/spena && docker compose -f docker-compose.prod.yml exec -T db sh -c 'pg_dump -U \"\$POSTGRES_USER\" \"\$POSTGRES_DB\"' | gzip > ~/spena-prima-delle-letture-\$(date +%F).sql.gz && ls -lh ~/spena-prima-delle-letture-*"
   ```
2. **La prova della rilettura**, che fa tutto e non salva niente:
   ```bash
   ssh hetznerserver "cd ~/sites/spena && docker compose -f docker-compose.prod.yml exec -T backend python -m app.cli.clean_doses --dry-run --anche-inattive"
   ```
   Cosa aspettarsi:
   - `Ripulite:` **0**, o solo le righe di import arrivati dopo il 2026-10-20 con la forma di GialloZafferano (l'import le pulisce già da sé: di solito 0);
   - `Letture cambiate:` **poche decine al più**: la riga «1/4 di una tazza» di «aceto di mele» (0,25 di → 0,25 tazza), le sette di «alcol puro» (95 o 96 senza unità → 400 g, 1 l…), e le altre che oggi leggono «di» o «d», o cominciano con una percentuale («70% 200 g» del cioccolato: il conto `percentuale_davanti` che il piano del 2026-10-13 proponeva di misurare lo dà ora questa riga). Le prime 30 sono elencate;
   - `Dosi lette:` dopo **poco meno** di prima, al più di quante sono le righe «N di …» senza articolo e le gradazioni senza dose dopo (diventano non lette: oggi leggono un numero sbagliato);
   - `Unità tolte, nessuna riga le usa più:` **«di»** (ed eventualmente «d»);
   - `Unità già senza righe prima, tolte:` al più **5**: confezione, manciata, scatola, scatole, tazzine, meno quelle che stanno in `Unità senza righe tenute, perché canoniche di un'altra` (giusto così: un'altra unità le usa come singolare, e S4 pesa sulla canonica);
   - `Pesi tolti con le unità:` «aceto di mele · di …», più gli eventuali pesi delle inattive;
   - `Pesi dell'AI tolti, la loro coppia non ha più righe:` «alcol puro · pezzo 400 g», e poco altro;
   - `Pesi a mano senza più righe, lasciati …`: si guardano uno per uno in Anagrafica, «Pesi per unità», e si tolgono a mano se vanno tolti.

   **Non andare avanti**, e torna di giorno con l'output, se:
   - fra le letture elencate c'è una dose che prima era letta giusta e dopo no;
   - fra le unità tolte c'è un'unità vera (`g`, `ml`, `kg`, `cucchiaio`, `cucchiai`, `cucchiaino`, `spicchio`, `fette`, `tazza`…);
   - fra `Unità nuove:` c'è una parola che non è un'unità (la regola dell'articolo legge solo la parola dopo «di un/una/uno/un'»: una parola strana lì vuol dire una forma non prevista);
   - «di» sta fra le unità tenute perché canoniche;
   - `Ripulite:` è lontano da 0. **La regola d'arresto del 2026-10-13 sul «numero nel nome» (oltre circa 220) era tarata male**: in produzione furono 785, quasi tutte «(4 fette) ⏎ 400 ⏎ g» e giuste. Se `Ripulite` non è 0 dopo un import, si giudica dal campione («una dose finita nella nota»), non dal conto.
3. **La scrittura**, lo stesso comando senza `--dry-run`:
   ```bash
   ssh hetznerserver "cd ~/sites/spena && docker compose -f docker-compose.prod.yml exec -T backend python -m app.cli.clean_doses --anche-inattive"
   ```
   Expected: gli stessi numeri della prova, poi «Salvato.». Rilanciata la prova del punto 2: «Ripulite: 0.», «Letture cambiate: 0.», nessuna unità tolta.
4. **Le unità nuove**, solo se la scrittura finisce con «Le unità nuove si decidono con: python -m app.cli.decide_units» (per esempio «tazza», se in produzione non c'era):
   ```bash
   ssh hetznerserver "cd ~/sites/spena && docker compose -f docker-compose.prod.yml exec -T backend python -m app.cli.decide_units"
   ```
   rilanciato finché non dice «nessuna parola in attesa.».
5. **I pesi delle coppie nuove** («aceto di mele» × «tazza» e simili), **dopo** `clean_doses` (al contrario, togliere un'unità si porterebbe via pesi appena decisi):
   ```bash
   ssh hetznerserver "cd ~/sites/spena && docker compose -f docker-compose.prod.yml exec -T backend python -m app.cli.decide_grams --limit 40"
   ```
   Frazioni di centesimo; l'ultima riga dice quante coppie restano.
6. **Le voci dei sostituti dei non alimentari**: prima la prova, poi la pulizia, che non chiama l'AI:
   ```bash
   ssh hetznerserver "cd ~/sites/spena && docker compose -f docker-compose.prod.yml exec -T backend python -m app.cli.decide_substitutes --dry-run"
   ssh hetznerserver "cd ~/sites/spena && docker compose -f docker-compose.prod.yml exec -T backend python -m app.cli.decide_substitutes --solo-pulizia"
   ```
   Il numero della prima riga della prova è quello che la pulizia toglie. Il resto della prova (le voci da chiedere all'AI, e la stima) è quello di sempre: non si lancia qui.
7. **Al telefono**: una ricetta con «aceto di mele» (la riga «1/4 di una tazza») e una con «alcol puro» riscalate; in Anagrafica, «alcol puro» › «Pesi per unità» senza più il pezzo da 400 g; una ricetta con un formaggio stagionato («36 mesi» sotto il nome) e una con «+ q.b.» riscalate (la verifica rimasta dalla pulizia delle dosi del 2026-10-20).

## Fuori scope

- **I tempi oltre 24 ore dall'import** (sottovoce di C [R10, R8]): chiusa senza codice. Il 2026-12-14, in produzione e in sola lettura, nessuna ricetta su 8461 ha `prep_minutes` o `cook_minutes` oltre 1440. Va fra i fatti con la voce C (Task 8).
- «95% vol. 400 g», una gradazione dopo la dose, «mezza tazza» e gli altri numeri in lettere: non misurati, restano come sono.
- Le opzioni dove un ingrediente diventato non alimentare è il sostituto di un altro (decisione 9): restano, nascoste da `visible_options`.
- Togliere a mano un peso a mano rimasto senza righe: è in Anagrafica, «Pesi per unità», e lo decide Mattia.
- Il `setTimeout` di `dosi-pulite.spec.ts`: è una voce della macro A.
- `reparse_quantities`: resta com'è; la rilettura si fa con `clean_doses`.
- Lanciare in produzione qualunque comando di questo piano: è la sezione «Dopo il deploy (solo Mattia)».

## Comandi di verifica

- Backend: la suite intera col comando delle Global Constraints, tutto verde, con i test nuovi.
- Frontend, da `<worktree>/frontend`: `npx vitest run --maxWorkers=4`, `npm run typecheck`, `npm run lint`, `npm run build`. `grep -rn "emerald\|neutral-" frontend/src` resta vuoto.
- e2e: la suite intera, verde (salvo il caso di `dosi-pulite.spec.ts` del Margine di autonomia, detto nel report).
- `git -C <worktree> diff master --stat` tocca solo i file dei task, più `next-steps.md`, le tre spec citate, il report e i suoi screenshot. Nessun file in `backend/alembic/versions/`, nessuna modifica a `package.json` o a `pyproject.toml`.
