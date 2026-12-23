"""La ricetta di un pasto, dalla parte delle ricette (piano Pasti e settimana, Task 5)."""

import uuid
from datetime import UTC, date, datetime

import pytest
import pytest_asyncio
from sqlalchemy import func, select, update

from app.db.models.ingredient import Ingredient, IngredientAlias, IngredientCategory
from app.db.models.nutrition import IngredientNutrition, IngredientUnitGrams
from app.db.models.recipe import Recipe
from app.db.models.recipe_change import RecipeChange
from app.db.models.substitution import IngredientSubstitution, SubstitutionOption
from app.domain.meals import MealSlot, MealStatus
from app.repositories.ingredients import add_alias, create_ingredient, find_by_name
from app.repositories.pantry import add_pantry_item
from app.repositories.recipes import get_recipe
from app.repositories.shopping import add_item
from app.services.change_cards import ListProposal, propose_card
from app.services.meal_recipes import (
    INGREDIENT_GONE_MESSAGE,
    DraftLine,
    MealRecipeDraft,
    change_is_undoable,
    write_meal_recipe,
)
from app.services.meals import create_meal
from app.services.recipe_jobs import NOT_WRITTEN_NOTICE

R = "/api/v1/recipes"
M = "/api/v1/meals"
FRASE_SENZA_PASTO = "Questa ricetta non è di un pasto: per toglierla dal ricettario eliminala."


@pytest_asyncio.fixture
async def pasta(db_session):
    voce = await create_ingredient(db_session, "pasta", "Pasta", IngredientCategory.CEREALI)
    await db_session.commit()
    return voce


def _corpo(pasta, titolo="Pasta al burro", **extra):
    return {
        "title": titolo, "description": None, "category": None, "instructions": "Cuoci.",
        "servings": 2, "cost": None, "source": "manual",
        "ingredients": [
            {"ingredient_id": str(pasta.id), "role": "primary", "quantity_text": "320 g",
             "note": None}
        ],
        **extra,
    }


async def _pasto(session, giorno=11, slot=MealSlot.DINNER, dish="Pasta al burro", **kw):
    meal = await create_meal(
        session, day=date(2026, 11, giorno), slot=slot, dish=dish, **kw
    )
    await session.commit()
    return meal


async def _scritta_per(client, pasta, meal, titolo="Pasta al burro"):
    r = await client.post(R, json=_corpo(pasta, titolo, meal_id=str(meal.id)))
    assert r.status_code == 201, r.text
    return r.json()


async def _del_ricettario(client, pasta, titolo="Pasta al ragù"):
    r = await client.post(R, json=_corpo(pasta, titolo))
    assert r.status_code == 201, r.text
    return r.json()


async def _cerca(client, q):
    return (await client.get(f"{R}/search", params={"q": q})).json()


async def test_scrivere_la_ricetta_di_un_pasto(logged_client, db_session, pasta):
    meal = await _pasto(db_session)
    ricetta = await _scritta_per(logged_client, pasta, meal, "Spaghetti alla nerano")

    assert ricetta["in_book"] is False
    assert ricetta["meal"]["id"] == str(meal.id)
    pasto = (await logged_client.get(f"{M}/{meal.id}")).json()
    assert pasto["recipe"]["id"] == ricetta["id"]
    assert await _cerca(logged_client, "Spaghetti alla nerano") == []


@pytest.mark.parametrize(
    ("kw", "codice"),
    [
        ({"recipe": True}, "has_recipe"),
        ({"leftover": True}, "no_recipe_here"),
        ({"away": True}, "no_recipe_here"),
        ({"status": MealStatus.DRAFT}, "no_recipe_here"),
    ],
)
async def test_la_ricetta_non_si_scrive_per_chi_non_puo_riceverla(
    logged_client, db_session, pasta, kw, codice
):
    kw = dict(kw)
    if kw.pop("leftover", False):
        origine = await _pasto(db_session, 10, MealSlot.DINNER, "Origine")
        meal = await _pasto(db_session, 11, MealSlot.LUNCH, "Avanzo", leftover_of_id=origine.id)
    elif kw.pop("recipe", False):
        meal = await _pasto(db_session)
        await _scritta_per(logged_client, pasta, meal, "Già scritta")
    else:
        meal = await _pasto(db_session, **kw)
    prima = (await db_session.execute(select(func.count()).select_from(Recipe))).scalar_one()

    r = await logged_client.post(R, json=_corpo(pasta, "Nuova", meal_id=str(meal.id)))

    assert r.status_code == 409
    assert r.json()["code"] == codice
    dopo = (await db_session.execute(select(func.count()).select_from(Recipe))).scalar_one()
    assert dopo == prima


async def test_un_pasto_inesistente_e_404_e_niente_si_crea(logged_client, db_session, pasta):
    prima = (await db_session.execute(select(func.count()).select_from(Recipe))).scalar_one()
    r = await logged_client.post(
        R, json=_corpo(pasta, meal_id="00000000-0000-0000-0000-000000000001")
    )
    assert r.status_code == 404
    assert r.json()["code"] == "meal_gone"
    assert r.json()["detail"] == "Il pasto non esiste più."
    dopo = (await db_session.execute(select(func.count()).select_from(Recipe))).scalar_one()
    assert dopo == prima


async def test_salva_e_togli_dal_ricettario(logged_client, db_session, pasta):
    meal = await _pasto(db_session)
    ricetta = await _scritta_per(logged_client, pasta, meal, "Spaghetti alla nerano")

    r = await logged_client.patch(f"{R}/{ricetta['id']}", json={"in_book": True})
    assert r.status_code == 200, r.text
    assert r.json()["in_book"] is True
    assert [x["id"] for x in await _cerca(logged_client, "Spaghetti alla nerano")] == [
        ricetta["id"]
    ]

    r = await logged_client.patch(f"{R}/{ricetta['id']}", json={"in_book": False})
    assert r.status_code == 200, r.text
    assert r.json()["in_book"] is False
    assert await _cerca(logged_client, "Spaghetti alla nerano") == []


