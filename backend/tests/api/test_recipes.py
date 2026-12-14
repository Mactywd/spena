import pytest_asyncio

from app.db.models.ingredient import Ingredient, IngredientCategory
from app.db.models.pantry import PantryItem
from app.domain.rules import PantryStatus


@pytest_asyncio.fixture
async def cucina(db_session):
    pomodoro = Ingredient(name="pomodoro", display_name="Pomodoro",
                          category=IngredientCategory.VERDURA)
    pasta = Ingredient(name="pasta", display_name="Pasta", category=IngredientCategory.CEREALI)
    aglio = Ingredient(name="aglio", display_name="Aglio", category=IngredientCategory.VERDURA)
    db_session.add_all([pomodoro, pasta, aglio])
    await db_session.flush()
    return {"pomodoro": pomodoro, "pasta": pasta, "aglio": aglio}


async def _create_recipe(client, cucina, title="Pasta al pomodoro", primary=("pasta", "pomodoro"),
                         secondary=("aglio",)):
    ingredients = [
        {"ingredient_id": str(cucina[name].id), "role": "primary", "quantity_text": "q.b."}
        for name in primary
    ] + [
        {"ingredient_id": str(cucina[name].id), "role": "secondary"} for name in secondary
    ]
    response = await client.post("/api/v1/recipes", json={
        "title": title, "description": "Il piatto di sempre",
        "instructions": "Cuoci la pasta, scalda il sugo.", "servings": 2,
        "source": "manual", "ingredients": ingredients,
    })
    assert response.status_code == 201
    return response.json()


async def test_create_recipe_stores_roles_and_quantity_text(logged_client, cucina):
    body = await _create_recipe(logged_client, cucina)
    roles = {i["ingredient_name"]: i["role"] for i in body["ingredients"]}
    assert roles == {"pasta": "primary", "pomodoro": "primary", "aglio": "secondary"}
    quantities = {i["ingredient_name"]: i["quantity_text"] for i in body["ingredients"]}
    assert quantities["pasta"] == "q.b."


async def test_detail_reports_availability_and_cookability(logged_client, db_session, cucina):
    created = await _create_recipe(logged_client, cucina)
    db_session.add_all([
        PantryItem(ingredient_id=cucina["pasta"].id, status=PantryStatus.AVAILABLE),
        PantryItem(ingredient_id=cucina["pomodoro"].id, status=PantryStatus.LOW),
        PantryItem(ingredient_id=cucina["aglio"].id, status=PantryStatus.LOW),
    ])
    await db_session.flush()

    body = (await logged_client.get(f"/api/v1/recipes/{created['id']}")).json()
    by_name = {i["ingredient_name"]: i for i in body["ingredients"]}
    # il pomodoro è principale e quasi finito: non basta
    assert by_name["pomodoro"]["availability"] == "low"
    assert by_name["pomodoro"]["satisfied"] is False
    # l'aglio è secondario e quasi finito: basta
    assert by_name["aglio"]["satisfied"] is True
    assert body["missing"] == 1
    assert body["cookable"] is False


async def test_recipe_becomes_cookable_when_the_primary_is_full(logged_client, db_session, cucina):
    created = await _create_recipe(logged_client, cucina)
    db_session.add_all([
        PantryItem(ingredient_id=cucina["pasta"].id, status=PantryStatus.AVAILABLE),
        PantryItem(ingredient_id=cucina["pomodoro"].id, status=PantryStatus.AVAILABLE),
        PantryItem(ingredient_id=cucina["aglio"].id, status=PantryStatus.LOW),
    ])
    await db_session.flush()
    body = (await logged_client.get(f"/api/v1/recipes/{created['id']}")).json()
    assert body["cookable"] is True
    assert body["missing"] == 0


async def test_search_ranks_closer_recipes_first(logged_client, db_session, cucina):
    """Con tutto in dispensa nulla manca, così l'ordine dipende solo dalla pertinenza."""
    await _create_recipe(logged_client, cucina, title="Pasta al pomodoro")
    await _create_recipe(logged_client, cucina, title="Aglio olio e peperoncino",
                         primary=("pasta",), secondary=("aglio",))
    db_session.add_all([
        PantryItem(ingredient_id=cucina[name].id, status=PantryStatus.AVAILABLE)
        for name in ("pasta", "pomodoro", "aglio")
    ])
    await db_session.flush()

    body = (await logged_client.get("/api/v1/recipes/search?q=pomodoro")).json()
    assert body[0]["title"] == "Pasta al pomodoro"


