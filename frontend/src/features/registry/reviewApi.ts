import { apiFetch } from "../../api/client";
import type { ReviewCounts, ReviewFood, ReviewSubstitutes } from "./api";

/** La radice delle chiavi della revisione: un «Va bene così» o un «Correggi» la invalida
 * tutta, conti compresi. */
export const REVIEW_KEY = ["registry", "review"] as const;
export const REVIEW_COUNTS_KEY = [...REVIEW_KEY, "counts"] as const;
export const REVIEW_FOODS_KEY = [...REVIEW_KEY, "foods"] as const;
export const REVIEW_SUBSTITUTES_KEY = [...REVIEW_KEY, "substitutes"] as const;

/** Quante voci per volta: il tetto della rotta. */
export const REVIEW_PAGE_SIZE = 50;

export function fetchReviewCounts() {
  return apiFetch<ReviewCounts>("/review/counts");
}

export function fetchReviewSubstitutes(offset: number) {
  return apiFetch<ReviewSubstitutes>(
    `/review/substitutes?limit=${REVIEW_PAGE_SIZE}&offset=${offset}`
  );
}

/** L'elenco intero: sono decine, non migliaia. */
export function fetchReviewFoods() {
  return apiFetch<ReviewFood[]>("/review/foods");
}