async def test_togliere_dal_ricettario_una_ricetta_senza_pasto_e_409(logged_client, pasta):
    ricetta = await _del_ricettario(logged_client, pasta)
    r = await logged_client.patch(f"{R}/{ricetta['id']}", json={"in_book": False})
    assert r.status_code == 409
    assert r.json()["detail"] == FRASE_SENZA_PASTO


async def test_il_ricettario_di_una_ricetta_eliminata_non_si_cambia(logged_client, pasta):
    ricetta = await _del_ricettario(logged_client, pasta)
    assert (
        await logged_client.patch(f"{R}/{ricetta['id']}", json={"archived": True})
    ).status_code == 200
    r = await logged_client.patch(f"{R}/{ricetta['id']}", json={"in_book": True})
    assert r.status_code == 409
    # anche insieme al ripristino non conta lo stato di prima: conta quello dopo
    r = await logged_client.patch(
        f"{R}/{ricetta['id']}", json={"in_book": True, "archived": True}
    )
    assert r.status_code == 409


async def test_eliminare_dal_ricettario_una_ricetta_di_un_pasto_la_toglie_dal_ricettario(
    logged_client, db_session, pasta
):
    meal = await _pasto(db_session)
    ricetta = await _scritta_per(logged_client, pasta, meal, "Spaghetti alla nerano")
    assert (
        await logged_client.patch(f"{R}/{ricetta['id']}", json={"in_book": True})
    ).status_code == 200

    r = await logged_client.patch(f"{R}/{ricetta['id']}", json={"archived": True})

    assert r.status_code == 200, r.text
    assert r.json()["archived_at"] is None
    assert r.json()["in_book"] is False
    assert r.json()["meal"]["id"] == str(meal.id)
    assert await _cerca(logged_client, "Spaghetti alla nerano") == []
    # il pasto ha ancora la ricetta
    pasto = (await logged_client.get(f"{M}/{meal.id}")).json()
    assert pasto["recipe"]["id"] == ricetta["id"]


async def test_eliminare_una_ricetta_di_un_pasto_fuori_dal_ricettario_e_409(
    logged_client, db_session, pasta
):
    meal = await _pasto(db_session)
    ricetta = await _scritta_per(logged_client, pasta, meal)

    r = await logged_client.patch(f"{R}/{ricetta['id']}", json={"archived": True})

    assert r.status_code == 409
    assert r.json()["detail"] == "È la ricetta di un pasto: si elimina insieme al pasto."
    # prima di scrivere: la ricetta è com'era
    dopo = (await logged_client.get(f"{R}/{ricetta['id']}")).json()
    assert dopo["archived_at"] is None
    assert dopo["in_book"] is False


async def test_tolta_dal_ricettario_si_archivia_col_pasto(logged_client, db_session, pasta):
    meal = await _pasto(db_session)
    ricetta = await _scritta_per(logged_client, pasta, meal, "Spaghetti alla nerano")
    await logged_client.patch(f"{R}/{ricetta['id']}", json={"in_book": True})
    assert (
        await logged_client.patch(f"{R}/{ricetta['id']}", json={"archived": True})
    ).status_code == 200

    assert (await logged_client.delete(f"{M}/{meal.id}")).status_code == 204

    dopo = (await logged_client.get(f"{R}/{ricetta['id']}")).json()
    assert dopo["archived_at"] is not None


async def test_in_book_non_booleano_e_422(logged_client, pasta):
    ricetta = await _del_ricettario(logged_client, pasta)
    r = await logged_client.patch(f"{R}/{ricetta['id']}", json={"in_book": "sì"})
    assert r.status_code == 422


async def test_ripristinare_una_ricetta_senza_pasto_la_rimette_nel_ricettario(
    logged_client, db_session, pasta
):
    meal = await _pasto(db_session)
    ricetta = await _scritta_per(logged_client, pasta, meal, "Spaghetti alla nerano")
    assert (await logged_client.delete(f"{M}/{meal.id}")).status_code == 204

    r = await logged_client.patch(f"{R}/{ricetta['id']}", json={"archived": False})

    assert r.status_code == 200, r.text
    assert r.json()["in_book"] is True
    assert r.json()["meal"] is None
    assert [x["id"] for x in await _cerca(logged_client, "Spaghetti alla nerano")] == [
        ricetta["id"]
    ]


async def test_ripristinare_la_ricetta_di_un_pasto_la_lascia_fuori(
    logged_client, db_session, pasta
):
    meal = await _pasto(db_session)
    ricetta = await _scritta_per(logged_client, pasta, meal)
    # «Elimina» non la archivia più (Task 7): lo stato (archiviata, col pasto) resta solo
    # nei dati di prima, e si prepara a mano
    await db_session.execute(
        update(Recipe)
        .where(Recipe.id == uuid.UUID(ricetta["id"]))
        .values(archived_at=datetime.now(UTC))
    )
    await db_session.commit()

    r = await logged_client.patch(f"{R}/{ricetta['id']}", json={"archived": False})

    assert r.status_code == 200, r.text
    assert r.json()["in_book"] is False
    assert r.json()["meal"]["id"] == str(meal.id)


async def test_il_dettaglio_dice_ricettario_e_pasto(logged_client, db_session, pasta):
    del_ricettario = await _del_ricettario(logged_client, pasta)
    dettaglio = (await logged_client.get(f"{R}/{del_ricettario['id']}")).json()
    assert dettaglio["in_book"] is True
    assert dettaglio["meal"] is None

    meal = await _pasto(db_session, dish="Spaghetti")
    scritta = await _scritta_per(logged_client, pasta, meal)
    assert (
        await logged_client.patch(f"{R}/{scritta['id']}", json={"in_book": True})
    ).status_code == 200
    dettaglio = (await logged_client.get(f"{R}/{scritta['id']}")).json()
    assert dettaglio["in_book"] is True
    assert dettaglio["meal"]["dish"] == "Spaghetti"


