"""Il servizio unico dell'anagrafica (S9 §3): una prova per funzione e una per rifiuto.

Su Postgres vero, come tutto: le guardie leggono le righe di ricetta e gli alias con
query, e un finto database proverebbe una copia di quelle query.
"""

import uuid
from datetime import UTC, datetime

import pytest
import pytest_asyncio
from sqlalchemy import select

from app.db.models.ingredient import Ingredient, IngredientAlias, IngredientCategory
from app.db.models.pantry import PantryItem
from app.db.models.product import Product
from app.db.models.recipe import RecipeSource
from app.db.models.recipe_import import (
    GIALLOZAFFERANO,
    ImportState,
    ImportTerm,
    RecipeImport,
    TermDecision,
)
from app.domain.emoji import NO_EMOJI
from app.db.models.substitution import IngredientSubstitution, SubstitutionOption
from app.domain.rules import IngredientKind, PantryStatus
from app.domain.substitutions import SubstitutionContext, SubstitutionVerdict
from app.repositories.substitutions import Answer, write_general, write_override
from app.repositories.ingredients import add_alias, remember_alias
from app.repositories.recipes import create_recipe
from app.services.registry import (
    RecipeRef,
    RefusalCode,
    RegistryRefusal,
    delete_alias,
    delete_product,
    move_alias,
    move_product,
    queue_terms_by_alias,
    recategorize_ingredient,
    rename_ingredient,
    set_barcode,
    set_ingredient_emoji,
    substitute_voices_lost,
    update_product,
)


@pytest_asyncio.fixture
async def anagrafica(db_session):
    def voce(name: str, display: str, category: str) -> Ingredient:
        return Ingredient(name=name, display_name=display, category=category)

    voci = {
        "pomodoro": voce("pomodoro", "Pomodoro", IngredientCategory.VERDURA),
        "pomodori": voce("pomodori", "Pomodori", IngredientCategory.VERDURA),
        "burro": voce("burro", "Burro", IngredientCategory.LATTICINI),
        "parmigiano": voce("parmigiano", "Parmigiano", IngredientCategory.LATTICINI),
        "salvia": voce("salvia", "Salvia", IngredientCategory.SPEZIE),
    }
    db_session.add_all(voci.values())
    await db_session.flush()
    return voci


async def _alias(db_session, ingredient_id) -> dict[str, str]:
    """Gli alias di un ingrediente, con la loro fonte."""
    rows = await db_session.execute(
        select(IngredientAlias.alias, IngredientAlias.source).where(
            IngredientAlias.ingredient_id == ingredient_id
        )
    )
    return dict(rows.all())


async def test_rinominare_scrive_i_due_nomi_e_il_vecchio_resta_come_alias(db_session, anagrafica):
    pomodori = anagrafica["pomodori"]

    await rename_ingredient(db_session, pomodori.id, name="Pomodorini", display_name="Pomodorini")

    assert pomodori.name == "pomodorini"
    assert pomodori.display_name == "Pomodorini"
    # «manual» e non «import»: il vecchio nome non è la metà di nessuna decisione della
    # coda, e marcato «import» diventerebbe un alias che l'anagrafica non può toccare
    assert await _alias(db_session, pomodori.id) == {"pomodori": "manual"}


async def test_un_nome_gia_preso_rifiuta_e_porta_l_omonimo(db_session, anagrafica):
    """Il rifiuto porta l'ingrediente che ha già quel nome: lo schermo ne fa «Uniscili»."""
    with pytest.raises(RegistryRefusal) as rifiuto:
        await rename_ingredient(db_session, anagrafica["pomodori"].id, name=" Pomodoro ")

    assert rifiuto.value.code == RefusalCode.NAME_TAKEN
    assert rifiuto.value.obstacle is anagrafica["pomodoro"]
    assert "già in anagrafica" in rifiuto.value.message
    assert anagrafica["pomodori"].name == "pomodori"


