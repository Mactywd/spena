import { Button } from "../../components/ui/Button";
import { IconToolbar } from "../../components/ui/IconToolbar";
import {
  IconBarcode,
  IconListSearch,
  IconReplace,
  IconScale,
} from "../../components/ui/icons";
import type { Resolution } from "./stockingView";

/** Le tre strade con cui una voce o una confezione entra in dispensa (codice / catalogo
 * / sfuso), o «Cambia» a scelta fatta. Non sa se sta in una voce o in una confezione:
 * riceve la frase dei nomi accessibili (`name`) e l'attributo con cui `useReturnFocus`
 * ritrova i pulsanti. */
export function ResolutionButtons({
  name,
  resolution,
  triggerAttribute,
  onOpen,
  onLoose,
  onChange,
}: {
  /** Di che cosa, nei nomi accessibili: «mele», o «mele, confezione 2». */
  name: string;
  resolution: Resolution | undefined;
  /** Dove `useReturnFocus` ritrova i pulsanti: la riga della voce e quella di una
   * confezione hanno due attributi, perché la seconda sta dentro la prima. */
  triggerAttribute: "data-trigger" | "data-package-trigger";
  onOpen: (trigger: "scanner" | "catalog") => void;
  onLoose: () => void;
  onChange: () => void;
}) {
  if (resolution) {
    // «Cambia» non è più un'azione principale: un'icona, grigia (spec §4.3)
    return (
      <span {...{ [triggerAttribute]: "change" }} className="contents">
        <Button
          variant="ghost"
          icon={IconReplace}
          label={`Cambia la scelta per ${name}`}
          onClick={onChange}
        />
      </span>
    );
  }
  return (
    <IconToolbar label={`Come entra in dispensa: ${name}`}>
      <span {...{ [triggerAttribute]: "scanner" }} className="contents">
        <Button
          variant="ghost"
          icon={IconBarcode}
          label={`Codice a barre per ${name}`}
          onClick={() => onOpen("scanner")}
        />
      </span>
      <span {...{ [triggerAttribute]: "catalog" }} className="contents">
        <Button
          variant="ghost"
          icon={IconListSearch}
          label={`Cerca a catalogo per ${name}`}
          onClick={() => onOpen("catalog")}
        />
      </span>
      <Button
        variant="ghost"
        icon={IconScale}
        label={`Sfuso, senza marca: ${name}`}
        onClick={onLoose}
      />
    </IconToolbar>
  );
}
