import { useId } from "react";
import type { Ingredient } from "../../domain/types";

// L'elenco dei suggerimenti dell'anagrafica. Ne esistevano due copie identiche — nel
// campo della lista e nel selettore di ingredienti — e due copie della stessa cosa si
// scollano: la prima differenza che compare è sempre la misura del bersaglio.
export function OptionList({
  options,
  onPick,
  disabled = false,
  fieldLabel,
}: {
  options: Ingredient[];
  onPick: (ingredient: Ingredient) => void;
  /** Una scelta è in volo: le opzioni restano raggiungibili ma non scelgono. */
  disabled?: boolean;
  /** L'etichetta del campo che l'elenco completa. ARIA vuole un nome per ogni listbox;
   * il nome non è l'etichetta nuda, perché chi cerca il campo per etichetta (uno
   * screen reader, un test) troverebbe due elementi con lo stesso nome. */
  fieldLabel?: string;
}) {
  const baseId = useId();
  return (
    // un listbox contiene opzioni e basta: niente `<ul>/<li>` in mezzo, che uno screen
    // reader leggerebbe come un elenco di voci e non come una scelta (dal giro di T3)
    // L'elenco scorre da sé, alto al più 18rem o il 45% della finestra *dinamica*: sotto
    // la barra appiccicata della lista, su uno schermo basso con la tastiera aperta, gli
    // ultimi suggerimenti chiedevano di scorrere la pagina (T3 Consegna 2, «Restano
    // aperti»). `dvh` segue la finestra vera, che la tastiera accorcia; `overscroll-contain`
    // tiene lo scorrimento dentro l'elenco quando arriva in fondo. `overflow-y-auto` taglia
    // gli angoli come faceva `overflow-hidden`
    <div
      role="listbox"
      aria-label={fieldLabel ? `Suggerimenti: ${fieldLabel}` : undefined}
      className="flex max-h-[min(18rem,45dvh)] flex-col overflow-y-auto overscroll-contain rounded-card bg-card"
    >
      {options.map((ingredient) => {
        const categoryId = `${baseId}-${ingredient.id}`;
        const aliasId = `${categoryId}-alias`;
        const alias = ingredient.matched_alias;
        return (
          <button
            key={ingredient.id}
            type="button"
            role="option"
            aria-selected={false}
            aria-label={ingredient.display_name}
            aria-describedby={alias ? `${aliasId} ${categoryId}` : categoryId}
            // `aria-disabled` e non `disabled`: un'opzione che si spegne col fuoco
            // addosso lo perdeva (pulizie del 2026-10-13); il tocco si ignora qui
            aria-disabled={disabled || undefined}
            onClick={() => {
              if (!disabled) onPick(ingredient);
            }}
            className="group flex min-h-12 w-full items-baseline gap-3 px-3 py-2.5 text-left text-sm aria-disabled:text-ink-faint"
          >
            {/* l'alias si dice solo quando il server lo manda: il nome da solo non
                spiega perché la riga è qui. Troncato, per non allargare la pagina */}
            <span className="flex min-w-0 flex-col">
              <span className="truncate">{ingredient.display_name}</span>
              {alias && (
                <span id={aliasId} className="truncate text-xs text-ink-soft group-aria-disabled:text-ink-faint">
                  {`da «${alias}»`}
                </span>
              )}
            </span>
            {/* la categoria serve a distinguere due omonimi, non a essere letta
                sempre: in fondo alla riga, e per chi ascolta è una descrizione, non
                un pezzo del nome */}
            <span id={categoryId} className="ml-auto shrink-0 text-xs text-ink-faint">
              {ingredient.category}
            </span>
          </button>
        );
      })}
    </div>
  );
}
