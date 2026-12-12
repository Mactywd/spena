import { useEffect, useRef, useState } from "react";
import type { MouseEvent, PointerEvent } from "react";

/** Quanto tenere premuto, e di quanto il dito può scivolare prima che sia uno
 * scorrimento e non una pressione. */
const DELAY_MS = 500;
const TOLERANCE_PX = 10;

/**
 * La pressione prolungata (la nota della dispensa, 2026-12-12), con le sue tre strade:
 *
 * - **dito o mouse tenuto giù**: passato `DELAY_MS` la zona si «arma» (`armed`, per
 *   farlo vedere) e il gesto scatta *al rilascio*, non a metà pressione. Non è un
 *   gusto: un campo che prende il fuoco da un timer non apre la tastiera del telefono,
 *   né su iOS né su Android, perché un timer non è un gesto dell'utente; il rilascio
 *   sì (`pointerup` di un dito attiva la pagina);
 * - **menu contestuale**: tasto destro, tasto menu o Maiusc+F10 sul link col fuoco.
 *   Così la nota si raggiunge anche senza dito;
 * - su Android il menu del browser arriva a metà pressione, e dopo può arrivare un
 *   `pointercancel` invece del `pointerup`: il menu si blocca e arma subito, e
 *   l'annullamento di una pressione armata vale come rilascio.
 *
 * Il clic che segue il rilascio non deve aprire il link sotto il dito: lo inghiotte
 * `onClickCapture`, solo se viene da un puntatore (`detail > 0`) — un Invio dalla
 * tastiera dopo una pressione deve ancora aprire il link.
 */
export function useLongPress(onLongPress: () => void) {
  const [armed, setArmed] = useState(false);
  const armedRef = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const start = useRef<{ x: number; y: number } | null>(null);
  const swallowClick = useRef(false);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  function clearTimer() {
    window.clearTimeout(timer.current);
    timer.current = undefined;
  }

  function arm() {
    clearTimer();
    if (armedRef.current) return;
    armedRef.current = true;
    setArmed(true);
    navigator.vibrate?.(15);
  }

  function release() {
    clearTimer();
    start.current = null;
    if (!armedRef.current) return;
    armedRef.current = false;
    setArmed(false);
    swallowClick.current = true;
    onLongPress();
  }

  function abandon() {
    clearTimer();
    start.current = null;
  }

  return {
    armed,
    handlers: {
      onPointerDown(event: PointerEvent) {
        if (event.button !== 0) return;
        swallowClick.current = false;
        clearTimer();
        start.current = { x: event.clientX, y: event.clientY };
        timer.current = window.setTimeout(arm, DELAY_MS);
      },
      onPointerMove(event: PointerEvent) {
        if (!start.current || armedRef.current) return;
        const dx = event.clientX - start.current.x;
        const dy = event.clientY - start.current.y;
        if (Math.hypot(dx, dy) > TOLERANCE_PX) abandon();
      },
      onPointerUp: release,
      onPointerCancel() {
        if (armedRef.current) release();
        else abandon();
      },
      onContextMenu(event: MouseEvent) {
        event.preventDefault();
        if (start.current) arm(); // a metà di una pressione: scatterà al rilascio
        else {
          // tasto destro o tasto menu: nessun rilascio da aspettare
          armedRef.current = true;
          release();
        }
      },
      onClickCapture(event: MouseEvent) {
        if (!swallowClick.current) return;
        swallowClick.current = false;
        if (event.detail === 0) return;
        event.preventDefault();
        event.stopPropagation();
      },
    },
  };
}
