"""I sostituti nella scheda di un ingrediente (R5): i contesti, la voce dell'AI da
rivedere, la voce scritta a mano, le correzioni delle ricette."""

import uuid

import pytest
import pytest_asyncio
from sqlalchemy import select

from app.db.models.ingredient import Ingredient, IngredientCategory
from app.db.models.recipe import RecipeSource
from app.domain.substitutions import SubstitutionContext, SubstitutionVerdict
from app.repositories import substitutions as repo
from app.repositories.recipes import create_recipe
from app.repositories.substitutions import Answer
from app.db.models.llm_call import LlmCall
from app.services.llm import LLM_FAILURE_NOTICES, LlmFailureKind
from llm_fakes import FakeLlm

SALATO = SubstitutionContext.SAVORY


@pytest_asyncio.fixture
async def burro(db_session):
    def voce(nome: str, reparto: str) -> Ingredient:
        return Ingredient(name=nome, display_name=nome.capitalize(), category=reparto)

    voci = {
        "burro": voce("burro", IngredientCategory.LATTICINI),
        "margarina": voce("margarina", IngredientCategory.CONDIMENTI),
        "detersivo": voce("detersivo", IngredientCategory.CASA),
    }
    db_session.add_all(voci.values())
    await db_session.flush()
    ricette = []
    for titolo, categoria in (("Pollo al burro", "Secondi piatti"), ("Biscotti", "Dolci"), ("Torta", "Dolci")):
        ricette.append(
            await create_recipe(
                db_session, title=titolo, description=None, instructions="Cuoci.", servings=2,
                source=RecipeSource.MANUAL, source_ref=None,
                ingredients=[(voci["burro"].id, "primary", None, None)], embedding=None,
                category=categoria,
            )
        )
    return voci, ricette


async def test_la_scheda_ha_un_contesto_per_dove_compare(db_session, logged_client, burro):
    voci, ricette = burro
    await repo.store_ai_answer(
        db_session, voci["burro"].id, SALATO,
        Answer(SubstitutionVerdict.SUBSTITUTES, ((voci["margarina"].id, "metà dose"),)),
    )
    await repo.write_override(
        db_session, ricette[1].id, voci["burro"].id, Answer(SubstitutionVerdict.OMIT)
    )

    risposta = await logged_client.get(f"/api/v1/ingredients/{voci['burro'].id}/substitutes")

    assert risposta.status_code == 200
    assert risposta.json() == {
        "ingredient_id": str(voci["burro"].id),
        "recipe_overrides": 1,
        "ai_failed": False,
        "ai_notice": None,
        "contexts": [
            {"context": "salato", "recipes": 1, "verdict": "substitutes", "decided_by": "ai",
             "substitutes": [{"ingredient_id": str(voci["margarina"].id), "name": "margarina", "note": "metà dose"}]},
            {"context": "dolce", "recipes": 2, "verdict": None, "decided_by": None, "substitutes": []},
        ],
    }


async def test_va_bene_cosi_fa_la_voce_scritta_a_mano(db_session, logged_client, burro):
    voci, _ = burro
    await repo.store_ai_answer(db_session, voci["burro"].id, SALATO, Answer(SubstitutionVerdict.OMIT))

    risposta = await logged_client.put(
        f"/api/v1/ingredients/{voci['burro'].id}/substitutes/salato",
        json={"verdict": "omit", "substitutes": []},
    )

    assert risposta.status_code == 200
    salato = risposta.json()["contexts"][0]
    assert (salato["context"], salato["verdict"], salato["decided_by"]) == ("salato", "omit", "human")


async def test_la_voce_dolce_si_scrive_dove_non_c_era(logged_client, burro):
    voci, _ = burro

    risposta = await logged_client.put(
        f"/api/v1/ingredients/{voci['burro'].id}/substitutes/dolce",
        json={"verdict": "substitutes", "substitutes": [{"ingredient_id": str(voci["margarina"].id), "note": None}]},
    )

    dolce = risposta.json()["contexts"][1]
    assert (dolce["context"], dolce["decided_by"], [s["name"] for s in dolce["substitutes"]]) == (
        "dolce", "human", ["margarina"],
    )


async def test_i_rifiuti(logged_client, burro):
    voci, _ = burro
    base = f"/api/v1/ingredients/{voci['burro'].id}/substitutes"

    assert (await logged_client.put(f"{base}/speziato", json={"verdict": "omit"})).status_code == 422
    se_stesso = await logged_client.put(
        f"{base}/salato",
        json={"verdict": "substitutes", "substitutes": [{"ingredient_id": str(voci["burro"].id)}]},
    )
    assert (se_stesso.status_code, se_stesso.json()["detail"]) == (
        422, "«Burro» non può sostituire sé stesso: scegli un altro ingrediente.",
    )
    detersivo = await logged_client.put(
        f"/api/v1/ingredients/{voci['detersivo'].id}/substitutes/salato", json={"verdict": "omit"}
    )
    assert (detersivo.status_code, detersivo.json()["detail"]) == (
        422, "«Detersivo» non è un alimento: non ha sostituti.",
    )
    for metodo, corpo in (("get", None), ("put", {"verdict": "omit"})):
        url = f"/api/v1/ingredients/{uuid.uuid4()}/substitutes" + ("/salato" if metodo == "put" else "")
        risposta = await getattr(logged_client, metodo)(url, **({"json": corpo} if corpo else {}))
        assert (risposta.status_code, risposta.json()["detail"]) == (404, "ingrediente inesistente")


