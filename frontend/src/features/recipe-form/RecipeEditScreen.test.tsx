import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createTestQueryClient } from "../../test/queryClient";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { RecipeEditScreen } from "./RecipeEditScreen";
import { RecipeDetailScreen } from "../cooking/RecipeDetailScreen";
import { NoticeProvider } from "../../components/ui/NoticeProvider";
import type { RecipeDetail } from "../../domain/types";

const DETAIL: RecipeDetail = {
  version: "v1", id: "r1", title: "Pasta al pomodoro", description: null, source: "manual",
  missing: 1, cookable: false, missing_names: ["Basilico"], image_url: null,
  prep_minutes: null, cook_minutes: null, category: null, cost: null, archived_at: null, main_department: null,
  instructions: "Cuoci.", servings: 2, source_ref: null, scaled_to: null,
  unscalable_lines: 0, dose_lines: 1, anchor: null, owned_by_import: false, derived_from: null,
  ingredients: [
    { ingredient_id: "i1", ingredient_name: "pasta", role: "primary", quantity_text: "180 g",
      quantity_display: "180 g", quantity_scaled: false, anchorable: true, anchor_unit: "g", note: null,
      availability: "available", satisfied: true },
    { ingredient_id: "i2", ingredient_name: "basilico", role: "primary", quantity_text: null,
      quantity_display: null, quantity_scaled: false, anchorable: false, anchor_unit: null, note: null,
      availability: "missing", satisfied: false },
  ],
};

type Rotta = (path: string, init?: RequestInit) => [unknown, number] | undefined;

function stubFetch(route: Rotta = () => undefined) {
  const spy = vi.fn((url: unknown, init?: RequestInit) => {
    const path = String(url);
    const [body, status] =
      route(path, init) ?? (path.includes("/pantry") ? [[], 200] : [DETAIL, 200]);
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  });
  vi.stubGlobal("fetch", spy);
  return spy;
}

function renderEdit(start = "/ricette/r1/modifica", prime?: (client: QueryClient) => void) {
  const client = createTestQueryClient();
  prime?.(client);
  return render(
    <QueryClientProvider client={client}>
      <NoticeProvider>
        <MemoryRouter initialEntries={[start]}>
          <Routes>
            <Route path="/ricette/:id/modifica" element={<RecipeEditScreen />} />
            <Route path="/ricette/:id" element={<RecipeDetailScreen />} />
          </Routes>
        </MemoryRouter>
      </NoticeProvider>
    </QueryClientProvider>
  );
}

