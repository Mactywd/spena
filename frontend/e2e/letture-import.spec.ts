import { expect, test, type Page } from "@playwright/test";

/**
 * Le letture dell'import e il non alimentare che perde i sostituti, nel browser vero, a
 * 375×812. La gradazione («70% 200 g») e «di una tazza» si leggono e si riscalano; e un
 * ingrediente che diventa non alimentare lo dice, prima di salvare, che perde la sua voce
 * dei sostituti, e dopo non ne ha più.
 *
 * La ricetta si crea con `page.request` e si archivia nel `finally`. L'ingrediente nuovo
 * non si cancella (non c'è una rotta): lo stack si butta con `down -v`.
 */
const PASSWORD = process.env.E2E_PASSWORD ?? "test";

async function entra(page: Page) {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Entra", exact: true }).click();
  await expect(page.getByLabel("Aggiungi alla lista")).toBeVisible();
}

async function ingrediente(page: Page, nome: string): Promise<string> {
  const risposta = await page.request.get(`/api/v1/ingredients/search?q=${encodeURIComponent(nome)}`);
  expect(risposta.ok()).toBe(true);
  const trovati = (await risposta.json()) as { id: string; name: string }[];
  const voce = trovati.find((trovato) => trovato.name === nome);
  expect(voce, `«${nome}» non è nel seme`).toBeDefined();
  return voce!.id;
}

function riga(page: Page, nome: string) {
  return page.getByRole("listitem").filter({ hasText: nome });
}

// stringhe e non funzioni: questo file lo compila tsconfig.node.json, senza la libreria DOM
async function nonScorreDiLato(page: Page, schermata: string) {
  await page.waitForLoadState("networkidle");
  const scrollWidth = await page.evaluate<number>("document.documentElement.scrollWidth");
  const clientWidth = await page.evaluate<number>("document.documentElement.clientWidth");
  expect(scrollWidth, `${schermata} scorre di lato`).toBeLessThanOrEqual(clientWidth);
}

test("la gradazione e «di una tazza» si leggono, e la dose riscalata tiene la gradazione", async ({
  page,
}) => {
  await entra(page);
  const cioccolato = await ingrediente(page, "cioccolato fondente");
  const aceto = await ingrediente(page, "aceto di vino");
  const creata = await page.request.post("/api/v1/recipes", {
    data: {
      title: `Letture dell'import e2e ${Date.now()}`,
      instructions: "Scioglie il cioccolato, poi aggiungi l'aceto.",
      servings: 2,
      source: "manual",
      ingredients: [
        { ingredient_id: cioccolato, role: "primary", quantity_text: "70% 200 g" },
        { ingredient_id: aceto, role: "secondary", quantity_text: "1/4 di una tazza" },
      ],
    },
  });
  expect(creata.ok()).toBe(true);
  const id = ((await creata.json()) as { id: string }).id;
  try {
    await page.goto(`/ricette/${id}`);
    await expect(riga(page, "cioccolato fondente")).toContainText("70% 200 g");
    await expect(riga(page, "aceto di vino")).toContainText("1/4 di una tazza");
    await nonScorreDiLato(page, "il dettaglio a 2 porzioni");

    await page.getByRole("button", { name: "Una porzione in più" }).click();
    await expect(riga(page, "cioccolato fondente")).toContainText("70% 300 g");
    await expect(riga(page, "aceto di vino")).toContainText("0,375 tazza");
    await nonScorreDiLato(page, "il dettaglio a 3 porzioni");
  } finally {
    const tolta = await page.request.patch(`/api/v1/recipes/${id}`, { data: { archived: true } });
    expect.soft(tolta.ok(), `pulizia: la ricetta ${id} non si è eliminata`).toBe(true);
  }
});

test("diventando non alimentare perde i sostituti, e lo dice prima", async ({ page }) => {
  await entra(page);
  const creato = await page.request.post("/api/v1/ingredients", {
    data: {
      name: `ortaggio letture ${Date.now()}`,
      display_name: `Ortaggio letture ${Date.now()}`,
      category: "verdura",
    },
  });
  expect(creato.ok()).toBe(true);
  const id = ((await creato.json()) as { id: string }).id;
  const voce = await page.request.put(`/api/v1/ingredients/${id}/substitutes/salato`, {
    data: { verdict: "omit" },
  });
  expect(voce.ok()).toBe(true);

  await page.goto(`/anagrafica/ingrediente/${id}`);
  await expect(page.getByRole("heading", { name: "Sostituti", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Cambia reparto" }).click();
  await page.getByLabel("Reparto", { exact: true }).selectOption("casa");
  await expect(
    page.getByText("Salvando, si toglie anche la sua voce dei sostituti: un non alimentare non ne ha.")
  ).toBeVisible();
  await nonScorreDiLato(page, "il modulo «Cambia reparto» con la frase");

  await page.getByRole("button", { name: "Salva il reparto" }).click();
  await expect(page.getByRole("heading", { name: "Sostituti", exact: true })).toHaveCount(0);

  const dopo = await page.request.get(`/api/v1/ingredients/${id}`);
  expect(dopo.ok()).toBe(true);
  const dettaglio = (await dopo.json()) as { kind: string; usage: { substitute_voices: number } };
  expect(dettaglio.kind).toBe("non_food");
  expect(dettaglio.usage.substitute_voices).toBe(0);
  await nonScorreDiLato(page, "la scheda dopo il cambio di reparto");
});