async def test_rinominare_a_un_alias_di_un_altro_ingrediente_rifiuta_e_porta_chi_lo_tiene(
    db_session, anagrafica
):
    """«Pomodorini» è un alias di «pomodori»: rinominare «salvia» in quel nome deve
    rifiutare com'è un nome preso, con «pomodori» come ostacolo, così «Uniscili» dello
    schermo funziona senza cambiare rotta."""
    await remember_alias(db_session, anagrafica["pomodori"].id, "Pomodorini", source="manual")

    with pytest.raises(RegistryRefusal) as rifiuto:
        await rename_ingredient(db_session, anagrafica["salvia"].id, name=" Pomodorini ")

    assert rifiuto.value.code == RefusalCode.NAME_TAKEN
    assert rifiuto.value.obstacle is anagrafica["pomodori"]
    assert anagrafica["salvia"].name == "salvia"


async def test_rinominare_al_proprio_stesso_alias_e_legittimo(db_session, anagrafica):
    """Un alias della STESSA voce non è un ostacolo: rinominare a un proprio vecchio
    nome è la correzione inversa, legittima."""
    pomodori = anagrafica["pomodori"]
    await remember_alias(db_session, pomodori.id, "Pomodorini", source="manual")

    await rename_ingredient(db_session, pomodori.id, name="Pomodorini", display_name="Pomodorini")

    assert pomodori.name == "pomodorini"


async def test_un_nome_vuoto_rifiuta_senza_toccare_niente(db_session, anagrafica):
    """Il controllo viene prima di ogni scrittura: un rifiuto a metà lascerebbe il nome
    nuovo con il nome a video vecchio."""
    with pytest.raises(RegistryRefusal) as rifiuto:
        await rename_ingredient(
            db_session, anagrafica["pomodori"].id, name="Pomodorini", display_name="   "
        )

    assert rifiuto.value.code == RefusalCode.EMPTY_NAME
    assert anagrafica["pomodori"].name == "pomodori"


async def test_rinominare_un_ingrediente_che_non_c_e(db_session):
    with pytest.raises(LookupError):
        await rename_ingredient(db_session, uuid.uuid4(), name="qualcosa")


async def test_cambiare_reparto_ricalcola_il_tipo(db_session, anagrafica):
    salvia = anagrafica["salvia"]

    await recategorize_ingredient(db_session, salvia.id, "casa")

    assert salvia.category == "casa"
    # `kind` non si scrive: lo deriva il `@validates` del modello dal reparto
    assert salvia.kind == IngredientKind.NON_FOOD


async def test_il_non_alimentare_con_ricette_rifiuta_e_le_elenca(db_session, anagrafica):
    burro = anagrafica["burro"]
    risotto = await create_recipe(
        db_session, title="Risotto al burro", description=None, instructions="Manteca.",
        servings=2, source=RecipeSource.AI, source_ref=None,
        ingredients=[(burro.id, "primary", "50 g", None)], embedding=None,
    )

    with pytest.raises(RegistryRefusal) as rifiuto:
        await recategorize_ingredient(db_session, burro.id, "casa")

    assert rifiuto.value.code == RefusalCode.NON_FOOD_IN_RECIPES
    assert rifiuto.value.obstacle.count == 1
    assert rifiuto.value.obstacle.recipes == (RecipeRef(id=risotto.id, title="Risotto al burro"),)
    assert "non può diventare non alimentare" in rifiuto.value.message
    assert burro.category == "latticini"


def _termine(key: str, ingredient: Ingredient | None, decision: str = TermDecision.MAPPED):
    return ImportTerm(
        source=GIALLOZAFFERANO, term_key=key, display_name=key, occurrences=1,
        decision=decision, ingredient_id=ingredient.id if ingredient else None,
        decided_by="ai" if decision != TermDecision.PENDING else None,
    )


def _pagina(url: str, keys: list[str], state: str = ImportState.PENDING) -> RecipeImport:
    return RecipeImport(
        source=GIALLOZAFFERANO, url=f"https://esempio.invalid/{url}", state=state,
        payload={"title": url, "ingredients": [{"key": key, "name": key} for key in keys]},
    )


