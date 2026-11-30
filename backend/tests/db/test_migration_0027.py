"""La migrazione 0027 sale e scende: via `ingredients.composition_ref`.

Su un database suo, come `test_migration_0024.py`; Alembic gira in un sottoprocesso.
"""

import os
import subprocess
import uuid

import pytest_asyncio
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

TEST_DATABASE_URL = os.environ.get(
    "TEST_DATABASE_URL", "postgresql+asyncpg://spena:spena@localhost:5433/spena_test"
)
SERVER, _, TEST_DB = TEST_DATABASE_URL.rpartition("/")
SCRATCH_DB = f"{TEST_DB}_migrazione_0027"


def alembic(url: str, *args: str) -> None:
    subprocess.run(["alembic", *args], check=True, env={**os.environ, "DATABASE_URL": url})


@pytest_asyncio.fixture
async def scratch_url():
    admin = create_async_engine(f"{SERVER}/postgres", isolation_level="AUTOCOMMIT")
    async with admin.connect() as conn:
        await conn.execute(text(f'DROP DATABASE IF EXISTS "{SCRATCH_DB}" WITH (FORCE)'))
        await conn.execute(text(f'CREATE DATABASE "{SCRATCH_DB}"'))
    try:
        yield f"{SERVER}/{SCRATCH_DB}"
    finally:
        async with admin.connect() as conn:
            await conn.execute(text(f'DROP DATABASE IF EXISTS "{SCRATCH_DB}" WITH (FORCE)'))
        await admin.dispose()


async def _scalar(url: str, sql: str):
    engine = create_async_engine(url)
    try:
        async with engine.connect() as conn:
            return (await conn.execute(text(sql))).scalar()
    finally:
        await engine.dispose()


async def _colonna(url: str) -> int:
    return await _scalar(
        url,
        "SELECT count(*) FROM information_schema.columns "
        "WHERE table_name = 'ingredients' AND column_name = 'composition_ref' "
        "AND is_nullable = 'YES' AND character_maximum_length = 60",
    )


async def test_la_0027_sale_e_scende(scratch_url):
    alembic(scratch_url, "upgrade", "0026")
    assert await _colonna(scratch_url) == 1
    alembic(scratch_url, "upgrade", "head")
    assert await _scalar(
        scratch_url,
        "SELECT count(*) FROM information_schema.columns "
        "WHERE table_name = 'ingredients' AND column_name = 'composition_ref'",
    ) == 0
    alembic(scratch_url, "downgrade", "0026")
    assert await _colonna(scratch_url) == 1
