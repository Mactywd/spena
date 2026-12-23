import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { ImportTerm, Ingredient, RecipeDraft } from "../src/domain/types.ts";
import { buttonClasses, type ButtonVariant } from "../src/components/ui/buttonClasses.ts";
import { giornoDiRoma } from "./giornoDiRoma.ts";

/**
 * Lo stile è l'unica parte dell'app che i test in jsdom non possono vedere: Tailwind
 * genera il CSS al momento della costruzione, e jsdom non lo calcola. Questi controlli
 * girano nel browser vero, sull'app costruita e servita da Nginx — cioè su quella che
 * finisce in produzione.
 *
 * Esistono perché è già successo: la prima stesura della regola di base scriveva
 * `input[type="text"]`, che non seleziona un `<input>` senza attributo `type`. Metà
 * dei campi di quest'app sono scritti così, e sono rimasti trasparenti e senza bordo
 * su uno sfondo grigio — invisibili, senza che un solo test fallisse. Il campo provato
 * qui è di proposito uno senza `type`: provarne uno tipizzato non avrebbe visto niente.
 *
 * I controlli sul colore e sui campi non scrivono niente e non leggono lo stato:
 * girano anche su uno stack già usato. Fanno eccezione i controlli che toccano la
 * dispensa — aggiungono una voce con l'ingresso diretto (spec §8.3) perché il seme
 * non la popola, e senza una voce non c'è niente da provare, né una tacca né un
 * riepilogo — e i giri dei due temi, che creano un prodotto e una sua confezione
 * (`perOgniLuogo`); tutti tolgono quel che hanno messo prima di finire: questo file
 * non lascia niente dietro di sé, e nessun altro file dipende dal proprio posto
 * nell'ordine alfabetico. Fa eccezione l'ultima prova, «attività e collegamento a
 * 375px»: crea una chiave e manda un corpo di HC Webhook, e per l'attività non c'è
 * un'API che cancelli, quindi passi, camminata e pesata restano nello stack finché
 * `down -v` non lo toglie (i valori sono suoi, diversi da quelli di `attivita.spec.ts`).
 */
const PASSWORD = process.env.E2E_PASSWORD ?? "test";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  // l'app parte presumendo una sessione valida: è il primo 401 a far comparire
  // l'accesso, quindi il campo si aspetta invece di darlo per già presente
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Entra", exact: true }).click();
});

test("i token del colore arrivano davvero alla pagina", async ({ page }) => {
  // se il blocco @theme non venisse compilato, il fondo resterebbe il bianco di
  // default e tutto il resto sarebbe da rifare
  await expect(page.locator("body")).toHaveCSS("background-color", tokenDelTema("page"));
});

test("un campo di testo si vede: ha fondo e bordo", async ({ page }) => {
  const field = page.getByLabel("Aggiungi alla lista");
  await expect(field).toBeVisible();

  // bianco sul fondo grigio della pagina, non trasparente
  await expect(field).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(field).toHaveCSS("border-top-width", "1px");
  // sotto i 16px iOS ingrandisce la pagina da solo quando il campo prende fuoco
  await expect(field).toHaveCSS("font-size", "16px");
});

// Decisione mia (non del brief del Task 9): il Task 1 ha reso l'intestazione
// sticky con un'altezza fissa (`h-12`) e ha sottratto la stessa misura al `main`
// (`min-h-[calc(100dvh-3rem)]`). Nessun test in jsdom calcola quell'aritmetica —
// se le due misure divergessero l'app avrebbe una barra di scorrimento verticale
// che non serve, o l'intestazione coprirebbe la prima riga. Questo è l'unico task
// che apre un browser vero: è il posto giusto per un controllo che nessun altro
// può fare.
//
// Rilievo di revisione: le prime due asserzioni (banner visibile a freddo,
// nessun scorrimento *orizzontale*) non provano quell'aritmetica — se le due
// misure divergessero lo scorrimento in più sarebbe verticale, e nessuna delle
// due lo vedrebbe. Ora il test controlla anche `scrollHeight`/`clientHeight`, e
// prova lo `sticky` per davvero: ridotto il viewport e aperte le ricette del
// seme (26, più che sufficienti a far scorrere anche una pagina bassa), scorre e
// controlla che il banner sia ancora lì — prima di scorrere non c'è nessuna prova
// che sia "sempre" visibile, solo che lo sia a pagina appena caricata.
test("l'intestazione è sempre visibile, anche scorrendo, e la pagina non scorre di suo in nessuna direzione", async ({
  page,
}) => {
  await expect(page.getByRole("banner")).toBeVisible();
  // stringa e non funzione: questo file lo compila tsconfig.node.json, che non
  // include la libreria DOM (page.evaluate gira nel browser, non in node), e
  // `document` come identificatore tipato non esisterebbe in questo progetto
  const scrollWidth = await page.evaluate<number>("document.documentElement.scrollWidth");
  const clientWidth = await page.evaluate<number>("document.documentElement.clientWidth");
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth);

  const scrollHeight = await page.evaluate<number>("document.documentElement.scrollHeight");
  const clientHeight = await page.evaluate<number>("document.documentElement.clientHeight");
  expect(scrollHeight).toBeLessThanOrEqual(clientHeight);

  // la prova dello `sticky`: senza uno scroll vero, "sempre visibile" è solo "visibile
  // a pagina appena caricata". Un viewport basso e le 26 ricette del seme bastano a
  // garantire contenuto più alto della finestra.
  await page.setViewportSize({ width: 390, height: 400 });
  await page.getByRole("link", { name: "Ricette" }).click();
  await page.mouse.wheel(0, 2000);
  await expect(page.getByRole("banner")).toBeVisible();
});

test("le tacche della dispensa sono bersagli da pollice", async ({ page }) => {
  // jsdom non calcola il CSS: che le tacche esistano, si vedano e si possano
  // toccare non lo può dire nessun test in memoria (quarta lezione di CLAUDE.md).
  // A 375px, la larghezza del telefono: al viewport di default (1280) la colonna del
  // testo era larga abbastanza da non mostrare mai che a 375 ne restavano 135px.
  await page.setViewportSize({ width: 375, height: 812 });
  await page.getByRole("link", { name: "Dispensa" }).click();

  // il seme non popola la dispensa: senza una voce non c'è niente da provare.
  // L'aggiunta passa dalla barra in cima (spec T3 §2): si scrive nel campo, si
  // tocca il +, e si sceglie nel selettore che si apre già riempito di quel testo.
  //
  // La dispensa è stato condiviso fra i file e il database vive quanto lo stack,
  // quindi questo test rimette le cose com'erano: sceglie una voce che nessun
  // altro file nomina (`cooking.spec.ts` lavora su «pomodoro») e la archivia in
  // fondo, con la X. Prima non lo faceva, e reggeva solo perché Playwright ordina
  // i file alfabeticamente e `cooking` gira prima di `style`: un `--grep`, un file
  // nuovo con un nome che viene prima, o più worker, e il `.first()` di
  // `cooking.spec.ts` avrebbe trovato la voce lasciata qui.
  await page.getByLabel("Cerca o aggiungi in dispensa").fill("cipoll");
  await page.getByRole("button", { name: "Aggiungi in dispensa" }).click();
  await page.getByRole("option", { name: /^Cipolla\b/ }).click();
  // la scheda di conferma dell'ingresso diretto (S3): un tocco in più
  await page.getByRole("button", { name: "Metti in dispensa", exact: true }).click();

  // la riga di QUESTA voce, non la prima dello schermo: la dispensa può contenere
  // anche quel che ha lasciato il resto della suite
  const riga = page.locator("li", { hasText: "cipolla" });

  // le tre tacche: ognuna è un bersaglio da 44px (spec T3 §4.4), non solo quella
  // scelta — un tocco un po' storto su una tacca spenta deve prendere comunque lei
  const tacche = riga.getByRole("radio");
  await expect(tacche).toHaveCount(3);
  for (const tacca of await tacche.all()) {
    const box = await tacca.boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(44);
    expect(box!.height).toBeGreaterThanOrEqual(44);
  }

  // la ✕ che archivia la voce
  const togli = riga.getByRole("button", { name: "Togli cipolla dalla dispensa" });
  const boxTogli = await togli.boundingBox();
  expect(boxTogli!.width).toBeGreaterThanOrEqual(44);
  expect(boxTogli!.height).toBeGreaterThanOrEqual(44);

  // la scadenza: nessuna data ancora, quindi il pulsante dice «+ scadenza per
  // cipolla» — il testo è piccolo di proposito, ma il bersaglio dev'essere quello
  // di tutti gli altri
  const scadenza = riga.getByRole("button", { name: "+ scadenza per cipolla" });
  const boxScadenza = await scadenza.boundingBox();
  expect(boxScadenza!.height).toBeGreaterThanOrEqual(44);

  // il nome e la scadenza non si sovrappongono: due bersagli vicini che si
  // toccassero sarebbero mezzo bersaglio ciascuno
  const nome = riga.getByRole("link", { name: "cipolla" });
  const boxNome = await nome.boundingBox();
  expect(boxNome!.y + boxNome!.height, "il nome e la scadenza si sovrappongono").toBeLessThanOrEqual(
    boxScadenza!.y
  );

  // la scadenza sta sulla riga sua, subito sotto il prodotto: non accanto, dove un
  // nome di prodotto vero la spingeva a capo e lasciava il «·» da solo, e non
  // centrata nel bersaglio da 44px del pulsante — un <button> nativo centra il
  // contenuto in verticale, quindi il TOP del suo box parte più in alto del testo.
  // Qui si misura il TOP del TESTO con un Range, non del box: la distanza fra le due
  // cime è una riga di testo piccolo (16px) più il respiro (2px), non di più. «sfuso»
  // perché l'ingresso diretto non lega un prodotto.
  const prodotto = riga.getByText("sfuso", { exact: true });
  const cimaProdotto = await cimaDelTesto(prodotto);
  const cimaScadenza = await cimaDelTesto(scadenza);
  expect(cimaScadenza - cimaProdotto, "la scadenza non sta sulla riga sotto il prodotto").toBeGreaterThanOrEqual(14);
  expect(cimaScadenza - cimaProdotto, "la scadenza è staccata dal prodotto").toBeLessThanOrEqual(22);
  await expect(riga).not.toContainText("·");

  // un nome di prodotto vero e lungo resta su una riga, tagliato coi puntini, e la
  // riga non cresce. Il seme non mette prodotti in dispensa, quindi il testo si
  // sostituisce nella pagina: quel che si misura è il CSS della riga, non i dati. Il
  // nome è uno della dispensa vera che a 375px andava su tre righe.
  const altezzaRiga = (await riga.boundingBox())!.height;
  const nodoProdotto = (await prodotto.elementHandle())!;
  const altezzaUnaRiga = (await nodoProdotto.boundingBox())!.height;
  await nodoProdotto.evaluate((el) => {
    el.textContent = "Deodorante per Ambienti Vaniglia e Gelsomino";
  });
  expect((await nodoProdotto.boundingBox())!.height, "il nome lungo va a capo").toBe(altezzaUnaRiga);
  expect(
    await nodoProdotto.evaluate((el) => el.scrollWidth > el.clientWidth),
    "il nome lungo non è tagliato: la prova non ha misurato niente"
  ).toBe(true);
  expect((await riga.boundingBox())!.height, "la riga è cresciuta col nome lungo").toBe(altezzaRiga);
  await nodoProdotto.evaluate((el) => {
    el.textContent = "sfuso";
  });

  // la tacca accesa (l'ingresso diretto entra sempre «Disponibile») è un segno, non
  // un testo: la soglia WCAG 1.4.11 è 3:1 e non 4,5:1, misurata sul fondo `card`
  // della riga, in chiaro e in scuro — i colori sono quelli calcolati a video, gli
  // stessi helper (`tokenDelTema`/`tokenDelTemaScuro`) del resto del file
  const barretta = riga.locator('[role="radio"][aria-checked="true"] span');
  await page.emulateMedia({ colorScheme: "light" });
  const chiaro = await contrastoSegno(barretta);
  expect(chiaro.fondo).toBe(tokenDelTema("card"));
  expect(chiaro.rapporto, "tacca accesa su --color-card, chiaro").toBeGreaterThanOrEqual(3);

  await page.emulateMedia({ colorScheme: "dark" });
  const scuro = await contrastoSegno(barretta);
  expect(scuro.fondo).toBe(tokenDelTemaScuro("card"));
  expect(scuro.rapporto, "tacca accesa su --color-card, scuro").toBeGreaterThanOrEqual(3);
  await page.emulateMedia({ colorScheme: "light" });

  // la tacca spenta, che è quella che deve dire «si tocca anche qui» (spec §7): con
  // «Disponibile» sono accese tutte e tre, quindi si scende a «Finito» e si misura
  // quella di «Disponibile». Si aspetta che la scrittura sia finita — mentre è in
  // volo le tacche sono attenuate, e il numero sarebbe di un altro stato
  const finito = riga.getByRole("radio", { name: "Finito", exact: true });
  await finito.click();
  await expect(finito).toHaveAttribute("aria-checked", "true");
  await expect(finito).not.toHaveAttribute("aria-disabled", "true");
  const spenta = riga.locator('[role="radio"][aria-label="Disponibile"] span');
  await expect(spenta.locator("..")).toHaveAttribute("data-lit", "false");

  const spentaChiaro = await contrastoSegno(spenta);
  expect(spentaChiaro.colore).toBe(tokenDelTema("notch-off"));
  expect(spentaChiaro.fondo).toBe(tokenDelTema("card"));
  test.info().annotations.push({
    type: "contrasto",
    description: `tacca spenta su card, chiaro: ${spentaChiaro.rapporto.toFixed(2)}:1`,
  });
  expect(spentaChiaro.rapporto, "tacca spenta su --color-card, chiaro").toBeGreaterThanOrEqual(3);

  await page.emulateMedia({ colorScheme: "dark" });
  const spentaScuro = await contrastoSegno(spenta);
  expect(spentaScuro.colore).toBe(tokenDelTemaScuro("notch-off"));
  expect(spentaScuro.fondo).toBe(tokenDelTemaScuro("card"));
  test.info().annotations.push({
    type: "contrasto",
    description: `tacca spenta su card, scuro: ${spentaScuro.rapporto.toFixed(2)}:1`,
  });
  expect(spentaScuro.rapporto, "tacca spenta su --color-card, scuro").toBeGreaterThanOrEqual(3);
  await page.emulateMedia({ colorScheme: "light" });

  // la pulizia: la X archivia davvero la voce sul server. Senza questo la dispensa
  // cresce di una riga a ogni esecuzione su uno stack riusato.
  await togli.click();
  await expect(page.getByText("Tolto dalla dispensa: cipolla")).toBeVisible();
});

test("il riepilogo delle scadenze conta chi sta per scadere, ed è un bersaglio da pollice", async ({
  page,
}) => {
  // il `beforeEach` tocca «Entra» ma non aspetta la risposta: senza un'attesa qui,
  // la prima `page.request` qui sotto può partire prima che il cookie di sessione
  // sia scritto, e tornare 401. Le altre prove di questo file non se ne accorgono
  // perché cominciano con un tocco sulla UI (aspetta da sé finché il login non è
  // fatto); qui la prima cosa è una `page.request`, quindi l'attesa va messa a mano.
  await expect(page.getByRole("link", { name: "Dispensa" })).toBeVisible();

  // il seme non popola la dispensa: senza una voce con `expires_on` vicino non c'è
  // nessun riepilogo da provare. Si crea con `page.request`, che condivide i
  // cookie della pagina — la POST di dispensa non prende la scadenza (schema
  // `PantryItemCreate`), che si scrive con una PATCH separata, come fa il campo
  // della riga.
  //
  // «zucchina» è un ingrediente che nessun altro file della suite nomina, e si
  // archivia nella pulizia con la X, come le altre voci di questo file: questo
  // file non lascia niente dietro di sé.
  const trovati = (await (
    await page.request.get("/api/v1/ingredients/search?q=zucchina")
  ).json()) as { id: string; name: string }[];
  const zucchina = trovati.find((voce) => voce.name === "zucchina");
  expect(zucchina, "«zucchina» non è nel seme").toBeDefined();

  const creata = await page.request.post("/api/v1/pantry", {
    data: { ingredient_id: zucchina!.id },
  });
  expect(creata.ok()).toBe(true);
  const voceId = ((await creata.json()) as { id: string }).id;

  const fraDueGiorni = giornoDiRoma(2);
  const scritta = await page.request.patch(`/api/v1/pantry/${voceId}`, {
    data: { expires_on: fraDueGiorni },
  });
  expect(scritta.ok()).toBe(true);

  await page.getByRole("link", { name: "Dispensa" }).click();

  const riepilogo = page.getByRole("button", { name: /in scadenza questa settimana/ });
  await expect(riepilogo).toBeVisible();
  const box = await riepilogo.boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(44);

  // premuto, mostra la voce: `aria-pressed` e non solo il filtro applicato, perché
  // è un controllo scelto e non un'azione
  await riepilogo.click();
  await expect(riepilogo).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("li", { hasText: "zucchina" })).toBeVisible();

  // la pulizia: la X archivia davvero la voce sul server
  await page.getByRole("button", { name: "Togli zucchina dalla dispensa" }).click();
  await expect(page.getByText("Tolto dalla dispensa: zucchina")).toBeVisible();
});

test("la X di una pastiglia del filtro è un bersaglio da pollice, e la pastiglia si vede", async ({
  page,
}) => {
  // Stesso motivo del test sulle tacche della dispensa, qui sopra: una pastiglia
  // troppo piccola o senza fondo la vede
  // solo un browser. Questo filtro si usa in piedi in corsia, con il pollice, e
  // togliere un ingrediente è il gesto con cui si esce da un elenco vuoto — se la
  // X si manca, l'unica via d'uscita dal filtro è ricaricare la pagina.
  //
  // Non scrive niente: il filtro vive nello schermo, non sul server.
  await page.getByRole("link", { name: "Ricette" }).click();
  // categoria e ingredienti stanno nel pannello «Filtri» (T3 Consegna 4)
  await page.getByRole("button", { name: /^Filtri/ }).click();
  await page.getByLabel("Contiene ingredienti").fill("pomodo");
  await page.getByRole("option", { name: /^Pomodoro\b/ }).click();

  const togli = page.getByRole("button", { name: "Togli il filtro su Pomodoro" });
  const box = await togli.boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(40);
  expect(box!.width).toBeGreaterThanOrEqual(40);

  // il fondo della pastiglia è un token del tema: senza, resterebbe una scritta
  // appoggiata sulla pagina, indistinguibile da un'etichetta qualsiasi
  // la pastiglia è quella che contiene la SUA X, non «un li che dice Pomodoro»:
  // anche le schede delle ricette sono `li` e una di loro si chiama «Pasta al
  // pomodoro», quindi il filtro per testo pescava una scheda e la trovava
  // trasparente — un test verde per il motivo sbagliato sarebbe stato peggio
  const pastiglia = page.locator("li").filter({ has: togli });
  // --color-brand-tint: #e4efe8
  await expect(pastiglia).toHaveCSS("background-color", "rgb(228, 239, 232)");
});

test("i tasti delle porzioni sono bersagli da pollice, e il riporziona arriva a video", async ({
  page,
}) => {
  // jsdom non calcola il CSS: che due tasti da toccare in cucina siano davvero
  // grandi abbastanza non lo può dire nessun test in memoria (quarta lezione di
  // CLAUDE.md). E il giro completo prova anche che il server sta rispondendo
  // davvero al parametro, non che un nostro stub lo finge.
  await page.getByRole("link", { name: "Ricette", exact: true }).click();
  await page.getByRole("link", { name: /Pasta al pomodoro/ }).first().click();

  const meno = page.getByRole("button", { name: "Una porzione in meno" });
  const box = await meno.boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(40);
  expect(box!.width).toBeGreaterThanOrEqual(40);

  // «Pasta al pomodoro» nel seme è per 2 porzioni e ha dosi di tutti i tipi:
  // «180 g», «400 g», «1 spicchio», «2 cucchiai», «q.b.». Un tocco porta a 1, cioè
  // dimezza: «180 g» deve diventare «90 g», e «q.b.» deve restare «q.b.».
  const riga = page.locator("li", { hasText: "pasta" }).first();
  await expect(riga).toContainText("180 g");
  await meno.click();
  await expect(riga).toContainText("90 g");
  await expect(page.getByText("q.b.").first()).toBeVisible();
  // a 1 non si scende: il tasto si spegne invece di proporre zero porzioni
  await expect(meno).toBeDisabled();
});

test("i € del costo si distinguono accesi e spenti, e arrivano sulla scheda", async ({
  page,
}) => {
  // R9: `€€€··` si legge «tre su cinque» solo se il nero e il grigio chiaro sono
  // davvero due colori diversi a video, e quello lo dice Tailwind, non jsdom. Da T3
  // Consegna 5 il dettaglio il costo lo mostra e basta (si cambia da «Modifica»): qui
  // lo si scrive con l'API, e lo si toglie prima di finire — il file non lascia niente
  // dietro. Il selettore del modulo di modifica si misura senza salvare.
  await page.getByRole("link", { name: "Ricette", exact: true }).click();
  await page.getByRole("link", { name: /Pasta al pomodoro/ }).first().click();

  // per indirizzo e non per titolo: le altre prove e2e ne salvano una seconda con
  // lo stesso nome, e `.first()` sceglierebbe ricette diverse qui e nell'elenco
  const indirizzo = new URL(page.url()).pathname;
  const ricettaId = indirizzo.split("/").pop()!;
  try {
    const scritto = await page.request.patch(`/api/v1/recipes/${ricettaId}`, { data: { cost: 3 } });
    expect(scritto.ok()).toBe(true);
    await page.reload();

    // nel dettaglio: un segno da leggere, non un controllo
    const segno = page.getByRole("main").getByRole("img", { name: "Costo 3 su 5" });
    await expect(segno).toBeVisible();
    await expect(page.getByRole("button", { name: /^Costo \d su 5$/ })).toHaveCount(0);
    // --color-ink #16281f acceso, --color-ink-ghost #b3bcb5 spento
    await expect(segno.locator("[data-cost-step='3']")).toHaveCSS("color", "rgb(22, 40, 31)");
    await expect(segno.locator("[data-cost-step='4']")).toHaveCSS("color", "rgb(179, 188, 181)");

    // nel modulo di modifica il selettore c'è ancora: acceso, spento, e da pollice
    await page.goto(`${indirizzo}/modifica`);
    const tre = page.getByRole("button", { name: "Costo 3 su 5" });
    const quattro = page.getByRole("button", { name: "Costo 4 su 5" });
    await expect(tre).toHaveAttribute("aria-pressed", "true");
    await expect(tre).toHaveCSS("color", "rgb(22, 40, 31)");
    await expect(quattro).toHaveCSS("color", "rgb(179, 188, 181)");
    const box = await tre.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(40);
    expect(box!.width).toBeGreaterThanOrEqual(40);

    // e sulla scheda del ricettario
    await page.getByRole("navigation").getByRole("link", { name: "Ricette", exact: true }).click();
    const scheda = page.locator(`a[href="${indirizzo}"]`);
    const sullaScheda = scheda.getByRole("img", { name: "Costo 3 su 5" });
    await expect(sullaScheda).toBeVisible();
    await expect(sullaScheda.locator("[data-cost-step='3']")).toHaveCSS("color", "rgb(22, 40, 31)");
    await expect(sullaScheda.locator("[data-cost-step='4']")).toHaveCSS("color", "rgb(179, 188, 181)");
  } finally {
    // `expect.soft`: un `finally` che lancia nasconderebbe l'errore vero del `try`
    try {
      const tolto = await page.request.patch(`/api/v1/recipes/${ricettaId}`, { data: { cost: null } });
      expect.soft(tolto.ok(), `pulizia: il costo della ricetta ${ricettaId} è rimasto`).toBe(true);
    } catch (guasto) {
      expect.soft(false, `pulizia: non sono riuscito a togliere il costo (${guasto})`).toBe(true);
    }
  }
});

test("il gradino scelto della scala si distingue, e si legge", async ({ page }) => {
  await page.getByRole("link", { name: "Ricette", exact: true }).click();

  const tutte = page.getByRole("radio", { name: "Tutto il ricettario." });
  const uno = page.getByRole("radio", { name: "Al massimo 1 ingrediente da comprare." });
  await expect(tutte).toBeChecked();

  // il radio è `sr-only`: la pastiglia che si vede è lo `span` dentro la sua label,
  // come per la X del filtro qui sopra si parte dal controllo e si sale
  const pastigliaDi = (radio: Locator) => page.locator("label").filter({ has: radio }).locator("span");

  // --color-card: #ffffff. «+1» non è scelto: ha il fondo bianco del `secondary`
  await expect(pastigliaDi(uno)).toHaveCSS("background-color", "rgb(255, 255, 255)");

  // si tocca la pastiglia, non il radio: `sr-only` lo riduce a un quadratino di un
  // pixel sotto la sua label, e un click diretto lo intercetta la label (o, dopo lo
  // scorrimento, l'intestazione sticky). È anche il gesto vero — in corsia si tocca
  // quel che si vede — e che il radio risulti scelto prova pure che la label è legata
  await pastigliaDi(uno).click();
  await expect(uno).toBeChecked();

  // Se il gradino scelto non cambiasse fondo, la scala direbbe cinque volte la
  // stessa cosa e nessun test in jsdom se ne accorgerebbe: questa asserzione e
  // quella sotto, insieme, dicono che i due gradini differiscono. Letto dal token e
  // non ricopiato qui, per lo stesso motivo di `tokenDelTema` più sotto: se il verde
  // cambia in index.css, questo controllo segue senza restare indietro.
  await expect(pastigliaDi(uno)).toHaveCSS("background-color", tokenDelTema("brand"));
  await expect(pastigliaDi(tutte)).toHaveCSS("background-color", "rgb(255, 255, 255)");

  // Il contrasto lo misura il browser: i due colori della pastiglia scelta si leggono
  // da `getComputedStyle`, il rapporto è la formula WCAG qui in chiaro. Le due letture
  // passano da `page.evaluate` con un'espressione — e non da `locator.evaluate` con
  // una funzione — per il motivo detto sull'intestazione qui sopra: questo file lo
  // compila tsconfig.node.json, che non include la libreria DOM, e `getComputedStyle`
  // scritto in una funzione non compilerebbe. Nella forma a stringa Playwright valuta
  // l'espressione e basta (non la chiama, quindi non c'è elemento da ricevere): lo
  // span si ritrova in CSS, partendo sempre dal controllo — `input[aria-label=…] + span`
  // è la stessa risalita del `filter({ has })`, scritta in un selettore.
  const ARIA = "Al massimo 1 ingrediente da comprare.";
  const coloreDella = (proprieta: string) =>
    page.evaluate<string>(
      `getComputedStyle(document.querySelector('input[aria-label="${ARIA}"] + span')).${proprieta}`
    );
  const luminanza = (colore: string) => {
    const [r, g, b] = colore.match(/\d+(\.\d+)?/g)!.slice(0, 3).map(Number);
    const canale = (v: number) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * canale(r) + 0.7152 * canale(g) + 0.0722 * canale(b);
  };

  // questa app si legge in corsia alla luce del giorno: bianco su verde sta sopra 4.5:1
  const a = luminanza(await coloreDella("color"));
  const b = luminanza(await coloreDella("backgroundColor"));
  const rapporto = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  expect(rapporto).toBeGreaterThanOrEqual(4.5);
});

/** Un token del blocco `@theme` di `src/index.css`, come `rgb(r, g, b)`.
 *
 * Letto dal file e non ricopiato qui: se il colore cambia in `index.css`, il controllo
 * del contrasto qui sotto misura il colore nuovo e lo confronta con il nuovo valore del
 * token — non con un esadecimale rimasto indietro in un test. */
function tokenDelTema(nome: string): string {
  const css = readFileSync(fileURLToPath(new URL("../src/index.css", import.meta.url)), "utf8");
  const tema = css.match(/@theme\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";
  const esadecimale = tema.match(new RegExp(`--color-${nome}:\\s*#([0-9a-fA-F]{6})\\s*;`))?.[1];
  expect(esadecimale, `--color-${nome} non è nel blocco @theme di index.css`).toBeDefined();
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(esadecimale!.slice(i, i + 2), 16));
  return `rgb(${r}, ${g}, ${b})`;
}

/** Lo stesso token, dal blocco `@media (prefers-color-scheme: dark)` di `index.css`. */
function tokenDelTemaScuro(nome: string): string {
  const css = readFileSync(fileURLToPath(new URL("../src/index.css", import.meta.url)), "utf8");
  const scuro = css.match(/@media \(prefers-color-scheme: dark\)\s*\{\s*:root\s*\{([\s\S]*?)\}\s*\}/)?.[1] ?? "";
  const esadecimale = scuro.match(new RegExp(`--color-${nome}:\\s*#([0-9a-fA-F]{6})\\s*;`))?.[1];
  expect(esadecimale, `--color-${nome} non è nel blocco scuro di index.css`).toBeDefined();
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(esadecimale!.slice(i, i + 2), 16));
  return `rgb(${r}, ${g}, ${b})`;
}

/** Ogni testo visibile della pagina, col suo contrasto contro il primo fondo dipinto
 * dietro di lui. Salta ciò che è nascosto, il testo sotto un'opacità minore di 1 (gli
 * elementi velati: dal 2026-10-13 nessun controllo spento usa più l'opacità, e
 * `src/disabledLook.test.ts` lo tiene) e il testo dentro un
 * `aria-hidden`. I pulsanti spenti si misurano come ogni altro testo: WCAG li esenta, la
 * regola di casa no, e dal tema scuro (bozza del 2026-10-06, decisione 6) hanno un colore
 * pieno — lasciarli fuori vorrebbe dire che il prossimo `opacity` torna senza che nessuno
 * lo veda. Torna solo i casi sotto 4,5:1, descritti.
 *
 * Gira da `body` e non da `page.evaluate`, per il motivo di `contrastoAVideo` più
 * sotto: questo file non ha la libreria DOM, e `document` o `getComputedStyle` come
 * globali non compilerebbero. Passando dal documento dell'elemento sì. */
