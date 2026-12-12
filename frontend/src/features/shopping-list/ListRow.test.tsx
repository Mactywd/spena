import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { ListRow } from "./ListRow";
import type { ShoppingItem } from "../../domain/types";

const BASE: ShoppingItem = {
  id: "s1", raw_text: "Total 0%", ingredient_id: "i2", ingredient_name: "yogurt greco",
  ingredient_category: "latticini", ingredient_kind: "food", status: "pending",
  reason: "manual", note: null, created_at: "2026-09-28T10:00:00Z",
};

function renderRow(over: Partial<ShoppingItem> = {}, props: { busy?: boolean; failed?: boolean } = {}) {
  const onToggle = vi.fn();
  const onRemove = vi.fn();
  const onNote = vi.fn().mockResolvedValue(undefined);
  render(
    <ul>
      <ListRow item={{ ...BASE, ...over }} busy={props.busy ?? false} failed={props.failed ?? false}
        onToggle={onToggle} onRemove={onRemove} onNote={onNote} />
    </ul>
  );
  return { onToggle, onRemove, onNote };
}

describe("ListRow", () => {
  it("si legge il testo scritto, e la casella porta il nome dell'ingrediente abbinato", () => {
    renderRow();
    expect(screen.getByText("Total 0%")).toBeDefined();
    expect(screen.getByRole("checkbox", { name: "yogurt greco" })).toBeDefined();
  });

  it("una voce non abbinata porta il testo scritto anche sulla casella", () => {
    renderRow({ ingredient_id: null, ingredient_name: null, raw_text: "cosa verde" });
    expect(screen.getByRole("checkbox", { name: "cosa verde" })).toBeDefined();
  });

  it("toccando il nome la voce si spunta, non solo sulla casella (S17)", () => {
    const { onToggle } = renderRow();
    fireEvent.click(screen.getByText("Total 0%"));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it("la nota del rientro si legge, e fa parte del bersaglio che spunta", () => {
    const { onToggle } = renderRow({ reason: "finished_while_cooking" });
    fireEvent.click(screen.getByText("rientrata perché finita cucinando"));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it("la ✕ sta fuori dal bersaglio della spunta: togliere non spunta", () => {
    const { onToggle, onRemove } = renderRow();
    const remove = screen.getByRole("button", { name: "Togli Total 0% dalla lista" });
    expect(remove.closest("label")).toBeNull();
    fireEvent.click(remove);
    expect(onRemove).toHaveBeenCalledTimes(1);
    expect(onToggle).not.toHaveBeenCalled();
  });

  it("una voce nel carrello è spuntata e barrata", () => {
    renderRow({ status: "checked" });
    expect(screen.getByRole("checkbox", { name: "yogurt greco" })).toBeChecked();
    expect(screen.getByText("Total 0%").className).toContain("line-through");
  });

  it("mentre una scrittura è in volo la casella è spenta ma tiene il fuoco", () => {
    const { onToggle, onRemove } = renderRow({}, { busy: true });
    const box = screen.getByRole("checkbox", { name: "yogurt greco" });
    // `aria-disabled` e non `disabled`: un controllo che diventa `disabled` perde il
    // fuoco, e chi spunta con la tastiera lo ritroverebbe sul `body`
    expect(box.hasAttribute("disabled")).toBe(false);
    expect(box).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(box);
    expect(onToggle).not.toHaveBeenCalled();
    expect(box).not.toBeChecked();
    const remove = screen.getByRole("button", { name: "Togli Total 0% dalla lista" });
    expect(remove.hasAttribute("disabled")).toBe(false);
    expect(remove).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(remove);
    expect(onRemove).not.toHaveBeenCalled();
  });

  it("in volo anche la ✕ resta raggiungibile dal fuoco (T3 Consegna 2)", () => {
    // con `disabled` il browser toglieva il fuoco alla ✕ appena partiva la PATCH, e dopo
    // una ✕ fallita chi usa la tastiera lo ritrovava sulla pagina
    renderRow({}, { busy: true });
    const remove = screen.getByRole("button", { name: "Togli Total 0% dalla lista" });
    remove.focus();
    expect(remove).toHaveFocus();
  });

  it("una scrittura fallita lo dice nella riga", () => {
    renderRow({}, { failed: true });
    expect(screen.getByRole("alert").textContent).toContain("riprova");
  });

  // era un quadratino da 20 px (T3 Consegna 6b): ora la casella di casa, col quadrato da
  // 44 intorno — il bersaglio è la label intera, ma il disegno si vede da 24
  it("la casella è quella di casa: il quadratino da 24 nel quadrato da 44", () => {
    renderRow();
    const casella = screen.getByRole("checkbox", { name: "yogurt greco" });
    expect(casella.className).toContain("size-6");
    expect(casella.parentElement!.className).toContain("size-11");
  });

  // la maiuscola solo a video, come Dispensa e ricette (spec T3 §4.7; Mattia, 2026-10-13):
  // il testo salvato resta com'è scritto, e anche i nomi accessibili, che lo mettono in
  // mezzo a una frase («Togli cosa verde dalla lista»)
  it("il testo scritto in minuscolo si legge con la maiuscola; i nomi accessibili restano com'è scritto", () => {
    renderRow({ ingredient_id: null, ingredient_name: null, raw_text: "cosa verde" });
    expect(screen.getByText("Cosa verde")).toBeDefined();
    expect(screen.queryByText("cosa verde")).toBeNull();
    expect(screen.getByRole("checkbox", { name: "cosa verde" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Togli cosa verde dalla lista" })).toBeDefined();
  });
});

// La nota della lista (Mattia, 2026-12-12: «soprattutto per le cose in lista»). Il
// gesto è quello della Dispensa (`useLongPress`); qui conta che stia sulla label intera
// e che tenere premuto non spunti la voce.
describe("ListRow, la nota", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const label = () => screen.getByText("Total 0%").closest("label")!;
  function longPress(target: Element, ms = 500) {
    fireEvent.pointerDown(target, { button: 0, clientX: 10, clientY: 10, pointerType: "touch" });
    act(() => vi.advanceTimersByTime(ms));
    fireEvent.pointerUp(target, { button: 0, clientX: 10, clientY: 10, pointerType: "touch" });
  }

  it("la nota si legge fra parentesi dopo il testo, e il nome della casella non cambia", () => {
    renderRow({ note: "4" });
    expect(document.querySelector("[data-note]")!.textContent).toBe(" (4)");
    expect(screen.getByRole("checkbox", { name: "yogurt greco" })).toBeDefined();
  });

  it("spuntata, il testo si barra ma la nota no", () => {
    renderRow({ note: "4", status: "checked" });
    expect(screen.getByText("Total 0%").className).toContain("line-through");
    expect((document.querySelector("[data-note]") as HTMLElement).className).not.toContain("line-through");
  });

  it("tenere premuta la voce apre il campo, Invio scrive, e la voce non si spunta", () => {
    const { onNote, onToggle } = renderRow();
    longPress(label());
    // il clic che il browser manda dopo il rilascio
    fireEvent.click(screen.getByText("Total 0%"), { detail: 1 });
    expect(onToggle).not.toHaveBeenCalled();
    const field = screen.getByLabelText("Nota per Total 0%");
    fireEvent.change(field, { target: { value: "4" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onNote).toHaveBeenCalledWith("4");
    expect(screen.queryByLabelText("Nota per Total 0%")).toBeNull();
  });

  it("un tocco breve spunta come sempre, e non apre la nota", () => {
    const { onToggle } = renderRow();
    longPress(label(), 200);
    fireEvent.click(screen.getByText("Total 0%"), { detail: 1 });
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText("Nota per Total 0%")).toBeNull();
  });

  it("Esc non scrive e rimanda il fuoco alla casella", () => {
    const { onNote } = renderRow({ note: "4" });
    longPress(label());
    const field = screen.getByLabelText("Nota per Total 0%");
    fireEvent.change(field, { target: { value: "6" } });
    fireEvent.keyDown(field, { key: "Escape" });
    expect(onNote).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole("checkbox", { name: "yogurt greco" }));
  });

  it("svuotare il campo cancella la nota", () => {
    const { onNote } = renderRow({ note: "4" });
    longPress(label());
    const field = screen.getByLabelText("Nota per Total 0%");
    fireEvent.change(field, { target: { value: "" } });
    fireEvent.blur(field);
    expect(onNote).toHaveBeenCalledWith(null);
  });

  it("su una voce occupata la pressione non apre niente", () => {
    renderRow({}, { busy: true });
    longPress(label());
    expect(screen.queryByLabelText("Nota per Total 0%")).toBeNull();
  });
});
