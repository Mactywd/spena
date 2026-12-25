"""Un ingrediente cancellato mentre qualcuno lo mette in dispensa o in lista.

La cancellazione guarda gli usi e poi cancella: fra le due cose un'altra transazione poteva
aggiungerne uno, e la cancellazione finiva in un 500 (dispensa) o staccava in silenzio la
voce dal suo ingrediente (lista, `ON DELETE SET NULL`). Col lucchetto preso prima di
guardare, aspetta chi sta scrivendo e poi vede l'uso.

Due transazioni vere su un database suo, come `test_meal_lock.py`.
"""

import asyncio

import pytest

from app.db.models.ingredient import Ingredient, IngredientCategory
from app.db.models.pantry import PantryItem
from app.db.models.shopping import ShoppingListItem
from app.repositories.ingredients import create_ingredient, delete_ingredient_if_unused
from db.test_meal_lock import _aspetta, maker  # noqa: F401 (`maker` è una fixture)


@pytest.mark.parametrize("dove", ["dispensa", "lista"])
async def test_la_cancellazione_aspetta_chi_lo_sta_usando(maker, dove):
    async with maker() as setup:
        voce = await create_ingredient(
            setup, name="speck", display_name="Speck", category=IngredientCategory.CARNE
        )
        await setup.commit()

    async with maker() as scrive, maker() as cancella:
        riga = (
            PantryItem(ingredient_id=voce.id, status="available")
            if dove == "dispensa"
            else ShoppingListItem(
                raw_text="speck", ingredient_id=voce.id, status="pending", reason="manual"
            )
        )
        scrive.add(riga)
        await scrive.flush()

        attesa = asyncio.create_task(delete_ingredient_if_unused(cancella, voce.id))
        await _aspetta(attesa)
        await scrive.commit()
        assert await asyncio.wait_for(attesa, 5) is False
        await cancella.commit()

    async with maker() as check:
        assert await check.get(Ingredient, voce.id) is not None
        assert (await check.get(type(riga), riga.id)).ingredient_id == voce.id