async function testiIlleggibili(page: Page): Promise<string[]> {
  return page.locator("body").evaluate((body) => {
    const doc = body.ownerDocument;
    const view = doc.defaultView;
    const canali = (c: string) => (c.match(/[\d.]+/g) ?? []).map(Number);
    const lum = (c: string) => {
      const [r, g, b] = canali(c).map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const cattivi: string[] = [];
    // 4 è NodeFilter.SHOW_TEXT: la costante sta nella libreria DOM, che qui non c'è
    const walker = doc.createTreeWalker(body, 4);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const testo = n.textContent?.trim();
      const el = n.parentElement;
      if (!testo || !el) continue;
      if (el.closest("[aria-hidden=true], .sr-only")) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      let fondo: string | null = null;
      let opacita = 1;
      for (let nodo = el; nodo; nodo = nodo.parentElement) {
        const s = view.getComputedStyle(nodo);
        opacita *= Number(s.opacity);
        if (fondo === null && (canali(s.backgroundColor)[3] ?? 1) > 0) fondo = s.backgroundColor;
      }
      if (opacita < 1) continue;
      const colore = view.getComputedStyle(el).color;
      // i numeri si estraggono come canali rgb: un `oklab(… / 0.6)` o un `color-mix()`
      // darebbe un rapporto inventato, quindi si dice che non si sa misurare
      if (!/^rgba?\(/.test(colore) || (fondo !== null && !/^rgba?\(/.test(fondo))) {
        cattivi.push(`«${testo.slice(0, 40)}» colore che lo scanner non sa leggere: ${colore} su ${fondo}`);
        continue;
      }
      const a = lum(colore);
      const b = lum(fondo ?? "rgb(255, 255, 255)");
      const rapporto = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      if (rapporto < 4.5) cattivi.push(`«${testo.slice(0, 40)}» ${rapporto.toFixed(2)}:1 su ${fondo}`);
    }
    return cattivi;
  });
}

/** Il contrasto di un testo com'è a video, misurato dal browser.
 *
 * Colore del testo e fondo si leggono da `getComputedStyle`; il fondo è quello del primo
 * antenato che ne dipinge uno — un `<p>` sulla pagina è trasparente, e dietro di lui c'è
 * il `body` — e il rapporto WCAG si calcola dentro la pagina. Torna anche la dimensione
 * del carattere e l'opacità composta degli antenati: un'opacità sotto 1 schiarirebbe il
 * testo a video senza che il colore calcolato lo dica, e il rapporto mentirebbe.
 *
 * `el` è `any`: questo file lo compila tsconfig.node.json, senza la libreria DOM, quindi
 * `getComputedStyle` come globale non compilerebbe. Passando dalla finestra
 * dell'elemento sì — e la funzione si serializza e gira nel browser comunque. */
async function contrastoAVideo(testo: Locator) {
  return testo.evaluate((el) => {
    const view = el.ownerDocument.defaultView;
    const canali = (colore: string) => (colore.match(/[\d.]+/g) ?? []).map(Number);
    const luminanza = (colore: string) => {
      const [r, g, b] = canali(colore).map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };

    let fondo: string | null = null;
    let opacita = 1;
    for (let nodo = el; nodo; nodo = nodo.parentElement) {
      const stile = view.getComputedStyle(nodo);
      opacita *= Number(stile.opacity);
      const alfa = canali(stile.backgroundColor)[3] ?? 1;
      if (fondo === null && alfa > 0) fondo = stile.backgroundColor;
    }

    const stile = view.getComputedStyle(el);
    const a = luminanza(stile.color);
    const b = luminanza(fondo ?? "rgb(255, 255, 255)");
    return {
      colore: stile.color as string,
      fondo: fondo as string | null,
      dimensione: stile.fontSize as string,
      opacita,
      rapporto: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
    };
  });
}

async function controllaContrasto(testo: Locator, token: string) {
  await expect(testo).toBeVisible();
  const misura = await contrastoAVideo(testo);
  test.info().annotations.push({
    type: "contrasto",
    description: `--color-${token} su ${misura.fondo}: ${misura.rapporto.toFixed(2)}:1`,
  });
  // è davvero il token, sul fondo della pagina, in `text-xs`, senza veli: altrimenti il
  // numero qui sotto sarebbe vero di un altro testo, non di quello che si voleva provare
  expect(misura.colore).toBe(tokenDelTema(token));
  expect(misura.fondo).toBe(tokenDelTema("page"));
  expect(misura.dimensione).toBe("12px");
  expect(misura.opacita).toBe(1);
  // AA per il testo piccolo: 12px non è «testo grande», quindi la soglia è 4.5 e non 3
  expect(misura.rapporto, `--color-${token} su --color-page`).toBeGreaterThanOrEqual(4.5);
}

/** Il contrasto WCAG 1.4.11 di un segno non testuale — qui, la barretta di una tacca
 * della dispensa — contro il fondo del primo antenato non trasparente: la stessa
 * risalita di `contrastoAVideo`, letta sul `backgroundColor` del segno invece che sul
 * `color` di un testo. La soglia per un segno è 3:1, non 4,5:1: non c'è niente da
 * leggere, solo da distinguere dal fondo. */
async function contrastoSegno(segno: Locator) {
  return segno.evaluate((el) => {
    const view = el.ownerDocument.defaultView;
    const canali = (colore: string) => (colore.match(/[\d.]+/g) ?? []).map(Number);
    const luminanza = (colore: string) => {
      const [r, g, b] = canali(colore).map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };

    const proprio = view.getComputedStyle(el).backgroundColor;
    let fondo: string | null = null;
    for (let nodo = el.parentElement; nodo; nodo = nodo.parentElement) {
      const stile = view.getComputedStyle(nodo);
      const alfa = canali(stile.backgroundColor)[3] ?? 1;
      if (alfa > 0) {
        fondo = stile.backgroundColor;
        break;
      }
    }

    const a = luminanza(proprio);
    const b = luminanza(fondo ?? "rgb(255, 255, 255)");
    return {
      colore: proprio as string,
      fondo: fondo as string | null,
      rapporto: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
    };
  });
}

/** Il TOP del TESTO dentro un elemento, non del suo box: un `<button>` nativo centra
 * il contenuto in verticale, quindi il bounding box del pulsante parte più in alto
 * del testo che contiene — misurarlo direbbe che due righe sono allineate quando non
 * lo sono. Un `Range` sul primo nodo di testo prende il rettangolo del testo stesso,
 * indipendente dal centraggio o dal padding del contenitore. */
async function cimaDelTesto(elemento: Locator): Promise<number> {
  const cima = await elemento.evaluate((el) => {
    const nodo = [...el.childNodes].find(
      (figlio) => figlio.nodeType === 3 && figlio.textContent?.trim()
    );
    if (!nodo) return null;
    const range = el.ownerDocument.createRange();
    range.selectNodeContents(nodo);
    const rects = range.getClientRects();
    return rects.length ? rects[0].top : null;
  });
  expect(cima, "nessun nodo di testo diretto nell'elemento").not.toBeNull();
  return cima!;
}

// Parte IX, a. `index.css` *afferma* che `ink-faint` è il più chiaro che regge 4.5:1 sul
// fondo della pagina, e `low` ci sta sopra di un soffio: misurati qui il 2026-09-28,
// 4.67:1 e 4.59:1, cioè un 4% e un 2% di margine (la stima a mano di `ink-faint` diceva
// 4.58:1, ed era sbagliata). Qui lo misura il browser, sui testi veri che li usano
// in `text-xs` direttamente sul grigio della pagina — il caso peggiore, perché su una
// scheda bianca lo stesso colore rende di più.
test("il testo più chiaro dell'app regge 4.5:1 sul fondo della pagina, misurato a video", async ({
  page,
}) => {
  // `ink-faint`: la didascalia sotto la scala «quanto posso comprare» del ricettario, che
  // c'è sempre, anche a ricettario vuoto
  await page.getByRole("link", { name: "Ricette", exact: true }).click();
  await controllaContrasto(page.getByText("Tutto il ricettario.", { exact: true }), "ink-faint");

  // `low` in `text-xs` sul fondo della pagina sta in un posto solo: la bozza AI, sotto
  // un aggancio da confermare. La bozza la scrive il modello, che qui non si chiama:
  // la risposta di `POST /recipes/ai-draft` la dà `page.route`, e lo schermo, il
  // componente e il CSS sono quelli veri. L'ingrediente agganciato è uno vero del seme.
  const pomodoro = (
    (await (await page.request.get("/api/v1/ingredients/search?q=pomodoro")).json()) as {
      id: string;
      name: string;
    }[]
  ).find((voce) => voce.name === "pomodoro");
  expect(pomodoro, "«pomodoro» non è nel seme").toBeDefined();
  let bozzeServite = 0;
  await page.route("**/api/v1/recipes/ai-draft", (route) => {
    bozzeServite += 1;
    return route.fulfill({
      // `satisfies`: se la forma della bozza cambia nel frontend, lo stub non compila più
      // invece di restare indietro in silenzio
      json: {
        title: "Sugo di prova",
        description: null,
        instructions: "Scalda e servi.",
        servings: 2,
        cost: null,
        ingredients: [
          {
            raw_name: "Pomodori pelati",
            role: "primary",
            quantity_text: "400 g",
            ingredient_id: pomodoro!.id,
            matched_name: "pomodoro",
            confident: false,
            proposed_category: null,
          },
        ],
      } satisfies RecipeDraft,
    });
  });
  await page.goto("/ricette/nuova-ai");
  await page.getByLabel("Cosa vuoi cucinare").fill("un sugo");
  await page.getByRole("button", { name: "Proponi", exact: true }).click();
  await controllaContrasto(page.getByText(/^Parte escluso, perché l'aggancio/), "low");
  // la risposta l'ha data lo stub, non il modello: nessuna chiamata al modello
  expect(bozzeServite).toBe(1);
});

test("il campo data si vede, e la pastiglia della scadenza porta il suo colore", async ({
  page,
}) => {
  // La regola di base che veste i campi è una lista di esclusioni per selettore, e
  // `date` in quella lista non compare — quindi il campo *dovrebbe* essere vestito
  // come gli altri. È già successo il contrario con `input[type="text"]`: campi
  // trasparenti su fondo grigio mentre 157 test in jsdom passavano. Tailwind genera
  // il CSS alla costruzione e jsdom non lo calcola: questo è l'unico posto da cui
  // si vede.
  await page.getByRole("link", { name: "Dispensa" }).click();

  // stessa cautela del test sulle tacche: una voce che nessun altro file nomina
  // («cipolla» è già di quel test, «pomodoro» di cooking.spec.ts), e archiviata in
  // fondo, perché la dispensa è stato condiviso e il database vive quanto lo stack.
  // L'aggiunta passa dalla barra in cima, come nel test sulle tacche.
  await page.getByLabel("Cerca o aggiungi in dispensa").fill("carot");
  await page.getByRole("button", { name: "Aggiungi in dispensa" }).click();
  await page.getByRole("option", { name: /^Carota\b/ }).click();
  // la scheda di conferma dell'ingresso diretto (S3): un tocco in più
  await page.getByRole("button", { name: "Metti in dispensa", exact: true }).click();

  const riga = page.locator("li", { hasText: "carota" });

  // Il «+ scadenza» è scritto in piccolo di proposito, ma è un pulsante come gli
  // altri e si tocca col pollice in corsia: 12px di testo fanno un riquadro alto
  // 16px, e un bersaglio così si manca o si prende il vicino. Il padding lo porta
  // a 44px senza toccare il disegno, e questa è l'unica misura che lo verifica —
  // jsdom non calcola il CSS, quindi nessun test in memoria vede la differenza fra
  // prima e dopo. Misurato prima di aprire il campo: è l'unico momento in cui il
  // pulsante è a video.
  const aggiungiScadenza = riga.getByRole("button", { name: /scadenza/i });
  const boxTasto = await aggiungiScadenza.boundingBox();
  expect(boxTasto!.height).toBeGreaterThanOrEqual(40);

  await aggiungiScadenza.click();

  const campo = riga.getByLabel(/scadenza/i);
  await expect(campo).toBeVisible();
  // bianco sul fondo grigio, non trasparente: è il difetto che questo file esiste
  // per prendere
  await expect(campo).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(campo).toHaveCSS("border-top-width", "1px");
  // sotto i 16px iOS ingrandisce la pagina da solo quando il campo prende fuoco
  await expect(campo).toHaveCSS("font-size", "16px");

  // fra tre giorni: dentro la soglia, quindi il server deve rispondere «soon» e la
  // pastiglia prendere il token nuovo. La data si calcola qui e non si scrive a
  // mano, o il test scadrebbe da solo. Nel giorno di Roma, come il server (giornoDiRoma.ts).
  const fraTreGiorni = giornoDiRoma(3);
  //
  // Il `blur()` dopo il `fill()` non è cerimonia: la riga scrive all'uscita dal
  // campo, non a ogni battuta, perché un `input[type="date"]` fa scattare `change`
  // a ogni segmento toccato e legarci la scrittura salvava l'anno 0002 mentre si
  // batteva il 2027. Il `fill()` di Playwright scrive il valore in un colpo solo:
  // è esattamente il gesto che quel difetto non toccava, ed è la ragione per cui
  // questo file non l'aveva visto. Che la data arrivi al server lo prova la
  // pastiglia qui sotto, che esiste solo se `item.expires_on` è tornato valorizzato
  // dalla GET successiva — cioè prova anche che il `blur` scrive davvero.
  await campo.fill(fraTreGiorni);
  await campo.blur();

  // --color-expiry: #5b45a8. Se il token non arrivasse, la pastiglia resterebbe
  // del colore ereditato e direbbe quanto una scritta qualsiasi. Questo valore e
  // quello in index.css sono gli unici due posti dove il colore compare: se
  // l'occhio allo Step 3 lo fa cambiare, cambiano insieme.
  //
  // Rilievo di revisione: fra tre giorni `expiryText` scrive «scade tra 3 gg», non
  // «Scade il …» (quella forma è per una data «soon» a un giorno o meno, o per una
  // già passata) — misurato qui il 2026-09-28. Il testo minuscolo copre tutti i rami
  // «soon» (oggi, domani, fra N giorni): è quello che questo controllo vuole, il
  // colore del token, non la parola esatta.
  const pastiglia = riga.getByText(/^scade /);
  await expect(pastiglia).toHaveCSS("color", "rgb(91, 69, 168)");

  // La pastiglia è anche un pulsante: toccarla riapre il campo, ed è l'unica strada
  // per correggere una data battuta male (spec §6). Il disegno è la pastiglia, alta
  // 24px; il bersaglio dev'essere quello di tutti gli altri, come il «+ scadenza»
  // che stava qui un momento fa — due controlli affiancati, uno da 44px e uno da 24,
  // sarebbero mezza correzione. Anche questa misura la può fare solo un browser.
  // Il nome accessibile porta il prefisso «Scadenza di <label>: », non la sola
  // parola della pastiglia (stesso rilievo di revisione qui sopra).
  const correggi = riga.getByRole("button", { name: /^Scadenza di carota: scade/ });
  const boxPastiglia = await correggi.boundingBox();
  expect(boxPastiglia!.height).toBeGreaterThanOrEqual(40);

  // Dalla tastiera il fuoco torna al pulsante, e resta lì anche dopo il salvataggio.
  // Invio con una data cambiata manda la PATCH, la riga si spegne finché la risposta
  // non torna, e un pulsante `disabled` perde il fuoco senza nemmeno un blur: finiva
  // sul `body`. jsdom non toglie il fuoco a un pulsante disabilitato, quindi lo vede
  // solo un browser, e solo con una scrittura vera.
  const fraCinqueGiorni = giornoDiRoma(5);
  await correggi.click();
  const salvata = page.waitForResponse(
    (risposta) => risposta.request().method() === "PATCH" && risposta.url().includes("/pantry/")
  );
  await campo.fill(fraCinqueGiorni);
  await campo.press("Enter");
  await salvata;
  const scadenzaNuova = riga.getByRole("button", { name: /^Scadenza di carota: scade tra 5 gg/ });
  await expect(scadenzaNuova).toBeVisible();
  await expect(scadenzaNuova).toBeFocused();

  // Esc chiude senza scrivere: la data resta quella di prima e il fuoco torna lì
  await scadenzaNuova.click();
  await campo.fill(fraTreGiorni);
  await campo.press("Escape");
  // l'`input` e non `campo`: `getByLabel` prende anche l'`aria-label` del pulsante,
  // che comincia con «Scadenza di carota», e il conto sarebbe 1 a campo chiuso
  await expect(riga.locator('input[type="date"]')).toHaveCount(0);
  await expect(scadenzaNuova).toBeFocused();

  // la pulizia, come fa il test sulle tacche: senza, la dispensa cresce di una
  // riga a ogni esecuzione su uno stack riusato
  await riga.getByRole("button", { name: "Togli carota dalla dispensa" }).click();
  await expect(page.getByText("Tolto dalla dispensa: carota")).toBeVisible();
});

test("a 375px nessuna schermata scorre di lato, e in lista si spunta toccando il nome", async ({
  page,
}) => {
  // S16: a 375px una voce con la nota del rientro allargava la pagina a 394px, e
  // la X di quella voce restava mezza fuori dallo schermo. `scrollWidth` lo calcola
  // il browser dal CSS che Tailwind ha costruito: jsdom non lo vede, quindi questo
  // è l'unico posto da cui si misura. Il controllo gira su ogni schermata
  // principale, non solo sulla lista: una riga che non si stringe è un difetto che
  // si può riscrivere ovunque.
  //
  // La nota esiste solo su una voce rientrata dalla cottura, quindi il test la
  // produce col gesto vero, come `cooking.spec.ts`: il mascarpone entra in
  // dispensa con l'ingresso diretto, il tiramisù lo finisce, e torna in lista.
  // Ingrediente e ricetta non li nomina nessun altro file, e in fondo si tolgono
  // voce di lista e voce di dispensa: questo file non lascia niente dietro di sé.
  await page.getByRole("link", { name: "Dispensa" }).click();
  await page.getByLabel("Cerca o aggiungi in dispensa").fill("mascarp");
  await page.getByRole("button", { name: "Aggiungi in dispensa" }).click();
  await page.getByRole("option", { name: /^Mascarpone\b/ }).click();
  // la scheda di conferma dell'ingresso diretto (S3): un tocco in più
  await page.getByRole("button", { name: "Metti in dispensa", exact: true }).click();
  await expect(page.locator("li", { hasText: "mascarpone" })).toBeVisible();

  await page.getByRole("link", { name: "Ricette", exact: true }).click();
  await page.getByRole("link", { name: /Tiramisù/ }).first().click();
  const ricetta = new URL(page.url()).pathname;
  await page.getByRole("button", { name: "Cucina", exact: true }).click();
  await page
    .getByRole("radiogroup", { name: /mascarpone/i })
    .getByRole("radio", { name: "Finito", exact: true })
    .click();
  await expect(page.getByRole("checkbox", { name: /Rimetti in lista/ })).toBeChecked();
  await page.getByRole("button", { name: "Ho cucinato", exact: true }).click();
  // per il testo, come in `cooking.spec.ts`: l'avviso unico tiene sempre la sua regione
  await expect(page.getByRole("status").filter({ hasText: /^Segnato\./ })).toHaveText(
    "Segnato. Una cosa è tornata in lista della spesa."
  );

  await page.setViewportSize({ width: 375, height: 812 });

  // stringhe e non funzioni, per il motivo detto sul test dell'intestazione
  const nonScorreDiLato = async (schermata: string) => {
    await page.waitForLoadState("networkidle");
    const scrollWidth = await page.evaluate<number>("document.documentElement.scrollWidth");
    const clientWidth = await page.evaluate<number>("document.documentElement.clientWidth");
    expect(scrollWidth, `${schermata} scorre di lato`).toBeLessThanOrEqual(clientWidth);
  };

  await page.goto("/lista");
  const voce = page.getByRole("checkbox", { name: "mascarpone" });
  await expect(voce).toBeVisible();
  // la nota di QUESTA voce: `cooking.spec.ts` lascia in lista il suo pomodoro,
  // rientrato con la stessa nota
  const etichetta = page.locator("label").filter({ has: voce });
  await expect(etichetta.getByText("rientrata perché finita cucinando")).toBeVisible();
  // una prova a occhio per chi rivede: la cartella è quella dei risultati di
  // Playwright, che git ignora
  await page.screenshot({ path: test.info().outputPath("lista-375.png"), fullPage: true });
  await nonScorreDiLato("/lista");

  // S17: il bersaglio della spunta è la label intorno a casella, nome e nota, e il
  // pollice la prende solo se è alta almeno 44px. La X resta fuori: dentro, un
  // tocco per togliere una voce la spunterebbe anche
  await expect(etichetta).toContainText("Mascarpone");
  await expect(etichetta.getByRole("button")).toHaveCount(0);
  const box = await etichetta.boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(44);

  await page.goto("/sistema");
  await nonScorreDiLato("/sistema");
  await page.goto("/dispensa");
  await expect(page.getByRole("heading", { name: "Dispensa" })).toBeVisible();
  await nonScorreDiLato("/dispensa");
  await page.goto("/ricette");
  await expect(page.getByRole("link", { name: /Tiramisù/ }).first()).toBeVisible();
  await nonScorreDiLato("/ricette");
  await page.goto(ricetta);
  await expect(page.getByRole("button", { name: "Cucina", exact: true })).toBeVisible();
  await nonScorreDiLato("il dettaglio di una ricetta");

  // la pulizia: la voce rientrata esce dalla lista, e quella finita dalla dispensa
  await page.goto("/lista");
  await page.getByRole("button", { name: "Togli mascarpone dalla lista" }).click();
  await expect(page.getByRole("checkbox", { name: "mascarpone" })).toHaveCount(0);
  await page.goto("/dispensa");
  await page.getByRole("button", { name: "Togli mascarpone dalla dispensa" }).click();
  await expect(page.getByText("Tolto dalla dispensa: mascarpone")).toBeVisible();
});

// T3, Consegna 0: il tema scuro. `theme.test.ts` fa l'aritmetica sui valori scritti in
// `index.css`; qui si misura quel che arriva a video, su ogni testo di ogni luogo che il
// seme `--con-ricette` raggiunge. Una coppia che nessuno ha messo in PAIRS — un
// `text-brand` finito su `bg-low-tint` — l'aritmetica non la vede; il browser sì.
//
// Cosa lo scanner (`testiIlleggibili`) misura e cosa no, detto esatto: prende il colore
// calcolato del testo e quello del primo antenato con un fondo non trasparente, e ne fa
// il rapporto WCAG. Salta il testo sotto un antenato con `opacity` minore di 1
// (gli elementi velati), dentro `aria-hidden` o
// `.sr-only`; i pulsanti spenti li misura.
// Non misura segnaposto e valori dei campi (non sono nodi di testo), né il testo sopra
// un'immagine o un gradiente, che confronta col primo fondo pieno. Legge i colori come
// `rgb()`/`rgba()`: un colore con l'alfa di Tailwind 4 (`text-ink/60`) si calcola in
// `oklab(… / 0.6)`, che non saprebbe leggere, e per questo lo segnala invece di
// misurarlo male. Oggi in `src/` nessun testo porta un'opacità.
const SCHERMATE = [
  "/lista",
  "/sistema",
  "/dispensa",
  "/ricette",
  "/ricette/nuova-ai",
  "/ricette/importa",
  "/pasti",
  "/pasti/pianifica",
  "/anagrafica",
  "/anagrafica/sostituti",
  "/utensili",
  "/attivita",
  "/attivita/collega",
  "/spese-ai",
  "/non-esiste",
];

// scritto a mano: questo file non ha la libreria DOM (vedi `testiIlleggibili`)
type Animazione = { effect: { getTiming: () => { iterations?: number } } | null; finished: Promise<unknown> };

/** Aspetta che le transizioni in corso finiscano, prima di una misura del contrasto.
 * `transition-colors` sposta il colore in 150 ms: misurato appena dopo un tocco, o
 * appena cambiato il tema, un pulsante sta a metà fra il fondo di prima e quello di
 * dopo, e il rapporto è di un colore che nessuno vede fermo (è successo: «Finito» a
 * 3,15:1 su un rosso a metà strada). Le animazioni infinite (una rotella che gira) non
 * finirebbero mai, e restano fuori. Una sola, per `perOgniLuogo` e per le prove che
 * misurano uno stato che solo loro aprono. */
async function fermo(page: Page) {
  await page.locator("body").evaluate((body) =>
    Promise.all(
      body.ownerDocument
        .getAnimations()
        .filter((a: Animazione) => a.effect?.getTiming().iterations !== Infinity)
        .map((a: Animazione) => a.finished.catch(() => undefined))
    )
  );
}

/** Passa da ogni luogo misurato e chiama `misura` su ciascuno, già caricato.
 *
 * Prima le schermate che si aprono da un indirizzo fisso. Poi quelle che hanno bisogno
 * di un id, raggiunte toccando come fa chi usa l'app: il dettaglio della prima ricetta,
 * il foglio della cottura aperto, la modifica della ricetta, la scheda di un ingrediente
 * e quella di un prodotto dall'anagrafica. Il seme non ha prodotti e non popola la
 * dispensa, e senza una confezione il foglio della cottura non mostra le sue tacche (né
 * quella rossa di «Finito»), né l'ingrediente elenca un
 * prodotto da aprire: così prodotto e confezione si creano con `page.request`, sotto il
 * primo ingrediente della ricetta, e si tolgono nel `finally`. Nella cottura si sceglie
 * «Finito» e poi «Annulla»: niente si registra. Per ultimi il ☰ aperto e l'accesso, che
 * butta via i cookie e quindi viene dopo la pulizia. */
async function perOgniLuogo(page: Page, misura: (luogo: string) => Promise<void>) {
  // prima di ogni misura, le transizioni in corso finiscono: vedi `fermo`
  const misuraFermo = async (luogo: string) => {
    await fermo(page);
    await misura(luogo);
  };

  // «/dispensa» è fra le SCHERMATE, e il seme non la popola: misurata vuota non
  // mostra né una tacca né la ✕ né il pulsante «+ scadenza», e lo scanner del
  // contrasto e quello dei nomi dei pulsanti non li vedrebbero mai. Una voce
  // feriale, creata e tolta qui perché serve solo a questo giro e non a un test
  // suo. «Farina» la usa anche il passo 7 della prova di «Sistema la spesa a 375px»,
  // ma solo per abbinarci una voce della lista: non crea righe in dispensa, e le due
  // prove non si pestano i piedi.
  const trovate = (await (
    await page.request.get("/api/v1/ingredients/search?q=farina")
  ).json()) as { id: string; name: string }[];
  const farina = trovate.find((voce) => voce.name === "farina");
  expect(farina, "«farina» non è nel seme").toBeDefined();
  const riempimento = await page.request.post("/api/v1/pantry", {
    data: { ingredient_id: farina!.id },
  });
  expect(riempimento.ok()).toBe(true);
  const riempimentoId = ((await riempimento.json()) as { id: string }).id;

  try {
    for (const indirizzo of SCHERMATE) {
      await page.goto(indirizzo);
      await page.waitForLoadState("networkidle");
      // la schermata vera, non l'accesso: vedi il `beforeEach` del tema qui sotto
      await expect(page.getByLabel("Password", { exact: true })).toHaveCount(0);
      await misuraFermo(indirizzo);
    }
  } finally {
    // prima che i cookie spariscano (in fondo a questa funzione, per la schermata
    // d'accesso): dopo, una PATCH autenticata non arriverebbe da nessuna parte e la
    // voce resterebbe, crescendo la dispensa a ogni esecuzione su uno stack riusato.
    // `expect.soft` e non un'asserzione: un `finally` che lancia nasconderebbe l'errore
    // vero del `try`, ma la prova risulta comunque fallita, così una voce rimasta non
    // passa per un successo silenzioso (come la pulizia della barra della lista, in
    // fondo al file)
    try {
      const risposta = await page.request.patch(`/api/v1/pantry/${riempimentoId}`, {
        data: { archived: true },
      });
      expect.soft(risposta.ok(), `pulizia: la voce ${riempimentoId} non si è archiviata`).toBe(true);
    } catch (guasto) {
      expect
        .soft(false, `pulizia: non sono riuscito ad archiviare la voce ${riempimentoId} (${guasto})`)
        .toBe(true);
    }
  }

  // il dettaglio: la prima scheda del ricettario. Una scheda è un link dentro una voce
  // della lista (RecipeRow), senza titoli `h2`/`h3`
  await page.goto("/ricette");
  await page.getByRole("listitem").getByRole("link").first().click();
  await expect(page.getByRole("button", { name: "Cucina", exact: true })).toBeVisible();
  const ricettaId = new URL(page.url()).pathname.split("/").pop()!;
  const ricetta = (await (await page.request.get(`/api/v1/recipes/${ricettaId}`)).json()) as {
    ingredients: { ingredient_id: string }[];
  };
  const ingredienteId = ricetta.ingredients[0].ingredient_id;

  const nome = `Prodotto e2e ${Date.now()}`;
  const creato = await page.request.post("/api/v1/products", {
    // marca e codice a barre anche, per misurare le righe che li mostrano; il codice è
    // unico nel catalogo e qui cambia a ogni esecuzione
    data: { ingredient_id: ingredienteId, name: nome, brand: "Marca e2e", barcode: String(Date.now()) },
  });
  expect(creato.ok()).toBe(true);
  const prodottoId = ((await creato.json()) as { id: string }).id;
  let voceId: string | undefined;
  try {
    const inDispensa = await page.request.post("/api/v1/pantry", {
      data: { ingredient_id: ingredienteId, product_id: prodottoId, note: "nota e2e" },
    });
    expect(inDispensa.ok()).toBe(true);
    voceId = ((await inDispensa.json()) as { id: string }).id;

    // di nuovo il dettaglio, ora che la dispensa ha qualcosa per questa ricetta
    await page.reload();
    await expect(page.getByRole("button", { name: "Cucina", exact: true })).toBeVisible();
    await page.waitForLoadState("networkidle");
    await misuraFermo("dettaglio");

    await page.getByRole("button", { name: "Cucina", exact: true }).click();
    const finito = page.getByRole("radio", { name: "Finito", exact: true }).first();
    await finito.click();
    await expect(finito).toHaveAttribute("aria-checked", "true");
    await misuraFermo("cottura, con «Finito» scelto");
    await page.getByRole("button", { name: "Annulla", exact: true }).click();

    await page.getByRole("link", { name: "Modifica", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Modifica la ricetta" })).toBeVisible();
    await page.waitForLoadState("networkidle");
    await misuraFermo("modifica della ricetta");

    // dall'anagrafica, cercando il prodotto; dalla sua scheda, il suo ingrediente
    await page.goto("/anagrafica");
    await page.getByLabel("Cerca un ingrediente o un prodotto", { exact: true }).fill(nome);
    await page.getByRole("link", { name: new RegExp(nome) }).click();
    await expect(page.getByRole("heading", { name: nome })).toBeVisible();
    await page.waitForLoadState("networkidle");
    await misuraFermo("scheda del prodotto");

    await page.getByRole("main").locator(`a[href^="/anagrafica/ingrediente/${ingredienteId}"]`).click();
    await expect(page.getByRole("link", { name: new RegExp(nome) })).toBeVisible();
    await page.waitForLoadState("networkidle");
    await misuraFermo("scheda dell'ingrediente");
  } finally {
    // Un `finally` che lancia nasconderebbe l'errore vero del `try`: ogni passo resta un
    // `expect.soft`, che non lancia e non salta il passo dopo, ma segna la prova fallita
    // — una voce o un prodotto rimasti non passano per un successo silenzioso. Prima la
    // voce, poi il prodotto
    if (voceId) {
      try {
        const risposta = await page.request.patch(`/api/v1/pantry/${voceId}`, {
          data: { archived: true },
        });
        expect.soft(risposta.ok(), `pulizia: la voce ${voceId} non si è archiviata`).toBe(true);
      } catch (guasto) {
        expect
          .soft(false, `pulizia: non sono riuscito ad archiviare la voce ${voceId} (${guasto})`)
          .toBe(true);
      }
    }
    try {
      const risposta = await page.request.delete(`/api/v1/products/${prodottoId}`);
      expect.soft(risposta.ok(), `pulizia: il prodotto ${prodottoId} non si è eliminato`).toBe(true);
    } catch (guasto) {
      expect
        .soft(false, `pulizia: non sono riuscito a eliminare il prodotto ${prodottoId} (${guasto})`)
        .toBe(true);
    }
  }

  // il ☰ aperto: il pannello sta in un portale suo, con un fondo suo
  await page.goto("/lista");
  await page.getByRole("button", { name: "Apri il menu" }).click();
  await expect(page.getByRole("dialog", { name: "Menu" })).toBeVisible();
  await misuraFermo("☰");
  // e l'accesso, l'unica schermata che si vede da fuori: senza il cookie, il primo 401
  // la fa comparire
  await page.context().clearCookies();
  await page.goto("/");
  await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
  await misuraFermo("accesso");
}

for (const tema of ["light", "dark"] as const) {
  test.describe(`tema ${tema === "light" ? "chiaro" : "scuro"}`, () => {
    test.use({ colorScheme: tema });

    // Il `beforeEach` in cima al file preme «Entra» e non aspetta la risposta: un
    // `page.goto` subito dopo interrompe l'accesso, e ogni schermata qui sotto diventa
    // la schermata d'accesso — misurata a ogni giro, con un verde che non dice niente
    // delle altre. Si aspetta la barra delle schede, che c'è solo da dentro.
    test.beforeEach(async ({ page }) => {
      await expect(page.getByRole("link", { name: "Ricette", exact: true })).toBeVisible();
    });

    test("il fondo della pagina è il token del tema", async ({ page }) => {
      const atteso = tema === "light" ? tokenDelTema("page") : tokenDelTemaScuro("page");
      await expect(page.locator("body")).toHaveCSS("background-color", atteso);
    });

    test("in ogni luogo ogni testo sta sopra 4,5:1", async ({ page }) => {
      const tutti: string[] = [];
      await perOgniLuogo(page, async (luogo) => {
        tutti.push(...(await testiIlleggibili(page)).map((t) => `${luogo}: ${t}`));
      });
      expect(tutti).toEqual([]);
    });

    test("ogni pulsante ha un nome, anche quelli di sola icona", async ({ page }) => {
      const muti: string[] = [];
      await perOgniLuogo(page, async (luogo) => {
        // da `body`, per il motivo di `testiIlleggibili`
        const qui = await page.locator("body").evaluate((body) =>
          [...body.querySelectorAll("button")]
            .filter(
              (b) =>
                !(b.getAttribute("aria-label") || b.textContent?.trim() || b.getAttribute("aria-labelledby"))
            )
            .map((b) => b.outerHTML.slice(0, 80) as string)
        );
        muti.push(...qui.map((b) => `${luogo}: ${b}`));
      });
      expect(muti).toEqual([]);
    });
  });
}

test("il carattere è Inter, servito dall'app", async ({ page }) => {
  await page.waitForLoadState("networkidle");
  // `fonts.check` da solo non basta: torna vero anche per una famiglia che nessun
  // `@font-face` dichiara, perché «non c'è niente da caricare». Quindi prima si chiede
  // che la faccia di Inter esista nel documento e sia caricata davvero.
  const inter = await page.locator("body").evaluate((body) =>
    [...body.ownerDocument.fonts]
      .filter((f) => f.family.replace(/["']/g, "") === "Inter Variable")
      .map((f) => f.status as string)
  );
  expect(inter).toContain("loaded");
  expect(
    await page.locator("body").evaluate((body) => body.ownerDocument.fonts.check('16px "Inter Variable"') as boolean)
  ).toBe(true);
  await expect(page.locator("body")).toHaveCSS("font-family", /Inter Variable/);
});

// Inter è servito dall'app perché la PWA funzioni senza rete (spec T3 §2), e il test qui
// sopra non lo prova: con la rete il carattere arriva comunque. La prima stesura non lo
// metteva nel precaricamento, e nessun test lo vedeva. Qui si legge il `sw.js` che Nginx
// serve davvero; `vite.config.test.ts` prova gli schemi, questo il file costruito.
test("il service worker mette da parte Inter latino, e non gli altri alfabeti", async ({ page }) => {
  const risposta = await page.request.get("/sw.js");
  expect(risposta.ok()).toBe(true);
  const sw = await risposta.text();
  // il service worker vero, non l'index.html che Nginx dà per un indirizzo che non c'è
  expect(sw).toContain("precacheAndRoute");
  expect(sw).toMatch(/assets\/inter-latin-wght-normal-[\w-]+\.woff2/);
  expect(sw).toMatch(/assets\/inter-latin-ext-wght-normal-[\w-]+\.woff2/);
  expect(sw).not.toMatch(/inter-(cyrillic|greek|vietnamese)/);
});

// Il + di ActionBar (forma `square`). jsdom legge le classi ma non le calcola, e il
// difetto che questo prova stava proprio nel calcolo: `rounded-[10px]` accodato a un
// `rounded-full`, e nel CSS compilato vinceva il cerchio. ActionBar non sta ancora in
// nessuna schermata (le Consegne 1–6 la adottano), quindi il pulsante si mette nella
// pagina a mano, con le classi che `Button` gli darebbe e il CSS che Nginx serve.
test("il pulsante quadrato ha gli angoli dei pulsanti, non il cerchio", async ({ page }) => {
  await expect(page.getByRole("link", { name: "Ricette", exact: true })).toBeVisible();
  const misura = await page.locator("body").evaluate((body, classi) => {
    const doc = body.ownerDocument;
    const bottone = doc.createElement("button");
    bottone.className = classi;
    bottone.textContent = "+";
    body.appendChild(bottone);
    const stile = doc.defaultView.getComputedStyle(bottone);
    const esito = { raggio: stile.borderTopLeftRadius as string, lato: stile.width as string };
    bottone.remove();
    return esito;
  }, buttonClasses("primary", "square"));
  expect(misura).toEqual({ raggio: "10px", lato: "44px" });
});

test("la barra della lista resta sotto l'intestazione scorrendo, e la ✕ offre «Annulla»", async ({
  page,
}) => {
  // Dal giro: la barra e l'intestazione erano tutte e due `sticky top-0 z-10`, e
  // scorrendo la barra copriva l'intestazione. Ora la barra si ferma sotto. Serve una
  // lista più alta della finestra: otto voci a testo libero, create con l'API e tolte
  // in fondo, perché la lista è stato condiviso e il database vive quanto lo stack.
  //
  // il `beforeEach` tocca «Entra» ma non aspetta la risposta: senza un'attesa qui,
  // la prima `page.request` qui sotto può partire prima che il cookie di sessione
  // sia scritto, e tornare 401 (vedi lo stesso appunto sopra, al riepilogo scadenze).
  await expect(page.getByRole("link", { name: "Dispensa" })).toBeVisible();
  await page.setViewportSize({ width: 375, height: 500 });
  const voci = Array.from({ length: 8 }, (_, i) => `prova scorrimento ${i + 1}`);
  const create: string[] = [];
  try {
    for (const raw_text of voci) {
      const risposta = await page.request.post("/api/v1/shopping-list", {
        data: { raw_text, ingredient_id: null },
      });
      expect(risposta.ok()).toBe(true);
      create.push(((await risposta.json()) as { id: string }).id);
    }

    await page.goto("/lista");
    await expect(page.getByRole("checkbox", { name: "prova scorrimento 8" })).toBeVisible();
    await page.mouse.wheel(0, 1500);
    // aspetta che lo scorrimento sia arrivato davvero, o le misure qui sotto
    // guarderebbero la pagina ferma in cima
    await expect.poll(() => page.evaluate<number>("window.scrollY")).toBeGreaterThan(100);

    const intestazione = await page.getByRole("banner").boundingBox();
    const campo = page.getByLabel("Aggiungi alla lista");
    await expect(campo).toBeInViewport();
    const barra = await campo.boundingBox();
    expect(
      barra!.y,
      "la barra della lista copre l'intestazione"
    ).toBeGreaterThanOrEqual(intestazione!.y + intestazione!.height);
    // e l'intestazione è davvero quella che si vede lì sopra, non qualcosa che le
    // passa sopra: il punto al centro del marchio appartiene all'intestazione
    const sopra = await page.evaluate<boolean>(
      `(() => { const h = document.querySelector("header"); const r = h.getBoundingClientRect();
         const el = document.elementFromPoint(r.left + 40, r.top + r.height / 2);
         return !!el && h.contains(el); })()`
    );
    expect(sopra, "qualcosa copre l'intestazione").toBe(true);

    // la ✕ è un bersaglio da pollice, e togliere offre «Annulla», che rimette la voce
    const togli = page.getByRole("button", { name: "Togli prova scorrimento 1 dalla lista" });
    const box = await togli.boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(44);
    expect(box!.height).toBeGreaterThanOrEqual(44);
    await togli.click();
    await expect(page.getByText("Tolto dalla lista: prova scorrimento 1")).toBeVisible();
    await expect(page.getByRole("checkbox", { name: "prova scorrimento 1" })).toHaveCount(0);
    await page.getByRole("button", { name: "Annulla" }).click();
    await expect(page.getByRole("checkbox", { name: "prova scorrimento 1" })).toBeVisible();
  } finally {
    // pulizia in un `finally`: un `finally` che solleva nasconderebbe l'errore vero
    // del `try`, quindi ogni PATCH resta un `expect.soft` — non lancia, quindi non
    // salta le altre voci — ma segna comunque la prova fallita, così una riga
    // rimasta in lista non passa per un successo silenzioso
    for (const id of create) {
      try {
        const risposta = await page.request.patch(`/api/v1/shopping-list/${id}`, {
          data: { status: "archived" },
        });
        expect.soft(risposta.ok(), `pulizia: la voce ${id} non si è archiviata`).toBe(true);
      } catch (guasto) {
        expect.soft(false, `pulizia: non sono riuscito ad archiviare la voce ${id} (${guasto})`).toBe(true);
      }
    }
  }
});

test("Sistema la spesa a 375px: una riga per voce, e un pannello alla volta sotto la sua voce", async ({
  page,
}) => {
  // T3 Consegna 3. Il seme non ha voci nel carrello, e i percorsi prima di questo lasciano
  // in lista solo voci da comprare: le voci si creano qui con l'API, si spuntano, e si
  // tolgono in fondo. Tre con un ingrediente del seme che nessun altro file nomina — una
  // col nome lungo, per lo scorrimento di lato — e una a testo libero, per «Abbina».
  //
  // il `beforeEach` tocca «Entra» ma non aspetta la risposta: senza un'attesa qui la
  // prima `page.request` può partire prima del cookie di sessione, e tornare 401
  await expect(page.getByRole("link", { name: "Dispensa" })).toBeVisible();
  await page.setViewportSize({ width: 375, height: 812 });
  const lungo =
    "fagioli cannellini lessati in barattolo di vetro formato famiglia del supermercato sotto casa";
  const libera = "prova sistemazione senza ingrediente";
  // a video il testo di una voce prende la maiuscola (Mattia, 2026-10-13); i nomi
  // accessibili delle icone e dei pannelli restano com'è scritto
  const aVideo = (testo: string) => testo.charAt(0).toUpperCase() + testo.slice(1);
  const voci = [
    { nome: "bresaola", raw_text: "bresaola" },
    { nome: "succo d'arancia", raw_text: "succo d'arancia" },
    { nome: "fagioli cannellini", raw_text: lungo },
  ];
  const create: string[] = [];
  try {
    for (const voce of voci) {
      const trovati = (await (
        await page.request.get(`/api/v1/ingredients/search?q=${encodeURIComponent(voce.nome)}`)
      ).json()) as { id: string; name: string }[];
      const ingrediente = trovati.find((trovato) => trovato.name === voce.nome);
      expect(ingrediente, `«${voce.nome}» non è nel seme`).toBeDefined();
      const risposta = await page.request.post("/api/v1/shopping-list", {
        data: { raw_text: voce.raw_text, ingredient_id: ingrediente!.id },
      });
      // 201: una voce che c'era già (S18) risponde 200 ed è di qualcun altro — la pulizia
      // in fondo la toglierebbe a chi l'ha messa
      expect(risposta.status(), `«${voce.nome}» era già in lista`).toBe(201);
      create.push(((await risposta.json()) as { id: string }).id);
    }
    const senza = await page.request.post("/api/v1/shopping-list", {
      data: { raw_text: libera, ingredient_id: null },
    });
    expect(senza.status()).toBe(201);
    create.push(((await senza.json()) as { id: string }).id);
    for (const id of create) {
      const spunta = await page.request.patch(`/api/v1/shopping-list/${id}`, {
        data: { status: "checked" },
      });
      expect(spunta.ok()).toBe(true);
    }

    await page.goto("/sistema");
    await expect(page.getByText(aVideo(lungo), { exact: true })).toBeVisible();

    // 1. niente scorrimento di lato, nemmeno col nome lungo accanto alle tre icone.
    // Stringhe e non funzioni: questo file non ha la libreria DOM (vedi il test
    // dell'intestazione)
    await page.waitForLoadState("networkidle");
    const scrollWidth = await page.evaluate<number>("document.documentElement.scrollWidth");
    const clientWidth = await page.evaluate<number>("document.documentElement.clientWidth");
    expect(scrollWidth, "/sistema scorre di lato").toBeLessThanOrEqual(clientWidth);

    // 2. le tre icone della voce lunga: bersagli da pollice, e su una riga sola
    const scatole: { x: number; y: number; width: number; height: number }[] = [];
    for (const nome of [
      `Codice a barre per ${lungo}`,
      `Cerca a catalogo per ${lungo}`,
      `Sfuso, senza marca: ${lungo}`,
    ]) {
      const scatola = await page.getByRole("button", { name: nome, exact: true }).boundingBox();
      expect(scatola, nome).not.toBeNull();
      expect(scatola!.width, nome).toBeGreaterThanOrEqual(44);
      expect(scatola!.height, nome).toBeGreaterThanOrEqual(44);
      scatole.push(scatola!);
    }
    for (const scatola of scatole.slice(1)) {
      expect(Math.abs(scatola.y - scatole[0].y), "le tre icone vanno a capo").toBeLessThan(1);
    }

    // 3. il contrasto delle righe vere, nei due temi: una voce risolta (con «Sfuso» sotto
    // il nome), una col campo della scadenza aperto, una da abbinare
    await page.getByRole("button", { name: "Sfuso, senza marca: bresaola", exact: true }).click();
    await expect(page.getByText("Sfuso", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "+ scadenza per succo d'arancia", exact: true }).click();
    await expect(page.getByLabel("Scadenza di succo d'arancia")).toBeVisible();
    await expect(page.getByRole("button", { name: `Abbina: ${libera}`, exact: true })).toBeVisible();
    for (const tema of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: tema });
      await fermo(page);
      expect(await testiIlleggibili(page), `righe, tema ${tema}`).toEqual([]);
    }
    await page.emulateMedia({ colorScheme: "light" });

    // 4. il catalogo della voce lunga, nel terzo reparto: resta a video solo lei col suo
    // pannello, e l'inizio del pannello non finisce sotto l'intestazione fissa
    const catalogo = page.getByRole("button", { name: `Cerca a catalogo per ${lungo}`, exact: true });
    await catalogo.click();
    const titolo = page.getByRole("heading", { name: `Cerca a catalogo per «${lungo}»` });
    await expect(titolo).toBeVisible();
    await expect(page.getByText("Bresaola", { exact: true })).toHaveCount(0);
    await expect(page.getByText(aVideo(libera), { exact: true })).toHaveCount(0);
    // le intestazioni dei reparti se ne vanno: l'unico h2 rimasto è il titolo del
    // pannello, che è un h2 anche lui (Task 7)
    await expect(page.getByRole("heading", { level: 2 })).toHaveText([
      `Cerca a catalogo per «${lungo}»`,
    ]);
    await expect(page.getByRole("button", { name: /Metti in dispensa/ })).toHaveCount(0);
    await expect(titolo).toBeInViewport();
    const intestazione = await page.getByRole("banner").boundingBox();
    await expect
      .poll(async () => (await titolo.boundingBox())!.y, {
        message: "il pannello finisce sotto l'intestazione",
      })
      .toBeGreaterThanOrEqual(intestazione!.y + intestazione!.height);
    // e il titolo è davvero quel che si vede lì: il punto al suo centro appartiene a lui,
    // non a qualcosa che gli passa sopra
    const scoperto = await titolo.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const sopra = el.ownerDocument.elementFromPoint(r.left + 10, r.top + r.height / 2);
      return !!sopra && el.contains(sopra);
    });
    expect(scoperto, "qualcosa copre il titolo del pannello").toBe(true);

    // 5. «Annulla» rimette tutto com'era: le altre voci, la scelta fatta, e il fuoco sul
    // pulsante che aveva aperto il pannello
    await page.getByRole("button", { name: "Annulla", exact: true }).click();
    await expect(page.getByText("Bresaola", { exact: true })).toBeVisible();
    await expect(page.getByText("Sfuso", { exact: true })).toBeVisible();
    await expect(catalogo).toBeFocused();

    // 6. il pannello del codice dice per quale voce è aperto e chiede i numeri (S10), e
    // anche lui si legge nei due temi. Nel browser dell'e2e la fotocamera non c'è: il
    // pannello lo dice, e offre la strada a mano
    await page.getByRole("button", { name: `Codice a barre per ${lungo}`, exact: true }).click();
    await expect(page.getByRole("heading", { name: `Codice a barre per «${lungo}»` })).toBeVisible();
    await expect(page.getByLabel("Codice a barre", { exact: true })).toHaveAttribute(
      "inputmode",
      "numeric"
    );
    for (const tema of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: tema });
      await fermo(page);
      expect(await testiIlleggibili(page), `pannello del codice, tema ${tema}`).toEqual([]);
    }
    await page.emulateMedia({ colorScheme: "light" });
    await page.getByRole("button", { name: "Annulla", exact: true }).click();
    await expect(page.getByText(aVideo(libera), { exact: true })).toBeVisible();

    // 7. un abbinamento riuscito porta la voce nel suo reparto, e il fuoco la segue sulla
    // prima icona (decisione 18) invece di restare sulla pagina: la riga rinasce in
    // un'altra sezione dopo la rilettura, e jsdom non vede dove il browser mette il fuoco.
    // L'abbinamento si scrive sulla voce e basta (S19), niente alias: la pulizia qui
    // sotto la archivia come le altre
    await page.getByRole("button", { name: `Abbina: ${libera}`, exact: true }).click();
    await page.getByRole("textbox", { name: `Abbina un ingrediente per ${libera}` }).fill("farina");
    await page.getByRole("option", { name: "Farina", exact: true }).click();
    await expect(
      page.getByRole("region", { name: "Cereali" }).getByText(aVideo(libera), { exact: true })
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: `Codice a barre per ${libera}`, exact: true })
    ).toBeFocused();
  } finally {
    // pulizia in un `finally`, come la prova della barra della lista: ogni PATCH è un
    // `expect.soft` — non lancia, quindi non salta le altre voci, ma segna la prova
    // fallita, così una voce rimasta in lista non passa per un successo silenzioso
    for (const id of create) {
      try {
        const risposta = await page.request.patch(`/api/v1/shopping-list/${id}`, {
          data: { status: "archived" },
        });
        expect.soft(risposta.ok(), `pulizia: la voce ${id} non si è archiviata`).toBe(true);
      } catch (guasto) {
        expect.soft(false, `pulizia: non sono riuscito ad archiviare la voce ${id} (${guasto})`).toBe(true);
      }
    }
  }
});

test("i suggerimenti sotto la barra della lista scorrono nel loro elenco, dentro la finestra", async ({
  page,
}) => {
  // T3 Consegna 2, «Restano aperti»: l'elenco non aveva un'altezza massima, e su uno
  // schermo basso con la tastiera aperta gli ultimi suggerimenti chiedevano di scorrere
  // la pagina. Dodici suggerimenti li dà `page.route`: l'anagrafica del seme non ne ha
  // dodici che somiglino alla stessa parola, e lo schermo, il componente e il CSS sono
  // quelli veri. Niente si scrive, quindi niente da pulire.
  //
  // il `beforeEach` tocca «Entra» ma non aspetta la risposta: senza quest'attesa la
  // navigazione qui sotto può partire prima che il cookie di sessione sia scritto
  await expect(page.getByRole("link", { name: "Dispensa" })).toBeVisible();
  const suggerimenti = Array.from({ length: 12 }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
    name: `prova suggerimento ${i + 1}`,
    display_name: `Prova suggerimento ${i + 1}`,
    category: "altro",
    kind: "food" as const,
    matched_alias:
      i === 0 ? "un alias molto lungo che a 375 pixel non ci sta in una riga sola" : null,
  })) satisfies Ingredient[];
  await page.route("**/api/v1/ingredients/search?**", (route) =>
    route.fulfill({ json: suggerimenti })
  );

  // 375×812 è un telefono con la tastiera chiusa; 375×450 uno con la tastiera aperta,
  // che accorcia la finestra: `45dvh` deve seguirla
  for (const altezza of [812, 450]) {
    await page.setViewportSize({ width: 375, height: altezza });
    await page.goto("/lista");
    await page.getByLabel("Aggiungi alla lista", { exact: true }).fill("prova");
    const elenco = page.getByRole("listbox", { name: "Suggerimenti: Aggiungi alla lista" });
    await expect(elenco.getByRole("option")).toHaveCount(12);

    // l'alias lungo si accorcia con i puntini e la pagina non scorre di lato
    expect(
      await page.evaluate<number>("document.documentElement.scrollWidth"),
      `a 375×${altezza} la pagina scorre di lato`
    ).toBeLessThanOrEqual(375);
    expect(
      await elenco
        .getByText(/^da «un alias molto lungo/)
        .evaluate((el) => el.scrollWidth > el.clientWidth),
      `a 375×${altezza} l'alias lungo non è accorciato`
    ).toBe(true);

    const scatola = await elenco.boundingBox();
    expect(
      scatola!.y + scatola!.height,
      `a 375×${altezza} l'elenco dei suggerimenti esce dalla finestra`
    ).toBeLessThanOrEqual(altezza);
    expect(
      await elenco.evaluate((el) => el.scrollHeight - el.clientHeight),
      `a 375×${altezza} l'elenco non scorre da sé`
    ).toBeGreaterThan(0);

    // l'ultimo si raggiunge scorrendo l'elenco
    await elenco.hover();
    await page.mouse.wheel(0, 2000);
    await expect.poll(() => elenco.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await expect(elenco.getByRole("option", { name: "Prova suggerimento 12" })).toBeInViewport();
  }
});

