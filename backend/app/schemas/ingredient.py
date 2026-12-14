import uuid

from pydantic import BaseModel, ConfigDict, Field

from app.db.models.ingredient import IngredientCategory
from app.domain.emoji import EMOJI_MAX_LENGTH


class IngredientOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    display_name: str
    category: str
    # detto dal server e non calcolato dal client: la partizione dei reparti vive
    # in `kind_for_category`, e una seconda copia nel frontend si scollerebbe
    kind: str
    # da quale alias arriva la riga, quando il nome non contiene il testo cercato: lo
    # riempie solo `/ingredients/search`, le altre rotte lo lasciano `None`
    matched_alias: str | None = None


class IngredientCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    display_name: str = Field(min_length=1, max_length=120)
    category: IngredientCategory


class AliasCreate(BaseModel):
    alias: str = Field(min_length=1, max_length=120)
    source: str = Field(default="manual", max_length=20)


class AliasOut(BaseModel):
    id: uuid.UUID
    alias: str
    source: str
    # vero se l'alias è la metà di una decisione della coda: si corregge da lì (§4)
    decided_in_queue: bool
    # quel termine, perché la scheda porti a lui in coda (`?termine=`) e non alla coda
    term_id: uuid.UUID | None = None


class ProductBriefOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    brand: str | None
    barcode: str | None


class IngredientUsageOut(BaseModel):
    recipes: int
    pantry: int
    shopping: int
    # le voci dei sostituti che il passaggio a non alimentare toglierebbe
    substitute_voices: int = 0


class IngredientDetailOut(IngredientOut):
    """La scheda dell'ingrediente: cos'è, i suoi alias, i suoi prodotti, e dove è
    usato — così il peso di una correzione si vede prima di farla (spec §6.3)."""

    # la figura delle sue righe in Dispensa (S12): un'emoji, o `None` per l'icona del
    # reparto. Solo qui e non in `IngredientOut`: la ricerca e i selettori non la
    # mostrano (decisione 3 della bozza, solo la Dispensa)
    emoji: str | None
    aliases: list[AliasOut]
    products: list[ProductBriefOut]
    usage: IngredientUsageOut


class IngredientPatch(BaseModel):
    """`name` scrive il nome canonico e il nome a video insieme: nell'app si rinomina
    una cosa sola. Il nome a video da solo resta della CLI.

    L'annotazione di entrambi i campi è quella non annullabile (`str`, `IngredientCategory`),
    non `| None`, anche se il default è `None`: Pydantic non valida un default omesso,
    quindi il campo assente resta `None` — «non l'ho detto» — ma un `null` scritto a
    mano viene validato contro il tipo vero e respinto con un 422, invece di passare
    come «nessun cambiamento» in silenzio. Né il nome né il reparto di un ingrediente
    possono mai essere nulli in colonna (F17): chi manda `null` ha sbagliato, e deve
    saperlo subito. `emoji` fa eccezione: vedi il commento sul campo."""

    name: str = Field(default=None, min_length=1, max_length=120)  # type: ignore[assignment]
    category: IngredientCategory = Field(default=None)  # type: ignore[assignment]
    # Qui `null` vuol dire qualcosa: «Nessuna», l'icona del reparto, decisa a mano. Per
    # questo il campo si legge per presenza (`model_fields_set`), come la scadenza in
    # `PantryItemPatch`, e non per valore come `name` e `category`. Che sia un'emoji
    # dell'elenco lo verifica il servizio (`set_ingredient_emoji`), non lo schema: il
    # rifiuto deve arrivare come gli altri rifiuti dell'anagrafica, col suo codice.
    emoji: str | None = Field(default=None, max_length=EMOJI_MAX_LENGTH)


class MergeIn(BaseModel):
    into: uuid.UUID
    dry_run: bool = False


class MergeOut(BaseModel):
    dry_run: bool
    loser_name: str
    winner_id: uuid.UUID
    winner_name: str
    recipes_rebuilt: int
    recipe_lines_moved: int
    pantry_items: int
    shopping_items: int
    shopping_items_dropped: int
    products: int
    aliases: int
    cooking_events_relinked: int
    inherited_emoji: bool
    inherited_food: bool
    inherited_weights: int


class AliasMoveIn(BaseModel):
    ingredient_id: uuid.UUID


class AliasMovedOut(BaseModel):
    # `None` se l'alias era il nome stesso dell'ingrediente d'arrivo, e quindi è sparito
    alias: AliasOut | None
    ingredient: IngredientOut


class NewNameMatchOut(BaseModel):
    """`GET /ingredients/match`: l'ingrediente a cui un nome nuovo si collegherebbe
    salvando una ricetta, o `null` se salvando nascerebbe (piano 20). Intero, e non un
    sì/no: il modulo legge il `kind` che il server manda, il `display_name` per la frase e
    l'`id` per il collegamento all'anagrafica."""

    ingredient: IngredientOut | None
