import uuid
from dataclasses import dataclass

from sqlalchemy import String, case, func, literal_column, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.ingredient import NAME_MAX_LENGTH, Ingredient, IngredientAlias
from app.db.models.shopping import ShoppingListItem, ShoppingStatus
from app.domain.rules import IngredientKind
from app.domain.suggestions import FOLD_FROM, FOLD_SPACES, FOLD_TO, fold_for_match, trim_suggestions

SIMILARITY_FLOOR = 0.15  # sotto questa soglia i suggerimenti diventano rumore


def _purchase_counts():
    """Quante righe di lista ha ogni ingrediente: lo spareggio di «quel che compri
    davvero», in comune fra la ricerca e i suggerimenti."""
    return (
        select(ShoppingListItem.ingredient_id, func.count().label("uses"))
        .where(ShoppingListItem.ingredient_id.is_not(None))
        .group_by(ShoppingListItem.ingredient_id)
        .subquery()
    )


async def search_ingredients(
    session: AsyncSession, query: str, limit: int = 10,
    kind: IngredientKind | None = None,
) -> list[Ingredient]:
    """Autocomplete su nome e alias, tollerante agli errori di battitura.

    Il punteggio combina la somiglianza trigram con quanto spesso l'ingrediente
    è finito in lista: a pari somiglianza vince ciò che compri davvero.
    Il prefisso esatto ha la precedenza, perché chi sta digitando si aspetta
    quello.

    Su query di una o due lettere la trigram similarity non porta informazione
    (`similarity('prezzemolo', 'p')` e `similarity('pomodoro', 'p')` sono
    entrambe sotto SIMILARITY_FLOOR e comunque troppo vicine per distinguere),
    quindi un match di prefisso scavalca la soglia di somiglianza invece di
    esserne escluso.

    È la ricerca di `match_name` e dei vicini per l'AI, che vivono degli sfumati: i
    suggerimenti a video passano da `suggest_ingredients`, che taglia (spec
    2026-10-06-suggerimenti-soglia, decisione 3).
    """
    cleaned = query.strip().lower()
    if not cleaned:
        return []

    purchases = _purchase_counts()

    name_similarity = func.similarity(Ingredient.name, cleaned)
    alias_similarity = func.coalesce(func.max(func.similarity(IngredientAlias.alias, cleaned)), 0.0)
    best_similarity = func.greatest(name_similarity, alias_similarity)

    # `autoescape`: un `%` o un `_` scritti sono lettere, non jolly del LIKE
    name_is_prefix = Ingredient.name.startswith(cleaned, autoescape=True)
    alias_is_prefix = func.bool_or(IngredientAlias.alias.startswith(cleaned, autoescape=True))
    is_prefix_match = name_is_prefix | func.coalesce(alias_is_prefix, False)

    purchase_count = func.coalesce(func.max(purchases.c.uses), 0)

    statement = (
        select(Ingredient)
        .outerjoin(IngredientAlias, IngredientAlias.ingredient_id == Ingredient.id)
        .outerjoin(purchases, purchases.c.ingredient_id == Ingredient.id)
        .group_by(Ingredient.id)
    )
    # `None` vuol dire «tutti», ed è il comportamento di sempre: il filtro lo
    # chiede chi lo vuole. Un default che esclude sarebbe il modo in cui la lista
    # della spesa smette di suggerire il detersivo senza che nessun test lo veda.
    if kind is not None:
        statement = statement.where(Ingredient.kind == kind)
    statement = (
        statement
        # Il prefisso esatto scavalca la soglia di somiglianza: su query di una o
        # due lettere la trigram similarity non è uno strumento utile (vedi
        # docstring), quindi non deve poter escludere un prefisso valido.
        .having((best_similarity >= SIMILARITY_FLOOR) | is_prefix_match)
        .order_by(
            # 1) i match di prefisso vengono sempre prima dei match sfumati.
            is_prefix_match.desc(),
            # 2) tra i prefissi, conta solo quanto lo compri: su una lettera la
            #    somiglianza non distingue nulla (vedi docstring), la frequenza sì.
            case((is_prefix_match, purchase_count), else_=0).desc(),
            # 3) tra i match sfumati, vince la somiglianza; la frequenza fa solo
            #    da spareggio, non deve mai scavalcare un match migliore.
            best_similarity.desc(),
            purchase_count.desc(),
            # 4) spareggio finale, deterministico.
            Ingredient.name.asc(),
        )
        .limit(limit)
    )
    result = await session.execute(statement)
    return list(result.scalars().unique())


