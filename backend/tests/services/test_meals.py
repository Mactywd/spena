import uuid
from datetime import UTC, date, datetime

import pytest
import pytest_asyncio
from sqlalchemy import select

from app.db.models.change_card import CardStatus, ChangeCard
from app.db.models.ingredient import Ingredient, IngredientCategory
from app.db.models.meal import Meal
from app.db.models.pantry import PantryItem
from app.db.models.recipe import Recipe
from app.domain.meal_chat import can_chat
from app.domain.meals import MealSlot, MealStatus
from app.domain.rules import PantryStatus
from app.repositories.meals import (
    get_meal,
    leftover_candidates,
    meal_at,
    meal_of_recipe,
    meals_between,
)
from app.repositories.recipes import create_recipe, get_recipe
from app.services.change_cards import (
    PantryProposal,
    apply_card,
    open_cards_for_meals,
    propose_card,
)
from app.services.meals import (
    MEAL_GONE_MESSAGE,
    MealRefusal,
    MealRefusalCode,
    check_can_take_recipe,
    copy_recipe_to_meal,
    create_meal,
    delete_meal,
    link_recipe,
    release_recipe,
    update_meal,
)
from app.services.recipe_jobs import NOT_WRITTEN_NOTICE

L, D = MealSlot.LUNCH, MealSlot.DINNER


def d(n: int) -> date:
    return date(2026, 11, n)


@pytest_asyncio.fixture
async def frittata(db_session):
    uova = Ingredient(name="uova", display_name="Uova", category=IngredientCategory.LATTICINI)
    zucchine = Ingredient(
        name="zucchine", display_name="Zucchine", category=IngredientCategory.VERDURA
    )
    db_session.add_all([uova, zucchine])
    await db_session.flush()
    return await create_recipe(
        db_session,
        title="Frittata", description="Con le zucchine", instructions="Sbatti. Cuoci.",
        servings=2, source="dataset", source_ref="https://example.test/frittata",
        ingredients=[
            (uova.id, "primary", "4", "grandi"),
            (zucchine.id, "secondary", "200 g", None),
        ],
        embedding=[0.5] * 384, cost=2, category="Secondi",
        image_url="https://example.test/f.jpg", prep_minutes=10, cook_minutes=15,
    )


async def with_copy(session, source, meal, *, in_book=False):
    copy = await copy_recipe_to_meal(session, meal, source)
    if in_book:
        copy.in_book = True
        await session.flush()
    return copy


async def fresh(session, recipe_id):
    recipe = await session.get(Recipe, recipe_id)
    await session.refresh(recipe)  # dal database, non dalla memoria
    return recipe


async def test_un_pasto_scritto_a_mano_nasce_ufficiale(db_session):
    m = await create_meal(db_session, day=d(10), slot=D, dish="Pizza")
    loaded = await get_meal(db_session, m.id)
    assert loaded.status == "official"
    assert loaded.away is False
    assert loaded.recipe_id is None


async def test_un_posto_occupato_rifiuta_e_nomina_chi_c_e(db_session):
    first = await create_meal(db_session, day=d(10), slot=D, dish="Pizza")
    with pytest.raises(MealRefusal) as exc:
        await create_meal(db_session, day=d(10), slot=D, dish="Pasta")
    assert exc.value.code == MealRefusalCode.SLOT_TAKEN
    assert exc.value.occupant.id == first.id
    assert exc.value.message == "C'è già «Pizza» in questo posto."


async def test_sostituire_toglie_il_vecchio_e_archivia_la_sua_ricetta_fuori_dal_ricettario(
    db_session, frittata
):
    old = await create_meal(db_session, day=d(10), slot=D, dish="Frittata")
    copy = await with_copy(db_session, frittata, old)
    old_id = old.id
    new = await create_meal(db_session, day=d(10), slot=D, dish="Pasta", replace=True)
    assert await get_meal(db_session, old_id) is None
    assert (await fresh(db_session, copy.id)).archived_at is not None
    assert (await meal_at(db_session, d(10), D)).id == new.id