async def test_il_non_alimentare_vede_le_pagine_dellimport_in_attesa(db_session, anagrafica):
    """Revisione finale di S9: la guardia contava solo le righe già materializzate. Un
    termine deciso su «burro» che sta su pagine ancora in attesa (aspettano un altro
    termine) le avrebbe fatte finire SKIPPED con «riga non alimentare» il giorno in cui
    quel termine si decide. Contano le pagine `pending`, una volta sola anche se il
    termine vi compare due volte; non le scartate, non quelle di un termine ignorato o
    deciso altrove.
    """
    burro, salvia = anagrafica["burro"], anagrafica["salvia"]
    db_session.add_all([
        _termine("k-burro", burro),
        _termine("k-burro-fuso", burro),
        _termine("k-ignorato", None, TermDecision.IGNORED),
        _termine("k-salvia", salvia),
        _termine("k-aperto", None, TermDecision.PENDING),
        _pagina("uno", ["k-burro", "k-aperto"]),
        _pagina("due", ["k-burro", "k-burro-fuso", "k-aperto"]),
        _pagina("scartata", ["k-burro"], ImportState.SKIPPED),
        _pagina("altrove", ["k-salvia", "k-ignorato", "k-aperto"]),
    ])
    await db_session.flush()

    with pytest.raises(RegistryRefusal) as rifiuto:
        await recategorize_ingredient(db_session, burro.id, "casa")

    assert rifiuto.value.code == RefusalCode.NON_FOOD_IN_RECIPES
    assert rifiuto.value.obstacle.count == 0
    assert rifiuto.value.obstacle.pending_imports == 2
    # i termini che le legano qui, perché lo schermo porti a ciascuno nella coda: un
    # termine deciso da sé (`auto`) non ha alias e non sta fra le decisioni recenti
    assert [t.display_name for t in rifiuto.value.obstacle.pending_terms] == [
        "k-burro", "k-burro-fuso",
    ]
    assert rifiuto.value.obstacle.pending_term_count == 2
    assert "2 ricette dell'import ancora in attesa" in rifiuto.value.message
    assert "Ingredienti da abbinare" in rifiuto.value.message
    assert burro.category == "latticini"


async def test_il_non_alimentare_porta_al_piu_dieci_termini_e_il_conto(db_session, anagrafica):
    burro = anagrafica["burro"]
    chiavi = [f"k-burro-{n:02d}" for n in range(12)]
    db_session.add_all([_termine(key, burro) for key in chiavi])
    db_session.add_all([
        _termine("k-aperto", None, TermDecision.PENDING),
        _pagina("tutte", [*chiavi, "k-aperto"]),
    ])
    await db_session.flush()

    with pytest.raises(RegistryRefusal) as rifiuto:
        await recategorize_ingredient(db_session, burro.id, "casa")

    ostacolo = rifiuto.value.obstacle
    assert (ostacolo.pending_imports, ostacolo.pending_term_count) == (1, 12)
    assert [t.display_name for t in ostacolo.pending_terms] == chiavi[:10]


async def test_il_non_alimentare_con_ricette_e_pagine_in_attesa_dice_entrambe(
    db_session, anagrafica
):
    burro = anagrafica["burro"]
    await create_recipe(
        db_session, title="Risotto al burro", description=None, instructions="Manteca.",
        servings=2, source=RecipeSource.AI, source_ref=None,
        ingredients=[(burro.id, "primary", "50 g", None)], embedding=None,
    )
    db_session.add_all([
        _termine("k-burro", burro),
        _termine("k-aperto", None, TermDecision.PENDING),
        _pagina("uno", ["k-burro", "k-aperto"]),
    ])
    await db_session.flush()

    with pytest.raises(RegistryRefusal) as rifiuto:
        await recategorize_ingredient(db_session, burro.id, "casa")

    assert (rifiuto.value.obstacle.count, rifiuto.value.obstacle.pending_imports) == (1, 1)
    assert "è in 1 ricetta e in 1 ricetta dell'import ancora in attesa" in rifiuto.value.message


