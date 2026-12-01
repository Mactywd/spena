import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { createTestQueryClient } from "../../test/queryClient";
import { ReviewScreen } from "./ReviewScreen";
import type { ReviewSubstitutes, ReviewVoice } from "./api";

function voce(id: string, nome: string, recipes = 3): ReviewVoice {
  return {
    ingredient_id: id,
    ingredient_name: nome,
    display_name: nome.charAt(0).toUpperCase() + nome.slice(1),
    context: "salato",
    recipes,
    verdict: "substitutes",
    decided_by: "ai",
    substitutes: [{ ingredient_id: "i-margarina", name: "margarina", note: null }],
  };
}

type Route = (path: string, method: string) => [unknown, number];

function stubRoutedFetch(route: Route) {
  const spy = vi.fn((url: unknown, init?: RequestInit) => {
    const [body, status] = route(String(url), init?.method ?? "GET");
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  });
  vi.stubGlobal("fetch", spy);
  return spy;
}

function renderScreen() {
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <MemoryRouter>
        <ReviewScreen />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ReviewScreen", () => {
  it("la pagina dei sostituti da rivedere", async () => {
    let letto = false;
    const burro = voce("i-burro", "burro");
    stubRoutedFetch((path, method) => {
      if (method === "PUT") {
        letto = true;
        return [{ ingredient_id: "i-burro", recipe_overrides: 0, contexts: [] }, 200];
      }
      if (path.includes("/review/substitutes")) {
        const body: ReviewSubstitutes = letto
          ? { total: 1, voices: [voce("i-latte", "latte")] }
          : { total: 2, voices: [burro, voce("i-latte", "latte")] };
        return [body, 200];
      }
      return [{}, 200];
    });
    renderScreen();

    expect(await screen.findByRole("heading", { name: "Da rivedere" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Sostituti da rivedere" })).toBeInTheDocument();
    const link = await screen.findByRole("link", { name: "Burro" });
    expect(link).toHaveAttribute("href", "/anagrafica/ingrediente/i-burro");
    expect(screen.getAllByRole("button", { name: /^Va bene così/ })).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: /^Correggi/ })).toHaveLength(2);

    await userEvent.click(screen.getByRole("button", { name: /^Va bene così.*Burro/ }));

    await waitFor(() => expect(screen.queryByRole("link", { name: "Burro" })).not.toBeInTheDocument());
    expect(screen.getByRole("link", { name: "Latte" })).toBeInTheDocument();
  });

  it("altre voci: chiede la pagina dopo", async () => {
    const prima = Array.from({ length: 50 }, (_, n) => voce(`i-${n}`, `voce ${n}`));
    const spy = stubRoutedFetch((path) => {
      if (path.includes("offset=50")) return [{ total: 51, voices: [voce("i-50", "ultima")] }, 200];
      return [{ total: 51, voices: prima }, 200];
    });
    renderScreen();

    await userEvent.click(await screen.findByRole("button", { name: "Mostra altre voci" }));

    expect(await screen.findByRole("link", { name: "Ultima" })).toBeInTheDocument();
    const urls = spy.mock.calls.map(([url]) => String(url));
    expect(urls.some((url) => url.includes("offset=50"))).toBe(true);
    expect(screen.queryByRole("button", { name: "Mostra altre voci" })).not.toBeInTheDocument();
  });

  it("niente da rivedere", async () => {
    stubRoutedFetch(() => [{ total: 0, voices: [] }, 200]);
    renderScreen();
    expect(
      await screen.findByText("Nessun sostituto da rivedere: li hai guardati tutti.")
    ).toBeInTheDocument();
  });

  it("l'elenco non si legge: Riprova", async () => {
    let guasto = true;
    stubRoutedFetch(() =>
      guasto ? [{ detail: "boom" }, 500] : [{ total: 1, voices: [voce("i-burro", "burro")] }, 200]
    );
    renderScreen();

    expect(await screen.findByText("Non sono riuscito a leggere le voci da rivedere.")).toBeInTheDocument();
    guasto = false;
    await userEvent.click(screen.getByRole("button", { name: "Riprova" }));
    expect(await screen.findByRole("link", { name: "Burro" })).toBeInTheDocument();
  });
});