async def test_un_avanzo_viene_da_un_pasto_prima(db_session):
    dinner = await create_meal(db_session, day=d(10), slot=D, dish="Lasagne")
    left = await create_meal(
        db_session, day=d(11), slot=L, dish="Lasagne di ieri", leftover_of_id=dinner.id
    )
    assert (await get_meal(db_session, left.id)).leftover_of_id == dinner.id


async def test_un_avanzo_rifiutato(db_session):
    # le origini diverse, per un avanzo al pranzo dell'11
    after = await create_meal(db_session, day=d(11), slot=D, dish="Dopo")
    base = await create_meal(db_session, day=d(9), slot=D, dish="Base")
    is_left = await create_meal(
        db_session, day=d(10), slot=L, dish="Avanzo", leftover_of_id=base.id
    )
    away = await create_meal(db_session, day=d(10), slot=D, dish="Ristorante", away=True)
    for origin in (after.id, is_left.id, away.id, uuid.uuid4()):
        with pytest.raises(MealRefusal) as exc:
            await create_meal(
                db_session, day=d(11), slot=L, dish="Avanzo?", leftover_of_id=origin
            )
        assert exc.value.code == MealRefusalCode.BAD_LEFTOVER
    assert await meal_at(db_session, d(11), L) is None


async def test_spostare_su_un_posto_vuoto(db_session):
    m = await create_meal(db_session, day=d(10), slot=D, dish="Pizza")
    await update_meal(db_session, m, {"day": d(13), "slot": "lunch"})
    assert (await meal_at(db_session, d(13), L)).id == m.id
    assert await meal_at(db_session, d(10), D) is None


async def test_spostare_su_un_posto_occupato_chiede_la_sostituzione_e_poi_sostituisce(
    db_session,
):
    m = await create_meal(db_session, day=d(10), slot=D, dish="Pizza")
    other = await create_meal(db_session, day=d(13), slot=L, dish="Pasta")
    other_id = other.id
    with pytest.raises(MealRefusal) as exc:
        await update_meal(db_session, m, {"day": d(13), "slot": "lunch"})
    assert exc.value.code == MealRefusalCode.SLOT_TAKEN
    assert exc.value.occupant.id == other_id
    assert (await meal_at(db_session, d(10), D)).id == m.id
    assert (await meal_at(db_session, d(13), L)).id == other_id
    await update_meal(db_session, m, {"day": d(13), "slot": "lunch"}, replace=True)
    assert await get_meal(db_session, other_id) is None
    assert (await meal_at(db_session, d(13), L)).id == m.id


async def test_fuori_casa_tiene_la_ricetta_e_toglie_l_avanzo(db_session, frittata):
    origin = await create_meal(db_session, day=d(10), slot=D, dish="Frittata")
    copy = await with_copy(db_session, frittata, origin)
    recipe_id = copy.id
    left = await create_meal(
        db_session, day=d(11), slot=L, dish="Frittata fredda", leftover_of_id=origin.id
    )
    await update_meal(db_session, origin, {"away": True})
    assert (await get_meal(db_session, origin.id)).recipe_id == recipe_id
    assert (await fresh(db_session, recipe_id)).archived_at is None
    assert (await get_meal(db_session, left.id)).leftover_of_id is None


async def test_tornare_a_casa_rimette_la_ricetta(db_session, frittata):
    m = await create_meal(db_session, day=d(10), slot=D, dish="Frittata")
    copy = await with_copy(db_session, frittata, m)
    await update_meal(db_session, m, {"away": True})
    back = await update_meal(db_session, m, {"away": False})
    assert back.away is False
    assert back.recipe_id == copy.id
    assert can_chat(back) is True


async def test_eliminare_un_pasto_fuori_casa_archivia_la_ricetta_nascosta(db_session, frittata):
    m = await create_meal(db_session, day=d(10), slot=D, dish="Frittata")
    copy = await with_copy(db_session, frittata, m)
    await update_meal(db_session, m, {"away": True})
    await delete_meal(db_session, m)
    assert (await fresh(db_session, copy.id)).archived_at is not None


async def test_un_pasto_fuori_casa_non_riceve_una_ricetta_nuova(db_session):
    # guarda il vincolo tolto dalla 0024: senza la CHECK, il rifiuto sta solo qui
    m = await create_meal(db_session, day=d(10), slot=D, dish="Fuori", away=True)
    with pytest.raises(MealRefusal) as exc:
        check_can_take_recipe(m)
    assert exc.value.code == MealRefusalCode.NO_RECIPE_HERE


