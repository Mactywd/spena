import { expect, test } from "@playwright/test";

/**
 * La nota della dispensa (Mattia, 2026-12-12): «pera», tenuto premuto il nome, «4», e la
 * riga dice «Pera (4)». Qui e non solo in Vitest perché due cose le vede solo un
 * browser vero: il contorno della zona armata è CSS che Tailwind costruisce e jsdom non
 * calcola, e il clic che Chromium manda dopo il rilascio è quello vero, non uno finto.
 *
 * La pressione è del mouse (`mouse.down`, attesa, `mouse.up`): Playwright non sa tenere
 * premuto un dito, e la zona ascolta eventi `pointer`, gli stessi per tutti e due.
 *
 * La voce porta un prodotto col nome timestampato, per riconoscerne la riga, e in fondo
 * si toglie insieme al prodotto, come in `anagrafica.spec.ts`.
 */
const PASSWORD = process.env.E2E_PASSWORD ?? "test";

test("tenendo premuto «pera» si scrive «4», che si legge fra parentesi; il link non si apre", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Entra", exact: true }).click();
  await expect(page.getByLabel("Aggiungi alla lista")).toBeVisible();

  const cercate = await page.request.get("/api/v1/ingredients/search?q=pera");
  const pera = ((await cercate.json()) as { id: string; name: string }[]).find((i) => i.name === "pera");
  expect(pera, "«pera» non è nel seme").toBeDefined();
  const nome = `Pere e2e ${Date.now()}`;
  const creato = await page.request.post("/api/v1/products", {
    data: { ingredient_id: pera!.id, name: nome },
  });
  expect(creato.ok()).toBe(true);
  const { id: prodottoId } = (await creato.json()) as { id: string };
  let voceId: string | undefined;

  try {
    const inDispensa = await page.request.post("/api/v1/pantry", {
      data: { ingredient_id: pera!.id, product_id: prodottoId },
    });
    expect(inDispensa.ok()).toBe(true);
    voceId = (await inDispensa.json()).id as string;

    await page.getByRole("link", { name: "Dispensa", exact: true }).click();
    const riga = page.locator("li", { hasText: nome });
    const link = riga.getByRole("link", { name: "Pera" });
    await expect(link).toBeVisible();
    // la zona della pressione: il primo antenato del link che occupa la colonna
    const zona = link.locator("xpath=ancestor::div[contains(@class, 'flex-1')][1]");

    await link.hover();
    await page.mouse.down();
    // armata: il contorno si vede, e il campo non c'è ancora
    await expect(zona).toHaveAttribute("data-armed", "true");
    // una stringa e non una funzione: questo file lo compila tsconfig.node.json, senza DOM
    const contorno = (await zona.evaluate("(el) => getComputedStyle(el).outlineColor")) as string;
    expect(contorno).not.toBe("rgba(0, 0, 0, 0)");
    await expect(riga.getByLabel(/^Nota per /)).toHaveCount(0);
    await page.mouse.up();

    const campo = riga.getByLabel(/^Nota per /);
    await expect(campo).toBeFocused();
    // il clic del rilascio non ha aperto la scheda della pera
    await expect(page).toHaveURL(/\/dispensa$/);
    await campo.fill("4");
    await campo.press("Enter");

    await expect(riga.getByText("(4)", { exact: true })).toBeVisible();
    await expect(campo).toHaveCount(0);
    // la nota stava nel database, non solo a video
    const voci = (await (await page.request.get("/api/v1/pantry")).json()) as { id: string; note: string | null }[];
    expect(voci.find((v) => v.id === voceId)?.note).toBe("4");

    // e un clic semplice sul nome torna ad aprire la scheda
    await link.click();
    await expect(page).toHaveURL(/\/anagrafica\//);
  } finally {
    if (voceId) {
      try {
        await page.request.patch(`/api/v1/pantry/${voceId}`, { data: { archived: true } });
      } catch (guasto) {
        console.warn(`pulizia: non sono riuscito ad archiviare la voce ${voceId}`, guasto);
      }
    }
    try {
      await page.request.delete(`/api/v1/products/${prodottoId}`);
    } catch (guasto) {
      console.warn(`pulizia: non sono riuscito a eliminare il prodotto ${prodottoId}`, guasto);
    }
  }
});
