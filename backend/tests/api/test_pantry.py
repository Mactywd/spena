import pytest_asyncio

from app.db.models.ingredient import Ingredient, IngredientCategory
from app.db.models.pantry import PantryItem
from app.db.models.product import Product
from app.domain.rules import Availability, PantryStatus
from app.repositories.pantry import availability_map


@pytest_asyncio.fixture
async def dispensa(db_session):
    yogurt = Ingredient(name="yogurt greco", display_name="Yogurt greco",
                        category=IngredientCategory.LATTICINI)
    pomodoro = Ingredient(name="pomodoro", display_name="Pomodoro",
                          category=IngredientCategory.VERDURA)
    aglio = Ingredient(name="aglio", display_name="Aglio", category=IngredientCategory.VERDURA)
    db_session.add_all([yogurt, pomodoro, aglio])
    await db_session.flush()
    return {"yogurt": yogurt, "pomodoro": pomodoro, "aglio": aglio}


async def test_availability_map_takes_the_best_status(db_session, dispensa):
    """Due yogurt, uno pieno e uno agli sgoccioli: l'ingrediente è disponibile."""
    fage = Product(ingredient_id=dispensa["yogurt"].id, name="Fage", source="custom")
    carrefour = Product(ingredient_id=dispensa["yogurt"].id, name="Carrefour", source="custom")
    db_session.add_all([fage, carrefour])
    await db_session.flush()
    db_session.add_all([
        PantryItem(ingredient_id=dispensa["yogurt"].id, product_id=fage.id,
                   status=PantryStatus.LOW),
        PantryItem(ingredient_id=dispensa["yogurt"].id, product_id=carrefour.id,
                   status=PantryStatus.AVAILABLE),
        PantryItem(ingredient_id=dispensa["pomodoro"].id, status=PantryStatus.LOW),
    ])
    await db_session.flush()

    result = await availability_map(db_session)
    assert result[dispensa["yogurt"].id] is Availability.AVAILABLE
    assert result[dispensa["pomodoro"].id] is Availability.LOW
    assert result.get(dispensa["aglio"].id, Availability.MISSING) is Availability.MISSING


async def test_finished_and_archived_items_do_not_count(db_session, dispensa):
    from datetime import UTC, datetime

    db_session.add_all([
        PantryItem(ingredient_id=dispensa["pomodoro"].id, status=PantryStatus.FINISHED),
        PantryItem(ingredient_id=dispensa["aglio"].id, status=PantryStatus.AVAILABLE,
                   archived_at=datetime.now(UTC)),
    ])
    await db_session.flush()

    result = await availability_map(db_session)
    assert result.get(dispensa["pomodoro"].id, Availability.MISSING) is Availability.MISSING
    assert result.get(dispensa["aglio"].id, Availability.MISSING) is Availability.MISSING


async def test_availability_map_can_be_restricted_to_some_ingredients(db_session, dispensa):
    db_session.add_all([
        PantryItem(ingredient_id=dispensa["pomodoro"].id, status=PantryStatus.AVAILABLE),
        PantryItem(ingredient_id=dispensa["aglio"].id, status=PantryStatus.AVAILABLE),
    ])
    await db_session.flush()
    result = await availability_map(db_session, [dispensa["pomodoro"].id])
    assert set(result) == {dispensa["pomodoro"].id}


async def test_pantry_listing_carries_names_for_display(logged_client, db_session, dispensa):
    product = Product(ingredient_id=dispensa["yogurt"].id, name="Total 0%", brand="Fage",
                      source="openfoodfacts")
    db_session.add(product)
    await db_session.flush()
    db_session.add(PantryItem(ingredient_id=dispensa["yogurt"].id, product_id=product.id,
                              status=PantryStatus.AVAILABLE))
    await db_session.flush()

    body = (await logged_client.get("/api/v1/pantry")).json()
    entry = next(e for e in body if e["ingredient_name"] == "yogurt greco")
    assert entry["product_name"] == "Total 0%"
    assert entry["product_brand"] == "Fage"
    assert entry["ingredient_category"] == "latticini"


