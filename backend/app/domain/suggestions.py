"""Dove si taglia la lista dei suggerimenti. Modulo puro: nessun accesso al database.

Spec: docs/superpowers/specs/2026-10-06-suggerimenti-soglia-bozza.md (§6, §10). La
misura dice che il punteggio non separa il giusto dal rumore — un prefisso lungo ha una
somiglianza trigram bassa per come è fatta `similarity`, e il rumore sta fra 0,17 e 0,30
come una parte dei bersagli — mentre «contiene il testo» sì. Per questo il taglio guarda
prima chi contiene il testo, e il punteggio solo quando nessuno lo contiene.
"""

import unicodedata
from collections.abc import Iterable, Sequence
from typing import Protocol, TypeVar

# Senza riscontri passano gli sfumati con best ≥ max(FUZZY_FLOOR, FUZZY_RELATIVE × il
# più simile). Il pavimento l'ha deciso Mattia il 2026-10-07 (decisione 1): senza, un
# ingrediente che non c'è mostrerebbe quasi sempre una o due righe sbagliate.
FUZZY_RELATIVE = 0.8
FUZZY_FLOOR = 0.30

# Quel che il riscontro non distingue: gli accenti (decisione 2) e i separatori di parola,
# che diventano spazi. `translate()` di Postgres riceve queste due stringhe com'è, e
# `fold_for_match` ne fa la tabella di Python: una copia sola, per i due lati del
# confronto. Devono restare lunghe uguali (`translate()` cancella un carattere senza
# corrispondente, in silenzio).
FOLD_FROM = "àáâäèéêëìíîïòóôöùúûüçñ'’-"
FOLD_TO = "aaaaeeeeiiiioooouuuucn   "

# Ogni spazio che `str.isspace()` riconosce (25 caratteri): è l'elenco che `split()` usa in
# `fold_for_match`, e che il lato database riduce con una classe esplicita (`\s` di Postgres
# fuori dall'ASCII dipende dalla localizzazione). `test_gli_spazi_della_piega_sono_quelli_di_python`
# lo tiene uguale a Python. Scritti con le sequenze di escape, mai a mano: sono invisibili.
FOLD_SPACES = (
    "\t\n\x0b\x0c\r\x1c\x1d\x1e\x1f \x85\xa0\u1680"
    "\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a"
    "\u2028\u2029\u202f\u205f\u3000"
)

_FOLD_TABLE = str.maketrans(FOLD_FROM, FOLD_TO)


def fold_for_match(text: str) -> str:
    """Il testo cercato come lo confronta il riscontro: senza accenti, con apostrofi e
    trattini diventati spazi, e ogni spazio (`FOLD_SPACES`) ridotto a uno. Prima si normalizza in NFC, così
    una lettera con l'accento scomposto si piega come quella composta. Riceve testo già in minuscolo,
    come i nomi e gli alias dell'anagrafica."""
    return " ".join(unicodedata.normalize("NFC", text).translate(_FOLD_TABLE).split())


def matched_alias(query: str, name: str, aliases: Iterable[str]) -> str | None:
    """L'alias da cui arriva una riga dei suggerimenti, o `None`.

    Decisione 2 (spec del piano suggerimenti-code): si dice solo quando il nome non contiene
    il testo, con la regola del riscontro (`is_hit`): il testo piegato all'inizio di una
    parola del nome piegato. Decisione 3: una riga arrivata per somiglianza, senza un alias
    che contenga il testo, dà `None`: la somiglianza trigram sta nel database, e indovinare
    un alias sarebbe peggio del rumore di oggi.

    Fra più alias che contengono il testo vince quello che comincia col testo, poi il più
    corto, poi l'ordine alfabetico: la scelta è ripetibile. Riceve testo già in minuscolo,
    come `fold_for_match`.
    """
    word = f" {fold_for_match(query)}"
    if word in f" {fold_for_match(name)}":
        return None
    containing = [
        (not folded.startswith(word), len(alias), alias)
        for alias in aliases
        if word in (folded := f" {fold_for_match(alias)}")
    ]
    return min(containing)[2] if containing else None


class Candidate(Protocol):
    @property
    def best(self) -> float: ...

    @property
    def is_hit(self) -> bool: ...


C = TypeVar("C", bound=Candidate)


def trim_suggestions(candidates: Sequence[C], limit: int) -> list[C]:
    """Le righe da mostrare, al massimo `limit`, nell'ordine in cui arrivano.

    1. Un riscontro (`is_hit`) è un candidato che contiene il testo all'inizio di una
       parola, nel nome o in un alias: lo calcola la query.
    2. Se c'è almeno un riscontro, passano solo i riscontri.
    3. Se non ce n'è nessuno, passano gli sfumati con best ≥ max(FUZZY_FLOOR,
       FUZZY_RELATIVE × il più simile): è il caso del refuso.
    4. Se non resta niente, la lista è vuota, e il chiamante mostra la sua via d'uscita.

    Non riordina mai: chi arriva primo ed è tenuto resta primo.
    """
    hits = [candidate for candidate in candidates if candidate.is_hit]
    if hits:
        return hits[:limit]
    if not candidates:
        return []
    threshold = max(FUZZY_FLOOR, FUZZY_RELATIVE * max(c.best for c in candidates))
    return [candidate for candidate in candidates if candidate.best >= threshold][:limit]