@dataclass(frozen=True)
class ScoredIngredient:
    """Un candidato dei suggerimenti, con quel che serve a `trim_suggestions` per
    decidere se si vede: la somiglianza migliore fra nome e alias, e se contiene il
    testo all'inizio di una parola."""

    ingredient: Ingredient
    best: float
    is_hit: bool


def _folded(column):
    """La colonna come la confronta il riscontro: in NFC (`normalize` di Postgres, senza
    riscrivere i dati), senza accenti, apostrofi e trattini (le stesse `FOLD_FROM`/`FOLD_TO`
    di `fold_for_match`), e con uno spazio davanti, così «all'inizio di una parola» diventa
    «dopo uno spazio» anche per la prima. La normalizzazione viene prima di `translate`,
    perché `FOLD_FROM` ha le lettere accentate composte. Ogni spazio di `FOLD_SPACES` (anche
    quelli nati da un apostrofo seguito da uno spazio) si riduce a uno, come fa `split()` in
    `fold_for_match`: con una classe esplicita, perché `\\s` di Postgres fuori dall'ASCII
    dipende dalla localizzazione. Non si tocca lo spazio in testa e in coda: nei nomi e negli
    alias dell'anagrafica non c'è, perché lo scrive `canonical_name` con `strip()`."""
    return func.concat(
        " ",
        func.regexp_replace(
            func.translate(
                func.normalize(column, literal_column("NFC"), type_=String),
                FOLD_FROM, FOLD_TO, type_=String,
            ),
            f"[{FOLD_SPACES}]+", " ", "g", type_=String,
        ),
    )


async def _suggestion_candidates(
    session: AsyncSession, query: str, limit: int, kind: IngredientKind | None,
    *, hits_first: bool = True,
) -> list[ScoredIngredient]:
    """I candidati dei suggerimenti, già nell'ordine in cui `trim_suggestions` li vuole (con `hits_first=True`).

    Rispetto a `search_ingredients`: il prefisso si confronta senza accenti; un
    riscontro (`is_hit`, il testo all'inizio di una parola del nome o di un alias)
    passa il filtro anche sotto lo 0,15 e viene subito dopo i prefissi. È quel che
    rende sicuro il `LIMIT`: i riscontri arrivano prima di ogni sfumato, e senza
    riscontri gli sfumati arrivano dal più simile in giù, quindi le righe che il taglio
    tiene sono sempre in testa (sesta lezione di CLAUDE.md).

    Con `hits_first=False` (l'elenco intero) i riscontri non hanno più un posto loro: dopo
    i prefissi si va per somiglianza, così un quasi-doppione sale sopra i riscontri lontani.
    Il `LIMIT` resta sicuro anche così, perché nell'elenco intero nessun taglio viene dopo.
    """
    cleaned = query.strip().lower()
    folded = fold_for_match(cleaned)
    if not folded:
        return []

    purchases = _purchase_counts()

    name_similarity = func.similarity(Ingredient.name, cleaned)
    alias_similarity = func.coalesce(func.max(func.similarity(IngredientAlias.alias, cleaned)), 0.0)
    best_similarity = func.greatest(name_similarity, alias_similarity)

    # `autoescape`: un `%` o un `_` scritti sono lettere, non jolly del LIKE
    name_folded = _folded(Ingredient.name)
    alias_folded = _folded(IngredientAlias.alias)
    word = f" {folded}"
    is_prefix_match = name_folded.startswith(word, autoescape=True) | func.coalesce(
        func.bool_or(alias_folded.startswith(word, autoescape=True)), False
    )
    is_hit = name_folded.contains(word, autoescape=True) | func.coalesce(
        func.bool_or(alias_folded.contains(word, autoescape=True)), False
    )

    purchase_count = func.coalesce(func.max(purchases.c.uses), 0)

    statement = (
        select(Ingredient, best_similarity.label("best"), is_hit.label("is_hit"))
        .outerjoin(IngredientAlias, IngredientAlias.ingredient_id == Ingredient.id)
        .outerjoin(purchases, purchases.c.ingredient_id == Ingredient.id)
        .group_by(Ingredient.id)
    )
    if kind is not None:
        statement = statement.where(Ingredient.kind == kind)
    if hits_first:
        # l'ordine di `search_ingredients`, con i riscontri subito dopo i prefissi
        ordering = [
            is_prefix_match.desc(),
            is_hit.desc(),
            case((is_prefix_match, purchase_count), else_=0).desc(),
            best_similarity.desc(),
            purchase_count.desc(),
            Ingredient.name.asc(),
        ]
    else:
        # l'elenco intero: i prefissi, poi chi somiglia di più; `is_hit` non ordina
        ordering = [
            is_prefix_match.desc(),
            case((is_prefix_match, purchase_count), else_=0).desc(),
            best_similarity.desc(),
            purchase_count.desc(),
            Ingredient.name.asc(),
        ]
    statement = (
        statement
        .having((best_similarity >= SIMILARITY_FLOOR) | is_prefix_match | is_hit)
        .order_by(*ordering)
        .limit(limit)
    )
    rows = (await session.execute(statement)).all()
    return [
        ScoredIngredient(ingredient=row[0], best=float(row.best), is_hit=bool(row.is_hit))
        for row in rows
    ]


