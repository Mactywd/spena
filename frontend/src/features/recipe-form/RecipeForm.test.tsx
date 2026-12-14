import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider, focusManager } from "@tanstack/react-query";
import { createTestQueryClient } from "../../test/queryClient";
import { MemoryRouter } from "react-router-dom";
import { ApiError } from "../../api/client";
import { RecipeForm } from "./RecipeForm";
import { lineFromDraft, valuesFromRecipe, type RecipeFormValues } from "./formModel";
import type { Ingredient, RecipeBody, RecipeDetail } from "../../domain/types";

const DETAIL: RecipeDetail = {
  version: "v1", id: "r1", title: "Pasta al pomodoro", description: "Di sempre", source: "manual",
  missing: 0, cookable: true, missing_names: [], image_url: null, prep_minutes: null,
  cook_minutes: null, category: "Primi piatti", cost: null, archived_at: null, main_department: null,
  instructions: "Cuoci.", servings: 2, source_ref: null, scaled_to: null,
  unscalable_lines: 0, dose_lines: 1, anchor: null, owned_by_import: false, derived_from: null,
  ingredients: [
    { ingredient_id: "i1", ingredient_name: "pasta", role: "primary", quantity_text: "320 g",
      quantity_display: "320 g", quantity_scaled: false, anchorable: true, anchor_unit: "g", note: "al dente",
      availability: "available", satisfied: true },
    { ingredient_id: "i2", ingredient_name: "basilico", role: "secondary", quantity_text: null,
      quantity_display: null, quantity_scaled: false, anchorable: false, anchor_unit: null, note: null,
      availability: "missing", satisfied: false },
  ],
};

/** Il modulo è controllato: chi lo usa tiene i valori, come fanno le due schermate. */
function Genitore({
  initial,
  save,
}: {
  initial: RecipeFormValues;
  save: (body: RecipeBody) => Promise<RecipeDetail>;
}) {
  const [values, setValues] = useState(initial);
  return (
    <RecipeForm
      values={values}
      onChange={setValues}
      save={save}
      onSaved={() => {}}
      submitLabel="Salva le modifiche"
    />
  );
}

function renderForm(
  initial: RecipeFormValues,
  // quel che torna non conta qui: `onSaved` è vuoto, e il corpo mandato lo legge il test
  save = vi.fn((_body: RecipeBody) => Promise.resolve(DETAIL))
) {
  const client = createTestQueryClient();
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <Genitore initial={initial} save={save} />
      </MemoryRouter>
    </QueryClientProvider>
  );
  return { save, client };
}

function stubCategories([body, status]: [unknown, number]) {
  const spy = vi.fn((url: unknown) =>
    Promise.resolve(
      String(url).includes("/recipes/categories")
        ? new Response(JSON.stringify(body), { status })
        : new Response("[]", { status: 200 })
    )
  );
  vi.stubGlobal("fetch", spy);
  return spy;
}

