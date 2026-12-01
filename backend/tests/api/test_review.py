"""Le letture della revisione: i sostituti decisi dall'AI da rivedere, dalla più usata."""

import pytest_asyncio

from app.db.models.ingredient import Ingredient, IngredientCategory
from app.db.models.recipe import RecipeSource
from app.domain.ciqual import CiqualRow
from app.repositories.ciqual import upsert_foods
from app.services.ingredient_nutrition import apply_ai_choice
from app.db.models.substitution import IngredientSubstitution, SubstitutionOption
from app.domain.substitutions import SubstitutionContext, SubstitutionVerdict
from app.repositories import substitutions as repo
from app.repositories.recipes import create_recipe
from app.repositories.substitutions import Answer

SALATO = SubstitutionContext.SAVORY


async def _ingrediente(session, nome: str, reparto=IngredientCategory.ALTRO) -> Ingredient:
    voce = Ingredient(name=nome, display_name=nome.capitalize(), category=reparto)
    session.add(voce)
    await session.flush()
    return voce


async def _usato_in(session, ingrediente: Ingredient, ricette: int):
    for numero in range(ricette):
        await create_recipe(
            session, title=f"{ingrediente.name} {numero}", description=None,
            instructions="Cuoci.", servings=2, source=RecipeSource.MANUAL, source_ref=None,
            ingredients=[(ingrediente.id, "primary", None, None)], embedding=None,
            category="Secondi piatti",
        )


@pytest_asyncio.fixture
async def sostituto(db_session):
    return await _ingrediente(db_session, "margarina")


async def test_le_voci_da_rivedere_vanno_dalla_piu_usata(db_session, logged_client, sostituto):
    voci = {}
    for nome, ricette in (("burro", 1), ("latte", 5), ("panna", 3)):
        voci[nome] = await _ingrediente(db_session, nome)
        await _usato_in(db_session, voci[nome], ricette)
        await repo.store_ai_answer(
            db_session, voci[nome].id, SALATO,
            Answer(SubstitutionVerdict.SUBSTITUTES, ((sostituto.id, None),)),
        )
    # una voce scritta da una persona: non è da rivedere
    umana = await _ingrediente(db_session, "olio")
    await repo.write_general(
        db_session, umana.id, SALATO, Answer(SubstitutionVerdict.OMIT)
    )
    # una voce dell'AI i cui sostituti non sono alimenti: non risponde, non si mostra
    sapone = await _ingrediente(db_session, "sapone", IngredientCategory.CASA)
    vuota = await _ingrediente(db_session, "sale")
    riga = IngredientSubstitution(
        ingredient_id=vuota.id, context="salato", verdict="substitutes", decided_by="ai"
    )
    db_session.add(riga)
    await db_session.flush()
    db_session.add(SubstitutionOption(substitution_id=riga.id, substitute_id=sapone.id, position=0))
    await db_session.flush()

    risposta = await logged_client.get("/api/v1/review/substitutes")

    assert risposta.status_code == 200
    corpo = risposta.json()
    assert [(v["ingredient_name"], v["recipes"]) for v in corpo["voices"]] == [
        ("latte", 5), ("panna", 3), ("burro", 1),
    ]
    assert corpo["total"] == 3
    primo = corpo["voices"][0]
    assert primo["ingredient_id"] == str(voci["latte"].id)
    assert primo["display_name"] == "Latte"
    assert primo["context"] == "salato"
    assert primo["decided_by"] == "ai"
    assert primo["substitutes"] == [
        {"ingredient_id": str(sostituto.id), "name": "margarina", "note": None}
    ]
    conti = await logged_client.get("/api/v1/review/counts")
    assert conti.json() == {"substitutes": 3, "foods": 0}


async def test_va_bene_cosi_toglie_la_voce(db_session, logged_client, sostituto):
    latte = await _ingrediente(db_session, "latte")
    await repo.store_ai_answer(
        db_session, latte.id, SALATO,
        Answer(SubstitutionVerdict.SUBSTITUTES, ((sostituto.id, None),)),
    )
    prima = (await logged_client.get("/api/v1/review/substitutes")).json()
    assert prima["total"] == 1

    ok = await logged_client.put(
        f"/api/v1/ingredients/{latte.id}/substitutes/salato",
        json={"verdict": "substitutes", "substitutes": [{"ingredient_id": str(sostituto.id)}]},
    )
    assert ok.status_code == 200

    dopo = (await logged_client.get("/api/v1/review/substitutes")).json()
    assert dopo == {"total": 0, "voices": []}
    assert (await logged_client.get("/api/v1/review/counts")).json()["substitutes"] == 0


