import type { QueryClient } from "@tanstack/react-query";
import { ApiError, apiFetch } from "../../api/client";
import type { ContextSubstitution } from "../substitutes/types";
import type {
  AliasMoved,
  IngredientDetail,
  MergeCounts,
  ProductDetail,
  RegistryRefusal,
} from "../../domain/types";

export function fetchIngredientDetail(id: string) {
  return apiFetch<IngredientDetail>(`/ingredients/${id}`);
}

/** `name` rinomina (nome e nome a video insieme), `category` cambia reparto, `emoji`
 * cambia la figura in Dispensa (S12): `null` è «Nessuna», l'icona del reparto. */
export function patchIngredient(
  id: string,
  body: { name?: string; category?: string; emoji?: string | null }
) {
  return apiFetch<IngredientDetail>(`/ingredients/${id}`, {
    method: "PATCH",
    body: JSON.stringify(body),
  });
}

/** Con `dryRun` è l'anteprima: la stessa fusione, annullata dal server (spec §5.1). */
export function mergeIngredient(id: string, into: string, dryRun: boolean) {
  return apiFetch<MergeCounts>(`/ingredients/${id}/merge`, {
    method: "POST",
    body: JSON.stringify({ into, dry_run: dryRun }),
  });
}

export function moveAlias(ingredientId: string, aliasId: string, targetId: string) {
  return apiFetch<AliasMoved>(`/ingredients/${ingredientId}/aliases/${aliasId}`, {
    method: "PATCH",
    body: JSON.stringify({ ingredient_id: targetId }),
  });
}

export function deleteAlias(ingredientId: string, aliasId: string) {
  return apiFetch<null>(`/ingredients/${ingredientId}/aliases/${aliasId}`, { method: "DELETE" });
}

/** Il rifiuto dell'anagrafica dentro un errore, o `null` se l'errore è un altro.
 *
 * È il `code` a dire che è un rifiuto: un 409 senza `code` (il termine già in coda, per
 * dire) resta un errore qualsiasi, e lo schermo lo tratta come tale. */
export function registryRefusal(error: unknown): RegistryRefusal | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  const body = error.body as { code?: unknown } | null;
  return body !== null && typeof body.code === "string" ? (body as RegistryRefusal) : null;
}

// Quel che una correzione dell'anagrafica può cambiare a video: la scheda stessa, le
// ricerche, la dispensa, la lista, il ricettario e il dettaglio di una ricetta, e le
// decisioni della coda (una fusione le ridecide sul vincitore).
const TOUCHED = [
  "registry", "ingredients", "products", "pantry", "shopping-list", "recipes", "recipe",
  "import-terms",
] as const;

/** Dopo una correzione, tutto quel che potrebbe mostrarla è vecchio.
 *
 * Con `refetch = false` si segna vecchio senza rileggere: serve a chi sta per lasciare
 * la schermata (una fusione, un'eliminazione), perché rileggere subito vorrebbe dire
 * chiedere al server una scheda che non esiste più. La schermata dopo rilegge da sé.
 *
 * `excludeQueryKey`, se dato, lascia fuori le query la cui chiave comincia così: serve a
 * chi rilegge dopo un guasto della fusione vera senza rilanciare anche l'anteprima della
 * fusione, che è già un'intera fusione (fino a 130s) e non è lei ad essere fallita
 * (Task 17, fix round 2). */
/** Il corpo della PATCH del prodotto. `brand: null` toglie la marca, `barcode: null`
 * toglie il codice: il server legge i campi presenti, non quelli valorizzati. */
export type ProductPatchBody = {
  name?: string;
  brand?: string | null;
  ingredient_id?: string;
  barcode?: string | null;
  /** prende il codice al prodotto che l'ha già: l'uscita di `barcode_taken` */
  take_barcode?: boolean;
  /** usa il codice anche se la cifra di controllo non torna: l'uscita di `bad_checksum` */
  accept_bad_checksum?: boolean;
};

export function fetchProductDetail(id: string) {
  return apiFetch<ProductDetail>(`/products/${id}`);
}

export function patchProduct(id: string, body: ProductPatchBody) {
  return apiFetch<ProductDetail>(`/products/${id}`, { method: "PATCH", body: JSON.stringify(body) });
}

export function deleteProduct(id: string) {
  return apiFetch<{ loose_pantry_items: number }>(`/products/${id}`, { method: "DELETE" });
}

export function refreshAfterCorrection(
  client: QueryClient,
  refetch = true,
  excludeQueryKey?: readonly unknown[]
) {
  const isExcluded = (key: readonly unknown[]) =>
    excludeQueryKey !== undefined && excludeQueryKey.every((part, i) => key[i] === part);
  return Promise.all(
    TOUCHED.map((key) =>
      client.invalidateQueries({
        queryKey: [key],
        refetchType: refetch ? "active" : "none",
        predicate: (query) => !isExcluded(query.queryKey),
      })
    )
  );
}

/** Le letture della revisione: quel che l'AI ha deciso e nessuno ha ancora guardato. */
export interface ReviewCounts {
  substitutes: number;
  foods: number;
}

/** Una voce generale dell'AI da rivedere: i campi di `ContextSubstitution`, più di chi è. */
export interface ReviewVoice extends ContextSubstitution {
  ingredient_id: string;
  ingredient_name: string;
  display_name: string;
}

export interface ReviewSubstitutes {
  /** Tutte le voci da rivedere, non solo quelle arrivate. */
  total: number;
  voices: ReviewVoice[];
}

/** Una scelta CIQUAL dell'AI fuori dal reparto dell'ingrediente: da controllare. */
export interface ReviewFood {
  ingredient_id: string;
  ingredient_name: string;
  category: string;
  food: { code: string; name_fr: string; group_fr: string | null };
}
