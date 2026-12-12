import { useRef, useState } from "react";
import { NoteField } from "../../components/NoteField";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { Checkbox } from "../../components/ui/Checkbox";
import { IconX } from "../../components/ui/icons";
import type { ShoppingItem } from "../../domain/types";
import { capitalizeFirst } from "../../lib/text";
import { useLongPress } from "../../lib/useLongPress";

// Parziale e tipizzato sull'unione: "manual" non ha nota perché non c'è niente da
// spiegare, e il giorno in cui il backend aggiunge un motivo il compilatore lo dice.
const REASON_HINT: Partial<Record<ShoppingItem["reason"], string>> = {
  finished_while_cooking: "rientrata perché finita cucinando",
  low_while_cooking: "rientrata perché quasi finita cucinando",
};

/** Una voce della lista (spec T3 §4.2): la casella con il testo scritto, la nota del
 * rientro se c'è, e la ✕ a destra. Senza linee fra le righe: le separa la sezione.
 * Tenendo premuta la voce si scrive una nota (2026-12-12: «pere», poi «4»), che si
 * legge fra parentesi dopo il testo, come in Dispensa. */
export function ListRow({
  item,
  busy,
  failed,
  onToggle,
  onRemove,
  onNote,
}: {
  item: ShoppingItem;
  busy: boolean;
  failed: boolean;
  onToggle: () => void;
  onRemove: () => void;
  onNote: (note: string | null) => Promise<unknown>;
}) {
  const checked = item.status === "checked";
  const hint = REASON_HINT[item.reason];
  const [editingNote, setEditingNote] = useState(false);
  const checkbox = useRef<HTMLInputElement>(null);
  // sulla label intera, il bersaglio del pollice: il clic che segue il rilascio lo
  // inghiotte `useLongPress`, quindi tenere premuto non spunta anche la voce
  const press = useLongPress(() => {
    if (!busy) setEditingNote(true);
  });
  return (
    <li>
      <div className="flex items-center gap-1">
        {/* S17: in corsia spuntare è il gesto che si fa di più, e il pollice tocca la
            parola, non il quadratino accanto. La label prende casella, nome e nota, ed è
            alta almeno 44px. La casella è `Checkbox`, col quadrato da 44 (era un quadratino
            da 20, T3 Consegna 6b). L'`aria-label` della casella vince sul testo della label:
            il nome accessibile è l'ingrediente abbinato, non «Total 0% rientrata perché…».
            La ✕ sta fuori, bersaglio suo: dentro, un tocco per togliere spunterebbe anche */}
        {/* armata, la label si cerchia come il nome in Dispensa; `select-none` e il
            `touch-callout` spento perché tenere premuto il testo lo selezionerebbe */}
        <label
          {...press.handlers}
          data-armed={press.armed || undefined}
          className="flex min-h-11 min-w-0 flex-1 items-center gap-1 rounded-md outline-2 outline-offset-2 outline-transparent select-none [-webkit-touch-callout:none] data-armed:outline-brand"
        >
          <Checkbox
            ref={checkbox}
            aria-label={item.ingredient_name ?? item.raw_text}
            checked={checked}
            // `aria-disabled` e non `disabled`, come le tacche della dispensa: il browser
            // toglie il fuoco a un controllo che diventa `disabled`, e chi spunta con la
            // tastiera lo ritrovava sul `body` appena partiva la PATCH. La casella resta
            // controllata: ignorato il cambio, React la ridisegna com'era
            aria-disabled={busy || undefined}
            onChange={() => {
              if (!busy) onToggle();
            }}
          />
          {/* S16: `min-w-0` lascia stringere la colonna sotto la sua parola più lunga, e
              `break-words` spezza un nome che non ci sta: a 375px la riga spingeva la
              pagina di lato */}
          <span className="flex min-w-0 flex-1 flex-col break-words">
            {/* la maiuscola solo a video, dove il testo apre la riga (spec T3 §4.7;
                Mattia, 2026-10-13): il testo salvato resta com'è scritto, e il nome della
                casella e della ✕ pure, perché lo mettono in mezzo a una frase */}
            <span>
              <span className={checked ? "text-ink-faint line-through" : ""}>
                {capitalizeFirst(item.raw_text)}
              </span>
              {/* fuori dal barrato: spuntata la voce, il «4» si legge ancora */}
              {item.note && (
                <span data-note className="text-ink-soft">
                  {" "}({item.note})
                </span>
              )}
            </span>
            {/* visibile, non un tooltip: da telefono non esiste il passaggio del mouse,
                e il motivo per cui una voce è rientrata va letto */}
            {hint && <span className="text-xs text-low">{hint}</span>}
          </span>
        </label>
        {/* `busy` come la casella: con `disabled` il browser toglieva il fuoco alla ✕
            appena partiva la PATCH, e dopo una ✕ fallita lo si ritrovava sulla pagina */}
        <Button
          variant="ghost"
          icon={IconX}
          label={`Togli ${item.raw_text} dalla lista`}
          onClick={onRemove}
          busy={busy}
        />
      </div>
      {editingNote && (
        // `pl-12`: il testo comincia dopo la casella da 44 px e il `gap-1`
        <NoteField
          id={`note-${item.id}`}
          name={item.raw_text}
          note={item.note}
          returnFocus={checkbox}
          onSave={onNote}
          onClose={() => setEditingNote(false)}
          className="pt-1 pb-2 pl-12"
        />
      )}
      {failed && (
        <Alert className="pb-2">
          Non sono riuscito a salvare la modifica. La voce è ancora qui: riprova.
        </Alert>
      )}
    </li>
  );
}