async def suggest_ingredients(
    session: AsyncSession, query: str, limit: int = 10,
    kind: IngredientKind | None = None, *, trim: bool = True,
) -> list[Ingredient]:
    """I suggerimenti che `/ingredients/search` mostra: chi contiene il testo, e gli altri
    solo se nessuno lo contiene (`trim_suggestions`; spec
    docs/superpowers/specs/2026-10-06-suggerimenti-soglia-bozza.md).

    `trim=False` dà l'elenco intero, i candidati così come arrivano: lo chiedono «Abbina»
    (il testo lungo della voce) e l'Anagrafica (i quasi-doppioni), decisi da Mattia il
    2026-11-18. Ha un ordine suo: i prefissi, poi la somiglianza (piano del 2026-11-22),
    così i quasi-doppioni non restano fuori. Quindi l'elenco tagliato non ne è più l'inizio
    (cade la decisione 4 del piano del 2026-11-18): resta che, con un `limit` che li contiene
    tutti, ogni riga tagliata è anche in quello intero, perché il filtro è lo stesso.

    La chiamano l'endpoint e il comando che misura (`app.cli.measure_suggestions`), e
    nessun altro: `match_name` e i vicini per l'AI restano su `search_ingredients`
    (decisione 3).
    """
    candidates = await _suggestion_candidates(session, query, limit, kind, hits_first=trim)
    if not trim:
        return [candidate.ingredient for candidate in candidates]
    return [candidate.ingredient for candidate in trim_suggestions(candidates, limit)]


def canonical_name(name: str) -> str:
    """La forma sotto cui `ingredients.name` è unico. Una sola copia: se la creazione e
    la ricerca del doppione normalizzassero in due modi, il 409 punterebbe al nulla."""
    return name.strip().lower()


async def create_ingredient(
    session: AsyncSession, name: str, display_name: str, category: str
) -> Ingredient:
    ingredient = Ingredient(name=canonical_name(name), display_name=display_name.strip(),
                            category=category)
    session.add(ingredient)
    await session.flush()
    return ingredient


async def find_by_name(session: AsyncSession, name: str) -> Ingredient | None:
    """L'ingrediente che ha già questo nome, normalizzato come alla creazione."""
    return (
        await session.execute(select(Ingredient).where(Ingredient.name == canonical_name(name)))
    ).scalar_one_or_none()


async def add_alias(
    session: AsyncSession, ingredient_id: uuid.UUID, alias: str, source: str
) -> IngredientAlias:
    entry = IngredientAlias(ingredient_id=ingredient_id, alias=alias.strip().lower(), source=source)
    session.add(entry)
    await session.flush()
    return entry


