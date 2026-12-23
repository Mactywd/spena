import { useRef, useState, type Dispatch, type SetStateAction } from "react";
import { flushSync } from "react-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { isRecipeArchived, isRecipeChanged } from "../recipes/api";
import { ApiError } from "../../api/client";
import { CategorySelect } from "../../components/CategorySelect";
import { IngredientPicker } from "../../components/IngredientPicker";
import { Button } from "../../components/ui/Button";
import { Checkbox } from "../../components/ui/Checkbox";
import { CostPicker } from "../../components/ui/CostPicker";
import { IconPlus, IconX } from "../../components/ui/icons";
import { RecipeImage } from "../recipes/RecipeImage";
import { SectionHeading } from "../../components/ui/SectionHeading";
import type { Ingredient, IngredientRole, RecipeBody, RecipeDetail } from "../../domain/types";
import { capitalizeFirst } from "../../lib/text";
import { CategoryField } from "./CategoryField";
import { NonFoodNameNotice } from "./NonFoodNameNotice";
import { NON_FOOD_NAME_PROBLEM, useNonFoodName } from "./useNonFoodName";
import { NewIngredientFields } from "../stocking/NewIngredientFields";
import {
  addNewLine,
  attachIngredient,
  QUANTITY_MAX,
  NOTE_MAX,
  TITLE_MAX,
  matchNote,
  recipeBody,
  savableLines,
  showsMatch,
  validationProblem,
  type FormLine,
  type RecipeFormValues,
} from "./formModel";

const ROLE_LABELS: Record<IngredientRole, string> = {
  primary: "principale",
  secondary: "secondario",
};

/** Cosa dire accanto al pulsante quando il salvataggio non va.
 *
 * Un rifiuto 4xx con una frase — il `detail` stringa che le rotte delle ricette scrivono
 * apposta: il non alimentare, la categoria sconosciuta, la riga doppia, l'ingrediente
 * sparito, la ricetta eliminata nel frattempo — si mostra com'è: dice già il passo dopo.
 * Un 422 di validazione di FastAPI porta invece un elenco di oggetti, che non è una
 * frase: lì resta il testo generico, e non dice «riprova», perché rimandare gli stessi
 * byte darà lo stesso esito. Un 5xx o una rete caduta non hanno niente di utile da dire:
 * «riprova», che lì è vero. */
function saveProblem(error: unknown): string {
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
    const detail = (error.body as { detail?: unknown } | null)?.detail;
    if (typeof detail === "string") return detail;
    return "Il server ha rifiutato la ricetta: qualcosa nei campi qui sopra non va. Correggilo — rimandarla identica darà lo stesso esito.";
  }
  return "Non sono riuscito a salvare la ricetta. Niente è andato perso: riprova.";
}

