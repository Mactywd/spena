import { useEffect, useRef } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "react-router-dom";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { Screen } from "../../components/ui/Screen";
import { SectionHeading } from "../../components/ui/SectionHeading";
import { ContextCard } from "../substitutes/IngredientSubstitutes";
import type { ReviewFood } from "./api";
import { chooseFood, nutritionKey } from "./nutrition";
import {
  fetchReviewFoods,
  fetchReviewSubstitutes,
  REVIEW_FOODS_KEY,
  REVIEW_KEY,
  REVIEW_SUBSTITUTES_KEY,
} from "./reviewApi";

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
  const foods = useQuery({ queryKey: REVIEW_FOODS_KEY, queryFn: fetchReviewFoods });
  // arrivando su `#alimenti` la sezione si scorre in vista, una volta che c'è il suo corpo
  const { hash } = useLocation();
  const foodsSection = useRef<HTMLElement>(null);
  const foodsReady = !foods.isPending;
  useEffect(() => {
    if (hash === "#alimenti" && foodsReady) foodsSection.current?.scrollIntoView?.();
  }, [hash, foodsReady]);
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

  let foodsContent;
  if (foods.isPending) {
    foodsContent = <p className="px-1 text-sm text-ink-soft">Carico…</p>;
  } else if (foods.isError) {
    foodsContent = (
      <div className="flex flex-col items-start gap-2 px-1">
        <Alert>Non sono riuscito a leggere gli alimenti da controllare.</Alert>
        <Button busy={foods.isFetching} onClick={() => void foods.refetch()}>
          Riprova a leggerli
        </Button>
      </div>
    );
  } else if (foods.data.length === 0) {
    foodsContent = <p className="px-1 text-sm text-ink-soft">Nessun alimento da controllare.</p>;
  } else {
    foodsContent = (
      <div className="flex flex-col gap-2">
        {foods.data.map((item) => (
          <FoodRow key={item.ingredient_id} item={item} />
        ))}
      </div>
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
      <section id="alimenti" ref={foodsSection}>
        <SectionHeading>Alimenti da controllare</SectionHeading>
        {foodsContent}
      </section>
    </Screen>
  );
}

/** Una scelta CIQUAL dell'AI fuori reparto: «Va bene così» la rimanda come scelta a mano. */
function FoodRow({ item }: { item: ReviewFood }) {
  const queryClient = useQueryClient();
  const confirm = useMutation({
    mutationFn: () => chooseFood(item.ingredient_id, item.food.code),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: REVIEW_KEY });
      void queryClient.invalidateQueries({ queryKey: nutritionKey(item.ingredient_id) });
    },
  });
  return (
    <Card className="flex flex-col items-start gap-2">
      <div>
        <Link
          to={`/anagrafica/ingrediente/${item.ingredient_id}`}
          className="font-medium underline underline-offset-4"
        >
          {item.ingredient_name}
        </Link>
        <p className="text-sm text-ink-soft">{`${item.category} · ${item.food.name_fr}`}</p>
      </div>
      <Button
        variant="secondary"
        busy={confirm.isPending}
        aria-label={`Va bene così: ${item.ingredient_name}`}
        onClick={() => confirm.mutate()}
      >
        Va bene così
      </Button>
      {confirm.isError && <Alert>Non sono riuscito a salvare. Riprova.</Alert>}
    </Card>
  );
}