async def test_search_reorders_by_what_is_missing_without_hiding(logged_client, db_session, cucina):
    """Una ricetta a cui manca un ingrediente resta visibile, solo più in basso."""
    await _create_recipe(logged_client, cucina, title="Pasta al pomodoro")
    await _create_recipe(logged_client, cucina, title="Pasta all'aglio",
                         primary=("pasta",), secondary=("aglio",))
    db_session.add_all([
        PantryItem(ingredient_id=cucina["pasta"].id, status=PantryStatus.AVAILABLE),
        PantryItem(ingredient_id=cucina["aglio"].id, status=PantryStatus.AVAILABLE),
    ])
    await db_session.flush()

    body = (await logged_client.get("/api/v1/recipes/search?q=pasta")).json()
    titles = [r["title"] for r in body]
    assert titles[0] == "Pasta all'aglio"
    assert "Pasta al pomodoro" in titles


async def test_only_cookable_filter_hides_the_rest(logged_client, db_session, cucina):
    await _create_recipe(logged_client, cucina, title="Pasta al pomodoro")
    await _create_recipe(logged_client, cucina, title="Pasta all'aglio",
                         primary=("pasta",), secondary=("aglio",))
    db_session.add_all([
        PantryItem(ingredient_id=cucina["pasta"].id, status=PantryStatus.AVAILABLE),
        PantryItem(ingredient_id=cucina["aglio"].id, status=PantryStatus.AVAILABLE),
    ])
    await db_session.flush()

    body = (await logged_client.get("/api/v1/recipes/search?only_cookable=true")).json()
    assert [r["title"] for r in body] == ["Pasta all'aglio"]


async def test_la_soglia_lascia_passare_chi_manca_di_poco(logged_client, db_session, cucina):
    """«Tanto devo andare a fare la spesa»: con una cosa da comprare l'elenco cambia."""
    await _create_recipe(logged_client, cucina, title="Pasta al pomodoro")
    await _create_recipe(logged_client, cucina, title="Pasta all'aglio",
                         primary=("pasta",), secondary=("aglio",))
    db_session.add_all([
        PantryItem(ingredient_id=cucina["pasta"].id, status=PantryStatus.AVAILABLE),
        PantryItem(ingredient_id=cucina["aglio"].id, status=PantryStatus.AVAILABLE),
    ])
    await db_session.flush()

    body = (await logged_client.get("/api/v1/recipes/search?max_missing=1")).json()

    # «Pasta al pomodoro» ha il pomodoro primario e non in dispensa: ne manca una
    assert [r["title"] for r in body] == ["Pasta all'aglio", "Pasta al pomodoro"]


async def test_la_soglia_esplicita_ha_la_precedenza_sul_sinonimo(
    logged_client, db_session, cucina
):
    """Una copia vecchia dello schermo manda `only_cookable`; una nuova manda
    entrambi solo per sbaglio. Se succede, vince quello che la persona ha scelto.
    """
    await _create_recipe(logged_client, cucina, title="Pasta al pomodoro")
    db_session.add_all([
        PantryItem(ingredient_id=cucina["pasta"].id, status=PantryStatus.AVAILABLE),
        PantryItem(ingredient_id=cucina["aglio"].id, status=PantryStatus.AVAILABLE),
    ])
    await db_session.flush()

    body = (
        await logged_client.get("/api/v1/recipes/search?only_cookable=true&max_missing=1")
    ).json()

    assert [r["title"] for r in body] == ["Pasta al pomodoro"]


async def test_la_scheda_elenca_i_mancanti(logged_client, db_session, cucina):
    await _create_recipe(logged_client, cucina, title="Pasta al pomodoro")
    db_session.add(PantryItem(ingredient_id=cucina["pasta"].id, status=PantryStatus.AVAILABLE))
    await db_session.flush()

    body = (await logged_client.get("/api/v1/recipes/search")).json()

    # l'aglio è secondario e non in dispensa: manca anche lui. Il pomodoro è primario
    assert body[0]["missing_names"] == ["Aglio", "Pomodoro"]


