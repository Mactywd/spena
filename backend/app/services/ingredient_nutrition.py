"""Quale alimento CIQUAL dà i nutrienti a un ingrediente (S4, fetta 1).

L'unico posto che scrive `ingredient_nutrition`: la scelta a mano (Anagrafica, rotte di
`app/api/nutrition.py`) e quella dell'AI (`services/ciqual_match.py`). Non sta in
`registry.py` perché non tocca l'anagrafica — non rinomina, non sposta, non fonde — e
perché quel file lo cambiano altri piani della stessa notte (spec §4.16). Il rifiuto ha
la stessa forma di quelli dell'anagrafica: un codice e una frase da mostrare.

Tre stati (spec §4.5): nessuna riga = da decidere; `ciqual_code` NULL = «nessun alimento
adatto», deciso; un codice = quell'alimento. Una scelta a mano vince sempre: la scrive
anche sopra quella dell'AI, mentre l'AI scrive solo dove non c'è niente, e lo controlla
nella stessa INSERT (`ON CONFLICT DO NOTHING`). «Annulla la scelta» toglie la riga:
l'ingrediente torna da decidere, e l'AI lo riprenderà al giro dopo.
"""

import uuid
from dataclasses import dataclass
from enum import StrEnum

from sqlalchemy import String, delete, func, literal, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.ingredient import Ingredient
from app.db.models.nutrition import CiqualFood, IngredientNutrition, NutritionDecider
from app.domain.ciqual_check import food_fits_category
from app.domain.rules import IngredientKind
from app.repositories.ciqual import get_food

NON_FOOD_CODE = "non_food"
UNKNOWN_FOOD_CODE = "unknown_food"


class NutritionState(StrEnum):
    UNDECIDED = "undecided"
    NONE = "none"
    FOOD = "food"
    NON_FOOD = "non_food"


