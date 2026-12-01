import { useId, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Navigate, useLocation, useNavigate, useParams } from "react-router-dom";
import { createRecipe, draftVariant } from "../recipes/api";
import { aiNoticeOf } from "../../api/aiNotice";
import { Alert } from "../../components/ui/Alert";
import { Button } from "../../components/ui/Button";
import { IconSparkles } from "../../components/ui/icons";
import { Screen } from "../../components/ui/Screen";
import { useNotice } from "../../components/ui/noticeContext";
import { RecipeForm } from "../recipe-form/RecipeForm";
import { EMPTY_FORM, applyDraft } from "../recipe-form/formModel";
import { sourceRef } from "../ai-draft/sourceRef";
import { readVariantState, type VariantState } from "./variantState";

function VariantForm({ recipeId, state }: { recipeId: string; state: VariantState }) {
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const notice = useNotice();
  const fieldId = useId();
  // quel che si sta scrivendo; la richiesta dell'ultima proposta arrivata sta in `state`
  const [request, setRequest] = useState(state.prompt);
  // Una volta sola, dalla proposta: la categoria parte da quella dell'originale (la
  // proposta non ne ha, e una variante della torta resta un dolce), il resto da
  // `applyDraft` come nella bozza AI.
  const [values, setValues] = useState(() =>
    applyDraft(
      { ...EMPTY_FORM, category: state.originCategory, imageUrl: state.originImageUrl },
      state.draft
    )
  );

  // Una proposta nuova riparte dall'originale (non dal modulo) e, come in «Scrivi una
  // ricetta», `applyDraft` sostituisce le righe dell'AI e tiene quelle aggiunte a mano.
  // Se non arriva il modulo non si tocca: `mutate` lo cambia solo in `onSuccess`.
  const propose = useMutation({
    mutationFn: (text: string) => draftVariant(recipeId, text),
  });

  function proposeAgain() {
    const text = request.trim();
    propose.mutate(text, {
      onSuccess: (draft) => {
        setValues((prev) => applyDraft(prev, draft));
        // la cronologia segue, così un ricaricamento riparte dalla proposta nuova;
        // la stessa rotta e lo stesso elemento: `VariantForm` non si rimonta
        const next: VariantState = { ...state, prompt: text, draft };
        navigate(location.pathname, { replace: true, state: next });
      },
    });
  }

  return (
    <Screen
      title="Nuova variante"
      subtitle={`Variante di «${state.originTitle}»`}
      back={{ to: `/ricette/${recipeId}`, label: "Ricetta" }}
    >
      <p className="pb-3 text-sm break-words text-ink-soft">
        {`Hai chiesto: «${state.prompt}». Correggi quel che serve: salvando nasce una ricetta nuova, e l'originale resta com'è.`}
      </p>
      <div className="flex flex-col gap-2 pb-4">
        <label htmlFor={fieldId} className="text-sm text-ink-soft">
          Cosa vuoi cambiare?
        </label>
        <textarea
          id={fieldId}
          value={request}
          onChange={(e) => setRequest(e.target.value)}
          rows={3}
          // il limite di `DraftRequest` nel backend: oltre, il server risponderebbe 422
          maxLength={1000}
          placeholder="Sostituisci lo zucchero con il dolcificante"
        />
        <p className="text-xs text-ink-soft">
          {`La nuova proposta riparte da «${state.originTitle}» e prende il posto di quella qui sotto; le righe che hai aggiunto tu restano.`}
        </p>
        <Button
          variant="secondary"
          shape="block"
          icon={IconSparkles}
          busy={propose.isPending}
          unavailableReason={
            request.trim().length < 3 ? "Scrivi cosa cambiare: bastano tre lettere." : undefined
          }
          onClick={proposeAgain}
        >
          {propose.isPending ? "Propongo…" : "Proponi di nuovo"}
        </Button>
        {propose.isError && (
          <Alert tone="degraded">
            {aiNoticeOf(propose.error) !== null
              ? `${aiNoticeOf(propose.error)} Il modulo qui sotto resta com'è.`
              : "L'AI non ha risposto: il modulo qui sotto resta com'è. Riprova fra poco."}
          </Alert>
        )}
      </div>
      <RecipeForm
        values={values}
        onChange={setValues}
        // tempi e `remove_image` li porta il corpo del modulo; la foto, se non si toglie,
        // la copia il server dall'originale (`derived_from_id`)
        save={(body) =>
          createRecipe({
            ...body,
            source: "ai",
            source_ref: sourceRef(state.prompt),
            derived_from_id: recipeId,
          })
        }
        onSaved={(saved) => {
          void queryClient.invalidateQueries({ queryKey: ["recipes"] });
          // «Salvata.» dall'avviso unico, prima di lasciare il modulo: `NoticeProvider`
          // sta sopra il router, e l'avviso resta passando al dettaglio
          notice({ text: "Salvata." });
          // `replace`: il dettaglio della variante prende il posto del modulo, e indietro
          // si torna all'originale, non a un modulo già salvato
          navigate(`/ricette/${saved.id}`, { replace: true });
        }}
        submitLabel="Salva la variante"
      />
    </Screen>
  );
}

/** `/ricette/:id/variante`: il modulo di una variante (R8), compilato dalla proposta che il
 * pannello del dettaglio ha messo nella cronologia. Salvando nasce una ricetta nuova col
 * legame all'originale (`derived_from_id`); l'originale non si tocca. Senza proposta — un
 * indirizzo scritto a mano — si torna all'originale, dove c'è il tasto: mai un vicolo
 * cieco. */
export function RecipeVariantScreen() {
  const { id = "" } = useParams();
  const location = useLocation();
  const state = readVariantState(location.state);
  if (state === null) return <Navigate to={`/ricette/${id}`} replace />;
  return <VariantForm recipeId={id} state={state} />;
}