async def test_un_avanzo_che_va_fuori_casa_perde_il_legame_e_l_origine_resta(db_session):
    origin = await create_meal(db_session, day=d(10), slot=D, dish="Frittata")
    left = await create_meal(
        db_session, day=d(11), slot=L, dish="Frittata fredda", leftover_of_id=origin.id
    )
    await update_meal(db_session, left, {"away": True})
    assert (await get_meal(db_session, left.id)).leftover_of_id is None
    assert (await get_meal(db_session, origin.id)) is not None


async def test_un_pasto_fuori_casa_si_crea_senza_legame_d_avanzo(db_session):
    origin = await create_meal(db_session, day=d(10), slot=D, dish="Frittata")
    m = await create_meal(
        db_session, day=d(11), slot=L, dish="Ristorante", away=True, leftover_of_id=origin.id
    )
    assert (await get_meal(db_session, m.id)).leftover_of_id is None


async def test_fuori_casa_lascia_nel_ricettario_la_ricetta_salvata(db_session, frittata):
    m = await create_meal(db_session, day=d(10), slot=D, dish="Frittata")
    copy = await with_copy(db_session, frittata, m, in_book=True)
    await update_meal(db_session, m, {"away": True})
    kept = await fresh(db_session, copy.id)
    assert kept.archived_at is None
    assert kept.in_book is True


async def test_fuori_casa_scollega_gli_avanzi_che_venivano_dal_pasto(db_session):
    # ruling A-R2
    origin = await create_meal(db_session, day=d(10), slot=D, dish="Lasagne")
    left = await create_meal(
        db_session, day=d(11), slot=L, dish="Lasagne di ieri", leftover_of_id=origin.id
    )
    await update_meal(db_session, origin, {"away": True})
    again = await get_meal(db_session, left.id)
    assert again.leftover_of_id is None
    assert again.dish == "Lasagne di ieri"


async def test_una_bozza_diventa_ufficiale_e_non_torna_indietro(db_session):
    m = await create_meal(db_session, day=d(10), slot=D, dish="Idea", status=MealStatus.DRAFT)
    assert (await get_meal(db_session, m.id)).status == "draft"
    await update_meal(db_session, m, {"status": "official"})
    assert (await get_meal(db_session, m.id)).status == "official"
    with pytest.raises(MealRefusal) as exc:
        await update_meal(db_session, m, {"status": "draft"})
    assert exc.value.code == MealRefusalCode.STAYS_OFFICIAL


async def test_eliminare_archivia_la_ricetta_fuori_dal_ricettario(db_session, frittata):
    m = await create_meal(db_session, day=d(10), slot=D, dish="Frittata")
    copy = await with_copy(db_session, frittata, m)
    mid = m.id
    await delete_meal(db_session, m)
    assert await get_meal(db_session, mid) is None
    assert (await fresh(db_session, copy.id)).archived_at is not None


async def test_eliminare_lascia_la_ricetta_del_ricettario(db_session, frittata):
    m = await create_meal(db_session, day=d(10), slot=D, dish="Frittata")
    copy = await with_copy(db_session, frittata, m, in_book=True)
    await delete_meal(db_session, m)
    kept = await fresh(db_session, copy.id)
    assert kept.archived_at is None
    assert kept.in_book is True


async def test_eliminare_il_pasto_d_origine_lascia_l_avanzo_senza_legame(db_session):
    origin = await create_meal(db_session, day=d(10), slot=D, dish="Lasagne")
    left = await create_meal(
        db_session, day=d(11), slot=L, dish="Lasagne di ieri", leftover_of_id=origin.id
    )
    await delete_meal(db_session, origin)
    again = await get_meal(db_session, left.id)
    assert again is not None
    assert again.leftover_of_id is None
    assert again.dish == "Lasagne di ieri"


