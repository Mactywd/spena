import { describe, expect, it } from "vitest";
import type { DraftIngredient, Ingredient, RecipeDetail, RecipeDraft } from "../../domain/types";
import {
  EMPTY_FORM,
  NOTE_MAX,
  addNewLine,
  applyDraft,
  attachIngredient,
  lineFromDraft,
  lineFromIngredient,
  lineFromNewName,
  matchNote,
  recipeBody,
  savableLines,
  showsMatch,
  validationProblem,
  valuesFromRecipe,
} from "./formModel";

const DETAIL: RecipeDetail = {
  version: "v1", id: "r1", title: "Pasta al pomodoro", description: null, source: "dataset",
  missing: 0, cookable: true, missing_names: [], image_url: null, prep_minutes: null,
  cook_minutes: null, category: "Primi piatti", cost: 2, archived_at: null, main_department: null,
  instructions: "Cuoci.", servings: 4, source_ref: "https://esempio.invalid/pasta",
  scaled_to: null, unscalable_lines: 0, dose_lines: 1, anchor: null, owned_by_import: true, derived_from: null,
  ingredients: [
    { ingredient_id: "i1", ingredient_name: "pasta", role: "primary", quantity_text: "320 g",
      quantity_display: "320 g", quantity_scaled: false, anchorable: true, anchor_unit: "g", note: "al dente",
      availability: "available", satisfied: true },
    { ingredient_id: "i2", ingredient_name: "basilico", role: "secondary", quantity_text: null,
      quantity_display: null, quantity_scaled: false, anchorable: false, anchor_unit: null, note: null,
      availability: "missing", satisfied: false },
  ],
};

const ZAFFERANO: Ingredient = {
  id: "i9", name: "zafferano", display_name: "Zafferano", category: "spezie", kind: "food", matched_alias: null,
};

function bozza(overrides: Partial<DraftIngredient>): DraftIngredient {
  return {
    raw_name: "pasta", role: "primary", quantity_text: "180 g", ingredient_id: "i1",
    matched_name: "pasta", confident: true, proposed_category: null, ...overrides,
  };
}

describe("il modulo riempito da una ricetta salvata", () => {
  it("riprende i campi, la dose scritta e la nota", () => {
    const values = valuesFromRecipe(DETAIL);

    expect(values).toMatchObject({
      title: "Pasta al pomodoro", description: "", category: "Primi piatti",
      servingsText: "4", cost: 2, instructions: "Cuoci.",
    });
    expect(values.lines.map((l) => [l.label, l.role, l.quantityText, l.note, l.included])).toEqual([
      ["pasta", "primary", "320 g", "al dente", true],
      ["basilico", "secondary", "", null, true],
    ]);
  });

  it("la dose è quella scritta, non quella riscalata", () => {
    const riscalata: RecipeDetail = {
      ...DETAIL,
      ingredients: [{ ...DETAIL.ingredients[0], quantity_display: "640 g", quantity_scaled: true }],
    };
    expect(valuesFromRecipe(riscalata).lines[0].quantityText).toBe("320 g");
  });

  it("salvato senza toccare niente, torna identico, con la nota solo dove c'è", () => {
    expect(recipeBody(valuesFromRecipe(DETAIL))).toEqual({
      title: "Pasta al pomodoro", description: null, category: "Primi piatti",
      instructions: "Cuoci.", servings: 4, cost: 2, prep_minutes: null, cook_minutes: null,
      ingredients: [
        { ingredient_id: "i1", role: "primary", quantity_text: "320 g", note: "al dente" },
        { ingredient_id: "i2", role: "secondary", quantity_text: null },
      ],
    });
  });
});