async def test_il_non_alimentare_senza_pagine_in_attesa_passa(db_session, anagrafica):
    """Un termine deciso su «salvia» la cui sola pagina è già stata scartata non tiene
    la salvia nel cibo: quella pagina non si materializzerà più."""
    salvia = anagrafica["salvia"]
    db_session.add_all([
        _termine("k-salvia", salvia),
        _pagina("scartata", ["k-salvia"], ImportState.SKIPPED),
    ])
    await db_session.flush()

    await recategorize_ingredient(db_session, salvia.id, "casa")

    assert salvia.kind == IngredientKind.NON_FOOD


async def test_un_reparto_sconosciuto_rifiuta(db_session, anagrafica):
    with pytest.raises(RegistryRefusal) as rifiuto:
        await recategorize_ingredient(db_session, anagrafica["salvia"].id, "bagno")
    assert rifiuto.value.code == RefusalCode.UNKNOWN_CATEGORY


@pytest_asyncio.fixture
async def deciso(db_session, anagrafica):
    """Un termine della coda deciso su «pomodori», con il suo alias «import».

    Lo spazio in coda al nome è voluto: `remember_alias` normalizza, e la guardia deve
    riconoscere l'alias con la stessa normalizzazione, non con una sua.
    """
    term = ImportTerm(
        source=GIALLOZAFFERANO, term_key="k-pelati", display_name="Pomodori pelati ",
        occurrences=1, decision=TermDecision.MAPPED, ingredient_id=anagrafica["pomodori"].id,
        decided_by="ai", decided_at=datetime.now(UTC),
    )
    db_session.add(term)
    await db_session.flush()
    await remember_alias(db_session, term.ingredient_id, term.display_name)
    alias = (
        await db_session.execute(
            select(IngredientAlias).where(IngredientAlias.alias == "pomodori pelati")
        )
    ).scalar_one()
    return term, alias


async def test_un_alias_scritto_a_mano_si_sposta(db_session, anagrafica):
    pomodori, pomodoro = anagrafica["pomodori"], anagrafica["pomodoro"]
    alias = await add_alias(db_session, pomodori.id, "pomodoro ciliegino", source="manual")

    spostato = await move_alias(db_session, alias.id, pomodoro.id)

    assert spostato is not None
    assert spostato.ingredient_id == pomodoro.id
    assert spostato.source == "manual"
    assert await _alias(db_session, pomodori.id) == {}


async def test_un_alias_uguale_al_nome_di_arrivo_sparisce(db_session, anagrafica):
    """Un alias uguale al nome è un doppione del nome: spostarlo lì vuol dire toglierlo."""
    alias = await add_alias(db_session, anagrafica["pomodori"].id, "pomodoro", source="seed")

    assert await move_alias(db_session, alias.id, anagrafica["pomodoro"].id) is None
    rimasti = (
        await db_session.execute(select(IngredientAlias).where(IngredientAlias.alias == "pomodoro"))
    ).scalars().all()
    assert rimasti == []


async def test_un_alias_della_coda_non_si_tocca_e_porta_il_termine(db_session, anagrafica, deciso):
    """Spostarlo da qui lascerebbe la coda a dire una cosa e l'anagrafica un'altra."""
    term, alias = deciso

    with pytest.raises(RegistryRefusal) as spostamento:
        await move_alias(db_session, alias.id, anagrafica["pomodoro"].id)
    with pytest.raises(RegistryRefusal) as rimozione:
        await delete_alias(db_session, alias.id)

    assert spostamento.value.code == RefusalCode.IMPORT_ALIAS
    assert spostamento.value.obstacle is term
    assert "nella coda" in spostamento.value.message
    assert rimozione.value.code == RefusalCode.IMPORT_ALIAS
    assert await _alias(db_session, anagrafica["pomodori"].id) == {"pomodori pelati": "import"}


async def test_un_alias_import_senza_termine_si_corregge_da_qui(db_session, anagrafica):
    """Il vecchio nome scritto da un `merge` o da un `rename` della CLI prima di S9 porta
    `source="import"` ma non è la metà di nessuna decisione: rifiutarlo sarebbe un
    vicolo cieco, perché nella coda non c'è niente da correggere."""
    alias = await add_alias(
        db_session, anagrafica["pomodori"].id, "pomodoro san marzano", source="import"
    )

    await delete_alias(db_session, alias.id)

    assert await _alias(db_session, anagrafica["pomodori"].id) == {}