async def test_loose_produce_enters_without_a_product(logged_client, dispensa):
    response = await logged_client.post("/api/v1/pantry", json={
        "ingredient_id": str(dispensa["pomodoro"].id), "status": "available",
    })
    assert response.status_code == 201
    assert response.json()["product_id"] is None


async def test_creating_with_a_matching_product_is_stored(
    logged_client, db_session, dispensa
):
    """Il caso corretto: il prodotto è davvero di quell'ingrediente."""
    product = Product(ingredient_id=dispensa["yogurt"].id, name="Total 0%", brand="Fage",
                      source="openfoodfacts")
    db_session.add(product)
    await db_session.flush()

    response = await logged_client.post("/api/v1/pantry", json={
        "ingredient_id": str(dispensa["yogurt"].id), "product_id": str(product.id),
        "status": "available",
    })
    assert response.status_code == 201
    assert response.json()["product_id"] == str(product.id)


async def test_creating_with_a_product_of_another_ingredient_is_409(
    logged_client, db_session, dispensa
):
    """Il difetto del brief: un prodotto di pomodoro non entra come yogurt."""
    product = Product(ingredient_id=dispensa["pomodoro"].id, name="Pomodori pelati",
                      source="openfoodfacts")
    db_session.add(product)
    await db_session.flush()

    response = await logged_client.post("/api/v1/pantry", json={
        "ingredient_id": str(dispensa["yogurt"].id), "product_id": str(product.id),
        "status": "available",
    })
    assert response.status_code == 409
    assert "altro ingrediente" in response.json()["detail"]


async def test_creating_with_a_dangling_product_is_404_not_500(logged_client, dispensa):
    """Un prodotto che non esiste resta un 404, come già per l'ingrediente."""
    import uuid

    response = await logged_client.post("/api/v1/pantry", json={
        "ingredient_id": str(dispensa["yogurt"].id), "product_id": str(uuid.uuid4()),
        "status": "available",
    })
    assert response.status_code == 404
    assert "inesistente" in response.json()["detail"]


async def test_patch_changes_status_and_stamps_the_time(logged_client, db_session, dispensa):
    item = PantryItem(ingredient_id=dispensa["pomodoro"].id, status=PantryStatus.AVAILABLE)
    db_session.add(item)
    await db_session.flush()
    before = item.status_changed_at

    response = await logged_client.patch(f"/api/v1/pantry/{item.id}", json={"status": "low"})
    assert response.status_code == 200
    assert response.json()["status"] == "low"
    await db_session.refresh(item)
    assert item.status_changed_at >= before


async def test_patch_rejects_an_invalid_status(logged_client, db_session, dispensa):
    item = PantryItem(ingredient_id=dispensa["pomodoro"].id, status=PantryStatus.AVAILABLE)
    db_session.add(item)
    await db_session.flush()
    response = await logged_client.patch(f"/api/v1/pantry/{item.id}", json={"status": "mezzo"})
    assert response.status_code == 422


async def test_availability_endpoint_returns_a_map(logged_client, db_session, dispensa):
    db_session.add(PantryItem(ingredient_id=dispensa["pomodoro"].id, status=PantryStatus.LOW))
    await db_session.flush()
    body = (await logged_client.get("/api/v1/pantry/availability")).json()
    assert body[str(dispensa["pomodoro"].id)] == "low"


async def test_creating_with_a_dangling_ingredient_is_404_not_500(logged_client):
    """Un id che non esiste più (cache della PWA) deve dare 404, non un muro."""
    import uuid

    response = await logged_client.post("/api/v1/pantry", json={
        "ingredient_id": str(uuid.uuid4()), "status": "available",
    })
    assert response.status_code == 404
    assert "inesistente" in response.json()["detail"]