test("dopo una ✕ fallita in lista il fuoco resta sulla ✕", async ({ page }) => {
  // T3 Consegna 2, «Restano aperti»: la ✕ si spegneva con `disabled` mentre la PATCH era
  // in volo, e il browser toglie il fuoco a un pulsante che diventa `disabled` — chi
  // usa la tastiera lo ritrovava sulla pagina. jsdom non lo fa, quindi lo vede solo un
  // browser. La PATCH la fa fallire `page.route`, dopo un'attesa che lascia vedere la ✕
  // in volo; la voce la crea l'API e la toglie il `finally` (`page.request` non passa
  // da `page.route`).
  await expect(page.getByRole("link", { name: "Dispensa" })).toBeVisible();
  const creata = await page.request.post("/api/v1/shopping-list", {
    data: { raw_text: "prova fuoco", ingredient_id: null },
  });
  expect(creata.ok()).toBe(true);
  const id = ((await creata.json()) as { id: string }).id;
  const rotta = `**/api/v1/shopping-list/${id}`;
  try {
    await page.route(rotta, async (route) => {
      if (route.request().method() !== "PATCH") return route.continue();
      await new Promise((resolve) => setTimeout(resolve, 1000));
      return route.fulfill({ status: 500, json: { detail: "guasto di prova" } });
    });
    await page.goto("/lista");
    const togli = page.getByRole("button", { name: "Togli prova fuoco dalla lista" });
    await togli.focus();
    await page.keyboard.press("Enter");

    // in volo: spenta, ma col fuoco
    await expect(togli).toHaveAttribute("aria-disabled", "true");
    await expect(togli).toBeFocused();
    // fallita: il messaggio nella riga, la ✕ di nuovo attiva, e il fuoco ancora lì
    const riga = page.getByRole("listitem").filter({ has: togli });
    await expect(riga.getByRole("alert")).toBeVisible();
    await expect(togli).not.toHaveAttribute("aria-disabled", "true");
    await expect(togli).toBeFocused();
  } finally {
    await page.unroute(rotta);
    try {
      const risposta = await page.request.patch(`/api/v1/shopping-list/${id}`, {
        data: { status: "archived" },
      });
      expect.soft(risposta.ok(), `pulizia: la voce ${id} non si è archiviata`).toBe(true);
    } catch (guasto) {
      expect.soft(false, `pulizia: non sono riuscito ad archiviare la voce ${id} (${guasto})`).toBe(true);
    }
  }
});

test("l'accesso a 375px: il fuoco nel campo, «Entra» non ancora col suo perché, l'Invio che non manda niente, l'occhio", async ({
  page,
}) => {
  // T3 Consegna 6a. Il `beforeEach` è entrato: si esce buttando il cookie, come in
  // `perOgniLuogo`, e la prima richiesta senza sessione riporta all'accesso. Prima si
  // aspetta che l'accesso del `beforeEach` sia finito, o il suo cookie arriverebbe dopo
  await expect(page.getByRole("link", { name: "Dispensa" })).toBeVisible();
  await page.setViewportSize({ width: 375, height: 812 });
  await page.context().clearCookies();
  const accessi: string[] = [];
  page.on("request", (richiesta) => {
    if (richiesta.url().includes("/api/v1/auth/login")) accessi.push(richiesta.method());
  });
  await page.goto("/");

  const campo = page.getByLabel("Password", { exact: true });
  const entra = page.getByRole("button", { name: "Entra", exact: true });

  // 1. il campo prende il fuoco appena compare
  await expect(campo).toBeFocused();

  // 2. a campo vuoto «Entra» non ancora: spento senza `disabled`, col perché collegato,
  // e un bersaglio da pollice
  await expect(entra).toHaveAttribute("aria-disabled", "true");
  await expect(entra).not.toHaveAttribute("disabled");
  await expect(entra).toHaveAccessibleDescription("Scrivi la password per entrare.");
  expect((await entra.boundingBox())!.height).toBeGreaterThanOrEqual(44);

  // 3. l'Invio nel campo vuoto: l'invio implicito del browser passa da un clic su
  // «Entra», che si rifiuta
  await campo.press("Enter");
  // 4. «Entra» si raggiunge e tiene il fuoco, premuto da tastiera: un `disabled` non si
  // raggiungerebbe, e spegnendosi lo butterebbe sulla pagina. Tastiera e non `click()`:
  // Playwright non clicca un elemento `aria-disabled` (vedi le Global Constraints del piano)
  await entra.focus();
  await expect(entra).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  await expect(entra).toBeFocused();
  await expect(campo).toBeVisible();
  // un'attesa breve e dichiarata: si prova che una richiesta *non* parte, e non c'è un
  // evento da aspettare al suo posto
  await page.waitForTimeout(500);
  expect(accessi, "a campo vuoto è partito un accesso").toEqual([]);

  // 5. l'occhio: un bersaglio da pollice che mostra e rinasconde la password; il nome
  // resta fisso, `aria-pressed` dice se è premuto, e il fuoco resta lì
  await campo.fill("prova occhio");
  await expect(entra).not.toHaveAttribute("aria-disabled", "true");
  const mostra = page.getByRole("button", { name: "Mostra password", exact: true });
  const occhio = await mostra.boundingBox();
  expect(occhio!.width).toBeGreaterThanOrEqual(44);
  expect(occhio!.height).toBeGreaterThanOrEqual(44);
  await expect(mostra).toHaveAttribute("aria-pressed", "false");
  await expect(campo).toHaveAttribute("type", "password");
  await mostra.click();
  await expect(mostra).toHaveAttribute("aria-pressed", "true");
  await expect(mostra).toBeFocused();
  await expect(campo).toHaveAttribute("type", "text");
  await mostra.click();
  await expect(campo).toHaveAttribute("type", "password");

  // 6. «Password errata» se ne va alla prima battuta
  await campo.fill("sbagliata e2e");
  await campo.press("Enter");
  await expect(page.getByText("Password errata", { exact: true })).toBeVisible();
  await campo.press("x");
  await expect(page.getByText("Password errata", { exact: true })).toHaveCount(0);
  expect(accessi, "è partito un accesso che non doveva").toEqual(["POST"]);

  // 7. niente scorre di lato (stringhe e non funzioni: questo file non ha la libreria DOM)
  const scrollWidth = await page.evaluate<number>("document.documentElement.scrollWidth");
  const clientWidth = await page.evaluate<number>("document.documentElement.clientWidth");
  expect(scrollWidth, "l'accesso scorre di lato").toBeLessThanOrEqual(clientWidth);
});

test("le correzioni dell'anagrafica a 375px: icone da pollice accanto al titolo, su una riga, e niente scorre di lato", async ({
  page,
}) => {
  // T3 Consegna 6a. Un prodotto col codice, perché la scheda mostri anche «Togli il
  // codice», sotto un ingrediente del seme; il nome lungo è il caso che stringe il titolo
  // accanto alle icone. Si toglie nel `finally`.
  await expect(page.getByRole("link", { name: "Dispensa" })).toBeVisible();
  await page.setViewportSize({ width: 375, height: 812 });
  const trovate = (await (
    await page.request.get("/api/v1/ingredients/search?q=farina")
  ).json()) as { id: string; name: string }[];
  const farina = trovate.find((voce) => voce.name === "farina");
  expect(farina, "«farina» non è nel seme").toBeDefined();
  const nome = `Farina di grano tenero tipo 00 macinata a pietra e2e ${Date.now()}`;
  const creato = await page.request.post("/api/v1/products", {
    data: { ingredient_id: farina!.id, name: nome, barcode: String(Date.now()) },
  });
  expect(creato.ok()).toBe(true);
  const prodottoId = ((await creato.json()) as { id: string }).id;

  try {
    const casi = [
      {
        indirizzo: `/anagrafica/ingrediente/${farina!.id}`,
        gruppo: "Correzioni dell'ingrediente",
        nomi: ["Rinomina", "Cambia reparto", "Unisci a un altro…"],
      },
      {
        indirizzo: `/anagrafica/prodotto/${prodottoId}`,
        gruppo: "Correzioni del prodotto",
        nomi: ["Spostalo", "Togli il codice"],
      },
    ];
    for (const caso of casi) {
      await page.goto(caso.indirizzo);
      const gruppo = page.getByRole("toolbar", { name: caso.gruppo });
      await expect(gruppo).toBeVisible();
      await page.waitForLoadState("networkidle");

      const scatole: { x: number; y: number; width: number; height: number }[] = [];
      for (const nomePulsante of caso.nomi) {
        const scatola = await gruppo.getByRole("button", { name: nomePulsante, exact: true }).boundingBox();
        expect(scatola, `${caso.gruppo}: ${nomePulsante}`).not.toBeNull();
        expect(scatola!.width, nomePulsante).toBeGreaterThanOrEqual(44);
        expect(scatola!.height, nomePulsante).toBeGreaterThanOrEqual(44);
        scatole.push(scatola!);
      }
      for (const scatola of scatole.slice(1)) {
        expect(Math.abs(scatola.y - scatole[0].y), `${caso.gruppo}: le icone vanno a capo`).toBeLessThan(1);
      }
      // accanto al titolo: le icone cominciano nella fascia del titolo, non sotto
      const titolo = await page.getByRole("heading", { level: 1 }).boundingBox();
      expect(scatole[0].y, `${caso.gruppo}: le icone non stanno accanto al titolo`).toBeLessThan(
        titolo!.y + titolo!.height
      );
      const scrollWidth = await page.evaluate<number>("document.documentElement.scrollWidth");
      const clientWidth = await page.evaluate<number>("document.documentElement.clientWidth");
      expect(scrollWidth, `${caso.indirizzo} scorre di lato`).toBeLessThanOrEqual(clientWidth);
    }

    // e il campo dell'Anagrafica ha il nome nuovo, che si vede
    await page.goto("/anagrafica");
    await expect(page.getByText("Cerca un ingrediente o un prodotto", { exact: true })).toBeVisible();
    await page.getByLabel("Cerca un ingrediente o un prodotto", { exact: true }).fill(nome);
    await expect(page.getByRole("link", { name: new RegExp(nome) })).toBeVisible();
  } finally {
    // `expect.soft`: non lancia (un `finally` che lancia nasconderebbe l'errore vero del
    // `try`) ma segna la prova fallita, così un prodotto rimasto non passa per un successo
    try {
      const risposta = await page.request.delete(`/api/v1/products/${prodottoId}`);
      expect.soft(risposta.ok(), `pulizia: il prodotto ${prodottoId} non si è eliminato`).toBe(true);
    } catch (guasto) {
      expect
        .soft(false, `pulizia: non sono riuscito a eliminare il prodotto ${prodottoId} (${guasto})`)
        .toBe(true);
    }
  }
});

// --- T3 Consegna 4: il ricettario a 375×812 ---
//
// Il seme non ha foto né categorie, e nessuna rotta le scrive: le prove che ne hanno
// bisogno seminano tre ricette con `backend/tests/e2e_ricettario.py`, dentro il
// container del backend dello stack e2e (come `import-review.spec.ts`), e le tolgono nel
// `finally`. Le foto stanno su un dominio che non esiste: le serve `page.route`, la buona
// con un PNG vero e la rotta interrotta. Il service worker è bloccato in queste prove,
// così nessuna richiesta d'immagine gli passa accanto.

const RADICE = fileURLToPath(new URL("../..", import.meta.url));
// gli argomenti come elenco: un percorso o un nome di progetto con uno spazio non
// cambiano il comando
const COMPOSE_E2E = [
  "compose",
  "-p",
  process.env.E2E_PROJECT ?? "spena-e2e",
  "-f",
  "docker-compose.yml",
  "-f",
  "docker-compose.e2e.yml",
];

/** Lancia l'aiutante del ricettario nel container del backend e torna la sua ultima riga. */
function aiutanteRicettario(...args: string[]): string {
  const uscita = execFileSync(
    "docker",
    [...COMPOSE_E2E, "exec", "-T", "backend", "python", "tests/e2e_ricettario.py", ...args],
    { cwd: RADICE, encoding: "utf8" }
  );
  return uscita.trim().split("\n").pop() ?? "";
}

type RicettaSeminata = { id: string; title: string };
type RicettarioSeminato = {
  categoria: string;
  conFoto: RicettaSeminata;
  senzaFoto: RicettaSeminata;
  fotoRotta: RicettaSeminata;
  /** il nome a video del branzino della semina: sta in «con foto» e in «senza foto» */
  ingrediente: string;
};

// un PNG di 1×1: la «foto» che `page.route` serve al posto di un server vero
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64"
);

/** Semina le tre ricette e serve le loro foto: la buona dopo `trattieni` (se c'è), la
 * rotta mai. Prima di seminare, gli avanzi di un giro interrotto se ne vanno. */
async function seminaRicettario(page: Page, trattieni?: Promise<void>): Promise<RicettarioSeminato> {
  aiutanteRicettario("clean");
  const seminato = JSON.parse(aiutanteRicettario("seed", String(Date.now()))) as RicettarioSeminato;
  await page.route("https://foto.e2e.invalid/**", async (route) => {
    if (route.request().url().endsWith("/rotta.png")) return route.abort();
    if (trattieni) await trattieni;
    return route.fulfill({ contentType: "image/png", body: PNG_1X1 });
  });
  return seminato;
}

/** La pulizia, in un `finally`: `expect.soft` non lancia — un `finally` che lancia
 * nasconderebbe l'errore vero — ma segna la prova fallita, così una ricetta rimasta non
 * passa per un successo silenzioso. */
function pulisciRicettario() {
  try {
    aiutanteRicettario("clean");
  } catch (guasto) {
    expect.soft(false, `pulizia: non sono riuscito a togliere le ricette seminate (${guasto})`).toBe(true);
  }
}

/** Il collegamento di una riga del ricettario: il suo nome comincia col titolo. */
function rigaDi(page: Page, titolo: string): Locator {
  return page
    .getByRole("list", { name: "Ricette trovate" })
    .getByRole("link", { name: new RegExp(`^${titolo}`) });
}

/** Il ricettario col pannello aperto sulla categoria della semina: tre ricette, e solo loro. */
async function soloLaSemina(page: Page, seminato: RicettarioSeminato) {
  await page.goto("/ricette");
  await page.getByRole("button", { name: /^Filtri/ }).click();
  await page.getByLabel("Categoria").selectOption(seminato.categoria);
  await expect(page.getByText("3 ricette", { exact: true })).toBeVisible();
}