async def test_la_copia_e_una_ricetta_nuova_fuori_dal_ricettario(db_session, frittata):
    m = await create_meal(db_session, day=d(10), slot=D, dish="Frittata")
    copy = await copy_recipe_to_meal(db_session, m, frittata)
    copy = await get_recipe(db_session, copy.id)
    await db_session.refresh(copy)
    src = await get_recipe(db_session, frittata.id)
    assert copy.id != src.id
    assert copy.in_book is False
    assert copy.source == "manual"
    assert copy.source_ref is None
    assert copy.derived_from_id is None
    for field in (
        "title", "description", "instructions", "servings", "category", "cost", "image_url",
        "prep_minutes", "cook_minutes",
    ):
        assert getattr(copy, field) == getattr(src, field)
    assert list(copy.embedding) == list(src.embedding)

    def lines(r):
        return sorted(
            (str(i.ingredient_id), i.role, i.quantity_text, i.note, i.quantity_value)
            for i in r.ingredients
        )

    assert lines(copy) == lines(src)
    assert (await get_meal(db_session, m.id)).recipe_id == copy.id


async def test_la_copia_non_tocca_l_originale(db_session, frittata):
    m = await create_meal(db_session, day=d(10), slot=D, dish="Frittata")
    before = sorted(
        (str(i.ingredient_id), i.role, i.quantity_text, i.note)
        for i in (await get_recipe(db_session, frittata.id)).ingredients
    )
    await copy_recipe_to_meal(db_session, m, frittata)
    src = await get_recipe(db_session, frittata.id)
    await db_session.refresh(src)
    after = sorted(
        (str(i.ingredient_id), i.role, i.quantity_text, i.note) for i in src.ingredients
    )
    assert after == before
    assert src.in_book is True
    assert await meal_of_recipe(db_session, src.id) is None


async def test_non_si_copia_una_ricetta_eliminata(db_session, frittata):
    m = await create_meal(db_session, day=d(10), slot=D, dish="Frittata")
    frittata.archived_at = datetime.now(UTC)
    await db_session.flush()
    with pytest.raises(MealRefusal) as exc:
        await copy_recipe_to_meal(db_session, m, frittata)
    assert exc.value.code == MealRefusalCode.RECIPE_ARCHIVED
    assert (await get_meal(db_session, m.id)).recipe_id is None


@pytest.mark.parametrize(
    ("case", "code", "message"),
    [
        ("has", MealRefusalCode.HAS_RECIPE, "Il pasto ha già una ricetta."),
        (
            "leftover", MealRefusalCode.NO_RECIPE_HERE,
            "Un avanzo usa la ricetta del pasto da cui viene.",
        ),
        ("away", MealRefusalCode.NO_RECIPE_HERE, "Un pasto fuori casa non ha una ricetta."),
        (
            "draft", MealRefusalCode.NO_RECIPE_HERE,
            "È una bozza: la ricetta arriva quando diventa ufficiale.",
        ),
    ],
)
async def test_chi_non_puo_ricevere_una_ricetta(db_session, frittata, case, code, message):
    if case == "has":
        m = await create_meal(db_session, day=d(10), slot=D, dish="Frittata")
        await copy_recipe_to_meal(db_session, m, frittata)
    elif case == "leftover":
        o = await create_meal(db_session, day=d(9), slot=D, dish="Base")
        m = await create_meal(db_session, day=d(10), slot=D, dish="Avanzo", leftover_of_id=o.id)
    elif case == "away":
        m = await create_meal(db_session, day=d(10), slot=D, dish="Fuori", away=True)
    else:
        m = await create_meal(db_session, day=d(10), slot=D, dish="Idea", status=MealStatus.DRAFT)
    with pytest.raises(MealRefusal) as exc:
        await copy_recipe_to_meal(db_session, m, frittata)
    assert exc.value.code == code
    assert exc.value.message == message
    with pytest.raises(MealRefusal):
        check_can_take_recipe(m)
    with pytest.raises(MealRefusal):
        await link_recipe(db_session, m, frittata)


async def test_collegare_una_ricetta_a_un_pasto_sparito_dice_il_messaggio_comune(
    db_session, frittata
):
    m = await create_meal(db_session, day=d(10), slot=D, dish="Frittata")
    await delete_meal(db_session, m)
    with pytest.raises(MealRefusal) as exc:
        await link_recipe(db_session, m, frittata)
    assert exc.value.message == MEAL_GONE_MESSAGE