async def test_un_archiviato_torna_in_dispensa(logged_client, db_session, dispensa):
    """L'annulla della X rossa. Archiviare era già reversibile, mancava come chiederlo."""
    item = PantryItem(ingredient_id=dispensa["pomodoro"].id, status=PantryStatus.AVAILABLE)
    db_session.add(item)
    await db_session.flush()

    await logged_client.patch(f"/api/v1/pantry/{item.id}", json={"archived": True})
    elenco = (await logged_client.get("/api/v1/pantry")).json()
    assert all(voce["id"] != str(item.id) for voce in elenco)

    risposta = await logged_client.patch(f"/api/v1/pantry/{item.id}", json={"archived": False})
    assert risposta.status_code == 200
    elenco = (await logged_client.get("/api/v1/pantry")).json()
    assert any(voce["id"] == str(item.id) for voce in elenco)


async def test_cambiare_stato_non_disarchivia_per_sbaglio(logged_client, db_session, dispensa):
    """`archived` era un bool con default False: ogni PATCH ne portava uno.

    Ora è annullabile, e «non l'ho detto» deve restare diverso da «mettilo a falso».
    Senza questa distinzione una PATCH di solo stato riporterebbe in dispensa una
    voce che l'utente aveva tolto.
    """
    from datetime import UTC, datetime

    item = PantryItem(
        ingredient_id=dispensa["pomodoro"].id, status=PantryStatus.AVAILABLE,
        archived_at=datetime.now(UTC),
    )
    db_session.add(item)
    await db_session.flush()

    risposta = await logged_client.patch(f"/api/v1/pantry/{item.id}", json={"status": "low"})
    assert risposta.status_code == 200
    await db_session.refresh(item)
    assert item.archived_at is not None


async def test_una_patch_vuota_resta_un_400(logged_client, db_session, dispensa):
    item = PantryItem(ingredient_id=dispensa["pomodoro"].id, status=PantryStatus.AVAILABLE)
    db_session.add(item)
    await db_session.flush()

    risposta = await logged_client.patch(f"/api/v1/pantry/{item.id}", json={})
    assert risposta.status_code == 400


async def test_disarchiviare_una_voce_inesistente_e_404(logged_client):
    import uuid

    risposta = await logged_client.patch(
        f"/api/v1/pantry/{uuid.uuid4()}", json={"archived": False}
    )
    assert risposta.status_code == 404


async def test_la_posizione_non_si_scrive_piu(logged_client, db_session, dal_database, dispensa):
    """`set_fill` è stata tolta il 2026-09-29: dalla T3 Consegna 1 le tacche mandano lo
    stato, e una via di scrittura senza chiamanti è una porta che nessuno sorveglia (D1
    in docs/prossimi-passi.md). `PantryItemPatch` non vieta i campi in più, quindi
    `fill_percent` si ignora: da solo non resta niente da modificare, insieme allo stato
    vale solo lo stato. La colonna resta, e la risposta la porta ancora."""
    item = PantryItem(ingredient_id=dispensa["pomodoro"].id, status=PantryStatus.AVAILABLE)
    db_session.add(item)
    await db_session.flush()

    sola = await logged_client.patch(f"/api/v1/pantry/{item.id}", json={"fill_percent": 10})
    assert sola.status_code == 400
    assert sola.json()["detail"] == "niente da modificare"
    assert (await dal_database(PantryItem, item.id)).status == "available"

    insieme = await logged_client.patch(
        f"/api/v1/pantry/{item.id}", json={"fill_percent": 10, "status": "low"}
    )
    assert insieme.status_code == 200
    assert insieme.json()["status"] == "low"
    assert insieme.json()["fill_percent"] is None
    assert (await dal_database(PantryItem, item.id)).fill_percent is None


async def test_cambiare_lo_stato_a_mano_azzera_la_posizione(
    logged_client, db_session, dispensa
):
    """Una posizione lasciata lì sarebbe una bugia.

    Il foglio di cottura cambia lo stato senza toccare nessun cursore: se la
    posizione restasse a 80 mentre lo stato è «finito», la dispensa mostrerebbe un
    barattolo pieno per qualcosa che non c'è più. Sconosciuta è la verità.
    """
    # una voce toccata prima del 2026-09-28 ha ancora la colonna piena
    item = PantryItem(
        ingredient_id=dispensa["pomodoro"].id, status=PantryStatus.AVAILABLE, fill_percent=80
    )
    db_session.add(item)
    await db_session.flush()

    risposta = await logged_client.patch(f"/api/v1/pantry/{item.id}", json={"status": "finished"})
    assert risposta.json()["status"] == "finished"
    assert risposta.json()["fill_percent"] is None


