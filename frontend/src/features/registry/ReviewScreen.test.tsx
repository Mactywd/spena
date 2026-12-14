import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { createTestQueryClient } from "../../test/queryClient";
import { ReviewScreen } from "./ReviewScreen";
import type { ReviewFood, ReviewSubstitutes, ReviewVoice } from "./api";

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

function stubRoutedFetch(route: Route, foods: ReviewFood[] = []) {
  const spy = vi.fn((url: unknown, init?: RequestInit) => {
    if (String(url).includes("/review/foods")) {
      return Promise.resolve(new Response(JSON.stringify(foods), { status: 200 }));
    }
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

  it("gli alimenti da controllare", async () => {
    let fatto = false;
    const voci: ReviewFood[] = [
      {
        ingredient_id: "i-manzo",
        ingredient_name: "manzo",
        category: "pesce",
        food: { code: "90002", name_fr: "Boeuf, cru", group_fr: "viandes crues" },
      },
    ];
    const spy = vi.fn((url: unknown, init?: RequestInit) => {
      const path = String(url);
      if (init?.method === "PUT") {
        fatto = true;
        return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
      }
      if (path.includes("/review/foods")) {
        return Promise.resolve(new Response(JSON.stringify(fatto ? [] : voci), { status: 200 }));
      }
      return Promise.resolve(new Response(JSON.stringify({ total: 0, voices: [] }), { status: 200 }));
    });
    vi.stubGlobal("fetch", spy);
    renderScreen();

    expect(await screen.findByRole("heading", { name: "Alimenti da controllare" })).toBeInTheDocument();
    const link = await screen.findByRole("link", { name: "manzo" });
    expect(link).toHaveAttribute("href", "/anagrafica/ingrediente/i-manzo");
    expect(screen.getByText("pesce · Boeuf, cru")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /^Va bene così/ }));

    expect(await screen.findByText("Nessun alimento da controllare.")).toBeInTheDocument();
    const put = spy.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === "PUT")!;
    expect(String(put[0])).toContain("/ingredients/i-manzo/nutrition");
    expect(JSON.parse(String((put[1] as RequestInit).body))).toEqual({ ciqual_code: "90002" });
  });

  it("nessun alimento da controllare", async () => {
    stubRoutedFetch(() => [{ total: 0, voices: [] }, 200], []);
    renderScreen();
    expect(await screen.findByText("Nessun alimento da controllare.")).toBeInTheDocument();
  });

  it("l'elenco degli alimenti non si legge: Riprova", async () => {
    let guasto = true;
    vi.stubGlobal(
      "fetch",
      vi.fn((url: unknown) => {
        if (String(url).includes("/review/foods")) {
          return Promise.resolve(
            guasto
              ? new Response(JSON.stringify({ detail: "boom" }), { status: 500 })
              : new Response(JSON.stringify([]), { status: 200 })
          );
        }
        return Promise.resolve(new Response(JSON.stringify({ total: 0, voices: [] }), { status: 200 }));
      })
    );
    renderScreen();
    expect(await screen.findByText("Non sono riuscito a leggere gli alimenti da controllare.")).toBeInTheDocument();
    guasto = false;
    await userEvent.click(screen.getByRole("button", { name: "Riprova a leggerli" }));
    expect(await screen.findByText("Nessun alimento da controllare.")).toBeInTheDocument();
  });

  it("su #alimenti la sezione si scorre in vista", async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    stubRoutedFetch(() => [{ total: 0, voices: [] }, 200], []);
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <MemoryRouter initialEntries={["/anagrafica/sostituti#alimenti"]}>
          <ReviewScreen />
        </MemoryRouter>
      </QueryClientProvider>
    );
    await screen.findByText("Nessun alimento da controllare.");
    await waitFor(() => expect(scroll).toHaveBeenCalled());
  });
});
