import random
import uuid

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from app.cli.measure_suggestions import (
    LONGER_WORDS,
    SEED,
    CatalogEntry,
    Probe,
    begin_read_only,
    build_probes,
    format_report,
    load_catalog,
    longer_texts,
    measure,
    number_variants,
    typos,
)
from app.db.models.ingredient import Ingredient, IngredientCategory


def test_tre_refusi_diversi_dalla_parola_e_sempre_gli_stessi():
    primi = typos("pomodoro", random.Random(1))
    assert primi == typos("pomodoro", random.Random(1))
    assert len(primi) == 3
    assert all(refuso != "pomodoro" for refuso in primi)
    # una lettera che manca, due scambiate, una sostituita: la lunghezza cambia di uno
    # solo nel primo
    assert [len(refuso) for refuso in primi] == [7, 8, 8]


def test_le_prove_nascono_dal_nome_e_dagli_alias():
    """Le regole del §3.2 della bozza: i prefissi di 3–6 lettere e il nome intero, i
    prefissi di 4 e 6 lettere e l'alias intero, i due caratteri a parte, tre refusi sul
    nome intero e tre sui primi sei caratteri."""
    target = uuid.uuid4()
    probes = build_probes([CatalogEntry(target, "pomodoro", ("pelati",))], random.Random(SEED))

    def testi(family: str) -> list[str]:
        return [p.text for p in probes if p.family == family]

    assert testi("digitazione") == ["pom", "pomo", "pomod", "pomodo", "pomodoro", "pela", "pelati"]
    assert testi("due lettere") == ["po"]
    assert len(testi("refusi")) == 6
    assert {p.target for p in probes} == {target}


async def test_la_misura_conta_chi_resta_e_chi_si_perde(db_session):
    """Sul Postgres vero, con le due funzioni vere. «zucch» → zucchina: c'è prima e dopo,
    ma non è prima (zucchero, alfabetico); le righe scendono da 3 a 2 (via la zucca).
    «zenzero» → zucchero: prima c'era (0,214), dopo no, ed è un perso."""
    for nome in ("zucchero", "zucchina", "zucca"):
        db_session.add(Ingredient(name=nome, display_name=nome.capitalize(),
                                  category=IngredientCategory.ALTRO))
    await db_session.flush()
    catalog = {entry.name: entry for entry in await load_catalog(db_session)}
    assert {"zucchero", "zucchina", "zucca"} <= catalog.keys()

    stats = await measure(db_session, [
        Probe("digitazione", "zucch", catalog["zucchina"].id),
        Probe("digitazione", "zenzero", catalog["zucchero"].id),
    ])

    digitazione = stats["digitazione"]
    assert digitazione.probes == 2
    assert (digitazione.kept_before, digitazione.kept_after) == (2, 1)
    assert (digitazione.first_before, digitazione.first_after) == (1, 0)
    assert digitazione.rows_before == [3, 1]
    assert digitazione.rows_after == [2, 0]
    assert digitazione.lost == ["zenzero"]
    assert "digitazione: 2 prove" in format_report(stats)


# Le prove delle tre famiglie di oggi su un catalogo fisso, salvate dal codice di prima
# del cambiamento: nessun nome ha uno spazio fra i primi sei caratteri.
PROVE_DI_OGGI = [
    ("digitazione", "ace"), ("digitazione", "acet"), ("digitazione", "aceto"),
    ("due lettere", "ac"),
    ("digitazione", "bas"), ("digitazione", "basi"), ("digitazione", "basil"),
    ("digitazione", "basili"), ("digitazione", "basilico"), ("due lettere", "ba"),
    ("digitazione", "far"), ("digitazione", "fari"), ("digitazione", "farin"),
    ("digitazione", "farina"), ("due lettere", "fa"),
    ("digitazione", "lat"), ("digitazione", "latt"), ("digitazione", "latte"),
    ("due lettere", "la"),
    ("digitazione", "pom"), ("digitazione", "pomo"), ("digitazione", "pomod"),
    ("digitazione", "pomodo"), ("digitazione", "pomodoro"), ("due lettere", "po"),
    ("digitazione", "alla"), ("digitazione", "allatt"), ("digitazione", "allatte"),
    ("digitazione", "alac"), ("digitazione", "alacet"), ("digitazione", "alaceto"),
    ("digitazione", "alfa"), ("digitazione", "alfari"), ("digitazione", "alfarina"),
    ("digitazione", "alba"), ("digitazione", "albasi"), ("digitazione", "albasilico"),
    ("digitazione", "alpo"), ("digitazione", "alpomo"), ("digitazione", "alpomodoro"),
    ("refusi", "aceo"), ("refusi", "aecto"), ("refusi", "aceho"),
    ("refusi", "basilco"), ("refusi", "basilcio"), ("refusi", "basilivo"),
    ("refusi", "bsili"), ("refusi", "bsaili"), ("refusi", "bisili"),
    ("refusi", "frina"), ("refusi", "fraina"), ("refusi", "farsna"),
    ("refusi", "late"), ("refusi", "lagte"),
    ("refusi", "pmodoro"), ("refusi", "pmoodoro"), ("refusi", "potodoro"),
    ("refusi", "poodo"), ("refusi", "pmoodo"), ("refusi", "pofodo"),
]

