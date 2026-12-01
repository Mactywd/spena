"""Le letture della revisione: quel che l'AI ha deciso e una persona non ha ancora guardato."""

import uuid

from pydantic import BaseModel

from app.schemas.substitution import ContextSubstitutionOut


class ReviewCountsOut(BaseModel):
    substitutes: int
    # arriva con «Alimenti da controllare»; finché la lettura non c'è, zero
    foods: int


class ReviewVoiceOut(ContextSubstitutionOut):
    ingredient_id: uuid.UUID
    ingredient_name: str
    display_name: str


class ReviewSubstitutesOut(BaseModel):
    # tutte le voci da rivedere, non solo quelle di questa pagina
    total: int
    voices: list[ReviewVoiceOut]