async def test_la_rotta_di_rientro_scrive_in_lista_e_lo_dice(
    logged_client, db_session, dispensa
):
    item = PantryItem(ingredient_id=dispensa["pomodoro"].id, status=PantryStatus.FINISHED)
    db_session.add(item)
    await db_session.flush()

    risposta = await logged_client.post(f"/api/v1/pantry/{item.id}/restock")
    assert risposta.status_code == 200
    assert risposta.json() == {"added": True}

    lista = (await logged_client.get("/api/v1/shopping-list")).json()
    assert [voce["raw_text"] for voce in lista] == ["pomodoro"]

    # una seconda volta non duplica, e lo dice invece di fingere di aver scritto
    ancora = await logged_client.post(f"/api/v1/pantry/{item.id}/restock")
    assert ancora.json() == {"added": False}


async def test_il_rientro_di_una_voce_inesistente_e_404(logged_client):
    import uuid

    risposta = await logged_client.post(f"/api/v1/pantry/{uuid.uuid4()}/restock")
    assert risposta.status_code == 404


async def test_scrivere_e_cancellare_la_scadenza(db_session, dispensa):
    """`None` non è «non l'ho detto», è «cancellala»: chi ha battuto male una data
    deve poterla togliere, non solo cambiarla."""
    from datetime import date

    from app.repositories.pantry import set_expiry

    item = PantryItem(ingredient_id=dispensa["yogurt"].id, status=PantryStatus.AVAILABLE)
    db_session.add(item)
    await db_session.flush()

    await set_expiry(db_session, item.id, date(2026, 9, 28))
    assert item.expires_on == date(2026, 9, 28)

    await set_expiry(db_session, item.id, None)
    assert item.expires_on is None


async def test_la_scadenza_non_e_un_cambio_di_stato(db_session, dispensa):
    """`status_changed_at` risponde a «da quanto è in questo stato»: muoverlo qui
    direbbe che qualcosa è cambiato nella disponibilità, che è precisamente quel che
    D5 ha deciso non succeda."""
    from datetime import date

    from app.repositories.pantry import set_expiry

    item = PantryItem(ingredient_id=dispensa["yogurt"].id, status=PantryStatus.LOW)
    db_session.add(item)
    await db_session.flush()
    prima = item.status_changed_at

    await set_expiry(db_session, item.id, date(2026, 9, 28))

    assert item.status_changed_at == prima
    assert item.status == PantryStatus.LOW


async def test_scadenza_su_una_voce_inesistente(db_session):
    import uuid as _uuid
    from datetime import date

    import pytest as _pytest

    from app.repositories.pantry import set_expiry

    with _pytest.raises(KeyError):
        await set_expiry(db_session, _uuid.uuid4(), date(2026, 9, 28))


async def test_una_voce_entra_gia_con_la_sua_scadenza(db_session, dispensa):
    """La strada dell'ingresso: la data si scrive con il barattolo in mano, quindi
    `add_pantry_item` deve saperla accettare — è il punto unico da cui passano sia la
    scorta diretta sia la sistemazione della spesa."""
    from datetime import date

    from app.repositories.pantry import add_pantry_item

    item = await add_pantry_item(
        db_session, ingredient_id=dispensa["yogurt"].id, expires_on=date(2026, 10, 5)
    )

    assert item.expires_on == date(2026, 10, 5)


