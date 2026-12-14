import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { createTestQueryClient } from "../../test/queryClient";
import { CookSheet } from "./CookSheet";
import { expiryText } from "../pantry/expiryLabels";
import type { PantryItem, RecipeDetail } from "../../domain/types";

const RECIPE: RecipeDetail = {
  version: "v1", id: "r1", title: "Pasta al pomodoro", description: null, source: "manual",
  missing: 0, cookable: true, missing_names: [], image_url: null, prep_minutes: null, cook_minutes: null,
  category: null, cost: null, archived_at: null, main_department: null, instructions: "Cuoci.", servings: 2, source_ref: null,
  scaled_to: null, unscalable_lines: 0, dose_lines: 1, anchor: null, owned_by_import: false, derived_from: null,
  ingredients: [
    { ingredient_id: "i1", ingredient_name: "pasta", role: "primary", quantity_text: "180 g",
      quantity_display: "180 g", quantity_scaled: false, anchorable: true, anchor_unit: "g",
      note: null, availability: "available", satisfied: true },
    { ingredient_id: "i2", ingredient_name: "yogurt greco", role: "secondary",
      quantity_text: "q.b.", quantity_display: "q.b.", quantity_scaled: false, anchorable: false, anchor_unit: null,
      note: null, availability: "available", satisfied: true },
  ],
};

const PANTRY: PantryItem[] = [
  { id: "p1", ingredient_id: "i1", product_id: null, ingredient_name: "pasta",
    ingredient_category: "cereali", ingredient_kind: "food", product_name: null, product_brand: null,
    status: "available", fill_percent: null, note: null, added_at: "2026-09-11T10:00:00Z", expires_on: null, expiry: null, ingredient_emoji: null },
  { id: "p2", ingredient_id: "i2", product_id: "pr1", ingredient_name: "yogurt greco",
    ingredient_category: "latticini", ingredient_kind: "food", product_name: "Total 0%", product_brand: "Fage",
    status: "available", fill_percent: null, note: null, added_at: "2026-09-11T10:00:00Z", expires_on: null, expiry: null, ingredient_emoji: null },
  { id: "p3", ingredient_id: "i2", product_id: "pr2", ingredient_name: "yogurt greco",
    ingredient_category: "latticini", ingredient_kind: "food", product_name: "Pesca", product_brand: "Carrefour",
    status: "low", fill_percent: null, note: null, added_at: "2026-09-11T10:00:00Z", expires_on: null, expiry: null, ingredient_emoji: null },
  // un secondo sacco di pasta senza codice a barre, quello che "sistema la spesa"
  // produce di routine: non ha né prodotto né marca, e si distingue dal primo solo
  // per la nota, lo stato e la data d'ingresso
  { id: "p4", ingredient_id: "i1", product_id: null, ingredient_name: "pasta",
    ingredient_category: "cereali", ingredient_kind: "food", product_name: null, product_brand: null,
    status: "low", fill_percent: null, note: "quella aperta", added_at: "2026-09-01T10:00:00Z", expires_on: null, expiry: null, ingredient_emoji: null },
  // già finita e mai archiviata: GET /pantry la restituisce ancora
  { id: "p5", ingredient_id: "i2", product_id: "pr3", ingredient_name: "yogurt greco",
    ingredient_category: "latticini", ingredient_kind: "food", product_name: "Greco 2%", product_brand: "Lidl",
    status: "finished", fill_percent: null, note: null, added_at: "2026-09-10T10:00:00Z", expires_on: null, expiry: null, ingredient_emoji: null },
];

function renderSheet(
  onDone = vi.fn(),
  client = createTestQueryClient(),
  items: PantryItem[] = PANTRY,
  recipe: RecipeDetail = RECIPE
) {
  const sheet = (next: PantryItem[]) => (
    <QueryClientProvider client={client}>
      <CookSheet recipe={recipe} pantryItems={next} onDone={onDone} />
    </QueryClientProvider>
  );
  const view = render(sheet(items));
  // la dispensa è una prop viva: la query si aggiorna anche a foglio aperto
  return { ...view, client, onDone, show: (next: PantryItem[]) => view.rerender(sheet(next)) };
}