async def test_la_modifica_della_ricetta_di_un_pasto_la_lascia_fuori_dal_ricettario(
    logged_client, db_session, pasta
):
    meal = await _pasto(db_session)
    ricetta = await _scritta_per(logged_client, pasta, meal)
    corpo = _corpo(pasta, "Titolo nuovo")
    corpo.pop("source")

    r = await logged_client.put(f"{R}/{ricetta['id']}", json=corpo)

    assert r.status_code == 200, r.text
    assert r.json()["title"] == "Titolo nuovo"
    assert r.json()["in_book"] is False
    assert r.json()["meal"]["id"] == str(meal.id)


async def test_l_avviso_vecchio_non_ricompare(logged_client, db_session, pasta):
    """«Annulla» di una «Ricetta scritta» riporta il pasto senza ricetta (`release_recipe`):
    un avviso rimasto dalla coda non deve tornare a dire «La ricetta non è arrivata»."""
    meal = await _pasto(db_session)
    change = await write_meal_recipe(
        db_session, meal,
        MealRecipeDraft(
            title="Pasta al burro", description=None, instructions="Cuoci.", servings=2,
            lines=(DraftLine(pasta.id, None, None, "primary", "320 g", None),),
            summary="x",
        ),
    )
    meal.recipe_notice = NOT_WRITTEN_NOTICE  # l'avviso di una richiesta di prima
    await db_session.commit()

    r = await logged_client.post(f"{M}/{meal.id}/chat/changes/{change.id}/undo")
    assert r.status_code == 200, r.text

    body = (await logged_client.get(f"{M}/{meal.id}")).json()
    assert body["recipe"] is None
    assert body["recipe_state"] == "none"
    assert body["can_ask_recipe"] is True
    assert body["recipe_notice"] is None


async def _della_coda(session, meal, pasta, titolo="Pasta della coda", righe_in_piu=()):
    """La ricetta che la coda scrive per il pasto, come in `recipe_jobs`."""
    change = await write_meal_recipe(
        session, meal,
        MealRecipeDraft(
            title=titolo, description=None, instructions="Cuoci.", servings=2,
            lines=(DraftLine(pasta.id, None, None, "primary", "320 g", None), *righe_in_piu),
            summary="dalla coda",
        ),
        allowed_recipe_ids=frozenset({None}),
    )
    await session.commit()
    return change


async def _conta_ricette(session):
    return (await session.execute(select(func.count()).select_from(Recipe))).scalar_one()


async def test_scrivi_la_ricetta_dopo_la_coda_prende_il_suo_posto(
    logged_client, db_session, pasta
):
    """La coda ha già scritto la ricetta del pasto quando arriva «Scrivi la ricetta», e
    nessuno l'ha toccata: vince quella scritta a mano, al posto di quella di Claude (la
    stessa ricetta, riscritta), con la modifica da annullare (decisioni 1 e 3)."""
    meal = await _pasto(db_session)
    coda = await _della_coda(db_session, meal, pasta)
    prima = await _conta_ricette(db_session)

    r = await logged_client.post(R, json=_corpo(pasta, "Pasta a mano", meal_id=str(meal.id)))

    assert r.status_code == 201, r.text
    assert r.json()["id"] == str(coda.recipe_id)
    assert r.json()["in_book"] is False
    assert r.json()["undo_change_id"]
    assert await _conta_ricette(db_session) == prima
    pasto = (await logged_client.get(f"{M}/{meal.id}")).json()
    assert pasto["recipe"]["title"] == "Pasta a mano"
    assert pasto["recipe"]["id"] == str(coda.recipe_id)


async def test_annulla_rimette_la_ricetta_di_claude(logged_client, db_session, pasta):
    meal = await _pasto(db_session)
    await _della_coda(db_session, meal, pasta)
    r = await logged_client.post(R, json=_corpo(pasta, "Pasta a mano", meal_id=str(meal.id)))
    assert r.status_code == 201, r.text
    annulla = f"{M}/{meal.id}/chat/changes/{r.json()['undo_change_id']}/undo"

    r = await logged_client.post(annulla)

    assert r.status_code == 200, r.text
    pasto = (await logged_client.get(f"{M}/{meal.id}")).json()
    assert pasto["recipe"]["title"] == "Pasta della coda"
    r = await logged_client.post(annulla)
    assert r.status_code == 409
    assert r.json()["code"] == "change_undone"
    assert r.json()["detail"] == "Questa modifica è già stata annullata."


async def test_annulla_toglie_l_ingrediente_creato_dal_modulo(
    logged_client, db_session, pasta
):
    meal = await _pasto(db_session)
    await _della_coda(db_session, meal, pasta)
    corpo = _corpo(pasta, "Pasta allo zafferano", meal_id=str(meal.id))
    corpo["ingredients"].append(
        {"name": "zafferano in pistilli", "category": "spezie", "role": "secondary",
         "quantity_text": "1 bustina", "note": None}
    )
    r = await logged_client.post(R, json=corpo)
    assert r.status_code == 201, r.text
    nuovo = next(
        riga["ingredient_id"] for riga in r.json()["ingredients"]
        if riga["ingredient_id"] != str(pasta.id)
    )
    assert await db_session.get(Ingredient, uuid.UUID(nuovo)) is not None

    r = await logged_client.post(
        f"{M}/{meal.id}/chat/changes/{r.json()['undo_change_id']}/undo"
    )

    assert r.status_code == 200, r.text
    db_session.expunge_all()
    assert await db_session.get(Ingredient, uuid.UUID(nuovo)) is None


