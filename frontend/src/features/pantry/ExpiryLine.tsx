import { useEffect, useRef, useState } from "react";
import { EXPIRY_INPUT_MAX, expiryText } from "./expiryLabels";
import type { PantryItem } from "../../domain/types";

const EXPIRY_TONE_TEXT = {
  soon: "font-medium text-expiry",
  expired: "font-semibold text-expiry",
} as const;

/** La riga della scadenza di una voce della dispensa: il pulsante che la dice e, aperto,
 * il campo data. Porta con sé tutto il suo stato; la riga le passa la voce, l'etichetta,
 * se una scrittura è in volo e come scriverla. */
export function ExpiryLine({
  item,
  label,
  busy,
  onExpiry,
}: {
  item: PantryItem;
  label: string;
  busy: boolean;
  onExpiry: (expiresOn: string | null) => Promise<unknown>;
}) {
  const [editingExpiry, setEditingExpiry] = useState(false);
  const expiryButton = useRef<HTMLButtonElement>(null);
  // Esc chiude il campo senza scrivere. Se un browser mandasse un blur mentre il
  // campo sparisce col fuoco dentro, troverebbe questo segno e non salverebbe: è una
  // guardia difensiva — la specifica non prevede quel blur, e React non lo vedrebbe
  // su un nodo già staccato — e nessun test la esercita. Si azzera a ogni apertura.
  const expiryCancelled = useRef(false);
  // Invio ed Esc chiudono il campo dalla tastiera: il fuoco torna al pulsante della
  // scadenza invece di cadere sul `body`. Un tocco altrove no — lì il fuoco va dove
  // si è toccato, e riprenderselo sarebbe un furto.
  const refocusExpiry = useRef(false);

  useEffect(() => {
    if (!editingExpiry && refocusExpiry.current) {
      refocusExpiry.current = false;
      expiryButton.current?.focus();
    }
  }, [editingExpiry]);

  // Si scrive all'uscita dal campo, non a ogni battuta, e non è una preferenza.
  // Un `input[type="date"]` non fa scattare `change` una volta alla fine: lo fa a
  // ogni segmento toccato. Misurato in Chromium, correggere l'anno di «2026-09-28»
  // battendo «2027» produce «0002-09-28», «0020-09-28», «0202-09-28», «2027-09-28»:
  // legato al `change`, il primo di quei quattro chiudeva il campo sotto le dita e
  // salvava una data dell'anno 2, che il server giudicava scaduta. Restava solo il
  // calendario nativo, ed è la ragione per cui l'e2e non l'aveva mai visto —
  // `fill()` di Playwright scrive il valore in un colpo solo. Il campo è per questo
  // non controllato (`defaultValue`): i valori di passaggio non devono risalire da
  // nessuna parte, devono solo restare nel campo finché l'utente non ha finito.
  //
  // Il campo chiude qui e non quando la richiesta torna: la lettura successiva
  // arriva da `item` (invalidato in caso di successo), e un fallimento lo dice già
  // l'`Alert` qui sotto — non serve tenere il campo aperto per mostrarlo.
  async function commitExpiry(value: string) {
    setEditingExpiry(false);
    if (expiryCancelled.current) return;
    if (value === (item.expires_on ?? "")) return;
    try {
      await onExpiry(value || null);
    } catch {
      // il guasto lo mostra già l'`Alert` della riga
    }
  }

  const expiry = item.expires_on
    ? expiryText(item.expires_on, item.expiry)
    : null;

  // La scadenza ha la sua riga, larga quanto la voce: sempre allo stesso posto, e
  // il campo data ha lo spazio che accanto alle tacche non avrebbe. Rientra di 36 px
  // (pl-9) per cominciare sotto il nome e non sotto la figura (S12).
  return (
    <div className="flex min-h-11 items-start pl-9 text-xs text-ink-faint">
      {editingExpiry ? (
        <span className="pt-0.5">
          <label htmlFor={`expiry-${item.id}`} className="sr-only">
            Scadenza di {label}
          </label>
          <input
            id={`expiry-${item.id}`}
            type="date"
            max={EXPIRY_INPUT_MAX}
            // `readOnly` e `aria-disabled`, non `disabled`: il nativo toglie il fuoco a chi è
            // nel campo mentre si salva (pulizie del 2026-10-13)
            readOnly={busy}
            aria-disabled={busy || undefined}
            className="aria-disabled:text-ink-faint"
            autoFocus
            defaultValue={item.expires_on ?? ""}
            onBlur={(event) => void commitExpiry(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                // senza, l'Invio arriva anche al pulsante che riprende il fuoco qui
                // sotto, e lo «preme»: il campo si riapriva con la data di prima
                event.preventDefault();
                refocusExpiry.current = true;
                event.currentTarget.blur();
              } else if (event.key === "Escape") {
                event.preventDefault();
                expiryCancelled.current = true;
                refocusExpiry.current = true;
                setEditingExpiry(false);
              }
            }}
          />
        </span>
      ) : (
        <button
          ref={expiryButton}
          type="button"
          // `aria-disabled` e non `disabled`, come le tacche: dopo un Invio il fuoco
          // torna qui mentre il salvataggio è in volo, e il browser toglie il fuoco a
          // un pulsante che diventa `disabled` — finiva sul `body`
          // Spento non sbiadisce: scrive in `ink-faint`, anche sopra il viola di una scadenza
          aria-disabled={busy || undefined}
          onClick={() => {
            if (busy) return;
            expiryCancelled.current = false;
            setEditingExpiry(true);
          }}
          aria-label={
            expiry
              ? `Scadenza di ${label}: ${expiry}`
              : `+ scadenza per ${label}`
          }
          className={`flex min-h-11 items-start pt-0.5 text-left aria-disabled:text-ink-faint ${
            item.expiry ? EXPIRY_TONE_TEXT[item.expiry] : ""
          }`}
        >
          {expiry ?? "+ scadenza"}
        </button>
      )}
    </div>
  );
}