async def remember_alias(
    session: AsyncSession, ingredient_id: uuid.UUID, display_name: str,
    *, source: str = "import",
) -> bool:
    """L'alias è ciò che fa valere una decisione per sempre, e anche fuori dall'import.

    Si scrive solo se quell'alias non esiste già per nessun ingrediente: il vincolo del
    database è su `(ingredient_id, alias)` e lascerebbe passare lo stesso alias su due
    ingredienti diversi, cioè un autocomplete che dà due risposte a una domanda sola.
    Il legame fra termine e ingrediente vive su `import_terms`, quindi saltarlo non
    perde la decisione.

    Si salta anche quando l'alias non entra nella colonna: `import_terms.display_name`
    è `String(200)` e `alias` è `String(120)`, quindi un termine lunghissimo della
    fonte arriva qui legittimo e uscirebbe come errore del database a metà della
    passata che scrive — con la decisione già assegnata e l'ingrediente magari già
    creato. Il controllo sta qui e non nei chiamanti per la stessa ragione del
    paragrafo sopra: al piano di sopra ci sono la decisione umana e quella dell'AI, e
    una sola delle due si ricorderebbe di farlo.

    Torna `True` se l'ha scritto. Unica implementazione: la usano la decisione umana
    (api/imports.py), quella dell'AI (services/recipe_import/decide.py) e il collasso.
    Due copie di questa regola si scollerebbero, e la prima cosa a scollarsi sarebbe
    il vincolo su cui poggia l'autocomplete.

    `source` resta `"import"` per i chiamanti di sempre, che sono decisioni della coda.
    Le correzioni dell'anagrafica (`app/services/registry.py`) scrivono `"manual"`: il
    vecchio nome di un ingrediente rinominato non è la metà di nessuna decisione, e
    marcato «import» sarebbe un alias che l'anagrafica rifiuta di toccare e che la
    coda non sa di avere.
    """
    cleaned = display_name.strip().lower()
    if not cleaned or len(cleaned) > NAME_MAX_LENGTH:
        return False
    already = (
        await session.execute(select(IngredientAlias).where(IngredientAlias.alias == cleaned))
    ).scalars().first()
    if already is not None:
        return False
    await add_alias(session, ingredient_id, cleaned, source=source)
    return True


async def forget_alias(
    session: AsyncSession, ingredient_id: uuid.UUID, display_name: str
) -> bool:
    """L'inversa di `remember_alias`, e prudente per la stessa ragione.

    Cancella solo un alias scritto dall'import (`source="import"`) e solo su quel
    preciso ingrediente: annullare una decisione dell'AI non deve poter smontare
    l'anagrafica del seme, dove gli alias arrivano da `source="seed"` e valgono a
    prescindere da qualunque import.
    """
    cleaned = display_name.strip().lower()
    if not cleaned:
        return False
    entry = (
        await session.execute(
            select(IngredientAlias).where(
                IngredientAlias.ingredient_id == ingredient_id,
                IngredientAlias.alias == cleaned,
                IngredientAlias.source == "import",
            )
        )
    ).scalars().first()
    if entry is None:
        return False
    await session.delete(entry)
    await session.flush()
    return True