async def test_una_ricetta_toccata_dalla_chat_non_si_sostituisce(
    logged_client, db_session, pasta
):
    meal = await _pasto(db_session)
    await _della_coda(db_session, meal, pasta)
    await write_meal_recipe(
        db_session, meal,
        MealRecipeDraft(
            title="Pasta della chat", description=None, instructions="Cuoci di più.",
            servings=2,
            lines=(DraftLine(pasta.id, None, None, "primary", "320 g", None),),
            summary="dalla chat",
        ),
    )
    await db_session.commit()
    prima = await _conta_ricette(db_session)

    r = await logged_client.post(R, json=_corpo(pasta, "Pasta a mano", meal_id=str(meal.id)))

    assert r.status_code == 409, r.text
    assert r.json()["code"] == "has_recipe"
    assert await _conta_ricette(db_session) == prima
    pasto = (await logged_client.get(f"{M}/{meal.id}")).json()
    assert pasto["recipe"]["title"] == "Pasta della chat"


RECIPE_CHANGED = "La ricetta è cambiata mentre la correggevi."


def _corpo_di(dettaglio, titolo, **extra):
    """Il modulo com'era quando si è aperto (dal dettaglio), con un titolo nuovo."""
    return {
        "title": titolo, "description": dettaglio["description"],
        "category": dettaglio["category"], "instructions": dettaglio["instructions"],
        "servings": dettaglio["servings"], "cost": dettaglio["cost"],
        "ingredients": [
            {"ingredient_id": i["ingredient_id"], "role": i["role"],
             "quantity_text": i["quantity_text"], "note": i["note"]}
            for i in dettaglio["ingredients"]
        ],
        **extra,
    }


async def _la_chat_scrive(session, meal, pasta, titolo="Pasta della chat"):
    await write_meal_recipe(
        session, meal,
        MealRecipeDraft(
            title=titolo, description=None, instructions="Cuoci di più.", servings=2,
            lines=(DraftLine(pasta.id, None, None, "primary", "200 g", None),),
            summary="dalla chat",
        ),
    )
    await session.commit()


async def test_il_put_con_la_versione_vecchia_e_409(logged_client, db_session, pasta):
    """Review Focus 3: il modulo è aperto, la chat riscrive la ricetta, poi si salva il
    modulo. Il server confronta le versioni e rifiuta, senza scrivere niente."""
    meal = await _pasto(db_session)
    ricetta = await _scritta_per(logged_client, pasta, meal)
    aperta = (await logged_client.get(f"{R}/{ricetta['id']}")).json()
    await _la_chat_scrive(db_session, meal, pasta)

    r = await logged_client.put(
        f"{R}/{ricetta['id']}",
        json=_corpo_di(aperta, "Pasta mia", expected_version=aperta["version"]),
    )

    assert r.status_code == 409, r.text
    assert r.json() == {"code": "recipe_changed", "detail": RECIPE_CHANGED}
    dopo = (await logged_client.get(f"{R}/{ricetta['id']}")).json()
    assert dopo["title"] == "Pasta della chat"
    assert dopo["instructions"] == "Cuoci di più."


async def test_il_put_senza_versione_scrive_come_oggi(logged_client, db_session, pasta):
    """Review Focus 4: un client vecchio, o «Salva comunque la mia», non manda la versione."""
    meal = await _pasto(db_session)
    ricetta = await _scritta_per(logged_client, pasta, meal)
    aperta = (await logged_client.get(f"{R}/{ricetta['id']}")).json()
    await _la_chat_scrive(db_session, meal, pasta)

    r = await logged_client.put(f"{R}/{ricetta['id']}", json=_corpo_di(aperta, "Pasta mia"))

    assert r.status_code == 200, r.text
    assert r.json()["title"] == "Pasta mia"
    assert r.json()["instructions"] == aperta["instructions"]
    assert r.json()["meal"]["id"] == str(meal.id)


async def test_il_put_con_la_versione_giusta_scrive(logged_client, db_session, pasta):
    meal = await _pasto(db_session)
    ricetta = await _scritta_per(logged_client, pasta, meal)
    aperta = (await logged_client.get(f"{R}/{ricetta['id']}")).json()

    r = await logged_client.put(
        f"{R}/{ricetta['id']}",
        json=_corpo_di(aperta, "Pasta mia", expected_version=aperta["version"]),
    )

    assert r.status_code == 200, r.text
    assert r.json()["title"] == "Pasta mia"
    assert r.json()["version"] != aperta["version"]


async def test_un_costo_cambiato_da_un_altro_telefono_ferma_il_modulo(
    logged_client, db_session, pasta
):
    """Deciso da Mattia il 2026-11-23: costo e categoria entrano nella versione. Il modulo è
    aperto su un telefono, l'altro cambia solo il costo; il primo salva e riceve il 409, con
    la frase che non dice chi l'ha cambiata, e il costo nuovo resta."""
    meal = await _pasto(db_session)
    ricetta = await _scritta_per(logged_client, pasta, meal)
    aperta = (await logged_client.get(f"{R}/{ricetta['id']}")).json()
    altro = await logged_client.put(
        f"{R}/{ricetta['id']}",
        json=_corpo_di(aperta, aperta["title"], cost=4, expected_version=aperta["version"]),
    )
    assert altro.status_code == 200, altro.text
    assert altro.json()["version"] != aperta["version"]

    r = await logged_client.put(
        f"{R}/{ricetta['id']}",
        json=_corpo_di(aperta, "Pasta mia", expected_version=aperta["version"]),
    )

    assert r.status_code == 409, r.text
    assert r.json() == {"code": "recipe_changed", "detail": RECIPE_CHANGED}
    dopo = (await logged_client.get(f"{R}/{ricetta['id']}")).json()
    assert dopo["cost"] == 4
    assert dopo["title"] == aperta["title"]


