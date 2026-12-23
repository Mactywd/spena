import { useState, type ReactNode } from "react";

/** La foto di una ricetta, con il buco già chiuso.
 *
 * L'immagine arriva dal server di origine e non viene mai copiata (spec §6.3): un
 * 404 dopo che la ricetta è stata rinominata altrove, un blocco sul Referer, o solo
 * il segnale debole del corridoio del supermercato sono il caso normale, non
 * l'eccezione. Quando il caricamento fallisce, chi la usa si comporta come se
 * `image_url` fosse stato null da sempre — lo stesso disegno già pensato e già
 * provato per quel caso, non un terzo stato da inventare.
 *
 * Sta in un componente suo perché i posti che la mostrano sono tre, la scheda
 * dell'elenco, la ricetta aperta e il modulo della ricetta, e la seconda copia di
 * questa logica si scollerebbe proprio sul ramo che nessuno guarda: quello
 * dell'immagine rotta. Il modulo passa `frameClassName` e `fallback`: la cornice si
 * disegna solo con la foto, e al suo posto si dice che non si carica.
 */
export function RecipeImage({
  url,
  alt,
  className = "",
  frameClassName,
  fallback = null,
}: {
  url: string | null;
  alt: string;
  className?: string;
  /** La cornice intorno alla foto: si disegna solo quando la foto si vede, così una
   * foto che non si carica non lascia un riquadro vuoto (il modulo della ricetta). */
  frameClassName?: string;
  /** Al posto di niente, quando la foto non c'è o non si carica. */
  fallback?: ReactNode;
}) {
  // si ricorda QUALE indirizzo ha fallito, non un sì/no: le schede dell'elenco
  // hanno ognuna la sua chiave React, ma lo schermo della ricetta non è chiavato
  // per id, e passando da una ricetta all'altra senza smontaggio un guasto
  // ereditato nasconderebbe la foto buona della seconda
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (url === null || failedUrl === url) return <>{fallback}</>;

  const img = (
    <img
      src={url}
      alt={alt}
      // duecento schede su un telefono sono duecento immagini
      loading="lazy"
      onError={() => setFailedUrl(url)}
      className={className}
    />
  );
  return frameClassName === undefined ? img : <div className={frameClassName}>{img}</div>;
}