test.describe("il ricettario a 375px (T3 Consegna 4)", () => {
  test.use({ viewport: { width: 375, height: 812 }, serviceWorkers: "block" });

  // il `beforeEach` del file preme «Entra» e non aspetta la risposta: un `page.goto`
  // subito dopo interromperebbe l'accesso. Si aspetta la barra delle schede, che c'è
  // solo da dentro
  test.beforeEach(async ({ page }) => {
    await expect(page.getByRole("link", { name: "Ricette", exact: true })).toBeVisible();
  });

  test("la prima ricetta sta nella prima schermata, sopra la barra delle schede", async ({
    page,
  }) => {
    // dal giro: «i filtri occupano tutta la prima schermata: la prima ricetta è sotto la
    // piega». Con i filtri nel pannello chiuso, la prima riga si vede intera all'apertura
    await page.goto("/ricette");
    const prima = page.getByRole("list", { name: "Ricette trovate" }).getByRole("link").first();
    await expect(prima).toBeVisible();
    const riga = (await prima.boundingBox())!;
    const schede = (await page.getByRole("navigation").boundingBox())!;
    expect(riga.y, "la prima ricetta comincia fuori dalla finestra").toBeGreaterThanOrEqual(0);
    expect(riga.y + riga.height, "la prima ricetta va oltre la finestra").toBeLessThanOrEqual(812);
    expect(riga.y + riga.height, "la prima ricetta finisce sotto la barra delle schede").toBeLessThanOrEqual(
      schede.y
    );
    // «Nuova» e «Filtri»: bersagli da pollice
    for (const controllo of [
      page.getByRole("link", { name: "Nuova ricetta" }),
      page.getByRole("button", { name: /^Filtri/ }),
    ]) {
      const box = (await controllo.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.width).toBeGreaterThanOrEqual(44);
    }
    // una prova a occhio per chi rivede: la cartella è quella dei risultati di Playwright
    await page.screenshot({ path: test.info().outputPath("ricettario-375.png") });
  });

  test("il ricettario non scorre di lato, nemmeno col pannello aperto e un ingrediente scelto", async ({
    page,
  }) => {
    // stringhe e non funzioni: questo file non ha la libreria DOM
    const nonScorreDiLato = async (quando: string) => {
      await page.waitForLoadState("networkidle");
      const scrollWidth = await page.evaluate<number>("document.documentElement.scrollWidth");
      const clientWidth = await page.evaluate<number>("document.documentElement.clientWidth");
      expect(scrollWidth, `il ricettario scorre di lato ${quando}`).toBeLessThanOrEqual(clientWidth);
    };
    await page.goto("/ricette");
    await expect(page.getByRole("list", { name: "Ricette trovate" })).toBeVisible();
    await nonScorreDiLato("a pannello chiuso");

    await page.getByRole("button", { name: /^Filtri/ }).click();
    await page.getByLabel("Contiene ingredienti").fill("pomodo");
    await page.getByRole("option", { name: /^Pomodoro\b/ }).click();
    await expect(page.getByRole("button", { name: "Togli il filtro su Pomodoro" })).toBeVisible();
    await nonScorreDiLato("col pannello aperto e un ingrediente scelto");
  });

  test("la miniatura: la foto, e sotto l'icona del reparto principale mentre carica o se manca", async ({
    page,
  }) => {
    // due `docker compose exec` oltre al browser: i 30 secondi di default non bastano su
    // una macchina carica
    test.setTimeout(120_000);
    // la foto buona si trattiene finché la prova non ha guardato la miniatura «mentre
    // carica»: dal giro, era un rettangolo bianco
    let rilascia: () => void = () => {};
    const trattenuta = new Promise<void>((resolve) => {
      rilascia = resolve;
    });
    try {
      const seminato = await seminaRicettario(page, trattenuta);
      await soloLaSemina(page, seminato);
      const mini = (titolo: string) => rigaDi(page, titolo).locator("[data-recipe-thumb]");

      for (const titolo of [seminato.conFoto.title, seminato.senzaFoto.title, seminato.fotoRotta.title]) {
        const box = (await mini(titolo).boundingBox())!;
        expect(box.width, titolo).toBeCloseTo(56, 0);
        expect(box.height, titolo).toBeCloseTo(56, 0);
      }

      // mentre la foto carica: sotto si vede già l'icona del reparto, sulla sua tinta
      const conFoto = mini(seminato.conFoto.title);
      await expect(conFoto).toHaveAttribute("data-dept", "verdura");
      await expect(conFoto.locator("svg.tabler-icon-carrot")).toBeVisible();
      await expect(conFoto).toHaveCSS("background-color", tokenDelTema("dept-peach"));
      rilascia();
      const foto = conFoto.locator("img");
      await expect
        .poll(() => foto.evaluate((el) => el.naturalWidth as number), { message: "la foto non arriva" })
        .toBeGreaterThan(0);
      await expect(foto).toBeVisible();

      // senza foto: l'icona del pesce, sul suo azzurro
      const senzaFoto = mini(seminato.senzaFoto.title);
      await expect(senzaFoto.locator("img")).toHaveCount(0);
      await expect(senzaFoto).toHaveAttribute("data-dept", "pesce");
      await expect(senzaFoto.locator("svg.tabler-icon-fish")).toBeVisible();
      await expect(senzaFoto).toHaveCSS("background-color", tokenDelTema("dept-blue"));

      // la foto che non carica se ne va, e resta l'icona della carne, sul suo rosa
      const fotoRotta = mini(seminato.fotoRotta.title);
      await expect(fotoRotta.locator("img")).toHaveCount(0);
      await expect(fotoRotta).toHaveAttribute("data-dept", "carne");
      await expect(fotoRotta.locator("svg.tabler-icon-meat")).toBeVisible();
      await expect(fotoRotta).toHaveCSS("background-color", tokenDelTema("dept-pink"));
    } finally {
      rilascia();
      pulisciRicettario();
    }
  });

  test("il pannello Filtri si apre sotto la barra, conta i risultati, e «Azzera» li toglie", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    try {
      const seminato = await seminaRicettario(page);
      await page.goto("/ricette");
      const campo = page.getByLabel("Cerca nel ricettario");
      const filtri = page.getByRole("button", { name: /^Filtri/ });
      await expect(filtri).toHaveAttribute("aria-expanded", "false");
      await expect(page.getByLabel("Contiene ingredienti")).toBeHidden();

      // «Filtri» sta accanto al campo, sulla stessa riga
      const boxCampo = (await campo.boundingBox())!;
      const boxFiltri = (await filtri.boundingBox())!;
      expect(
        Math.abs(boxFiltri.y + boxFiltri.height / 2 - (boxCampo.y + boxCampo.height / 2)),
        "«Filtri» va a capo"
      ).toBeLessThan(2);
      expect(boxFiltri.x).toBeGreaterThanOrEqual(boxCampo.x + boxCampo.width - 1);

      await filtri.click();
      await expect(filtri).toHaveAttribute("aria-expanded", "true");
      const pannello = page.locator(`[id="${await filtri.getAttribute("aria-controls")}"]`);
      await expect(pannello.getByLabel("Contiene ingredienti")).toBeVisible();
      expect(
        (await pannello.boundingBox())!.y,
        "il pannello non sta sotto la barra"
      ).toBeGreaterThanOrEqual(boxCampo.y + boxCampo.height);

      // la scala resta fuori dal pannello, sempre a video, con un'etichetta che si vede
      // davvero: una legenda `sr-only` sarebbe «visibile» per Playwright ma alta un pixel
      await expect(page.getByRole("group", { name: "Cosa posso cucinare" })).toBeVisible();
      await expect(pannello.getByRole("group", { name: "Cosa posso cucinare" })).toHaveCount(0);
      const etichetta = (await page.getByText("Cosa posso cucinare", { exact: true }).boundingBox())!;
      expect(etichetta.height, "«Cosa posso cucinare» non si vede").toBeGreaterThan(10);

      await pannello.getByLabel("Categoria").selectOption(seminato.categoria);
      await expect(page.getByRole("button", { name: "Filtri, 1 attivo" })).toBeVisible();
      await expect(pannello.getByText("3 ricette", { exact: true })).toBeVisible();
      await expect(rigaDi(page, seminato.fotoRotta.title)).toBeVisible();

      await pannello.getByLabel("Contiene ingredienti").fill(seminato.ingrediente);
      await page.getByRole("option", { name: new RegExp(`^${seminato.ingrediente}`) }).click();
      await expect(page.getByRole("button", { name: "Filtri, 2 attivi" })).toBeVisible();
      await expect(pannello.getByText("2 ricette", { exact: true })).toBeVisible();
      await expect(rigaDi(page, seminato.fotoRotta.title)).toHaveCount(0);

      await pannello.getByRole("button", { name: "Azzera", exact: true }).click();
      await expect(page.getByRole("button", { name: "Filtri", exact: true })).toBeVisible();
      await expect(pannello.getByLabel("Categoria")).toHaveValue("");
      // il ricettario intero: le ricette del seme più le tre della semina
      await expect
        .poll(async () =>
          Number(((await pannello.getByText(/^\d+ ricette$/).textContent()) ?? "0").split(" ")[0])
        )
        .toBeGreaterThan(3);

      await filtri.click();
      await expect(filtri).toHaveAttribute("aria-expanded", "false");
      await expect(page.getByLabel("Contiene ingredienti")).toBeHidden();
    } finally {
      pulisciRicettario();
    }
  });

  test("il contrasto del ricettario nei due temi: righe vere, pannello aperto, e il vuoto", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    try {
      const seminato = await seminaRicettario(page);
      await soloLaSemina(page, seminato);
      await page.getByLabel("Contiene ingredienti").fill(seminato.ingrediente);
      await page.getByRole("option", { name: new RegExp(`^${seminato.ingrediente}`) }).click();
      // il numero su «Filtri» (bianco su verde), la pastiglia dell'ingrediente, il conto,
      // «Azzera», «Manca: …» in rosso e la riga di sotto
      await expect(page.getByRole("button", { name: "Filtri, 2 attivi" })).toBeVisible();
      await expect(rigaDi(page, seminato.senzaFoto.title)).toBeVisible();
      for (const tema of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: tema });
        await fermo(page);
        expect(await testiIlleggibili(page), `ricettario col pannello, tema ${tema}`).toEqual([]);
      }

      // il vuoto, col suo perché e «Azzera i filtri»
      await page.emulateMedia({ colorScheme: "light" });
      await page.getByLabel("Cerca nel ricettario").fill("nessuna ricetta si chiama così");
      await expect(page.getByRole("button", { name: "Azzera i filtri" })).toBeVisible();
      for (const tema of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: tema });
        await fermo(page);
        expect(await testiIlleggibili(page), `ricettario vuoto coi filtri, tema ${tema}`).toEqual([]);
      }
      await page.emulateMedia({ colorScheme: "light" });
    } finally {
      pulisciRicettario();
    }
  });

  test("i filtri sopravvivono al giro in una ricetta: indietro, la scheda Ricette, e un ricaricamento", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    try {
      const seminato = await seminaRicettario(page);
      await page.goto("/ricette");
      await page.getByLabel("Cerca nel ricettario").fill("ricettario e2e");
      await page.getByRole("button", { name: /^Filtri/ }).click();
      await page.getByLabel("Categoria").selectOption(seminato.categoria);
      const due = page.getByRole("radio", { name: "Al massimo 2 ingredienti da comprare." });
      // si tocca la pastiglia, non il radio `sr-only` (vedi la prova della scala più sopra)
      await page.locator("label").filter({ has: due }).locator("span").click();
      await expect(due).toBeChecked();
      // «+2»: alla «senza foto» ne mancano due, alla «foto rotta» uno, alla «con foto» tre
      await expect(rigaDi(page, seminato.senzaFoto.title)).toBeVisible();
      await expect(rigaDi(page, seminato.conFoto.title)).toHaveCount(0);

      const ritrovati = async (come: string) => {
        await expect(page.getByLabel("Cerca nel ricettario"), come).toHaveValue("ricettario e2e");
        await expect(due, come).toBeChecked();
        await expect(page.getByRole("button", { name: "Filtri, 1 attivo" }), come).toBeVisible();
        await expect(rigaDi(page, seminato.senzaFoto.title), come).toBeVisible();
        await expect(rigaDi(page, seminato.fotoRotta.title), come).toBeVisible();
        await expect(rigaDi(page, seminato.conFoto.title), come).toHaveCount(0);
      };

      await rigaDi(page, seminato.senzaFoto.title).click();
      await expect(page.getByRole("heading", { name: seminato.senzaFoto.title })).toBeVisible();
      await page.goBack();
      await ritrovati("tornando indietro");

      await rigaDi(page, seminato.fotoRotta.title).click();
      await expect(page.getByRole("heading", { name: seminato.fotoRotta.title })).toBeVisible();
      await page.getByRole("navigation").getByRole("link", { name: "Ricette", exact: true }).click();
      await ritrovati("dalla scheda Ricette");

      // l'app è ancora aperta: la sessionStorage della scheda resta
      await page.reload();
      await ritrovati("dopo un ricaricamento");
    } finally {
      pulisciRicettario();
    }
  });
});

// T3 Consegna 5, il dettaglio della ricetta. Una ricetta di prova con una riga per ogni
// caso che il dettaglio distingue, e la dispensa che serve a farli nascere:
// - carciofo, principale, manca;
// - farro, principale, manca, ed è già da comprare (una voce in lista creata qui);
// - porro, principale, quasi finito in dispensa: non basta;
// - radicchio, principale, disponibile;
// - sgombro, secondario, manca;
// - scamorza, secondario, quasi finito: basta.
// Nessun altro file nomina questi sei ingredienti. `pulisci` archivia le voci di lista di
// questi ingredienti (anche quelle nate nella prova), le confezioni e la ricetta, con
// `expect.soft` come le altre pulizie del file.
const DI_PROVA = {
  carciofo: { ruolo: "primary", dispensa: null, dose: "2" },
  farro: { ruolo: "primary", dispensa: null, dose: "160 g" },
  porro: { ruolo: "primary", dispensa: "low", dose: "1" },
  radicchio: { ruolo: "primary", dispensa: "available", dose: "1 cespo" },
  sgombro: { ruolo: "secondary", dispensa: null, dose: "1 filetto" },
  scamorza: { ruolo: "secondary", dispensa: "low", dose: "50 g" },
} as const;
type IngredienteDiProva = keyof typeof DI_PROVA;
const NOMI_DI_PROVA = Object.keys(DI_PROVA) as IngredienteDiProva[];

async function ricettaDiProva(page: Page) {
  // il `beforeEach` tocca «Entra» ma non aspetta la risposta: senza un'attesa qui la
  // prima `page.request` può partire prima del cookie di sessione, e tornare 401
  await expect(page.getByRole("link", { name: "Dispensa" })).toBeVisible();
  const ids = {} as Record<IngredienteDiProva, string>;
  for (const nome of NOMI_DI_PROVA) {
    const trovati = (await (
      await page.request.get(`/api/v1/ingredients/search?q=${encodeURIComponent(nome)}`)
    ).json()) as { id: string; name: string }[];
    const voce = trovati.find((trovato) => trovato.name === nome);
    expect(voce, `«${nome}» non è nel seme`).toBeDefined();
    ids[nome] = voce!.id;
  }
  const nostri = new Set<string>(Object.values(ids));

  // su uno stack già usato una voce rimasta cambierebbe i conti dell'avviso: detto qui,
  // si capisce
  const inLista = (await (
    await page.request.get("/api/v1/shopping-list?status=pending&status=checked")
  ).json()) as { ingredient_id: string | null }[];
  expect(
    inLista.filter((voce) => voce.ingredient_id !== null && nostri.has(voce.ingredient_id)),
    "lo stack e2e non è pulito: ricrealo con `down -v` e riesegui"
  ).toEqual([]);
  const inDispensa = (await (await page.request.get("/api/v1/pantry")).json()) as {
    ingredient_id: string;
  }[];
  expect(
    inDispensa.filter((voce) => nostri.has(voce.ingredient_id)),
    "lo stack e2e non è pulito: ricrealo con `down -v` e riesegui"
  ).toEqual([]);

  const titolo = `Dettaglio e2e ${Date.now()}`;
  const creata = await page.request.post("/api/v1/recipes", {
    data: {
      title: titolo,
      instructions: "1. Pulisci le verdure.\n2. Cuoci il farro.\n3. Unisci tutto.",
      servings: 2,
      source: "manual",
      // niente `category`: `_check_category` (backend/app/api/recipes.py) accetta solo una
      // categoria che il ricettario ha già, e questo seme non ne semina nessuna — nessuna
      // delle cinque prove sotto guarda la categoria, quindi ometterla non ne toglie nulla
      cost: 3,
      ingredients: NOMI_DI_PROVA.map((nome) => ({
        ingredient_id: ids[nome],
        role: DI_PROVA[nome].ruolo,
        quantity_text: DI_PROVA[nome].dose,
      })),
    },
  });
  expect(creata.ok()).toBe(true);
  const id = ((await creata.json()) as { id: string }).id;
  const confezioni: string[] = [];

  const pulisci = async () => {
    try {
      // prima le voci di lista di questi ingredienti, comprese quelle nate nella prova
      const voci = (await (
        await page.request.get("/api/v1/shopping-list?status=pending&status=checked")
      ).json()) as { id: string; ingredient_id: string | null }[];
      for (const voce of voci.filter((v) => v.ingredient_id !== null && nostri.has(v.ingredient_id))) {
        const risposta = await page.request.patch(`/api/v1/shopping-list/${voce.id}`, {
          data: { status: "archived" },
        });
        expect.soft(risposta.ok(), `pulizia: la voce ${voce.id} non si è archiviata`).toBe(true);
      }
      for (const confezione of confezioni) {
        const risposta = await page.request.patch(`/api/v1/pantry/${confezione}`, {
          data: { archived: true },
        });
        expect.soft(risposta.ok(), `pulizia: la confezione ${confezione} non si è archiviata`).toBe(true);
      }
      const risposta = await page.request.patch(`/api/v1/recipes/${id}`, { data: { archived: true } });
      expect.soft(risposta.ok(), `pulizia: la ricetta ${id} non si è eliminata`).toBe(true);
    } catch (guasto) {
      expect.soft(false, `pulizia del dettaglio: ${guasto}`).toBe(true);
    }
  };

  try {
    for (const nome of NOMI_DI_PROVA) {
      const stato = DI_PROVA[nome].dispensa;
      if (stato === null) continue;
      const risposta = await page.request.post("/api/v1/pantry", {
        data: { ingredient_id: ids[nome], status: stato },
      });
      expect(risposta.ok()).toBe(true);
      confezioni.push(((await risposta.json()) as { id: string }).id);
    }
    const farro = await page.request.post("/api/v1/shopping-list", {
      data: { raw_text: "farro", ingredient_id: ids.farro },
    });
    expect(farro.status(), "il farro era già in lista").toBe(201);
  } catch (guasto) {
    await pulisci();
    throw guasto;
  }
  return { id, titolo, ids, pulisci };
}

async function senzaScorrimentoLaterale(page: Page, luogo: string) {
  // stringhe e non funzioni: questo file non ha la libreria DOM
  await page.waitForLoadState("networkidle");
  const scrollWidth = await page.evaluate<number>("document.documentElement.scrollWidth");
  const clientWidth = await page.evaluate<number>("document.documentElement.clientWidth");
  expect(scrollWidth, `${luogo} scorre di lato`).toBeLessThanOrEqual(clientWidth);
}

test("il dettaglio a 375px: il tasto indietro sta sopra la foto, col suo fondo, e si legge nei due temi", async ({
  page,
}) => {
  const ricetta = await ricettaDiProva(page);
  try {
    await page.setViewportSize({ width: 375, height: 812 });
    // Il seme non ha foto né provenienze: le aggiunge la risposta, deviata qui. Una foto
    // nera: il fondo peggiore per il testo scuro del tasto in chiaro — ma il tasto ha un
    // fondo suo, ed è quel che si misura
    const foto = `data:image/svg+xml,${encodeURIComponent(
      "<svg xmlns='http://www.w3.org/2000/svg' width='600' height='400'><rect width='600' height='400' fill='#000'/></svg>"
    )}`;
    await page.route(new RegExp(`/api/v1/recipes/${ricetta.id}(\\?.*)?$`), async (route) => {
      const risposta = await route.fetch();
      const corpo = (await risposta.json()) as Record<string, unknown>;
      await route.fulfill({
        response: risposta,
        json: { ...corpo, image_url: foto, source_ref: "https://esempio.invalid/ricetta" },
      });
    });
    await page.goto(`/ricette/${ricetta.id}`);
    const immagine = page.getByRole("img", { name: ricetta.titolo, exact: true });
    await expect(immagine).toBeVisible();
    const indietro = page.getByRole("main").getByRole("link", { name: "Ricette", exact: true });

    // 1. il tasto sta sopra la foto: dentro il suo riquadro, e il punto al suo centro è suo
    const sFoto = (await immagine.boundingBox())!;
    const sTasto = (await indietro.boundingBox())!;
    expect(sTasto.x).toBeGreaterThanOrEqual(sFoto.x);
    expect(sTasto.y).toBeGreaterThanOrEqual(sFoto.y);
    expect(sTasto.x + sTasto.width).toBeLessThanOrEqual(sFoto.x + sFoto.width);
    expect(sTasto.y + sTasto.height).toBeLessThanOrEqual(sFoto.y + sFoto.height);
    expect(sTasto.height).toBeGreaterThanOrEqual(44);
    const scoperto = await indietro.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const sopra = el.ownerDocument.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return !!sopra && el.contains(sopra);
    });
    expect(scoperto, "la foto copre il tasto indietro").toBe(true);

    // 2. nei due temi il tasto ha il fondo pieno della scheda, e «Ricette» ci si legge
    for (const tema of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: tema });
      await fermo(page);
      await expect(indietro).toHaveCSS(
        "background-color",
        tema === "light" ? tokenDelTema("card") : tokenDelTemaScuro("card")
      );
      const misura = await contrastoAVideo(indietro);
      expect(misura.opacita).toBe(1);
      expect(misura.rapporto, `«Ricette» sopra la foto, tema ${tema}`).toBeGreaterThanOrEqual(4.5);
      expect(await testiIlleggibili(page), `dettaglio con la foto, tema ${tema}`).toEqual([]);
    }
    await page.emulateMedia({ colorScheme: "light" });

    // 3. bersagli da pollice: le icone accanto al titolo, «Apri l'originale», le porzioni
    const azioni = page.getByRole("toolbar", { name: "Azioni della ricetta" });
    for (const [nome, bersaglio] of [
      ["Modifica", azioni.getByRole("link", { name: "Modifica", exact: true })],
      ["Elimina", azioni.getByRole("button", { name: "Elimina", exact: true })],
    ] as const) {
      const scatola = (await bersaglio.boundingBox())!;
      expect(scatola.width, nome).toBeGreaterThanOrEqual(44);
      expect(scatola.height, nome).toBeGreaterThanOrEqual(44);
    }
    for (const [nome, bersaglio] of [
      ["Apri l'originale", page.getByRole("link", { name: "Apri l'originale" })],
      ["Una porzione in meno", page.getByRole("button", { name: "Una porzione in meno" })],
      ["Una porzione in più", page.getByRole("button", { name: "Una porzione in più" })],
    ] as const) {
      expect((await bersaglio.boundingBox())!.height, nome).toBeGreaterThanOrEqual(44);
    }
    // il costo si legge, non si tocca
    await expect(page.getByRole("main").getByRole("img", { name: "Costo 3 su 5" })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Costo \d su 5$/ })).toHaveCount(0);

    await senzaScorrimentoLaterale(page, "il dettaglio con la foto");
  } finally {
    await ricetta.pulisci();
  }
});

test("il dettaglio senza foto: il tasto indietro sta al suo posto, sopra il titolo", async ({ page }) => {
  const ricetta = await ricettaDiProva(page);
  try {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(`/ricette/${ricetta.id}`);
    const titolo = page.getByRole("heading", { level: 1, name: ricetta.titolo });
    await expect(titolo).toBeVisible();
    await expect(page.getByRole("img", { name: ricetta.titolo, exact: true })).toHaveCount(0);

    const indietro = page.getByRole("main").getByRole("link", { name: "Ricette", exact: true });
    const sTasto = (await indietro.boundingBox())!;
    const sTitolo = (await titolo.boundingBox())!;
    expect(sTasto.height).toBeGreaterThanOrEqual(44);
    expect(sTasto.y + sTasto.height, "il tasto indietro finisce sopra il titolo").toBeLessThanOrEqual(sTitolo.y);
    // e lo spazio della foto non resta: il titolo sta in alto, sotto il tasto
    expect(sTitolo.y, "senza foto resta un buco sopra il titolo").toBeLessThan(200);
    await senzaScorrimentoLaterale(page, "il dettaglio senza foto");
  } finally {
    await ricetta.pulisci();
  }
});

test("«Metti in lista ciò che manca» manda le righe che non bastano, e l'avviso lo conta", async ({
  page,
}) => {
  const ricetta = await ricettaDiProva(page);
  const mandati: string[] = [];
  let guastoFatto = false;
  // la prima volta lo sgombro non arriva: l'avviso deve offrire «Riprova», e «Riprova»
  // rimandare lui solo. `page.request` (la preparazione e la pulizia) non passa di qui
  await page.route("**/api/v1/shopping-list", async (route) => {
    const richiesta = route.request();
    if (richiesta.method() !== "POST") return route.fallback();
    const { ingredient_id } = richiesta.postDataJSON() as { ingredient_id: string };
    mandati.push(ingredient_id);
    if (ingredient_id === ricetta.ids.sgombro && !guastoFatto) {
      guastoFatto = true;
      return route.fulfill({ status: 500, json: { detail: "guasto di prova" } });
    }
    return route.fallback();
  });
  try {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(`/ricette/${ricetta.id}`);
    const metti = page.getByRole("button", { name: "Metti in lista ciò che manca", exact: true });
    await expect(metti).toBeVisible();
    expect((await metti.boundingBox())!.height).toBeGreaterThanOrEqual(44);

    // carciofo e porro entrano, il farro c'era già, lo sgombro non arriva; radicchio e
    // scamorza bastano e non partono
    await metti.click();
    const avviso = page.getByRole("status").filter({ hasText: "in lista" });
    await expect(avviso).toContainText("2 in lista · 1 c'era già · 1 non è andata");
    expect([...mandati].sort()).toEqual(
      [ricetta.ids.carciofo, ricetta.ids.farro, ricetta.ids.porro, ricetta.ids.sgombro].sort()
    );

    await avviso.getByRole("button", { name: "Riprova" }).click();
    await expect(page.getByRole("status").filter({ hasText: "in lista" })).toHaveText("1 in lista");
    expect(mandati.slice(4)).toEqual([ricetta.ids.sgombro]);

    // in lista una voce per ciascuna riga che mancava, nessun doppione
    const voci = (await (
      await page.request.get("/api/v1/shopping-list?status=pending&status=checked")
    ).json()) as { ingredient_id: string | null }[];
    for (const nome of ["carciofo", "farro", "porro", "sgombro"] as const) {
      expect(voci.filter((voce) => voce.ingredient_id === ricetta.ids[nome]), nome).toHaveLength(1);
    }
    for (const nome of ["radicchio", "scamorza"] as const) {
      expect(voci.filter((voce) => voce.ingredient_id === ricetta.ids[nome]), nome).toHaveLength(0);
    }

    // di nuovo: c'è già tutto
    await metti.click();
    await expect(page.getByRole("status").filter({ hasText: "in lista" })).toHaveText(
      "Era già tutto in lista."
    );
  } finally {
    await page.unroute("**/api/v1/shopping-list");
    await ricetta.pulisci();
  }
});

test("i pallini degli ingredienti si distinguono dal fondo, e «non basta» si legge, nei due temi", async ({
  page,
}) => {
  const ricetta = await ricettaDiProva(page);
  try {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(`/ricette/${ricetta.id}`);
    const riga = (nome: string) => page.locator("li").filter({ hasText: nome });

    await expect(riga("carciofo").getByRole("img", { name: "manca", exact: true })).toBeVisible();
    await expect(riga("porro").getByRole("img", { name: "quasi finito", exact: true })).toBeVisible();
    await expect(riga("porro").getByText("non basta", { exact: true })).toBeVisible();
    await expect(riga("scamorza").getByRole("img", { name: "quasi finito", exact: true })).toBeVisible();
    await expect(riga("scamorza").getByText("non basta", { exact: true })).toHaveCount(0);
    await expect(riga("radicchio").getByRole("img", { name: "disponibile", exact: true })).toBeVisible();

    // un pallino è un segno, non un testo: WCAG 1.4.11, 3:1 contro il fondo della scheda
    for (const tema of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: tema });
      await fermo(page);
      for (const [nome, parola] of [
        ["carciofo", "manca"],
        ["porro", "quasi finito"],
        ["radicchio", "disponibile"],
      ] as const) {
        const misura = await contrastoSegno(riga(nome).getByRole("img", { name: parola, exact: true }));
        expect(
          misura.rapporto,
          `il pallino «${parola}», tema ${tema}: ${misura.colore} su ${misura.fondo}`
        ).toBeGreaterThanOrEqual(3);
      }
      expect(await testiIlleggibili(page), `dettaglio, tema ${tema}`).toEqual([]);
    }
    await page.emulateMedia({ colorScheme: "light" });
  } finally {
    await ricetta.pulisci();
  }
});

test("il foglio della cottura a 375px: le tacche partono da com'è la confezione, e dopo «Ho cucinato» il fuoco torna su «Cucina»", async ({
  page,
}) => {
  const ricetta = await ricettaDiProva(page);
  try {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(`/ricette/${ricetta.id}`);
    const cucina = page.getByRole("button", { name: "Cucina", exact: true });
    await expect(cucina).toBeVisible();
    expect((await cucina.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await cucina.click();

    const porro = page.getByRole("radiogroup", { name: /porro/ });
    const radicchio = page.getByRole("radiogroup", { name: /radicchio/ });
    await expect(porro.getByRole("radio", { name: "Quasi finito", exact: true })).toHaveAttribute(
      "aria-checked",
      "true"
    );
    await expect(radicchio.getByRole("radio", { name: "Disponibile", exact: true })).toHaveAttribute(
      "aria-checked",
      "true"
    );
    for (const tacca of await radicchio.getByRole("radio").all()) {
      const scatola = (await tacca.boundingBox())!;
      expect(scatola.width).toBeGreaterThanOrEqual(44);
      expect(scatola.height).toBeGreaterThanOrEqual(44);
    }
    await senzaScorrimentoLaterale(page, "il foglio della cottura");

    // radicchio finito: il rientro in lista si propone già spuntato
    await radicchio.getByRole("radio", { name: "Finito", exact: true }).click();
    await expect(page.getByRole("checkbox", { name: /Rimetti in lista radicchio/ })).toBeChecked();
    for (const tema of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: tema });
      await fermo(page);
      expect(await testiIlleggibili(page), `foglio della cottura, tema ${tema}`).toEqual([]);
    }
    await page.emulateMedia({ colorScheme: "light" });

    await page.getByRole("button", { name: "Ho cucinato", exact: true }).click();
    // per il testo: l'avviso unico tiene sempre la sua regione
    await expect(page.getByRole("status").filter({ hasText: /^Segnato\./ })).toHaveText(
      "Segnato. Una cosa è tornata in lista della spesa."
    );
    await expect(cucina).toBeFocused();
    await expect(cucina).toBeInViewport();
  } finally {
    await ricetta.pulisci();
  }
});

// --- T3 Consegna 6b: il modulo della ricetta, la coda d'import, le parole ---

// Le frasi dei guasti dell'AI, copiate esatte dalla spec llm-haiku §5: le scrive il
// backend, il frontend le mostra. Qui si misura come si leggono a video.
const AI_NON_COLLEGATA = "L'AI non è collegata: manca la chiave API sul server.";
const AI_CREDITO =
  "L'AI non risponde: il credito della chiave API è finito. Va ricaricato nella console di Anthropic.";

/** Una coda d'import finta, servita da `page.route`. Il seme e2e non ha termini in coda,
 * e «Riprova con l'AI» compare solo con la coda piena: come `ai-draft.spec.ts`, questa è
 * una prova che si costruisce le risposte da sé (prima lezione di `CLAUDE.md`), e vale per
 * la schermata, i componenti e il CSS veri, non per quel che il backend manda. Il 503 porta
 * il `detail` vero di `backend/app/api/imports.py`, col nome della variabile: è quello che
 * la schermata non deve mostrare. Una decisione a mano svuota la coda, e non arriva al
 * backend. */
async function codaFinta(page: Page) {
  let inCoda: ImportTerm[] = [
    {
      id: "e2e-t1",
      display_name: "Rigatoni",
      occurrences: 3,
      suggestion: { ingredient_id: "e2e-i1", name: "pasta", certain: false },
      waiting_titles: ["Pasta alla norma"],
      decided_by: null,
      decided_action: null,
      decided_name: null,
      decided_at: null,
    },
  ];
  await page.route("**/api/v1/imports/**", (route) => {
    const richiesta = route.request();
    const url = new URL(richiesta.url());
    if (url.pathname.endsWith("/imports/terms/decide") && richiesta.method() === "POST")
      return route.fulfill({
        status: 503,
        json: { code: "llm_not_configured", detail: AI_NON_COLLEGATA },
      });
    if (url.pathname.endsWith("/decision") && richiesta.method() === "POST") {
      inCoda = [];
      return route.fulfill({ json: { unlocked: 0, remaining_terms: 0 } });
    }
    if (url.pathname.endsWith("/imports/terms"))
      return route.fulfill({ json: url.searchParams.has("decided_by") ? [] : inCoda });
    if (url.pathname.endsWith("/imports/status"))
      return route.fulfill({
        json: {
          fetched: 3,
          pending_recipes: inCoda.length > 0 ? 3 : 0,
          imported: 0,
          skipped: 0,
          pending_terms: inCoda.length,
        },
      });
    return route.continue();
  });
}

/** Una bozza finta con un aggancio incerto: la sola riga del modulo che ha una casella.
 * L'`ingredient_id` non esiste nel seme, e non importa: la prova non salva. */