async def test_la_dispensa_manda_la_data_e_il_verdetto(logged_client, db_session, dispensa):
    """Due campi e non uno: la data serve a mostrarla e a riaprirla in correzione, il
    verdetto a colorarla. Con la sola data il browser dovrebbe rifare il conto dei
    sette giorni, che è esattamente quel che la spec §4 evita; con il solo verdetto si
    perderebbe quel che l'utente ha scritto."""
    from datetime import timedelta

    from app.domain.rules import today_in_pantry

    oggi = today_in_pantry()
    db_session.add_all([
        PantryItem(ingredient_id=dispensa["yogurt"].id, status=PantryStatus.AVAILABLE,
                   expires_on=oggi + timedelta(days=3)),
        PantryItem(ingredient_id=dispensa["pomodoro"].id, status=PantryStatus.AVAILABLE,
                   expires_on=oggi - timedelta(days=1)),
        PantryItem(ingredient_id=dispensa["aglio"].id, status=PantryStatus.AVAILABLE),
    ])
    await db_session.flush()
    await db_session.commit()

    risposta = await logged_client.get("/api/v1/pantry")
    assert risposta.status_code == 200
    per_nome = {v["ingredient_name"]: v for v in risposta.json()}

    assert per_nome["yogurt greco"]["expiry"] == "soon"
    assert per_nome["yogurt greco"]["expires_on"] == (oggi + timedelta(days=3)).isoformat()
    assert per_nome["pomodoro"]["expiry"] == "expired"
    assert per_nome["aglio"]["expiry"] is None
    assert per_nome["aglio"]["expires_on"] is None


async def test_una_voce_scaduta_resta_disponibile(logged_client, db_session, dispensa):
    """Il cuore di D5. Se questo test diventa rosso, qualcuno ha fatto entrare la
    scadenza nel giudizio di disponibilità, e una ricetta ha smesso di essere
    cucinabile di notte senza che nessuno abbia toccato niente."""
    from datetime import timedelta

    from app.domain.rules import today_in_pantry

    db_session.add(
        PantryItem(ingredient_id=dispensa["yogurt"].id, status=PantryStatus.AVAILABLE,
                   expires_on=today_in_pantry() - timedelta(days=30))
    )
    await db_session.flush()
    await db_session.commit()

    risposta = await logged_client.get("/api/v1/pantry/availability")
    assert risposta.json()[str(dispensa["yogurt"].id)] == "available"


async def test_patch_cancella_la_scadenza_con_null(logged_client, db_session, dispensa):
    """Il test che difende il difetto più probabile di tutto questo lavoro. Scritto
    con `payload.expires_on is not None`, il ramo sembra funzionare — scrive le date
    e non cancella mai niente — e un corpo `{"expires_on": null}` finisce nell'`else`,
    che risponde «niente da modificare». Cioè la cancellazione fallisce dicendo che
    non c'era niente da fare."""
    from datetime import date

    item = PantryItem(ingredient_id=dispensa["yogurt"].id, status=PantryStatus.AVAILABLE,
                      expires_on=date(2026, 9, 28))
    db_session.add(item)
    await db_session.flush()
    await db_session.commit()

    risposta = await logged_client.patch(f"/api/v1/pantry/{item.id}",
                                         json={"expires_on": None})

    assert risposta.status_code == 200
    assert risposta.json()["expires_on"] is None
    assert risposta.json()["expiry"] is None


async def test_patch_scrive_la_scadenza(logged_client, db_session, dispensa):
    item = PantryItem(ingredient_id=dispensa["yogurt"].id, status=PantryStatus.AVAILABLE)
    db_session.add(item)
    await db_session.flush()
    await db_session.commit()

    risposta = await logged_client.patch(f"/api/v1/pantry/{item.id}",
                                         json={"expires_on": "2026-09-28"})

    assert risposta.status_code == 200
    assert risposta.json()["expires_on"] == "2026-09-28"


async def test_patch_scrive_la_nota_ripulita(logged_client, db_session, dispensa):
    """La nota della pressione prolungata (2026-12-12): gli spazi ai bordi non restano,
    e lo stato e la data non si muovono."""
    from datetime import date

    item = PantryItem(ingredient_id=dispensa["pomodoro"].id, status=PantryStatus.LOW,
                      expires_on=date(2026, 12, 20))
    db_session.add(item)
    await db_session.flush()
    await db_session.commit()

    risposta = await logged_client.patch(f"/api/v1/pantry/{item.id}", json={"note": "  4 "})

    assert risposta.status_code == 200
    corpo = risposta.json()
    assert corpo["note"] == "4"
    assert corpo["status"] == "low"
    assert corpo["expires_on"] == "2026-12-20"