async def test_la_ricetta_di_claude_cambiata_a_meta_non_si_sostituisce(
    logged_client, db_session, pasta, monkeypatch
):
    """Review Focus 3: la ricetta cambia fra la lettura di `untouched_ai_change` e la
    scrittura (una chat che scrive in quell'istante). `expected` la ferma: 409
    `has_recipe`, e niente di scritto."""
    import app.api.recipes as rotta

    meal = await _pasto(db_session)
    coda = await _della_coda(db_session, meal, pasta)
    # il rollback della rotta scade gli oggetti della sessione condivisa
    meal_id, recipe_id = meal.id, coda.recipe_id
    vera = rotta.untouched_ai_change

    async def poi_la_chat_scrive(session, pasto):
        change = await vera(session, pasto)
        ricetta = await session.get(Recipe, recipe_id)
        ricetta.title = "Pasta della chat"
        await session.commit()
        return change

    monkeypatch.setattr(rotta, "untouched_ai_change", poi_la_chat_scrive)

    r = await logged_client.post(R, json=_corpo(pasta, "Pasta a mano", meal_id=str(meal_id)))

    assert r.status_code == 409, r.text
    assert r.json()["code"] == "has_recipe"
    pasto = (await logged_client.get(f"{M}/{meal_id}")).json()
    assert pasto["recipe"]["title"] == "Pasta della chat"
    modifiche = (
        await db_session.execute(
            select(func.count()).select_from(RecipeChange).where(
                RecipeChange.meal_id == meal_id
            )
        )
    ).scalar_one()
    assert modifiche == 1


async def test_il_reparto_e_il_costo_del_modulo_restano(logged_client, db_session, pasta):
    del_ricettario = await _del_ricettario(logged_client, pasta)
    await db_session.execute(
        update(Recipe)
        .where(Recipe.id == uuid.UUID(del_ricettario["id"]))
        .values(category="Primi piatti")
    )
    await db_session.commit()
    meal = await _pasto(db_session)
    await _della_coda(db_session, meal, pasta)

    r = await logged_client.post(
        R,
        json=_corpo(
            pasta, "Pasta a mano", meal_id=str(meal.id), category="Primi piatti", cost=2
        ),
    )

    assert r.status_code == 201, r.text
    assert r.json()["category"] == "Primi piatti"
    assert r.json()["cost"] == 2
    dettaglio = (await logged_client.get(f"{R}/{r.json()['id']}")).json()
    assert dettaglio["category"] == "Primi piatti"
    assert dettaglio["cost"] == 2


async def test_i_tempi_e_la_foto_del_modulo_restano_al_posto_di_quella_di_claude(
    logged_client, db_session, pasta
):
    meal = await _pasto(db_session)
    coda = await _della_coda(db_session, meal, pasta)
    recipe_id = coda.recipe_id
    await db_session.execute(
        update(Recipe).where(Recipe.id == recipe_id).values(
            image_url="https://esempio.invalid/c.jpg", prep_minutes=99
        )
    )
    await db_session.commit()

    r = await logged_client.post(
        R,
        json=_corpo(
            pasta, "Pasta a mano", meal_id=str(meal.id),
            prep_minutes=10, cook_minutes=0, remove_image=True,
        ),
    )

    assert r.status_code == 201, r.text
    assert r.json()["undo_change_id"]
    db_session.expire_all()
    ricetta = await db_session.get(Recipe, recipe_id)
    assert (ricetta.prep_minutes, ricetta.cook_minutes, ricetta.image_url) == (10, 0, None)


async def test_senza_i_tempi_nel_corpo_la_sostituzione_li_lascia(
    logged_client, db_session, pasta
):
    meal = await _pasto(db_session)
    coda = await _della_coda(db_session, meal, pasta)
    recipe_id = coda.recipe_id
    await db_session.execute(
        update(Recipe).where(Recipe.id == recipe_id).values(
            image_url="https://esempio.invalid/c.jpg", prep_minutes=99
        )
    )
    await db_session.commit()

    r = await logged_client.post(R, json=_corpo(pasta, "Pasta a mano", meal_id=str(meal.id)))

    assert r.status_code == 201, r.text
    db_session.expire_all()
    ricetta = await db_session.get(Recipe, recipe_id)
    assert ricetta.prep_minutes == 99
    assert ricetta.image_url == "https://esempio.invalid/c.jpg"


async def test_senza_sostituzione_undo_change_id_e_vuoto(logged_client, db_session, pasta):
    meal = await _pasto(db_session)
    prima = await _conta_ricette(db_session)

    r = await logged_client.post(R, json=_corpo(pasta, "Pasta a mano", meal_id=str(meal.id)))

    assert r.status_code == 201, r.text
    assert r.json()["undo_change_id"] is None
    assert await _conta_ricette(db_session) == prima + 1


async def test_un_avanzo_resta_rifiutato(logged_client, db_session, pasta):
    origine = await _pasto(db_session, 10, MealSlot.DINNER, "Origine")
    meal = await _pasto(db_session, 11, MealSlot.LUNCH, "Avanzo", leftover_of_id=origine.id)
    prima = await _conta_ricette(db_session)

    r = await logged_client.post(R, json=_corpo(pasta, "Pasta a mano", meal_id=str(meal.id)))

    assert r.status_code == 409, r.text
    assert r.json()["code"] == "no_recipe_here"
    assert await _conta_ricette(db_session) == prima


async def test_la_sostituzione_con_un_riferimento_sparito_risponde_404_non_500(
    logged_client, db_session, pasta, monkeypatch
):
    from sqlalchemy.exc import IntegrityError

    import app.api.recipes as recipes_api

    class _Orig(Exception):
        sqlstate = "23503"

    async def _sparito(*args, **kwargs):
        raise IntegrityError("INSERT", {}, _Orig())

    meal = await _pasto(db_session)
    await _della_coda(db_session, meal, pasta)
    monkeypatch.setattr(recipes_api, "write_meal_recipe", _sparito)

    r = await logged_client.post(R, json=_corpo(pasta, "Pasta a mano", meal_id=str(meal.id)))

    assert r.status_code == 404, r.text