function LineRow({
  line,
  onUpdate,
  onRemove,
}: {
  line: FormLine;
  onUpdate: (change: Partial<FormLine>) => void;
  onRemove: () => void;
}) {
  // la stessa condizione di `savableLines`: una riga entra nel salvataggio se è
  // agganciata o se porta nome e categoria con cui crearla, ed è lì che ha dose e ruolo
  const savableShape = line.ingredientId !== null || line.proposedCategory !== null;
  // vero dopo «Aggiungi una nota»: il campo nasce col fuoco, perché è lì che si scrive.
  // Una nota che c'era già si apre senza rubare il fuoco a nessuno
  const [focusNote, setFocusNote] = useState(false);
  return (
    <li className="flex flex-col gap-2 py-2 text-sm">
      {/* Prima riga: [la casella, solo se l'aggancio è incerto] + il nome + la ✕. Il nome
          prende lo spazio che resta e va a capo fra le parole; la ✕ non si stringe mai.
          La nota dell'aggancio sta sotto, su una riga sua: accanto al nome, in una riga
          `justify-between` che non si stringeva, allargava la pagina a 562px con un nome
          di 60 caratteri (e2e/ai-draft.spec.ts). */}
      <div className="flex items-center gap-2">
        <label className="flex min-h-11 min-w-0 flex-1 items-center gap-1">
          {/* La casella c'è solo dove l'AI ha un'ipotesi da confermare: lì vuol dire
              «è questo», non «tienila». Le righe si tolgono con la ✕ (R10 §6.2). Il
              bersaglio è il quadrato da 44 px di `Checkbox` (dal giro: «le caselle sono
              da 20×20») */}
          {line.uncertain && (
            <Checkbox
              aria-label={`Includi ${line.label}`}
              checked={line.included}
              onChange={() => onUpdate({ included: !line.included })}
            />
          )}
          {/* la maiuscola solo a video (spec T3 §4.7): il nome mandato resta quello
              scritto, e i nomi accessibili di questa riga lo mettono in mezzo a una frase
              («Togli pasta», «Quantità per pasta»), dove resta com'è */}
          <span className="min-w-0 flex-1 break-words">{capitalizeFirst(line.label)}</span>
        </label>
        {/* la ✕ di casa (`Button` di sola icona, 44 px), come in Lista e in Dispensa; il
            nome accessibile nomina la riga: su dodici righe «Togli» da solo non dice quale */}
        <Button variant="ghost" icon={IconX} label={`Togli ${line.label}`} onClick={onRemove} />
      </div>

      {showsMatch(line) && (
        <p
          className={`text-xs ${
            line.ingredientId === null || line.uncertain ? "italic text-low" : "text-brand"
          }`}
        >
          {matchNote(line)}
        </p>
      )}

      {/* perché la casella parte vuota: senza questa frase "da confermare" sembra un
          avviso, non una cosa da fare */}
      {line.uncertain && (
        <p className="text-xs text-low">
          Parte escluso, perché l'aggancio è solo un'ipotesi: spunta la casella se è quello
          giusto.
        </p>
      )}

      {line.ingredientId === null && line.proposedCategory !== null && (
        <div className="flex flex-col gap-1">
          {/* Quel che il server fa davvero (`_resolve_lines`): cerca il nome in anagrafica, e
              se lo trova collega quello — il reparto scelto qui allora non conta —; se no lo
              crea in questo reparto. «Non è in anagrafica: lo creo io» era falso per un nome
              che c'era già, offerto da «Aggiungi «…»» anche accanto ai suggerimenti */}
          <p className="text-xs text-ink-soft">
            Salvando lo cerco in anagrafica; se non c'è, lo creo in questo reparto.
          </p>
          {/* solo i reparti del cibo: una ricetta non può nominare un non alimentare, e
              `write_recipe_ingredients` rifiuterebbe il salvataggio */}
          <CategorySelect
            value={line.proposedCategory}
            onChange={(category) => onUpdate({ proposedCategory: category })}
            foodOnly
            accessibleLabel={`Reparto per «${line.label}»`}
          />
        </div>
      )}

      {savableShape && (
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex-1 text-xs text-ink-soft">
            Quantità
            <input
              aria-label={`Quantità per ${line.label}`}
              data-line-key={line.key}
              value={line.quantityText}
              onChange={(e) => onUpdate({ quantityText: e.target.value })}
              maxLength={QUANTITY_MAX}
              placeholder="q.b."
              className="mt-1.5 text-ink"
            />
          </label>
          {/* su ogni riga, anche su quelle proposte dall'AI: è il ruolo che decide se
              la ricetta è cucinabile (giro di T3) */}
          <div className="flex gap-1" role="group" aria-label={`Ruolo di ${line.label}`}>
            {(["primary", "secondary"] as IngredientRole[]).map((role) => (
              // `Button` con `aria-pressed`: quello scelto è il primario, l'altro il
              // secondario col suo anello — un `bg-page` sul fondo della pagina era
              // un'etichetta, non un bottone da toccare (dal giro)
              <Button
                key={role}
                variant={line.role === role ? "primary" : "secondary"}
                aria-pressed={line.role === role}
                onClick={() => onUpdate({ role })}
              >
                {ROLE_LABELS[role]}
              </Button>
            ))}
          </div>
        </div>
      )}

      {/* La nota della riga (piano 20): «da grattugiare», «a temperatura ambiente». Si
          corregge qui, e si toglie svuotando il campo (vuota si salva `null`). Il campo
          c'è solo dove la nota c'è: dodici campi vuoti su dodici righe allungherebbero il
          modulo di un telefono intero, e una nota è l'eccezione — le altre righe hanno
          «Aggiungi una nota», che apre il campo col fuoco. Svuotato resta aperto fino al
          salvataggio: chiuderlo mentre lo si cancella porterebbe via il fuoco. Solo dove la
          riga parte salvando, come la dose */}
      {savableShape &&
        (line.note === null ? (
          <Button
            variant="ghost"
            icon={IconPlus}
            accessibleName={`Aggiungi una nota: ${line.label}`}
            onClick={() => {
              setFocusNote(true);
              onUpdate({ note: "" });
            }}
            className="self-start"
          >
            Aggiungi una nota
          </Button>
        ) : (
          <label className="text-xs text-ink-soft">
            Nota
            <input
              aria-label={`Nota per ${line.label}`}
              value={line.note}
              onChange={(e) => onUpdate({ note: e.target.value })}
              maxLength={NOTE_MAX}
              autoFocus={focusNote}
              placeholder="«da grattugiare», «a temperatura ambiente»"
              className="mt-1.5 text-ink"
            />
          </label>
        ))}
    </li>
  );
}

