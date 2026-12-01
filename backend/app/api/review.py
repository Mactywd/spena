"""Quel che da rivedere resta in coda: le letture dell'Anagrafica («Da rivedere»).

L'ordine delle voci lo decide il server (le più usate prima, `ai_voices_to_review`): il
frontend mostra l'elenco com'è arriva. Si legge soltanto; «Va bene così» e «Correggi»
passano dalle rotte che esistono già, sulla scheda dell'ingrediente.
"""

from fastapi import APIRouter, Depends, Query
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_session
from app.core.security import require_session
from app.db.models.ingredient import Ingredient
from app.db.models.nutrition import CiqualFood, IngredientNutrition, NutritionDecider
from app.domain.ciqual_check import food_fits_category
from app.repositories.substitutions import ai_voices_to_review, visible_options
from app.schemas.nutrition import CiqualFoodOut
from app.schemas.review import (
    ReviewCountsOut,
    ReviewFoodOut,
    ReviewSubstitutesOut,
    ReviewVoiceOut,
)
from app.schemas.substitution import SubstituteOut

router = APIRouter(
    prefix="/api/v1/review", tags=["review"], dependencies=[Depends(require_session)]
)


async def _foods_to_check(session: AsyncSession) -> list[ReviewFoodOut]:
    """Le scelte dell'AI con un codice il cui gruppo non sta nel reparto, per nome.

    Una query e il filtro in Python: la regola sta in un posto solo, `food_fits_category`.
    """
    rows = await session.execute(
        select(
            Ingredient.id,
            Ingredient.name,
            Ingredient.category,
            CiqualFood.code,
            CiqualFood.name_fr,
            CiqualFood.group_fr,
        )
        .join(IngredientNutrition, IngredientNutrition.ingredient_id == Ingredient.id)
        .join(CiqualFood, CiqualFood.code == IngredientNutrition.ciqual_code)
        .where(IngredientNutrition.decided_by == NutritionDecider.AI)
        .order_by(Ingredient.name, Ingredient.id)
    )
    return [
        ReviewFoodOut(
            ingredient_id=ingredient_id,
            ingredient_name=name,
            category=category,
            food=CiqualFoodOut(code=code, name_fr=name_fr, group_fr=group_fr),
        )
        for ingredient_id, name, category, code, name_fr, group_fr in rows
        if food_fits_category(category, group_fr) is False
    ]


@router.get("/counts", response_model=ReviewCountsOut)
async def counts(session: AsyncSession = Depends(get_session)) -> ReviewCountsOut:
    # il totale delle voci legge lo stesso insieme dell'elenco, senza caricarne le righe
    total, _ = await ai_voices_to_review(session, 0, 0)
    return ReviewCountsOut(substitutes=total, foods=len(await _foods_to_check(session)))


@router.get("/substitutes", response_model=ReviewSubstitutesOut)
async def substitutes(
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=50, ge=1, le=50),
    session: AsyncSession = Depends(get_session),
) -> ReviewSubstitutesOut:
    total, voices = await ai_voices_to_review(session, offset, limit)
    return ReviewSubstitutesOut(
        total=total,
        voices=[
            ReviewVoiceOut(
                ingredient_id=voice.row.ingredient_id,
                ingredient_name=voice.ingredient_name,
                display_name=voice.display_name,
                context=voice.row.context,
                recipes=voice.recipes,
                verdict=voice.row.verdict,
                decided_by=voice.row.decided_by,
                substitutes=[
                    SubstituteOut(
                        ingredient_id=option.substitute_id,
                        name=option.substitute.name,
                        note=option.note,
                    )
                    for option in visible_options(voice.row)
                ],
            )
            for voice in voices
        ],
    )


@router.get("/foods", response_model=list[ReviewFoodOut])
async def foods(session: AsyncSession = Depends(get_session)) -> list[ReviewFoodOut]:
    # l'elenco intero: sono decine, non migliaia
    return await _foods_to_check(session)
