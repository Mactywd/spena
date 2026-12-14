import uuid
from datetime import datetime

from pydantic import BaseModel, Field, field_validator, model_validator

from app.db.models.ingredient import IngredientCategory
from app.db.models.recipe import RecipeSource
from app.domain.rules import COST_MAX, COST_MIN, Availability, IngredientRole
from app.schemas.meal import MealRefOut


class RecipeIngredientIn(BaseModel):
    """Un ingrediente esistente, o uno da creare salvando.

    Le due forme stanno in un modello solo perché il salvataggio è uno: due schemi
    separati significherebbero due rotte, o un `Union` che il frontend deve scegliere
    riga per riga. Il validatore è ciò che tiene onesta la scelta.
    """

    ingredient_id: uuid.UUID | None = None
    name: str | None = Field(default=None, max_length=120)
    category: IngredientCategory | None = None
    role: IngredientRole
    quantity_text: str | None = Field(default=None, max_length=100)
    note: str | None = Field(default=None, max_length=300)

    @field_validator("note", mode="before")
    @classmethod
    def _blank_note_is_none(cls, value: object) -> object:
        # Una nota vuota o di soli spazi non dice niente: si salva `null`, ed è così che il
        # modulo la toglie (piano 20). Gli spazi ai bordi non sono parte della nota. Prima
        # del limite di 300, che conta la nota vera.
        if isinstance(value, str):
            return value.strip() or None
        return value

    @model_validator(mode="after")
    def _one_of_the_two(self) -> "RecipeIngredientIn":
        if self.ingredient_id is not None:
            return self
        if not self.name:
            raise ValueError("serve `ingredient_id`, oppure `name` con `category`")
        if self.category is None:
            # indovinare «altro» popolerebbe il registro di voci che nessuno correggerà
            raise ValueError("per creare un ingrediente serve anche `category`")
        return self


class RecipeFields(BaseModel):
    """Quel che si scrive di una ricetta, alla creazione e alla modifica (R10 §5)."""

    title: str = Field(min_length=1, max_length=200)
    description: str | None = None
    # Una delle categorie già nel ricettario, o nessuna. Il modulo la sceglie da
    # `GET /recipes/categories` e la rotta rifiuta un nome che non c'è: con il testo
    # libero «Primi» e «primi» diventerebbero due voci del filtro.
    category: str | None = Field(default=None, max_length=60)
    instructions: str = Field(min_length=1)
    servings: int | None = Field(default=None, ge=1, le=50)
    ingredients: list[RecipeIngredientIn] = Field(default_factory=list)
    cost: int | None = Field(default=None, ge=COST_MIN, le=COST_MAX)
    # I tempi in minuti, da 0 a 1440 come quelli della bozza dell'AI. Sul `PUT` conta se il
    # campo è arrivato (`model_fields_set`): mandato `null` si azzera, non mandato resta quel
    # che c'è. Sul `POST` di una variante, mandato vince sul tempo dell'originale.
    prep_minutes: int | None = Field(default=None, ge=0, le=1440)
    cook_minutes: int | None = Field(default=None, ge=0, le=1440)
    # «Togli la foto»: il client non manda mai un indirizzo, solo questo. Falso o assente
    # lascia la foto com'è (sul `POST` di una variante, quella dell'originale)
    remove_image: bool = False


class RecipeCreate(RecipeFields):
    source: RecipeSource
    source_ref: str | None = Field(default=None, max_length=500)
    # R8: la ricetta da cui questa nasce, per una variante scritta con l'AI. Solo alla
    # creazione: `RecipeReplace` non lo dichiara, quindi una modifica non lo cambia.
    derived_from_id: uuid.UUID | None = None
    # Il pasto per cui si scrive: la ricetta nasce fuori dal ricettario e si lega a lui
    # nella stessa transazione (piano Pasti e settimana, Task 5)
    meal_id: uuid.UUID | None = None


