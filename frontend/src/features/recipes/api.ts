import { ApiError, apiFetch, apiFetchWithHeaders } from "../../api/client";
import type {
  CookResult,
  RecipeBody,
  RecipeDetail,
  RecipeDraft,
  RecipeSource,
  RecipeSummary,
} from "../../domain/types";

/** Quante ricette per pagina. Si manda sempre, così il numero sta in un posto solo e
 * «l'ultima pagina era piena» si confronta con quel che si è chiesto davvero. */
export const RECIPE_PAGE_SIZE = 30;

/** Una pagina del ricettario e quante ricette rispondono in tutto, contate dal server
 * prima del limite (`X-Total-Count`, T3 Consegna 4). `total` è `null` quando il server
 * non lo dice: meglio nessun numero che uno inventato. */
export interface RecipePage {
  recipes: RecipeSummary[];
  total: number | null;
  /** Vero solo quando la piscina dei candidati era piena (ramo con le parole,
   * `X-Total-Count-Lower-Bound: 1`): `total` conta solo quelli guardati, non l'intero
   * ricettario, e l'etichetta dei risultati dice «almeno N ricette» (R-B). */
  totalIsLowerBound: boolean;
}

/** Il totale dell'intestazione, o `null` se manca o non è un intero. */
export function totalFrom(headers: Headers): number | null {
  const raw = headers.get("X-Total-Count");
  if (raw === null || !/^\d+$/.test(raw)) return null;
  return Number(raw);
}

/** Se il totale è solo un minimo: vero solo quando `X-Total-Count-Lower-Bound` vale
 * esattamente `"1"` (R-B). */
export function lowerBoundFrom(headers: Headers): boolean {
  return headers.get("X-Total-Count-Lower-Bound") === "1";
}

/** Da dove parte la pagina dopo, o `undefined` se non ce n'è un'altra.
 *
 * L'offset è quante ricette sono arrivate, doppioni compresi: è il conto che il server
 * usa. Col totale si sa se ne mancano, e una pagina piena che è anche l'ultima non
 * offre più «Mostra altre» su una pagina vuota. Senza totale — un server di prima —
 * vale la regola di prima: una pagina piena fa pensare che ce ne sia un'altra. Una
 * pagina vuota chiude sempre: un totale che non torna non tiene aperto un «Mostra
 * altre» che non porta niente. */
export function nextPageOffset(lastPage: RecipePage, allPages: RecipePage[]): number | undefined {
  if (lastPage.recipes.length === 0) return undefined;
  const loaded = allPages.reduce((count, page) => count + page.recipes.length, 0);
  if (lastPage.total !== null) return loaded < lastPage.total ? loaded : undefined;
  return lastPage.recipes.length === RECIPE_PAGE_SIZE ? loaded : undefined;
}

/** I filtri del ricettario, per nome e non per posizione: con quattro argomenti di
 * cui due stringhe, scambiare «categoria» e «parole cercate» è un difetto che il
 * compilatore non può vedere. */
export async function searchRecipes({
  query = "",
  maxMissing = null,
  category = "",
  ingredientIds = [],
  offset = 0,
}: {
  query?: string;
  /** Quante cose si è disposti a comprare. `null` è «tutte»: non una soglia
   * altissima, ma l'assenza di soglia — il server le distingue, perché una soglia
   * nasconde le ricette oltre, e «tutte» non nasconde niente. */
  maxMissing?: number | null;
  category?: string;
  ingredientIds?: string[];
  /** Da quale ricetta ripartire: «Mostra altre» (R4). */
  offset?: number;
} = {}): Promise<RecipePage> {
  const params = new URLSearchParams();
  if (query.trim()) params.set("q", query.trim());
  // `!== null` e non la verità: `0` è la soglia più stretta, non la sua assenza
  if (maxMissing !== null) params.set("max_missing", String(maxMissing));
  if (category) params.set("category", category);
  // `append` e non `set`: il parametro si ripete, una volta per ingrediente, e il
  // backend li vuole tutti e due. Con `set` sopravviverebbe solo l'ultimo, e
  // l'elenco a video sarebbe più largo di quanto il filtro dichiara.
  for (const id of ingredientIds) params.append("ingredient_id", id);
  params.set("limit", String(RECIPE_PAGE_SIZE));
  if (offset > 0) params.set("offset", String(offset));
  const { data, headers } = await apiFetchWithHeaders<RecipeSummary[]>(
    `/recipes/search?${params.toString()}`
  );
  return { recipes: data, total: totalFrom(headers), totalIsLowerBound: lowerBoundFrom(headers) };
}

