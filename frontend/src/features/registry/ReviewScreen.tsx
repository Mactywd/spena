import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { Screen } from "../../components/ui/Screen";
import { SectionHeading } from "../../components/ui/SectionHeading";
import { ContextCard } from "../substitutes/IngredientSubstitutes";
import { fetchReviewSubstitutes, REVIEW_KEY, REVIEW_SUBSTITUTES_KEY } from "./reviewApi";

/** «Da rivedere»: quel che l'AI ha deciso e nessuno ha ancora guardato.
 *
 * Oggi i sostituti, dalla voce più usata (l'ordine lo dà il server). Ogni voce è la scheda
 * della sezione «Sostituti» dell'ingrediente, con «Va bene così» e «Correggi»: salvata, la
 * query si rilegge e la voce esce dall'elenco. Le altre sezioni arrivano sotto, sulla
 * stessa pagina.
 */
export function ReviewScreen() {
  const queryClient = useQueryClient();
  const list = useInfiniteQuery({
    queryKey: REVIEW_SUBSTITUTES_KEY,
    initialPageParam: 0,
    queryFn: ({ pageParam }) => fetchReviewSubstitutes(pageParam),
    // da dove riparte la pagina dopo: quante ne sono arrivate, finché il totale non è
    // raggiunto; una pagina vuota chiude (l'elenco si è accorciato sotto di noi)
    getNextPageParam: (lastPage, allPages) => {
      const loaded = allPages.reduce((sum, page) => sum + page.voices.length, 0);
      return lastPage.voices.length > 0 && loaded < lastPage.total ? loaded : undefined;
    },
  });
  const voices = list.data?.pages.flatMap((page) => page.voices) ?? [];

  function saved() {
    // la voce non è più da rivedere: l'elenco e i conti si rileggono, e la scheda
    // dell'ingrediente e i pannelli delle ricette con loro
    void queryClient.invalidateQueries({ queryKey: REVIEW_KEY });
    void queryClient.invalidateQueries({ queryKey: ["registry", "substitutes"] });
    void queryClient.invalidateQueries({ queryKey: ["substitution"] });
  }

  let content;
  if (list.isPending) {
    content = <p className="px-1 text-sm text-ink-soft">Carico…</p>;
  } else if (list.isError) {
    content = (
      <div className="flex flex-col items-start gap-2 px-1">
        <Alert>Non sono riuscito a leggere le voci da rivedere.</Alert>
        <Button busy={list.isFetching} onClick={() => void list.refetch()}>
          Riprova
        </Button>
      </div>
    );
  } else if (voices.length === 0) {
    content = (
      <p className="px-1 text-sm text-ink-soft">
        Nessun sostituto da rivedere: li hai guardati tutti.
      </p>
    );
  } else {
    content = (
      <>
        {voices.map((voice) => (
          <ContextCard
            key={`${voice.ingredient_id}-${voice.context}`}
            ingredientId={voice.ingredient_id}
            ingredientName={voice.ingredient_name}
            item={voice}
            onSaved={saved}
            titleLink={{
              to: `/anagrafica/ingrediente/${voice.ingredient_id}`,
              label: voice.display_name,
            }}
          />
        ))}
        {list.hasNextPage && (
          <Button busy={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
            Mostra altre voci
          </Button>
        )}
      </>
    );
  }

  return (
    <Screen
      title="Da rivedere"
      subtitle="Quel che l'AI ha deciso e nessuno ha ancora guardato."
      back={{ to: "/anagrafica", label: "Anagrafica" }}
    >
      <section>
        <SectionHeading>Sostituti da rivedere</SectionHeading>
        {content}
      </section>
    </Screen>
  );
}