async def test_patch_cancella_la_nota_con_null_o_vuota(logged_client, db_session, dispensa):
    """Per presenza, come la scadenza: `null` cancella, e una nota di soli spazi è
    nessuna nota — non un «( )» accanto al nome."""
    item = PantryItem(ingredient_id=dispensa["pomodoro"].id, status=PantryStatus.AVAILABLE,
                      note="4")
    db_session.add(item)
    await db_session.flush()
    await db_session.commit()
    url = f"/api/v1/pantry/{item.id}"

    assert (await logged_client.patch(url, json={"note": None})).json()["note"] is None
    await logged_client.patch(url, json={"note": "4"})
    assert (await logged_client.patch(url, json={"note": "   "})).json()["note"] is None


async def test_patch_rifiuta_una_nota_troppo_lunga(logged_client, db_session, dispensa):
    """La colonna è di 300 caratteri: oltre è un 422, non un 500 di Postgres."""
    item = PantryItem(ingredient_id=dispensa["pomodoro"].id, status=PantryStatus.AVAILABLE)
    db_session.add(item)
    await db_session.flush()
    await db_session.commit()

    risposta = await logged_client.patch(f"/api/v1/pantry/{item.id}", json={"note": "x" * 301})

    assert risposta.status_code == 422


async def test_patch_vuota_resta_un_400(logged_client, db_session, dispensa):
    """Il campo nuovo non deve trasformare «non hai chiesto niente» in un successo
    muto: un corpo `{}` non nomina `expires_on`, quindi non è una cancellazione."""
    item = PantryItem(ingredient_id=dispensa["yogurt"].id, status=PantryStatus.AVAILABLE)
    db_session.add(item)
    await db_session.flush()
    await db_session.commit()

    assert (await logged_client.patch(f"/api/v1/pantry/{item.id}", json={})).status_code == 400


async def test_le_voci_della_stessa_spesa_restano_nello_stesso_ordine(
    logged_client, db_session, dispensa
):
    """S21. Una spesa si salva con un commit solo, e in Postgres `now()` è l'ora
    d'inizio della transazione: tutte le sue voci hanno lo stesso `added_at`. Ordinare
    solo per quello lascia l'ordine a Postgres, e fra un caricamento e l'altro la riga
    che si stava per toccare cambia posto. Dopo la data serve un criterio che non
    pareggi mai, e l'id è quello.

    Gli id si scelgono qui e si inseriscono al contrario del loro ordine: senza il
    secondo criterio l'ordine fisico di inserimento è la cosa più probabile che
    Postgres restituisca, e questo test lo vede. Una voce più vecchia sta in fondo,
    perché la data resta il primo criterio."""
    import uuid
    from datetime import UTC, datetime, timedelta

    stessa_spesa = sorted(uuid.uuid4() for _ in range(8))
    db_session.add_all([
        PantryItem(id=item_id, ingredient_id=dispensa["pomodoro"].id,
                   status=PantryStatus.AVAILABLE)
        for item_id in reversed(stessa_spesa)
    ])
    vecchia = PantryItem(ingredient_id=dispensa["aglio"].id, status=PantryStatus.AVAILABLE,
                         added_at=datetime.now(UTC) - timedelta(days=1))
    db_session.add(vecchia)
    await db_session.flush()
    await db_session.commit()

    atteso = [str(item_id) for item_id in stessa_spesa] + [str(vecchia.id)]
    for _ in range(3):
        risposta = await logged_client.get("/api/v1/pantry")
        assert [v["id"] for v in risposta.json()] == atteso


# S3: l'ingresso diretto porta la scadenza e il codice letto, come la sistemazione, e
# passa dalla stessa funzione (`stock_one`): l'ordine «voce, poi codice» è la guardia
# di S8, e una seconda copia resterebbe indietro al primo difetto corretto.