async function salva() {
  await userEvent.click(screen.getByRole("button", { name: "Salva le modifiche" }));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("i tempi e la foto nel modulo", () => {
  it("i campi dei tempi", () => {
    stubCategories([[], 200]);
    renderForm(valuesFromRecipe({ ...DETAIL, prep_minutes: 10 }));
    expect(screen.getByLabelText("Preparazione, in minuti")).toHaveValue("10");
    expect(screen.getByLabelText("Cottura, in minuti")).toHaveValue("");
  });

  it("togliere la foto", async () => {
    stubCategories([[], 200]);
    renderForm(valuesFromRecipe({ ...DETAIL, image_url: "https://esempio.invalid/a.jpg" }));

    expect(screen.queryByText("La foto si toglie salvando.")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Togli la foto" }));
    expect(screen.getByText("La foto si toglie salvando.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Togli la foto" })).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Tienila" }));
    expect(screen.queryByText("La foto si toglie salvando.")).toBeNull();
    expect(screen.getByRole("button", { name: "Togli la foto" })).toBeInTheDocument();
  });

  it("una foto che non si carica non lascia la cornice: lo dice, e «Togli la foto» resta", () => {
    stubCategories([[], 200]);
    renderForm(valuesFromRecipe({ ...DETAIL, image_url: "https://esempio.invalid/rotta.jpg" }));

    fireEvent.error(screen.getByRole("img", { name: "La foto della ricetta" }));

    expect(screen.getByText("La foto non si carica.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Togli la foto" })).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: "La foto della ricetta" })).toBeNull();
  });

  it("senza foto non c'è nessuno dei due", () => {
    stubCategories([[], 200]);
    renderForm(valuesFromRecipe(DETAIL));
    expect(screen.queryByRole("button", { name: "Togli la foto" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Tienila" })).toBeNull();
  });
});

describe("RecipeForm riempito da una ricetta", () => {
  it("parte dai suoi valori, descrizione e categoria comprese", () => {
    stubCategories([[], 200]);
    renderForm(valuesFromRecipe(DETAIL));

    expect(screen.getByLabelText("Titolo")).toHaveValue("Pasta al pomodoro");
    expect(screen.getByLabelText("Descrizione")).toHaveValue("Di sempre");
    expect(screen.getByText("Primi piatti")).toBeInTheDocument();
    expect(screen.getByLabelText("Quantità per pasta")).toHaveValue("320 g");
  });

  it("una riga si toglie con la ✕, il ruolo si cambia, e la nota resta", async () => {
    stubCategories([[], 200]);
    const { save } = renderForm(valuesFromRecipe(DETAIL));

    await userEvent.click(screen.getByRole("button", { name: "Togli basilico" }));
    await userEvent.click(
      within(screen.getByRole("group", { name: "Ruolo di pasta" })).getByRole("button", {
        name: "secondario",
      })
    );
    await salva();

    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        ingredients: [{ ingredient_id: "i1", role: "secondary", quantity_text: "320 g", note: "al dente" }],
      })
    );
  });

  // erano due `<button>` scritti a mano, la ✕ con un SVG in linea (T3 Consegna 6b): ora
  // sono `Button`, coi 44 px, l'icona di casa e `aria-pressed` per i ruoli
  it("la ✕ e i ruoli sono pulsanti di casa: 44 px, l'icona X, aria-pressed", () => {
    stubCategories([[], 200]);
    renderForm(valuesFromRecipe(DETAIL));

    const togli = screen.getByRole("button", { name: "Togli pasta" });
    expect(togli.className).toContain("size-11");
    expect(togli.querySelector("svg")!.getAttribute("class")).toContain("tabler-icon-x");

    const ruoli = within(screen.getByRole("group", { name: "Ruolo di pasta" }));
    expect(ruoli.getByRole("button", { name: "principale" })).toHaveAttribute("aria-pressed", "true");
    expect(ruoli.getByRole("button", { name: "secondario" })).toHaveAttribute("aria-pressed", "false");
    for (const ruolo of ruoli.getAllByRole("button")) expect(ruolo.className).toContain("min-h-11");
  });

  it("il nome di una riga si legge una volta sola, con la maiuscola; i nomi accessibili restano come sono", () => {
    stubCategories([[], 200]);
    renderForm(valuesFromRecipe(DETAIL));
    expect(screen.getAllByText("Pasta")).toHaveLength(1);
    // dentro una frase il nome resta com'è: «Quantità per pasta», non «per Pasta»
    expect(screen.getByLabelText("Quantità per pasta")).toBeInTheDocument();
  });

  it("il ruolo si cambia anche su una riga proposta dall'AI", async () => {
    stubCategories([[], 200]);
    const { save } = renderForm({
      ...valuesFromRecipe(DETAIL),
      lines: [
        lineFromDraft(
          { raw_name: "pasta", role: "primary", quantity_text: "180 g", ingredient_id: "i1",
            matched_name: "pasta", confident: true, proposed_category: null },
          0
        ),
      ],
    });

    await userEvent.click(
      within(screen.getByRole("group", { name: "Ruolo di pasta" })).getByRole("button", {
        name: "secondario",
      })
    );
    await salva();

    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        ingredients: [{ ingredient_id: "i1", role: "secondary", quantity_text: "180 g" }],
      })
    );
  });
});