async def test_i_termini_della_coda_per_alias(db_session, anagrafica, deciso):
    term, _ = deciso
    assert await queue_terms_by_alias(db_session, anagrafica["pomodori"].id) == {
        "pomodori pelati": term
    }


async def test_un_alias_che_non_c_e(db_session):
    with pytest.raises(LookupError):
        await delete_alias(db_session, uuid.uuid4())


@pytest_asyncio.fixture
async def scaffale(db_session, anagrafica):
    """Il caso del parmigiano (spec §1): un prodotto sotto «burro», con un elemento di
    dispensa attivo e uno archiviato, e un secondo prodotto che ha già un codice."""
    reggiano = Product(
        ingredient_id=anagrafica["burro"].id, name="Parmigiano Reggiano 24 mesi",
        brand="Latteria", barcode="8009876543217", source="custom",
    )
    grana = Product(
        ingredient_id=anagrafica["parmigiano"].id, name="Grana Padano 200 g",
        barcode="8001234567897", source="custom",
    )
    db_session.add_all([reggiano, grana])
    await db_session.flush()
    attivo = PantryItem(
        ingredient_id=anagrafica["burro"].id, product_id=reggiano.id,
        status=PantryStatus.AVAILABLE,
    )
    archiviato = PantryItem(
        ingredient_id=anagrafica["burro"].id, product_id=reggiano.id,
        status=PantryStatus.FINISHED, archived_at=datetime.now(UTC),
    )
    db_session.add_all([attivo, archiviato])
    await db_session.flush()
    return {"reggiano": reggiano, "grana": grana, "attivo": attivo, "archiviato": archiviato}


async def test_spostare_un_prodotto_porta_con_se_tutta_la_sua_dispensa(db_session, anagrafica, scaffale):
    """Anche gli archiviati: `add_pantry_item` rifiuta la coppia ingrediente–prodotto
    incoerente, e un archiviato rimasto sotto «burro» tornerebbe in dispensa incoerente
    al primo annulla."""
    parmigiano = anagrafica["parmigiano"]

    attivi = await move_product(db_session, scaffale["reggiano"].id, parmigiano.id)

    assert attivi == 1
    assert scaffale["reggiano"].ingredient_id == parmigiano.id
    for voce in (scaffale["attivo"], scaffale["archiviato"]):
        await db_session.refresh(voce)
        assert voce.ingredient_id == parmigiano.id


async def test_nome_e_marca_si_correggono_e_la_marca_si_toglie(db_session, scaffale):
    reggiano = scaffale["reggiano"]

    await update_product(db_session, reggiano.id, name=" Parmigiano Reggiano 30 mesi ", brand="")

    assert reggiano.name == "Parmigiano Reggiano 30 mesi"
    assert reggiano.brand is None
    with pytest.raises(RegistryRefusal) as rifiuto:
        await update_product(db_session, reggiano.id, name="  ")
    assert rifiuto.value.code == RefusalCode.EMPTY_NAME


async def test_togliere_il_codice(db_session, scaffale):
    await set_barcode(db_session, scaffale["reggiano"].id, None)
    assert scaffale["reggiano"].barcode is None


async def test_un_codice_gia_preso_rifiuta_e_porta_chi_lo_ha(db_session, scaffale):
    with pytest.raises(RegistryRefusal) as rifiuto:
        await set_barcode(db_session, scaffale["reggiano"].id, "8001234567897")

    assert rifiuto.value.code == RefusalCode.BARCODE_TAKEN
    assert rifiuto.value.obstacle is scaffale["grana"]
    assert scaffale["reggiano"].barcode == "8009876543217"


async def test_prendere_il_codice_lo_toglie_all_altro(db_session, scaffale):
    await set_barcode(db_session, scaffale["reggiano"].id, "8001234567897", take=True)

    assert scaffale["reggiano"].barcode == "8001234567897"
    assert scaffale["grana"].barcode is None


