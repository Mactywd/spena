import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ResolutionButtons } from "./ResolutionButtons";

function renderButtons(over: Partial<Parameters<typeof ResolutionButtons>[0]> = {}) {
  const onOpen = vi.fn();
  const onLoose = vi.fn();
  const onChange = vi.fn();
  const { container } = render(
    <ResolutionButtons
      name="mele"
      resolution={undefined}
      triggerAttribute="data-trigger"
      onOpen={onOpen}
      onLoose={onLoose}
      onChange={onChange}
      {...over}
    />,
  );
  return { onOpen, onLoose, onChange, container };
}

describe("ResolutionButtons", () => {
  it("senza scelta: le tre strade coi loro nomi, dentro l'attributo del fuoco", async () => {
    const { onOpen, onLoose, container } = renderButtons({
      name: "mele, confezione 2",
      triggerAttribute: "data-package-trigger",
    });
    const toolbar = screen.getByRole("toolbar", { name: "Come entra in dispensa: mele, confezione 2" });
    const scanner = within(toolbar).getByRole("button", { name: "Codice a barre per mele, confezione 2" });
    const catalog = within(toolbar).getByRole("button", { name: "Cerca a catalogo per mele, confezione 2" });
    const loose = within(toolbar).getByRole("button", { name: "Sfuso, senza marca: mele, confezione 2" });
    expect(container.querySelector('[data-package-trigger="scanner"]')?.contains(scanner)).toBe(true);
    expect(container.querySelector('[data-package-trigger="catalog"]')?.contains(catalog)).toBe(true);
    expect(container.querySelector("[data-trigger]")).toBeNull();
    await userEvent.click(scanner);
    await userEvent.click(catalog);
    await userEvent.click(loose);
    expect(onOpen.mock.calls).toEqual([["scanner"], ["catalog"]]);
    expect(onLoose).toHaveBeenCalledTimes(1);
  });

  it("con la scelta: solo «Cambia», dentro l'attributo del fuoco", async () => {
    const { onChange, container } = renderButtons({ resolution: { kind: "loose" } });
    expect(screen.queryByRole("toolbar")).toBeNull();
    const change = screen.getByRole("button", { name: "Cambia la scelta per mele" });
    expect(container.querySelector('[data-trigger="change"]')?.contains(change)).toBe(true);
    await userEvent.click(change);
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});