describe("la categoria", () => {
  it("si apre, legge le categorie del ricettario, e si sceglie o si toglie", async () => {
    stubCategories([["Dolci", "Primi piatti"], 200]);
    const { save } = renderForm(valuesFromRecipe(DETAIL));

    await userEvent.click(screen.getByRole("button", { name: "Cambia la categoria" }));
    // «Categoria» è l'etichetta vera dell'elenco, non solo una scritta accanto
    expect(await screen.findByRole("listbox", { name: "Categoria" })).toBeInTheDocument();
    await userEvent.click(await screen.findByRole("option", { name: "Dolci" }));
    expect(screen.getByText("Dolci")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Cambia la categoria" }));
    await userEvent.click(await screen.findByRole("option", { name: "Nessuna" }));
    await salva();

    expect(save).toHaveBeenCalledWith(expect.objectContaining({ category: null }));
  });

  it("scelta una categoria, il fuoco torna al bottone che apre la scelta", async () => {
    // l'opzione toccata sparisce con l'elenco: senza, il fuoco cadrebbe sul `body` e chi
    // naviga da tastiera o con lo screen reader ripartirebbe dall'inizio della pagina
    stubCategories([["Dolci", "Primi piatti"], 200]);
    renderForm(valuesFromRecipe(DETAIL));

    await userEvent.click(screen.getByRole("button", { name: "Cambia la categoria" }));
    await userEvent.click(await screen.findByRole("option", { name: "Dolci" }));

    expect(screen.getByRole("button", { name: "Cambia la categoria" })).toHaveFocus();
  });

  it(
    "se le categorie non arrivano lo dice, e la ricetta si salva lo stesso",
    async () => {
      // un 500 si ritenta due volte col predicato vero: da qui il tempo lungo
      // — dal 2026-10-13 i tentativi non aspettano, e il tempo lungo resta solo come margine
      stubCategories([{ detail: "giù" }, 500]);
      const { save } = renderForm(valuesFromRecipe(DETAIL));

      await userEvent.click(screen.getByRole("button", { name: "Cambia la categoria" }));
      expect(
        await screen.findByText(/la ricetta si salva anche senza/i, undefined, { timeout: 8000 })
      ).toBeInTheDocument();
      await salva();

      expect(save).toHaveBeenCalledWith(expect.objectContaining({ category: "Primi piatti" }));
    },
    10000
  );
});

describe("un salvataggio rifiutato", () => {
  it("con la sua frase la mostra com'è, e un 422 fa rileggere le categorie", async () => {
    stubCategories([["Primi piatti"], 200]);
    const frase =
      "«Primi piatti» non è una categoria del ricettario: scegline una dall'elenco, o nessuna.";
    const { client } = renderForm(
      valuesFromRecipe(DETAIL),
      vi.fn(() => Promise.reject(new ApiError(frase, 422, { detail: frase })))
    );
    // la scelta aperta una volta: la query delle categorie esiste, e si può invalidare
    await userEvent.click(screen.getByRole("button", { name: "Cambia la categoria" }));
    await userEvent.click(await screen.findByRole("option", { name: "Primi piatti" }));

    await salva();

    expect(await screen.findByRole("alert")).toHaveTextContent(frase);
    expect(client.getQueryState(["recipe-categories"])?.isInvalidated).toBe(true);
  });

  it("con un elenco di errori di validazione non lo mostra grezzo, e non dice «riprova»", async () => {
    stubCategories([[], 200]);
    renderForm(
      valuesFromRecipe(DETAIL),
      vi.fn(() =>
        Promise.reject(
          new ApiError("troppo lungo", 422, { detail: [{ loc: ["body", "title"], msg: "troppo lungo" }] })
        )
      )
    );

    await salva();

    const avviso = await screen.findByRole("alert");
    expect(avviso).toHaveTextContent(/Il server ha rifiutato la ricetta/);
    expect(avviso.textContent).not.toMatch(/backend/);
    expect(avviso.textContent).not.toMatch(/riprova/i);
  });
});

describe("«Salva» e le righe (T3 Consegna 6b)", () => {
  it("«Salva» non ancora pronto dice perché, sotto di sé, e il tocco non salva", async () => {
    stubCategories([[], 200]);
    const { save } = renderForm({ ...valuesFromRecipe(DETAIL), instructions: "" });

    const salvaBtn = screen.getByRole("button", { name: "Salva le modifiche" });
    expect(salvaBtn).toHaveAttribute("aria-disabled", "true");
    expect(salvaBtn).not.toBeDisabled();
    expect(salvaBtn).toHaveAccessibleDescription(
      "Servono un titolo e un procedimento per salvare."
    );
    // una volta sola, e dopo il pulsante: il motivo non sta più anche sopra
    const motivo = screen.getByText("Servono un titolo e un procedimento per salvare.");
    expect(
      salvaBtn.compareDocumentPosition(motivo) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    await salva();
    expect(save).not.toHaveBeenCalled();
  });

  it("in volo «Salva» si spegne tenendo il fuoco, e non salva due volte", async () => {
    stubCategories([[], 200]);
    const save = vi.fn((_body: RecipeBody) => new Promise<RecipeDetail>(() => {}));
    renderForm(valuesFromRecipe(DETAIL), save);

    await salva();

    const inVolo = screen.getByRole("button", { name: "Salvo…" });
    expect(inVolo).toHaveAttribute("aria-disabled", "true");
    expect(inVolo).toHaveFocus();
    await userEvent.click(inVolo);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("una riga da creare chiede il reparto fra quelli del cibo, col nome della riga", () => {
    stubCategories([[], 200]);
    renderForm({
      ...valuesFromRecipe(DETAIL),
      lines: [
        lineFromDraft(
          { raw_name: "speck", role: "primary", quantity_text: "100 g", ingredient_id: null,
            matched_name: null, confident: false, proposed_category: "carne" },
          0
        ),
      ],
    });

    const reparto = screen.getByRole("combobox", { name: "Reparto per «speck»" });
    expect(reparto).toHaveValue("carne");
    expect(within(reparto).getByRole("option", { name: "Carne" })).toBeInTheDocument();
    expect(within(reparto).queryByRole("option", { name: "Casa" })).toBeNull();
    expect(within(reparto).queryByRole("option", { name: "Igiene" })).toBeNull();
  });
});

describe("R12: un ingrediente che non c'è si aggiunge dal modulo", () => {
  async function offri(testo: string) {
    await userEvent.type(screen.getByLabelText("Aggiungi un ingrediente"), testo);
    return screen.findByRole("button", { name: `Aggiungi «${testo}»` });
  }

  it("«Aggiungi «…»» chiede come si chiama in generale e il reparto, solo del cibo, e la riga si crea salvando", async () => {
    stubCategories([[], 200]);
    const { save } = renderForm(valuesFromRecipe(DETAIL));

    await userEvent.click(await offri("zz tre"));

    const nome = screen.getByLabelText("Come si chiama in generale?");
    expect(nome).toHaveValue("zz tre");
    expect(nome).toHaveFocus();
    const reparto = screen.getByLabelText("Reparto");
    expect(within(reparto).queryByRole("option", { name: "Casa" })).toBeNull();
    expect(within(reparto).queryByRole("option", { name: "Igiene" })).toBeNull();

    await userEvent.clear(nome);
    await userEvent.type(nome, "zucchine");
    await userEvent.selectOptions(reparto, "verdura");
    await userEvent.click(screen.getByRole("button", { name: "Aggiungi alla ricetta" }));

    // il passo si chiude, e la riga è come quelle dell'AI non agganciate
    expect(screen.queryByLabelText("Come si chiama in generale?")).toBeNull();
    const riga = screen.getByRole("button", { name: "Togli zucchine" }).closest("li")!;
    expect(within(riga).getByText("Zucchine")).toBeInTheDocument();
    expect(within(riga).getByText("Salvando lo cerco in anagrafica; se non c'è, lo creo in questo reparto.")).toBeInTheDocument();
    expect(within(riga).getByRole("combobox", { name: "Reparto per «zucchine»" })).toHaveValue(
      "verdura"
    );

    await salva();
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        ingredients: expect.arrayContaining([
          { name: "zucchine", category: "verdura", role: "primary", quantity_text: null },
        ]),
      })
    );
  });

  it("aggiunta la riga, il fuoco va sulla sua quantità: è la prossima cosa da scrivere", async () => {
    stubCategories([[], 200]);
    renderForm(valuesFromRecipe(DETAIL));

    await userEvent.click(await offri("zz tre"));
    await userEvent.click(screen.getByRole("button", { name: "Aggiungi alla ricetta" }));

    expect(screen.getByLabelText("Quantità per zz tre")).toHaveFocus();
  });

  it("lo stesso nome due volte resta una riga, e il nome di una riga che c'è non ne aggiunge un'altra", async () => {
    stubCategories([[], 200]);
    renderForm(valuesFromRecipe(DETAIL));

    for (let volta = 0; volta < 2; volta++) {
      await userEvent.click(await offri("zz tre"));
      await userEvent.click(screen.getByRole("button", { name: "Aggiungi alla ricetta" }));
    }
    expect(screen.getAllByRole("button", { name: "Togli zz tre" })).toHaveLength(1);

    // «Pasta» è già la riga di «pasta»: una seconda il backend la rifiuterebbe come doppia
    await userEvent.click(await offri("Pasta"));
    await userEvent.click(screen.getByRole("button", { name: "Aggiungi alla ricetta" }));
    expect(screen.getAllByRole("button", { name: /^Togli pasta$/i })).toHaveLength(1);
    expect(screen.getByLabelText("Quantità per pasta")).toHaveFocus();
  });

  it("«Annulla» chiude il passo senza aggiungere niente, e il fuoco torna al campo", async () => {
    stubCategories([[], 200]);
    renderForm(valuesFromRecipe(DETAIL));

    await userEvent.click(await offri("zz tre"));
    await userEvent.click(screen.getByRole("button", { name: "Annulla" }));

    expect(screen.queryByLabelText("Come si chiama in generale?")).toBeNull();
    expect(screen.queryByRole("button", { name: "Togli zz tre" })).toBeNull();
    expect(screen.getByLabelText("Aggiungi un ingrediente")).toHaveFocus();
  });

  it("«Aggiungi «…»» c'è anche quando la ricerca trova qualcosa (S6): «zucch» non è per forza «Zucchero»", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((url: unknown) =>
        Promise.resolve(
          new Response(
            JSON.stringify(
              String(url).includes("/ingredients/search")
                ? [{ id: "i9", name: "zucchero", display_name: "Zucchero", category: "dolci", kind: "food" }]
                : []
            ),
            { status: 200 }
          )
        )
      )
    );
    renderForm(valuesFromRecipe(DETAIL));

    const offerta = await offri("zucch");
    expect(screen.getByRole("option", { name: /Zucchero/ })).toBeInTheDocument();
    expect(offerta).toBeInTheDocument();
  });

  // Dopo «Aggiungi «farro»» scegliere anche «Farro» dai suggerimenti faceva due righe, e
  // il salvataggio tornava col 409 delle due righe (T3 Consegna 6b): ora aggancia la riga
  it("dopo «Aggiungi «farro»», scegliere «Farro» dai suggerimenti aggancia quella riga invece di farne due", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((url: unknown) =>
        Promise.resolve(
          new Response(
            JSON.stringify(
              String(url).includes("/ingredients/search")
                ? [{ id: "i7", name: "farro", display_name: "Farro", category: "cereali", kind: "food" }]
                : []
            ),
            { status: 200 }
          )
        )
      )
    );
    const { save } = renderForm(valuesFromRecipe(DETAIL));

    await userEvent.click(await offri("farro"));
    await userEvent.click(screen.getByRole("button", { name: "Aggiungi alla ricetta" }));
    await userEvent.type(screen.getByLabelText("Quantità per farro"), "160 g");
    await userEvent.type(screen.getByLabelText("Aggiungi un ingrediente"), "farro");
    await userEvent.click(await screen.findByRole("option", { name: /Farro/ }));

    expect(screen.getAllByRole("button", { name: /^Togli farro$/i })).toHaveLength(1);
    await salva();
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        ingredients: expect.arrayContaining([
          expect.objectContaining({ ingredient_id: "i7", quantity_text: "160 g" }),
        ]),
      })
    );
  });
});