async def test_gli_avanzi_possibili(db_session):
    await create_meal(db_session, day=d(7), slot=D, dish="Fuori finestra")
    nine = await create_meal(db_session, day=d(9), slot=D, dish="Nove")
    await create_meal(db_session, day=d(10), slot=L, dish="Fuori", away=True)
    await create_meal(db_session, day=d(10), slot=D, dish="Avanzo", leftover_of_id=nine.id)
    eleven = await create_meal(db_session, day=d(11), slot=L, dish="Undici")
    got = await leftover_candidates(db_session, d(11), D)
    assert [m.id for m in got] == [eleven.id, nine.id]


async def test_meals_between_in_ordine(db_session):
    a = await create_meal(db_session, day=d(10), slot=D, dish="a")
    b = await create_meal(db_session, day=d(11), slot=L, dish="b")
    c = await create_meal(db_session, day=d(10), slot=L, dish="c")
    await create_meal(db_session, day=d(17), slot=D, dish="fuori")
    got = await meals_between(db_session, d(10), d(16))
    assert [m.id for m in got] == [c.id, a.id, b.id]


async def test_le_scritture_restituiscono_un_pasto_serializzabile(db_session, frittata):
    # ruling A-R1: `recipe` e `leftover_of` sono lazy="raise"
    origin = await create_meal(db_session, day=d(9), slot=D, dish="Base")
    copy = await copy_recipe_to_meal(
        db_session, await create_meal(db_session, day=d(10), slot=D, dish="F"), frittata
    )
    created = await create_meal(
        db_session, day=d(11), slot=L, dish="Avanzo", leftover_of_id=origin.id
    )
    assert created.recipe is None
    assert created.leftover_of.id == origin.id
    moved = await update_meal(db_session, created, {"dish": "Avanzo 2"})
    assert moved.recipe is None and moved.leftover_of.id == origin.id
    # il pasto che riceve la copia ha `recipe` caricata sull'oggetto che chi chiama ha in mano
    m2 = await create_meal(db_session, day=d(12), slot=D, dish="G")
    got = await copy_recipe_to_meal(db_session, m2, frittata)
    assert m2.recipe.id == got.id
    assert copy.id != got.id


async def test_release_recipe_fuori_dal_ricettario_archivia(db_session, frittata):
    m = await create_meal(db_session, day=d(10), slot=D, dish="F")
    copy = await with_copy(db_session, frittata, m)
    await release_recipe(db_session, m)
    assert (await get_meal(db_session, m.id)).recipe_id is None
    assert (await fresh(db_session, copy.id)).archived_at is not None
    rows = (await db_session.execute(select(Meal))).scalars().all()
    assert len(rows) == 1


async def _lasagne_con_avanzi(db_session, *places):
    origin = await create_meal(db_session, day=d(9), slot=D, dish="Lasagne")
    lefts = [
        await create_meal(
            db_session, day=day, slot=slot, dish="Lasagne di ieri", leftover_of_id=origin.id
        )
        for day, slot in places
    ]
    return origin, lefts


async def test_spostare_il_pasto_dopo_il_suo_avanzo_chiede(db_session):
    origin, _ = await _lasagne_con_avanzi(db_session, (d(10), L))
    with pytest.raises(MealRefusal) as exc:
        await update_meal(db_session, origin, {"day": d(11)})
    assert exc.value.code == MealRefusalCode.LEFTOVER_AFTER
    assert exc.value.message == "Martedì pranzo è un suo avanzo."
    assert exc.value.leftovers == 1
    assert (await get_meal(db_session, origin.id)).day == d(9)


async def test_con_due_avanzi_la_frase_li_dice_tutti(db_session):
    origin, _ = await _lasagne_con_avanzi(db_session, (d(10), L), (d(10), D))
    with pytest.raises(MealRefusal) as exc:
        await update_meal(db_session, origin, {"day": d(11)})
    assert exc.value.message == "Martedì pranzo e martedì cena sono suoi avanzi."
    assert exc.value.leftovers == 2


