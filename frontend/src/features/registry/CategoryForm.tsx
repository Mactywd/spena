import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { buttonClasses } from "../../components/ui/buttonClasses";
import { CategorySelect } from "../../components/CategorySelect";
import { NON_FOOD_CATEGORIES } from "../../domain/categories";
import type { IngredientDetail } from "../../domain/types";
import { patchIngredient, refreshAfterCorrection, registryRefusal } from "./api";
import { queuePath } from "./origin";

/** «Cambia reparto» (spec §6.3). Tutti i reparti, i non alimentari compresi: in
 * anagrafica si corregge anche il detersivo creato in «latticini». Il rifiuto per le
 * ricette le elenca, ciascuna col suo link — è da lì che si toglie l'ingrediente, se
 * davvero non è cibo (spec §7). */
export function CategoryForm({
  ingredient,
  onDone,
}: {
  ingredient: IngredientDetail;
  onDone: () => void;
}) {
  const queryClient = useQueryClient();
  const [category, setCategory] = useState(ingredient.category);
  const save = useMutation({
    mutationFn: (next: string) => patchIngredient(ingredient.id, { category: next }),
    onSuccess: async () => {
      await refreshAfterCorrection(queryClient);
      onDone();
    },
  });
  const refusal = registryRefusal(save.error);
  const voices = ingredient.usage.substitute_voices;
  const losesSubstitutes =
    ingredient.kind === "food" &&
    (NON_FOOD_CATEGORIES as readonly string[]).includes(category) &&
    voices > 0;

  return (
    <Card as="section" className="mt-2 flex flex-col gap-3">
      {/* tutti i reparti, i non alimentari compresi: in anagrafica si corregge anche il
          detersivo creato in «latticini» */}
      <CategorySelect value={category} onChange={setCategory} disabled={save.isPending} />
      {/* in colonna, come nella rinomina: il perché sta attaccato a «Salva il reparto» */}
      <div className="flex flex-col items-start gap-2">
        {/* Decisione di Mattia, 2026-12-14: il passaggio a non alimentare toglie da sé le
            voci dei sostituti, senza un passo di conferma in più. La frase sta dove si
            tocca «Salva il reparto» e «Lascia com'è» annulla. Il numero lo dà il server
            (`usage.substitute_voices`, contato come la cancellazione): qui non si conta. */}
        {losesSubstitutes && (
          <p className="text-sm text-ink-soft">
            {voices === 1
              ? "Salvando, si toglie anche la sua voce dei sostituti: un non alimentare non ne ha."
              : `Salvando, si tolgono anche le sue ${voices} voci dei sostituti: un non alimentare non ne ha.`}
          </p>
        )}
        <Button
          variant="primary"
          busy={save.isPending}
          unavailableReason={
            category === ingredient.category ? "È già il suo reparto: scegline un altro." : undefined
          }
          onClick={() => save.mutate(category)}
        >
          Salva il reparto
        </Button>
        <button type="button" onClick={onDone} className={buttonClasses("ghost")}>
          Lascia com'è
        </button>
      </div>
      {refusal?.code === "non_food_in_recipes" && (
        <div role="alert" className="flex flex-col gap-1 text-sm">
          <p className="text-danger">{refusal.detail}</p>
          {refusal.recipes.length > 0 && (
            <ul>
              {refusal.recipes.map((recipe) => (
                <li key={recipe.id}>
                  <Link
                    to={`/ricette/${recipe.id}`}
                    className="inline-flex min-h-11 items-center font-medium text-brand"
                  >
                    {recipe.title}
                  </Link>
                  {/* eliminata: nel ricettario non si vede più, ma ripristinata tornerebbe
                      con la sua riga — il link porta al dettaglio, che offre «Ripristina» */}
                  {recipe.archived ? (
                    <span className="text-ink-soft"> (eliminata)</span>
                  ) : (
                    recipe.from_meal && <span className="text-ink-soft"> (da un pasto)</span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {refusal.recipe_count > refusal.recipes.length && (
            <p className="text-ink-soft">e altre {refusal.recipe_count - refusal.recipes.length}.</p>
          )}
          {/* Le ricette dell'import in attesa non hanno ancora una pagina da aprire: il
              passo è la decisione che le lega qui. Un link per termine, dritto a lui in
              coda (`?termine=`): un termine deciso da sé non ha alias su questa scheda
              e non sta fra le decisioni recenti, e senza il link non si troverebbe. */}
          {refusal.pending_terms.length > 0 && (
            <>
              <p className="text-ink-soft">Si correggono nella coda, dai termini dell'import:</p>
              <ul>
                {refusal.pending_terms.map((term) => (
                  <li key={term.id}>
                    <Link
                      to={queuePath(term.id)}
                      className="inline-flex min-h-11 items-center font-medium text-brand"
                    >
                      {term.display_name}
                    </Link>
                  </li>
                ))}
              </ul>
              {refusal.pending_term_count > refusal.pending_terms.length && (
                <p className="text-ink-soft">
                  e altri {refusal.pending_term_count - refusal.pending_terms.length}.
                </p>
              )}
            </>
          )}
        </div>
      )}
      {refusal !== null && refusal.code !== "non_food_in_recipes" && <Alert>{refusal.detail}</Alert>}
      {save.isError && refusal === null && (
        <Alert>
          Non sono riuscito a cambiare il reparto. È ancora «{ingredient.category}»: riprova.
        </Alert>
      )}
    </Card>
  );
}
