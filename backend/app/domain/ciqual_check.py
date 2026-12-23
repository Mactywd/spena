"""Quando la scelta CIQUAL dell'AI non sta nel reparto dell'ingrediente (decisione 6).

Una scelta dell'AI su un reparto che si controlla («verdura», «frutta», «carne», «pesce»,
«latticini», «cereali», «legumi», «bevande») è «da controllare» quando il gruppo CIQUAL
dell'alimento non è fra quelli del reparto: «bistecca di vitello» che prende un pesce.
Si calcola alla lettura, senza colonne: una scelta fatta a mano non è mai da controllare, e
nemmeno un reparto troppo misto («altro», «condimenti», «spezie», «dolci»), dove il
controllo direbbe solo rumore.

`group_fr` di un alimento è il sottogruppo CIQUAL (il gruppo, se il sottogruppo manca),
col nome del file del 2025 ridotto a spazi singoli: `normalize_group`. Un sottogruppo può
stare in più reparti. Quelli che non si attribuiscono a un reparto senza indovinare
(«plats composés», «sauces», «soupes», «aides culinaires»…) restano fuori da ogni insieme:
per quel reparto dicono «da controllare» anche di un alimento che può andar bene (il latte di
cocco), ma sono gli stessi gruppi degli errori veri (il brodo coi valori del dado). La tabella
è stata allargata il 2026-12-23 sulle scelte vere: quasi tutte le segnalazioni erano giuste.

Limite noto: il controllo prende gli errori fra reparti, non quelli dentro un reparto.
«oeufs» sta in «latticini», quindi «uova» scelte come «Lait entier» (gruppo «laits», pure
dei latticini) non si segnalano. Un test sul file vero (`test_ciqual_check.py`) tiene ogni
nome della tabella dentro il file: un refuso renderebbe «da controllare» un intero reparto.
"""

from collections.abc import Mapping

CHECKED_GROUPS: Mapping[str, frozenset[str]] = {
    "verdura": frozenset(
        {
            "légumes",
            "pommes de terre et autres tubercules",
            "salades composées et crudités",
            "légumineuses",
            "herbes",
            "algues",
            "condiments",  # i sott'aceti
        }
    ),
    "frutta": frozenset(
        {
            "fruits",
            "fruits à coque et graines oléagineuses",
            "légumes",  # avocado e platano
            "confiseries non chocolatées",  # i canditi
            "boissons sans alcool",  # i succhi
        }
    ),
    "carne": frozenset(
        {
            "viandes crues",
            "viandes cuites",
            "charcuteries et alternatives végétales",
            "autres produits à base de viande",
            "autres matières grasses",  # lardo e strutto
        }
    ),
    "pesce": frozenset(
        {
            "poissons crus",
            "poissons cuits",
            "mollusques et crustacés crus",
            "mollusques et crustacés cuits",
            "produits à base de poissons et produits de la mer",
        }
    ),
    "latticini": frozenset(
        {
            "fromages et alternatives végétales",
            "produits laitiers frais et alternatives végétales",
            "laits",
            "crèmes et spécialités à base de crème",
            "beurres",
            "oeufs",
        }
    ),
    "cereali": frozenset(
        {
            "pâtes, riz et céréales",
            "pains et assimilés",
            "farines",
            "céréales de petit-déjeuner",
            "barres céréalières",
            "pâtes à tarte",  # sfoglia, brisée, fillo, pasta per pizza
            "viennoiseries",
            "biscuits sucrés",
            "biscuits apéritifs",
        }
    ),
    "legumi": frozenset(
        {
            "légumineuses",
            "légumes",
            "ingrédients pour végétariens",  # tofu e tempeh
            "fruits à coque et graines oléagineuses",  # soia e arachidi
            "farines",  # la farina di ceci
        }
    ),
    "bevande": frozenset(
        {
            "boissons sans alcool",
            "boisson alcoolisées",
            "eaux",
            "ingrédients pour végétariens",  # la panna di soia
        }
    ),
}


def normalize_group(group: str) -> str:
    """Spazi e a capo ridotti a uno spazio, come il file li scrive e `group_fr` li tiene."""
    return " ".join(group.split())


def food_fits_category(category: str, group_fr: str | None) -> bool | None:
    """Il gruppo CIQUAL sta nel reparto? `None` se il reparto non si controlla o manca il gruppo."""
    allowed = CHECKED_GROUPS.get(category)
    if allowed is None or not group_fr:
        return None
    return normalize_group(group_fr) in allowed