async def delete_ingredient_if_unused(
    session: AsyncSession, ingredient_id: uuid.UUID
) -> bool:
    """Cancella un ingrediente solo se nessuno lo usa più. Torna `True` se l'ha fatto.

    «Usarlo» significa: una riga di ricetta, un articolo in dispensa, una voce di
    lista, un termine dell'import che lo indica, o un prodotto che lo porta come
    referenza — un barattolo può restare sullo scaffale della dispensa (mai
    cancellato, solo archiviato) molto dopo che l'ultimo articolo che lo citava è
    sparito, e a quel punto è il prodotto solo a tenere in piedi il vincolo. I suoi
    **alias** non contano: sono parte della decisione che lo ha creato, non un uso
    indipendente, e se contassero nessun ingrediente creato dall'AI sarebbe mai
    cancellabile — ogni decisione ne scrive uno.

    Contano come uso anche le righe di una scheda di modifiche **proposta**
    (`ChangeCardRow` di una `ChangeCard` con `status == proposed`): Mattia può ancora
    applicarla, e la riga perderebbe l'ingrediente. Una scheda applicata non conta, perché
    quello che la riga ha scritto vive già nella dispensa o nella lista, che contano da
    sé; una scartata o superata non si applica più.

    È questo controllo che rende gratuito l'annullamento di un collasso: se «salmone
    selvaggio» era stato accorpato in «salmone», annullare «Salmone» trova l'altro
    termine e non cancella niente.
    """
    from app.db.models.pantry import PantryItem
    from app.db.models.product import Product
    from app.db.models.recipe import RecipeIngredient
    from app.db.models.recipe_import import ImportTerm

    # Il lucchetto prima di guardare gli usi: chi sta aggiungendo una riga con questo
    # ingrediente tiene già la sua chiave (la foreign key), quindi si aspetta il suo
    # `commit` e poi l'uso si vede; chi arriva dopo trova l'ingrediente sparito, che le
    # rotte dicono già con un 404. Senza, la cancellazione finiva in un 500, o staccava in
    # silenzio una voce di lista.
    await session.execute(
        select(Ingredient.id).where(Ingredient.id == ingredient_id).with_for_update()
    )

    for model, column in (
        (RecipeIngredient, RecipeIngredient.ingredient_id),
        (PantryItem, PantryItem.ingredient_id),
        (ShoppingListItem, ShoppingListItem.ingredient_id),
        (ImportTerm, ImportTerm.ingredient_id),
        (Product, Product.ingredient_id),
    ):
        used = (
            await session.execute(select(model.id).where(column == ingredient_id).limit(1))
        ).scalars().first()
        if used is not None:
            return False

    from app.db.models.change_card import CardStatus, ChangeCard, ChangeCardRow

    proposed = (
        await session.execute(
            select(ChangeCardRow.id)
            .join(ChangeCard, ChangeCard.id == ChangeCardRow.card_id)
            .where(
                ChangeCardRow.ingredient_id == ingredient_id,
                ChangeCard.status == CardStatus.PROPOSED.value,
            )
            .limit(1)
        )
    ).scalars().first()
    if proposed is not None:
        return False

    ingredient = await session.get(Ingredient, ingredient_id)
    if ingredient is None:
        return False
    # `Ingredient.aliases` porta già `cascade="all, delete-orphan"`: `session.delete`
    # cancella i suoi alias da sola, senza bisogno di un `DELETE` bulk qui davanti.
    # Ma se `ingredient.aliases` è già stata caricata in memoria *prima* che uno dei
    # suoi alias sparisse da sotto (per esempio `forget_alias` dentro `undo_decision`,
    # che cancella quell'istanza con `session.delete` e fa `flush`), la collezione
    # resta con l'oggetto ormai cancellato: nessuno lo toglie da lì solo perché la riga
    # non c'è più in database. Il cascade, al momento di cancellare l'ingrediente, la
    # rilegge da quella copia in memoria e prova a cancellare *di nuovo* un alias già
    # sparito — 0 righe trovate, un `SAWarning`. `expire` scarta quella copia: il
    # cascade la ricarica da capo, e trova solo gli alias che ci sono ancora davvero.
    session.expire(ingredient, ["aliases"])
    await session.delete(ingredient)
    await session.flush()
    return True


@dataclass(frozen=True)
class IngredientUsage:
    recipes: int
    pantry: int
    shopping: int


async def ingredient_usage(session: AsyncSession, ingredient_id: uuid.UUID) -> IngredientUsage:
    """Dove è usato un ingrediente: righe di ricetta, elementi attivi in dispensa, voci
    ancora da comprare o nel carrello. Il peso di una correzione, detto prima di farla
    (spec §6.3)."""
    from app.db.models.pantry import PantryItem
    from app.db.models.recipe import RecipeIngredient

    async def count(statement) -> int:
        return (await session.execute(statement)).scalar_one()

    return IngredientUsage(
        recipes=await count(
            select(func.count())
            .select_from(RecipeIngredient)
            .where(RecipeIngredient.ingredient_id == ingredient_id)
        ),
        pantry=await count(
            select(func.count())
            .select_from(PantryItem)
            .where(PantryItem.ingredient_id == ingredient_id, PantryItem.archived_at.is_(None))
        ),
        shopping=await count(
            select(func.count())
            .select_from(ShoppingListItem)
            .where(
                ShoppingListItem.ingredient_id == ingredient_id,
                ShoppingListItem.status.in_([ShoppingStatus.PENDING, ShoppingStatus.CHECKED]),
            )
        ),
    )
