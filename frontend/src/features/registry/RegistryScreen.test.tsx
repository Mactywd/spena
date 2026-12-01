import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { createTestQueryClient } from "../../test/queryClient";
import { MemoryRouter } from "react-router-dom";
import { RegistryScreen } from "./RegistryScreen";
import type { Ingredient, Product } from "../../domain/types";

const BURRO: Ingredient = {
  id: "i-burro", name: "burro", display_name: "Burro", category: "latticini", kind: "food", matched_alias: null,
};
const REGGIANO: Product = {
  id: "p-reggiano", ingredient_id: "i-burro", ingredient_name: "burro",
  name: "Parmigiano Reggiano 24 mesi",
  brand: "Latteria", barcode: "8009876543217", source: "custom", nutrients: null, image_url: null,
};

function stubRoutedFetch(route: (path: string) => [unknown, number]) {
  const spy = vi.fn((url: unknown) => {
    const [body, status] = route(String(url));
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  });
  vi.stubGlobal("fetch", spy);
  return spy;
}

// il client dell'app (src/test/queryClient.ts): predicato vero, tentativi senza attesa
function renderScreen() {
  const client = createTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <RegistryScreen />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("RegistryScreen", () => {
  it("senza testo spiega cosa si trova qui, e non chiede niente al server", () => {
    const spy = stubRoutedFetch(() => [[], 200]);
    renderScreen();

    expect(screen.getByRole("heading", { name: "Anagrafica" })).toBeInTheDocument();
    expect(screen.getByText(/anche quel che in dispensa non c'è/)).toBeInTheDocument();
    expect(spy).not.toHaveBeenCalled();
  });

  it("la riga arrivata da un alias dice da quale", async () => {
    const KETCHUP = {
      id: "i-ketchup", name: "ketchup", display_name: "Ketchup", category: "salse", kind: "food",
      matched_alias: "salsa ketchup",
    };
    stubRoutedFetch((path) =>
      path.includes("/ingredients/search") ? [[KETCHUP, BURRO], 200] : [[], 200]
    );
    renderScreen();
    await userEvent.type(screen.getByLabelText("Cerca un ingrediente o un prodotto"), "sal");
    const riga = await screen.findByRole("link", { name: /Ketchup/ });
    expect(riga).toHaveTextContent("da «salsa ketchup»");
    expect(screen.getByRole("link", { name: /Burro/ })).not.toHaveTextContent("da «");
  });

  it("chiede l'elenco intero: l'Anagrafica serve a trovare i quasi-doppioni", async () => {
    const spy = stubRoutedFetch((path) =>
      path.includes("/ingredients/search") ? [[BURRO], 200] : [[], 200]
    );
    renderScreen();
    await userEvent.type(screen.getByLabelText("Cerca un ingrediente o un prodotto"), "zucchina");
    await screen.findByRole("link", { name: /Burro/ });
    const urls = spy.mock.calls
      .map(([url]) => new URL(String(url), "http://localhost"))
      .filter((u) => u.pathname.endsWith("/ingredients/search"));
    expect(urls.length).toBeGreaterThan(0);
    for (const u of urls) {
      expect(u.searchParams.get("trim")).toBe("false");
      expect(u.searchParams.get("kind")).toBeNull();
    }
  });

  it("chiede l'elenco intero di 50 righe", async () => {
    const spy = stubRoutedFetch((path) =>
      path.includes("/ingredients/search") ? [[BURRO], 200] : [[], 200]
    );
    renderScreen();
    await userEvent.type(screen.getByLabelText("Cerca un ingrediente o un prodotto"), "pomodoro");
    await screen.findByRole("link", { name: /Burro/ });
    const urls = spy.mock.calls
      .map(([url]) => new URL(String(url), "http://localhost"))
      .filter((u) => u.pathname.endsWith("/ingredients/search"));
    expect(urls.length).toBeGreaterThan(0);
    for (const u of urls) {
      expect(u.searchParams.get("trim")).toBe("false");
      expect(u.searchParams.get("limit")).toBe("50");
    }
  });

  it("cerca nelle due anagrafiche e mostra due gruppi, ogni risultato con la sua scheda", async () => {
    const spy = stubRoutedFetch((path) => {
      if (path.includes("/ingredients/search")) return [[BURRO], 200];
      if (path.includes("/products/search")) return [[REGGIANO], 200];
      return [{}, 404];
    });
    renderScreen();

    await userEvent.type(screen.getByLabelText("Cerca un ingrediente o un prodotto"), "parmig");

    expect(await screen.findByRole("link", { name: /Burro/ })).toHaveAttribute(
      "href", "/anagrafica/ingrediente/i-burro"
    );
    expect(await screen.findByRole("link", { name: /Parmigiano Reggiano 24 mesi/ })).toHaveAttribute(
      "href", "/anagrafica/prodotto/p-reggiano"
    );
    expect(screen.getByRole("heading", { name: "Ingredienti" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Prodotti" })).toBeInTheDocument();
    // l'anagrafica corregge anche il non alimentare: la ricerca non filtra il `kind`
    await waitFor(() =>
      expect(spy.mock.calls.some(([url]) => String(url).includes("/ingredients/search"))).toBe(true)
    );
    expect(spy.mock.calls.some(([url]) => String(url).includes("kind="))).toBe(false);
  });

  it("un gruppo vuoto lo dice, e l'altro resta", async () => {
    stubRoutedFetch((path) => {
      if (path.includes("/ingredients/search")) return [[], 200];
      if (path.includes("/products/search")) return [[REGGIANO], 200];
      return [{}, 404];
    });
    renderScreen();

    await userEvent.type(screen.getByLabelText("Cerca un ingrediente o un prodotto"), "reggiano");

    expect(await screen.findByText("Nessun ingrediente con questo nome.")).toBeInTheDocument();
    expect(await screen.findByRole("link", { name: /Parmigiano Reggiano 24 mesi/ })).toBeInTheDocument();
  });

  it("il campo si chiama come dice l'etichetta che si vede (spec T3 §4.7)", () => {
    stubRoutedFetch(() => [[], 200]);
    renderScreen();
    const campo = screen.getByLabelText("Cerca un ingrediente o un prodotto");
    // prima si vedeva «Cerca» e si sentiva un altro nome, dall'`aria-label`: due nomi per
    // un campo. Ora il nome è l'etichetta che si vede
    expect(campo).not.toHaveAttribute("aria-label");
    expect(campo).toHaveAccessibleName("Cerca un ingrediente o un prodotto");
    expect(campo).toHaveAttribute("placeholder", "pomodoro, Fage…");
  });
});