async def _sostituisci_con(logged_client, db_session, pasta, righe):
    meal = await _pasto(db_session)
    await _della_coda(db_session, meal, pasta)
    meal_id = meal.id  # il rollback della richiesta scade il pasto
    corpo = _corpo(pasta, "Pasta a mano", meal_id=str(meal_id))
    corpo["ingredients"] = righe
    r = await logged_client.post(R, json=corpo)
    pasto = (await logged_client.get(f"{M}/{meal_id}")).json()
    return r, pasto


def _riga(ingredient_id):
    return {"ingredient_id": str(ingredient_id), "role": "primary", "quantity_text": None,
            "note": None}


async def test_la_sostituzione_con_un_non_alimentare_dice_la_frase_del_modulo(
    logged_client, db_session, pasta
):
    detersivo = await create_ingredient(
        db_session, "detersivo", "Detersivo", IngredientCategory.CASA
    )
    await db_session.commit()

    r, pasto = await _sostituisci_con(logged_client, db_session, pasta, [_riga(detersivo.id)])

    assert r.status_code == 422, r.text
    assert r.json()["detail"] == (
        "«Detersivo» non è un alimento: una ricetta non può averlo fra gli ingredienti. "
        "Toglilo dalla riga, poi salva."
    )
    assert pasto["recipe"]["title"] == "Pasta della coda"


async def test_la_sostituzione_con_una_riga_doppia_dice_la_frase_del_modulo(
    logged_client, db_session, pasta
):
    r, pasto = await _sostituisci_con(
        logged_client, db_session, pasta, [_riga(pasta.id), _riga(pasta.id)]
    )

    assert r.status_code == 409, r.text
    assert r.json()["detail"] == (
        "Due righe puntano allo stesso ingrediente, «Pasta»: togline una, poi salva."
    )
    assert "code" not in r.json()
    assert pasto["recipe"]["title"] == "Pasta della coda"


async def test_la_sostituzione_con_un_ingrediente_sparito_dice_la_frase_del_modulo(
    logged_client, db_session, pasta
):
    r, pasto = await _sostituisci_con(
        logged_client, db_session, pasta, [_riga(uuid.uuid4())]
    )

    assert r.status_code == 404, r.text
    assert r.json()["detail"] == (
        "Un ingrediente agganciato è inesistente, forse unito a un altro: togli quella "
        "riga e aggiungilo di nuovo, poi salva."
    )
    assert pasto["recipe"]["title"] == "Pasta della coda"


async def test_la_sostituzione_col_pasto_sparito_e_meal_gone(
    logged_client, db_session, pasta, monkeypatch
):
    meal = await _pasto(db_session)
    await _della_coda(db_session, meal, pasta)

    async def sparito(session, meal_id):
        return None

    monkeypatch.setattr("app.services.meal_recipes.lock_meal", sparito)
    r = await logged_client.post(R, json=_corpo(pasta, "Pasta a mano", meal_id=str(meal.id)))

    assert r.status_code == 404, r.text
    assert r.json()["code"] == "meal_gone"
    assert r.json()["detail"] == "Il pasto non esiste più."


async def test_un_pasto_fuori_casa_con_la_ricetta_di_claude_non_si_sostituisce(
    logged_client, db_session, pasta
):
    from app.services.meals import update_meal

    meal = await _pasto(db_session)
    await _della_coda(db_session, meal, pasta)
    await update_meal(db_session, meal, {"away": True})
    await db_session.commit()
    ricette = await _conta_ricette(db_session)
    modifiche = (
        await db_session.execute(select(func.count()).select_from(RecipeChange))
    ).scalar_one()

    r = await logged_client.post(R, json=_corpo(pasta, "Pasta a mano", meal_id=str(meal.id)))

    assert r.status_code == 409, r.text
    assert r.json()["code"] == "no_recipe_here"
    assert r.json()["detail"] == "Un pasto fuori casa non ha una ricetta."
    assert await _conta_ricette(db_session) == ricette
    assert (
        await db_session.execute(select(func.count()).select_from(RecipeChange))
    ).scalar_one() == modifiche
    titolo = (
        await db_session.execute(select(Recipe.title).where(Recipe.id == meal.recipe_id))
    ).scalar_one()
    assert titolo == "Pasta della coda"


# --- la sostituzione toglie gli ingredienti di Claude senza uso, «Annulla» li rimette
# (piano 2026-12-14 «Ricette senza lavoro perso», Task 2, decisioni 1, 8, 9 e 11)

SPINACI_NOVELLI = DraftLine(
    None, "spinaci novelli", IngredientCategory.VERDURA, "secondary", "100 g", None
)


async def _della_coda_con_spinaci(session, meal, pasta):
    """La coda scrive la ricetta e crea in anagrafica «spinaci novelli»."""
    coda = await _della_coda(session, meal, pasta, righe_in_piu=(SPINACI_NOVELLI,))
    spinaci = await find_by_name(session, "spinaci novelli")
    assert spinaci is not None
    assert coda.created_ingredient_ids == [str(spinaci.id)]
    return coda, spinaci.id


async def _modifica(session, change_id):
    session.expire_all()
    return await session.get(RecipeChange, uuid.UUID(change_id))


async def _ingrediente(session, ingredient_id):
    session.expire_all()
    return await session.get(Ingredient, ingredient_id)


def _annulla(meal_id, change_id):
    return f"{M}/{meal_id}/chat/changes/{change_id}/undo"