describe("CookSheet", () => {
  it("elenca ogni vasetto separatamente, non l'ingrediente astratto", async () => {
    renderSheet();
    expect(screen.getByText("Total 0%")).toBeDefined();
    expect(screen.getByText("Pesca")).toBeDefined();
  });

  it("ogni riga porta marca, nota e stato attuale, non il solo nome", async () => {
    // Due confezioni dello stesso ingrediente devono essere distinguibili a
    // colpo d'occhio: chi dichiara "finito" sul vasetto sbagliato lascia quello
    // vero disponibile, la ricetta continua a dirsi cucinabile e niente torna in
    // lista. Lo stato attuale dice anche da dove partono le tacche.
    renderSheet();
    const yogurt = screen.getByText("Total 0%").closest("li")!;
    expect(yogurt.textContent).toContain("Fage");
    expect(yogurt.textContent).toContain("Disponibile");

    const pesca = screen.getByText("Pesca").closest("li")!;
    expect(pesca.textContent).toContain("Carrefour");
    expect(pesca.textContent).toContain("Quasi finito");

    const aperta = screen.getByText("quella aperta").closest("li")!;
    expect(aperta.textContent).toContain("Pasta");
  });

  it("una riga cambiata dice in che stato va", async () => {
    renderSheet();
    const row = screen.getByText("Total 0%").closest("li")!;
    await userEvent.click(within(row).getByRole("radio", { name: "Quasi finito" }));
    const small = within(row).getByText(/in dispensa dal/).closest("p")!;
    expect(small.textContent).toContain("Disponibile");
    expect(small.textContent).toContain("→");
    const after = within(small).getByText("quasi finito");
    expect(after.className).toContain("text-brand");
  });

  it("tornando allo stato di partenza il segno sparisce", async () => {
    renderSheet();
    const row = screen.getByText("Total 0%").closest("li")!;
    await userEvent.click(within(row).getByRole("radio", { name: "Quasi finito" }));
    await userEvent.click(within(row).getByRole("radio", { name: "Disponibile" }));
    expect(within(row).getByText(/in dispensa dal/).closest("p")!.textContent).not.toContain("→");
  });

  it("spuntare solo «Rimetti in lista» non mette la freccia", async () => {
    renderSheet();
    const row = screen.getByText("Pesca").closest("li")!;
    await userEvent.click(within(row).getByRole("checkbox", { name: /Rimetti in lista/ }));
    expect(within(row).getByText(/in dispensa dal/).closest("p")!.textContent).not.toContain("→");
  });

  it("due confezioni identiche tranne la data d'ingresso restano distinguibili", async () => {
    // Il caso peggiore e più comune: due sacchi di pasta senza prodotto, senza
    // marca, senza nota e nello stesso stato. Resta solo da quando sono in
    // dispensa, e deve comparire sia nella riga sia nel nome del controllo.
    const bag = (id: string, addedAt: string): PantryItem => ({
      id, ingredient_id: "i1", product_id: null, ingredient_name: "pasta",
      ingredient_category: "cereali", ingredient_kind: "food", product_name: null, product_brand: null,
      status: "available", fill_percent: null, note: null, added_at: addedAt, expires_on: null, expiry: null, ingredient_emoji: null,
    });
    renderSheet(vi.fn(), undefined, [
      bag("pa", "2026-09-11T10:00:00Z"),
      bag("pb", "2026-09-01T10:00:00Z"),
    ]);

    const [first, second] = screen.getAllByRole("listitem");
    expect(first.textContent).not.toBe(second.textContent);

    await userEvent.click(within(first).getByRole("radio", { name: "Finito" }));
    await userEvent.click(within(second).getByRole("radio", { name: "Finito" }));
    const [firstBox, secondBox] = screen.getAllByRole("checkbox");
    expect(firstBox.getAttribute("aria-label")).not.toBe(secondBox.getAttribute("aria-label"));
  });

  it("ogni riga dice la scadenza", () => {
    const jar = (id: string, expiresOn: string, expiry: PantryItem["expiry"]): PantryItem => ({
      id, ingredient_id: "i2", product_id: null, ingredient_name: "yogurt greco",
      ingredient_category: "latticini", ingredient_kind: "food", product_name: null, product_brand: null,
      status: "available", fill_percent: null, note: null, added_at: "2026-09-11T10:00:00Z",
      expires_on: expiresOn, expiry, ingredient_emoji: null,
    });
    const near = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    renderSheet(vi.fn(), undefined, [jar("ja", "2099-01-15", null), jar("jb", near, "soon")]);

    const [far, close] = screen.getAllByRole("listitem");
    const farText = expiryText("2099-01-15", null);
    const closeText = expiryText(near, "soon");
    expect(far.textContent!.endsWith(farText)).toBe(true);
    expect(close.textContent!.endsWith(closeText)).toBe(true);
    expect(within(close).getByText(closeText).className).toContain("text-expiry");
    expect(within(far).getByText(farText).className).not.toContain("text-expiry");
    expect(within(close).getByRole("radiogroup").getAttribute("aria-label")).toContain(closeText);
  });

  it("due confezioni uguali in tutto hanno nomi diversi per chi ascolta", () => {
    const twin = (id: string): PantryItem => ({
      id, ingredient_id: "i1", product_id: null, ingredient_name: "pasta",
      ingredient_category: "cereali", ingredient_kind: "food", product_name: null, product_brand: null,
      status: "low", fill_percent: null, note: null, added_at: "2026-09-11T10:00:00Z",
      expires_on: "2099-01-15", expiry: null, ingredient_emoji: null,
    });
    renderSheet(vi.fn(), undefined, [twin("ta"), twin("tb")]);

    const [first, second] = screen.getAllByRole("listitem");
    expect(within(first).getByRole("radiogroup").getAttribute("aria-label")).toMatch(/ · confezione 1$/);
    expect(within(second).getByRole("radiogroup").getAttribute("aria-label")).toMatch(/ · confezione 2$/);
    expect(within(first).getByRole("checkbox", { name: /Rimetti in lista .* · confezione 1$/ })).toBeInTheDocument();
    expect(within(second).getByRole("checkbox", { name: /Rimetti in lista .* · confezione 2$/ })).toBeInTheDocument();
    expect(first.textContent).not.toContain("confezione");
  });

  it("una confezione già finita non compare: non c'è niente da dichiarare", async () => {
    // GET /pantry restituisce anche le voci finite finché non vengono archiviate:
    // elencarle qui seppellisce l'unico vasetto vero in mezzo a quelli vuoti.
    renderSheet();
    expect(screen.queryByText("Greco 2%")).toBeNull();
    expect(screen.getAllByRole("listitem")).toHaveLength(4);
  });

  it("non invia nulla per le voci lasciate invariate", async () => {
    const spy = vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ event_id: "e1", updated: 0, restocked: 0 }), { status: 201 }
    ));
    vi.stubGlobal("fetch", spy);

    renderSheet();
    await userEvent.click(screen.getByRole("button", { name: "Ho cucinato" }));

    const body = JSON.parse(spy.mock.calls[0][1].body);
    expect(body.transitions).toEqual([]);
  });

  it("dichiarare finito un prodotto propone il riacquisto, già spuntato", async () => {
    renderSheet();
    const row = screen.getByText("Total 0%").closest("li")!;
    await userEvent.click(within(row).getByRole("radio", { name: "Finito" }));

    expect(within(row).getByRole("checkbox", { name: /Rimetti in lista/ })).toBeChecked();
  });

  it("la casella «Rimetti in lista» è quella di casa, da 44 px", async () => {
    renderSheet();
    const row = screen.getByText("Total 0%").closest("li")!;
    await userEvent.click(within(row).getByRole("radio", { name: "Finito" }));
    const casella = within(row).getByRole("checkbox", { name: /Rimetti in lista/ });
    expect(casella.className).toContain("size-6");
    expect(casella.parentElement!.className).toContain("size-11");
  });

  it("dichiarare quasi finito manda 'low' e non spunta il riacquisto", async () => {
    // "low" è l'unico segnale che fa funzionare la regola primario/secondario:
    // scriverlo come "available" cancellerebbe la differenza fra un barattolo
    // quasi vuoto che basta per un soffritto e uno pieno. Va verificato sul
    // payload, non sulla casella: la casella non dice cosa arriva al server.
    const spy = vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ event_id: "e1", updated: 1, restocked: 0 }), { status: 201 }
    ));
    vi.stubGlobal("fetch", spy);

    renderSheet();
    const row = screen.getByText("Total 0%").closest("li")!;
    await userEvent.click(within(row).getByRole("radio", { name: "Quasi finito" }));

    expect(within(row).getByRole("checkbox", { name: /Rimetti in lista/ })).not.toBeChecked();

    await userEvent.click(screen.getByRole("button", { name: "Ho cucinato" }));
    const body = JSON.parse(spy.mock.calls[0][1].body);
    expect(body.transitions).toEqual([
      { pantry_item_id: "p2", to_status: "low", restock: false },
    ]);
  });

  it("le tacche partono da com'è la confezione: niente toccato è invariato", async () => {
    const spy = vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ event_id: "e1", updated: 0, restocked: 0 }), { status: 201 }
    ));
    vi.stubGlobal("fetch", spy);

    renderSheet();
    const yogurt = screen.getByText("Total 0%").closest("li")!;
    const pesca = screen.getByText("Pesca").closest("li")!;
    expect(within(yogurt).getByRole("radio", { name: "Disponibile" })).toHaveAttribute("aria-checked", "true");
    expect(within(pesca).getByRole("radio", { name: "Quasi finito" })).toHaveAttribute("aria-checked", "true");
    // la domanda del rientro c'è dove la confezione resta gialla o rossa, anche senza
    // toccare niente: sulle due quasi finite, vuota (Mattia, 2026-10-09); sulle
    // disponibili no
    expect(within(yogurt).queryByRole("checkbox")).toBeNull();
    expect(within(pesca).getByRole("checkbox", { name: /Rimetti in lista/ })).not.toBeChecked();
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);

    await userEvent.click(screen.getByRole("button", { name: "Ho cucinato" }));
    expect(JSON.parse(spy.mock.calls[0][1].body).transitions).toEqual([]);
  });

  it("toccare di nuovo lo stato di partenza annulla la scelta", async () => {
    const spy = vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ event_id: "e1", updated: 0, restocked: 0 }), { status: 201 }
    ));
    vi.stubGlobal("fetch", spy);

    renderSheet();
    const row = screen.getByText("Total 0%").closest("li")!;
    await userEvent.click(within(row).getByRole("radio", { name: "Finito" }));
    expect(within(row).getByRole("checkbox", { name: /Rimetti in lista/ })).toBeChecked();

    await userEvent.click(within(row).getByRole("radio", { name: "Disponibile" }));
    expect(within(row).getByRole("radio", { name: "Disponibile" })).toHaveAttribute("aria-checked", "true");
    expect(within(row).queryByRole("checkbox")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Ho cucinato" }));
    expect(JSON.parse(spy.mock.calls[0][1].body).transitions).toEqual([]);
  });

  it("«Disponibile» si può scegliere: una confezione data per quasi finita che era ancora piena", async () => {
    const spy = vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ event_id: "e1", updated: 1, restocked: 0 }), { status: 201 }
    ));
    vi.stubGlobal("fetch", spy);

    renderSheet();
    const row = screen.getByText("Pesca").closest("li")!;
    await userEvent.click(within(row).getByRole("radio", { name: "Disponibile" }));
    // tornare disponibile non fa rientrare niente in lista: la domanda non c'è
    expect(within(row).queryByRole("checkbox")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Ho cucinato" }));
    expect(JSON.parse(spy.mock.calls[0][1].body).transitions).toEqual([
      { pantry_item_id: "p3", to_status: "available", restock: false },
    ]);
  });

  it("mentre registra, tacche e pulsanti si spengono tenendo il fuoco", async () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
    const onDone = vi.fn();

    renderSheet(onDone);
    const fatto = screen.getByRole("button", { name: "Ho cucinato" });
    await userEvent.click(fatto);

    expect(fatto).toHaveAttribute("aria-disabled", "true");
    expect(fatto).toHaveFocus();
    const annulla = screen.getByRole("button", { name: "Annulla" });
    expect(annulla).toHaveAttribute("aria-disabled", "true");
    const row = screen.getByText("Total 0%").closest("li")!;
    const finito = within(row).getByRole("radio", { name: "Finito" });
    expect(finito).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(finito);
    expect(finito).toHaveAttribute("aria-checked", "false");

    // «Annulla» resta cliccabile a video ma è `busy`: il clic non deve chiamare `onDone`,
    // altrimenti si chiuderebbe il foglio mentre la richiesta di cottura è ancora in volo
    await userEvent.click(annulla);
    expect(onDone).not.toHaveBeenCalled();
  });

  it("invia le transizioni scelte e passa l'esito del backend a onDone", async () => {
    const spy = vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ event_id: "e1", updated: 1, restocked: 1 }), { status: 201 }
    ));
    vi.stubGlobal("fetch", spy);
    const onDone = vi.fn();

    renderSheet(onDone);
    const row = screen.getByText("Total 0%").closest("li")!;
    await userEvent.click(within(row).getByRole("radio", { name: "Finito" }));
    await userEvent.click(screen.getByRole("button", { name: "Ho cucinato" }));

    const body = JSON.parse(spy.mock.calls[0][1].body);
    expect(body.transitions).toEqual([
      { pantry_item_id: "p2", to_status: "finished", restock: true },
    ]);
    // l'esito serve sopra: questo foglio sta per smontarsi, e senza passarlo il
    // gesto non dice mai che cosa è tornato in lista
    await vi.waitFor(() =>
      expect(onDone).toHaveBeenCalledWith({ event_id: "e1", updated: 1, restocked: 1 })
    );
  });

  it("registra le porzioni per cui si è scalato, non quelle della ricetta", async () => {
    // Chi scala a 6 e poi cucina ha cucinato per 6. Che il riporziona sia «una
    // vista» (spec §5.3) vuol dire che non si salva sulla ricetta, non che quel che
    // è uscito dalla pentola sia un altro numero: `cooking_events` non ha
    // consumatori in v1 proprio perché la fase 3 ci trovi una storia vera, quindi
    // un 2 scritto al posto di un 6 è invisibile oggi e sbagliato per sempre.
    const spy = vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ event_id: "e1", updated: 0, restocked: 0 }), { status: 201 }
    ));
    vi.stubGlobal("fetch", spy);

    renderSheet(vi.fn(), undefined, PANTRY, { ...RECIPE, scaled_to: 6 });
    await userEvent.click(screen.getByRole("button", { name: "Ho cucinato" }));

    expect(JSON.parse(spy.mock.calls[0][1].body).servings).toBe(6);
  });

  it("senza riporziona restano le porzioni della ricetta", async () => {
    const spy = vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ event_id: "e1", updated: 0, restocked: 0 }), { status: 201 }
    ));
    vi.stubGlobal("fetch", spy);

    renderSheet();
    await userEvent.click(screen.getByRole("button", { name: "Ho cucinato" }));

    expect(JSON.parse(spy.mock.calls[0][1].body).servings).toBe(RECIPE.servings);
  });

  it("riscalata da una dose, manda la dose e non le porzioni (R2)", async () => {
    // «≈ 1,5» non è un numero di porzioni uscito dalla pentola: la cottura registra la
    // dose fissata, e il server ricalcola il resto
    const spy = vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ event_id: "e1", updated: 0, restocked: 0 }), { status: 201 }
    ));
    vi.stubGlobal("fetch", spy);

    renderSheet(vi.fn(), undefined, PANTRY, {
      ...RECIPE,
      anchor: { ingredient_id: "i1", amount: "135", equivalent_servings: 1.5 },
    });
    await userEvent.click(screen.getByRole("button", { name: "Ho cucinato" }));

    const corpo = JSON.parse(spy.mock.calls[0][1].body);
    expect(corpo.anchor).toBe("i1");
    expect(corpo.amount).toBe("135");
    expect("servings" in corpo).toBe(false);
  });

  it("una voce sparita dalla dispensa a foglio aperto non entra nel payload", async () => {
    // Se la voce viene archiviata da un'altra scheda, il suo id non esiste più: il
    // backend rifiuterebbe tutta la cottura per una riga che l'utente non ha più
    // davanti e non può correggere.
    const spy = vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ event_id: "e1", updated: 0, restocked: 0 }), { status: 201 }
    ));
    vi.stubGlobal("fetch", spy);

    const { show } = renderSheet();
    const row = screen.getByText("Pesca").closest("li")!;
    await userEvent.click(within(row).getByRole("radio", { name: "Finito" }));

    show(PANTRY.filter((item) => item.id !== "p3"));
    await userEvent.click(screen.getByRole("button", { name: "Ho cucinato" }));

    const body = JSON.parse(spy.mock.calls[0][1].body);
    expect(body.transitions).toEqual([]);
  });

  it("una voce comparsa a foglio aperto non rompe il foglio", async () => {
    const { show } = renderSheet();
    show([
      ...PANTRY,
      { id: "p6", ingredient_id: "i1", product_id: null, ingredient_name: "pasta",
        ingredient_category: "cereali", ingredient_kind: "food", product_name: "Penne rigate", product_brand: "Barilla",
        status: "available", fill_percent: null, note: null, added_at: "2026-09-12T10:00:00Z", expires_on: null, expiry: null, ingredient_emoji: null },
    ]);

    const row = screen.getByText("Penne rigate").closest("li")!;
    // la confezione nuova parte da com'è, come le altre: «Disponibile»
    expect(within(row).getByRole("radio", { name: "Disponibile" })).toHaveAttribute(
      "aria-checked",
      "true"
    );
  });

  it("un foglio senza voci dice perché è vuoto", async () => {
    // Un pannello bianco con un pulsante si legge come un guasto, non come
    // "niente da aggiornare".
    renderSheet(vi.fn(), undefined, []);
    expect(screen.getByText(/Niente di questa ricetta è in dispensa/)).toBeDefined();
    expect(screen.getByRole("button", { name: "Ho cucinato" })).toBeEnabled();
  });

  it("si può uscire dal foglio senza registrare una cottura", async () => {
    const spy = vi.fn();
    vi.stubGlobal("fetch", spy);
    const onDone = vi.fn();

    renderSheet(onDone);
    await userEvent.click(screen.getByRole("button", { name: "Annulla" }));

    expect(onDone).toHaveBeenCalledWith();
    expect(spy).not.toHaveBeenCalled();
  });

  it("le tre tacche sono un gruppo con nome, con bersagli da pollice", async () => {
    // Le tacche della dispensa (StockGauge, spec T3 §4.4), da 44px (`size-11`): lo stesso
    // controllo per lo stesso giudizio. Il nome del gruppo porta prodotto e marca, come
    // prima: per chi legge con lo screen reader tre «Finito» senza confezione non
    // dicono nulla.
    renderSheet();
    const row = screen.getByText("Total 0%").closest("li")!;
    const group = within(row).getByRole("radiogroup");
    expect(group.getAttribute("aria-label")).toContain("Total 0%");
    expect(group.getAttribute("aria-label")).toContain("Fage");
    const tacche = within(group).getAllByRole("radio");
    expect(tacche).toHaveLength(3);
    for (const tacca of tacche) {
      expect(tacca).toHaveClass("size-11");
    }
  });

  it("una cottura riuscita invalida dispensa, lista della spesa e ricette", async () => {
    // Cucinare cambia sia la dispensa (gli stati appena dichiarati) sia la lista
    // della spesa (il riacquisto di ciò che è finito): senza invalidare entrambe,
    // tornando a quegli schermi l'utente non vede quel che è appena successo, e
    // questo romperebbe esattamente il cerchio che il task deve chiudere. Mutando
    // via l'invalidazione della dispensa nel codice, questo test è l'unico a
    // cadere: una prova che aveva denti.
    const spy = vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ event_id: "e1", updated: 1, restocked: 1 }), { status: 201 }
    ));
    vi.stubGlobal("fetch", spy);

    const client = createTestQueryClient();
    client.setQueryData(["pantry"], PANTRY);
    client.setQueryData(["shopping-list"], []);
    client.setQueryData(["recipe", "r1"], RECIPE);
    client.setQueryData(["recipes", "", false], [RECIPE]);

    const { client: used } = renderSheet(vi.fn(), client);
    const row = screen.getByText("Total 0%").closest("li")!;
    await userEvent.click(within(row).getByRole("radio", { name: "Finito" }));
    await userEvent.click(screen.getByRole("button", { name: "Ho cucinato" }));

    await vi.waitFor(() => {
      expect(used.getQueryState(["pantry"])?.isInvalidated).toBe(true);
    });
    expect(used.getQueryState(["shopping-list"])?.isInvalidated).toBe(true);
    expect(used.getQueryState(["recipe", "r1"])?.isInvalidated).toBe(true);
    expect(used.getQueryState(["recipes", "", false])?.isInvalidated).toBe(true);
  });

  it("una cottura fallita lo dice, senza svuotare le scelte fatte", async () => {
    // Senza questo, un errore di rete sparirebbe in silenzio: l'utente preme "Ho
    // cucinato", non succede nulla di visibile, e non sa se riprovare o se la
    // dispensa sia già stata aggiornata.
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 500 })));

    renderSheet();
    const row = screen.getByText("Total 0%").closest("li")!;
    await userEvent.click(within(row).getByRole("radio", { name: "Finito" }));
    await userEvent.click(screen.getByRole("button", { name: "Ho cucinato" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/non sono riuscito/i);
    // la scelta fatta prima dell'invio non si è svuotata
    expect(within(row).getByRole("radio", { name: "Finito" })).toHaveAttribute(
      "aria-checked",
      "true"
    );
  });

  it("si può togliere la spunta al riacquisto di una voce finita", async () => {
    const spy = vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ event_id: "e1", updated: 1, restocked: 0 }), { status: 201 }
    ));
    vi.stubGlobal("fetch", spy);

    renderSheet();
    const row = screen.getByText("Total 0%").closest("li")!;
    await userEvent.click(within(row).getByRole("radio", { name: "Finito" }));
    await userEvent.click(within(row).getByRole("checkbox", { name: /Rimetti in lista/ }));
    await userEvent.click(screen.getByRole("button", { name: "Ho cucinato" }));

    const body = JSON.parse(spy.mock.calls[0][1].body);
    expect(body.transitions[0].restock).toBe(false);
  });

  // --- «Rimetti in lista» anche per quasi finito (decisione di Mattia del 2026-10-09) ---

  it("una confezione già quasi finita si rimette in lista senza toccarne lo stato", async () => {
    // Dalla Consegna 5 toccare lo stato di partenza vuol dire «invariato», e una
    // confezione gialla non si poteva più rimettere in lista da qui. Ora la casella c'è,
    // e spuntata parte come transizione allo stesso stato: il backend non tocca la voce
    // e la rimette in lista col motivo del giallo
    const spy = vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ event_id: "e1", updated: 0, restocked: 1 }), { status: 201 }
    ));
    vi.stubGlobal("fetch", spy);

    renderSheet();
    const row = screen.getByText("Pesca").closest("li")!;
    const box = within(row).getByRole("checkbox", { name: /Rimetti in lista/ });
    expect(box).not.toBeChecked();
    await userEvent.click(box);
    expect(box).toBeChecked();
    // le tacche restano dove partono: lo stato non si tocca
    expect(within(row).getByRole("radio", { name: "Quasi finito" })).toHaveAttribute("aria-checked", "true");

    await userEvent.click(screen.getByRole("button", { name: "Ho cucinato" }));
    expect(JSON.parse(spy.mock.calls[0][1].body).transitions).toEqual([
      { pantry_item_id: "p3", to_status: "low", restock: true },
    ]);
  });

  it("spuntata e poi tolta, una quasi finita invariata non manda niente", async () => {
    const spy = vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ event_id: "e1", updated: 0, restocked: 0 }), { status: 201 }
    ));
    vi.stubGlobal("fetch", spy);

    renderSheet();
    const row = screen.getByText("Pesca").closest("li")!;
    const box = within(row).getByRole("checkbox", { name: /Rimetti in lista/ });
    await userEvent.click(box);
    await userEvent.click(box);
    expect(box).not.toBeChecked();

    await userEvent.click(screen.getByRole("button", { name: "Ho cucinato" }));
    expect(JSON.parse(spy.mock.calls[0][1].body).transitions).toEqual([]);
  });

  it("da quasi finito a finito la casella si spunta; tornando a quasi finito resta, vuota", async () => {
    // tornare allo stato di partenza annulla la scelta, spunta compresa: la casella resta
    // perché la confezione è ancora gialla, ma vuota come all'inizio
    const spy = vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ event_id: "e1", updated: 0, restocked: 0 }), { status: 201 }
    ));
    vi.stubGlobal("fetch", spy);

    renderSheet();
    const row = screen.getByText("Pesca").closest("li")!;
    await userEvent.click(within(row).getByRole("radio", { name: "Finito" }));
    expect(within(row).getByRole("checkbox", { name: /Rimetti in lista/ })).toBeChecked();

    await userEvent.click(within(row).getByRole("radio", { name: "Quasi finito" }));
    expect(within(row).getByRole("checkbox", { name: /Rimetti in lista/ })).not.toBeChecked();

    await userEvent.click(screen.getByRole("button", { name: "Ho cucinato" }));
    expect(JSON.parse(spy.mock.calls[0][1].body).transitions).toEqual([]);
  });

  it("una spunta su una confezione che intanto è tornata disponibile non si manda", async () => {
    // la dispensa è una prop viva: se la confezione cambia altrove a foglio aperto e non è
    // più gialla, la casella sparisce, e una spunta che nessuno vede non rientra in lista
    const spy = vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ event_id: "e1", updated: 0, restocked: 0 }), { status: 201 }
    ));
    vi.stubGlobal("fetch", spy);

    const { show } = renderSheet();
    const row = screen.getByText("Pesca").closest("li")!;
    await userEvent.click(within(row).getByRole("checkbox", { name: /Rimetti in lista/ }));

    show(PANTRY.map((item) => (item.id === "p3" ? { ...item, status: "available" as const } : item)));
    expect(within(screen.getByText("Pesca").closest("li")!).queryByRole("checkbox")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Ho cucinato" }));
    expect(JSON.parse(spy.mock.calls[0][1].body).transitions).toEqual([]);
  });

  // la maiuscola solo a video, come le righe della Dispensa (spec T3 §4.7): il titolo di
  // una confezione senza prodotto è il nome dell'ingrediente, e apre la riga. Il nome di un
  // prodotto resta com'è scritto; i nomi accessibili restano in minuscolo
  it("una confezione senza prodotto si intitola con la maiuscola, una con prodotto col suo nome", () => {
    renderSheet();
    const aperta = screen.getByText("quella aperta").closest("li")!;
    expect(within(aperta).getByText("Pasta")).toBeInTheDocument();
    expect(within(aperta).getByRole("radiogroup").getAttribute("aria-label")).toMatch(/di pasta/);
    expect(screen.getByText("Total 0%")).toBeInTheDocument();
  });
});