describe("la nota della riga (piano 20)", () => {
  it("si legge nel suo campo e si corregge; il salvataggio porta la nota nuova", async () => {
    stubCategories([[], 200]);
    const { save } = renderForm(valuesFromRecipe(DETAIL));

    const nota = screen.getByLabelText("Nota per pasta");
    expect(nota).toHaveValue("al dente");
    expect(nota).toHaveAttribute("maxlength", "300");
    await userEvent.clear(nota);
    await userEvent.type(nota, "molto al dente");
    await salva();

    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        ingredients: expect.arrayContaining([
          { ingredient_id: "i1", role: "primary", quantity_text: "320 g", note: "molto al dente" },
        ]),
      })
    );
  });

  it("svuotato il campo, la nota si toglie: la riga parte senza", async () => {
    stubCategories([[], 200]);
    const { save } = renderForm(valuesFromRecipe(DETAIL));

    await userEvent.clear(screen.getByLabelText("Nota per pasta"));
    await salva();

    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        ingredients: expect.arrayContaining([
          { ingredient_id: "i1", role: "primary", quantity_text: "320 g" },
        ]),
      })
    );
  });

  it("una riga senza nota offre «Aggiungi una nota», che apre il campo col fuoco", async () => {
    stubCategories([[], 200]);
    const { save } = renderForm(valuesFromRecipe(DETAIL));

    expect(screen.queryByLabelText("Nota per basilico")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Aggiungi una nota: basilico" }));

    const nota = screen.getByLabelText("Nota per basilico");
    expect(nota).toHaveFocus();
    expect(screen.queryByRole("button", { name: "Aggiungi una nota: basilico" })).toBeNull();
    await userEvent.type(nota, "fresco");
    await salva();

    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        ingredients: expect.arrayContaining([
          { ingredient_id: "i2", role: "secondary", quantity_text: null, note: "fresco" },
        ]),
      })
    );
  });

  it("aperto e lasciato vuoto, il campo non aggiunge niente al salvataggio", async () => {
    stubCategories([[], 200]);
    const { save } = renderForm(valuesFromRecipe(DETAIL));

    await userEvent.click(screen.getByRole("button", { name: "Aggiungi una nota: basilico" }));
    await salva();

    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        ingredients: expect.arrayContaining([
          { ingredient_id: "i2", role: "secondary", quantity_text: null },
        ]),
      })
    );
  });

  it("anche una riga nuova di R12 ha la sua nota", async () => {
    stubCategories([[], 200]);
    const { save } = renderForm(valuesFromRecipe(DETAIL));

    await userEvent.type(screen.getByLabelText("Aggiungi un ingrediente"), "zz tre");
    await userEvent.click(await screen.findByRole("button", { name: "Aggiungi «zz tre»" }));
    await userEvent.click(screen.getByRole("button", { name: "Aggiungi alla ricetta" }));
    await userEvent.click(screen.getByRole("button", { name: "Aggiungi una nota: zz tre" }));
    await userEvent.type(screen.getByLabelText("Nota per zz tre"), "a cubetti");
    await salva();

    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        ingredients: expect.arrayContaining([
          { name: "zz tre", category: "altro", role: "primary", quantity_text: null, note: "a cubetti" },
        ]),
      })
    );
  });
});