describe("i tempi", () => {
  it("i tempi vanno e tornano", () => {
    const values = valuesFromRecipe({ ...DETAIL, prep_minutes: 15, cook_minutes: null });
    expect(values.prepMinutesText).toBe("15");
    expect(values.cookMinutesText).toBe("");
    expect(recipeBody(values)).toMatchObject({ prep_minutes: 15, cook_minutes: null });
  });

  it("un tempo fuori scala già salvato non ferma il salvataggio e non si rimanda", () => {
    const values = valuesFromRecipe({ ...DETAIL, prep_minutes: 2880, cook_minutes: 40 });
    expect(validationProblem(values)).toBeNull();
    const body = recipeBody(values);
    expect(body).not.toHaveProperty("prep_minutes");
    expect(body).toMatchObject({ cook_minutes: 40 });
  });

  it("un nuovo tempo fuori scala si rifiuta, uno in scala si manda", () => {
    const values = valuesFromRecipe({ ...DETAIL, prep_minutes: 2880, cook_minutes: 40 });
    const frase = "I minuti vanno scritti come numero intero, da 0 a 1440.";
    expect(validationProblem({ ...values, prepMinutesText: "3000" })).toBe(frase);
    const cambiato = { ...values, prepMinutesText: "30" };
    expect(validationProblem(cambiato)).toBeNull();
    expect(recipeBody(cambiato)).toMatchObject({ prep_minutes: 30 });
  });

  it("remove_image c'è solo se la foto si toglie", () => {
    const values = valuesFromRecipe({ ...DETAIL, image_url: "https://esempio.invalid/a.jpg" });
    expect(values.imageUrl).toBe("https://esempio.invalid/a.jpg");
    expect(recipeBody(values)).not.toHaveProperty("remove_image");
    expect(recipeBody({ ...values, removeImage: true })).toMatchObject({ remove_image: true });
  });

  it.each(["12,5", "-3", "2000", "dieci"])("un tempo come «%s» non si salva", (testo) => {
    const base = { ...EMPTY_FORM, title: "x", instructions: "y" };
    const frase = "I minuti vanno scritti come numero intero, da 0 a 1440.";
    expect(validationProblem({ ...base, prepMinutesText: testo })).toBe(frase);
    expect(validationProblem({ ...base, cookMinutesText: testo })).toBe(frase);
  });

  it("0 e 1440 vanno bene", () => {
    const base = { ...EMPTY_FORM, title: "x", instructions: "y" };
    expect(validationProblem({ ...base, prepMinutesText: "0", cookMinutesText: "1440" })).toBeNull();
  });
});

describe("la bozza dell'AI", () => {
  it("la bozza porta tempi e note", () => {
    const conTempi = applyDraft(EMPTY_FORM, {
      title: "B", description: null, instructions: "I", servings: 2, cost: null, cook_minutes: 0,
      ingredients: [bozza({ note: "al dente" })],
    });
    expect(conTempi.cookMinutesText).toBe("0");
    expect(conTempi.prepMinutesText).toBe("");
    expect(conTempi.lines[0].note).toBe("al dente");

    const senza = applyDraft(EMPTY_FORM, {
      title: "B", description: null, instructions: "I", servings: 2, cost: null,
      ingredients: [bozza({})],
    });
    expect(senza.prepMinutesText).toBe("");
    expect(senza.cookMinutesText).toBe("");
    expect(senza.lines[0].note).toBeNull();
  });

  const DRAFT: RecipeDraft = {
    title: "Bozza", description: "Svelta", instructions: "1. Cuoci.", servings: 2, cost: 3,
    ingredients: [bozza({})],
  };

  it("sostituisce le righe del modello e lascia quelle scelte da te, e la categoria", () => {
    const prima = {
      ...EMPTY_FORM,
      category: "Primi piatti",
      lines: [lineFromDraft(bozza({ raw_name: "vecchia" }), 0), lineFromIngredient(ZAFFERANO)],
    };

    const dopo = applyDraft(prima, DRAFT);

    expect(dopo.lines.map((l) => l.label)).toEqual(["pasta", "Zafferano"]);
    expect(dopo).toMatchObject({
      title: "Bozza", description: "Svelta", servingsText: "2", cost: 3, category: "Primi piatti",
    });
  });

  it("un aggancio incerto non confermato non parte; una riga da creare parte con nome e categoria", () => {
    const values = {
      ...EMPTY_FORM, title: "x", instructions: "y",
      lines: [
        lineFromDraft(bozza({ raw_name: "basilico fresco", ingredient_id: "i2", matched_name: "basilico", confident: false }), 0),
        lineFromDraft(bozza({ raw_name: "Speck", quantity_text: "", ingredient_id: null, matched_name: null, confident: false, proposed_category: "carne" }), 1),
      ],
    };

    expect(recipeBody(values).ingredients).toEqual([
      { name: "speck", category: "carne", role: "primary", quantity_text: null },
    ]);
  });
});

describe("prima di mandare", () => {
  it("dice cosa manca o cosa è fuori scala", () => {
    expect(validationProblem(EMPTY_FORM)).toMatch(/servono un titolo e un procedimento/i);
    expect(validationProblem({ ...EMPTY_FORM, title: "x", instructions: "y", servingsText: "0" })).toMatch(/tra 1 e 50/);
    expect(validationProblem({ ...EMPTY_FORM, title: "x", instructions: "y" })).toBeNull();
  });
});