async def test_un_non_alimentare_non_ha_contesti(logged_client, burro):
    voci, _ = burro
    corpo = (await logged_client.get(f"/api/v1/ingredients/{voci['detersivo'].id}/substitutes")).json()
    assert (corpo["contexts"], corpo["recipe_overrides"]) == ([], 0)


@pytest.fixture
def con_chiave(monkeypatch):
    from app.core.config import get_settings

    get_settings.cache_clear()
    monkeypatch.setenv("ANTHROPIC_API_KEY", "chiave-finta")
    yield
    get_settings.cache_clear()


def _ask(voci, contesto="salato"):
    return f"/api/v1/ingredients/{voci['burro'].id}/substitutes/{contesto}/ask"


async def test_chiedi_all_ai_scrive_la_voce(
    db_session, logged_client, burro, con_chiave, monkeypatch
):
    voci, _ = burro
    finto = FakeLlm({"esito": "sostituti", "sostituti": [{"nome": "margarina", "nota": ""}]})
    monkeypatch.setattr("app.services.substitutions.open_client", lambda: finto)

    risposta = await logged_client.post(_ask(voci))

    assert risposta.status_code == 200
    corpo = risposta.json()
    assert (corpo["ai_failed"], corpo["ai_notice"]) == (False, None)
    salato = next(c for c in corpo["contexts"] if c["context"] == "salato")
    assert (salato["verdict"], salato["decided_by"]) == ("substitutes", "ai")
    assert [s["name"] for s in salato["substitutes"]] == ["margarina"]
    assert finto.options == [{"timeout": 45.0, "max_retries": 1}]
    chiamate = (await db_session.execute(select(LlmCall.call_site))).scalars().all()
    assert chiamate == ["ingredient_substitutes"]


async def test_chiedi_all_ai_non_chiama_se_la_voce_c_e_gia(
    db_session, logged_client, burro, con_chiave, monkeypatch
):
    voci, _ = burro
    await repo.store_ai_answer(db_session, voci["burro"].id, SALATO, Answer(SubstitutionVerdict.OMIT))
    finto = FakeLlm()
    monkeypatch.setattr("app.services.substitutions.open_client", lambda: finto)

    corpo = (await logged_client.post(_ask(voci))).json()

    assert finto.bodies == []
    assert corpo["ai_failed"] is False
    assert corpo["contexts"][0]["verdict"] == "omit"


async def test_chiedi_all_ai_senza_chiave_dice_perche(
    db_session, logged_client, burro, monkeypatch
):
    from app.core.config import get_settings

    get_settings.cache_clear()
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    voci, _ = burro

    risposta = await logged_client.post(_ask(voci))

    assert risposta.status_code == 200
    corpo = risposta.json()
    assert corpo["ai_failed"] is True
    assert corpo["ai_notice"] == LLM_FAILURE_NOTICES[LlmFailureKind.NOT_CONFIGURED]
    assert corpo["contexts"][0]["verdict"] is None
    assert (await db_session.execute(select(LlmCall))).scalars().all() == []
    get_settings.cache_clear()


async def test_chiedi_all_ai_rifiuta_un_non_alimentare(logged_client, burro, con_chiave):
    voci, _ = burro
    risposta = await logged_client.post(
        f"/api/v1/ingredients/{voci['detersivo'].id}/substitutes/salato/ask"
    )
    assert risposta.status_code == 422
    assert "non è un alimento" in risposta.json()["detail"]


async def test_chiedi_all_ai_un_ingrediente_che_non_c_e(logged_client, con_chiave):
    risposta = await logged_client.post(f"/api/v1/ingredients/{uuid.uuid4()}/substitutes/salato/ask")
    assert risposta.status_code == 404


async def test_chiedi_all_ai_oltre_la_scadenza_lascia_la_strada_a_mano(
    db_session, logged_client, burro, con_chiave, monkeypatch
):
    """Come in una ricetta: allo scadere della rotta la risposta è quella di un guasto,
    con la sua frase, e la chiamata partita ha la sua riga, fallita e senza costo
    (decisione 7 del piano 2026-12-14)."""
    import asyncio

    from app.core.config import get_settings
    from app.services.substitutions import TOO_SLOW_NOTICE

    class Lento(FakeLlm):
        async def answer(self, body: dict) -> object:
            await asyncio.sleep(30)
            return await super().answer(body)

    voci, _ = burro
    # le impostazioni rifiutano una scadenza sotto il caso peggiore di una chiamata: qui
    # si abbassa, per provare la scadenza in un secondo e non in un minuto e mezzo
    monkeypatch.setattr("app.services.llm.profile_worst_seconds", lambda profile, settings: 0.5)
    monkeypatch.setenv("LLM_SYNC_DEADLINE_SECONDS", "1.0")
    get_settings.cache_clear()
    finto = Lento({"esito": "sostituti", "sostituti": [{"nome": "margarina", "nota": ""}]})
    monkeypatch.setattr("app.services.substitutions.open_client", lambda: finto)

    risposta = await logged_client.post(_ask(voci))

    assert risposta.status_code == 200
    corpo = risposta.json()
    assert (corpo["ai_failed"], corpo["ai_notice"]) == (True, TOO_SLOW_NOTICE)
    assert corpo["contexts"][0]["verdict"] is None
    righe = (
        await db_session.execute(select(LlmCall.call_site, LlmCall.ok, LlmCall.cost_usd))
    ).all()
    assert [tuple(r) for r in righe] == [("ingredient_substitutes", False, None)]