/** L'indietro del browser (o di Android), e dove si è arrivati. */
function Cronologia() {
  const navigate = useNavigate();
  const location = useLocation();
  return (
    <>
      <p data-testid="posizione">{location.pathname}</p>
      <button type="button" onClick={() => navigate(-1)}>
        torna indietro
      </button>
    </>
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("la modifica di una ricetta (R10 §6.2)", () => {
  it("parte dalla ricetta, e una importata dice cosa succede salvando", async () => {
    stubFetch(() => [{ ...DETAIL, owned_by_import: true }, 200]);
    renderEdit();

    expect(await screen.findByDisplayValue("Pasta al pomodoro")).toBeInTheDocument();
    expect(screen.getByText(/salvando diventa tua, e l'import non la riscriverà più/i)).toBeInTheDocument();
  });

  it("una ricetta scritta qui non porta l'avviso", async () => {
    stubFetch();
    renderEdit();

    await screen.findByDisplayValue("Pasta al pomodoro");
    expect(screen.queryByText(/salvando diventa tua/i)).toBeNull();
  });

  it("salvare manda la PUT senza la riga tolta, e torna al dettaglio con «Salvata»", async () => {
    let salvata = DETAIL;
    const spy = stubFetch((path, init) => {
      if (init?.method === "PUT") {
        salvata = { ...DETAIL, missing: 0, cookable: true, missing_names: [], ingredients: [DETAIL.ingredients[0]] };
        return [salvata, 200];
      }
      if (path.endsWith("/recipes/r1")) return [salvata, 200];
      return undefined;
    });
    renderEdit();

    await screen.findByDisplayValue("Pasta al pomodoro");
    await userEvent.click(screen.getByRole("button", { name: "Togli basilico" }));
    await userEvent.click(screen.getByRole("button", { name: "Salva le modifiche" }));

    expect(await screen.findByText("Salvata.")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Salvata.");
    expect(await screen.findByRole("heading", { name: "Pasta al pomodoro" })).toBeInTheDocument();
    const put = spy.mock.calls.find(([, init]) => init?.method === "PUT")!;
    expect(String(put[0])).toBe("/api/v1/recipes/r1");
    const corpo = JSON.parse(String(put[1]!.body));
    expect(corpo.ingredients).toEqual([{ ingredient_id: "i1", role: "primary", quantity_text: "180 g" }]);
    // la provenienza non si manda: non si cambia
    expect(corpo.source).toBeUndefined();
  });

  it("un salvataggio senza toccare la foto non manda remove_image", async () => {
    const conFoto = { ...DETAIL, image_url: "https://esempio.invalid/a.jpg" };
    const spy = stubFetch((path, init) => {
      if (init?.method === "PUT") return [conFoto, 200];
      if (path.endsWith("/recipes/r1")) return [conFoto, 200];
      return undefined;
    });
    renderEdit();

    await screen.findByDisplayValue("Pasta al pomodoro");
    await userEvent.click(screen.getByRole("button", { name: "Salva le modifiche" }));
    await screen.findByText("Salvata.");
    const senza = spy.mock.calls.find(([, init]) => init?.method === "PUT")!;
    expect(JSON.parse(String(senza[1]!.body))).not.toHaveProperty("remove_image");
  });

  it("«Togli la foto» poi «Salva» manda remove_image: true", async () => {
    const conFoto = { ...DETAIL, image_url: "https://esempio.invalid/a.jpg" };
    const spy = stubFetch((path, init) => {
      if (init?.method === "PUT") return [conFoto, 200];
      if (path.endsWith("/recipes/r1")) return [conFoto, 200];
      return undefined;
    });
    renderEdit();

    await screen.findByDisplayValue("Pasta al pomodoro");
    await userEvent.click(screen.getByRole("button", { name: "Togli la foto" }));
    await userEvent.click(screen.getByRole("button", { name: "Salva le modifiche" }));
    await screen.findByText("Salvata.");
    const put = spy.mock.calls.find(([, init]) => init?.method === "PUT")!;
    expect(JSON.parse(String(put[1]!.body)).remove_image).toBe(true);
  });

  it("salvando manda la versione letta", async () => {
    const spy = stubFetch((_path, init) => (init?.method === "PUT" ? [DETAIL, 200] : undefined));
    renderEdit();

    await screen.findByDisplayValue("Pasta al pomodoro");
    await userEvent.click(screen.getByRole("button", { name: "Salva le modifiche" }));
    await screen.findByText("Salvata.");

    const put = spy.mock.calls.find(([, init]) => init?.method === "PUT")!;
    expect(JSON.parse(String(put[1]!.body)).expected_version).toBe("v1");
  });

  describe("se la ricetta è cambiata mentre la correggevi", () => {
    const CAMBIATA = "La ricetta è cambiata mentre la correggevi.";
    const NUOVA = { ...DETAIL, version: "v2", title: "Pasta di Claude" };

    function conflitto(reload: RecipeDetail = NUOVA) {
      let puts = 0;
      let reads = 0;
      const spy = stubFetch((path, init) => {
        if (init?.method === "PUT") {
          puts += 1;
          if (puts === 1) return [{ code: "recipe_changed", detail: CAMBIATA }, 409];
          return [DETAIL, 200];
        }
        if (path.endsWith("/recipes/r1")) {
          reads += 1;
          return [reads > 1 ? reload : DETAIL, 200];
        }
        return undefined;
      });
      return spy;
    }

    it("lo dice e lascia scegliere, tenendo quel che si è scritto", async () => {
      conflitto();
      renderEdit();

      const titolo = await screen.findByDisplayValue("Pasta al pomodoro");
      await userEvent.clear(titolo);
      await userEvent.type(titolo, "La mia pasta");
      await userEvent.click(screen.getByRole("button", { name: "Salva le modifiche" }));

      expect(await screen.findByText(CAMBIATA)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Salva comunque la mia" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Ricarica la ricetta" })).toBeInTheDocument();
      expect(screen.getByDisplayValue("La mia pasta")).toBeInTheDocument();
      // niente frase generica accanto al pulsante
      expect(screen.getAllByRole("alert")).toHaveLength(1);
    });

    it("«Salva comunque la mia» manda la PUT senza versione", async () => {
      const spy = conflitto();
      renderEdit();

      await screen.findByDisplayValue("Pasta al pomodoro");
      await userEvent.click(screen.getByRole("button", { name: "Salva le modifiche" }));
      await userEvent.click(await screen.findByRole("button", { name: "Salva comunque la mia" }));

      expect(await screen.findByText("Salvata.")).toBeInTheDocument();
      const puts = spy.mock.calls.filter(([, init]) => init?.method === "PUT");
      expect(puts).toHaveLength(2);
      expect(JSON.parse(String(puts[1][1]!.body)).expected_version).toBeUndefined();
    });

    it("«Ricarica la ricetta» rifà il modulo dalla ricetta nuova", async () => {
      conflitto();
      renderEdit();

      const titolo = await screen.findByDisplayValue("Pasta al pomodoro");
      await userEvent.clear(titolo);
      await userEvent.type(titolo, "La mia pasta");
      await userEvent.click(screen.getByRole("button", { name: "Salva le modifiche" }));
      await userEvent.click(await screen.findByRole("button", { name: "Ricarica la ricetta" }));

      expect(await screen.findByDisplayValue("Pasta di Claude")).toBeInTheDocument();
      expect(screen.queryByDisplayValue("La mia pasta")).toBeNull();
      expect(screen.queryByText(CAMBIATA)).toBeNull();
    });

    it("«Ricarica la ricetta» rimette anche le righe tolte", async () => {
      conflitto();
      renderEdit();

      await screen.findByDisplayValue("Pasta al pomodoro");
      await userEvent.click(screen.getByRole("button", { name: "Togli basilico" }));
      await userEvent.click(screen.getByRole("button", { name: "Salva le modifiche" }));
      await userEvent.click(await screen.findByRole("button", { name: "Ricarica la ricetta" }));

      await screen.findByDisplayValue("Pasta di Claude");
      expect(screen.getByRole("button", { name: "Togli basilico" })).toBeInTheDocument();
    });

    it("una rilettura in sottofondo non cancella il modulo, e il salvataggio dopo trova il conflitto", async () => {
      let reads = 0;
      stubFetch((path, init) => {
        if (init?.method === "PUT") {
          const sent = JSON.parse(String(init.body)).expected_version;
          // il server ha già la v2: la versione letta all'apertura non passa
          return sent === "v2" ? [DETAIL, 200] : [{ code: "recipe_changed", detail: CAMBIATA }, 409];
        }
        if (path.endsWith("/recipes/r1")) {
          reads += 1;
          return [reads > 1 ? NUOVA : DETAIL, 200];
        }
        return undefined;
      });
      let client!: QueryClient;
      renderEdit("/ricette/r1/modifica", (c) => { client = c; });

      const titolo = await screen.findByDisplayValue("Pasta al pomodoro");
      await userEvent.clear(titolo);
      await userEvent.type(titolo, "La mia pasta");
      // il fuoco torna alla finestra: la query si rilegge e porta la v2
      await act(async () => {
        await client.refetchQueries({ queryKey: ["recipe", "r1", null] });
      });
      expect(reads).toBeGreaterThan(1);
      expect(screen.getByDisplayValue("La mia pasta")).toBeInTheDocument();

      await userEvent.click(screen.getByRole("button", { name: "Salva le modifiche" }));
      expect(await screen.findByText(CAMBIATA)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Salva comunque la mia" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Ricarica la ricetta" })).toBeInTheDocument();
      expect(screen.getByDisplayValue("La mia pasta")).toBeInTheDocument();
    });

    it("se «Salva comunque la mia» fallisce per altro, le due scelte restano e l'errore sta sotto", async () => {
      let puts = 0;
      stubFetch((_path, init) => {
        if (init?.method !== "PUT") return undefined;
        puts += 1;
        if (puts === 1) return [{ code: "recipe_changed", detail: CAMBIATA }, 409];
        return [{ detail: "boom" }, 500];
      });
      renderEdit();

      await screen.findByDisplayValue("Pasta al pomodoro");
      await userEvent.click(screen.getByRole("button", { name: "Salva le modifiche" }));
      await userEvent.click(await screen.findByRole("button", { name: "Salva comunque la mia" }));

      expect(await screen.findByText(/Non sono riuscito a completare l'operazione/)).toBeInTheDocument();
      expect(screen.getByText(CAMBIATA)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Salva comunque la mia" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Ricarica la ricetta" })).toBeInTheDocument();
    });
  });

  it("dopo il salvataggio, «indietro» non riporta al modulo", async () => {
    stubFetch();
    const client = createTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <NoticeProvider>
          <MemoryRouter initialEntries={["/ricette/r1", "/ricette/r1/modifica"]} initialIndex={1}>
            <Routes>
              <Route path="/ricette/:id/modifica" element={<RecipeEditScreen />} />
              <Route path="/ricette/:id" element={<RecipeDetailScreen />} />
            </Routes>
            <Cronologia />
          </MemoryRouter>
        </NoticeProvider>
      </QueryClientProvider>
    );

    await screen.findByDisplayValue("Pasta al pomodoro");
    await userEvent.click(screen.getByRole("button", { name: "Salva le modifiche" }));
    expect(await screen.findByText("Salvata.")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "torna indietro" }));

    expect(screen.getByTestId("posizione")).toHaveTextContent(/^\/ricette\/r1$/);
    expect(screen.queryByRole("button", { name: "Salva le modifiche" })).toBeNull();
  });

  it("da un pasto il ritorno e il salvataggio portano al pasto", async () => {
    stubFetch((_path, init) => (init?.method === "PUT" ? [DETAIL, 200] : undefined));
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <NoticeProvider>
          <MemoryRouter initialEntries={["/ricette/r1/modifica?pasto=m1"]}>
            <Routes>
              <Route path="/ricette/:id/modifica" element={<RecipeEditScreen />} />
              <Route path="/pasti/:id" element={<p>il pasto</p>} />
            </Routes>
          </MemoryRouter>
        </NoticeProvider>
      </QueryClientProvider>
    );
    await screen.findByDisplayValue("Pasta al pomodoro");
    expect(screen.getByRole("link", { name: /Pasto/ })).toHaveAttribute("href", "/pasti/m1");
    await userEvent.click(screen.getByRole("button", { name: "Salva le modifiche" }));
    expect(await screen.findByText("il pasto")).toBeInTheDocument();
  });

  it("«Salvata» sta sopra la ricetta salvata, anche mentre il dettaglio rilegge", async () => {
    // la risposta della PUT è la ricetta a 1×: il dettaglio la mostra subito, invece di
    // mostrare la versione di prima sotto «Salvata» finché la rilettura non torna
    let saved = false;
    vi.stubGlobal(
      "fetch",
      vi.fn((url: unknown, init?: RequestInit) => {
        const path = String(url);
        if (path.includes("/pantry")) return Promise.resolve(new Response("[]", { status: 200 }));
        if (init?.method === "PUT") {
          saved = true;
          const body = { ...DETAIL, title: "Pasta al sugo" };
          return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
        }
        // dopo il salvataggio la rilettura non torna mai: si vede solo la risposta della PUT
        if (saved) return new Promise<Response>(() => {});
        return Promise.resolve(new Response(JSON.stringify(DETAIL), { status: 200 }));
      })
    );
    renderEdit();

    const titolo = await screen.findByDisplayValue("Pasta al pomodoro");
    await userEvent.clear(titolo);
    await userEvent.type(titolo, "Pasta al sugo");
    await userEvent.click(screen.getByRole("button", { name: "Salva le modifiche" }));

    expect(await screen.findByText("Salvata.")).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "Pasta al sugo" })).toBeInTheDocument();
  });

  it("dopo porzioni cambiate nel dettaglio e un costo cambiato sul server, il modulo parte dal costo salvato", async () => {
    // Il dettaglio a 3 porzioni ha la chiave ["recipe", id, { servings: 3 }], e la copia a 1× in cache
    // è quella letta all'apertura. Se nel frattempo il costo cambia sul server (da un
    // altro telefono), la PUT rimpiazza la ricetta intera: un modulo costruito sulla
    // copia vecchia rimanderebbe il costo di prima, zitto. Il costo dal dettaglio non si
    // cambia più (T3 Consegna 5), ma il modulo nasce ancora da una lettura fresca.
    let cost = 2;
    const spy = stubFetch((path, init) => {
      if (path.includes("/pantry")) return undefined;
      if (init?.method === "PUT") return [{ ...DETAIL, ...JSON.parse(String(init.body)), ingredients: DETAIL.ingredients }, 200];
      return [{ ...DETAIL, cost }, 200];
    });
    renderEdit("/ricette/r1");

    await screen.findByRole("heading", { name: "Pasta al pomodoro" });
    await userEvent.click(screen.getByRole("button", { name: "Una porzione in più" }));
    await waitFor(() =>
      expect(spy.mock.calls.some(([url]) => String(url).includes("servings=3"))).toBe(true)
    );
    // il costo cambia sul server, non da qui
    cost = 4;

    await userEvent.click(screen.getByRole("link", { name: "Modifica" }));
    await screen.findByDisplayValue("Pasta al pomodoro");
    await userEvent.click(screen.getByRole("button", { name: "Salva le modifiche" }));

    await screen.findByText("Salvata.");
    const put = spy.mock.calls.find(([, init]) => init?.method === "PUT")!;
    expect(JSON.parse(String(put[1]!.body)).cost).toBe(4);
  });

  it("con una copia in cache e la rilettura fallita, dice l'errore e non costruisce il modulo sulla copia", async () => {
    stubFetch((path) => (path.includes("/recipes/r1") ? [{ detail: "boom" }, 500] : undefined));
    renderEdit("/ricette/r1/modifica", (client) =>
      client.setQueryData(["recipe", "r1", null], { ...DETAIL, cost: 2 })
    );

    // mentre rilegge, il modulo non c'è ancora
    expect(screen.getByText("Carico…")).toBeInTheDocument();
    expect(
      await screen.findByText(/Non sono riuscito a caricare questa ricetta/, {}, { timeout: 8000 })
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Salva le modifiche" })).toBeNull();
    expect(screen.getByRole("button", { name: "Riprova" })).toBeInTheDocument();
  }, 10000);

  it("una ricetta che non c'è più lo dice subito, e riporta al ricettario", async () => {
    stubFetch((path) =>
      path.includes("/recipes/r1") ? [{ detail: "ricetta inesistente" }, 404] : undefined
    );
    // `renderEdit` usa il predicato vero dell'app: un 404 ritentato arriverebbe dopo 3 s,
    // fuori dal secondo che `findBy` aspetta
    renderEdit();

    expect(await screen.findByText("Questa ricetta non c'è più.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Torna al ricettario" })).toHaveAttribute("href", "/ricette");
    expect(screen.queryByRole("button", { name: "Riprova" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Salva le modifiche" })).toBeNull();
    // e anche il ritorno in alto porta al ricettario, non alla ricetta che non c'è
    expect(screen.getByRole("link", { name: "Ricette" })).toHaveAttribute("href", "/ricette");
    expect(screen.queryByRole("link", { name: "Ricetta" })).toBeNull();
  });

  it("una ricetta eliminata non si modifica: dice dove ripristinarla", async () => {
    stubFetch(() => [{ ...DETAIL, archived_at: "2026-09-28T10:00:00Z" }, 200]);
    renderEdit();

    expect(await screen.findByText(/ripristinala dalla sua pagina/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Vai alla ricetta" })).toHaveAttribute("href", "/ricette/r1");
    expect(screen.queryByRole("button", { name: "Salva le modifiche" })).toBeNull();
  });

  it("se nel frattempo è stata eliminata, il rifiuto lo dice con le sue parole", async () => {
    stubFetch((_path, init) =>
      init?.method === "PUT"
        ? [{ detail: "Questa ricetta è stata eliminata: ripristinala prima di modificarla." }, 409]
        : undefined
    );
    renderEdit();

    await screen.findByDisplayValue("Pasta al pomodoro");
    await userEvent.click(screen.getByRole("button", { name: "Salva le modifiche" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Questa ricetta è stata eliminata: ripristinala prima di modificarla."
    );
  });

  describe("la rilettura non smonta il modulo", () => {
    async function scrivi(start = "/ricette/r1/modifica") {
      let client!: QueryClient;
      renderEdit(start, (c) => { client = c; });
      const titolo = await screen.findByDisplayValue("Pasta al pomodoro");
      await userEvent.clear(titolo);
      await userEvent.type(titolo, "Pasta al pomodoro fresco");
      return client;
    }

    it("una rilettura che fallisce lascia il modulo con quello che hai scritto", async () => {
      let reads = 0;
      stubFetch((path) => {
        if (!path.endsWith("/recipes/r1")) return undefined;
        reads += 1;
        return reads > 1 ? [{ detail: "boom" }, 500] : [DETAIL, 200];
      });
      const client = await scrivi();
      await act(async () => {
        await client.refetchQueries({ queryKey: ["recipe", "r1", null] });
      });
      await waitFor(() => expect(client.getQueryState(["recipe", "r1", null])?.status).toBe("error"));
      expect(screen.getByDisplayValue("Pasta al pomodoro fresco")).toBeInTheDocument();
      expect(screen.queryByText("Non sono riuscito a caricare questa ricetta.")).toBeNull();
    });

    it("una rilettura che trova la ricetta eliminata lascia il modulo", async () => {
      let reads = 0;
      stubFetch((path) => {
        if (!path.endsWith("/recipes/r1")) return undefined;
        reads += 1;
        return [reads > 1 ? { ...DETAIL, archived_at: "2026-12-14T10:00:00Z" } : DETAIL, 200];
      });
      const client = await scrivi();
      await act(async () => {
        await client.refetchQueries({ queryKey: ["recipe", "r1", null] });
      });
      await waitFor(() =>
        expect((client.getQueryData(["recipe", "r1", null]) as RecipeDetail).archived_at).not.toBeNull()
      );
      expect(screen.getByDisplayValue("Pasta al pomodoro fresco")).toBeInTheDocument();
      expect(screen.queryByRole("link", { name: "Vai alla ricetta" })).toBeNull();
    });
  });

  describe("la ricetta eliminata a modulo aperto", () => {
    const ELIMINATA = "Questa ricetta è stata eliminata: ripristinala prima di modificarla.";

    function eliminata(
      opts: { open?: Partial<RecipeDetail>; put?: Partial<RecipeDetail>; patch?: number; restoredPut?: number } = {}
    ) {
      return stubFetch((path, init) => {
        if (init?.method === "PATCH") return opts.patch ? [{ detail: "boom" }, opts.patch] : [DETAIL, 200];
        if (init?.method === "PUT") {
          const sent = JSON.parse(String(init.body));
          if (sent.expected_version) return [{ code: "recipe_archived", detail: ELIMINATA }, 409];
          if (opts.restoredPut) return [{ detail: "boom" }, opts.restoredPut];
          return [{ ...DETAIL, title: sent.title, ...opts.put }, 200];
        }
        if (path.endsWith("/recipes/r1")) return [{ ...DETAIL, ...opts.open }, 200];
        return undefined;
      });
    }

    async function salvaScrivendo() {
      const titolo = await screen.findByDisplayValue("Pasta al pomodoro");
      await userEvent.clear(titolo);
      await userEvent.type(titolo, "Pasta al pomodoro fresco");
      await userEvent.click(screen.getByRole("button", { name: "Salva le modifiche" }));
    }

    function renderConPagine(start: string) {
      render(
        <QueryClientProvider client={createTestQueryClient()}>
          <NoticeProvider>
            <MemoryRouter initialEntries={[start]}>
              <Routes>
                <Route path="/ricette/:id/modifica" element={<RecipeEditScreen />} />
                <Route path="/ricette/:id" element={<p>la ricetta</p>} />
                <Route path="/pasti/:id" element={<p>il pasto</p>} />
              </Routes>
            </MemoryRouter>
          </NoticeProvider>
        </QueryClientProvider>
      );
    }

    it("Ripristina e salva la mia: PATCH, poi PUT senza versione", async () => {
      const spy = eliminata();
      renderEdit();
      await salvaScrivendo();

      expect(await screen.findByText(ELIMINATA)).toBeInTheDocument();
      expect(screen.getAllByText(ELIMINATA)).toHaveLength(1);
      expect(
        screen.getByText("Quello che hai scritto non è perso: ripristinala e salva la tua versione.")
      ).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Ripristina e salva la mia" }));

      expect(await screen.findByRole("status")).toHaveTextContent("Ripristinata e salvata.");
      const scritture = spy.mock.calls.filter(([, init]) => init?.method === "PATCH" || init?.method === "PUT");
      expect(scritture.map(([, init]) => init!.method)).toEqual(["PUT", "PATCH", "PUT"]);
      expect(JSON.parse(String(scritture[1][1]!.body))).toEqual({ archived: false });
      const put = JSON.parse(String(scritture[2][1]!.body));
      expect(put.title).toBe("Pasta al pomodoro fresco");
      expect(put.expected_version).toBeUndefined();
    });

    it("dal pasto, se il pasto non c'è più si va nel ricettario", async () => {
      eliminata({ open: { in_book: false }, put: { in_book: true, meal: null } });
      renderConPagine("/ricette/r1/modifica?pasto=m1");
      await salvaScrivendo();
      await userEvent.click(await screen.findByRole("button", { name: "Ripristina e salva la mia" }));

      expect(await screen.findByRole("status")).toHaveTextContent(
        "Il suo pasto non c'è più: ripristinata e salvata nel ricettario."
      );
      expect(await screen.findByText("la ricetta")).toBeInTheDocument();
    });

    it("dal pasto, col pasto ancora lì si torna al pasto", async () => {
      eliminata({
        open: { in_book: false },
        put: { in_book: false, meal: { id: "m1" } as unknown as RecipeDetail["meal"] },
      });
      renderConPagine("/ricette/r1/modifica?pasto=m1");
      await salvaScrivendo();
      await userEvent.click(await screen.findByRole("button", { name: "Ripristina e salva la mia" }));

      expect(await screen.findByText("il pasto")).toBeInTheDocument();
    });

    it("il ripristino che fallisce non salva e non perde niente", async () => {
      const spy = eliminata({ patch: 500 });
      renderEdit();
      await salvaScrivendo();
      await userEvent.click(await screen.findByRole("button", { name: "Ripristina e salva la mia" }));

      expect(await screen.findByText(/Non sono riuscito a completare l'operazione/)).toBeInTheDocument();
      expect(spy.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(1);
      expect(screen.getByDisplayValue("Pasta al pomodoro fresco")).toBeInTheDocument();
    });

    it("ripristinata ma la PUT fallisce: l'avviso dell'eliminata se ne va, resta l'errore e il testo", async () => {
      const spy = eliminata({ restoredPut: 500 });
      renderEdit();
      await salvaScrivendo();
      await userEvent.click(await screen.findByRole("button", { name: "Ripristina e salva la mia" }));

      expect(
        await screen.findByText("Non sono riuscito a completare l'operazione. Il modulo è com'era: riprova.")
      ).toBeInTheDocument();
      expect(spy.mock.calls.filter(([, init]) => init?.method === "PATCH")).toHaveLength(1);
      expect(screen.queryByText(ELIMINATA)).toBeNull();
      expect(screen.queryByRole("button", { name: "Ripristina e salva la mia" })).toBeNull();
      expect(screen.getByDisplayValue("Pasta al pomodoro fresco")).toBeInTheDocument();
    });

    it("ripristinata ma la PUT fallisce: il ricettario e il pasto si rileggono lo stesso", async () => {
      eliminata({ restoredPut: 500 });
      let client: QueryClient | undefined;
      renderEdit("/ricette/r1/modifica", (c) => {
        client = c;
        c.setQueryData(["recipes", "elenco"], []);
        c.setQueryData(["meals", "settimana"], []);
      });
      await salvaScrivendo();
      await userEvent.click(await screen.findByRole("button", { name: "Ripristina e salva la mia" }));

      await screen.findByText(/Non sono riuscito a completare l'operazione/);
      expect(client!.getQueryState(["recipes", "elenco"])!.isInvalidated).toBe(true);
      expect(client!.getQueryState(["meals", "settimana"])!.isInvalidated).toBe(true);
    });

    it("«Salva comunque la mia» su una ricetta intanto eliminata offre il ripristino", async () => {
      let puts = 0;
      stubFetch((_path, init) => {
        if (init?.method !== "PUT") return undefined;
        puts += 1;
        return puts === 1
          ? [{ code: "recipe_changed", detail: "La ricetta è cambiata mentre la correggevi." }, 409]
          : [{ code: "recipe_archived", detail: ELIMINATA }, 409];
      });
      renderEdit();
      await screen.findByDisplayValue("Pasta al pomodoro");
      await userEvent.click(screen.getByRole("button", { name: "Salva le modifiche" }));
      await userEvent.click(await screen.findByRole("button", { name: "Salva comunque la mia" }));

      expect(await screen.findByRole("button", { name: "Ripristina e salva la mia" })).toBeInTheDocument();
      expect(screen.queryByText("La ricetta è cambiata mentre la correggevi.")).toBeNull();
      expect(screen.queryByRole("button", { name: "Salva comunque la mia" })).toBeNull();
    });
  });
});