describe("il nome si scrive una volta", () => {
  it("la nota di una riga da creare non ripete il nome", () => {
    const speck = lineFromDraft(
      bozza({ raw_name: "Speck", ingredient_id: null, matched_name: null, confident: false, proposed_category: "carne" }),
      0
    );
    expect(matchNote(speck)).toBe("da creare salvando");
    // «non in anagrafica» tiene il nome: un test di «Scrivi una ricetta» lo cerca lì
    expect(matchNote(lineFromDraft(bozza({ raw_name: "Zafferano", ingredient_id: null, matched_name: null }), 1)))
      .toBe("Zafferano non in anagrafica, sarà escluso");
  });

  // la bozza dice perché una riga non è agganciata: un non alimentare in anagrafica c'è,
  // e «non in anagrafica» sarebbe falso (Parte X)
  it("una riga che il server dice non alimentare lo dice, e resta esclusa", () => {
    const riga = lineFromDraft(
      bozza({ raw_name: "carta forno", ingredient_id: null, matched_name: null, confident: false, non_food: true }),
      0
    );
    expect(riga.nonFood).toBe(true);
    expect(matchNote(riga)).toBe("carta forno non è un alimento, sarà escluso");
    expect(savableLines([riga])).toEqual([]);
  });

  it("senza `non_food` una riga sconosciuta resta «non in anagrafica»", () => {
    const riga = lineFromDraft(
      bozza({ raw_name: "Zafferano", ingredient_id: null, matched_name: null, confident: false }),
      0
    );
    expect(riga.nonFood).toBe(false);
    expect(matchNote(riga)).toBe("Zafferano non in anagrafica, sarà escluso");
  });

  it("la nota dell'aggancio compare solo se dice qualcosa di diverso", () => {
    expect(showsMatch(lineFromIngredient(ZAFFERANO))).toBe(false);
    expect(showsMatch(valuesFromRecipe(DETAIL).lines[0])).toBe(false);
    expect(showsMatch(lineFromDraft(bozza({}), 0))).toBe(false);
    expect(showsMatch(lineFromDraft(bozza({ raw_name: "basilico fresco", matched_name: "basilico" }), 0))).toBe(true);
    expect(showsMatch(lineFromDraft(bozza({ confident: false }), 0))).toBe(true);
    expect(showsMatch(lineFromDraft(bozza({ ingredient_id: null, matched_name: null }), 0))).toBe(true);
  });
});

describe("R12: le righe di un nome nuovo", () => {
  it("una riga nuova è come quelle dell'AI non agganciate, e parte salvando con nome e reparto", () => {
    const riga = lineFromNewName("  Zucchine ", "verdura");
    expect(riga).toMatchObject({
      key: "new:zucchine", label: "Zucchine", ingredientId: null, proposedCategory: "verdura",
      manual: true, included: true, role: "primary", uncertain: false,
    });
    const corpo = recipeBody({
      ...EMPTY_FORM, title: "T", instructions: "I", lines: [riga],
    });
    expect(corpo.ingredients).toEqual([
      { name: "zucchine", category: "verdura", role: "primary", quantity_text: null },
    ]);
  });

  it("un nome che non c'è si aggiunge in fondo, e torna la sua chiave", () => {
    const { lines, key } = addNewLine([], "zz tre", "verdura");
    expect(lines).toHaveLength(1);
    expect(key).toBe("new:zz tre");
    expect(lines[0].key).toBe(key);
  });

  it("lo stesso nome due volte resta una riga sola, anche con maiuscole e spazi diversi, e torna inclusa", () => {
    const prima = addNewLine([], "zz tre", "verdura").lines;
    const esclusa = [{ ...prima[0], included: false }];
    const { lines, key } = addNewLine(esclusa, " ZZ Tre ", "frutta");
    expect(lines).toHaveLength(1);
    expect(key).toBe("new:zz tre");
    expect(lines[0].included).toBe(true);
    // il reparto scelto la prima volta resta: la riga c'era già
    expect(lines[0].proposedCategory).toBe("verdura");
  });

  it("un nome che è già una riga non ne aggiunge un'altra: include quella, e a una riga dell'AI senza reparto dà il reparto", () => {
    const agganciata = lineFromDraft(
      { raw_name: "basilico fresco", role: "secondary", quantity_text: null, ingredient_id: "i2",
        matched_name: "basilico", confident: false, proposed_category: null },
      0
    );
    const ignota = lineFromDraft(
      { raw_name: "zafferano di Navelli", role: "secondary", quantity_text: null,
        ingredient_id: null, matched_name: null, confident: false, proposed_category: null },
      1
    );

    const conBasilico = addNewLine([agganciata, ignota], "Basilico", "spezie");
    expect(conBasilico.lines).toHaveLength(2);
    expect(conBasilico.key).toBe(agganciata.key);
    expect(conBasilico.lines[0].included).toBe(true);
    expect(conBasilico.lines[0].proposedCategory).toBeNull();

    const conZafferano = addNewLine([agganciata, ignota], "zafferano di navelli", "spezie");
    expect(conZafferano.lines).toHaveLength(2);
    expect(conZafferano.key).toBe(ignota.key);
    // era «non in anagrafica, sarà escluso»: col reparto, parte salvando
    expect(conZafferano.lines[1].proposedCategory).toBe("spezie");
    expect(savableLines(conZafferano.lines).map((line) => line.key)).toContain(ignota.key);
  });
});