class RecipeReplace(RecipeFields):
    """La ricetta intera, per `PUT /recipes/{id}` (R10 §5).

    Tutto quel che ha `RecipeCreate` tranne la provenienza, che non si cambia: una
    ricetta importata e poi modificata resta `dataset`, con il suo `source_ref`. Un
    `source` mandato comunque si ignora, come ogni campo che il modello non dichiara.
    I tempi si scrivono solo se arrivano (anche `null`); `remove_image` vero toglie la foto;
    quel che non arriva resta com'è, così un client vecchio non cancella niente.
    """

    # la `version` del dettaglio da cui il modulo è partito: se la ricetta intanto è cambiata
    # il `PUT` risponde 409 `recipe_changed` e non scrive. Assente, scrive come sempre (un
    # client vecchio, o «Salva comunque la mia»)
    expected_version: str | None = None


class RecipeUpdate(BaseModel):
    """Quel che si cambia di una ricetta con un tocco: il costo, e l'eliminazione.

    Un campo assente non si tocca, `null` lo azzera: per questo la rotta legge
    `model_fields_set` e non il valore. `strict` perché `2.5` o `"3"` non sono un
    gradino, e arrotondarli sarebbe decidere al posto di chi ha toccato.

    `archived` elimina (`true`) e ripristina (`false`), come nella dispensa (R10 §5):
    non c'è una `DELETE`. Annullabile, perché «non l'ho detto» e «ripristina» sono due
    richieste diverse.
    """

    cost: int | None = Field(default=None, ge=COST_MIN, le=COST_MAX, strict=True)
    archived: bool | None = Field(default=None, strict=True)
    # «Salva nel ricettario» (`true`) e «Togli dal ricettario» (`false`): solo per la
    # ricetta di un pasto. Assente o `null` non tocca niente.
    in_book: bool | None = Field(default=None, strict=True)


class RecipeIngredientOut(BaseModel):
    ingredient_id: uuid.UUID
    ingredient_name: str
    role: IngredientRole
    quantity_text: str | None
    note: str | None
    availability: Availability
    satisfied: bool
    # quel che va mostrato: a 1× è quantity_text, riscritto solo quando si riporziona
    quantity_display: str | None
    quantity_scaled: bool
    # R2, secondo modo: se da questa riga si può riscalare (una dose strutturata più
    # grande di zero), e la parola dell'unità da scrivere accanto al campo («g»,
    # «cucchiai»); `None` per un numero nudo o per una riga che non si riscala
    anchorable: bool = False
    anchor_unit: str | None = None


class AnchorOut(BaseModel):
    """La dose fissata da cui la risposta è riscalata (R2, secondo modo)."""

    ingredient_id: uuid.UUID
    # la dose come il server l'ha letta, col punto («112.5»): torna tale e quale alla
    # cottura, per questo è una stringa e non un numero
    amount: str
    # le porzioni che quella dose fa, già arrotondate (`equivalent_servings` in
    # app/domain/quantities.py); `None` se la ricetta non dice per quante porzioni è
    equivalent_servings: float | None


class RecipeOriginOut(BaseModel):
    """L'originale di una variante (R8): «Variante di «…»» sotto il titolo. `archived`
    vero: è eliminata, e il collegamento porta alla sua lapide (R10)."""

    id: uuid.UUID
    title: str
    archived: bool