async def test_anche_il_dettaglio_dichiara_i_mancanti(logged_client, db_session, cucina):
    """Ridondante sul dettaglio — le righe portano già `satisfied` — e mandato lo
    stesso: nel frontend `RecipeDetail extends RecipeSummary`, quindi un campo che
    solo una delle due rotte manda è una forma che mente.
    """
    creata = await _create_recipe(logged_client, cucina, title="Pasta al pomodoro")
    db_session.add(PantryItem(ingredient_id=cucina["pasta"].id, status=PantryStatus.AVAILABLE))
    await db_session.flush()

    body = (await logged_client.get(f"/api/v1/recipes/{creata['id']}")).json()

    assert body["missing_names"] == ["Aglio", "Pomodoro"]


async def test_search_filtra_su_tutti_gli_ingredienti_ripetuti(logged_client, cucina):
    """Il parametro si ripete, e ogni ripetizione stringe.

    È la forma del filo, e la difende solo un test come questo: il servizio riceve
    già una lista, ma chi scrive `?ingredient_id=a&ingredient_id=b` e si vede
    rispondere con una sola delle due condizioni non ha modo di accorgersene se non
    contando le ricette.
    """
    await _create_recipe(logged_client, cucina, title="Pasta al pomodoro")
    await _create_recipe(
        logged_client, cucina, title="Pasta in bianco", primary=("pasta",), secondary=()
    )
    pasta, pomodoro = cucina["pasta"].id, cucina["pomodoro"].id

    tutte = (await logged_client.get(f"/api/v1/recipes/search?ingredient_id={pasta}")).json()
    assert sorted(r["title"] for r in tutte) == ["Pasta al pomodoro", "Pasta in bianco"]

    # In tutti e due gli ordini, e non è pignoleria: con un parametro non ripetibile
    # Starlette tiene l'ultimo valore, quindi metà delle scritture passerebbe lo
    # stesso e il filo sembrerebbe a posto per il motivo sbagliato. La congiunzione è
    # simmetrica: solo chiederla nei due versi distingue «tutti e due» da «l'ultimo
    # che arriva» — o dal primo.
    for filo in (
        f"ingredient_id={pasta}&ingredient_id={pomodoro}",
        f"ingredient_id={pomodoro}&ingredient_id={pasta}",
    ):
        strette = (await logged_client.get(f"/api/v1/recipes/search?{filo}")).json()
        assert [r["title"] for r in strette] == ["Pasta al pomodoro"], filo


async def test_search_without_a_query_lists_the_whole_book(logged_client, cucina):
    await _create_recipe(logged_client, cucina, title="Pasta al pomodoro")
    body = (await logged_client.get("/api/v1/recipes/search")).json()
    assert len(body) == 1
    assert body[0]["source"] == "manual"


async def test_search_survives_an_unavailable_embedding_provider(
    logged_client, cucina, monkeypatch
):
    """Senza vettori la ricerca degrada al solo testo, non restituisce un errore."""
    from app.services import recipe_search

    async def broken(_: str) -> list[float]:
        from app.services.embeddings import EmbeddingUnavailable

        raise EmbeddingUnavailable("modello assente")

    await _create_recipe(logged_client, cucina, title="Pasta al pomodoro")
    monkeypatch.setattr(recipe_search, "_embed_query", broken)
    response = await logged_client.get("/api/v1/recipes/search?q=pomodoro")
    assert response.status_code == 200
    assert response.json()[0]["title"] == "Pasta al pomodoro"


async def test_creating_with_a_dangling_ingredient_is_404_not_500(logged_client):
    import uuid

    response = await logged_client.post("/api/v1/recipes", json={
        "title": "Ricetta fantasma", "instructions": "Nulla.", "source": "manual",
        "ingredients": [{"ingredient_id": str(uuid.uuid4()), "role": "primary"}],
    })
    assert response.status_code == 404
    assert "inesistente" in response.json()["detail"]


