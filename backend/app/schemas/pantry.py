import uuid
from datetime import date, datetime

from pydantic import BaseModel, Field

from app.domain.rules import ExpiryState, IngredientKind, PantryStatus


class PantryItemOut(BaseModel):
    id: uuid.UUID
    ingredient_id: uuid.UUID
    product_id: uuid.UUID | None
    ingredient_name: str
    ingredient_category: str
    # Il mondo della voce, cibo o casa, già deciso: il selettore «Tutto / Cibo / Casa»
    # della Dispensa (S14) lo confronta e non lo ricava dal reparto, che sarebbe una
    # seconda copia di `kind_for_category`. La stessa forma di `ShoppingItemOut`.
    ingredient_kind: IngredientKind
    # La figura della riga (S12): l'emoji dell'ingrediente, o `None` per il ripiego
    # sull'icona del reparto, che il client sceglie da `ingredient_category`. Un dato e
    # non un calcolo: «non deciso» e «nessuna» escono tutti e due `None`.
    ingredient_emoji: str | None
    product_name: str | None
    product_brand: str | None
    status: PantryStatus
    fill_percent: int | None
    note: str | None
    # La data com'è stata scritta, e il verdetto già preso. Il secondo esiste perché
    # la soglia dei sette giorni non deve attraversare il confine: il client chiede,
    # non calcola.
    expires_on: date | None
    expiry: ExpiryState | None
    added_at: datetime


class PantryItemCreate(BaseModel):
    ingredient_id: uuid.UUID
    product_id: uuid.UUID | None = None
    status: PantryStatus = PantryStatus.AVAILABLE
    note: str | None = Field(default=None, max_length=300)
    # S3: l'ingresso diretto scrive la scadenza con la confezione in mano (D5), come la
    # sistemazione
    expires_on: date | None = None
    # il codice letto prima di scegliere il prodotto a catalogo (S8). Senza max_length
    # per la stessa ragione di StockEntryIn: un codice che non entra in colonna non si
    # lega e basta (give_barcode_if_missing), mentre un 422 qui respingerebbe la voce
    # per un di più
    barcode: str | None = None


# Niente `fill_percent`: dal 2026-09-29 non si scrive più (D1 in docs/prossimi-passi.md).
# Il modello non vieta i campi in più, quindi chi lo mandasse lo vedrebbe ignorato: da
# solo la rotta risponde 400 «niente da modificare».
class PantryItemPatch(BaseModel):
    status: PantryStatus | None = None
    # annullabile, e non `bool = False`: «non l'ho detto» e «mettilo a falso» sono
    # due richieste diverse, e la seconda è l'annulla della X rossa
    archived: bool | None = None
    # `None` qui è una richiesta, non un'assenza: «cancella la scadenza». Per gli
    # altri campi l'annullabile bastava a distinguere le due cose (vedi `archived`);
    # per una data no, perché il valore nullo è esso stesso un comando. Chi legge
    # questo campo deve guardare `model_fields_set`.
    expires_on: date | None = None
    # La nota della voce (Mattia, 2026-12-12: «pere», tenuto premuto, «4»), letta per
    # presenza come la scadenza: `null` o una stringa vuota la cancellano. Testo libero
    # che nessuna regola legge: un «4» qui non è una quantità della dispensa (decisione 1
    # del CLAUDE.md), è un promemoria che l'app mostra fra parentesi e basta.
    note: str | None = Field(default=None, max_length=300)


class RestockOut(BaseModel):
    """`added` falso non è un errore: la voce era già da comprare."""

    added: bool