class RecipeOut(BaseModel):
    id: uuid.UUID
    title: str
    description: str | None
    instructions: str
    servings: int | None
    source: str
    source_ref: str | None
    ingredients: list[RecipeIngredientOut]
    missing: int
    cookable: bool
    # I nomi di quel che manca, in ordine alfabetico. Su RecipeOut è ridondante — le
    # righe portano già `availability` e `satisfied`, e nessuna schermata lo legge —
    # ed è voluto: nel frontend `RecipeDetail extends RecipeSummary`, quindi un campo
    # che solo la scheda riassuntiva manda renderebbe obbligatorio sul dettaglio
    # qualcosa che il dettaglio non manda, e `tsc` lo direbbe solo a `npm run build`.
    missing_names: list[str] = []
    # il reparto più frequente fra le righe principali (`main_department` in
    # app/domain/rules.py): la miniatura del ricettario ne mostra l'icona quando la foto
    # manca (T3 Consegna 4). `None` senza righe principali
    main_department: str | None = None
    # stesse quattro righe di RecipeSummaryOut: RecipeOut non eredita da lei oggi,
    # e introdurre una gerarchia per risparmiarle non sarebbe YAGNI rispettato
    image_url: str | None = None
    prep_minutes: int | None = None
    cook_minutes: int | None = None
    category: str | None = None
    cost: int | None = None
    scaled_to: int | None = None
    unscalable_lines: int = 0
    # il denominatore di `unscalable_lines`: quante righe una dose ce l'hanno. Lo
    # manda il server perché è il server a saperlo — `len(ingredients)` conterebbe
    # anche le righe senza `quantity_text`, che non sono dosi mancate
    dose_lines: int = 0
    # la dose fissata, se questa risposta è riscalata da un ingrediente (R2). `scaled_to`
    # resta del modo per porzioni: in questo modo è `None`
    anchor: AnchorOut | None = None
    # presente vuol dire eliminata (R10): il dettaglio risponde lo stesso, perché un
    # collegamento vecchio porti a «Ripristina» e non a un 404
    archived_at: datetime | None = None
    # vero finché una pagina dell'import la rifà: modificarla la rende tua, e lo schermo
    # di modifica lo dice prima del salvataggio (R10 §6.2)
    owned_by_import: bool = False
    # R8: da quale ricetta nasce, se è una variante; il titolo è quello di oggi
    derived_from: RecipeOriginOut | None = None
    # falso per la ricetta di un pasto non salvata nel ricettario; `meal` è il pasto che
    # la ha, se c'è. Default: un backend o un test che non li dice parla del ricettario
    in_book: bool = True
    meal: MealRefOut | None = None
    # l'impronta di quel che la chat può cambiare (`recipe_version`): il modulo la rimanda
    # al salvataggio, e il server dice se la ricetta è cambiata nel frattempo
    version: str
    # solo quando il salvataggio a mano ha preso il posto della ricetta di Claude non ancora
    # toccata: la modifica da annullare per rimetterla (decisione 7). `None` altrimenti
    undo_change_id: uuid.UUID | None = None


class RecipeSummaryOut(BaseModel):
    id: uuid.UUID
    title: str
    description: str | None
    source: str
    missing: int
    cookable: bool
    # I nomi di quel che manca, in ordine alfabetico. Su RecipeOut è ridondante — le
    # righe portano già `availability` e `satisfied`, e nessuna schermata lo legge —
    # ed è voluto: nel frontend `RecipeDetail extends RecipeSummary`, quindi un campo
    # che solo la scheda riassuntiva manda renderebbe obbligatorio sul dettaglio
    # qualcosa che il dettaglio non manda, e `tsc` lo direbbe solo a `npm run build`.
    missing_names: list[str] = []
    # il reparto più frequente fra le righe principali (`main_department` in
    # app/domain/rules.py): la miniatura del ricettario ne mostra l'icona quando la foto
    # manca (T3 Consegna 4). `None` senza righe principali
    main_department: str | None = None
    image_url: str | None = None
    prep_minutes: int | None = None
    cook_minutes: int | None = None
    category: str | None = None
    cost: int | None = None
    # negli elenchi è sempre `None`, perché le archiviate ne sono escluse; c'è perché nel
    # frontend `RecipeDetail extends RecipeSummary`, come `missing_names` qui sopra
    archived_at: datetime | None = None


class SearchModeOut(BaseModel):
    """Se la ricerca del ricettario è ibrida o solo testuale, in questo momento.

    La spec §11 vuole un avviso discreto quando il modello di embedding non si
    carica. Sta in una rotta sua e non nella risposta di /recipes/search perché
    quella è un elenco e incartarla cambierebbe un contratto che funziona; lo schermo
    Ricette la chiede una volta e mostra la riga se `semantic` è falso.
    """

    semantic: bool