async def test_con_tre_avanzi_la_frase_usa_la_virgola(db_session):
    origin, _ = await _lasagne_con_avanzi(db_session, (d(10), L), (d(10), D), (d(11), L))
    with pytest.raises(MealRefusal) as exc:
        await update_meal(db_session, origin, {"day": d(12)})
    assert exc.value.message == (
        "Martedì pranzo, martedì cena e mercoledì pranzo sono suoi avanzi."
    )
    assert exc.value.leftovers == 3


async def test_sposta_e_stacca_l_avanzo(db_session):
    origin, (left,) = await _lasagne_con_avanzi(db_session, (d(10), L))
    moved = await update_meal(db_session, origin, {"day": d(11)}, detach_leftovers=True)
    assert moved.day == d(11)
    again = await get_meal(db_session, left.id)
    assert again.leftover_of_id is None
    assert again.dish == "Lasagne di ieri"


async def test_stacca_solo_gli_avanzi_che_verrebbero_prima(db_session):
    origin, (early, late) = await _lasagne_con_avanzi(db_session, (d(10), L), (d(12), L))
    await update_meal(db_session, origin, {"day": d(11)}, detach_leftovers=True)
    assert (await get_meal(db_session, early.id)).leftover_of_id is None
    assert (await get_meal(db_session, late.id)).leftover_of_id == origin.id


async def test_spostare_prima_non_chiede_niente(db_session):
    origin, (left,) = await _lasagne_con_avanzi(db_session, (d(10), L))
    moved = await update_meal(db_session, origin, {"day": d(8), "slot": D})
    assert moved.day == d(8)
    assert (await get_meal(db_session, left.id)).leftover_of_id == origin.id


async def test_spostare_e_andare_fuori_casa_insieme_non_chiede(db_session):
    origin, (left,) = await _lasagne_con_avanzi(db_session, (d(10), L))
    moved = await update_meal(db_session, origin, {"day": d(11), "away": True})
    assert moved.away is True
    assert (await get_meal(db_session, left.id)).leftover_of_id is None


async def test_l_occupante_sostituito_che_e_un_avanzo_del_pasto_non_conta(db_session):
    # ruling B-R2: se `replace` elimina un avanzo del pasto spostato, quell'avanzo non si
    # considera (né nel rifiuto né nello stacco): non si scrive su una riga che sparisce
    origin, (left, other) = await _lasagne_con_avanzi(db_session, (d(11), L), (d(12), L))
    moved = await update_meal(db_session, origin, {"day": d(11), "slot": L}, replace=True)
    assert moved.day == d(11)
    assert await get_meal(db_session, left.id) is None
    assert (await get_meal(db_session, other.id)).leftover_of_id == origin.id
    # e con un secondo avanzo che verrebbe prima, il rifiuto conta solo quello che resta
    origin2 = await create_meal(db_session, day=d(8), slot=D, dish="Pizza")
    for day, slot in ((d(9), L), (d(9), D)):
        await create_meal(
            db_session, day=day, slot=slot, dish="Pizza fredda", leftover_of_id=origin2.id
        )
    with pytest.raises(MealRefusal) as exc:
        await update_meal(db_session, origin2, {"day": d(9), "slot": D}, replace=True)
    assert exc.value.leftovers == 1
    assert exc.value.message == "Lunedì pranzo è un suo avanzo."


# La finestra dell'avanzo nella scrittura (idee 33 e 35): «Lasagne» lunedì 9 cena, il suo
# avanzo martedì 10 pranzo
OUT_OF_REACH = (
    "Qui non può essere l'avanzo di «Lasagne» (lunedì cena): un avanzo viene dopo il suo "
    "pasto, entro 3 giorni."
)


async def test_un_avanzo_fuori_finestra_non_si_crea(db_session):
    lasagne = await create_meal(db_session, day=d(9), slot=D, dish="Lasagne")
    with pytest.raises(MealRefusal) as exc:
        await create_meal(
            db_session, day=d(13), slot=L, dish="Lasagne fredde", leftover_of_id=lasagne.id
        )
    assert exc.value.code == MealRefusalCode.BAD_LEFTOVER
    assert exc.value.message == (
        "Un avanzo viene da un pasto cucinato nei 3 giorni prima, che non sia a sua volta "
        "un avanzo."
    )
    assert await meal_at(db_session, d(13), L) is None