async def test_repeating_an_ingredient_in_a_recipe_is_409_not_500(logged_client, cucina):
    """Lo stesso ingrediente due volte è un conflitto, non un riferimento mancante."""
    response = await logged_client.post("/api/v1/recipes", json={
        "title": "Pasta e pasta", "instructions": "Nulla.", "source": "manual",
        "ingredients": [
            {"ingredient_id": str(cucina["pasta"].id), "role": "primary"},
            {"ingredient_id": str(cucina["pasta"].id), "role": "secondary"},
        ],
    })
    assert response.status_code == 409


async def test_search_applies_the_role_rule_to_low_items(logged_client, db_session, cucina):
    """La regola dei ruoli vale anche in ricerca, non solo nel dettaglio.

    Un principale quasi finito non è soddisfatto, un secondario quasi finito sì:
    con pasta piena, pomodoro (principale) e aglio (secondario) agli sgoccioli,
    manca esattamente una cosa. Un calcolo cieco al ruolo direbbe due.
    """
    await _create_recipe(logged_client, cucina, title="Pasta al pomodoro")
    db_session.add_all([
        PantryItem(ingredient_id=cucina["pasta"].id, status=PantryStatus.AVAILABLE),
        PantryItem(ingredient_id=cucina["pomodoro"].id, status=PantryStatus.LOW),
        PantryItem(ingredient_id=cucina["aglio"].id, status=PantryStatus.LOW),
    ])
    await db_session.flush()

    body = (await logged_client.get("/api/v1/recipes/search?q=pomodoro")).json()
    assert [r["title"] for r in body] == ["Pasta al pomodoro"]
    assert body[0]["missing"] == 1
    assert body[0]["cookable"] is False


async def test_search_is_cookable_with_only_secondaries_low(logged_client, db_session, cucina):
    """Tutti i principali pieni e il solo secondario agli sgoccioli: si cucina."""
    await _create_recipe(logged_client, cucina, title="Pasta al pomodoro")
    db_session.add_all([
        PantryItem(ingredient_id=cucina["pasta"].id, status=PantryStatus.AVAILABLE),
        PantryItem(ingredient_id=cucina["pomodoro"].id, status=PantryStatus.AVAILABLE),
        PantryItem(ingredient_id=cucina["aglio"].id, status=PantryStatus.LOW),
    ])
    await db_session.flush()

    body = (await logged_client.get("/api/v1/recipes/search?q=pomodoro")).json()
    assert body[0]["missing"] == 0
    assert body[0]["cookable"] is True


def _vettore_a_distanza(distanza: float) -> list[float]:
    """Vettore unitario a `distanza` coseno da `_vettore_a_distanza(0)`.

    Vive nel piano dei primi due assi: `cosine_distance` fra due unitari è
    `1 - prodotto scalare`, quindi la distanza che il database calcolerà è quella
    scritta qui e il lettore può verificarla a mente.
    """
    from app.db.models.recipe import EMBEDDING_DIM

    coseno = 1.0 - distanza
    vettore = [0.0] * EMBEDDING_DIM
    vettore[0] = coseno
    vettore[1] = (1.0 - coseno**2) ** 0.5
    return vettore


@pytest_asyncio.fixture
async def due_ricette_a_distanza_nota(db_session):
    """Una ricetta vicina (0,10) e una lontana (0,30), intorno alla soglia di 0,17.

    I titoli non contengono la parola che le query useranno: così è la sola metà
    semantica a deciderne la sorte, e la metà testuale non maschera il risultato.
    """
    from app.repositories.recipes import create_recipe

    for titolo, distanza in (("Ricetta vicina", 0.10), ("Ricetta lontana", 0.30)):
        await create_recipe(
            db_session, title=titolo, description=None, instructions="Nulla.",
            servings=None, source="manual", source_ref=None, ingredients=[],
            embedding=_vettore_a_distanza(distanza),
        )
    await db_session.flush()


def _query_finta(monkeypatch, distanza_zero_da: float = 0.0):
    from app.services import recipe_search

    async def embed(_: str) -> list[float]:
        return _vettore_a_distanza(distanza_zero_da)

    monkeypatch.setattr(recipe_search, "_embed_query", embed)