/** Il modulo di una ricetta, per scriverla e per modificarla (R10 §6.2).
 *
 * Controllato: i valori li tiene chi lo usa. «Scrivi una ricetta» ci versa dentro la
 * bozza dell'AI senza perdere le righe scelte a mano; la modifica lo riempie una volta
 * dalla ricetta salvata. Il salvataggio è la funzione che riceve — `POST` o `PUT` — e
 * il modulo ne mostra l'esito accanto al pulsante.
 */
export function RecipeForm({
  values,
  onChange,
  save,
  onSaved,
  submitLabel,
}: {
  values: RecipeFormValues;
  onChange: Dispatch<SetStateAction<RecipeFormValues>>;
  save: (body: RecipeBody) => Promise<RecipeDetail>;
  onSaved: (recipe: RecipeDetail) => void;
  submitLabel: string;
}) {
  const queryClient = useQueryClient();
  const savable = savableLines(values.lines);
  const problem = validationProblem(values);
  // R12: il nome che il selettore ha consegnato con «Aggiungi «…»», mentre il passo
  // «Come si chiama in generale?» è aperto; `null` a passo chiuso
  const [creating, setCreating] = useState<string | null>(null);
  // il nome che si sta scrivendo nel passo di R12, e se salvando porterebbe a un non
  // alimentare dell'anagrafica: lo dice il server, con la regola del salvataggio (piano 20)
  const [newName, setNewName] = useState("");
  const nonFoodName = useNonFoodName(creating === null ? null : newName);
  const pickerRef = useRef<HTMLDivElement>(null);
  const linesRef = useRef<HTMLUListElement>(null);
  const submit = useMutation({
    mutationFn: () => save(recipeBody(values)),
    onSuccess: onSaved,
    onError: (error) => {
      // Un 422 può voler dire che la categoria scelta non c'è più (l'ultima ricetta che
      // la portava è stata eliminata nel frattempo): l'elenco si rilegge alla prossima
      // apertura, invece di riproporre la stessa voce sparita.
      if (error instanceof ApiError && error.status === 422)
        void queryClient.invalidateQueries({ queryKey: ["recipe-categories"] });
    },
  });

  function set(change: Partial<RecipeFormValues>) {
    onChange((prev) => ({ ...prev, ...change }));
  }

  function updateLine(key: string, change: Partial<FormLine>) {
    onChange((prev) => ({
      ...prev,
      lines: prev.lines.map((line) => (line.key === key ? { ...line, ...change } : line)),
    }));
  }

  function removeLine(key: string) {
    onChange((prev) => ({ ...prev, lines: prev.lines.filter((line) => line.key !== key) }));
  }

  // la regola delle righe doppie sta in `attachIngredient` (formModel.ts): una riga che
  // c'è già si include, una senza aggancio con lo stesso nome si aggancia
  function attach(ingredient: Ingredient) {
    onChange((prev) => ({ ...prev, lines: attachIngredient(prev.lines, ingredient) }));
  }

  function addNew(fields: { name: string; category: string }) {
    const added = addNewLine(values.lines, fields.name, fields.category);
    // `flushSync`: la riga deve essere in pagina prima di darle il fuoco, e il passo
    // che l'aveva sparisce nello stesso momento — senza, il fuoco cadrebbe sul `body`
    flushSync(() => {
      onChange({ ...values, lines: added.lines });
      setCreating(null);
    });
    linesRef.current
      ?.querySelectorAll<HTMLInputElement>("input[data-line-key]")
      .forEach((input) => {
        if (input.dataset.lineKey === added.key) input.focus();
      });
  }

  function startNew(name: string) {
    setCreating(name);
    // il passo parte col nome dato da «Aggiungi «…»»: la domanda parte da lì
    setNewName(name);
  }

  function cancelNew() {
    setCreating(null);
    // il passo sparisce col suo «Annulla»: il fuoco torna al campo da cui si era partiti
    pickerRef.current?.querySelector<HTMLInputElement>("input")?.focus();
  }

  return (
    <div className="flex flex-col gap-3">
      <label className="text-sm">
        Titolo
        <input
          value={values.title}
          onChange={(e) => set({ title: e.target.value })}
          maxLength={TITLE_MAX}
          className="mt-1.5"
        />
      </label>

      <label className="text-sm">
        Descrizione
        <textarea
          value={values.description}
          onChange={(e) => set({ description: e.target.value })}
          rows={2}
          placeholder="Facoltativa: una riga che la presenta"
          className="mt-1.5"
        />
      </label>

      <CategoryField value={values.category} onChange={(category) => set({ category })} />

      <label className="text-sm">
        Porzioni
        <input
          aria-label="Porzioni"
          value={values.servingsText}
          onChange={(e) => set({ servingsText: e.target.value })}
          inputMode="numeric"
          placeholder="Lascia vuoto se non lo sai"
          className="mt-1.5"
        />
      </label>

      <div className="flex gap-3">
        <label className="min-w-0 flex-1 text-sm">
          Preparazione, in minuti
          <input
            value={values.prepMinutesText}
            onChange={(e) => set({ prepMinutesText: e.target.value })}
            inputMode="numeric"
            className="mt-1.5"
          />
        </label>
        <label className="min-w-0 flex-1 text-sm">
          Cottura, in minuti
          <input
            value={values.cookMinutesText}
            onChange={(e) => set({ cookMinutesText: e.target.value })}
            inputMode="numeric"
            className="mt-1.5"
          />
        </label>
      </div>

      {values.imageUrl !== null && (
        <div className="flex items-center gap-3 text-sm">
          {!values.removeImage && (
            <RecipeImage
              url={values.imageUrl}
              alt="La foto della ricetta"
              frameClassName="relative size-16 shrink-0 overflow-hidden rounded-card bg-card ring-1 ring-line ring-inset"
              className="absolute inset-0 size-full object-cover"
              fallback={<span className="min-w-0 flex-1 text-ink-soft">La foto non si carica.</span>}
            />
          )}
          {values.removeImage ? (
            <>
              <span className="min-w-0 flex-1 text-ink-soft">La foto si toglie salvando.</span>
              <Button variant="secondary" onClick={() => set({ removeImage: false })}>
                Tienila
              </Button>
            </>
          ) : (
            <Button variant="secondary" onClick={() => set({ removeImage: true })}>
              Togli la foto
            </Button>
          )}
        </div>
      )}

      <div className="text-sm">
        Costo
        <div className="flex items-center gap-2">
          <CostPicker value={values.cost} onChange={(cost) => set({ cost })} />
          {values.cost === null && <span className="text-ink-faint">non indicato</span>}
        </div>
      </div>

      <div>
        {/* la stessa intestazione delle sezioni del resto dell'app (dal giro: «INGREDIENTI»
            nella bozza non era un `SectionHeading`) */}
        <SectionHeading>Ingredienti</SectionHeading>
        <ul ref={linesRef} className="divide-y divide-line">
          {values.lines.map((line) => (
            <LineRow
              key={line.key}
              line={line}
              onUpdate={(change) => updateLine(line.key, change)}
              onRemove={() => removeLine(line.key)}
            />
          ))}
        </ul>

        <div ref={pickerRef}>
          <IngredientPicker
            label="Aggiungi un ingrediente"
            failureNote="Puoi salvare la ricetta comunque, anche senza ingredienti agganciati."
            kind="food"
            onPick={attach}
            // R12: «Aggiungi «…»» appena la ricerca ha risposto, anche se trova qualcosa —
            // la scelta di «Sistema la spesa» (S6): «zucch» pesca «Zucchero», e la porta
            // per «zucchine» non deve sparire dietro di lui
            createWhen="always"
            onCreate={startNew}
          />
        </div>

        {/* Il passo di R12: il nome generico e il reparto, solo del cibo. L'ingrediente
            non nasce qui: nasce salvando la ricetta (`_resolve_lines`), per questo il
            pulsante dice «Aggiungi alla ricetta» e non «Crea l'ingrediente». `key`: un
            secondo «Aggiungi «…»» riparte dal suo nome. Un nome che salvando porterebbe a un non
            alimentare lo dice qui, mentre lo si scrive (piano 20), invece del 422 al salvataggio. */}
        {creating !== null && (
          <div className="mt-2 rounded-card bg-card p-3 ring-1 ring-line ring-inset">
            <NewIngredientFields
              key={creating}
              initialName={creating}
              busy={false}
              foodOnly
              submitLabel="Aggiungi alla ricetta"
              onSubmit={addNew}
              onCancel={cancelNew}
              onNameChange={setNewName}
              nameNotice={nonFoodName && <NonFoodNameNotice ingredient={nonFoodName} />}
              nameProblem={nonFoodName ? NON_FOOD_NAME_PROBLEM : undefined}
            />
          </div>
        )}
      </div>

      <label className="text-sm">
        Procedimento
        <textarea
          value={values.instructions}
          onChange={(e) => set({ instructions: e.target.value })}
          rows={8}
          className="mt-1.5"
        />
      </label>

      {/* una ricetta senza agganci si salva — è comunque la ricetta che l'utente
          voleva — ma va detto cosa ci rimette, prima del salvataggio e non dopo */}
      {savable.length === 0 && (
        <p role="status" className="text-sm text-low">
          Nessun ingrediente agganciato: la ricetta si salva comunque, ma il ricettario non
          potrà dire se puoi cucinarla.
        </p>
      )}

      {/* «Salva» è il solo primario della vista (spec T3 §4.7). Non pronto, dice perché
          sotto di sé (`unavailableReason`: un pulsante spento e muto è un vicolo cieco
          quanto un errore senza spiegazione, dal giro); in volo è `busy`. Tutti e due con
          `aria-disabled`, così il fuoco resta qui */}
      <Button
        variant="primary"
        shape="block"
        onClick={() => submit.mutate()}
        busy={submit.isPending}
        unavailableReason={problem ?? undefined}
      >
        {submit.isPending ? "Salvo…" : submitLabel}
      </Button>

      {/* l'errore sta accanto al pulsante che ha fallito: tutti i campi restano qui,
          pronti per un altro tentativo */}
      {/* un `recipe_changed` e un `recipe_archived` hanno il loro avviso con le strade, in chi usa il modulo */}
      {submit.isError && !isRecipeChanged(submit.error) && !isRecipeArchived(submit.error) && (
        <p role="alert" className="text-sm text-danger">
          {saveProblem(submit.error)}
        </p>
      )}
    </div>
  );
}