async def test_spostare_l_avanzo_prima_del_pasto_chiede(db_session):
    _, (left,) = await _lasagne_con_avanzi(db_session, (d(10), L))
    with pytest.raises(MealRefusal) as exc:
        await update_meal(db_session, left, {"day": d(9), "slot": "lunch"})
    assert exc.value.code == MealRefusalCode.ORIGIN_OUT_OF_REACH
    assert exc.value.message == OUT_OF_REACH
    again = await get_meal(db_session, left.id)
    assert (again.day, again.slot) == (d(10), "lunch")
    assert again.leftover_of_id is not None


async def test_spostare_l_avanzo_troppo_avanti_chiede(db_session):
    lasagne, (left,) = await _lasagne_con_avanzi(db_session, (d(10), L))
    with pytest.raises(MealRefusal) as exc:
        await update_meal(db_session, left, {"day": d(13)})
    assert exc.value.code == MealRefusalCode.ORIGIN_OUT_OF_REACH
    assert exc.value.message == OUT_OF_REACH
    again = await get_meal(db_session, left.id)
    assert again.day == d(10)
    assert again.leftover_of_id == lasagne.id


async def test_sposta_e_stacca_dal_pasto_d_origine(db_session):
    lasagne, (left,) = await _lasagne_con_avanzi(db_session, (d(10), L))
    moved = await update_meal(db_session, left, {"day": d(13)}, detach_origin=True)
    assert (moved.day, moved.slot) == (d(13), "lunch")
    assert moved.leftover_of_id is None
    assert moved.dish == "Lasagne di ieri"
    assert (await get_meal(db_session, lasagne.id)).day == d(9)


async def test_spostare_l_avanzo_dentro_la_finestra_non_chiede(db_session):
    lasagne, (left,) = await _lasagne_con_avanzi(db_session, (d(10), L))
    moved = await update_meal(db_session, left, {"day": d(11), "slot": "dinner"})
    assert (moved.day, moved.slot) == (d(11), "dinner")
    assert moved.leftover_of_id == lasagne.id


async def test_il_posto_occupato_viene_prima_dell_origine(db_session):
    _, (left,) = await _lasagne_con_avanzi(db_session, (d(10), L))
    pizza = await create_meal(db_session, day=d(9), slot=L, dish="Pizza")
    change = {"day": d(9), "slot": "lunch"}
    with pytest.raises(MealRefusal) as exc:
        await update_meal(db_session, left, change)
    assert exc.value.code == MealRefusalCode.SLOT_TAKEN
    assert exc.value.occupant.id == pizza.id
    with pytest.raises(MealRefusal) as exc:
        await update_meal(db_session, left, change, replace=True)
    assert exc.value.code == MealRefusalCode.ORIGIN_OUT_OF_REACH
    assert (await meal_at(db_session, d(9), L)).id == pizza.id  # niente sostituito
    moved = await update_meal(db_session, left, change, replace=True, detach_origin=True)
    assert (moved.day, moved.slot) == (d(9), "lunch")
    assert moved.leftover_of_id is None
    assert await get_meal(db_session, pizza.id) is None


async def test_sostituire_il_pasto_d_origine_non_chiede_della_finestra(db_session):
    # ruling F-R1, simmetrico a B-R2: sostituire proprio l'origine taglia già il legame
    lasagne, (left, other) = await _lasagne_con_avanzi(db_session, (d(10), L), (d(11), L))
    moved = await update_meal(db_session, left, {"day": d(9), "slot": "dinner"}, replace=True)
    assert (moved.day, moved.slot) == (d(9), "dinner")
    assert moved.leftover_of_id is None
    assert moved.dish == "Lasagne di ieri"
    assert await get_meal(db_session, lasagne.id) is None
    again = await get_meal(db_session, other.id)
    assert again.leftover_of_id is None
    assert (again.day, again.dish) == (d(11), "Lasagne di ieri")


async def test_l_avanzo_che_va_fuori_casa_non_chiede(db_session):
    _, (left,) = await _lasagne_con_avanzi(db_session, (d(10), L))
    moved = await update_meal(db_session, left, {"day": d(13), "away": True})
    assert moved.day == d(13)
    assert moved.away is True
    assert moved.leftover_of_id is None