async function bozzaFinta(page: Page) {
  await page.route("**/api/v1/recipes/ai-draft", (route) =>
    route.fulfill({
      json: {
        title: "Minestra",
        description: null,
        instructions: "Cuoci.",
        servings: 2,
        cost: null,
        ingredients: [
          {
            raw_name: "basilico fresco",
            role: "secondary",
            quantity_text: "q.b.",
            ingredient_id: "00000000-0000-4000-8000-000000000001",
            matched_name: "basilico",
            confident: false,
            proposed_category: null,
          },
        ],
      } satisfies RecipeDraft,
    })
  );
}

test("R12 a 375px: «Aggiungi «…»» nel modulo, il passo del nome e la riga nuova stanno nello schermo", async ({
  page,
}) => {
  // il `beforeEach` tocca «Entra» ma non aspetta la risposta
  await expect(page.getByRole("link", { name: "Dispensa" })).toBeVisible();
  await page.setViewportSize({ width: 375, height: 812 });
  const nomeLungo = "zz prova r12 cavolo nero di Toscana a foglia lunga del mercato rionale";
  const scorre = async () => ({
    scrollWidth: await page.evaluate<number>("document.documentElement.scrollWidth"),
    clientWidth: await page.evaluate<number>("document.documentElement.clientWidth"),
  });

  await page.goto("/ricette/nuova-ai");
  // la ricerca vera non trova il nome: «Aggiungi «…»» compare appena ha risposto
  await page.getByLabel("Aggiungi un ingrediente").fill(nomeLungo);
  await page.getByRole("button", { name: `Aggiungi «${nomeLungo}»` }).click();

  const nome = page.getByLabel("Come si chiama in generale?");
  await expect(nome).toHaveValue(nomeLungo);
  await expect(nome).toBeFocused();
  const reparto = page.getByLabel("Reparto", { exact: true });
  await expect(reparto.locator('option[value="casa"]')).toHaveCount(0);
  await expect(reparto.locator('option[value="igiene"]')).toHaveCount(0);
  let misura = await scorre();
  expect(misura.scrollWidth, "il passo del nome fa scorrere di lato").toBeLessThanOrEqual(
    misura.clientWidth
  );

  await reparto.selectOption("verdura");
  await page.getByRole("button", { name: "Aggiungi alla ricetta", exact: true }).click();

  const togli = page.getByRole("button", { name: `Togli ${nomeLungo}` });
  const riga = page.getByRole("listitem").filter({ has: togli });
  await expect(riga.getByText("Salvando lo cerco in anagrafica; se non c'è, lo creo in questo reparto.")).toBeVisible();
  await expect(page.getByLabel(`Reparto per «${nomeLungo}»`)).toHaveValue("verdura");
  await expect(page.getByLabel(`Quantità per ${nomeLungo}`)).toBeFocused();
  await page.waitForLoadState("networkidle");
  misura = await scorre();
  expect(misura.scrollWidth, "la riga nuova fa scorrere di lato").toBeLessThanOrEqual(
    misura.clientWidth
  );
  // la ✕ della riga resta intera dentro lo schermo, accanto al nome lungo
  await togli.scrollIntoViewIfNeeded();
  await expect(togli).toBeInViewport({ ratio: 1 });
  // niente si salva: la riga vive nel modulo, e l'ingrediente nascerebbe solo salvando
});

test("le caselle del modulo della ricetta e della coda d'import sono bersagli da 44 px", async ({
  page,
}) => {
  await expect(page.getByRole("link", { name: "Dispensa" })).toBeVisible();
  await page.setViewportSize({ width: 375, height: 812 });
  await bozzaFinta(page);
  await codaFinta(page);

  /** Il quadrato intorno alla casella: almeno 44×44, e un tocco nel suo angolo — fuori dal
   * quadratino da 24 — la spunta. */
  async function bersaglio(casella: Locator) {
    await casella.scrollIntoViewIfNeeded();
    const quadrato = await casella.locator("xpath=..").boundingBox();
    expect(quadrato, "la casella non ha il suo quadrato").not.toBeNull();
    expect(quadrato!.width).toBeGreaterThanOrEqual(44);
    expect(quadrato!.height).toBeGreaterThanOrEqual(44);
    const prima = await casella.isChecked();
    await page.mouse.click(quadrato!.x + 3, quadrato!.y + 3);
    await expect(casella).toBeChecked({ checked: !prima });
  }

  await page.goto("/ricette/nuova-ai");
  await page.getByLabel("Cosa vuoi cucinare").fill("una minestra");
  await page.getByRole("button", { name: "Proponi", exact: true }).click();
  await bersaglio(page.getByRole("checkbox", { name: "Includi basilico fresco" }));

  await page.goto("/ricette/importa");
  await bersaglio(
    page.getByRole("checkbox", { name: "Di solito «Rigatoni» è un ingrediente secondario" })
  );
});

test("la coda d'import: il guasto dell'AI è ambra e senza nomi di variabili, e a coda vuota non c'è", async ({
  page,
}) => {
  await expect(page.getByRole("link", { name: "Dispensa" })).toBeVisible();
  await page.setViewportSize({ width: 375, height: 812 });
  await codaFinta(page);
  await page.goto("/ricette/importa");

  // «Forse «…»» non è più grande del resto della scheda: `text-sm`, 14 px a video. `el`
  // è `any`: questo file non ha la libreria DOM (vedi `testiIlleggibili`)
  const forse = page.getByRole("button", { name: /^Forse «pasta»/ });
  await expect(forse).toBeVisible();
  const corpo = await forse.evaluate(
    (el) => el.ownerDocument.defaultView.getComputedStyle(el).fontSize as string
  );
  expect(corpo).toBe("14px");

  await page.getByRole("button", { name: "Riprova con l'AI", exact: true }).click();
  const guasto = page.getByText(`${AI_NON_COLLEGATA} Decidi a mano qui sotto: la coda funziona.`, {
    exact: true,
  });
  await expect(guasto).toBeVisible();
  await expect(page.getByText(/ANTHROPIC_API_KEY/)).toHaveCount(0);
  for (const tema of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: tema });
    await fermo(page);
    const misura = await contrastoAVideo(guasto);
    expect(misura.colore, `il guasto dell'AI non è ambra, tema ${tema}`).toBe(
      tema === "light" ? tokenDelTema("low") : tokenDelTemaScuro("low")
    );
  }
  await page.emulateMedia({ colorScheme: "light" });

  // deciso a mano l'ultimo termine, la coda è vuota: niente da chiedere all'AI, niente da dire
  await page.getByRole("button", { name: "Ignora «Rigatoni»", exact: true }).click();
  await expect(page.getByText(/Niente da abbinare/)).toBeVisible();
  await expect(guasto).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Riprova con l'AI" })).toHaveCount(0);
});

test("il modulo della ricetta e la coda d'import si leggono nei due temi, negli stati che solo questa prova apre", async ({
  page,
}) => {
  await expect(page.getByRole("link", { name: "Dispensa" })).toBeVisible();
  await page.setViewportSize({ width: 375, height: 812 });
  await page.route("**/api/v1/recipes/ai-draft", (route) =>
    route.fulfill({
      status: 503,
      json: { code: "llm_not_configured", detail: AI_NON_COLLEGATA },
    })
  );
  await codaFinta(page);

  async function leggibile(dove: string) {
    for (const tema of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: tema });
      await fermo(page);
      expect(await testiIlleggibili(page), `${dove}, tema ${tema}`).toEqual([]);
    }
    await page.emulateMedia({ colorScheme: "light" });
  }

  // il modulo: i motivi sotto «Proponi» e «Salva», il guasto dell'AI, il passo di R12
  await page.goto("/ricette/nuova-ai");
  await page.getByLabel("Cosa vuoi cucinare").fill("zz");
  await expect(page.getByText("Scrivi cosa vuoi cucinare: bastano tre lettere.")).toBeVisible();
  await page.getByLabel("Cosa vuoi cucinare").fill("una zuppa");
  await page.getByRole("button", { name: "Proponi", exact: true }).click();
  await expect(
    page.getByText(`${AI_NON_COLLEGATA} Il modulo qui sotto resta tuo: scrivi la ricetta a mano e salvala.`)
  ).toBeVisible();
  await expect(page.getByText("Servono un titolo e un procedimento per salvare.")).toBeVisible();
  await page.getByLabel("Aggiungi un ingrediente").fill("zz prova contrasto");
  await page.getByRole("button", { name: "Aggiungi «zz prova contrasto»" }).click();
  await expect(page.getByLabel("Come si chiama in generale?")).toBeVisible();
  await leggibile("modulo col passo del nome");

  await page.getByRole("button", { name: "Aggiungi alla ricetta", exact: true }).click();
  await expect(page.getByText("Salvando lo cerco in anagrafica; se non c'è, lo creo in questo reparto.")).toBeVisible();
  await leggibile("modulo con la riga nuova");

  // la coda: la scheda con «Forse» e la casella, e il guasto dell'AI
  await page.goto("/ricette/importa");
  await page.getByRole("button", { name: "Riprova con l'AI", exact: true }).click();
  await expect(page.getByText(`${AI_NON_COLLEGATA} Decidi a mano qui sotto`)).toBeVisible();
  await leggibile("coda col guasto dell'AI");

  // il giro fermato a metà: il messaggio del giro e, sotto, la frase del guasto
  await page.route("**/api/v1/imports/terms/decide", (route) =>
    route.fulfill({
      json: {
        applied: 1, created: 0, ignored: 0, still_pending: 1, unlocked: 0, remaining_terms: 1,
        stopped_notice: AI_CREDITO,
      },
    })
  );
  await page.getByRole("button", { name: "Riprova con l'AI", exact: true }).click();
  // dopo la frase del guasto, la coda dice anche quanto l'AI ha deciso (tempi dell'AI)
  await expect(page.getByRole("alert").filter({ hasText: AI_CREDITO })).toContainText(
    "L'AI ha deciso 1 termine."
  );
  await leggibile("coda con il giro fermato a metà");
});

test("nessuna parola tecnica a video: né «backend», né «dataset», né «autocomplete», né il nome di una variabile", async ({
  page,
}) => {
  await expect(page.getByRole("link", { name: "Dispensa" })).toBeVisible();
  const tecniche = /\bbackend\b|\bdataset\b|autocomplete|ANTHROPIC_API_KEY/i;
  for (const luogo of SCHERMATE) {
    await page.goto(luogo);
    await page.waitForLoadState("networkidle");
    expect(await page.locator("body").innerText(), luogo).not.toMatch(tecniche);
  }
  // il dettaglio di una ricetta del seme, che viene dall'import
  await page.goto("/ricette");
  await page.getByRole("link", { name: /Pasta al pomodoro/ }).first().click();
  await page.waitForLoadState("networkidle");
  expect(await page.locator("body").innerText(), "dettaglio").not.toMatch(tecniche);
});

// --- S3: l'ingresso diretto in dispensa, e le confezioni in «Sistema la spesa» ---

/** Ogni testo della pagina sopra 4,5:1 nei due temi, nello stato che la prova ha aperto:
 * gli stati di S3 non li apre nessun altro giro di questo file. */
async function leggibileNeiDueTemi(page: Page, dove: string) {
  for (const tema of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: tema });
    await fermo(page);
    expect(await testiIlleggibili(page), `${dove}, tema ${tema}`).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: "light" });
}

/** Pulsanti della stessa riga: ognuno almeno 44×44, e tutti alla stessa altezza. */
async function bersagliInFila(page: Page, nomi: string[]) {
  const scatole: { x: number; y: number; width: number; height: number }[] = [];
  for (const nome of nomi) {
    const scatola = await page.getByRole("button", { name: nome, exact: true }).boundingBox();
    expect(scatola, nome).not.toBeNull();
    expect(scatola!.width, nome).toBeGreaterThanOrEqual(44);
    expect(scatola!.height, nome).toBeGreaterThanOrEqual(44);
    scatole.push(scatola!);
  }
  for (const scatola of scatole.slice(1)) {
    expect(Math.abs(scatola.y - scatole[0].y), `${nomi.join(", ")}: vanno a capo`).toBeLessThan(1);
  }
}

test("l'ingresso diretto a 375px: «Scansiona», la scheda in due tocchi, la serie e «Annulla» nell'avviso", async ({
  page,
}) => {
  // il `beforeEach` tocca «Entra» ma non aspetta la risposta
  await expect(page.getByRole("link", { name: "Dispensa" })).toBeVisible();
  await page.setViewportSize({ width: 375, height: 812 });
  // Una confezione vera da leggere: il seme non ha prodotti. Sotto «lenticchie», che
  // nessun altro file nomina, con un codice che cambia a ogni esecuzione. In fondo si
  // tolgono la voce (se «Annulla» non l'ha già tolta) e il prodotto: il file non lascia
  // niente dietro di sé
  const trovate = (await (
    await page.request.get("/api/v1/ingredients/search?q=lenticchie")
  ).json()) as { id: string; name: string }[];
  const lenticchie = trovate.find((voce) => voce.name === "lenticchie");
  expect(lenticchie, "«lenticchie» non è nel seme").toBeDefined();
  const codice = String(Date.now());
  const nome = `Lenticchie e2e ${codice}`;
  const creato = await page.request.post("/api/v1/products", {
    data: { ingredient_id: lenticchie!.id, name: nome, brand: "Marca e2e", barcode: codice },
  });
  expect(creato.ok()).toBe(true);
  const prodottoId = ((await creato.json()) as { id: string }).id;

  try {
    await page.goto("/dispensa");
    // «Scansiona» accanto al +: un bersaglio da pollice, sulla stessa riga
    await bersagliInFila(page, ["Scansiona", "Aggiungi in dispensa"]);
    await page.getByRole("button", { name: "Scansiona", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Codice a barre", exact: true })).toBeVisible();
    await senzaScorrimentoLaterale(page, "lo scanner della Dispensa");
    await leggibileNeiDueTemi(page, "lo scanner della Dispensa");

    // primo tocco: il codice letto (qui scritto: la fotocamera non c'è)
    const campo = page.getByLabel("Codice a barre", { exact: true });
    await campo.fill(codice);
    await campo.press("Enter");
    const metti = page.getByRole("button", { name: "Metti in dispensa", exact: true });
    await expect(metti).toBeFocused();
    await expect(page.getByText(nome, { exact: true })).toBeVisible();
    await expect(page.getByText("Marca e2e · lenticchie", { exact: true })).toBeVisible();
    await bersagliInFila(page, [`Cambia: ${nome}`]);
    // la scadenza aperta, perché si misuri anche il campo; poi richiusa
    await page.getByRole("button", { name: `+ scadenza per ${nome}`, exact: true }).click();
    await expect(page.getByLabel(`Scadenza di ${nome}`)).toBeVisible();
    await senzaScorrimentoLaterale(page, "la scheda di conferma");
    await leggibileNeiDueTemi(page, "la scheda di conferma, col campo della data");
    await page
      .getByRole("button", { name: `Togli la data di scadenza per ${nome}`, exact: true })
      .click();

    // secondo tocco
    await metti.click();
    const avviso = page.getByRole("status").filter({ hasText: `In dispensa: Marca e2e ${nome}` });
    await expect(avviso).toBeVisible();
    await expect(page.locator("li", { hasText: nome })).toBeVisible();
    // in serie: lo scanner è di nuovo lì, pronto per il codice dopo
    await expect(page.getByRole("heading", { name: "Codice a barre", exact: true })).toBeVisible();
    await expect(campo).toHaveValue("");

    // «Annulla» nell'avviso (che dura sei secondi) toglie la voce appena entrata
    await avviso.getByRole("button", { name: "Annulla", exact: true }).click();
    await expect(page.locator("li", { hasText: nome })).toHaveCount(0);

    // lo stesso codice riletto dopo «Annulla»: la voce non c'è più, e la scheda non dice
    // «L'hai appena messo» (Annulla in Dispensa, notte del 2026-11-23)
    const nota = page.getByText(
      "L'hai appena messo in dispensa: se è un'altra confezione, mettila pure."
    );
    await campo.fill(codice);
    await campo.press("Enter");
    await expect(metti).toBeFocused();
    await expect(nota).toHaveCount(0);

    // rimessa davvero, la stessa lettura lo dice, invece di scriverla due volte
    await metti.click();
    await expect(page.locator("li", { hasText: nome })).toBeVisible();
    await expect(campo).toHaveValue("");
    await campo.fill(codice);
    await campo.press("Enter");
    await expect(nota).toBeVisible();
    await leggibileNeiDueTemi(page, "la scheda con la nota della serie");
    await page.getByRole("button", { name: "Chiudi l'aggiunta", exact: true }).click();
    await expect(metti).toHaveCount(0);
  } finally {
    // prima le voci, poi il prodotto (come `perOgniLuogo`): ogni passo è un `expect.soft`,
    // che non lancia e non salta il passo dopo, ma segna la prova fallita
    try {
      const dispensa = (await (await page.request.get("/api/v1/pantry")).json()) as {
        id: string;
        product_id: string | null;
      }[];
      for (const voce of dispensa.filter((riga) => riga.product_id === prodottoId)) {
        const risposta = await page.request.patch(`/api/v1/pantry/${voce.id}`, {
          data: { archived: true },
        });
        expect.soft(risposta.ok(), `pulizia: la voce ${voce.id} non si è archiviata`).toBe(true);
      }
    } catch (guasto) {
      expect.soft(false, `pulizia: non sono riuscito a rileggere la dispensa (${guasto})`).toBe(true);
    }
    try {
      const risposta = await page.request.delete(`/api/v1/products/${prodottoId}`);
      expect.soft(risposta.ok(), `pulizia: il prodotto ${prodottoId} non si è eliminato`).toBe(true);
    } catch (guasto) {
      expect
        .soft(false, `pulizia: non sono riuscito a eliminare il prodotto ${prodottoId} (${guasto})`)
        .toBe(true);
    }
  }
});

test("il + della Dispensa a 375px: la scheda sfusa con le strade del codice e del catalogo, nei due temi", async ({
  page,
}) => {
  await expect(page.getByRole("link", { name: "Dispensa" })).toBeVisible();
  await page.setViewportSize({ width: 375, height: 812 });
  // niente si scrive: la scheda si apre, si misura e si chiude. «melanzana» la nomina
  // anche la prova S12 della figura scelta in Anagrafica, che la lascia in dispensa
  // archiviata e con la figura «Nessuna»
  await page.goto("/dispensa");
  await page.getByLabel("Cerca o aggiungi in dispensa").fill("melanz");
  await page.getByRole("button", { name: "Aggiungi in dispensa" }).click();
  await page.getByRole("option", { name: /^Melanzana\b/ }).click();
  const metti = page.getByRole("button", { name: "Metti in dispensa", exact: true });
  await expect(metti).toBeFocused();
  await expect(page.getByText("Sfuso, senza marca · melanzana", { exact: true })).toBeVisible();
  await bersagliInFila(page, ["Codice a barre per Melanzana", "Cerca a catalogo per Melanzana"]);
  await bersagliInFila(page, ["Cambia: Melanzana"]);
  await senzaScorrimentoLaterale(page, "la scheda sfusa");
  await leggibileNeiDueTemi(page, "la scheda sfusa");

  // «Codice»: lo scanner con l'ingrediente atteso; il suo «Annulla» torna alla scheda
  await page.getByRole("button", { name: "Codice a barre per Melanzana", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Codice a barre per «Melanzana»" })).toBeVisible();
  await page.getByRole("button", { name: "Annulla", exact: true }).click();
  await expect(metti).toBeVisible();
  // «Annulla» della scheda chiude, e niente è entrato
  await page.getByRole("button", { name: "Annulla", exact: true }).click();
  await expect(metti).toHaveCount(0);
  await expect(page.locator("li", { hasText: "melanzana" })).toHaveCount(0);
});

test("Sistema la spesa a 375px: «+ un'altra confezione» e «Articolo aggiuntivo», nei due temi", async ({
  page,
}) => {
  await expect(page.getByRole("link", { name: "Dispensa" })).toBeVisible();
  await page.setViewportSize({ width: 375, height: 812 });
  // una voce nel carrello con un ingrediente che nessun altro file nomina, creata con
  // l'API e tolta in fondo; niente entra in dispensa
  const trovati = (await (
    await page.request.get("/api/v1/ingredients/search?q=kiwi")
  ).json()) as { id: string; name: string }[];
  const kiwi = trovati.find((voce) => voce.name === "kiwi");
  expect(kiwi, "«kiwi» non è nel seme").toBeDefined();
  const risposta = await page.request.post("/api/v1/shopping-list", {
    data: { raw_text: "kiwi", ingredient_id: kiwi!.id },
  });
  // 201: una voce che c'era già (S18) risponde 200 ed è di qualcun altro
  expect(risposta.status(), "«kiwi» era già in lista").toBe(201);
  const voceId = ((await risposta.json()) as { id: string }).id;

  try {
    const spunta = await page.request.patch(`/api/v1/shopping-list/${voceId}`, {
      data: { status: "checked" },
    });
    expect(spunta.ok()).toBe(true);
    await page.goto("/sistema");

    await page.getByRole("button", { name: "Sfuso, senza marca: kiwi", exact: true }).click();
    await page.getByRole("button", { name: "+ un'altra confezione di kiwi", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Codice a barre per kiwi, confezione 2", exact: true })
    ).toBeFocused();
    await bersagliInFila(page, [
      "Codice a barre per kiwi, confezione 2",
      "Cerca a catalogo per kiwi, confezione 2",
      "Sfuso, senza marca: kiwi, confezione 2",
      "Togli la confezione 2 di kiwi",
    ]);
    await page.getByRole("button", { name: "+ scadenza per kiwi, confezione 2", exact: true }).click();
    await expect(page.getByLabel("Scadenza di kiwi, confezione 2")).toBeVisible();
    await expect(page.getByRole("button", { name: "Metti in dispensa 1", exact: true })).toBeVisible();
    await senzaScorrimentoLaterale(page, "Sistema la spesa con due confezioni");
    await leggibileNeiDueTemi(page, "Sistema la spesa con due confezioni");

    await page.getByRole("button", { name: "Articolo aggiuntivo", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Articolo aggiuntivo" })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Cosa hai comprato?" })).toBeFocused();
    await senzaScorrimentoLaterale(page, "«Articolo aggiuntivo» aperto");
    await leggibileNeiDueTemi(page, "«Articolo aggiuntivo» aperto");
    await page.getByRole("button", { name: "Annulla", exact: true }).click();
    await expect(page.getByRole("button", { name: "Articolo aggiuntivo", exact: true })).toBeVisible();
  } finally {
    try {
      const archiviata = await page.request.patch(`/api/v1/shopping-list/${voceId}`, {
        data: { status: "archived" },
      });
      expect.soft(archiviata.ok(), `pulizia: la voce ${voceId} non si è archiviata`).toBe(true);
    } catch (guasto) {
      expect
        .soft(false, `pulizia: non sono riuscito ad archiviare la voce ${voceId} (${guasto})`)
        .toBe(true);
    }
  }
});

// --- S12: le righe della dispensa riconoscibili ---
//
// Le due prove mettono in dispensa una voce con `page.request` e la tolgono nel `finally`.
// L'unica traccia che restano sullo stack è «melanzana» decisa «Nessuna» (`""`): identica a
// video a prima e letta da nessuna prova (l'intestazione del file dice che non lascia niente
// dietro di sé).

/** Un ingrediente del seme, per nome, dalla ricerca vera. */
async function dalSeme(page: Page, nome: string): Promise<{ id: string; name: string }> {
  const risposta = await page.request.get(`/api/v1/ingredients/search?q=${encodeURIComponent(nome)}`);
  expect(risposta.ok()).toBe(true);
  const trovati = (await risposta.json()) as { id: string; name: string }[];
  const voce = trovati.find((trovato) => trovato.name === nome);
  expect(voce, `«${nome}» non è nel seme`).toBeDefined();
  return voce!;
}

/** Una voce sfusa in dispensa, messa con `page.request`; chi la chiede la toglie nel suo
 * `finally` con `togliDallaDispensa`. */
async function inDispensa(page: Page, ingredientId: string): Promise<string> {
  const risposta = await page.request.post("/api/v1/pantry", { data: { ingredient_id: ingredientId } });
  expect(risposta.ok()).toBe(true);
  return ((await risposta.json()) as { id: string }).id;
}

async function togliDallaDispensa(page: Page, voceId: string) {
  const risposta = await page.request.patch(`/api/v1/pantry/${voceId}`, { data: { archived: true } });
  // soft: una pulizia che fallisce lascia una voce in dispensa per le prove dopo, ma non
  // deve coprire con il suo errore l'asserzione che stava cadendo nel `try`
  expect.soft(risposta.ok(), "la voce non è stata tolta dalla dispensa").toBe(true);
}

test("S12 a 375px: la figura a sinistra del nome, il ripiego del reparto si legge nei due temi, e il nome più lungo del seme va a capo senza spingere fuori tacche e ✕", async ({
  page,
}) => {
  // il `beforeEach` tocca «Entra» ma non aspetta la risposta, e la prima cosa qui è una
  // `page.request`: l'attesa va messa a mano
  await expect(page.getByRole("link", { name: "Dispensa" })).toBeVisible();
  await page.setViewportSize({ width: 375, height: 812 });
  // il nome più lungo del seme, e nessun altro file della suite lo nomina. Il seme non
  // decide figure, quindi la riga mostra il ripiego: lo spruzzino di «casa», in grigio
  const detersivo = await dalSeme(page, "detersivo per la lavatrice");
  const voceId = await inDispensa(page, detersivo.id);
  // «bagnoschiuma»: una parola sola, più larga della colonna del nome (99px a 375px dopo la
  // figura). Il nome lungo sopra va a capo fra le parole e non prova questo caso: una
  // parola lunga non andava a capo, e sbordava sulla prima tacca
  const bagnoschiuma = await dalSeme(page, "bagnoschiuma");
  const bagnoId = await inDispensa(page, bagnoschiuma.id);
  try {
    await page.goto("/dispensa");
    const togli = page.getByRole("button", { name: "Togli detersivo per la lavatrice dalla dispensa" });
    const riga = page.getByRole("listitem").filter({ has: togli });
    await riga.scrollIntoViewIfNeeded();

    const figura = riga.locator("[data-figure]");
    await expect(figura).toHaveAttribute("data-figure", "reparto");
    await expect(figura).toHaveAttribute("aria-hidden", "true");
    await expect(figura.locator("svg.tabler-icon-spray")).toHaveCount(1);
    const boxFigura = (await figura.boundingBox())!;
    expect(boxFigura.width).toBe(28);
    expect(boxFigura.height).toBe(28);

    // a sinistra del nome, e il nome va a capo invece di spingere le tacche
    const nome = riga.getByRole("link", { name: "Detersivo per la lavatrice" });
    const boxNome = (await nome.boundingBox())!;
    expect(boxFigura.x + boxFigura.width, "la figura e il nome si sovrappongono").toBeLessThanOrEqual(
      boxNome.x
    );
    expect(boxNome.height, "il nome lungo non va a capo: la prova non misura niente").toBeGreaterThan(44);
    for (const tacca of await riga.getByRole("radio").all()) {
      await expect(tacca).toBeInViewport({ ratio: 1 });
    }
    await expect(togli).toBeInViewport({ ratio: 1 });

    // la scadenza comincia sotto il nome, non sotto la figura
    const scadenza = riga.getByRole("button", { name: "+ scadenza per detersivo per la lavatrice" });
    const boxScadenza = (await scadenza.boundingBox())!;
    expect(Math.abs(boxScadenza.x - boxNome.x), "la scadenza non è allineata al nome").toBeLessThanOrEqual(1);

    for (const tema of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: tema });
      await fermo(page);
      await senzaScorrimentoLaterale(page, `la dispensa, tema ${tema}`);

      // il ripiego è un segno (WCAG 1.4.11): `ink-faint` sul quadratino `page`, ≥ 3:1
      const misura = await contrastoAVideo(figura);
      const token = tema === "light" ? tokenDelTema : tokenDelTemaScuro;
      expect(misura.colore, `il ripiego non è ink-faint, tema ${tema}`).toBe(token("ink-faint"));
      expect(misura.fondo, `il quadratino non è page, tema ${tema}`).toBe(token("page"));
      test.info().annotations.push({
        type: "contrasto",
        description: `ripiego della figura su page, ${tema}: ${misura.rapporto.toFixed(2)}:1`,
      });
      expect(misura.rapporto, `il ripiego su --color-page, tema ${tema}`).toBeGreaterThanOrEqual(3);
      expect(await testiIlleggibili(page), `dispensa, tema ${tema}`).toEqual([]);
    }
    await page.emulateMedia({ colorScheme: "light" });

    // una parola più larga della colonna: il suo testo finisce a sinistra della prima
    // tacca. Si misura il testo con un Range, non il box del Link: il Link è un contenitore
    // flex e può essere stretto mentre il testo che contiene lo sborda
    const rigaBagno = page.getByRole("listitem").filter({
      has: page.getByRole("button", { name: "Togli bagnoschiuma dalla dispensa" }),
    });
    await rigaBagno.scrollIntoViewIfNeeded();
    const finePerTesto = await rigaBagno
      .getByRole("link", { name: "Bagnoschiuma" })
      .evaluate((link) => {
        const intervallo = link.ownerDocument.createRange();
        intervallo.selectNodeContents(link);
        return intervallo.getBoundingClientRect().right;
      });
    const primaTacca = (await rigaBagno.getByRole("radio").first().boundingBox())!;
    expect(
      finePerTesto,
      "il nome di una parola lunga sborda sulla prima tacca"
    ).toBeLessThanOrEqual(primaTacca.x);
  } finally {
    await togliDallaDispensa(page, voceId);
    await togliDallaDispensa(page, bagnoId);
  }
});

test("S12: la figura si sceglie in Anagrafica e compare nella riga della Dispensa; «Nessuna» torna all'icona del reparto", async ({
  page,
}) => {
  await expect(page.getByRole("link", { name: "Dispensa" })).toBeVisible();
  await page.setViewportSize({ width: 375, height: 812 });
  // «melanzana»: anche la prova del + della Dispensa (S3) la nomina, ma non scrive niente;
  // questa archivia la sua voce nel `finally`
  const melanzana = await dalSeme(page, "melanzana");
  const voceId = await inDispensa(page, melanzana.id);
  const figuraInDispensa = () =>
    page
      .getByRole("listitem")
      .filter({ has: page.getByRole("button", { name: "Togli melanzana dalla dispensa" }) })
      .locator("[data-figure]");

  /** Dalla scheda dell'ingrediente: «Cambia figura», la scelta, «Salva la figura». La
   * prima volta misura anche la griglia aperta: a 375 px non scorre di lato, e ogni
   * testo si legge nei due temi. */
  async function scegli(voce: string, misura: boolean) {
    await page.goto(`/anagrafica/ingrediente/${melanzana.id}`);
    await page.getByRole("button", { name: "Cambia figura", exact: true }).click();
    const gruppo = page.getByRole("group", { name: "Figura in dispensa" });
    // si tocca il riquadro che si vede, non il radio nascosto: è quel che fa il pollice
    await gruppo.locator("label").filter({ hasText: voce }).click();
    await expect(gruppo.getByRole("radio", { name: voce, exact: true })).toBeChecked();
    if (misura) {
      await senzaScorrimentoLaterale(page, "la griglia di «Cambia figura»");
      await leggibileNeiDueTemi(page, "«Cambia figura»");
      // i riquadri sono bersagli da pollice
      const riquadro = (await gruppo.locator("label").filter({ hasText: "🥕" }).boundingBox())!;
      expect(riquadro.width).toBeGreaterThanOrEqual(44);
      expect(riquadro.height).toBeGreaterThanOrEqual(44);
    }
    await page.getByRole("button", { name: "Salva la figura", exact: true }).click();
    await expect(gruppo).toHaveCount(0);
  }

  try {
    await scegli("🍆", true);
    await expect(page.getByText("In dispensa", { exact: true })).toBeVisible();
    await page.goto("/dispensa");
    await expect(figuraInDispensa()).toHaveAttribute("data-figure", "emoji");
    await expect(figuraInDispensa()).toHaveText("🍆");

    await scegli("Nessuna: l'icona del reparto", false);
    await expect(page.getByText("In dispensa: l'icona del reparto", { exact: true })).toBeVisible();
    await page.goto("/dispensa");
    await expect(figuraInDispensa()).toHaveAttribute("data-figure", "reparto");
    await expect(figuraInDispensa().locator("svg.tabler-icon-carrot")).toHaveCount(1);
  } finally {
    await togliDallaDispensa(page, voceId);
  }
});

// --- Tema scuro: i pulsanti spenti e il velo del ☰ (bozza del 2026-10-06, decisa il 2026-10-07) ---

/** Un token di `index.css` nel tema in prova, come `rgb(r, g, b)`. */
function tokenIn(tema: "light" | "dark", nome: string): string {
  return tema === "light" ? tokenDelTema(nome) : tokenDelTemaScuro(nome);
}

/** L'alfa del velo del ☰ scritta in `index.css` per il tema: `--scrim-alpha`, in un `:root`
 * prima del blocco scuro per il chiaro e dentro il blocco scuro per lo scuro. Letta dal
 * file come i token, per lo stesso motivo: se cambia lì, la prova misura il valore nuovo. */
function veloDelTema(tema: "light" | "dark"): number {
  const css = readFileSync(fileURLToPath(new URL("../src/index.css", import.meta.url)), "utf8");
  const bloccoScuro = /@media \(prefers-color-scheme: dark\)\s*\{\s*:root\s*\{([\s\S]*?)\}\s*\}/;
  const dove = tema === "light" ? css.replace(bloccoScuro, "") : (css.match(bloccoScuro)?.[1] ?? "");
  const percento = dove.match(/--scrim-alpha:\s*(\d+(?:\.\d+)?)%\s*;/)?.[1];
  expect(percento, `--scrim-alpha non è scritta per il tema ${tema} in index.css`).toBeDefined();
  return Number(percento) / 100;
}

/** L'alfa di un colore calcolato dal browser. Chromium rende un `color-mix(in oklab, …,
 * transparent)` come `oklab(L a b / α)` e non come `rgba()` (vedi `testiIlleggibili`): si
 * legge il numero dopo la barra, o il quarto di un `rgba()`. Un colore senza alfa è pieno. */
function alfaDi(colore: string): number {
  const dopoLaBarra = colore.match(/\/\s*([\d.]+)(%?)\s*\)$/);
  if (dopoLaBarra) return Number(dopoLaBarra[1]) / (dopoLaBarra[2] ? 100 : 1);
  const rgba = colore.match(/^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\s*\)$/);
  return rgba ? Number(rgba[1]) : 1;
}

