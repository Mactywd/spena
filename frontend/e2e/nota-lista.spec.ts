import { expect, test } from "@playwright/test";

/**
 * La nota in Lista (Mattia, 2026-12-12: «soprattutto per le cose in lista»): tenendo
 * premuta «pere» si scrive «4», e la riga dice «Pere (4)». Qui, nel Chromium vero, la
 * cosa che jsdom non può provare: la label che prende la pressione è quella della
 * casella, e il browser, al clic che segue il rilascio, spunterebbe la voce. Non deve.
 *
 * Poi la nota segue la spesa: sistemata la voce, la confezione in dispensa porta «4»
 * (deciso da Mattia lo stesso giorno). La sistemazione passa da `page.request`, come le
 * voci di `anagrafica.spec.ts`: il gesto qui è la nota, non «Sistema la spesa».
 */
const PASSWORD = process.env.E2E_PASSWORD ?? "test";

test("tenendo premuta una voce della lista si scrive «4», la voce non si spunta, e la nota va in dispensa", async ({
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
  const testo = `pere e2e ${Date.now()}`;
  const creata = await page.request.post("/api/v1/shopping-list", {
    data: { raw_text: testo, ingredient_id: pera!.id },
  });
  expect(creata.ok()).toBe(true);
  const { id: voceId } = (await creata.json()) as { id: string };
  let dispensaId: string | undefined;

  try {
    await page.reload();
    const casella = page.getByRole("checkbox", { name: "pera" });
    await expect(casella).not.toBeChecked();
    const scritta = page.getByText(new RegExp(`^${testo}$`, "i"));

    await scritta.hover();
    await page.mouse.down();
    const label = page.locator("label", { has: casella });
    await expect(label).toHaveAttribute("data-armed", "true");
    await page.mouse.up();

    const campo = page.getByLabel(new RegExp(`^Nota per ${testo}$`));
    await expect(campo).toBeFocused();
    // il clic del rilascio non ha spuntato la voce
    await expect(casella).not.toBeChecked();
    await campo.fill("4");
    await campo.press("Enter");

    await expect(label.getByText("(4)")).toBeVisible();
    await expect(casella).toBeFocused();
    await expect(casella).not.toBeChecked();
    // un tocco breve spunta ancora, e la nota resta
    await scritta.click();
    await expect(casella).toBeChecked();
    await expect(label.getByText("(4)")).toBeVisible();

    // la nota segue la spesa in dispensa
    const sistemata = await page.request.post("/api/v1/shopping-list/stock", {
      data: { entries: [{ shopping_item_id: voceId, ingredient_id: pera!.id }] },
    });
    expect(sistemata.ok()).toBe(true);
    // la sistemazione risponde coi conteggi: la voce entrata si cerca in dispensa (lo
    // stack e2e non ha altre pere: `nota-dispensa.spec.ts` archivia la sua)
    const dispensa = (await (await page.request.get("/api/v1/pantry")).json()) as {
      id: string; ingredient_id: string; note: string | null;
    }[];
    const pere = dispensa.filter((voce) => voce.ingredient_id === pera!.id);
    expect(pere).toHaveLength(1);
    dispensaId = pere[0].id;
    expect(pere[0].note).toBe("4");
  } finally {
    try {
      await page.request.patch(`/api/v1/shopping-list/${voceId}`, { data: { status: "archived" } });
    } catch (guasto) {
      console.warn(`pulizia: non sono riuscito a togliere la voce ${voceId}`, guasto);
    }
    if (dispensaId) {
      try {
        await page.request.patch(`/api/v1/pantry/${dispensaId}`, { data: { archived: true } });
      } catch (guasto) {
        console.warn(`pulizia: non sono riuscito ad archiviare la voce ${dispensaId}`, guasto);
      }
    }
  }
});