export function fetchCategories() {
  return apiFetch<string[]>("/recipes/categories");
}

/** Se la ricerca del ricettario è ibrida o solo testuale, in questo momento. Il
 * backend la dichiara in una rotta sua (spec §11: «il modello di embedding non
 * caricato → la ricerca degrada a sola ricerca testuale, con avviso discreto»), e
 * non manda nessun testo da mostrare: la frase è nostra. */
export function fetchSearchMode() {
  return apiFetch<{ semantic: boolean }>("/recipes/search-mode");
}

/** Come si chiede la ricetta: per porzioni, o da una dose fissata su una riga (R2,
 * secondo modo). Un modo alla volta: il server rifiuta i due insieme. `amount` va col
 * punto. */
export type RecipeScale = { servings: number } | { anchor: string; amount: string };

export function fetchRecipe(id: string, scale?: RecipeScale) {
  let query = "";
  if (scale !== undefined && "servings" in scale) {
    query = `?servings=${scale.servings}`;
  } else if (scale !== undefined) {
    query = `?anchor=${encodeURIComponent(scale.anchor)}&amount=${encodeURIComponent(scale.amount)}`;
  }
  return apiFetch<RecipeDetail>(`/recipes/${id}${query}`);
}

/** Una ricetta nuova. `derived_from_id` solo per una variante (R8): la ricetta da cui
 * nasce, che il salvataggio non tocca. */
export function createRecipe(
  body: RecipeBody & {
    source: RecipeSource;
    source_ref: string | null;
    derived_from_id?: string;
    /** La ricetta nasce fuori dal ricettario, legata a questo pasto. */
    meal_id?: string | null;
  }
) {
  return apiFetch<RecipeDetail>("/recipes", { method: "POST", body: JSON.stringify(body) });
}

/** La ricetta intera, righe comprese (R10). La provenienza non si manda: non si cambia. */
export function updateRecipe(id: string, body: RecipeBody, expectedVersion?: string) {
  return apiFetch<RecipeDetail>(`/recipes/${id}`, {
    method: "PUT",
    // senza versione la PUT scrive comunque («Salva comunque la mia»): è il server a
    // confrontare, il modulo non decide
    body: JSON.stringify(expectedVersion ? { ...body, expected_version: expectedVersion } : body),
  });
}

/** Elimina (`true`) o ripristina (`false`): non c'è una `DELETE`, come in dispensa. */
export function setRecipeArchived(id: string, archived: boolean) {
  return apiFetch<RecipeDetail>(`/recipes/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ archived }),
  });
}

/** Fa entrare (`true`) o uscire (`false`) dal ricettario la ricetta di un pasto. */
export function setRecipeInBook(id: string, inBook: boolean) {
  return apiFetch<RecipeDetail>(`/recipes/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ in_book: inBook }),
  });
}

// Propone una ricetta, non la salva: il salvataggio passa da createRecipe come
// per ogni altra fonte, una volta che l'utente ha visto e corretto la bozza.
export function draftRecipe(prompt: string) {
  return apiFetch<RecipeDraft>("/recipes/ai-draft", {
    method: "POST",
    body: JSON.stringify({ prompt }),
  });
}

/** Propone una variante della ricetta `id` (R8): non salva, e non tocca l'originale. La
 * variante si salva con `createRecipe` e `derived_from_id`, come ogni ricetta nuova. */
export function draftVariant(id: string, prompt: string) {
  return apiFetch<RecipeDraft>(`/recipes/${id}/ai-variant`, {
    method: "POST",
    body: JSON.stringify({ prompt }),
  });
}

export function cookRecipe(
  id: string,
  body: {
    servings?: number;
    // R2, secondo modo: la dose fissata, al posto di `servings`
    anchor?: string;
    amount?: string;
    transitions: { pantry_item_id: string; to_status: string; restock: boolean }[];
  }
) {
  return apiFetch<CookResult>(`/recipes/${id}/cook`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/** Il 409 della PUT della modifica: la ricetta è cambiata dopo che il modulo l'ha letta. */
export function isRecipeChanged(error: unknown): error is ApiError {
  return (
    error instanceof ApiError &&
    error.status === 409 &&
    (error.body as { code?: unknown } | null)?.code === "recipe_changed"
  );
}

/** Il 409 della PUT della modifica: la ricetta è stata eliminata dopo che il modulo l'ha letta. */
export function isRecipeArchived(error: unknown): error is ApiError {
  return (
    error instanceof ApiError &&
    error.status === 409 &&
    (error.body as { code?: unknown } | null)?.code === "recipe_archived"
  );
}