describe("il passo del nome dice un non alimentare dell'anagrafica (piano 20)", () => {
  const DETERSIVO: Ingredient = {
    id: "i-det", name: "detersivo per i piatti", display_name: "Detersivo per i piatti",
    category: "casa", kind: "non_food", matched_alias: null,
  };

  /** `GET /ingredients/match` risponde con `risposta(nome)`; ogni altra chiamata con `[]`. */
  function stubMatch(risposta: (name: string) => Response) {
    const spy = vi.fn((url: unknown) => {
      const indirizzo = new URL(String(url), "http://spena.test");
      if (indirizzo.pathname.endsWith("/ingredients/match"))
        return Promise.resolve(risposta(indirizzo.searchParams.get("name") ?? ""));
      return Promise.resolve(new Response("[]", { status: 200 }));
    });
    vi.stubGlobal("fetch", spy);
    return spy;
  }

  function risponde(ingredient: Ingredient | null) {
    return new Response(JSON.stringify({ ingredient }), { status: 200 });
  }

  const comeDetersivo = (name: string) =>
    risponde(name.trim().toLowerCase() === "detersivo per i piatti" ? DETERSIVO : null);

  async function apriIlPasso(testo: string) {
    await userEvent.type(screen.getByLabelText("Aggiungi un ingrediente"), testo);
    await userEvent.click(await screen.findByRole("button", { name: `Aggiungi «${testo}»` }));
  }

  it("lo dice nel passo, col collegamento all'anagrafica, e la riga non si aggiunge", async () => {
    stubMatch(comeDetersivo);
    renderForm(valuesFromRecipe(DETAIL));

    await apriIlPasso("detersivo per i piatti");

    expect(
      await screen.findByText(
        "In anagrafica questo nome è «Detersivo per i piatti», un non alimentare: una ricetta non può averlo. Scrivi un altro nome; se invece è l'anagrafica a sbagliare, correggila."
      )
    ).toBeInTheDocument();
    const collegamento = screen.getByRole("link", {
      name: "Correggi «Detersivo per i piatti» in Anagrafica",
    });
    expect(collegamento).toHaveAttribute("href", "/anagrafica/ingrediente/i-det");
    expect(collegamento).toHaveAttribute("target", "_blank");
    expect(screen.getByText("Si apre a parte: la ricetta resta qui com'è.")).toBeInTheDocument();

    const aggiungi = screen.getByRole("button", { name: "Aggiungi alla ricetta" });
    expect(aggiungi).toHaveAttribute("aria-disabled", "true");
    expect(aggiungi).toHaveAccessibleDescription("Cambia il nome: questo è un non alimentare.");
    await userEvent.click(aggiungi);
    expect(screen.queryByRole("button", { name: "Togli detersivo per i piatti" })).toBeNull();
    expect(screen.getByLabelText("Come si chiama in generale?")).toBeInTheDocument();
  });

  it("cambiato il nome, l'avviso sparisce e la riga si aggiunge", async () => {
    stubMatch(comeDetersivo);
    renderForm(valuesFromRecipe(DETAIL));
    await apriIlPasso("detersivo per i piatti");
    await screen.findByText(/un non alimentare: una ricetta non può averlo/);

    const nome = screen.getByLabelText("Come si chiama in generale?");
    await userEvent.clear(nome);
    await userEvent.type(nome, "zucchine");

    await waitFor(() =>
      expect(screen.queryByText(/un non alimentare: una ricetta non può averlo/)).toBeNull()
    );
    const aggiungi = screen.getByRole("button", { name: "Aggiungi alla ricetta" });
    expect(aggiungi).not.toHaveAttribute("aria-disabled");
    await userEvent.click(aggiungi);
    expect(screen.getByRole("button", { name: "Togli zucchine" })).toBeInTheDocument();
  });

  it("se il server non risponde, il passo non si ferma: decide il salvataggio", async () => {
    const spy = stubMatch(() => new Response(JSON.stringify({ detail: "giù" }), { status: 500 }));
    renderForm(valuesFromRecipe(DETAIL));

    await apriIlPasso("detersivo per i piatti");
    await waitFor(() =>
      expect(spy.mock.calls.some(([url]) => String(url).includes("/ingredients/match"))).toBe(true)
    );

    expect(screen.queryByText(/un non alimentare/)).toBeNull();
    const aggiungi = screen.getByRole("button", { name: "Aggiungi alla ricetta" });
    expect(aggiungi).not.toHaveAttribute("aria-disabled");
    await userEvent.click(aggiungi);
    expect(screen.getByRole("button", { name: "Togli detersivo per i piatti" })).toBeInTheDocument();
  });

  it("tornati alla finestra dopo aver corretto l'anagrafica, l'avviso si rilegge", async () => {
    let attuale: Ingredient = DETERSIVO;
    stubMatch(() => risponde(attuale));
    renderForm(valuesFromRecipe(DETAIL));
    await apriIlPasso("detersivo per i piatti");
    await screen.findByText(/un non alimentare: una ricetta non può averlo/);

    // corretto in un'altra scheda: ora è un alimento; il ritorno alla finestra rifà la domanda
    attuale = { ...DETERSIVO, category: "altro", kind: "food" };
    try {
      act(() => focusManager.setFocused(false));
      act(() => focusManager.setFocused(true));
      await waitFor(() =>
        expect(screen.queryByText(/un non alimentare: una ricetta non può averlo/)).toBeNull()
      );
      expect(screen.getByRole("button", { name: "Aggiungi alla ricetta" })).not.toHaveAttribute(
        "aria-disabled"
      );
    } finally {
      focusManager.setFocused(undefined);
    }
  });

  it("con l'avviso, l'Invio nel campo del nome non aggiunge la riga", async () => {
    stubMatch(comeDetersivo);
    renderForm(valuesFromRecipe(DETAIL));
    await apriIlPasso("detersivo per i piatti");
    await screen.findByText(/un non alimentare: una ricetta non può averlo/);

    await userEvent.type(screen.getByLabelText("Come si chiama in generale?"), "{Enter}");

    expect(screen.queryByRole("button", { name: "Togli detersivo per i piatti" })).toBeNull();
    expect(screen.getByLabelText("Come si chiama in generale?")).toBeInTheDocument();
  });
});