async def test_spostare_l_origine_troppo_indietro_chiede(db_session):
    # S2 allargato: venerdì 6 cena è 4 giorni prima di martedì 10 pranzo
    lasagne, (left,) = await _lasagne_con_avanzi(db_session, (d(10), L))
    with pytest.raises(MealRefusal) as exc:
        await update_meal(db_session, lasagne, {"day": d(6)})
    assert exc.value.code == MealRefusalCode.LEFTOVER_AFTER
    assert exc.value.message == "Martedì pranzo è un suo avanzo."
    assert exc.value.leftovers == 1
    assert (await get_meal(db_session, lasagne.id)).day == d(9)
    moved = await update_meal(db_session, lasagne, {"day": d(6)}, detach_leftovers=True)
    assert moved.day == d(6)
    assert (await get_meal(db_session, left.id)).leftover_of_id is None


async def test_dare_una_ricetta_azzera_l_avviso(db_session, frittata):
    m = await create_meal(db_session, day=d(10), slot=D, dish="F")
    m.recipe_notice = NOT_WRITTEN_NOTICE
    await db_session.flush()
    await link_recipe(db_session, m, frittata)
    assert m.recipe_notice is None


async def test_staccare_la_ricetta_azzera_l_avviso(db_session, frittata):
    m = await create_meal(db_session, day=d(10), slot=D, dish="F")
    await with_copy(db_session, frittata, m)
    m.recipe_notice = NOT_WRITTEN_NOTICE
    await db_session.flush()
    await release_recipe(db_session, m)
    assert m.recipe_notice is None


async def _pasto_con_scheda_applicata(db_session):
    """Un pasto ufficiale con una scheda applicata: la ricotta è finita per lui."""
    ricotta = Ingredient(
        name="ricotta", display_name="Ricotta", category=IngredientCategory.LATTICINI
    )
    db_session.add(ricotta)
    await db_session.flush()
    voce = PantryItem(ingredient_id=ricotta.id, status=PantryStatus.AVAILABLE)
    db_session.add(voce)
    await db_session.flush()
    m = await create_meal(db_session, day=d(20), slot=D, dish="Pasta alla ricotta")
    card = await propose_card(
        db_session, meals=[m], pantry=[PantryProposal(voce.id, PantryStatus.FINISHED)],
        shopping=[],
    )
    applied = await apply_card(db_session, card.id, [])
    return m, applied


async def _schede_di(db_session, kind):
    return (
        await db_session.execute(
            select(ChangeCard)
            .where(ChangeCard.kind == kind)
            .order_by(ChangeCard.created_at, ChangeCard.id)
            .execution_options(populate_existing=True)
        )
    ).scalars().all()


async def test_tornare_a_casa_scarta_l_inversa_del_fuori_casa(db_session):
    m, _ = await _pasto_con_scheda_applicata(db_session)
    await update_meal(db_session, m, {"away": True})
    (inversa,) = await _schede_di(db_session, "inverse")
    assert inversa.status == CardStatus.PROPOSED
    assert await open_cards_for_meals(db_session, [m.id]) == {m.id: inversa.id}

    await update_meal(db_session, m, {"away": False})
    (inversa,) = await _schede_di(db_session, "inverse")
    assert inversa.status == CardStatus.DISCARDED
    assert inversa.discarded_at is not None
    assert await open_cards_for_meals(db_session, [m.id]) == {}


async def test_tornare_a_casa_senza_inversa_non_tocca_niente(db_session):
    m, applied = await _pasto_con_scheda_applicata(db_session)
    m.away = True  # fuori casa senza passare dall'inversa
    await db_session.flush()
    altra = await propose_card(db_session, meals=[m], pantry=[], shopping=[])
    prima = {c.id: (c.status, c.discarded_at) for c in await _schede_di(db_session, "forward")}

    await update_meal(db_session, m, {"away": False})
    dopo = {c.id: (c.status, c.discarded_at) for c in await _schede_di(db_session, "forward")}
    assert dopo == prima
    assert dopo[applied.id][0] == CardStatus.APPLIED
    assert dopo[altra.id][0] == CardStatus.PROPOSED
    assert await _schede_di(db_session, "inverse") == []
