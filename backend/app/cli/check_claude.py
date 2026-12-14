"""Controlla che Claude sia pronto per i Pasti, nell'immagine in cui gira.

    python -m app.cli.check_claude
    python -m app.cli.check_claude --prova

Senza argomenti non usa la rete: stampa la versione dell'SDK, lancia il binario di
Claude Code con `--version` (con un HOME temporaneo) e dice se la chiave API c'è, mai il suo
valore. Avvisa se nell'ambiente c'è `CLAUDE_CODE_OAUTH_TOKEN`, che la chat spegne (mai il
valore), e `ANTHROPIC_BASE_URL`, che il CLI eredita (mai l'indirizzo). Esce con 1 se il
binario manca o non parte. Con `--prova` fa una sola chiamata minima a Claude, per Mattia
dopo il deploy.
"""

import argparse
import asyncio
import contextlib
import os
import subprocess
import sys
import tempfile
from datetime import UTC, datetime
from importlib.metadata import version
from pathlib import Path

import claude_agent_sdk

from app.core.config import get_settings
from app.domain.meal_chat import FailureKind, failure_notice
from app.services.claude.client import SdkClaudeClient, TurnFailed, TurnFinished


async def _prova() -> int:
    """Un giro minimo con il client di produzione: «prova: ok» o «prova: <avviso>»."""
    try:
        return await _giro()
    finally:
        # La `query()` dell'SDK ha tre generatori e `aclosing` ne chiude uno: gli altri li
        # chiude il finalizzatore con un task. Lo aspettiamo (al massimo 5 s), così la
        # chiusura del CLI finisce prima che `asyncio.run` esca.
        await asyncio.sleep(0)
        altri = asyncio.all_tasks() - {asyncio.current_task()}
        if altri:
            await asyncio.wait(altri, timeout=5)


async def _giro() -> int:
    client = SdkClaudeClient()
    # `aclosing`: uscire da un `async for` non chiude il generatore (PEP 533), e a chiuderlo
    # ci penserebbe `shutdown_asyncgens` di `asyncio.run`, tutti i generatori insieme.
    async with contextlib.aclosing(
        client.run(
            system_prompt="Rispondi solo: ok", prompt="ok?", tools=[], effort="low", max_turns=1
        )
    ) as events:
        async for event in events:
            if isinstance(event, TurnFinished):
                print("prova: ok")
                return 0
            if isinstance(event, TurnFailed):
                f = event.failure
                print(f"prova: {failure_notice(f.kind, f.resets_at, datetime.now(UTC))}")
                return 1
    print(f"prova: {failure_notice(FailureKind.INTERRUPTED, None, datetime.now(UTC))}")
    return 1


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="python -m app.cli.check_claude")
    parser.add_argument("--prova", action="store_true", help="una chiamata vera a Claude")
    args = parser.parse_args(argv)

    print(f"claude-agent-sdk {version('claude-agent-sdk')}")
    binario = Path(claude_agent_sdk.__file__).parent / "_bundled" / "claude"
    try:
        with tempfile.TemporaryDirectory() as home:
            risultato = subprocess.run(
                [str(binario), "--version"],
                capture_output=True,
                text=True,
                timeout=30,
                env={**os.environ, "HOME": home},
            )
    except (OSError, subprocess.SubprocessError) as exc:
        print(f"binario: {binario} → non parte ({exc})")
        return 1
    if risultato.returncode != 0:
        print(f"binario: {binario} → esce con {risultato.returncode}: {risultato.stderr.strip()}")
        return 1
    print(f"binario: {binario} → {risultato.stdout.strip()}")

    chiave = bool(get_settings().anthropic_api_key)
    print("chiave API: presente" if chiave else "chiave API: assente")
    if os.environ.get("CLAUDE_CODE_OAUTH_TOKEN"):
        # mai il valore: solo che c'è
        print(
            "attenzione: CLAUDE_CODE_OAUTH_TOKEN è nell'ambiente; la chat lo ignora e usa la "
            "chiave API."
        )
    if os.environ.get("ANTHROPIC_BASE_URL"):
        # mai il valore: un indirizzo può portare dentro un utente e una password
        print(
            "attenzione: ANTHROPIC_BASE_URL è nell'ambiente; il CLI di Claude Code la eredita e "
            "manderebbe la chiave API a quell'indirizzo."
        )

    if args.prova:
        return asyncio.run(_prova())
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