async def test_la_sostituzione_toglie_gli_ingredienti_di_claude_rimasti_senza_uso(
    logged_client, db_session, pasta
):
    meal = await _pasto(db_session)
    _, spinaci_id = await _della_coda_con_spinaci(db_session, meal, pasta)
    corpo = _corpo(pasta, "Pasta a mano", meal_id=str(meal.id))
    display_name = (await _ingrediente(db_session, spinaci_id)).display_name

    r = await logged_client.post(R, json=corpo)

    assert r.status_code == 201, r.text
    assert await _ingrediente(db_session, spinaci_id) is None
    assert await find_by_name(db_session, "spinaci novelli") is None
    modifica = await _modifica(db_session, r.json()["undo_change_id"])
    assert modifica.replaced["removed_ingredients"] == [
        {
            "id": str(spinaci_id), "name": "spinaci novelli", "display_name": display_name,
            "category": "verdura", "emoji": None, "aliases": [],
        }
    ]


@pytest.mark.parametrize("uso", ["ricetta a mano", "dispensa", "lista", "scheda proposta"])
async def test_la_sostituzione_tiene_un_ingrediente_di_claude_che_altro_usa(
    logged_client, db_session, pasta, uso
):
    meal = await _pasto(db_session)
    _, spinaci_id = await _della_coda_con_spinaci(db_session, meal, pasta)
    corpo = _corpo(pasta, "Pasta a mano", meal_id=str(meal.id))
    if uso == "ricetta a mano":
        corpo["ingredients"].append(
            {"ingredient_id": str(spinaci_id), "role": "secondary", "quantity_text": "50 g",
             "note": None}
        )
    elif uso == "dispensa":
        await add_pantry_item(db_session, ingredient_id=spinaci_id)
    elif uso == "lista":
        await add_item(db_session, "Spinaci novelli", ingredient_id=spinaci_id)
    else:
        await propose_card(
            db_session, meals=[meal], pantry=[],
            shopping=[ListProposal(spinaci_id, "Spinaci novelli")],
        )
    await db_session.commit()

    r = await logged_client.post(R, json=corpo)

    assert r.status_code == 201, r.text
    assert await _ingrediente(db_session, spinaci_id) is not None
    modifica = await _modifica(db_session, r.json()["undo_change_id"])
    assert modifica.replaced["removed_ingredients"] == []


@pytest.mark.parametrize(
    "lavoro", ["valori", "peso", "sostituti", "sostituto di un altro"]
)
async def test_la_sostituzione_tiene_un_ingrediente_di_claude_con_un_lavoro_che_si_perderebbe(
    logged_client, db_session, pasta, lavoro
):
    # queste righe se ne vanno in CASCADE con l'ingrediente, e «Annulla» non le rimette
    meal = await _pasto(db_session)
    _, spinaci_id = await _della_coda_con_spinaci(db_session, meal, pasta)
    if lavoro == "valori":
        riga = IngredientNutrition(ingredient_id=spinaci_id, ciqual_code=None, decided_by="human")
    elif lavoro == "peso":
        riga = IngredientUnitGrams(
            ingredient_id=spinaci_id, unit_id=None, grams=30, decided_by="human"
        )
    elif lavoro == "sostituti":
        riga = IngredientSubstitution(
            ingredient_id=spinaci_id, context="salato", verdict="omit", decided_by="human"
        )
    else:
        # anche decisa dall'AI: è la risposta di un altro ingrediente
        riga = IngredientSubstitution(
            ingredient_id=pasta.id, context="salato", verdict="substitutes", decided_by="ai",
            options=[SubstitutionOption(substitute_id=spinaci_id, position=0)],
        )
    db_session.add(riga)
    await db_session.commit()

    r = await logged_client.post(R, json=_corpo(pasta, "Pasta a mano", meal_id=str(meal.id)))

    assert r.status_code == 201, r.text
    assert await _ingrediente(db_session, spinaci_id) is not None
    modifica = await _modifica(db_session, r.json()["undo_change_id"])
    assert modifica.replaced["removed_ingredients"] == []


async def test_la_sostituzione_toglie_un_ingrediente_con_i_soli_valori_dell_ai(
    logged_client, db_session, pasta
):
    # decisione 9 del piano: quelli dell'AI si rifanno con un comando, non tengono niente
    meal = await _pasto(db_session)
    _, spinaci_id = await _della_coda_con_spinaci(db_session, meal, pasta)
    db_session.add(
        IngredientNutrition(ingredient_id=spinaci_id, ciqual_code=None, decided_by="ai")
    )
    await db_session.commit()

    r = await logged_client.post(R, json=_corpo(pasta, "Pasta a mano", meal_id=str(meal.id)))

    assert r.status_code == 201, r.text
    assert await _ingrediente(db_session, spinaci_id) is None


async def test_annulla_della_sostituzione_rimette_gli_ingredienti_tolti(
    logged_client, db_session, pasta
):
    meal = await _pasto(db_session)
    meal_id = meal.id
    coda, spinaci_id = await _della_coda_con_spinaci(db_session, meal, pasta)
    coda_id, recipe_id = coda.id, coda.recipe_id
    await db_session.execute(
        update(Ingredient).where(Ingredient.id == spinaci_id).values(emoji="🥬")
    )
    await add_alias(db_session, spinaci_id, "spinacini", source="manual")
    await db_session.commit()
    prima = await _ingrediente(db_session, spinaci_id)
    com_era = (prima.name, prima.display_name, prima.category, prima.emoji)
    righe_della_coda = {
        (ri.ingredient_id, ri.role, ri.quantity_text, ri.note)
        for ri in (await get_recipe(db_session, recipe_id)).ingredients
    }
    r = await logged_client.post(R, json=_corpo(pasta, "Pasta a mano", meal_id=str(meal_id)))
    assert r.status_code == 201, r.text
    assert await _ingrediente(db_session, spinaci_id) is None

    r = await logged_client.post(_annulla(meal_id, r.json()["undo_change_id"]))

    assert r.status_code == 200, r.text
    tornato = await _ingrediente(db_session, spinaci_id)
    assert tornato is not None
    assert (tornato.name, tornato.display_name, tornato.category, tornato.emoji) == com_era
    alias = (
        await db_session.execute(
            select(IngredientAlias.alias, IngredientAlias.source).where(
                IngredientAlias.ingredient_id == spinaci_id
            )
        )
    ).all()
    assert [tuple(a) for a in alias] == [("spinacini", "manual")]
    db_session.expire_all()
    ricetta = await get_recipe(db_session, recipe_id)
    assert ricetta.title == "Pasta della coda"
    assert {
        (ri.ingredient_id, ri.role, ri.quantity_text, ri.note) for ri in ricetta.ingredients
    } == righe_della_coda
    assert await change_is_undoable(db_session, await db_session.get(RecipeChange, coda_id))