async def test_un_codice_che_non_torna_avvisa_e_si_usa_lo_stesso(db_session, scaffale):
    """S20: l'avviso e «Usalo lo stesso», mai un rifiuto che non si supera — i codici
    interni dei negozi esistono."""
    with pytest.raises(RegistryRefusal) as rifiuto:
        await set_barcode(db_session, scaffale["reggiano"].id, "8001234567890")
    assert rifiuto.value.code == RefusalCode.BAD_CHECKSUM

    await set_barcode(
        db_session, scaffale["reggiano"].id, "8001234567890", accept_bad_checksum=True
    )
    assert scaffale["reggiano"].barcode == "8001234567890"


async def test_eliminare_un_prodotto_lascia_la_dispensa_sfusa(db_session, anagrafica, scaffale):
    sfusi = await delete_product(db_session, scaffale["reggiano"].id)

    assert sfusi == 1
    assert await db_session.get(Product, scaffale["reggiano"].id) is None
    for voce in (scaffale["attivo"], scaffale["archiviato"]):
        await db_session.refresh(voce)
        assert voce.product_id is None
        assert voce.ingredient_id == anagrafica["burro"].id


# --- S12: la figura dell'ingrediente in Dispensa ---


async def _figura_salvata(db_session, ingrediente: Ingredient) -> str | None:
    """Dal database e non dall'oggetto in memoria: è la colonna che il comando dell'AI
    legge per sapere chi è ancora da decidere."""
    return (
        await db_session.execute(select(Ingredient.emoji).where(Ingredient.id == ingrediente.id))
    ).scalar_one()


async def test_una_figura_dell_elenco_si_scrive(db_session, anagrafica):
    salvia = await set_ingredient_emoji(db_session, anagrafica["salvia"].id, "🌿")
    assert salvia.emoji == "🌿"
    assert await _figura_salvata(db_session, anagrafica["salvia"]) == "🌿"


async def test_senza_selettore_di_variante_si_scrive_la_forma_dell_elenco(db_session, anagrafica):
    await set_ingredient_emoji(db_session, anagrafica["salvia"].id, "\U0001F336")
    assert await _figura_salvata(db_session, anagrafica["salvia"]) == "\U0001F336️"


async def test_nessuna_si_scrive_come_decisa_e_non_come_vuota(db_session, anagrafica):
    """`None` non torna `NULL`: `NULL` vuol dire «non ancora deciso», e il comando
    dell'AI lo deciderebbe al giro dopo, riscrivendo una scelta fatta a mano."""
    await set_ingredient_emoji(db_session, anagrafica["salvia"].id, "🌿")
    await set_ingredient_emoji(db_session, anagrafica["salvia"].id, None)
    assert await _figura_salvata(db_session, anagrafica["salvia"]) == NO_EMOJI


async def test_una_figura_fuori_elenco_rifiuta_e_non_scrive(db_session, anagrafica):
    await set_ingredient_emoji(db_session, anagrafica["salvia"].id, "🌿")
    with pytest.raises(RegistryRefusal) as rifiuto:
        await set_ingredient_emoji(db_session, anagrafica["salvia"].id, "🚗")
    assert rifiuto.value.code == RefusalCode.UNKNOWN_EMOJI
    assert "🚗" in rifiuto.value.message
    assert await _figura_salvata(db_session, anagrafica["salvia"]) == "🌿"


async def test_la_figura_di_un_ingrediente_che_non_c_e(db_session):
    with pytest.raises(LookupError):
        await set_ingredient_emoji(db_session, uuid.uuid4(), "🌿")


async def _con_due_voci(db_session, ingrediente, sostituto):
    for contesto in (SubstitutionContext.SAVORY, SubstitutionContext.SWEET):
        await write_general(
            db_session, ingrediente.id, contesto,
            Answer(SubstitutionVerdict.SUBSTITUTES, ((sostituto.id, None),)),
        )