async def test_la_soglia_semantica_tiene_i_vicini_e_scarta_il_resto(
    logged_client, due_ricette_a_distanza_nota, monkeypatch
):
    """La metà semantica deve trovare ciò che il testo non trova, ma non tutto.

    Query nel punto 0: la ricetta a 0,10 è dentro la soglia (0,17), quella a 0,30 no.
    La parola cercata non compare in nessun titolo, quindi l'unica via per entrare
    nei risultati è il vettore.
    """
    _query_finta(monkeypatch)
    body = (await logged_client.get("/api/v1/recipes/search?q=xyzzy")).json()
    assert [r["title"] for r in body] == ["Ricetta vicina"]


async def test_una_query_lontana_da_tutto_non_restituisce_niente(
    logged_client, due_ricette_a_distanza_nota, monkeypatch
):
    """Il difetto che la soglia esiste per chiudere: prima tornava il ricettario intero.

    Il vettore della query è ortogonale a entrambe le ricette (distanza 1,0) e la
    parola non compare da nessuna parte: la risposta onesta è nessun risultato, non
    il meno peggio.
    """
    from app.db.models.recipe import EMBEDDING_DIM
    from app.services import recipe_search

    ortogonale = [0.0] * EMBEDDING_DIM
    ortogonale[2] = 1.0

    async def embed(_: str) -> list[float]:
        return ortogonale

    monkeypatch.setattr(recipe_search, "_embed_query", embed)
    assert (await logged_client.get("/api/v1/recipes/search?q=xyzzy")).json() == []


async def test_la_scheda_porta_foto_tempo_e_categoria(logged_client, db_session):
    from app.db.models.ingredient import Ingredient, IngredientCategory
    from app.repositories.recipes import create_recipe

    ingrediente = Ingredient(
        name="pasta", display_name="Pasta", category=IngredientCategory.CEREALI
    )
    db_session.add(ingrediente)
    await db_session.flush()
    ricetta = await create_recipe(
        db_session, title="Pasta al pomodoro", description="Di sempre",
        instructions="Cuoci.", servings=2, source="dataset",
        source_ref="https://esempio/pasta.html",
        ingredients=[(ingrediente.id, "primary", "320 g", None)], embedding=None,
    )
    ricetta.image_url = "https://esempio/foto.jpg"
    ricetta.prep_minutes = 10
    ricetta.cook_minutes = 15
    ricetta.category = "Primi piatti"
    await db_session.flush()

    elenco = (await logged_client.get("/api/v1/recipes/search")).json()
    assert elenco[0]["image_url"] == "https://esempio/foto.jpg"
    assert elenco[0]["prep_minutes"] == 10
    assert elenco[0]["category"] == "Primi piatti"

    dettaglio = (await logged_client.get(f"/api/v1/recipes/{ricetta.id}")).json()
    assert dettaglio["cook_minutes"] == 15
    assert dettaglio["source_ref"] == "https://esempio/pasta.html"

    categorie = (await logged_client.get("/api/v1/recipes/categories")).json()
    assert categorie == ["Primi piatti"]

    filtrate = (
        await logged_client.get("/api/v1/recipes/search?category=Dolci")
    ).json()
    assert filtrate == []

    # la rotta delle categorie non deve essere letta come un id di ricetta
    assert (await logged_client.get("/api/v1/recipes/categories")).status_code == 200


async def test_la_ricerca_accetta_un_ingrediente(logged_client, db_session):
    """La rotta passa il filtro al servizio, e un id inventato non è un errore.

    Una PWA con la cache vecchia può mandare l'id di un ingrediente che non c'è più:
    la risposta giusta è «nessuna ricetta», non un muro.
    """
    import uuid

    risposta = await logged_client.get(
        "/api/v1/recipes/search", params={"ingredient_id": str(uuid.uuid4())}
    )
    assert risposta.status_code == 200
    assert risposta.json() == []


async def test_salvare_una_ricetta_con_una_voce_non_alimentare_e_un_422(
    logged_client, db_session
):
    from app.repositories.ingredients import create_ingredient

    sapone = await create_ingredient(db_session, "sapone", "Sapone", "igiene")
    await db_session.commit()

    response = await logged_client.post("/api/v1/recipes", json={
        "title": "Pasta al sapone", "instructions": "1. no", "servings": 2,
        "source": "manual",
        "ingredients": [{"ingredient_id": str(sapone.id), "role": "primary"}],
    })

    assert response.status_code == 422
    # il messaggio nomina la voce: su una ricetta di dodici righe «una voce non
    # alimentare» non dice quale togliere
    assert "Sapone" in response.json()["detail"]