async def test_l_ingresso_diretto_porta_la_scadenza(logged_client, dispensa):
    response = await logged_client.post("/api/v1/pantry", json={
        "ingredient_id": str(dispensa["pomodoro"].id), "expires_on": "2026-10-20",
    })
    assert response.status_code == 201
    assert response.json()["expires_on"] == "2026-10-20"


async def test_l_ingresso_diretto_da_il_codice_al_prodotto_che_non_ne_ha(
    logged_client, db_session, dispensa
):
    """Scelto a catalogo dopo un codice ignoto (S8): la prossima scansione lo trova."""
    product = Product(ingredient_id=dispensa["yogurt"].id, name="Total 0%", brand="Fage",
                      source="custom")
    db_session.add(product)
    await db_session.flush()

    response = await logged_client.post("/api/v1/pantry", json={
        "ingredient_id": str(dispensa["yogurt"].id), "product_id": str(product.id),
        "barcode": "8001234567890",
    })
    assert response.status_code == 201
    await db_session.refresh(product)
    assert product.barcode == "8001234567890"


async def test_l_ingresso_diretto_non_riscrive_il_codice_di_un_prodotto(
    logged_client, db_session, dispensa
):
    product = Product(ingredient_id=dispensa["yogurt"].id, name="Total 0%", brand="Fage",
                      barcode="52010", source="custom")
    db_session.add(product)
    await db_session.flush()

    response = await logged_client.post("/api/v1/pantry", json={
        "ingredient_id": str(dispensa["yogurt"].id), "product_id": str(product.id),
        "barcode": "8001234567890",
    })
    assert response.status_code == 201
    await db_session.refresh(product)
    assert product.barcode == "52010"


async def test_un_codice_senza_prodotto_non_si_lega_a_niente(logged_client, db_session, dispensa):
    """Lo sfuso non ha un prodotto a cui darlo: la voce entra, il codice resta di nessuno."""
    from sqlalchemy import select

    response = await logged_client.post("/api/v1/pantry", json={
        "ingredient_id": str(dispensa["pomodoro"].id), "barcode": "8001234567890",
    })
    assert response.status_code == 201
    assert response.json()["product_id"] is None
    legato = await db_session.scalar(select(Product).where(Product.barcode == "8001234567890"))
    assert legato is None


async def test_il_prodotto_di_un_altro_ingrediente_resta_409_e_non_prende_il_codice(
    logged_client, db_session, dispensa
):
    product = Product(ingredient_id=dispensa["pomodoro"].id, name="Pomodori pelati",
                      source="custom")
    db_session.add(product)
    # commit e non flush: la rotta, sul 409, fa rollback, e nella sessione di test il
    # rollback porterebbe via anche il prodotto non ancora confermato
    await db_session.commit()

    response = await logged_client.post("/api/v1/pantry", json={
        "ingredient_id": str(dispensa["yogurt"].id), "product_id": str(product.id),
        "barcode": "8001234567890",
    })
    assert response.status_code == 409
    await db_session.refresh(product)
    assert product.barcode is None


# --- S12: la figura dell'ingrediente, nella risposta della dispensa ---


async def test_la_dispensa_manda_la_figura_dell_ingrediente(logged_client, db_session, dispensa):
    """L'emoji o `null`: «non ancora deciso» e «nessuna» sono lo stesso ripiego per il
    client, e la stringa vuota della colonna non esce dal backend."""
    from app.domain.emoji import NO_EMOJI

    dispensa["yogurt"].emoji = "🥛"
    dispensa["pomodoro"].emoji = NO_EMOJI
    db_session.add_all([
        PantryItem(ingredient_id=dispensa[chiave].id, status=PantryStatus.AVAILABLE)
        for chiave in ("yogurt", "pomodoro", "aglio")
    ])
    await db_session.flush()

    body = (await logged_client.get("/api/v1/pantry")).json()

    assert {e["ingredient_name"]: e["ingredient_emoji"] for e in body} == {
        "yogurt greco": "🥛", "pomodoro": None, "aglio": None,
    }


