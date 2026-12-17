"""La coda dell'import contesa fra l'AI e la persona (decisione 6 del piano
`2026-12-14-ricette-senza-lavoro-perso`): il termine va a chi committa per primo, e
l'altro lo sa. L'AI salta un termine deciso a mano mentre lei rispondeva; la persona,
su un termine che l'AI ha deciso intanto, riceve un 409 con la strada.

Su un database suo, con i dati committati, come `test_meal_lock.py`, da cui vengono
`maker`, `_client` e `_aspetta`: il `FOR UPDATE` si vede solo fra due transazioni vere.
"""

import asyncio
import json
from datetime import UTC, datetime

import pytest
from sqlalchemy import func, select

from app.db.models.ingredient import IngredientAlias, IngredientCategory
from app.db.models.recipe_import import GIALLOZAFFERANO, ImportTerm, TermDecision
from app.repositories.imports import lock_term
from app.repositories.ingredients import create_ingredient, remember_alias
from app.services.recipe_import.decide import decide_terms
from app.services.recipe_import.manual import ManualDecision, decide_by_hand
from db.test_meal_lock import _aspetta, _client, maker  # noqa: F401 (`maker` è una fixture)
from llm_fakes import ScriptedLlm, llm_map, user_of


@pytest.fixture(autouse=True)
def chiave(monkeypatch):
    from app.core.config import get_settings

    get_settings.cache_clear()
    monkeypatch.setenv("ANTHROPIC_API_KEY", "chiave-finta")
    yield
    get_settings.cache_clear()


async def _coda(maker):
    """«pasta» e due termini in coda, «Rigatoni» e «Speck», committati."""
    async with maker() as setup:
        pasta = await create_ingredient(
            setup, name="pasta", display_name="Pasta", category=IngredientCategory.CEREALI
        )
        rigatoni, speck = (
            ImportTerm(
                source=GIALLOZAFFERANO, term_key=key, display_name=nome,
                occurrences=1, decision=TermDecision.PENDING,
            )
            for key, nome in (("k-rigatoni", "Rigatoni"), ("k-speck", "Speck"))
        )
        setup.add_all([rigatoni, speck])
        await setup.commit()
        return pasta.id, rigatoni.id, speck.id


async def _alias(session, nome: str) -> int:
    return (
        await session.execute(
            select(func.count()).select_from(IngredientAlias).where(IngredientAlias.alias == nome)
        )
    ).scalar_one()


class ManoPrimaDiSpeck(ScriptedLlm):
    """Prima di rispondere per «Speck», la persona lo ignora a mano in un'altra sessione,
    e committa: la risposta dell'AI arriva dopo di lei."""

    def __init__(self, per_term, maker, speck_id) -> None:
        self._maker = maker
        self._speck_id = speck_id
        super().__init__(per_term)

    async def answer(self, body: dict) -> object:
        if json.loads(user_of(body)).get("termine") == "Speck":
            async with self._maker() as mano:
                term = await mano.get(ImportTerm, self._speck_id)
                await decide_by_hand(mano, term, ManualDecision(action="ignore"))
                await mano.commit()
        return await super().answer(body)


async def test_un_termine_deciso_a_mano_durante_il_giro_dell_ai_resta_della_persona(maker):
    _, rigatoni_id, speck_id = await _coda(maker)
    finto = ManoPrimaDiSpeck(
        {"Rigatoni": llm_map("pasta"), "Speck": llm_map("pasta")}, maker, speck_id
    )

    async with maker() as ai:
        terms = list(
            (
                await ai.execute(
                    select(ImportTerm)
                    .where(ImportTerm.id.in_([rigatoni_id, speck_id]))
                    .order_by(ImportTerm.display_name)
                )
            ).scalars()
        )
        esito = await decide_terms(ai, terms, client=finto)
        await ai.commit()

    async with maker() as check:
        speck = await check.get(ImportTerm, speck_id)
        assert (speck.decision, speck.decided_by) == (TermDecision.IGNORED, "human")
        assert speck.ingredient_id is None
        assert await _alias(check, "speck") == 0
        rigatoni = await check.get(ImportTerm, rigatoni_id)
        assert (rigatoni.decision, rigatoni.decided_by) == (TermDecision.MAPPED, "ai")

    assert esito.applied == 1
    assert esito.still_pending == 0


async def test_la_decisione_a_mano_aspetta_il_giro_dell_ai_e_poi_si_rifiuta(maker, monkeypatch):
    pasta_id, _, speck_id = await _coda(maker)

    async with _client(maker, monkeypatch) as c, maker() as a:
        term = await lock_term(a, speck_id)
        assert term is not None
        # come lo scrive la passata dell'AI
        term.decision = TermDecision.MAPPED
        term.ingredient_id = pasta_id
        term.created_ingredient = False
        term.role_override = None
        term.decided_by = "ai"
        term.decided_at = datetime.now(UTC)
        await remember_alias(a, pasta_id, term.display_name)
        await a.flush()

        mano = asyncio.create_task(
            c.post(f"/api/v1/imports/terms/{speck_id}/decision", json={"action": "ignore"})
        )
        await _aspetta(mano)
        await a.commit()
        risposta = await asyncio.wait_for(mano, 5)

    assert risposta.status_code == 409, risposta.text
    assert risposta.json()["detail"] == (
        "«Speck» è già stato deciso nel frattempo: lo trovi fra le decisioni, e da lì si annulla."
    )

    async with maker() as check:
        speck = await check.get(ImportTerm, speck_id)
        assert speck.decision == TermDecision.MAPPED
        assert speck.decided_by == "ai"
        assert speck.ingredient_id == pasta_id
        assert await _alias(check, "speck") == 1
