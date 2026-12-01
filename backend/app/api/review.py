"""Quel che da rivedere resta in coda: le letture dell'Anagrafica («Da rivedere»).

L'ordine delle voci lo decide il server (le più usate prima, `ai_voices_to_review`): il
frontend mostra l'elenco com'è arriva. Si legge soltanto; «Va bene così» e «Correggi»
passano dalle rotte che esistono già, sulla scheda dell'ingrediente.
"""

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_session
from app.core.security import require_session
from app.repositories.substitutions import ai_voices_to_review, visible_options
from app.schemas.review import ReviewCountsOut, ReviewSubstitutesOut, ReviewVoiceOut
from app.schemas.substitution import SubstituteOut

router = APIRouter(
    prefix="/api/v1/review", tags=["review"], dependencies=[Depends(require_session)]
)


@router.get("/counts", response_model=ReviewCountsOut)
async def counts(session: AsyncSession = Depends(get_session)) -> ReviewCountsOut:
    # il totale delle voci è lo stesso insieme dell'elenco; una riga sola basta a leggerlo
    total, _ = await ai_voices_to_review(session, 0, 0)
    return ReviewCountsOut(substitutes=total, foods=0)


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