FAMIGLIE_NUOVE = ("testo lungo", "singolare/plurale")


def test_le_prove_di_oggi_non_cambiano():
    catalog = [
        CatalogEntry(uuid.UUID(int=i), nome, ("al" + nome,))
        for i, nome in enumerate(["aceto", "basilico", "farina", "latte", "pomodoro"])
    ]
    probes = build_probes(catalog, random.Random(SEED))
    assert [(p.family, p.text) for p in probes if p.family not in FAMIGLIE_NUOVE] == PROVE_DI_OGGI


def test_i_refusi_non_finiscono_con_uno_spazio():
    probes = build_probes(
        [CatalogEntry(uuid.uuid4(), "aceto di mele", ())], random.Random(SEED)
    )
    refusi = [p.text for p in probes if p.family == "refusi"]
    assert refusi
    assert not any(t.endswith(" ") for t in refusi)


def test_le_prove_dopo_un_nome_con_lo_spazio_non_cambiano():
    catalog = [
        CatalogEntry(uuid.uuid4(), n, ()) for n in ("aceto di mele", "pomodoro", "zucchine")
    ]
    probes = build_probes(catalog, random.Random(SEED))
    # i refusi che dava il codice di prima, con lo spazio in coda tolto
    assert [p.text for p in probes if p.family == "refusi"] == [
        "aceto dimele", "acteo di mele", "aceto di meme",
        "aceo", "aceot", "acvto",
        "poodoro", "pomodroo", "pomodouo", "pmodo", "pmoodo", "phmodo",
        "zcchine", "zcuchine", "zucchiie", "zucci", "zuchci", "zuccoi",
    ]


def test_singolare_e_plurale():
    assert number_variants("oliva") == ["olive"]
    assert number_variants("gelati") == ["gelato"]
    assert number_variants("olio di oliva") == ["olio di olive"]
    assert number_variants("sale") == ["sala"]
    assert number_variants("tè") == []


def test_il_testo_lungo():
    out = longer_texts("pomodoro", random.Random(1))
    assert len(out) == 1
    assert out[0].startswith("pomodoro ")
    assert out[0].removeprefix("pomodoro ") in LONGER_WORDS
    assert longer_texts("uva", random.Random(1)) == []


def test_le_famiglie_nuove_stanno_in_fondo():
    catalog = [
        CatalogEntry(uuid.UUID(int=i), nome, ())
        for i, nome in enumerate(["aceto di mele", "oliva", "pomodoro"])
    ]
    probes = build_probes(catalog, random.Random(SEED))
    famiglie = [p.family for p in probes]
    assert set(FAMIGLIE_NUOVE) <= set(famiglie)
    ultimo_refuso = max(i for i, f in enumerate(famiglie) if f == "refusi")
    primo_nuovo = min(i for i, f in enumerate(famiglie) if f in FAMIGLIE_NUOVE)
    assert primo_nuovo > ultimo_refuso


async def test_la_sola_lettura_rifiuta_una_scrittura(engine):
    from sqlalchemy.ext.asyncio import AsyncSession

    async with AsyncSession(engine) as session:
        await begin_read_only(session)
        with pytest.raises(DBAPIError, match="read-only"):
            await session.execute(
                text("INSERT INTO ingredients (id, name, display_name, category, kind) "
                     "VALUES (gen_random_uuid(), 'x', 'X', 'altro', 'food')")
            )
        await session.rollback()


async def test_main_apre_la_sola_lettura_prima_di_leggere(engine, monkeypatch):
    """Il comando vero: `begin_read_only` gira per primo, sulla stessa sessione che poi
    legge l'anagrafica. Senza questa riga in `main` ogni altro test resterebbe verde."""
    from sqlalchemy.ext.asyncio import async_sessionmaker

    from app.cli import measure_suggestions as modulo

    chiamate: list[tuple[str, object]] = []
    vera_apertura = modulo.begin_read_only
    vera_lettura = modulo.load_catalog

    async def spia_apertura(session):
        chiamate.append(("begin_read_only", session))
        await vera_apertura(session)

    async def spia_lettura(session):
        chiamate.append(("load_catalog", session))
        return await vera_lettura(session)

    monkeypatch.setattr(modulo, "SessionLocal", async_sessionmaker(engine, expire_on_commit=False))
    monkeypatch.setattr(modulo, "begin_read_only", spia_apertura)
    monkeypatch.setattr(modulo, "load_catalog", spia_lettura)

    assert await modulo.main() == 0

    assert [nome for nome, _ in chiamate] == ["begin_read_only", "load_catalog"]
    assert chiamate[0][1] is chiamate[1][1]