async def test_search_accetta_un_offset(logged_client, cucina):
    await _create_recipe(logged_client, cucina, title="Prima")
    await _create_recipe(logged_client, cucina, title="Seconda")

    uno = (await logged_client.get("/api/v1/recipes/search?limit=1")).json()
    due = (await logged_client.get("/api/v1/recipes/search?limit=1&offset=1")).json()

    assert len(uno) == 1
    assert len(due) == 1
    assert uno[0]["id"] != due[0]["id"]


async def test_search_rifiuta_un_offset_negativo(logged_client):
    response = await logged_client.get("/api/v1/recipes/search?offset=-1")
    assert response.status_code == 422


async def test_il_reparto_principale_arriva_nella_scheda_e_nel_dettaglio(logged_client, cucina):
    """Pasta (cereali) e pomodoro (verdura) sono i due principali, uno a testa: a parità
    vince l'ordine alfabetico. L'aglio è verdura ma secondario: se contasse, vincerebbe
    la verdura, ed è per questo che il caso è scelto così."""
    creata = await _create_recipe(logged_client, cucina)
    solo_aglio = await _create_recipe(
        logged_client, cucina, title="Aglio e basta", primary=(), secondary=("aglio",)
    )
    assert creata["main_department"] == "cereali"

    elenco = (await logged_client.get("/api/v1/recipes/search")).json()
    assert {r["title"]: r["main_department"] for r in elenco} == {
        "Pasta al pomodoro": "cereali",
        "Aglio e basta": None,
    }

    dettaglio = (await logged_client.get(f"/api/v1/recipes/{solo_aglio['id']}")).json()
    assert dettaglio["main_department"] is None


async def test_la_ricerca_dice_quante_ricette_ci_sono_prima_del_limite(logged_client, cucina):
    """`X-Total-Count` e non un campo nel corpo: il corpo resta una lista, e una copia
    vecchia del frontend nella cache del service worker continua a leggerla."""
    for titolo in ("Pasta al pomodoro", "Pasta al sugo", "Pasta in bianco"):
        await _create_recipe(logged_client, cucina, title=titolo)

    sfoglia = await logged_client.get("/api/v1/recipes/search?limit=2")
    assert sfoglia.status_code == 200
    assert len(sfoglia.json()) == 2
    assert sfoglia.headers["x-total-count"] == "3"
    # la piscina non era piena: niente minimo, né sfogliando né cercando (R-A)
    assert "x-total-count-lower-bound" not in sfoglia.headers

    cercata = await logged_client.get("/api/v1/recipes/search?q=pasta&limit=1")
    assert len(cercata.json()) == 1
    assert cercata.headers["x-total-count"] == "3"
    assert "x-total-count-lower-bound" not in cercata.headers


async def test_la_ricerca_reale_manda_il_minimo_a_piscina_piena(logged_client, cucina, monkeypatch):
    """Lo stesso segnale di `test_la_ricerca_manda_il_minimo_solo_a_piscina_piena`, ma
    sul percorso HTTP vero, non su un servizio finto: la prima lezione di CLAUDE.md
    vale anche al contrario — un test che passa da un doppio finto non prova che
    quello vero, chiamato per davvero, mandi la stessa intestazione."""
    from app.services import recipe_search

    monkeypatch.setattr(recipe_search, "CANDIDATE_POOL", 2)
    for titolo in ("Zuppa uno", "Zuppa due", "Zuppa tre"):
        await _create_recipe(logged_client, cucina, title=titolo)

    piena = await logged_client.get("/api/v1/recipes/search?q=zuppa")
    assert piena.headers.get("x-total-count-lower-bound") == "1"