const VARIANTI: ButtonVariant[] = ["primary", "secondary", "warn", "ghost", "danger"];

for (const tema of ["light", "dark"] as const) {
  test.describe(`spenti e velo, tema ${tema === "light" ? "chiaro" : "scuro"}`, () => {
    test.use({ colorScheme: tema });

    test("«Entra» a campo vuoto è grigio pieno, senza opacità, e la sua scritta si legge", async ({
      page,
    }) => {
      // si esce come nella prova dell'accesso a 375px: aspettato l'accesso del
      // `beforeEach` (o il suo cookie arriverebbe dopo), via il cookie, e il primo 401
      // riporta all'accesso. «Entra» a campo vuoto è `aria-disabled` (`unavailableReason`)
      await expect(page.getByRole("link", { name: "Dispensa" })).toBeVisible();
      await page.context().clearCookies();
      await page.goto("/");
      const entra = page.getByRole("button", { name: "Entra", exact: true });
      await expect(entra).toHaveAttribute("aria-disabled", "true");
      await fermo(page);

      const misura = await contrastoAVideo(entra);
      test.info().annotations.push({
        type: "contrasto",
        description: `«Entra» spento in ${tema}: ${misura.colore} su ${misura.fondo}, ${misura.rapporto.toFixed(2)}:1`,
      });
      // senza opacità, e proprio il grigio del tema: è la prova che `aria-disabled:bg-…`
      // vince su `bg-brand` nel CSS compilato, che jsdom non vede
      expect(misura.opacita).toBe(1);
      expect(misura.fondo).toBe(tokenIn(tema, "disabled"));
      expect(misura.colore).toBe(tokenIn(tema, "on-disabled"));
      expect(misura.rapporto).toBeGreaterThanOrEqual(4.5);
    });

    test("ogni variante spenta, con `disabled` o `aria-disabled`, si legge sulla pagina e su una scheda", async ({
      page,
    }) => {
      // Nessuna schermata seminata mostra spente tutte e cinque le varianti: qui si
      // creano dei pulsanti con le classi vere di `buttonClasses`, come fa la prova del
      // pulsante quadrato, e si tolgono subito. Il CSS è quello compilato e servito.
      await expect(page.getByRole("link", { name: "Ricette", exact: true })).toBeVisible();
      const misure = await page.locator("body").evaluate(
        (body, varianti: { variante: string; classi: string }[]) => {
          const doc = body.ownerDocument;
          const view = doc.defaultView;
          const canali = (c: string) => (c.match(/[\d.]+/g) ?? []).map(Number);
          const lum = (c: string) => {
            const [r, g, b] = canali(c).map((v) => {
              const s = v / 255;
              return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * r + 0.7152 * g + 0.0722 * b;
          };
          const esiti: { dove: string; variante: string; sotto: string; opacita: string; fondo: string | null; colore: string; rapporto: number }[] = [];
          // "" è la pagina (il contenitore è trasparente, dietro c'è il `body`); `bg-card`
          // è una scheda, una classe che l'app usa e che quindi è nel CSS compilato
          for (const sotto of ["", "bg-card"]) {
            const contenitore = doc.createElement("div");
            contenitore.className = sotto;
            body.appendChild(contenitore);
            for (const { variante, classi } of varianti) {
              for (const modo of ["disabled", "aria-disabled"]) {
                const bottone = doc.createElement("button");
                bottone.className = classi;
                if (modo === "disabled") bottone.disabled = true;
                else bottone.setAttribute("aria-disabled", "true");
                bottone.textContent = "Prova";
                contenitore.appendChild(bottone);
                const stile = view.getComputedStyle(bottone);
                let fondo: string | null = null;
                for (let nodo = bottone; nodo && fondo === null; nodo = nodo.parentElement) {
                  const s = view.getComputedStyle(nodo);
                  if ((canali(s.backgroundColor)[3] ?? 1) > 0) fondo = s.backgroundColor;
                }
                const a = lum(stile.color);
                const b = lum(fondo ?? "rgb(255, 255, 255)");
                esiti.push({
                  dove: `${variante} ${modo} su ${sotto || "page"}`,
                  variante,
                  sotto,
                  opacita: stile.opacity as string,
                  fondo,
                  colore: stile.color as string,
                  rapporto: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
                });
                bottone.remove();
              }
            }
            contenitore.remove();
          }
          return esiti;
        },
        VARIANTI.map((variante) => ({ variante, classi: buttonClasses(variante) }))
      );

      expect(misure).toHaveLength(VARIANTI.length * 2 * 2);
      for (const m of misure) {
        expect(m.opacita, m.dove).toBe("1");
        expect(m.rapporto, `${m.dove}: ${m.colore} su ${m.fondo}`).toBeGreaterThanOrEqual(4.5);
      }
      // primario e ambra: il grigio pieno del tema, non un verde o un'ambra spenti
      for (const m of misure.filter((m) => m.variante === "primary" || m.variante === "warn")) {
        expect(m.fondo, m.dove).toBe(tokenIn(tema, "disabled"));
        expect(m.colore, m.dove).toBe(tokenIn(tema, "on-disabled"));
      }
      // Il fondo trovato è proprio quello previsto, non uno qualunque: senza questo, se
      // `bg-card` sparisse dal CSS compilato il caso «scheda» misurerebbe in silenzio contro
      // la pagina e il contrasto resterebbe verde. Il secondario ha la sua scheda addosso;
      // ghost e pericolo non hanno fondo e vedono quello del contenitore.
      for (const m of misure.filter((m) => m.variante !== "primary" && m.variante !== "warn")) {
        const atteso = m.variante === "secondary" || m.sotto === "bg-card" ? "card" : "page";
        expect(m.fondo, `${m.dove}: il fondo dev'essere ${atteso}`).toBe(tokenIn(tema, atteso));
      }
    });

    test("il velo del ☰ ha l'alfa del tema, e il pannello il suo bordo", async ({ page }) => {
      // il `beforeEach` di testa preme «Entra» e non aspetta: prima la barra delle schede
      await expect(page.getByRole("link", { name: "Ricette", exact: true })).toBeVisible();
      await page.goto("/lista");
      await page.getByRole("button", { name: "Apri il menu" }).click();
      const pannello = page.getByRole("dialog", { name: "Menu" });
      await expect(pannello).toBeVisible();
      await fermo(page);

      // l'alfa e non la stringa: Chromium può dare `oklab(0 0 0 / 0.6)` invece di `rgba()`.
      // Se l'alfa chiara di index.css stesse dopo il blocco scuro, qui in scuro si
      // leggerebbe 0,45: è la prova della cascata (scelta 7 del piano)
      const velo = await page
        .locator("[data-menu-backdrop]")
        .evaluate((el) => el.ownerDocument.defaultView.getComputedStyle(el).backgroundColor as string);
      expect(alfaDi(velo), `il velo è ${velo}`).toBeCloseTo(veloDelTema(tema), 2);

      await expect(pannello).toHaveCSS("border-left-width", "1px");
      await expect(pannello).toHaveCSS("border-left-style", "solid");
      await expect(pannello).toHaveCSS("border-left-color", tokenIn(tema, "panel-edge"));
    });
  });
}

// --- S14: «Tutto / Cibo / Casa» in dispensa ---

test("S14 a 375px: «Tutto / Cibo / Casa» coi due mondi in dispensa — bersagli da 44, niente di lato, ricordato ricaricando, leggibile nei due temi", async ({
  page,
}) => {
  // il `beforeEach` tocca «Entra» ma non aspetta la risposta: la prima cosa qui è una
  // `page.request`, quindi l'attesa va messa a mano
  await expect(page.getByRole("link", { name: "Dispensa" })).toBeVisible();

  // il seme non popola la dispensa: una voce per mondo, creata qui e tolta nel `finally`.
  // «finocchio» e «ammorbidente» non li nomina nessun altro file della suite
  const create: string[] = [];
  async function inDispensa(nome: string) {
    const trovati = (await (
      await page.request.get(`/api/v1/ingredients/search?q=${encodeURIComponent(nome)}`)
    ).json()) as { id: string; name: string }[];
    const ingrediente = trovati.find((voce) => voce.name === nome);
    expect(ingrediente, `«${nome}» non è nel seme`).toBeDefined();
    const risposta = await page.request.post("/api/v1/pantry", {
      data: { ingredient_id: ingrediente!.id },
    });
    expect(risposta.ok()).toBe(true);
    const voce = (await risposta.json()) as { id: string; ingredient_kind: string };
    create.push(voce.id);
    return voce;
  }

  try {
    expect((await inDispensa("finocchio")).ingredient_kind).toBe("food");
    expect((await inDispensa("ammorbidente")).ingredient_kind).toBe("non_food");

    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto("/dispensa");
    const mondi = page.getByRole("group", { name: "Cosa mostrare" });
    await expect(mondi).toBeVisible();
    for (const nome of ["Tutto", "Cibo", "Casa"]) {
      const box = await mondi.getByRole("button", { name: nome, exact: true }).boundingBox();
      expect(box, `«${nome}» non c'è`).not.toBeNull();
      expect(box!.height, `«${nome}» è più basso di 44 px`).toBeGreaterThanOrEqual(44);
    }
    await expect(mondi.getByRole("button", { name: "Tutto", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true"
    );

    const casa = mondi.getByRole("button", { name: "Casa", exact: true });
    await casa.click();
    await expect(casa).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("li", { hasText: "ammorbidente" })).toBeVisible();
    await expect(page.locator("li", { hasText: "finocchio" })).toHaveCount(0);

    await page.waitForLoadState("networkidle");
    const scrollWidth = await page.evaluate<number>("document.documentElement.scrollWidth");
    const clientWidth = await page.evaluate<number>("document.documentElement.clientWidth");
    expect(scrollWidth, "la Dispensa col selettore scorre di lato").toBeLessThanOrEqual(clientWidth);

    // il premuto e gli altri due, nei due temi: stati che solo questa prova apre
    for (const tema of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: tema });
      await fermo(page);
      expect(await testiIlleggibili(page), `Dispensa su «Casa», tema ${tema}`).toEqual([]);
    }
    await page.emulateMedia({ colorScheme: "light" });

    // ricordato per la sessione (Mattia, 2026-10-07): ricaricando, la Dispensa riapre su «Casa»
    await page.reload();
    await expect(
      page.getByRole("group", { name: "Cosa mostrare" }).getByRole("button", { name: "Casa", exact: true })
    ).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("li", { hasText: "ammorbidente" })).toBeVisible();
    await expect(page.locator("li", { hasText: "finocchio" })).toHaveCount(0);
  } finally {
    // `expect.soft` e non un'asserzione: un `finally` che lancia nasconderebbe l'errore
    // vero del `try`, ma la prova risulta comunque fallita (come in `perOgniLuogo`)
    for (const id of create) {
      try {
        const risposta = await page.request.patch(`/api/v1/pantry/${id}`, {
          data: { archived: true },
        });
        expect.soft(risposta.ok(), `pulizia: la voce ${id} non si è archiviata`).toBe(true);
      } catch (guasto) {
        expect.soft(false, `pulizia: non sono riuscito ad archiviare la voce ${id} (${guasto})`).toBe(true);
      }
    }
  }
});

// --- S15: i reparti della dispensa che si aprono e si chiudono ---

test("S15 a 375px: un reparto chiuso dice quante voci ha e cosa chiede attenzione, si legge nei due temi, e ricerca e riepilogo lo aprono senza salvarlo", async ({
  page,
}) => {
  // il `beforeEach` tocca «Entra» ma non aspetta la risposta: la prima cosa qui è una
  // `page.request`, quindi l'attesa va messa a mano (vedi il test del riepilogo)
  await expect(page.getByRole("link", { name: "Dispensa" })).toBeVisible();
  await page.setViewportSize({ width: 375, height: 812 });

  /** L'id di un ingrediente del seme, cercato per nome intero. */
  async function ingrediente(nome: string): Promise<string> {
    const trovati = (await (
      await page.request.get(`/api/v1/ingredients/search?q=${encodeURIComponent(nome)}`)
    ).json()) as { id: string; name: string }[];
    const voce = trovati.find((t) => t.name === nome);
    expect(voce, `«${nome}» non è nel seme`).toBeDefined();
    return voce!.id;
  }
  /** I reparti chiusi che la Dispensa ha salvato nel `localStorage`. */
  const chiusiSalvati = async () =>
    JSON.parse(
      await page.evaluate<string>("localStorage.getItem('spena.dispensa.reparti-chiusi') ?? '[]'")
    ) as string[];

  // Due voci nel reparto «pesce», che nessun altro file della suite nomina: l'orata finita,
  // il calamaro che scade fra due giorni. Questo file non lascia niente dietro di sé:
  // si archiviano nel `finally`
  const creati: string[] = [];
  try {
    const orata = await page.request.post("/api/v1/pantry", {
      data: { ingredient_id: await ingrediente("orata"), status: "finished" },
    });
    expect(orata.ok()).toBe(true);
    creati.push(((await orata.json()) as { id: string }).id);
    const calamaro = await page.request.post("/api/v1/pantry", {
      data: { ingredient_id: await ingrediente("calamaro") },
    });
    expect(calamaro.ok()).toBe(true);
    const calamaroId = ((await calamaro.json()) as { id: string }).id;
    creati.push(calamaroId);
    const fraDueGiorni = giornoDiRoma(2);
    const scritta = await page.request.patch(`/api/v1/pantry/${calamaroId}`, {
      data: { expires_on: fraDueGiorni },
    });
    expect(scritta.ok()).toBe(true);

    await page.getByRole("link", { name: "Dispensa" }).click();
    const pesce = page.getByRole("region", { name: "Pesce" });
    const titolo = pesce.getByRole("button", { name: /^Pesce\b/ });
    const rigaOrata = pesce.locator("li", { hasText: "orata" });
    const rigaCalamaro = pesce.locator("li", { hasText: "calamaro" });

    // aperto, come per chi non ha mai chiuso niente; il titolo intero è il bersaglio
    await expect(titolo).toHaveAttribute("aria-expanded", "true");
    await expect(rigaOrata).toBeVisible();
    const box = await titolo.boundingBox();
    const scheda = await pesce.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(box!.width, "il titolo intero è il pulsante").toBeGreaterThanOrEqual(scheda!.width - 1);

    // chiuso: le righe spariscono, il titolo dice il numero e cosa chiede attenzione
    await titolo.click();
    await expect(titolo).toHaveAttribute("aria-expanded", "false");
    await expect(rigaOrata).toBeHidden();
    await expect(titolo).toHaveAccessibleName(/^Pesce\s+2\s+·\s+1 finito\s+·\s+1 in scadenza$/);
    expect(await chiusiSalvati()).toEqual(["pesce"]);
    const scrollWidth = await page.evaluate<number>("document.documentElement.scrollWidth");
    const clientWidth = await page.evaluate<number>("document.documentElement.clientWidth");
    expect(scrollWidth, "il titolo chiuso fa scorrere di lato").toBeLessThanOrEqual(clientWidth);

    // i due colori sono quelli delle righe, e si leggono sul fondo della scheda, nei due temi
    const finito = titolo.getByText("1 finito", { exact: true });
    const inScadenza = titolo.getByText("1 in scadenza", { exact: true });
    for (const tema of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: tema });
      await fermo(page);
      expect(await testiIlleggibili(page), `dispensa col reparto chiuso, tema ${tema}`).toEqual([]);
      const token = tema === "light" ? tokenDelTema : tokenDelTemaScuro;
      const misuraFinito = await contrastoAVideo(finito);
      expect(misuraFinito.colore, `«1 finito», tema ${tema}`).toBe(token("finished"));
      expect(misuraFinito.rapporto).toBeGreaterThanOrEqual(4.5);
      const misuraScadenza = await contrastoAVideo(inScadenza);
      expect(misuraScadenza.colore, `«1 in scadenza», tema ${tema}`).toBe(token("expiry"));
      expect(misuraScadenza.rapporto).toBeGreaterThanOrEqual(4.5);
    }
    await page.emulateMedia({ colorScheme: "light" });

    // ricordato: ricaricata la pagina, è ancora chiuso
    await page.reload();
    await expect(titolo).toHaveAttribute("aria-expanded", "false");

    // la ricerca lo apre, e non lo salva aperto; cancellata, torna chiuso
    const barra = page.getByLabel("Cerca o aggiungi in dispensa");
    await barra.fill("orat");
    await expect(titolo).toHaveAttribute("aria-expanded", "true");
    await expect(rigaOrata).toBeVisible();
    expect(await chiusiSalvati()).toEqual(["pesce"]);
    await barra.fill("");
    await expect(titolo).toHaveAttribute("aria-expanded", "false");

    // il riepilogo delle scadenze premuto lo apre allo stesso modo, e spento lo richiude
    const riepilogo = page.getByRole("button", { name: /in scadenza questa settimana/ });
    await riepilogo.click();
    await expect(titolo).toHaveAttribute("aria-expanded", "true");
    await expect(rigaCalamaro).toBeVisible();
    await riepilogo.click();
    await expect(titolo).toHaveAttribute("aria-expanded", "false");
    expect(await chiusiSalvati()).toEqual(["pesce"]);
  } finally {
    // `expect.soft` e non un'asserzione, e ogni voce nel suo try/catch: una richiesta che
    // lancia non deve fermare il ciclo né nascondere l'errore vero del `try`
    for (const id of creati) {
      try {
        const tolta = await page.request.patch(`/api/v1/pantry/${id}`, { data: { archived: true } });
        expect.soft(tolta.ok(), `pulizia: la voce ${id} non si è archiviata`).toBe(true);
      } catch (guasto) {
        expect.soft(false, `pulizia: non sono riuscito ad archiviare la voce ${id} (${guasto})`).toBe(true);
      }
    }
  }
});

// --- «Rimetti in lista» anche per quasi finito (2026-10-09) ---

test("«Rimetti in lista» a 375px: la riga gialla offre «In lista», e il foglio della cottura rimette in lista una confezione già quasi finita senza toccarla", async ({
  page,
}) => {
  // il `beforeEach` tocca «Entra» ma non aspetta la risposta: la prima cosa qui è una
  // `page.request`, quindi l'attesa va messa a mano (vedi il test del riepilogo)
  await expect(page.getByRole("link", { name: "Dispensa", exact: true })).toBeVisible();
  await page.setViewportSize({ width: 375, height: 812 });

  /** L'id di un ingrediente del seme, cercato per nome intero. */
  async function ingrediente(nome: string): Promise<string> {
    const trovati = (await (
      await page.request.get(`/api/v1/ingredients/search?q=${encodeURIComponent(nome)}`)
    ).json()) as { id: string; name: string }[];
    const voce = trovati.find((t) => t.name === nome);
    expect(voce, `«${nome}» non è nel seme`).toBeDefined();
    return voce!.id;
  }
  /** Le voci aperte della lista per un ingrediente. */
  async function inLista(ingredienteId: string) {
    const voci = (await (
      await page.request.get("/api/v1/shopping-list?status=pending&status=checked")
    ).json()) as { id: string; ingredient_id: string | null; reason: string }[];
    return voci.filter((voce) => voce.ingredient_id === ingredienteId);
  }

  // Due ingredienti che nessun altro file della suite nomina, e che nessuna ricetta del
  // seme usa: l'asparago quasi finito, le fave disponibili. Questo file non lascia niente
  // dietro di sé: voci di lista, confezioni e ricetta si tolgono nel `finally`
  const asparagoId = await ingrediente("asparago");
  const faveId = await ingrediente("fave");
  expect(
    await inLista(asparagoId),
    "lo stack e2e non è pulito: ricrealo con `down -v` e riesegui"
  ).toEqual([]);

  const confezioni: string[] = [];
  let ricettaId: string | undefined;
  try {
    const asparago = await page.request.post("/api/v1/pantry", {
      data: { ingredient_id: asparagoId, status: "low" },
    });
    expect(asparago.ok()).toBe(true);
    const asparagoVoce = ((await asparago.json()) as { id: string }).id;
    confezioni.push(asparagoVoce);
    const fave = await page.request.post("/api/v1/pantry", { data: { ingredient_id: faveId } });
    expect(fave.ok()).toBe(true);
    confezioni.push(((await fave.json()) as { id: string }).id);

    // 1. In Dispensa la riga gialla dice «Quasi finito» e offre «In lista»; la verde no
    await page.getByRole("link", { name: "Dispensa", exact: true }).click();
    const rigaAsparago = page.locator("li", { hasText: "asparago" });
    const rigaFave = page.locator("li", { hasText: "fave" });
    const parola = rigaAsparago.getByText("Quasi finito", { exact: true });
    const inListaBottone = rigaAsparago.getByRole("button", { name: "In lista", exact: true });
    await expect(parola).toBeVisible();
    await expect(inListaBottone).toBeVisible();
    await expect(rigaFave.getByRole("button", { name: "In lista", exact: true })).toHaveCount(0);
    const scatola = (await inListaBottone.boundingBox())!;
    expect(scatola.width).toBeGreaterThanOrEqual(44);
    expect(scatola.height).toBeGreaterThanOrEqual(44);
    await senzaScorrimentoLaterale(page, "la dispensa con una riga gialla");
    for (const tema of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: tema });
      await fermo(page);
      expect(await testiIlleggibili(page), `dispensa con la riga gialla, tema ${tema}`).toEqual([]);
      const token = tema === "light" ? tokenDelTema : tokenDelTemaScuro;
      const misura = await contrastoAVideo(parola);
      expect(misura.colore, `«Quasi finito», tema ${tema}`).toBe(token("low"));
      expect(misura.rapporto).toBeGreaterThanOrEqual(4.5);
    }
    await page.emulateMedia({ colorScheme: "light" });

    // il tocco rimette in lista come una richiesta a mano, e la riga resta gialla
    await inListaBottone.click();
    await expect(page.getByText("Rimesso in lista: asparago")).toBeVisible();
    await expect(rigaAsparago.getByText("Già in lista")).toBeVisible();
    await expect(
      rigaAsparago.getByRole("radio", { name: "Quasi finito", exact: true })
    ).toHaveAttribute("aria-checked", "true");
    const dallaDispensa = await inLista(asparagoId);
    expect(dallaDispensa.map((voce) => voce.reason)).toEqual(["manual"]);
    // si toglie, perché il foglio della cottura possa rimetterla in lista lui
    const tolta = await page.request.patch(`/api/v1/shopping-list/${dallaDispensa[0].id}`, {
      data: { status: "archived" },
    });
    expect(tolta.ok()).toBe(true);

    // 2. Il foglio della cottura: la confezione già gialla ha la casella, vuota
    const creata = await page.request.post("/api/v1/recipes", {
      data: {
        title: `Rimetti in lista e2e ${Date.now()}`,
        instructions: "1. Lessa gli asparagi.\n2. Unisci le fave.",
        servings: 2,
        source: "manual",
        ingredients: [
          { ingredient_id: asparagoId, role: "primary", quantity_text: "8 gambi" },
          { ingredient_id: faveId, role: "secondary", quantity_text: "100 g" },
        ],
      },
    });
    expect(creata.ok()).toBe(true);
    ricettaId = ((await creata.json()) as { id: string }).id;
    await page.goto(`/ricette/${ricettaId}`);
    await page.getByRole("button", { name: "Cucina", exact: true }).click();

    const tacche = page.getByRole("radiogroup", { name: /asparago/ });
    await expect(tacche.getByRole("radio", { name: "Quasi finito", exact: true })).toHaveAttribute(
      "aria-checked",
      "true"
    );
    const casella = page.getByRole("checkbox", { name: /Rimetti in lista asparago/ });
    await expect(casella).toBeVisible();
    await expect(casella).not.toBeChecked();
    await expect(page.getByRole("checkbox", { name: /Rimetti in lista fave/ })).toHaveCount(0);
    await senzaScorrimentoLaterale(page, "il foglio della cottura con una confezione gialla");
    for (const tema of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: tema });
      await fermo(page);
      expect(await testiIlleggibili(page), `foglio con la casella del giallo, tema ${tema}`).toEqual([]);
    }
    await page.emulateMedia({ colorScheme: "light" });

    await casella.click();
    await expect(casella).toBeChecked();
    await expect(tacche.getByRole("radio", { name: "Quasi finito", exact: true })).toHaveAttribute(
      "aria-checked",
      "true"
    );
    await page.getByRole("button", { name: "Ho cucinato", exact: true }).click();
    // per il testo: l'avviso unico tiene sempre la sua regione
    await expect(page.getByRole("status").filter({ hasText: /^Segnato\./ })).toHaveText(
      "Segnato. Una cosa è tornata in lista della spesa."
    );

    // la confezione è ancora gialla, e la voce in lista ha il motivo del giallo
    const dispensa = (await (await page.request.get("/api/v1/pantry")).json()) as {
      id: string;
      status: string;
    }[];
    expect(dispensa.find((voce) => voce.id === asparagoVoce)?.status).toBe("low");
    expect((await inLista(asparagoId)).map((voce) => voce.reason)).toEqual(["low_while_cooking"]);

    // 3. In Lista la nota del rientro lo dice
    await page.getByRole("link", { name: "Lista", exact: true }).click();
    await expect(
      page.locator("li", { hasText: "asparago" }).getByText("rientrata perché quasi finita cucinando")
    ).toBeVisible();
  } finally {
    for (const id of [asparagoId, faveId]) {
      for (const voce of await inLista(id)) {
        const tolta = await page.request.patch(`/api/v1/shopping-list/${voce.id}`, {
          data: { status: "archived" },
        });
        expect.soft(tolta.ok(), `archiviare la voce di lista ${voce.id}`).toBe(true);
      }
    }
    for (const id of confezioni) {
      const tolta = await page.request.patch(`/api/v1/pantry/${id}`, { data: { archived: true } });
      expect.soft(tolta.ok(), `archiviare la confezione ${id}`).toBe(true);
    }
    if (ricettaId) {
      const tolta = await page.request.patch(`/api/v1/recipes/${ricettaId}`, {
        data: { archived: true },
      });
      expect.soft(tolta.ok(), `eliminare la ricetta ${ricettaId}`).toBe(true);
    }
  }
});

test("Modifica con AI a 375px: il guasto è ambra, e il pannello e il modulo della variante si leggono nei due temi", async ({
  page,
}) => {
  const ricetta = await ricettaDiProva(page);
  try {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(`/ricette/${ricetta.id}`);
    const tasto = page
      .getByRole("toolbar", { name: "Azioni della ricetta" })
      .getByRole("button", { name: "Modifica con AI", exact: true });
    const scatola = (await tasto.boundingBox())!;
    expect(scatola.width).toBeGreaterThanOrEqual(44);
    expect(scatola.height).toBeGreaterThanOrEqual(44);

    await tasto.click();
    await page.getByLabel("Cosa vuoi cambiare?").fill("senza scamorza");
    // il 503 con la frase del backend si finge: così si misura la frase, qualunque sia
    // la chiave dello stack e2e (il modello qui non si chiama)
    await page.route(`**/api/v1/recipes/${ricetta.id}/ai-variant`, (route) =>
      route.fulfill({ status: 503, json: { code: "llm_credit", detail: AI_CREDITO } })
    );
    await page.getByRole("button", { name: "Proponi la variante", exact: true }).click();
    const guasto = page.getByText(`${AI_CREDITO} Questa ricetta resta com'è.`, { exact: true });
    await expect(guasto).toBeVisible();
    for (const tema of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: tema });
      await fermo(page);
      const misura = await contrastoAVideo(guasto);
      expect(misura.colore, `il guasto della variante non è ambra, tema ${tema}`).toBe(
        tema === "light" ? tokenDelTema("low") : tokenDelTemaScuro("low")
      );
      expect(await testiIlleggibili(page), `dettaglio col pannello della variante, tema ${tema}`).toEqual([]);
    }
    await page.emulateMedia({ colorScheme: "light" });
    await senzaScorrimentoLaterale(page, "il dettaglio col pannello della variante");

    // il modulo della variante: la proposta la costruisce il test (il modello qui non si chiama)
    await page.route(`**/api/v1/recipes/${ricetta.id}/ai-variant`, (route) =>
      route.fulfill({
        json: {
          title: `${ricetta.titolo} senza scamorza`, description: null,
          instructions: "1. Pulisci le verdure.\n2. Cuoci il farro.", servings: 2, cost: 2,
          ingredients: [
            {
              raw_name: "farro", role: "primary", quantity_text: "160 g", ingredient_id: ricetta.ids.farro,
              matched_name: "farro", confident: true, proposed_category: null,
            },
          ],
        } satisfies RecipeDraft,
      })
    );
    await page.getByRole("button", { name: "Proponi la variante", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Nuova variante" })).toBeVisible();
    for (const tema of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: tema });
      await fermo(page);
      expect(await testiIlleggibili(page), `modulo della variante, tema ${tema}`).toEqual([]);
    }
    await page.emulateMedia({ colorScheme: "light" });
    await senzaScorrimentoLaterale(page, "il modulo della variante");
  } finally {
    await ricetta.pulisci();
  }
});

test("il legame «Variante di «…»» sta sotto il titolo, è un bersaglio da pollice e si legge nei due temi", async ({
  page,
}) => {
  const ricetta = await ricettaDiProva(page);
  let varianteId: string | null = null;
  try {
    const titoloVariante = `${ricetta.titolo} variante`;
    const creata = await page.request.post("/api/v1/recipes", {
      data: {
        title: titoloVariante, instructions: "1. Cuoci il farro.", servings: 2,
        source: "ai", source_ref: "prompt: prova e2e", derived_from_id: ricetta.id,
        ingredients: [{ ingredient_id: ricetta.ids.farro, role: "primary", quantity_text: "160 g" }],
      },
    });
    expect(creata.ok()).toBe(true);
    varianteId = ((await creata.json()) as { id: string }).id;

    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(`/ricette/${varianteId}`);
    const titolo = page.getByRole("heading", { level: 1, name: titoloVariante });
    const legame = page.getByRole("link", { name: `Variante di «${ricetta.titolo}»`, exact: true });
    await expect(legame).toBeVisible();
    const sTitolo = (await titolo.boundingBox())!;
    const sLegame = (await legame.boundingBox())!;
    expect(sLegame.y, "il legame sta sotto il titolo").toBeGreaterThanOrEqual(sTitolo.y + sTitolo.height - 1);
    expect(sLegame.height).toBeGreaterThanOrEqual(44);
    for (const tema of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: tema });
      await fermo(page);
      expect(await testiIlleggibili(page), `dettaglio di una variante, tema ${tema}`).toEqual([]);
    }
    await page.emulateMedia({ colorScheme: "light" });
    await senzaScorrimentoLaterale(page, "il dettaglio di una variante");

    // eliminata l'originale, il legame lo dice
    const via = await page.request.patch(`/api/v1/recipes/${ricetta.id}`, { data: { archived: true } });
    expect(via.ok()).toBe(true);
    await page.reload();
    await expect(
      page.getByRole("link", { name: `Variante di «${ricetta.titolo}» (eliminata)`, exact: true })
    ).toBeVisible();
  } finally {
    if (varianteId) {
      const risposta = await page.request.patch(`/api/v1/recipes/${varianteId}`, {
        data: { archived: true },
      });
      expect.soft(risposta.ok(), `pulizia: la variante ${varianteId} non si è eliminata`).toBe(true);
    }
    await ricetta.pulisci();
  }
});

// --- Pulizie del 2026-10-13: i controlli spenti senza opacità, e il fuoco ---

/** Trattiene le richieste `metodo` verso `rotta` finché non si chiama la funzione che
 * restituisce: un controllo resta «in volo» per tutto il tempo che serve a misurarlo. */
async function trattieni(page: Page, rotta: string, metodo: string): Promise<() => void> {
  let rilascia!: () => void;
  const via = new Promise<void>((resolve) => (rilascia = resolve));
  await page.route(rotta, async (route) => {
    if (route.request().method() !== metodo) return route.continue();
    await via;
    return route.continue();
  });
  return rilascia;
}