async def test_annulla_non_ricrea_un_alias_che_intanto_e_di_un_altro_ingrediente(
    logged_client, db_session, pasta
):
    meal = await _pasto(db_session)
    meal_id = meal.id
    _, spinaci_id = await _della_coda_con_spinaci(db_session, meal, pasta)
    await add_alias(db_session, spinaci_id, "spinacini", source="manual")
    await db_session.commit()
    r = await logged_client.post(R, json=_corpo(pasta, "Pasta a mano", meal_id=str(meal_id)))
    assert r.status_code == 201, r.text
    change_id = r.json()["undo_change_id"]
    # tolto «spinaci novelli», «spinacini» passa a un altro ingrediente
    altro = await create_ingredient(
        db_session, "spinaci", "Spinaci", IngredientCategory.VERDURA
    )
    altro_id = altro.id
    await add_alias(db_session, altro_id, "spinacini", source="manual")
    await db_session.commit()

    r = await logged_client.post(_annulla(meal_id, change_id))

    assert r.status_code == 200, r.text
    db_session.expire_all()
    assert await db_session.get(Ingredient, spinaci_id) is not None
    alias = (
        await db_session.execute(
            select(IngredientAlias.ingredient_id).where(IngredientAlias.alias == "spinacini")
        )
    ).scalars().all()
    assert alias == [altro_id]


async def test_annulla_della_sostituzione_rimette_tempi_foto_reparto_e_costo(
    logged_client, db_session, pasta
):
    del_ricettario = await _del_ricettario(logged_client, pasta)
    await db_session.execute(
        update(Recipe)
        .where(Recipe.id == uuid.UUID(del_ricettario["id"]))
        .values(category="Secondi piatti")
    )
    await db_session.commit()
    meal = await _pasto(db_session)
    meal_id = meal.id
    coda = await _della_coda(db_session, meal, pasta)
    recipe_id = coda.recipe_id
    await db_session.execute(
        update(Recipe).where(Recipe.id == recipe_id).values(
            image_url="https://esempio.invalid/c.jpg", prep_minutes=99, category="Primi piatti"
        )
    )
    await db_session.commit()
    r = await logged_client.patch(f"{R}/{recipe_id}", json={"cost": 1})
    assert r.status_code == 200, r.text
    db_session.expire_all()
    di_claude = await db_session.get(Recipe, recipe_id)
    com_era = (
        di_claude.prep_minutes, di_claude.cook_minutes, di_claude.image_url,
        di_claude.category, di_claude.cost,
    )
    assert com_era == (99, None, "https://esempio.invalid/c.jpg", "Primi piatti", 1)
    r = await logged_client.post(
        R,
        json=_corpo(
            pasta, "Pasta a mano", meal_id=str(meal_id),
            prep_minutes=10, cook_minutes=0, remove_image=True,
            category="Secondi piatti", cost=3,
        ),
    )
    assert r.status_code == 201, r.text
    assert r.json()["undo_change_id"]

    r = await logged_client.post(_annulla(meal_id, r.json()["undo_change_id"]))

    assert r.status_code == 200, r.text
    db_session.expire_all()
    ricetta = await db_session.get(Recipe, recipe_id)
    assert (
        ricetta.prep_minutes, ricetta.cook_minutes, ricetta.image_url,
        ricetta.category, ricetta.cost,
    ) == com_era


async def test_annulla_col_nome_preso_da_un_altro_ingrediente_si_rifiuta(
    logged_client, db_session, pasta
):
    meal = await _pasto(db_session)
    meal_id = meal.id
    coda, _ = await _della_coda_con_spinaci(db_session, meal, pasta)
    recipe_id = coda.recipe_id
    r = await logged_client.post(R, json=_corpo(pasta, "Pasta a mano", meal_id=str(meal_id)))
    assert r.status_code == 201, r.text
    change_id = r.json()["undo_change_id"]
    await create_ingredient(
        db_session, "spinaci novelli", "Spinaci novelli", IngredientCategory.VERDURA
    )
    await db_session.commit()

    r = await logged_client.post(_annulla(meal_id, change_id))

    assert r.status_code == 409, r.text
    assert r.json()["code"] == "change_stale"
    assert r.json()["detail"] == INGREDIENT_GONE_MESSAGE
    db_session.expire_all()
    ricetta = await get_recipe(db_session, recipe_id)
    assert ricetta.title == "Pasta a mano"
    assert [ri.ingredient_id for ri in ricetta.ingredients] == [pasta.id]
    assert (await _modifica(db_session, change_id)).undone_at is None


async def test_dopo_annulla_la_ricetta_di_claude_si_sostituisce_di_nuovo(
    logged_client, db_session, pasta
):
    meal = await _pasto(db_session)
    meal_id = meal.id
    await _della_coda_con_spinaci(db_session, meal, pasta)
    r = await logged_client.post(R, json=_corpo(pasta, "Pasta a mano", meal_id=str(meal_id)))
    assert r.status_code == 201, r.text
    r = await logged_client.post(_annulla(meal_id, r.json()["undo_change_id"]))
    assert r.status_code == 200, r.text

    r = await logged_client.post(
        R, json=_corpo(pasta, "Pasta a mano, di nuovo", meal_id=str(meal_id))
    )

    assert r.status_code == 201, r.text
    assert r.json()["undo_change_id"]
    assert r.json()["title"] == "Pasta a mano, di nuovo"