class NutritionRefusal(Exception):
    """Una scelta che non si può salvare così com'è, detta col suo perché."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass(frozen=True)
class NutritionView:
    state: NutritionState
    decided_by: str | None = None
    food: CiqualFood | None = None
    # una scelta dell'AI il cui gruppo CIQUAL non sta nel reparto (`domain/ciqual_check.py`)
    to_check: bool = False


async def _ingredient(session: AsyncSession, ingredient_id: uuid.UUID) -> Ingredient:
    ingredient = await session.get(Ingredient, ingredient_id)
    if ingredient is None:
        raise LookupError(f"nessun ingrediente {ingredient_id}")
    return ingredient


async def nutrition_of(session: AsyncSession, ingredient_id: uuid.UUID) -> NutritionView:
    ingredient = await _ingredient(session, ingredient_id)
    if ingredient.kind != IngredientKind.FOOD:
        return NutritionView(NutritionState.NON_FOOD)
    # le colonne e non l'oggetto: una INSERT … ON CONFLICT appena fatta non passa
    # dall'identity map, e un oggetto già in memoria sarebbe quello di prima
    row = (
        await session.execute(
            select(IngredientNutrition.ciqual_code, IngredientNutrition.decided_by).where(
                IngredientNutrition.ingredient_id == ingredient_id
            )
        )
    ).first()
    if row is None:
        return NutritionView(NutritionState.UNDECIDED)
    if row.ciqual_code is None:
        return NutritionView(NutritionState.NONE, row.decided_by)
    food = await get_food(session, row.ciqual_code)
    to_check = (
        row.decided_by == NutritionDecider.AI
        and food is not None
        and food_fits_category(ingredient.category, food.group_fr) is False
    )
    return NutritionView(NutritionState.FOOD, row.decided_by, food, to_check)


async def choose_food(
    session: AsyncSession, ingredient_id: uuid.UUID, code: str | None
) -> NutritionView:
    """La scelta a mano: un codice, o `None` per «nessun alimento adatto». Vince sempre."""
    ingredient = await _ingredient(session, ingredient_id)
    if ingredient.kind != IngredientKind.FOOD:
        raise NutritionRefusal(
            NON_FOOD_CODE,
            f"«{ingredient.display_name}» non è un alimento: non ha valori nutrizionali.",
        )
    if code is not None and await get_food(session, code) is None:
        raise NutritionRefusal(
            UNKNOWN_FOOD_CODE,
            "Questo alimento non è nella tabella CIQUAL caricata: cercane un altro.",
        )
    statement = pg_insert(IngredientNutrition).values(
        ingredient_id=ingredient_id,
        ciqual_code=code,
        decided_by=NutritionDecider.HUMAN,
        decided_at=func.now(),
    )
    await session.execute(
        statement.on_conflict_do_update(
            index_elements=[IngredientNutrition.ingredient_id],
            set_={
                "ciqual_code": statement.excluded.ciqual_code,
                "decided_by": statement.excluded.decided_by,
                "decided_at": statement.excluded.decided_at,
            },
        )
    )
    return await nutrition_of(session, ingredient_id)


async def forget_choice(session: AsyncSession, ingredient_id: uuid.UUID) -> NutritionView:
    """L'annullamento: la riga se ne va, e l'ingrediente torna da decidere."""
    await _ingredient(session, ingredient_id)
    await session.execute(
        delete(IngredientNutrition).where(IngredientNutrition.ingredient_id == ingredient_id)
    )
    return await nutrition_of(session, ingredient_id)


async def apply_ai_choice(
    session: AsyncSession, ingredient_id: uuid.UUID, code: str | None
) -> bool:
    """La scelta dell'AI, solo dove non c'è niente. `True` se l'ha scritta.

    Il controllo sta nella INSERT stessa: una scelta fatta a mano mentre il comando
    aspettava la risposta non si sovrascrive.

    Scrive solo se l'ingrediente esiste ancora ed è un alimento: il comando legge l'elenco
    degli ingredienti da decidere una volta per giro, e nel frattempo uno può essere stato
    eliminato, fuso in un altro o reso non alimentare dall'Anagrafica. Senza questa guardia
    la INSERT romperebbe la chiave esterna (il giro finirebbe in un errore) oppure lascerebbe
    una riga `ai` su un non alimento. Così non scrive niente e risponde `False`.
    """
    alive_food = select(
        literal(ingredient_id),
        literal(code, type_=String),
        literal(NutritionDecider.AI.value, type_=String),
    ).where(Ingredient.id == ingredient_id, Ingredient.kind == IngredientKind.FOOD)
    result = await session.execute(
        pg_insert(IngredientNutrition)
        .from_select(["ingredient_id", "ciqual_code", "decided_by"], alive_food)
        .on_conflict_do_nothing(index_elements=[IngredientNutrition.ingredient_id])
    )
    return result.rowcount == 1


async def inherit_choice(
    session: AsyncSession, winner_id: uuid.UUID, code: str | None, decided_by: str
) -> bool:
    """La scelta del perdente di una fusione, dove il vincitore non ne ha una. `True` se
    l'ha scritta.

    Passa solo una scelta vera (`code` non nullo), e solo dove la riga del vincitore non
    c'è, oppure è un «nessuno» deciso dall'AI: un «nessuno» deciso da una persona resta, e
    un codice del vincitore resta sempre (Mattia, 2026-11-23). Chi ha deciso passa con la
    scelta: una scelta dell'AI resta dell'AI, quindi da rivedere. La condizione sta
    nell'UPDATE stesso, come in `apply_ai_choice`, e vale solo per un alimento.
    """
    if code is None or decided_by not in (NutritionDecider.AI, NutritionDecider.HUMAN):
        return False
    alive_food = select(
        literal(winner_id),
        literal(code, type_=String),
        literal(decided_by, type_=String),
        func.now(),
    ).where(Ingredient.id == winner_id, Ingredient.kind == IngredientKind.FOOD)
    statement = pg_insert(IngredientNutrition).from_select(
        ["ingredient_id", "ciqual_code", "decided_by", "decided_at"], alive_food
    )
    result = await session.execute(
        statement.on_conflict_do_update(
            index_elements=[IngredientNutrition.ingredient_id],
            set_={
                "ciqual_code": statement.excluded.ciqual_code,
                "decided_by": statement.excluded.decided_by,
                "decided_at": statement.excluded.decided_at,
            },
            where=(IngredientNutrition.ciqual_code.is_(None))
            & (IngredientNutrition.decided_by == NutritionDecider.AI),
        )
    )
    return result.rowcount == 1
