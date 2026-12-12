import { useRef, type RefObject } from "react";

/**
 * Il campo della nota di una voce, in Dispensa e in Lista (2026-12-12: «pere», tenuto
 * premuto, «4»). Lo apre la pressione prolungata della riga (`useLongPress`), e si
 * chiude da sé:
 *
 * - all'uscita dal campo scrive, se la nota è cambiata: ripulita dagli spazi ai bordi,
 *   e vuota vuol dire «togli la nota» (`null`). Il campo chiude subito, non quando la
 *   richiesta torna: un fallimento lo dice l'`Alert` della riga;
 * - Invio scrive, Esc no. Tutti e due rimandano il fuoco a `returnFocus` (il nome o la
 *   casella della riga) *prima* che il campo sparisca, ed è quel passaggio a farne
 *   uscire il campo: il fuoco non cade mai sul `body` di un nodo già staccato.
 *
 * Niente `disabled` mentre la riga salva: il campo si apre solo a riga ferma e si
 * chiude prima che parta la richiesta, e un `disabled` nativo toglierebbe il fuoco.
 */
export function NoteField({
  id,
  name,
  note,
  returnFocus,
  onSave,
  onClose,
  className = "",
}: {
  id: string;
  /** Il nome della voce, per l'etichetta: «Nota per pere». */
  name: string;
  note: string | null;
  returnFocus: RefObject<HTMLElement | null>;
  onSave: (note: string | null) => Promise<unknown>;
  onClose: () => void;
  className?: string;
}) {
  const cancelled = useRef(false);

  function finish(value: string) {
    onClose();
    if (cancelled.current) return;
    const next = value.trim();
    if (next === (note ?? "")) return;
    // il guasto lo mostra già l'`Alert` della riga
    onSave(next || null).catch(() => {});
  }

  return (
    <div className={className}>
      <label htmlFor={id} className="sr-only">
        Nota per {name}
      </label>
      <input
        id={id}
        maxLength={300}
        enterKeyHint="done"
        autoComplete="off"
        autoFocus
        placeholder="Una nota: 4, aperto, in freezer…"
        defaultValue={note ?? ""}
        onBlur={(event) => finish(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== "Escape") return;
          // senza, l'Invio arriverebbe anche al controllo che riprende il fuoco
          event.preventDefault();
          if (event.key === "Escape") cancelled.current = true;
          if (returnFocus.current) returnFocus.current.focus();
          else event.currentTarget.blur();
        }}
      />
    </div>
  );
}