describe("la nota della riga (piano 20)", () => {
  it("il limite è quello della colonna: 300", () => {
    expect(NOTE_MAX).toBe(300);
  });

  it("si manda senza spazi ai bordi; vuota o di soli spazi non si manda, e il server salva null", () => {
    const values = valuesFromRecipe(DETAIL);
    const [pasta, basilico] = values.lines;
    const corpo = recipeBody({
      ...values,
      lines: [{ ...pasta, note: "  molto al dente  " }, { ...basilico, note: "   " }],
    });
    expect(corpo.ingredients).toEqual([
      { ingredient_id: "i1", role: "primary", quantity_text: "320 g", note: "molto al dente" },
      { ingredient_id: "i2", role: "secondary", quantity_text: null },
    ]);
  });

  it("anche una riga nuova di R12 porta la sua nota", () => {
    const riga = { ...lineFromNewName("speck", "carne"), note: "a cubetti" };
    const corpo = recipeBody({ ...EMPTY_FORM, title: "Speck", instructions: "Taglia.", lines: [riga] });
    expect(corpo.ingredients).toEqual([
      { name: "speck", category: "carne", role: "primary", quantity_text: null, note: "a cubetti" },
    ]);
  });

  it("una nota oltre 300 caratteri si dice prima di salvare", () => {
    const values = valuesFromRecipe(DETAIL);
    const [pasta] = values.lines;
    expect(validationProblem({ ...values, lines: [{ ...pasta, note: "a".repeat(301) }] })).toBe(
      "La nota di «pasta» è troppo lunga: massimo 300 caratteri."
    );
    expect(validationProblem({ ...values, lines: [{ ...pasta, note: "a".repeat(300) }] })).toBeNull();
  });
});

describe("attachIngredient: scegliere un ingrediente dal selettore", () => {
  const FARRO: Ingredient = {
    id: "i7", name: "farro", display_name: "Farro", category: "cereali", kind: "food", matched_alias: null,
  };

  it("dopo «Aggiungi «farro»», scegliere «Farro» aggancia quella riga: una sola, con la sua dose", () => {
    const nuova = { ...lineFromNewName("farro", "cereali"), quantityText: "160 g", role: "secondary" as const };
    const righe = attachIngredient([nuova], FARRO);
    expect(righe).toHaveLength(1);
    expect(righe[0]).toMatchObject({
      key: nuova.key, label: "farro", ingredientId: "i7", matchedName: "farro",
      proposedCategory: null, included: true, quantityText: "160 g", role: "secondary",
    });
  });

  it("una riga dell'AI «non in anagrafica» con lo stesso nome si aggancia anche lei", () => {
    const ai = lineFromDraft(
      bozza({ raw_name: "Zafferano", ingredient_id: null, matched_name: null, confident: false }),
      0
    );
    const righe = attachIngredient([ai], ZAFFERANO);
    expect(righe).toHaveLength(1);
    expect(righe[0]).toMatchObject({ ingredientId: "i9", included: true, proposedCategory: null });
    expect(savableLines(righe)).toHaveLength(1);
  });

  it("un nome diverso fa una riga nuova", () => {
    const righe = attachIngredient([lineFromNewName("orzo", "cereali")], FARRO);
    expect(righe.map((riga) => riga.label)).toEqual(["orzo", "Farro"]);
  });

  it("una riga che lo indica già si include e basta", () => {
    const esclusa = { ...lineFromIngredient(FARRO), included: false };
    const righe = attachIngredient([esclusa], FARRO);
    expect(righe).toHaveLength(1);
    expect(righe[0].included).toBe(true);
  });
});