/** Le proprietà calcolate che servono qui, così come il browser le dà. */
async function stileDi(elemento: Locator) {
  return elemento.evaluate((el) => {
    const s = el.ownerDocument.defaultView.getComputedStyle(el);
    return {
      opacita: s.opacity as string,
      colore: s.color as string,
      fondo: s.backgroundColor as string,
      accento: s.accentColor as string,
    };
  });
}

for (const tema of ["light", "dark"] as const) {
  test.describe(`controlli spenti senza opacità, tema ${tema === "light" ? "chiaro" : "scuro"}`, () => {
    test.use({ colorScheme: tema });

    test("in Lista la casella in volo è grigia e piena, nel suo quadrato da 44 px", async ({ page }) => {
      await expect(page.getByRole("link", { name: "Dispensa" })).toBeVisible();
      const creata = await page.request.post("/api/v1/shopping-list", {
        data: { raw_text: "prova casella spenta", ingredient_id: null },
      });
      expect(creata.ok()).toBe(true);
      const id = ((await creata.json()) as { id: string }).id;
      const rotta = `**/api/v1/shopping-list/${id}`;
      try {
        const rilascia = await trattieni(page, rotta, "PATCH");
        await page.goto("/lista");
        const casella = page.getByRole("checkbox", { name: "prova casella spenta" });
        const quadrato = (await casella.locator("xpath=..").boundingBox())!;
        expect(quadrato.width).toBeGreaterThanOrEqual(44);
        expect(quadrato.height).toBeGreaterThanOrEqual(44);

        const risposta = page.waitForResponse(
          (r) => r.request().method() === "PATCH" && r.url().includes(`/shopping-list/${id}`)
        );
        await casella.click();
        await expect(casella).toHaveAttribute("aria-disabled", "true");
        await fermo(page);
        const spenta = await stileDi(casella);
        expect(spenta.opacita).toBe("1");
        expect(spenta.accento).toBe(tokenIn(tema, "ink-faint"));

        rilascia();
        await risposta;
        await expect(casella).not.toHaveAttribute("aria-disabled", "true");
      } finally {
        await page.unroute(rotta);
        const pulizia = await page.request.patch(`/api/v1/shopping-list/${id}`, {
          data: { status: "archived" },
        });
        expect.soft(pulizia.ok(), `pulizia: la voce ${id} non si è archiviata`).toBe(true);
      }
    });

    test("in Dispensa le tacche e la scadenza in volo sono grigie, non sbiadite", async ({ page }) => {
      await expect(page.getByRole("link", { name: "Dispensa" })).toBeVisible();
      const trovati = (await (
        await page.request.get("/api/v1/ingredients/search?q=cavolfiore")
      ).json()) as { id: string; name: string }[];
      const cavolfiore = trovati.find((voce) => voce.name === "cavolfiore");
      expect(cavolfiore, "«cavolfiore» non è nel seme").toBeDefined();
      const creata = await page.request.post("/api/v1/pantry", {
        data: { ingredient_id: cavolfiore!.id, status: "available" },
      });
      expect(creata.ok()).toBe(true);
      const id = ((await creata.json()) as { id: string }).id;
      const rotta = `**/api/v1/pantry/${id}`;
      try {
        const rilascia = await trattieni(page, rotta, "PATCH");
        await page.goto("/dispensa");
        const tacche = page.getByRole("radiogroup", { name: /cavolfiore/ });
        await expect(tacche).toBeVisible();

        const risposta = page.waitForResponse(
          (r) => r.request().method() === "PATCH" && r.url().includes(`/pantry/${id}`)
        );
        await tacche.getByRole("radio", { name: "Quasi finito", exact: true }).click();
        await expect(tacche.getByRole("radio", { name: "Disponibile", exact: true })).toHaveAttribute(
          "aria-disabled",
          "true"
        );
        await fermo(page);
        for (const tacca of await tacche.getByRole("radio").all()) {
          expect((await stileDi(tacca)).opacita).toBe("1");
        }
        const accesa = tacche.locator("[data-lit=true] > span").first();
        expect((await stileDi(accesa)).fondo).toBe(tokenIn(tema, "on-disabled"));
        const scadenza = page.getByRole("button", { name: "+ scadenza per cavolfiore" });
        const spenta = await stileDi(scadenza);
        expect(spenta.opacita).toBe("1");
        expect(spenta.colore).toBe(tokenIn(tema, "ink-faint"));

        rilascia();
        await risposta;
        await expect(tacche.getByRole("radio", { name: "Disponibile", exact: true })).not.toHaveAttribute(
          "aria-disabled",
          "true"
        );
      } finally {
        await page.unroute(rotta);
        const pulizia = await page.request.patch(`/api/v1/pantry/${id}`, { data: { archived: true } });
        expect.soft(pulizia.ok(), `pulizia: la confezione ${id} non si è archiviata`).toBe(true);
      }
    });
  });
}

// S4, fetta 1: la sezione «Valori nutrizionali» con un alimento scelto e le vitamine
// aperte, poi la ricerca della correzione con un risultato scelto (e il perché sotto
// «Salva l'alimento»), nei due temi. Lo stack ha la tabella CIQUAL di prova (piano
// `2026-10-13-s4-ciqual.md`); la scelta si toglie alla fine.
for (const tema of ["light", "dark"] as const) {
  test.describe(`i valori nutrizionali in Anagrafica, tema ${tema === "light" ? "chiaro" : "scuro"} (S4)`, () => {
    test.use({ colorScheme: tema, viewport: { width: 375, height: 812 } });

    test("ogni testo della sezione e della ricerca sta sopra 4,5:1", async ({ page }) => {
      await expect(page.getByRole("link", { name: "Ricette", exact: true })).toBeVisible();
      const trovati = (await (
        await page.request.get("/api/v1/ingredients/search?q=pomodoro")
      ).json()) as Ingredient[];
      const pomodoro = trovati.find((voce) => voce.name === "pomodoro")!;
      const percorso = `/api/v1/ingredients/${pomodoro.id}/nutrition`;
      try {
        expect((await page.request.put(percorso, { data: { ciqual_code: "90001" } })).ok()).toBe(true);
        await page.goto(`/anagrafica/ingrediente/${pomodoro.id}`);
        await expect(page.getByRole("cell", { name: "18 kcal", exact: true })).toBeVisible();
        await page.getByText("Vitamine e minerali (3)", { exact: true }).click();
        await page.waitForLoadState("networkidle");
        expect(await testiIlleggibili(page)).toEqual([]);

        await page.getByRole("button", { name: "Cambia alimento", exact: true }).click();
        await page.getByLabel("Cerca nella tabella CIQUAL", { exact: true }).fill("tomate");
        await page.getByRole("radio", { name: "Tomate, crue", exact: true }).check();
        await expect(page.getByText("È già il suo alimento: scegline un altro.")).toBeVisible();
        expect(await testiIlleggibili(page)).toEqual([]);
      } finally {
        expect.soft((await page.request.delete(percorso)).ok(), "pulizia").toBe(true);
      }
    });
  });
}

test("lo stepper delle porzioni da tastiera: arrivato a 1, il fuoco passa al «+»", async ({ page }) => {
  // in Chromium un pulsante che diventa `disabled` perde il fuoco davvero: jsdom no
  await page.getByRole("link", { name: "Ricette", exact: true }).click();
  await page.getByRole("link", { name: /Pasta al pomodoro/ }).first().click();
  const meno = page.getByRole("button", { name: "Una porzione in meno" });
  const piu = page.getByRole("button", { name: "Una porzione in più" });
  await expect(meno).toBeEnabled();
  await meno.focus();
  await page.keyboard.press("Enter");
  await expect(meno).toBeDisabled();
  await expect(piu).toBeFocused();
});

test("nel foglio della cottura la casella «Rimetti in lista» è un bersaglio da 44 px", async ({ page }) => {
  const ricetta = await ricettaDiProva(page);
  try {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(`/ricette/${ricetta.id}`);
    await page.getByRole("button", { name: "Cucina", exact: true }).click();
    const radicchio = page.getByRole("radiogroup", { name: /radicchio/ });
    await radicchio.getByRole("radio", { name: "Finito", exact: true }).click();
    const casella = page.getByRole("checkbox", { name: /Rimetti in lista radicchio/ });
    await expect(casella).toBeChecked();
    const quadrato = (await casella.locator("xpath=..").boundingBox())!;
    expect(quadrato.width).toBeGreaterThanOrEqual(44);
    expect(quadrato.height).toBeGreaterThanOrEqual(44);
    await page.getByRole("button", { name: "Annulla", exact: true }).click();
  } finally {
    await ricetta.pulisci();
  }
});

test("il campo «Quanto ne fai?» e la dose fissata si leggono nei due temi, coi bersagli da pollice (R2)", async ({
  page,
}) => {
  // jsdom non calcola il CSS: la sottolineatura, i 44 px senza alzare la riga e il
  // contrasto del campo dentro la scheda si vedono solo qui. La vista riscalata non scrive
  // niente: la ricetta del seme basta, ed è letta e basta.
  await page.setViewportSize({ width: 375, height: 812 });
  await page.getByRole("link", { name: "Ricette", exact: true }).click();
  await page.getByRole("link", { name: /Pasta al pomodoro/ }).first().click();

  const dose = page.getByRole("button", { name: "180 g: riscala da pasta" });
  expect((await dose.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await expect(dose).toHaveCSS("text-decoration-style", "dotted");
  await dose.click();
  const campo = page.getByRole("textbox", { name: "Quanto ne fai?" });
  await expect(campo).toBeFocused();
  for (const [nome, bersaglio] of [
    ["la casella", campo],
    ["Riscala", page.getByRole("button", { name: "Riscala", exact: true })],
    ["Annulla", page.getByRole("button", { name: "Annulla", exact: true })],
  ] as const) {
    expect((await bersaglio.boundingBox())!.height, nome).toBeGreaterThanOrEqual(44);
  }
  for (const tema of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: tema });
    await fermo(page);
    expect(await testiIlleggibili(page), `il campo aperto, tema ${tema}`).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: "light" });
  await senzaScorrimentoLaterale(page, "il dettaglio col campo «Quanto ne fai?» aperto");

  // «Pasta al pomodoro» del seme è per 2, con 180 g di pasta: 135 g sono «≈ 1,5»
  await campo.fill("135");
  await page.getByRole("button", { name: "Riscala", exact: true }).click();
  await expect(page.getByText("≈ 1,5", { exact: true })).toBeVisible();
  const torna = page.getByRole("button", { name: "Torna alle dosi della ricetta" });
  expect((await torna.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  for (const tema of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: tema });
    await fermo(page);
    expect(await testiIlleggibili(page), `la dose fissata, tema ${tema}`).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: "light" });
  await senzaScorrimentoLaterale(page, "il dettaglio riscalato da una dose");

  await torna.click();
  await expect(page.getByRole("button", { name: "180 g: riscala da pasta" })).toBeVisible();
});

test("la nota di una riga della ricetta si legge nei due temi", async ({ page }) => {
  // La nota nasce dalla pulizia delle dosi dell'import (spec 2026-10-13): il seme non ne
  // ha, quindi `perOgniLuogo` non la vede. Una ricetta con la nota, scritta con
  // `page.request`, e tolta alla fine.
  await expect(page.getByLabel("Aggiungi alla lista")).toBeVisible();
  const farro = (
    (await (await page.request.get("/api/v1/ingredients/search?q=farro")).json()) as {
      id: string;
      name: string;
    }[]
  ).find((voce) => voce.name === "farro");
  expect(farro, "«farro» non è nel seme").toBeDefined();
  const creata = await page.request.post("/api/v1/recipes", {
    data: {
      title: `Nota e2e ${Date.now()}`,
      instructions: "Cuoci.",
      servings: 2,
      source: "manual",
      ingredients: [
        { ingredient_id: farro!.id, role: "primary", quantity_text: "160 g", note: "da sciacquare" },
      ],
    },
  });
  expect(creata.ok()).toBe(true);
  const id = ((await creata.json()) as { id: string }).id;
  try {
    await page.goto(`/ricette/${id}`);
    await expect(page.getByText("da sciacquare", { exact: true })).toBeVisible();
    for (const tema of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: tema });
      await fermo(page);
      expect(await testiIlleggibili(page), `dettaglio con la nota, tema ${tema}`).toEqual([]);
    }
    await page.emulateMedia({ colorScheme: "light" });
  } finally {
    const tolta = await page.request.patch(`/api/v1/recipes/${id}`, { data: { archived: true } });
    expect.soft(tolta.ok(), `pulizia: la ricetta ${id} non si è eliminata`).toBe(true);
  }
});

test("le pagine scartate della coda d'import: bersagli da pollice, niente di lato a 375px, leggibili nei due temi", async ({
  page,
}) => {
  await expect(page.getByRole("link", { name: "Dispensa" })).toBeVisible();
  await page.setViewportSize({ width: 375, height: 812 });
  // L'elenco finto: il seme non ha pagine scartate, e qui si misura solo come si vedono.
  // Un indirizzo lungo senza titolo e un titolo lungo con le cotture che aspettano: i due
  // casi che a 375px potrebbero spingere la pagina di lato
  await page.route("**/api/v1/imports/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/imports/pages/skipped"))
      return route.fulfill({
        json: {
          total: 2,
          pages: [
            {
              id: "e2e-vuota",
              url: "https://e2e.invalid/scartate/una-pagina-senza-ricetta-con-un-indirizzo-molto-lungo.html",
              title: null,
              cause: "unreadable",
              non_food_name: null,
              requeueable: false,
              waiting_cooking_events: 0,
              blocking_terms: [],
              blocking_total: 0,
            },
            {
              id: "e2e-torta",
              url: "https://e2e.invalid/scartate/torta.html",
              title: "Torta della nonna con crema pasticcera, pinoli tostati e scorza di limone",
              cause: "non_food",
              non_food_name: "Carta forno",
              requeueable: true,
              waiting_cooking_events: 2,
              blocking_terms: [
                { id: "e2e-t1", name: "carta forno con un nome molto lungo da misurare a 375px" },
                { id: "e2e-t2", name: "alluminio" },
              ],
              blocking_total: 4,
            },
          ],
        },
      });
    if (url.pathname.endsWith("/imports/terms")) return route.fulfill({ json: [] });
    if (url.pathname.endsWith("/imports/status"))
      return route.fulfill({
        json: { fetched: 2, pending_recipes: 0, imported: 0, skipped: 2, pending_terms: 0 },
      });
    return route.fallback();
  });
  await page.goto("/ricette/importa");

  const titolo = page.getByRole("button", { name: "Scartate (2)", exact: true });
  await expect(titolo).toBeVisible();
  expect((await titolo.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await titolo.click();

  for (const bersaglio of [
    page.getByRole("button", { name: /^Rimetti in coda/ }),
    page.getByRole("link", { name: /^Apri la pagina/ }),
  ]) {
    await bersaglio.scrollIntoViewIfNeeded();
    await expect(bersaglio).toBeInViewport({ ratio: 1 });
    expect((await bersaglio.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  const scrollWidth = await page.evaluate<number>("document.documentElement.scrollWidth");
  const clientWidth = await page.evaluate<number>("document.documentElement.clientWidth");
  expect(scrollWidth, "la coda con le scartate scorre di lato").toBeLessThanOrEqual(clientWidth);

  for (const tema of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: tema });
    await fermo(page);
    expect(await testiIlleggibili(page), `scartate aperte, tema ${tema}`).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: "light" });
});

test("il modulo della ricetta: la nota e l'avviso del non alimentare si leggono nei due temi (piano 20)", async ({
  page,
}) => {
  await expect(page.getByRole("link", { name: "Dispensa" })).toBeVisible();
  await page.setViewportSize({ width: 375, height: 812 });

  async function leggibile(dove: string) {
    for (const tema of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: tema });
      await fermo(page);
      expect(await testiIlleggibili(page), `${dove}, tema ${tema}`).toEqual([]);
    }
    await page.emulateMedia({ colorScheme: "light" });
  }

  // niente si salva: la riga vive nel modulo, e il passo del non alimentare si chiude
  await page.goto("/ricette/nuova-ai");
  await page.getByLabel("Aggiungi un ingrediente").fill("zz prova nota");
  await page.getByRole("button", { name: "Aggiungi «zz prova nota»" }).click();
  await page.getByRole("button", { name: "Aggiungi alla ricetta", exact: true }).click();
  const aggiungiNota = page.getByRole("button", { name: "Aggiungi una nota: zz prova nota" });
  await expect(aggiungiNota).toBeVisible();
  await leggibile("modulo con «Aggiungi una nota»");

  await aggiungiNota.click();
  await page.getByLabel("Nota per zz prova nota").fill("da grattugiare");
  await leggibile("modulo con la nota aperta");

  await page.getByLabel("Aggiungi un ingrediente").fill("detersivo per i piatti");
  await page.getByRole("button", { name: "Aggiungi «detersivo per i piatti»" }).click();
  await expect(page.getByText(/un non alimentare: una ricetta non può averlo/)).toBeVisible();
  await expect(page.getByText("Cambia il nome: questo è un non alimentare.")).toBeVisible();
  await leggibile("passo del nome col non alimentare");
  await page.getByRole("button", { name: "Annulla", exact: true }).click();
});

// --- Pulizie del 2026-10-13: le parole a video ---

test("nel foglio della cottura una confezione senza prodotto si legge con la maiuscola", async ({ page }) => {
  // «porro» del seme entra in dispensa senza prodotto (ricettaDiProva): il titolo della sua
  // confezione è il nome dell'ingrediente, e apre la riga (spec T3 §4.7)
  const ricetta = await ricettaDiProva(page);
  try {
    await page.goto(`/ricette/${ricetta.id}`);
    await page.getByRole("button", { name: "Cucina", exact: true }).click();
    const porro = page.getByRole("radiogroup", { name: /porro/ });
    await expect(porro).toBeVisible();
    const riga = page.getByRole("listitem").filter({ has: porro });
    await expect(riga.getByText("Porro", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Annulla", exact: true }).click();
  } finally {
    await ricetta.pulisci();
  }
});

// R5: i sostituti nei due temi, a 375 px. Nessuna scrittura: le risposte dell'AI si
// fingono deviando le letture, perché lo stack e2e non ha la chiave. La ricetta è quella
// di `ricettaDiProva`, che toglie da sé quel che mette.
test("i sostituti a 375px: il pannello, il modulo e la sezione in Anagrafica si leggono nei due temi", async ({ page }) => {
  const ricetta = await ricettaDiProva(page);
  try {
    await page.setViewportSize({ width: 375, height: 812 });
    const risposta = {
      ingredient_id: ricetta.ids.carciofo, ingredient_name: "carciofo", context: "salato",
      scope: "general", verdict: "substitutes", decided_by: "ai", ai_failed: false, ai_notice: null,
      substitutes: [
        { ingredient_id: ricetta.ids.radicchio, name: "radicchio", note: "cotto a parte",
          availability: "available", satisfied: true },
        { ingredient_id: ricetta.ids.porro, name: "porro", note: null, availability: "low", satisfied: false },
      ],
    };
    await page.route(
      new RegExp(`/api/v1/recipes/${ricetta.id}/substitutes/${ricetta.ids.carciofo}$`),
      (route) => route.fulfill({ json: risposta })
    );
    await page.goto(`/ricette/${ricetta.id}`);
    await page.getByRole("button", { name: "Sostituisci carciofo" }).click();
    await expect(page.getByText("Suggerito dall'AI per i piatti salati.")).toBeVisible();
    for (const tema of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: tema });
      await fermo(page);
      expect(await testiIlleggibili(page), `il pannello dei sostituti, tema ${tema}`).toEqual([]);
    }
    await page.emulateMedia({ colorScheme: "light" });
    for (const nome of ["Sostituisci carciofo", "Non va bene qui"]) {
      const scatola = (await page.getByRole("button", { name: nome }).boundingBox())!;
      expect(scatola.height, nome).toBeGreaterThanOrEqual(44);
      expect(scatola.width, nome).toBeGreaterThanOrEqual(44);
    }

    // il modulo aperto: le pastiglie, le note, i pulsanti
    await page.getByRole("button", { name: "Non va bene qui" }).click();
    await expect(page.getByRole("radio", { name: "Un altro ingrediente" })).toBeChecked();
    for (const tema of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: tema });
      await fermo(page);
      expect(await testiIlleggibili(page), `il modulo dei sostituti, tema ${tema}`).toEqual([]);
    }
    await page.emulateMedia({ colorScheme: "light" });
    await senzaScorrimentoLaterale(page, "il modulo dei sostituti");

    // in Anagrafica: una voce dell'AI da rivedere, una senza risposta, le correzioni
    await page.route(
      new RegExp(`/api/v1/ingredients/${ricetta.ids.carciofo}/substitutes$`),
      (route) =>
        route.fulfill({
          json: {
            ingredient_id: ricetta.ids.carciofo, recipe_overrides: 2,
            contexts: [
              { context: "salato", recipes: 12, verdict: "omit", decided_by: "ai", substitutes: [] },
              { context: "dolce", recipes: 1, verdict: null, decided_by: null, substitutes: [] },
            ],
          },
        })
    );
    await page.goto(`/anagrafica/ingrediente/${ricetta.ids.carciofo}`);
    await expect(page.getByText("Deciso dall'AI: da rivedere.")).toBeVisible();
    for (const tema of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: tema });
      await fermo(page);
      expect(await testiIlleggibili(page), `la sezione dei sostituti, tema ${tema}`).toEqual([]);
    }
    await page.emulateMedia({ colorScheme: "light" });
    for (const nome of ["Va bene così: nei piatti salati", "Correggi: nei piatti salati", "Scrivi tu: nei dolci"]) {
      expect((await page.getByRole("button", { name: nome }).boundingBox())!.height, nome).toBeGreaterThanOrEqual(44);
    }
    await senzaScorrimentoLaterale(page, "la sezione dei sostituti");

    // l'AI non risponde: la frase del guasto sopra «Nessun suggerimento ancora.», con
    // «Riprova» e «Scrivi tu». Il pannello legge la risposta salvata e, se non ha un
    // verdetto, la chiede all'AI (`/ask`): si fingono tutte e due, così la frase misurata
    // è quella della finta e non dipende dalla chiave dello stack
    const vuota = { ...risposta, scope: null, verdict: null, decided_by: null, substitutes: [] };
    await page.route(
      new RegExp(`/api/v1/recipes/${ricetta.id}/substitutes/${ricetta.ids.carciofo}$`),
      (route) => route.fulfill({ json: vuota })
    );
    await page.route(
      new RegExp(`/api/v1/recipes/${ricetta.id}/substitutes/${ricetta.ids.carciofo}/ask$`),
      (route) => route.fulfill({ json: { ...vuota, ai_failed: true, ai_notice: AI_CREDITO } })
    );
    await page.goto(`/ricette/${ricetta.id}`);
    await page.getByRole("button", { name: "Sostituisci carciofo" }).click();
    const frase = page.getByText(AI_CREDITO, { exact: true });
    await expect(frase).toBeVisible();
    await expect(page.getByText("Nessun suggerimento ancora.")).toBeVisible();
    for (const tema of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: tema });
      await fermo(page);
      const misura = await contrastoAVideo(frase);
      expect(misura.colore, `il guasto dei sostituti non è ambra, tema ${tema}`).toBe(
        tema === "light" ? tokenDelTema("low") : tokenDelTemaScuro("low")
      );
      expect(await testiIlleggibili(page), `i sostituti senza risposta, tema ${tema}`).toEqual([]);
    }
    await page.emulateMedia({ colorScheme: "light" });
  } finally {
    await ricetta.pulisci();
  }
});

// S4, fetta 2: il pannello «Valori nutrizionali» del dettaglio aperto, con una riga contata
// e le altre fuori dal conto, e in Anagrafica «Pesi per unità» col campo dei grammi aperto,
// nei due temi. La scelta dell'alimento si toglie alla fine.
for (const tema of ["light", "dark"] as const) {
  test.describe(`i valori di una ricetta e i pesi, tema ${tema === "light" ? "chiaro" : "scuro"} (S4)`, () => {
    test.use({ colorScheme: tema, viewport: { width: 375, height: 812 } });

    test("ogni testo del pannello e dei pesi sta sopra 4,5:1", async ({ page }) => {
      await expect(page.getByRole("link", { name: "Ricette", exact: true })).toBeVisible();
      const cerca = async (nome: string) =>
        ((await (await page.request.get(`/api/v1/ingredients/search?q=${encodeURIComponent(nome)}`)).json()) as Ingredient[]).find(
          (voce) => voce.name === nome
        )!;
      const pasta = await cerca("pasta");
      const aglio = await cerca("aglio");
      const scelta = `/api/v1/ingredients/${pasta.id}/nutrition`;
      try {
        expect((await page.request.put(scelta, { data: { ciqual_code: "90003" } })).ok()).toBe(true);
        await page.goto("/ricette");
        await page.getByRole("link", { name: /Pasta al pomodoro/ }).first().click();
        await page.getByRole("button", { name: "Mostra i valori nutrizionali", exact: true }).click();
        await expect(page.getByText(/^Contate 1 riga su|^Contata 1 riga su/)).toBeVisible();
        await page.waitForLoadState("networkidle");
        expect(await testiIlleggibili(page)).toEqual([]);

        await page.goto(`/anagrafica/ingrediente/${aglio.id}`);
        await page.getByRole("button", { name: "Correggi il peso di 1 spicchio", exact: true }).click();
        await expect(page.getByText("Scrivi un numero di grammi più grande di zero.")).toBeVisible();
        expect(await testiIlleggibili(page)).toEqual([]);
      } finally {
        expect.soft((await page.request.delete(scelta)).ok(), "pulizia").toBe(true);
      }
    });
  });
}

// H2, «Attività». Il telefono non c'è: il corpo di HC Webhook lo manda la prova, con la chiave
// creata dalla rotta (la sessione della prova la apre). Un totale dei passi, una finestra di
// 15 minuti che non si salva (per misurare l'avviso ambra del problema), una camminata, una
// pesata, il sonno che Spena non usa. Vedi `frontend/e2e/attivita.spec.ts`.
test("attività e collegamento a 375px: i testi si leggono nei due temi, e niente scorre di lato", async ({
  page,
}) => {
  // il `beforeEach` tocca «Entra» ma non aspetta la risposta: la prima `page.request` qui
  // sotto partirebbe prima del cookie di sessione e tornerebbe 401
  await expect(page.getByRole("link", { name: "Dispensa" })).toBeVisible();
  await page.setViewportSize({ width: 375, height: 812 });
  const creata = await page.request.post("/api/v1/activity/token");
  expect(creata.status()).toBe(201);
  const { token } = (await creata.json()) as { token: string };
  const giorno = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome" }).format(
    new Date(Date.now() - 86_400_000)
  );
  const inviato = await page.request.post("/api/v1/activity/hc-webhook", {
    headers: { "X-Spena-Token": token },
    data: {
      timestamp: new Date().toISOString(),
      // dalla 1.9.23 HC Webhook lo mette in ogni corpo
      timezone: "Europe/Rome",
      steps: [
        { count: 6789, start_time: `${giorno}T08:00:00.123Z`, end_time: `${giorno}T20:00:00.456Z` },
        { count: 120, start_time: `${giorno}T06:00:00Z`, end_time: `${giorno}T06:15:00Z` },
      ],
      exercise: [
        {
          type: "79",
          title: "Giro del parco",
          start_time: `${giorno}T15:00:00Z`,
          end_time: `${giorno}T15:20:00Z`,
          metadata: { data_origin: "com.sec.android.app.shealth" },
        },
      ],
      weight: [{ kilograms: 81.7, time: `${giorno}T05:00:00Z` }],
      sleep: [{ session_end_time: `${giorno}T05:00:00Z`, duration_seconds: 25200, stages: [] }],
    },
  });
  expect(inviato.status()).toBe(200);

  await page.goto("/attivita");
  await expect(page.getByRole("list", { name: "Passi degli ultimi 7 giorni" })).toBeVisible();
  await expect(page.getByRole("alert").filter({ hasText: "Passi non salvati" })).toBeVisible();
  for (const tema of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: tema });
    await fermo(page);
    expect(await testiIlleggibili(page), `«Attività», tema ${tema}`).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: "light" });
  await senzaScorrimentoLaterale(page, "«Attività»");

  // il collegamento con la chiave appena creata: i tre campi da copiare a video
  await page.goto("/attivita/collega");
  await page.getByRole("button", { name: "Rigenera la chiave" }).click();
  await page.getByRole("button", { name: "Rigenera", exact: true }).click();
  await expect(page.getByLabel("Intestazioni (JSON)", { exact: true })).toBeVisible();
  for (const tema of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: tema });
    await fermo(page);
    expect(await testiIlleggibili(page), `il collegamento, tema ${tema}`).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: "light" });
  await senzaScorrimentoLaterale(page, "il collegamento");
});

// H1, le spese dell'AI. Lo stack e2e non ha spese (la chiave API è vuota): le
// semina `backend/tests/e2e_spese.py` nel container del backend, nessuna rete, e le toglie.
// Vedi `frontend/e2e/spese.spec.ts`.
function aiutanteSpese(comando: "seed" | "clean"): string {
  const uscita = execFileSync(
    "docker",
    [...COMPOSE_E2E, "exec", "-T", "backend", "python", "tests/e2e_spese.py", comando],
    { cwd: RADICE, encoding: "utf8" }
  );
  return uscita.trim().split("\n").pop() ?? "";
}

/** Il contrasto WCAG 1.4.11 di un segno SVG: il suo `fill` calcolato contro il fondo del
 * primo antenato che ne dipinge uno (la scheda). `contrastoSegno` legge il
 * `backgroundColor`, che un `<rect>` non ha: per il resto è la stessa risalita. */
async function contrastoRiempimento(segno: Locator) {
  return segno.evaluate((el) => {
    const view = el.ownerDocument.defaultView;
    const canali = (colore: string) => (colore.match(/[\d.]+/g) ?? []).map(Number);
    const luminanza = (colore: string) => {
      const [r, g, b] = canali(colore).map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };

    const proprio = view.getComputedStyle(el).fill;
    let fondo: string | null = null;
    for (let nodo = el.parentElement; nodo; nodo = nodo.parentElement) {
      const stile = view.getComputedStyle(nodo);
      const alfa = canali(stile.backgroundColor)[3] ?? 1;
      if (alfa > 0) {
        fondo = stile.backgroundColor;
        break;
      }
    }

    const a = luminanza(proprio);
    const b = luminanza(fondo ?? "rgb(255, 255, 255)");
    return {
      colore: proprio as string,
      fondo: fondo as string | null,
      rapporto: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
    };
  });
}

test("le spese dell'AI a 375px: barre e colonne si distinguono dalla scheda, e i testi si leggono, nei due temi", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  aiutanteSpese("clean");
  aiutanteSpese("seed");
  try {
    await page.goto("/spese-ai");
    await page.getByRole("group", { name: "Periodo" }).getByRole("button", { name: "Ultimi 30 giorni" }).click();
    const barra = page.locator("[data-bar]").first();
    const colonna = page.locator("[data-day]").first();
    await expect(colonna).toBeVisible();
    await expect(barra).toBeVisible();

    for (const tema of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: tema });
      await fermo(page);
      const scheda = tema === "light" ? tokenDelTema("card") : tokenDelTemaScuro("card");
      const verde = tema === "light" ? tokenDelTema("brand") : tokenDelTemaScuro("brand");
      for (const [nome, segno] of [
        ["la barra di una sezione", barra],
        ["la colonna di un giorno", colonna],
      ] as const) {
        const misura = await contrastoRiempimento(segno);
        expect(misura.colore, `${nome}, tema ${tema}`).toBe(verde);
        expect(misura.fondo, `${nome}, tema ${tema}`).toBe(scheda);
        expect(misura.rapporto, `${nome} su --color-card, tema ${tema}`).toBeGreaterThanOrEqual(3);
      }
      expect(await testiIlleggibili(page), `le spese dell'AI, tema ${tema}`).toEqual([]);
    }
    await page.emulateMedia({ colorScheme: "light" });
    await senzaScorrimentoLaterale(page, "le spese dell'AI");
  } finally {
    try {
      aiutanteSpese("clean");
    } catch (guasto) {
      expect.soft(false, `pulizia: non sono riuscito a togliere le spese seminate (${guasto})`).toBe(true);
    }
  }
});

test("gli utensili a 375px: un nome lungo con la nota e la correzione aperta si leggono nei due temi, e niente scorre di lato", async ({
  page,
}) => {
  // lo stato vuoto lo misura `perOgniLuogo` (`/utensili` è in SCHERMATE); qui l'elenco
  // pieno e la correzione aperta, che solo questa prova apre. L'utensile si crea con
  // `page.request` e si toglie alla fine
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(page.getByLabel("Aggiungi alla lista")).toBeVisible();
  const nome = "padella antiaderente in alluminio pressofuso per induzione";
  const creato = await page.request.post("/api/v1/utensils", {
    data: { name: nome, note: "da 28 cm, con il coperchio di vetro" },
  });
  expect(creato.ok()).toBe(true);
  const id = ((await creato.json()) as { id: string }).id;
  try {
    await page.goto("/utensili");
    // il nome e la nota stanno nello stesso elemento: si cerca la riga
    await expect(page.getByRole("listitem").filter({ hasText: nome })).toBeVisible();
    for (const tema of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: tema });
      await fermo(page);
      expect(await testiIlleggibili(page), `utensili, tema ${tema}`).toEqual([]);
    }
    await senzaScorrimentoLaterale(page, "gli utensili con un nome lungo");
    await page.getByRole("button", { name: `Correggi «${nome}»` }).click();
    await expect(page.getByLabel("Nome", { exact: true })).toHaveValue(nome);
    for (const tema of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: tema });
      await fermo(page);
      expect(await testiIlleggibili(page), `utensili, correzione aperta, tema ${tema}`).toEqual([]);
    }
    await senzaScorrimentoLaterale(page, "la correzione di un utensile");
    await page.emulateMedia({ colorScheme: "light" });
  } finally {
    const tolto = await page.request.delete(`/api/v1/utensils/${id}`);
    expect.soft(tolto.ok(), `pulizia: l'utensile ${id} non si è tolto`).toBe(true);
  }
});

