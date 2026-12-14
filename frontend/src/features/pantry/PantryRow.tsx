import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Alert } from "../../components/ui/Alert";
import { IngredientFigure } from "../../components/IngredientFigure";
import { NoteField } from "../../components/NoteField";
import { Button } from "../../components/ui/Button";
import { StockGauge } from "../../components/ui/StockGauge";
import { IconX } from "../../components/ui/icons";
import { ExpiryLine } from "./ExpiryLine";
import { itemLabel } from "./pantryView";
import { RestockLine } from "./RestockLine";
import { ingredientPath, productPath } from "../registry/origin";
import { revealAtTop } from "../../lib/revealAtTop";
import { capitalizeFirst } from "../../lib/text";
import { useLongPress } from "../../lib/useLongPress";
import type { PantryItem, PantryStatus } from "../../domain/types";

/** Dove porta il nome: alla scheda del prodotto se la voce ne ha uno, a quella
 * dell'ingrediente se è sfusa (spec S9 §6.5). */
function registryPath(item: PantryItem): string {
  return item.product_id
    ? productPath(item.product_id, "dispensa")
    : ingredientPath(item.ingredient_id, "dispensa");
}

/** Una riga della dispensa (spec T3 §4.1): l'ingrediente, sotto il prodotto, a
 * destra le tacche e la ✕; sotto ancora, su una riga sua, la scadenza. Tenendo premuto
 * il nome si scrive una nota (2026-12-12: «pere», poi «4»), che si legge fra parentesi
 * dopo il nome. Sotto ancora, per una
 * voce gialla o rossa, il rientro in lista (`RestockLine`). Il nome è l'ingrediente e non il
 * prodotto (dal giro): così un aggancio sbagliato, il parmigiano sotto «burro», si vede proprio
 * qui, dove si corregge (S9). */
export function PantryRow({
  item,
  busy,
  failed,
  listed,
  reveal,
  onStatus,
  onRemove,
  onRestock,
  onExpiry,
  onNote,
  onRevealed,
}: {
  item: PantryItem;
  busy: boolean;
  failed: boolean;
  listed: boolean;
  reveal: boolean;
  onStatus: (status: PantryStatus) => void;
  onRemove: () => void;
  onRestock: () => void;
  onExpiry: (expiresOn: string | null) => Promise<unknown>;
  onNote: (note: string | null) => Promise<unknown>;
  onRevealed: () => void;
}) {
  const label = itemLabel(item);
  const [editingNote, setEditingNote] = useState(false);
  const ref = useRef<HTMLLIElement>(null);
  // dove torna il fuoco quando il campo della nota si chiude da tastiera: il nome, da
  // dove la nota si è aperta
  const nameLink = useRef<HTMLAnchorElement>(null);
  const press = useLongPress(() => {
    if (!busy) setEditingNote(true);
  });

  useEffect(() => {
    if (reveal && ref.current) {
      revealAtTop(ref.current);
      onRevealed();
    }
  }, [reveal, onRevealed]);

  return (
    // `scroll-mt-16`: l'intestazione fissa (h-12) più un respiro, come nel dettaglio ricetta
    <li ref={ref} className="scroll-mt-16">
      <div className="flex items-center gap-1">
        {/* La figura (S12): l'emoji dell'ingrediente o l'icona del reparto, per
            riconoscere la riga senza leggerla. 28 px più `mr-1` e il `gap-1` della
            riga: il nome comincia 36 px più in là, e la scadenza sotto rientra
            altrettanto */}
        <IngredientFigure
          emoji={item.ingredient_emoji}
          category={item.ingredient_category}
          className="mr-1"
        />
        {/* Il prodotto sta su una riga sola, tagliato coi puntini: accanto alle tacche
            restano 99px a 375px di larghezza (135 prima della figura di S12), e i nomi veri («Deodorante per Ambienti
            Vaniglia e Gelsomino») andavano a capo fino a tre righe, con la scadenza
            spinta sotto e il «·» rimasto solo. Il nome intero è nella scheda del
            prodotto, dove porta il link. */}
        {/* La zona della pressione prolungata: nome e prodotto. `select-none` e il
            `touch-callout` spento perché tenere premuto un link apre, altrimenti, la
            selezione del testo o l'anteprima del link del telefono. Armata, la zona si
            cerchia: il dito sa che può lasciare. Un contorno e non uno sfondo, che sotto
            `ink-faint` scenderebbe sotto il 4.5:1 */}
        <div
          {...press.handlers}
          data-armed={press.armed || undefined}
          className="min-w-0 flex-1 rounded-md outline-2 outline-offset-2 outline-transparent select-none [-webkit-touch-callout:none] data-armed:outline-brand"
        >
          {/* la maiuscola solo a video (spec T3 §4.7): i nomi accessibili dei controlli
              della riga usano `label`, in mezzo a una frase, e restano com'è.
              `wrap-anywhere` e non `break-words`: il Link è `flex`, il suo testo è un
              elemento flex anonimo con `min-width: auto`, cioè la parola più lunga. Con
              `overflow-wrap: break-word` quel minimo non scende, e una parola più larga
              della colonna (99px a 375px dopo la figura: «Ammorbidente», «Bagnoschiuma»)
              sbordava sulla prima tacca; con `anywhere` il minimo si abbassa e la parola
              va a capo dove serve */}
          {/* La nota sta fuori dal link: dentro avrebbe preso la sottolineatura, e il
              nome accessibile del link sarebbe cambiato a ogni nota */}
          <div className="flex items-end gap-1">
            <Link
              ref={nameLink}
              to={registryPath(item)}
              className="flex min-h-11 min-w-0 items-end pb-0.5 font-medium wrap-anywhere underline decoration-line underline-offset-4"
            >
              {capitalizeFirst(item.ingredient_name)}
            </Link>
            {item.note && (
              <span data-note className="min-w-0 pb-0.5 text-ink-soft wrap-anywhere">
                ({item.note})
              </span>
            )}
          </div>
          <p className="truncate pt-0.5 text-xs text-ink-faint">{item.product_name ?? "sfuso"}</p>
        </div>
        <StockGauge
          status={item.status}
          itemName={label}
          disabled={busy}
          onChange={onStatus}
        />
        <Button
          variant="ghost"
          icon={IconX}
          label={`Togli ${label} dalla dispensa`}
          onClick={onRemove}
          busy={busy}
        />
      </div>
      {editingNote && (
        <NoteField
          id={`note-${item.id}`}
          name={label}
          note={item.note}
          returnFocus={nameLink}
          onSave={onNote}
          onClose={() => setEditingNote(false)}
          className="pt-1 pb-2 pl-9"
        />
      )}
      {/* La scadenza ha la sua riga (vedi `ExpiryLine`) */}
      <ExpiryLine item={item} label={label} busy={busy} onExpiry={onExpiry} />
      {/* sotto una voce gialla o rossa, «In lista» (Mattia, 2026-10-09: «anche quasi
          finito, ovunque»); su una disponibile non c'è niente */}
      <RestockLine
        status={item.status}
        listed={listed}
        busy={busy}
        onRestock={onRestock}
      />
      {failed && (
        <Alert className="pb-2">
          Non sono riuscito a salvare la modifica. Riprova.
        </Alert>
      )}
    </li>
  );
}