async def _righe_di(db_session, ingrediente) -> list[IngredientSubstitution]:
    return list(
        (
            await db_session.execute(
                select(IngredientSubstitution).where(
                    IngredientSubstitution.ingredient_id == ingrediente.id
                )
            )
        ).scalars()
    )


async def test_diventando_non_alimentare_perde_le_sue_voci(db_session, anagrafica):
    salvia, basilico = anagrafica["salvia"], anagrafica["pomodoro"]
    ricetta = await create_recipe(
        db_session, title="Pasta", description=None, instructions="Cuoci.", servings=2,
        source=RecipeSource.AI, source_ref=None,
        ingredients=[(anagrafica["burro"].id, "primary", None, None)], embedding=None,
    )
    await _con_due_voci(db_session, salvia, anagrafica["burro"])
    # una correzione di ricetta su una ricetta che non usa la salvia
    await write_override(
        db_session, ricetta.id, salvia.id,
        Answer(SubstitutionVerdict.SUBSTITUTES, ((anagrafica["burro"].id, None),)),
    )
    # la voce del basilico (qui il pomodoro) ha la salvia fra i suoi sostituti
    await write_general(
        db_session, basilico.id, SubstitutionContext.SAVORY,
        Answer(SubstitutionVerdict.SUBSTITUTES, ((salvia.id, None),)),
    )
    assert len(await _righe_di(db_session, salvia)) == 3

    await recategorize_ingredient(db_session, salvia.id, "casa")

    assert await _righe_di(db_session, salvia) == []
    rimasta = await _righe_di(db_session, basilico)
    assert len(rimasta) == 1
    opzioni = (
        await db_session.execute(
            select(SubstitutionOption.substitute_id).where(
                SubstitutionOption.substitution_id == rimasta[0].id
            )
        )
    ).scalars().all()
    assert list(opzioni) == [salvia.id]


async def test_un_cambio_rifiutato_non_toglie_le_voci(db_session, anagrafica):
    burro = anagrafica["burro"]
    await create_recipe(
        db_session, title="Risotto al burro", description=None, instructions="Manteca.",
        servings=2, source=RecipeSource.AI, source_ref=None,
        ingredients=[(burro.id, "primary", "50 g", None)], embedding=None,
    )
    await write_general(
        db_session, burro.id, SubstitutionContext.SAVORY,
        Answer(SubstitutionVerdict.SUBSTITUTES, ((anagrafica["parmigiano"].id, None),)),
    )

    with pytest.raises(RegistryRefusal) as rifiuto:
        await recategorize_ingredient(db_session, burro.id, "casa")

    assert rifiuto.value.code == RefusalCode.NON_FOOD_IN_RECIPES
    assert len(await _righe_di(db_session, burro)) == 1


@pytest.mark.parametrize(
    ("prima", "dopo"), [("verdura", "spezie"), ("casa", "igiene")]
)
async def test_fra_reparti_dello_stesso_mondo_le_voci_restano(db_session, anagrafica, prima, dopo):
    voce = Ingredient(name="prova", display_name="Prova", category=prima)
    db_session.add(voce)
    await db_session.flush()
    if prima == "casa":
        # un non alimentare con una riga scritta direttamente, come in `test_undo.py`
        db_session.add(
            IngredientSubstitution(
                ingredient_id=voce.id, context=SubstitutionContext.SAVORY.value,
                verdict=SubstitutionVerdict.OMIT.value, decided_by="human",
            )
        )
        await db_session.flush()
    else:
        await write_general(
            db_session, voce.id, SubstitutionContext.SAVORY, Answer(SubstitutionVerdict.OMIT)
        )

    await recategorize_ingredient(db_session, voce.id, dopo)

    assert len(await _righe_di(db_session, voce)) == 1


async def test_substitute_voices_lost(db_session, anagrafica):
    salvia = anagrafica["salvia"]
    await _con_due_voci(db_session, salvia, anagrafica["burro"])

    assert await substitute_voices_lost(db_session, salvia.id, "casa") == 2
    assert await substitute_voices_lost(db_session, salvia.id, "spezie") == 0
    assert len(await _righe_di(db_session, salvia)) == 2