async def test_una_voce_appena_entrata_porta_la_figura(logged_client, db_session, dispensa):
    dispensa["pomodoro"].emoji = "🍅"
    await db_session.flush()

    risposta = await logged_client.post("/api/v1/pantry", json={
        "ingredient_id": str(dispensa["pomodoro"].id), "status": "available",
    })

    assert risposta.status_code == 201
    assert risposta.json()["ingredient_emoji"] == "🍅"


# S14: «Tutto / Cibo / Casa» in dispensa. Il selettore filtra nel client su un verdetto
# del server, come la Lista con `ShoppingItemOut.ingredient_kind`.


async def test_ogni_voce_dice_se_e_cibo_o_casa(logged_client, db_session, dispensa):
    """Il client non ricava il mondo dal reparto: sarebbe una seconda copia di
    `kind_for_category`, che il giorno in cui un reparto cambia mondo resterebbe indietro
    (bozza S14 §1). La voce appena creata lo porta già: la Dispensa la deve poter
    mostrare nel mondo giusto senza un secondo giro."""
    candeggina = Ingredient(name="candeggina", display_name="Candeggina",
                            category=IngredientCategory.CASA)
    db_session.add(candeggina)
    db_session.add(PantryItem(ingredient_id=dispensa["yogurt"].id, status=PantryStatus.AVAILABLE))
    await db_session.flush()

    creata = await logged_client.post(
        "/api/v1/pantry", json={"ingredient_id": str(candeggina.id)}
    )
    assert creata.status_code == 201
    assert creata.json()["ingredient_kind"] == "non_food"

    per_nome = {v["ingredient_name"]: v for v in (await logged_client.get("/api/v1/pantry")).json()}
    assert per_nome["yogurt greco"]["ingredient_kind"] == "food"
    assert per_nome["candeggina"]["ingredient_kind"] == "non_food"


async def test_il_mondo_e_quello_scritto_sull_ingrediente(logged_client, db_session, dispensa):
    """Il verdetto è la colonna `ingredients.kind`, letta, e non un secondo calcolo dal
    reparto dentro la rotta. Una riga scollata a mano lo dimostra: l'UPDATE salta
    `_deduce_kind` (che scatta solo assegnando `category`), e la rotta deve riportare
    quel che c'è scritto. Se un giorno `_to_out` chiamasse `kind_for_category`, questo
    test diventerebbe rosso."""
    from sqlalchemy import update

    db_session.add(PantryItem(ingredient_id=dispensa["aglio"].id, status=PantryStatus.AVAILABLE))
    await db_session.flush()
    await db_session.execute(
        update(Ingredient).where(Ingredient.id == dispensa["aglio"].id).values(kind="non_food")
    )
    await db_session.flush()

    per_nome = {v["ingredient_name"]: v for v in (await logged_client.get("/api/v1/pantry")).json()}
    assert per_nome["aglio"]["ingredient_kind"] == "non_food"


async def test_la_rotta_di_rientro_vale_anche_per_una_voce_quasi_finita(
    logged_client, db_session, dispensa
):
    """Dal 2026-10-09 la Dispensa offre «In lista» anche sul giallo (decisione di Mattia).

    La rotta lo accettava già: questa prova fissa il contratto che la riga gialla usa —
    scrive in lista con il motivo di una richiesta a mano, come per una finita, e non
    tocca lo stato della voce.
    """
    item = PantryItem(ingredient_id=dispensa["pomodoro"].id, status=PantryStatus.LOW)
    db_session.add(item)
    await db_session.flush()

    risposta = await logged_client.post(f"/api/v1/pantry/{item.id}/restock")
    assert risposta.status_code == 200
    assert risposta.json() == {"added": True}

    lista = (await logged_client.get("/api/v1/shopping-list")).json()
    assert [(voce["raw_text"], voce["reason"]) for voce in lista] == [("pomodoro", "manual")]

    await db_session.refresh(item)
    assert item.status == "low"