test("la settimana dei pasti a 375 px: si legge nei due temi, oggi si distingue, niente scorre di lato", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(page.getByLabel("Aggiungi alla lista")).toBeVisible();
  const creati: string[] = [];
  const crea = async (data: Record<string, unknown>) => {
    const risposta = await page.request.post("/api/v1/meals", { data });
    expect(risposta.ok()).toBe(true);
    const id = ((await risposta.json()) as { id: string }).id;
    creati.push(id);
    return id;
  };
  try {
    await crea({
      day: giornoDiRoma(0),
      slot: "lunch",
      dish: "Pasta al pomodoro e basilico di prova",
      sides: "insalata · pane · una banana",
    });
    const passata = "2026-01-05";
    const pranzoLunedi = await crea({ day: passata, slot: "lunch", dish: "Bozza di prova", status: "draft" });
    await crea({ day: passata, slot: "dinner", dish: "Pizzeria di prova", away: true });
    // un avanzo del pranzo di lunedì (un fuori casa non può essere l'origine di un avanzo)
    await crea({ day: "2026-01-06", slot: "lunch", dish: "Avanzo di prova", leftover_of_id: pranzoLunedi });

    for (const indirizzo of ["/pasti", `/pasti?settimana=${passata}`]) {
      for (const tema of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: tema });
        await page.goto(indirizzo);
        await expect(page.getByRole("heading", { name: "Pasti", level: 1 })).toBeVisible();
        await fermo(page);
        expect(await testiIlleggibili(page), `${indirizzo}, tema ${tema}`).toEqual([]);
        const misura = await page.evaluate<{ s: number; c: number }>(
          "({ s: document.documentElement.scrollWidth, c: document.documentElement.clientWidth })"
        );
        expect(misura.s, `${indirizzo}, tema ${tema}: scorre di lato`).toBeLessThanOrEqual(misura.c);
        if (indirizzo === "/pasti") {
          const sfondi = await page.evaluate<{ oggi: string; altro: string }>(
            `(() => {
              const oggi = document.querySelector('[aria-current="date"]').closest('li');
              const altro = [...oggi.parentElement.children].find((li) => li !== oggi);
              return {
              oggi: getComputedStyle(oggi).backgroundColor,
              altro: getComputedStyle(altro).backgroundColor,
              };
            })()`
          );
          const sfondoOggi = sfondi.oggi;
          const sfondoAltro = sfondi.altro;
          expect(sfondoOggi, `oggi non si distingue, tema ${tema}`).not.toBe(sfondoAltro);
        } else {
          await expect(page.getByText("Non registrata", { exact: true })).toBeVisible();
          await expect(page.getByText("Fuori casa", { exact: true })).toBeVisible();
          await expect(page.getByText("Avanzo", { exact: true })).toBeVisible();
        }
      }
    }
    await page.emulateMedia({ colorScheme: "light" });
  } finally {
    for (const id of creati.reverse()) {
      const tolto = await page.request.delete(`/api/v1/meals/${id}`);
      expect.soft([200, 204, 404], `pulizia: il pasto ${id} non si è tolto`).toContain(tolto.status());
    }
  }
});

test("il piatto con la ricetta a 375 px, nei due temi", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(page.getByLabel("Aggiungi alla lista")).toBeVisible();
  const trovate = (await (await page.request.get("/api/v1/ingredients/search?q=uova")).json()) as {
    id: string;
    name: string;
  }[];
  const uova = trovate.find((voce) => voce.name === "uova") ?? trovate[0];
  expect(uova, "nessun ingrediente «uova» nel seme").toBeDefined();
  const pasto = await page.request.post("/api/v1/meals", {
    data: { day: giornoDiRoma(4), slot: "dinner", dish: "Frittata di prova stile" },
  });
  expect(pasto.ok()).toBe(true);
  const pastoId = ((await pasto.json()) as { id: string }).id;
  try {
    const ricetta = await page.request.post("/api/v1/recipes", {
      data: {
        title: "Frittata di prova stile",
        instructions: "Sbatti le uova, cuoci in padella.",
        servings: 1,
        source: "manual",
        meal_id: pastoId,
        ingredients: [{ ingredient_id: uova.id, role: "primary", quantity_text: "3" }],
      },
    });
    expect(ricetta.ok()).toBe(true);
    for (const tema of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: tema });
      await page.goto(`/pasti/${pastoId}`);
      const salva = page.getByRole("button", { name: "Salva nel ricettario" });
      await expect(salva).toBeVisible();
      await fermo(page);
      expect(await testiIlleggibili(page), `il piatto, tema ${tema}`).toEqual([]);
      await senzaScorrimentoLaterale(page, `il piatto, tema ${tema}`);
      const alto = (await salva.boundingBox())?.height ?? 0;
      expect(alto, "«Salva nel ricettario» è troppo basso").toBeGreaterThanOrEqual(44);
      await expect(page.getByRole("button", { name: /Cucina/ })).toHaveCount(0);
    }
    await page.emulateMedia({ colorScheme: "light" });
  } finally {
    const tolto = await page.request.delete(`/api/v1/meals/${pastoId}`);
    expect.soft([200, 204, 404], `pulizia: il pasto ${pastoId} non si è tolto`).toContain(tolto.status());
  }
});

/** Lancia l'aiutante della chat del piatto nel container del backend e torna la sua ultima riga. */
function aiutanteChat(comando: "seed" | "clean"): string {
  const uscita = execFileSync(
    "docker",
    [...COMPOSE_E2E, "exec", "-T", "backend", "python", "tests/e2e_chat.py", comando],
    { cwd: RADICE, encoding: "utf8" }
  );
  return uscita.trim().split("\n").pop() ?? "";
}

test("la chat del piatto a 375 px, con la modifica evidenziata, nei due temi", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(page.getByLabel("Aggiungi alla lista")).toBeVisible();
  const seminato = JSON.parse(aiutanteChat("seed")) as { meal_change: string; meal_failed: string };
  try {
    for (const tema of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: tema });
      await page.goto(`/pasti/${seminato.meal_change}`);
      const annulla = page.getByRole("button", { name: "Annulla", exact: true });
      await expect(annulla).toBeVisible();
      await fermo(page);
      expect(await testiIlleggibili(page), `la chat con la modifica, tema ${tema}`).toEqual([]);
      await senzaScorrimentoLaterale(page, `la chat con la modifica, tema ${tema}`);
      const alto = (await annulla.boundingBox())?.height ?? 0;
      expect(alto, "«Annulla» è troppo basso").toBeGreaterThanOrEqual(44);
      // La tinta sta sulla prima linea della riga cambiata, non sul `<li>`: il campo della
      // dose e il pannello «Sostituisci», che stanno nel `<li>`, restano sul fondo della
      // scheda («non basta» in `text-low` sulla tinta è sotto 4,5:1).
      const fondi = await page.evaluate<{ linea: string; lineaNormale: string; riga: string; rigaNormale: string }>(
        `(() => {
          const cambiata = document.querySelector('li[data-changed]');
          const normale = [...cambiata.parentElement.children].find((li) => li !== cambiata);
          return {
            linea: getComputedStyle(cambiata.firstElementChild).backgroundColor,
            lineaNormale: getComputedStyle(normale.firstElementChild).backgroundColor,
            riga: getComputedStyle(cambiata).backgroundColor,
            rigaNormale: getComputedStyle(normale).backgroundColor,
          };
        })()`
      );
      expect(fondi.linea, `la riga cambiata non si distingue, tema ${tema}`).not.toBe(fondi.lineaNormale);
      expect(fondi.riga, `la tinta è finita sul <li> dei pannelli, tema ${tema}`).toBe(fondi.rigaNormale);
    }
    await page.emulateMedia({ colorScheme: "light" });
  } finally {
    aiutanteChat("clean");
  }
});

test("la chat con l'avviso e il campo, nei due temi", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(page.getByLabel("Aggiungi alla lista")).toBeVisible();
  const seminato = JSON.parse(aiutanteChat("seed")) as { meal_change: string; meal_failed: string };
  try {
    for (const tema of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: tema });
      await page.goto(`/pasti/${seminato.meal_failed}`);
      const riprova = page.getByRole("button", { name: "Riprova", exact: true });
      await expect(riprova).toBeVisible();
      await fermo(page);
      expect(await testiIlleggibili(page), `la chat con l'avviso, tema ${tema}`).toEqual([]);
      await senzaScorrimentoLaterale(page, `la chat con l'avviso, tema ${tema}`);
      for (const [nome, bottone] of [
        ["Riprova", riprova],
        ["Invia", page.getByRole("button", { name: "Invia", exact: true })],
      ] as const) {
        const alto = (await bottone.boundingBox())?.height ?? 0;
        expect(alto, `«${nome}» è troppo basso`).toBeGreaterThanOrEqual(44);
      }
    }
    await page.emulateMedia({ colorScheme: "light" });
  } finally {
    aiutanteChat("clean");
  }
});

// La pianificazione con Claude e le schede dei cambi. Le proposte e le schede nascono solo
// quando Claude chiama i suoi strumenti, e lo stack e2e non ha la chiave API: le semina
// `backend/tests/e2e_planning.py` nel container del backend, passando dai servizi veri, e
// le toglie nel `finally`. Vedi `frontend/e2e/pianificazione.spec.ts`.
function aiutantePianificazione(comando: "seed" | "interrupted" | "clean"): string {
  const uscita = execFileSync(
    "docker",
    [...COMPOSE_E2E, "exec", "-T", "backend", "python", "tests/e2e_planning.py", comando],
    { cwd: RADICE, encoding: "utf8" }
  );
  return uscita.trim().split("\n").pop() ?? "";
}

type PianificazioneSeminata = {
  conversation: string;
  proposal_draft: string;
  proposal_official: string;
  card: string;
  meal: string;
};

function pulisciPianificazione() {
  try {
    aiutantePianificazione("clean");
  } catch (guasto) {
    expect.soft(false, `pulizia: non sono riuscito a togliere la pianificazione seminata (${guasto})`).toBe(true);
  }
}

test("la risposta interrotta con Continua a 375 px, nei due temi", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(page.getByLabel("Aggiungi alla lista")).toBeVisible();
  const seminato = JSON.parse(aiutantePianificazione("interrupted")) as { meal: string };
  try {
    for (const tema of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: tema });
      await page.goto(`/pasti/${seminato.meal}`);
      const continua = page.getByRole("button", { name: "Continua", exact: true });
      await expect(continua).toBeVisible();
      await fermo(page);
      expect(await testiIlleggibili(page), `la risposta interrotta, tema ${tema}`).toEqual([]);
      await senzaScorrimentoLaterale(page, `la risposta interrotta, tema ${tema}`);
      const alto = (await continua.boundingBox())?.height ?? 0;
      expect(alto, "«Continua» è troppo basso").toBeGreaterThanOrEqual(44);
    }
    await page.emulateMedia({ colorScheme: "light" });
  } finally {
    pulisciPianificazione();
  }
});

/** Ogni bersaglio nominato è alto almeno 44 px, la regola di casa (`min-h-11`). */
async function bersagliDaPollice(bersagli: [string, Locator][], luogo: string) {
  for (const [nome, bersaglio] of bersagli) {
    await expect(bersaglio, `${luogo}: «${nome}» non c'è`).toBeVisible();
    const alto = (await bersaglio.boundingBox())?.height ?? 0;
    expect(alto, `${luogo}: «${nome}» è troppo basso`).toBeGreaterThanOrEqual(44);
  }
}

test("la pianificazione con le proposte, nei due temi", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(page.getByLabel("Aggiungi alla lista")).toBeVisible();
  const seminato = JSON.parse(aiutantePianificazione("seed")) as PianificazioneSeminata;
  try {
    for (const tema of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: tema });
      await page.goto(`/pasti/pianifica?conversazione=${seminato.conversation}`);
      const metti = page.getByRole("button", { name: "Metti nella settimana" });
      await expect(metti).toBeVisible();
      // la proposta ufficiale sostituita dalla bozza: anche il suo stato si legge
      await expect(page.getByText("Sostituita da una proposta più nuova.")).toBeVisible();
      await fermo(page);
      expect(await testiIlleggibili(page), `la pianificazione con le proposte, tema ${tema}`).toEqual([]);
      await senzaScorrimentoLaterale(page, `la pianificazione con le proposte, tema ${tema}`);
      await bersagliDaPollice(
        [
          ["Metti nella settimana", metti],
          ["Invia", page.getByRole("button", { name: "Invia", exact: true })],
        ],
        `la pianificazione, tema ${tema}`
      );
    }
    await page.emulateMedia({ colorScheme: "light" });
  } finally {
    pulisciPianificazione();
  }
});

test("la scheda dei cambi, nei due temi", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(page.getByLabel("Aggiungi alla lista")).toBeVisible();
  const seminato = JSON.parse(aiutantePianificazione("seed")) as PianificazioneSeminata;
  try {
    for (const tema of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: tema });
      await page.goto(`/pasti/cambi/${seminato.card}`);
      const applica = page.getByRole("button", { name: "Applica", exact: true });
      await expect(applica).toBeVisible();
      await fermo(page);
      expect(await testiIlleggibili(page), `la scheda dei cambi, tema ${tema}`).toEqual([]);
      await senzaScorrimentoLaterale(page, `la scheda dei cambi, tema ${tema}`);
      // la casella si tocca dal suo contenitore, la `label` che porta anche la voce
      const caselle = page.getByRole("checkbox");
      expect(await caselle.count(), "la scheda seminata ha tre righe").toBe(3);
      const contenitori: [string, Locator][] = [];
      for (let i = 0; i < 3; i++) {
        contenitori.push([`la casella ${i + 1}`, caselle.nth(i).locator("xpath=ancestor::label[1]")]);
      }
      await bersagliDaPollice(
        [
          ["Applica", applica],
          ["Scarta", page.getByRole("button", { name: "Scarta", exact: true })],
          ...contenitori,
        ],
        `la scheda dei cambi, tema ${tema}`
      );
      // il valore di un `select` non è un nodo di testo, e `testiIlleggibili` non lo vede:
      // si misura qui, sul fondo che il campo dipinge
      const selettori = page.locator("select");
      expect(await selettori.count(), "due righe di dispensa, due selettori").toBe(2);
      for (let i = 0; i < 2; i++) {
        const misura = await contrastoAVideo(selettori.nth(i));
        expect(misura.opacita, `il selettore ${i + 1} è velato, tema ${tema}`).toBe(1);
        expect(
          misura.rapporto,
          `il selettore ${i + 1}: ${misura.colore} su ${misura.fondo}, tema ${tema}`
        ).toBeGreaterThanOrEqual(4.5);
        const alto = (await selettori.nth(i).boundingBox())?.height ?? 0;
        expect(alto, `il selettore ${i + 1} è troppo basso, tema ${tema}`).toBeGreaterThanOrEqual(44);
      }
    }
    await page.emulateMedia({ colorScheme: "light" });
  } finally {
    pulisciPianificazione();
  }
});

test("la settimana con le schede da applicare e il piatto con l'avviso della ricetta, nei due temi", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(page.getByLabel("Aggiungi alla lista")).toBeVisible();
  const seminato = JSON.parse(aiutantePianificazione("seed")) as PianificazioneSeminata;
  try {
    for (const tema of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: tema });

      await page.goto("/pasti");
      await expect(page.getByText("Schede dei cambi da applicare")).toBeVisible();
      const scheda = page
        .getByRole("listitem")
        .filter({ hasText: "Per «e2e-plan Pasta ricotta e parmigiano»" });
      await expect(scheda).toHaveCount(1);
      await fermo(page);
      expect(await testiIlleggibili(page), `la settimana con le schede, tema ${tema}`).toEqual([]);
      await senzaScorrimentoLaterale(page, `la settimana con le schede, tema ${tema}`);
      await bersagliDaPollice(
        [["Apri", scheda.getByRole("link", { name: "Apri" })]],
        `la settimana con le schede, tema ${tema}`
      );

      await page.goto(`/pasti/${seminato.meal}`);
      const chiedi = page.getByRole("button", { name: "Chiedi la ricetta a Claude" });
      await expect(chiedi).toBeVisible();
      await expect(page.getByText(/^Claude non risponde: hai raggiunto il limite di frequenza della chiave API/)).toBeVisible();
      await fermo(page);
      expect(await testiIlleggibili(page), `il piatto con l'avviso della ricetta, tema ${tema}`).toEqual([]);
      await senzaScorrimentoLaterale(page, `il piatto con l'avviso della ricetta, tema ${tema}`);
      await bersagliDaPollice(
        [
          ["Chiedi la ricetta a Claude", chiedi],
          ["Scrivi la ricetta", page.getByRole("link", { name: "Scrivi la ricetta" })],
          ["Scheda dei cambi da applicare", page.getByRole("link", { name: "Scheda dei cambi da applicare" })],
        ],
        `il piatto con l'avviso della ricetta, tema ${tema}`
      );
    }
    await page.emulateMedia({ colorScheme: "light" });
  } finally {
    pulisciPianificazione();
  }
});

test("la domanda dell'avanzo a 375 px, nei due temi", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(page.getByLabel("Aggiungi alla lista")).toBeVisible();
  const ids: string[] = [];
  const crea = async (dati: object) => {
    const risposta = await page.request.post("/api/v1/meals", { data: dati });
    expect(risposta.ok()).toBe(true);
    const id = ((await risposta.json()) as { id: string }).id;
    ids.push(id);
    return id;
  };
  try {
    const lasagne = await crea({ day: giornoDiRoma(60), slot: "dinner", dish: "e2e-corr Stile lasagne" });
    await crea({
      day: giornoDiRoma(61),
      slot: "lunch",
      dish: "e2e-corr Stile avanzo",
      leftover_of_id: lasagne,
    });
    for (const tema of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: tema });
      await page.goto(`/pasti/${lasagne}`);
      await page.getByRole("button", { name: "Correggi" }).click();
      await page.getByLabel("Giorno", { exact: true }).fill(giornoDiRoma(62));
      await page.getByRole("button", { name: "Salva le modifiche" }).click();
      const sposta = page.getByRole("button", { name: "Sposta e stacca l'avanzo" });
      await expect(sposta).toBeVisible();
      await fermo(page);
      expect(await testiIlleggibili(page), `la domanda dell'avanzo, tema ${tema}`).toEqual([]);
      await senzaScorrimentoLaterale(page, `la domanda dell'avanzo, tema ${tema}`);
      await bersagliDaPollice(
        [
          ["Sposta e stacca l'avanzo", sposta],
          ["Annulla", page.getByRole("button", { name: "Annulla", exact: true })],
        ],
        `la domanda dell'avanzo, tema ${tema}`
      );
    }
    await page.emulateMedia({ colorScheme: "light" });
  } finally {
    for (const id of ids) await page.request.delete(`/api/v1/meals/${id}`);
  }
});

test("la domanda dell'avanzo spostato e la settimana non valida, a 375 px nei due temi", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(page.getByLabel("Aggiungi alla lista")).toBeVisible();
  const ids: string[] = [];
  const crea = async (dati: object) => {
    const risposta = await page.request.post("/api/v1/meals", { data: dati });
    expect(risposta.ok()).toBe(true);
    const id = ((await risposta.json()) as { id: string }).id;
    ids.push(id);
    return id;
  };
  try {
    const lasagne = await crea({ day: giornoDiRoma(46), slot: "dinner", dish: "e2e-terzo Stile lasagne" });
    const avanzo = await crea({
      day: giornoDiRoma(47),
      slot: "lunch",
      dish: "e2e-terzo Stile avanzo",
      leftover_of_id: lasagne,
    });
    for (const tema of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: tema });
      await page.goto(`/pasti/${avanzo}`);
      await page.getByRole("button", { name: "Correggi" }).click();
      await page.getByLabel("Giorno", { exact: true }).fill(giornoDiRoma(50));
      await page.getByRole("button", { name: "Salva le modifiche" }).click();
      const sposta = page.getByRole("button", { name: "Sposta e stacca dal pasto d'origine" });
      await expect(sposta).toBeVisible();
      await fermo(page);
      expect(await testiIlleggibili(page), `la domanda dell'avanzo spostato, tema ${tema}`).toEqual([]);
      await senzaScorrimentoLaterale(page, `la domanda dell'avanzo spostato, tema ${tema}`);
      await bersagliDaPollice(
        [
          ["Sposta e stacca dal pasto d'origine", sposta],
          ["Annulla", page.getByRole("button", { name: "Annulla", exact: true })],
        ],
        `la domanda dell'avanzo spostato, tema ${tema}`
      );

      await page.goto("/pasti?settimana=abc");
      const torna = page.getByRole("link", { name: "Torna a oggi" });
      await expect(page.getByText("La settimana non si carica.")).toBeVisible();
      await fermo(page);
      expect(await testiIlleggibili(page), `la settimana non valida, tema ${tema}`).toEqual([]);
      await senzaScorrimentoLaterale(page, `la settimana non valida, tema ${tema}`);
      await bersagliDaPollice([["Torna a oggi", torna]], `la settimana non valida, tema ${tema}`);
    }
    await page.emulateMedia({ colorScheme: "light" });
  } finally {
    for (const id of ids) await page.request.delete(`/api/v1/meals/${id}`);
  }
});

// --- La serie della scansione con la dispensa lunga, e il riepilogo che si spegne (2026-11-21) ---

test("S3 in serie a 375px: con la dispensa lunga lo scanner resta in vista dopo «Metti in dispensa», chiuso il pannello va in vista l'ultima riga; su «Casa» un cibo lascia il selettore e l'avviso dice dov'è finito", async ({
  page,
}) => {
  // il `beforeEach` tocca «Entra» ma non aspetta la risposta
  await expect(page.getByRole("link", { name: "Dispensa" })).toBeVisible();
  await page.setViewportSize({ width: 375, height: 812 });
  // il salto secco di `revealAtTop`: sul codice di prima la pagina è già scesa quando
  // la prova guarda, senza aspettare una scorrevole
  await page.emulateMedia({ reducedMotion: "reduce" });

  const riempitivi = [
    "birra",
    "camomilla",
    "cous cous",
    "polenta",
    "grissini",
    "senape",
    "ketchup",
    "capperi",
    "cacao amaro",
    "marmellata",
    "savoiardi",
    "salsiccia",
    "fazzoletti di carta",
  ];
  const voci: string[] = [];
  const prodotti: string[] = [];
  const base = Date.now();
  const nomi = {
    broccolo: `Broccoli e2e ${base}`,
    zucca: `Zucca e2e ${base}`,
    bietola: `Bietola e2e ${base}`,
  };
  try {
    for (const nome of riempitivi) voci.push(await inDispensa(page, (await dalSeme(page, nome)).id));
    // tre confezioni sotto ingredienti del reparto «verdura», l'ultimo: le righe nuove
    // finiscono in fondo alla pagina
    const sotto: [keyof typeof nomi, string, number][] = [
      ["broccolo", "broccolo", 0],
      ["zucca", "zucca", 1],
      ["bietola", "bietola", 2],
    ];
    for (const [chiave, ingrediente, scarto] of sotto) {
      const creato = await page.request.post("/api/v1/products", {
        data: {
          ingredient_id: (await dalSeme(page, ingrediente)).id,
          name: nomi[chiave],
          brand: "Marca e2e",
          barcode: String(base + scarto),
        },
      });
      expect(creato.ok()).toBe(true);
      prodotti.push(((await creato.json()) as { id: string }).id);
    }

    await page.goto("/dispensa");
    await expect(page.locator("li", { hasText: "birra" })).toBeVisible();
    const sporgenza = await page.evaluate<number>(
      "document.documentElement.scrollHeight - document.documentElement.clientHeight"
    );
    expect(sporgenza, "la dispensa non è abbastanza lunga perché la prova dica qualcosa").toBeGreaterThanOrEqual(600);

    await page.getByRole("button", { name: "Scansiona", exact: true }).click();
    const campo = page.getByLabel("Codice a barre", { exact: true });
    const metti = page.getByRole("button", { name: "Metti in dispensa", exact: true });
    for (const [indice, chiave] of (["broccolo", "zucca"] as const).entries()) {
      await campo.fill(String(base + indice));
      await campo.press("Enter");
      await metti.click();
      await expect(
        page.getByRole("status").filter({ hasText: `In dispensa: Marca e2e ${nomi[chiave]}` })
      ).toBeVisible();
      await expect(page.locator("li", { hasText: nomi[chiave] })).toHaveCount(1);
      await page.waitForLoadState("networkidle");
      await fermo(page);
      expect(await page.evaluate<number>("window.scrollY"), `dopo ${chiave} la pagina è scesa`).toBe(0);
      await expect(campo).toBeInViewport();
    }

    await page.getByRole("button", { name: "Chiudi l'aggiunta", exact: true }).click();
    await expect(page.locator("li", { hasText: nomi.zucca })).toBeInViewport();

    // su «Casa» un cibo non c'è: l'avviso dice dov'è finito
    await page.evaluate("window.scrollTo(0, 0)");
    const mondi = page.getByRole("group", { name: "Cosa mostrare" });
    const casa = mondi.getByRole("button", { name: "Casa", exact: true });
    await casa.click();
    await expect(casa).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "Scansiona", exact: true }).click();
    await campo.fill(String(base + 2));
    await campo.press("Enter");
    await metti.click();
    await expect(
      page.getByRole("status").filter({ hasText: `In dispensa: Marca e2e ${nomi.bietola}, sotto «Cibo»` })
    ).toBeVisible();
    await senzaScorrimentoLaterale(page, "l'avviso col mondo della voce");
    await expect(casa).toHaveAttribute("aria-pressed", "true");
    expect(await page.evaluate<number>("window.scrollY"), "su «Casa» la pagina è scesa").toBe(0);

    await page.getByRole("button", { name: "Chiudi l'aggiunta", exact: true }).click();
    await expect(mondi.getByRole("button", { name: "Tutto", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await expect(page.locator("li", { hasText: nomi.bietola })).toBeInViewport();
  } finally {
    // prima le voci dei prodotti, poi i prodotti, poi i riempitivi
    try {
      const dispensa = (await (await page.request.get("/api/v1/pantry")).json()) as {
        id: string;
        product_id: string | null;
      }[];
      for (const voce of dispensa.filter((riga) => riga.product_id && prodotti.includes(riga.product_id))) {
        try {
          await togliDallaDispensa(page, voce.id);
        } catch (guasto) {
          expect.soft(false, `pulizia: la voce ${voce.id} non si è archiviata (${guasto})`).toBe(true);
        }
      }
    } catch (guasto) {
      expect.soft(false, `pulizia: non sono riuscito a rileggere la dispensa (${guasto})`).toBe(true);
    }
    for (const id of prodotti) {
      try {
        const risposta = await page.request.delete(`/api/v1/products/${id}`);
        expect.soft(risposta.ok(), `pulizia: il prodotto ${id} non si è eliminato`).toBe(true);
      } catch (guasto) {
        expect.soft(false, `pulizia: il prodotto ${id} non si è eliminato (${guasto})`).toBe(true);
      }
    }
    for (const id of voci) {
      try {
        await togliDallaDispensa(page, id);
      } catch (guasto) {
        expect.soft(false, `pulizia: la voce ${id} non si è archiviata (${guasto})`).toBe(true);
      }
    }
    await page.emulateMedia({ reducedMotion: "no-preference" });
  }
});

test("S15 a 375px: il riepilogo che si spegne da solo lascia aperto il reparto che aveva aperto, con il suo «In lista», e riaperta la Dispensa torna il salvato", async ({
  page,
}) => {
  await expect(page.getByRole("link", { name: "Dispensa" })).toBeVisible();
  await page.setViewportSize({ width: 375, height: 812 });
  const chiusiSalvati = async () =>
    JSON.parse(
      await page.evaluate<string>("localStorage.getItem('spena.dispensa.reparti-chiusi') ?? '[]'")
    ) as string[];

  const prosciutto = await dalSeme(page, "prosciutto cotto");
  const voceId = await inDispensa(page, prosciutto.id);
  try {
    const scritta = await page.request.patch(`/api/v1/pantry/${voceId}`, {
      data: { expires_on: giornoDiRoma(2) },
    });
    expect(scritta.ok()).toBe(true);
    // senza questa guardia un'altra voce in scadenza terrebbe acceso il riepilogo
    const dispensa = (await (await page.request.get("/api/v1/pantry")).json()) as {
      id: string;
      status: string;
      expiry: string | null;
    }[];
    const altre = dispensa.filter((v) => v.id !== voceId && v.status !== "finished" && v.expiry !== null);
    expect(altre, "altre voci in scadenza nello stack: il riepilogo non può sparire").toEqual([]);

    await page.getByRole("link", { name: "Dispensa" }).click();
    const carne = page.getByRole("region", { name: "Carne" });
    const titolo = carne.getByRole("button", { name: /^Carne\b/ });
    await titolo.click();
    await expect(titolo).toHaveAttribute("aria-expanded", "false");
    expect(await chiusiSalvati()).toEqual(["carne"]);

    await page.getByRole("button", { name: /in scadenza questa settimana/ }).click();
    await expect(titolo).toHaveAttribute("aria-expanded", "true");
    const riga = carne.locator("li", { hasText: "prosciutto cotto" });
    await riga
      .getByRole("radiogroup", { name: "Quanto resta di prosciutto cotto" })
      .getByRole("radio", { name: "Finito", exact: true })
      .click();
    await expect(page.getByRole("button", { name: /in scadenza questa settimana/ })).toHaveCount(0);
    await expect(titolo).toHaveAttribute("aria-expanded", "true");
    await expect(riga.getByRole("button", { name: "In lista" })).toBeVisible();
    expect(await chiusiSalvati()).toEqual(["carne"]);

    await leggibileNeiDueTemi(page, "il reparto tenuto aperto dopo il riepilogo spento");

    await page.getByRole("link", { name: "Lista" }).click();
    await page.getByRole("link", { name: "Dispensa" }).click();
    await expect(carne.getByRole("button", { name: /^Carne\b/ })).toHaveAttribute("aria-expanded", "false");
  } finally {
    await togliDallaDispensa(page, voceId);
  }
});

test("la nota di ripiego dei suggerimenti si legge nei due temi", async ({ page }) => {
  await expect(page.getByRole("link", { name: "Dispensa" })).toBeVisible();
  await page.goto("/ricette");
  await page.getByRole("button", { name: /^Filtri/ }).click();
  await page.getByLabel("Contiene ingredienti").fill("tamarindo");
  await expect(
    page.getByText("Nessun ingrediente somiglia a «tamarindo». Prova con un'altra parola.")
  ).toBeVisible();
  for (const tema of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: tema });
    await fermo(page);
    expect(await testiIlleggibili(page), `filtri con la nota di ripiego, tema ${tema}`).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: "light" });
});

test("l'avviso della ricetta eliminata a modulo aperto, a 375 px nei due temi", async ({ page }) => {
  await expect(page.getByRole("link", { name: "Dispensa" })).toBeVisible();
  await page.setViewportSize({ width: 375, height: 812 });
  const cetriolo = await dalSeme(page, "cetriolo");
  const titolo = `Avviso e2e ${Date.now()}`;
  const creata = await page.request.post("/api/v1/recipes", {
    data: {
      title: titolo, instructions: "1. Taglia.", servings: 2, source: "manual",
      ingredients: [{ ingredient_id: cetriolo.id, role: "primary", quantity_text: "1" }],
    },
  });
  expect(creata.ok()).toBe(true);
  const ricettaId = ((await creata.json()) as { id: string }).id;
  try {
    await page.goto(`/ricette/${ricettaId}/modifica`);
    await page.getByLabel("Titolo").fill(`${titolo} cambiata`);
    const eliminata = await page.request.patch(`/api/v1/recipes/${ricettaId}`, {
      data: { archived: true },
    });
    expect(eliminata.ok()).toBe(true);
    await page.getByRole("button", { name: "Salva le modifiche" }).click();
    const ripristina = page.getByRole("button", { name: "Ripristina e salva la mia" });
    await expect(ripristina).toBeVisible();
    await ripristina.scrollIntoViewIfNeeded();
    expect((await ripristina.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    for (const tema of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: tema });
      await fermo(page);
      expect(await testiIlleggibili(page), `avviso della ricetta eliminata, tema ${tema}`).toEqual([]);
      await senzaScorrimentoLaterale(page, `l'avviso della ricetta eliminata, tema ${tema}`);
    }
    await page.emulateMedia({ colorScheme: "light" });
  } finally {
    await page.request.patch(`/api/v1/recipes/${ricettaId}`, { data: { archived: true } });
  }
});