async def test_le_voci_si_leggono_a_pagine(db_session, logged_client):
    for numero in range(55):
        voce = await _ingrediente(db_session, f"voce {numero:02d}")
        await repo.store_ai_answer(db_session, voce.id, SALATO, Answer(SubstitutionVerdict.OMIT))

    prima = (await logged_client.get("/api/v1/review/substitutes")).json()
    seconda = (await logged_client.get("/api/v1/review/substitutes?offset=50")).json()

    assert prima["total"] == 55 and len(prima["voices"]) == 50
    assert seconda["total"] == 55 and len(seconda["voices"]) == 5
    assert prima["voices"][0]["ingredient_name"] == "voce 00"  # a parità, per nome
    assert (await logged_client.get("/api/v1/review/substitutes?limit=51")).status_code == 422


async def test_gli_alimenti_da_controllare(db_session, logged_client):
    await upsert_foods(
        db_session,
        [
            CiqualRow("90001", "Tomate, crue", "légumes", {}),
            CiqualRow("90002", "Boeuf, cru", "viandes crues", {}),
        ],
    )
    # due scelte dell'AI fuori reparto e una dentro; l'ordine è per nome dell'ingrediente
    zucchina = await _ingrediente(db_session, "zucchina", IngredientCategory.VERDURA)
    pollo = await _ingrediente(db_session, "pollo", IngredientCategory.PESCE)
    manzo = await _ingrediente(db_session, "manzo", IngredientCategory.PESCE)
    senza_gruppo = await _ingrediente(db_session, "sale", IngredientCategory.ALTRO)
    for voce, codice in ((zucchina, "90001"), (pollo, "90001"), (manzo, "90002"), (senza_gruppo, "90001")):
        await apply_ai_choice(db_session, voce.id, codice)
    await db_session.commit()

    risposta = await logged_client.get("/api/v1/review/foods")

    assert risposta.status_code == 200
    assert risposta.json() == [
        {
            "ingredient_id": str(manzo.id), "ingredient_name": "manzo", "category": "pesce",
            "food": {"code": "90002", "name_fr": "Boeuf, cru", "group_fr": "viandes crues"},
        },
        {
            "ingredient_id": str(pollo.id), "ingredient_name": "pollo", "category": "pesce",
            "food": {"code": "90001", "name_fr": "Tomate, crue", "group_fr": "légumes"},
        },
    ]
    assert (await logged_client.get("/api/v1/review/counts")).json()["foods"] == 2

    # la stessa scelta fatta a mano esce dall'elenco
    await logged_client.put(
        f"/api/v1/ingredients/{pollo.id}/nutrition", json={"ciqual_code": "90001"}
    )
    elenco = (await logged_client.get("/api/v1/review/foods")).json()
    assert [voce["ingredient_name"] for voce in elenco] == ["manzo"]
    assert (await logged_client.get("/api/v1/review/counts")).json()["foods"] == 1


async def test_una_voce_su_un_non_alimentare_non_si_rivede(db_session, logged_client, sostituto):
    detersivo = await _ingrediente(db_session, "detersivo", IngredientCategory.CASA)
    await repo.store_ai_answer(
        db_session, detersivo.id, SALATO,
        Answer(SubstitutionVerdict.SUBSTITUTES, ((sostituto.id, None),)),
    )

    elenco = await logged_client.get("/api/v1/review/substitutes")
    conti = await logged_client.get("/api/v1/review/counts")

    assert elenco.json() == {"total": 0, "voices": []}
    assert conti.json()["substitutes"] == 0


async def test_le_rotte_di_revisione_chiedono_l_accesso(client):
    for percorso in ("counts", "substitutes", "foods"):
        assert (await client.get(f"/api/v1/review/{percorso}")).status_code == 401
