import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { createTestQueryClient } from "../../test/queryClient";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { useArchiveRecipe } from "./useArchiveRecipe";
import { NoticeProvider } from "../../components/ui/NoticeProvider";

// Il «Riprova» di un'eliminazione che fallisce vive nell'avviso, che è dell'app: si tocca
// anche dopo essere usciti dal dettaglio. Qui il gancio sta dentro la rotta del dettaglio,
// così uscendo si smonta, e i pulsanti per andare altrove stanno fuori dalle rotte.

function stubFetch(route: () => [unknown, number]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      const [body, status] = route();
      return Promise.resolve(new Response(JSON.stringify(body), { status }));
    })
  );
}

function Dettaglio() {
  const { archive } = useArchiveRecipe();
  return (
    <button type="button" onClick={() => archive({ id: "r-carb", title: "Carbonara" })}>
      elimina
    </button>
  );
}

function Fuori() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  return (
    <>
      <p data-testid="dove">{pathname}</p>
      <button type="button" onClick={() => navigate("/lista")}>vai alla lista</button>
      <button type="button" onClick={() => navigate("/ricette/r-altra")}>vai a un'altra</button>
    </>
  );
}

function renderProva() {
  return render(
    <QueryClientProvider client={createTestQueryClient()}>
      <NoticeProvider>
        <MemoryRouter initialEntries={["/ricette/r-carb"]}>
          <Fuori />
          <Routes>
            <Route path="/ricette/:id" element={<Dettaglio />} />
            <Route path="*" element={null} />
          </Routes>
        </MemoryRouter>
      </NoticeProvider>
    </QueryClientProvider>
  );
}

async function fallisceERiprova(vai: string, percorso: string) {
  let tentativi = 0;
  stubFetch(() => {
    tentativi += 1;
    return tentativi === 1 ? [{ detail: "giù" }, 500] : [{}, 200];
  });
  renderProva();

  await userEvent.click(screen.getByRole("button", { name: "elimina" }));
  expect(
    await screen.findByText("Non sono riuscito a eliminarla: è ancora nel ricettario.")
  ).toBeInTheDocument();

  await userEvent.click(screen.getByRole("button", { name: vai }));
  expect(screen.getByTestId("dove")).toHaveTextContent(percorso);

  await userEvent.click(screen.getByRole("button", { name: "Riprova" }));

  expect(await screen.findByText("Eliminata: Carbonara")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Annulla" })).toBeInTheDocument();
  expect(screen.getByTestId("dove")).toHaveTextContent(new RegExp(`^${percorso}$`));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useArchiveRecipe, il «Riprova» fuori dal dettaglio", () => {
  it("un «Riprova» toccato dopo essere usciti dal dettaglio non cambia pagina", async () => {
    await fallisceERiprova("vai alla lista", "/lista");
  });

  it("un «Riprova» toccato passati al dettaglio di un'altra ricetta non cambia pagina", async () => {
    await fallisceERiprova("vai a un'altra", "/ricette/r-altra");
  });
});
