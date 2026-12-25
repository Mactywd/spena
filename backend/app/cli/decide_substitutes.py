"""Fa decidere all'AI i sostituti degli ingredienti che non li hanno (R5).

    python -m app.cli.decide_substitutes --dry-run
    python -m app.cli.decide_substitutes --limit 20
    python -m app.cli.decide_substitutes
    python -m app.cli.decide_substitutes --solo-pulizia

Una «voce» è un ingrediente in un contesto (dolce o salato) in cui compare in una
ricetta. Il comando chiede all'AI le voci che non hanno una risposta, dalla più usata,
una chiamata per voce, a lotti con un commit dopo ognuno: interrotto, rilanciato riprende
da quel che manca. Scrive solo dove non c'è una risposta: una correzione fatta in
Anagrafica non si tocca. Una voce che nessuno ha chiesto si calcola anche da sola, la
prima volta che qualcuno tocca «Sostituisci» su quell'ingrediente.

`--dry-run` non chiama nessuno e non scrive: dice quante voci mancano, quali chiederebbe,
e — dopo un primo lancio vero — quanto costerebbe, con la media di quel che è stato
pagato. `--limit N` chiede al più N voci: la prima volta `--limit 20`, per guardare le
risposte (una riga stampata per voce) e il costo prima del resto.

Un lancio vero comincia togliendo le voci rimaste a ingredienti già non alimentari (un
non alimentare non ha sostituti): lo fa prima di tutto, anche senza chiave, e le committa;
il `--dry-run` le conta. `--solo-pulizia` fa solo questo e non apre il client dell'AI: è il
lancio che serve in produzione, senza spesa.
"""

import asyncio
import sys

from app.core.db import SessionLocal
from app.domain.substitutions import SubstitutionContext
from app.repositories.substitutions import (
    drop_non_food_substitutions,
    non_food_substitutions,
    pending_voices,
)
from app.services.substitutions import decide_substitutions, measured_cost

FLAG_DRY_RUN = "--dry-run"
FLAG_LIMIT = "--limit"
FLAG_ONLY_CLEANUP = "--solo-pulizia"
# quante voci elenca il `--dry-run`: il resto si conta
SHOWN = 20


def parse(argv: list[str]) -> tuple[bool, int | None, bool] | str:
    """`(dry_run, limit, only_cleanup)`, o il messaggio d'errore da stampare."""
    dry_run = False
    only_cleanup = False
    limit: int | None = None
    position = 0
    while position < len(argv):
        arg = argv[position]
        if arg == FLAG_DRY_RUN:
            dry_run = True
            position += 1
            continue
        if arg == FLAG_ONLY_CLEANUP:
            only_cleanup = True
            position += 1
            continue
        if arg == FLAG_LIMIT:
            value = argv[position + 1] if position + 1 < len(argv) else ""
            if not value.isdigit() or int(value) < 1:
                return f"uso: {FLAG_LIMIT} <un numero maggiore di zero>"
            limit = int(value)
            position += 2
            continue
        return f"argomento sconosciuto: {arg}"
    if only_cleanup and limit is not None:
        return f"{FLAG_ONLY_CLEANUP} non chiede niente all'AI: non va con {FLAG_LIMIT}"
    return dry_run, limit, only_cleanup


def _voices(count: int) -> str:
    return "1 voce" if count == 1 else f"{count} voci"


def _recipes(count: int) -> str:
    return "1 ricetta" if count == 1 else f"{count} ricette"


def _pending_line(count: int) -> str:
    # L'ultima riga dice sempre quanto resta, come `decide_units`: chi mette in produzione
    # legge proprio quella per sapere se deve rilanciare.
    if count == 1:
        return "1 voce resta da decidere: rilancia questo comando."
    if count:
        return f"{count} voci restano da decidere: rilancia questo comando."
    return "nessuna voce in attesa."