async def test_la_ricerca_manda_il_minimo_solo_a_piscina_piena(logged_client, monkeypatch):
    """A piscina piena la rotta manda anche `X-Total-Count-Lower-Bound: 1`; altrimenti
    l'intestazione non c'è (R-A). È il servizio a decidere se la piscina era piena;
    la rotta si limita a inoltrare il segnale, quindi qui basta un servizio finto.
    """
    from app.api import recipes as recipes_api
    from app.services.recipe_search import RecipeSearchPage

    async def piena(*args, **kwargs):
        return RecipeSearchPage([], 5, total_is_lower_bound=True)

    async def non_piena(*args, **kwargs):
        return RecipeSearchPage([], 5, total_is_lower_bound=False)

    monkeypatch.setattr(recipes_api, "search_recipes", piena)
    con_minimo = await logged_client.get("/api/v1/recipes/search?q=zuppa")
    assert con_minimo.headers.get("x-total-count-lower-bound") == "1"

    monkeypatch.setattr(recipes_api, "search_recipes", non_piena)
    senza_minimo = await logged_client.get("/api/v1/recipes/search?q=zuppa")
    assert "x-total-count-lower-bound" not in senza_minimo.headers


async def test_la_ricerca_filtrata_a_zero_resta_un_minimo_a_piscina_piena(
    logged_client, monkeypatch
):
    """Un totale zero di un filtro a piscina piena è ancora un minimo: la rotta lo
    dice con `X-Total-Count-Lower-Bound: 1`, come per un totale diverso da zero."""
    from app.api import recipes as recipes_api
    from app.services.recipe_search import RecipeSearchPage

    async def piena_e_vuota(*args, **kwargs):
        return RecipeSearchPage([], 0, total_is_lower_bound=True)

    monkeypatch.setattr(recipes_api, "search_recipes", piena_e_vuota)
    risposta = await logged_client.get("/api/v1/recipes/search?q=zuppa&category=Dolci")
    assert risposta.headers.get("x-total-count") == "0"
    assert risposta.headers.get("x-total-count-lower-bound") == "1"


async def test_il_dettaglio_ha_una_versione_che_cambia_col_procedimento(logged_client, cucina):
    created = await _create_recipe(logged_client, cucina)
    first = (await logged_client.get(f"/api/v1/recipes/{created['id']}")).json()
    assert len(first["version"]) == 16
    again = (await logged_client.get(f"/api/v1/recipes/{created['id']}")).json()
    assert again["version"] == first["version"]

    corpo = {
        "title": first["title"], "description": first["description"],
        "instructions": "Un altro procedimento.", "servings": first["servings"],
        "ingredients": [
            {"ingredient_id": i["ingredient_id"], "role": i["role"],
             "quantity_text": i["quantity_text"], "note": i["note"]}
            for i in first["ingredients"]
        ],
    }
    put = await logged_client.put(f"/api/v1/recipes/{created['id']}", json=corpo)
    assert put.status_code == 200
    assert put.json()["version"] != first["version"]
    after = (await logged_client.get(f"/api/v1/recipes/{created['id']}")).json()
    assert after["version"] == put.json()["version"]


async def test_il_put_con_la_versione_vecchia_di_una_ricetta_senza_pasto_e_409(
    logged_client, cucina
):
    """Un altro dispositivo ha salvato la stessa ricetta: il secondo modulo, aperto prima,
    si rifiuta con la frase senza Claude, e la ricetta resta quella del primo."""
    created = await _create_recipe(logged_client, cucina)
    aperta = (await logged_client.get(f"/api/v1/recipes/{created['id']}")).json()

    def corpo(procedimento):
        return {
            "title": aperta["title"], "description": aperta["description"],
            "instructions": procedimento, "servings": aperta["servings"],
            "ingredients": [
                {"ingredient_id": i["ingredient_id"], "role": i["role"],
                 "quantity_text": i["quantity_text"], "note": i["note"]}
                for i in aperta["ingredients"]
            ],
            "expected_version": aperta["version"],
        }

    primo = await logged_client.put(
        f"/api/v1/recipes/{created['id']}", json=corpo("Dal telefono.")
    )
    assert primo.status_code == 200, primo.text
    secondo = await logged_client.put(
        f"/api/v1/recipes/{created['id']}", json=corpo("Dal computer.")
    )

    assert secondo.status_code == 409, secondo.text
    assert secondo.json() == {
        "code": "recipe_changed", "detail": "La ricetta è cambiata mentre la correggevi."
    }
    dopo = (await logged_client.get(f"/api/v1/recipes/{created['id']}")).json()
    assert dopo["instructions"] == "Dal telefono."
