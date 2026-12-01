"""Le letture della revisione: quel che l'AI ha deciso e una persona non ha ancora guardato."""

import uuid

from pydantic import BaseModel

from app.schemas.nutrition import CiqualFoodOut
from app.schemas.substitution import ContextSubstitutionOut


class ReviewCountsOut(BaseModel):
    substitutes: int
    foods: int


class ReviewVoiceOut(ContextSubstitutionOut):
    ingredient_id: uuid.UUID
    ingredient_name: str
    display_name: str


class ReviewSubstitutesOut(BaseModel):
    # tutte le voci da rivedere, non solo quelle di questa pagina
    total: int
    voices: list[ReviewVoiceOut]


class ReviewFoodOut(BaseModel):
    ingredient_id: uuid.UUID
    ingredient_name: str
    category: str
    food: CiqualFoodOut
