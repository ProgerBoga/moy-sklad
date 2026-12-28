import os
import re
from functools import lru_cache
from pathlib import Path

import certifi
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.script import ScriptDirectory
from sqlalchemy import URL, Engine, create_engine
from sqlalchemy.engine import make_url
from sqlalchemy.pool import NullPool

VERSION_SCHEMA = "public"
ALEMBIC_INI = Path(__file__).resolve().parents[1] / "alembic.ini"


def _required(name: str) -> str:
    value = os.getenv(name)
    if not value or not value.strip():
        raise ValueError(f"{name} must be set")
    return value


def on_vercel() -> bool:
    return os.getenv("VERCEL") == "1"


def trial_engine() -> Engine:
    if os.getenv("VERCEL_ENV") != "production":
        raise ValueError("No database in preview")
    raw = make_url(_required("SKLAD_DATABASE_URL"))
    if not (
        raw.drivername == "postgresql"
        and raw.username == "moy_sklad_api"
        and raw.password
        and raw.database
        and raw.port in (None, 5432)
        and re.fullmatch(r"ep-[a-z0-9-]+-pooler\.[a-z0-9.-]+\.neon\.tech", raw.host or "")
    ):
        raise ValueError("Expected restricted Neon pooler credentials")
    # Rebuild from fields so DSN query parameters cannot override the role, host or TLS.
    url = URL.create(
        "postgresql+psycopg",
        username=raw.username,
        password=raw.password,
        database=raw.database,
        host=raw.host,
        port=5432,
    )
    return create_engine(
        url,
        poolclass=NullPool,
        hide_parameters=True,
        connect_args={
            "connect_timeout": 8,
            "prepare_threshold": None,
            "sslmode": "verify-full",
            "sslrootcert": certifi.where(),
        },
    )


@lru_cache(maxsize=1)
def get_engine() -> Engine:
    if on_vercel():
        return trial_engine()

    port = int(os.getenv("POSTGRES_PORT", "5432"))
    if not 1 <= port <= 65535:
        raise ValueError("POSTGRES_PORT must be between 1 and 65535")

    url = URL.create(
        "postgresql+psycopg",
        username=_required("POSTGRES_USER"),
        password=_required("POSTGRES_PASSWORD"),
        database=_required("POSTGRES_DB"),
        host=os.getenv("POSTGRES_HOST") or "db",
        port=port,
    )
    return create_engine(
        url,
        connect_args={"connect_timeout": 3},
        pool_timeout=3,
        pool_pre_ping=True,
    )


@lru_cache(maxsize=1)
def _expected_head() -> str | None:
    scripts = ScriptDirectory.from_config(Config(str(ALEMBIC_INI)))
    heads = scripts.get_heads()
    return heads[0] if len(heads) == 1 else None


def check_schema() -> bool:
    """Compare the image's single Alembic head with the live database, without writes."""
    expected = _expected_head()
    if expected is None:
        return False
    with get_engine().connect() as connection:
        context = MigrationContext.configure(
            connection=connection, opts={"version_table_schema": VERSION_SCHEMA}
        )
        return context.get_current_heads() == (expected,)