async def _dry_run(session, limit: int | None) -> None:
    leftover = await non_food_substitutions(session)
    if leftover:
        subject = (
            "1 voce dei sostituti di un ingrediente non alimentare: la"
            if leftover == 1
            else f"{leftover} voci dei sostituti di ingredienti non alimentari: le"
        )
        print(f"{subject} toglie il prossimo lancio (anche {FLAG_ONLY_CLEANUP}, senza l'AI).")
    voices = await pending_voices(session)
    if not voices:
        print("nessuna voce in attesa.")
        return
    savory = sum(1 for voice in voices if voice.context is SubstitutionContext.SAVORY)
    print(
        f"{_voices(len(voices))} senza sostituti: {savory} nei piatti salati, "
        f"{len(voices) - savory} nei dolci."
    )
    asked = voices[:limit] if limit is not None else voices
    order = "la più usata" if len(asked) == 1 else "dalle più usate"
    print(f"ne chiederei {len(asked)}, {order}:")
    for voice in asked[:SHOWN]:
        print(f"- {voice.name} ({voice.context.value}, {_recipes(voice.recipes)})")
    if len(asked) > SHOWN:
        others = len(asked) - SHOWN
        print("… e un'altra." if others == 1 else f"… e altre {others}.")
    calls, average = await measured_cost(session)
    if average is None:
        print(f"nessun costo misurato ancora: lancia con {FLAG_LIMIT} 20 per misurarlo.")
    else:
        print(
            f"costo medio misurato: {average:.5f} $ a voce su {calls} chiamate; "
            f"stima per {len(asked)}: {average * len(asked):.4f} $."
        )


async def main(argv: list[str]) -> int:
    parsed = parse(argv)
    # Un codice d'uscita diverso da zero, non solo la stampa: un refuso in uno script che
    # controlla l'exit code non deve passare per un successo.
    if isinstance(parsed, str):
        print(parsed)
        return 2
    dry_run, limit, only_cleanup = parsed

    async with SessionLocal() as session:
        if dry_run:
            await _dry_run(session, limit)
            return 0
        # Prima di tutto, anche prima del controllo della chiave: non costa niente e non
        # ha bisogno dell'AI.
        dropped = await drop_non_food_substitutions(session)
        await session.commit()
        if dropped == 1:
            print("Tolta 1 voce dei sostituti di un ingrediente non alimentare.")
        elif dropped:
            print(f"Tolte {dropped} voci dei sostituti di ingredienti non alimentari.")
        elif only_cleanup:
            print("Nessuna voce dei sostituti di ingredienti non alimentari.")
        if only_cleanup:
            return 0
        # Si stampa, non si logga: `app/` non configura nessun logging, e sotto `python -m`
        # una riga a `logger.info` non esce da nessuna parte (la scelta di `decide_units`).
        esito = await decide_substitutions(
            session, limit=limit, after_batch=session.commit, report=print
        )
        await session.commit()

    if esito.unavailable is not None:
        print(
            f"sostituti non disponibili ({esito.unavailable}): chi tocca «Sostituisci» trova "
            "«Nessun suggerimento ancora» e la strada a mano."
        )
    saved = "1 voce salvata" if esito.stored == 1 else f"{esito.stored} voci salvate"
    rejected = (
        "1 risposta scartata" if esito.rejected == 1 else f"{esito.rejected} risposte scartate"
    )
    print(
        f"{saved} ({esito.substitutes} con sostituti, {esito.omit} da omettere, "
        f"{esito.irreplaceable} insostituibili), {rejected}."
    )
    if esito.calls:
        spent = "costo non dichiarato" if esito.cost_usd is None else f"{esito.cost_usd:.5f} $"
        calls = "1 chiamata" if esito.calls == 1 else f"{esito.calls} chiamate"
        print(f"spesa di questo lancio: {spent} in {calls}.")
    print(_pending_line(esito.pending))
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main(sys.argv[1:])))
