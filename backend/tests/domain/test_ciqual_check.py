"""Il controllo del gruppo CIQUAL contro il reparto dell'ingrediente (decisione 6)."""

import pytest

from app.cli.load_ciqual import CANDIDATE_FILES
from app.domain.ciqual_check import CHECKED_GROUPS, food_fits_category, normalize_group
from app.services.ciqual_file import read_ciqual


def test_ogni_gruppo_della_tabella_esiste_nel_file_vero():
    # la guardia contro un refuso: un nome sbagliato renderebbe «da controllare» tutto il reparto
    esistenti = {normalize_group(cibo.group_fr or "") for cibo in read_ciqual(CANDIDATE_FILES[0]).foods}
    for reparto, gruppi in CHECKED_GROUPS.items():
        assert gruppi, reparto
        assert gruppi <= esistenti, (reparto, sorted(gruppi - esistenti))


@pytest.mark.parametrize(
    ("reparto", "gruppo", "atteso"),
    [
        ("pesce", "viandes cuites", False),
        ("pesce", "poissons crus", True),
        ("pesce", "poissons cuits", True),
        ("latticini", "fromages et alternatives végétales", True),
        ("latticini", "viandes crues", False),
        ("carne", "viandes crues", True),
        ("verdura", "légumes", True),
        ("legumi", "légumes", True),
        ("frutta", "légumes", False),
        ("altro", "viandes cuites", None),
        ("condimenti", "poissons crus", None),
        ("casa", "viandes cuites", None),
        ("carne", None, None),
        ("carne", "", None),
        # l'a capo in mezzo combacia come il gruppo normalizzato
        ("latticini", "fromages et\nalternatives\nvégétales", True),
        ("latticini", "produits laitiers frais\net alternatives\nvégétales", True),
        ("carne", "poissons  crus", False),
    ],
)
def test_il_controllo_per_reparto(reparto, gruppo, atteso):
    assert food_fits_category(reparto, gruppo) is atteso


def test_i_reparti_controllati_sono_quelli_della_decisione():
    assert set(CHECKED_GROUPS) == {
        "verdura", "frutta", "carne", "pesce", "latticini", "cereali", "legumi", "bevande",
    }
