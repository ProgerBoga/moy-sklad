from collections.abc import Iterator
from io import StringIO
from unittest.mock import patch

import pytest
from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory

from app import db


@pytest.fixture
def postgres_env(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setenv("POSTGRES_USER", "test_user")
    monkeypatch.setenv("POSTGRES_PASSWORD", "test@:/%#? +!")
    monkeypatch.setenv("POSTGRES_DB", "test_db")
    monkeypatch.delenv("POSTGRES_HOST", raising=False)
    monkeypatch.delenv("POSTGRES_PORT", raising=False)
    db.get_engine.cache_clear()
    yield
    db.get_engine.cache_clear()


def test_engine_configuration(postgres_env: None) -> None:
    with patch.object(db, "create_engine", wraps=db.create_engine) as create:
        engine = db.get_engine()
        assert db.get_engine() is engine
        create.assert_called_once()
        assert create.call_args.kwargs["connect_args"]["connect_timeout"] == 3

    url = engine.url
    assert url.drivername == "postgresql+psycopg"
    assert url.username == "test_user"
    assert url.password == "test@:/%#? +!"
    assert url.database == "test_db"
    assert (url.host, url.port) == ("db", 5432)


def test_custom_address(postgres_env: None, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("POSTGRES_HOST", "db.example.test")
    monkeypatch.setenv("POSTGRES_PORT", "15432")
    url = db.get_engine().url
    assert (url.host, url.port) == ("db.example.test", 15432)


@pytest.mark.parametrize("name", ["POSTGRES_USER", "POSTGRES_PASSWORD", "POSTGRES_DB"])
def test_required_settings(postgres_env: None, monkeypatch: pytest.MonkeyPatch, name: str) -> None:
    monkeypatch.delenv(name)
    with pytest.raises(ValueError, match=name):
        db.get_engine()
    monkeypatch.setenv(name, "  ")
    with pytest.raises(ValueError, match=name):
        db.get_engine()


@pytest.mark.parametrize("port", ["0", "65536", "invalid"])
def test_invalid_port(postgres_env: None, monkeypatch: pytest.MonkeyPatch, port: str) -> None:
    monkeypatch.setenv("POSTGRES_PORT", port)
    with pytest.raises(ValueError):
        db.get_engine()


def test_schema_requires_only_the_current_head() -> None:
    scripts = ScriptDirectory.from_config(Config(str(db.ALEMBIC_INI)))
    assert scripts.get_base() == "0001_baseline"
    (head,) = scripts.get_heads()

    with (
        patch.object(db, "get_engine"),
        patch.object(db.MigrationContext, "configure") as configure,
    ):
        heads = configure.return_value.get_current_heads
        heads.return_value = ()
        assert db.check_schema() is False
        heads.return_value = ("unknown",)
        assert db.check_schema() is False
        heads.return_value = (head, "other")
        assert db.check_schema() is False
        heads.return_value = (head,)
        assert db.check_schema() is True
        assert configure.call_args.kwargs["opts"]["version_table_schema"] == "public"


def test_baseline_offline_sql(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("POSTGRES_PASSWORD", raising=False)
    output = StringIO()
    config = Config(str(db.ALEMBIC_INI), output_buffer=output)
    with patch("logging.config.fileConfig"):
        command.upgrade(config, "0001_baseline", sql=True)
        upgrade = output.getvalue()
        assert upgrade.count("CREATE TABLE") == 1
        assert "CREATE TABLE public.alembic_version" in upgrade
        assert "INSERT INTO public.alembic_version" in upgrade
        assert "'0001_baseline'" in upgrade

        output = StringIO()
        config.output_buffer = output
        command.downgrade(config, "0001_baseline:base", sql=True)
        assert "DELETE FROM public.alembic_version" in output.getvalue()


def test_access_migration_offline_sql(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("POSTGRES_PASSWORD", raising=False)
    output = StringIO()
    config = Config(str(db.ALEMBIC_INI), output_buffer=output)
    with patch("logging.config.fileConfig"):
        command.upgrade(config, "0001_baseline:0002_access", sql=True)
        upgrade = output.getvalue()
        assert "CREATE TRIGGER guard_account" in upgrade
        assert (
            "GRANT INSERT, UPDATE (revoked_at) ON public.user_session TO moy_sklad_api" in upgrade
        )
        assert "INSERT INTO public.app_user" not in upgrade

        config.output_buffer = output = StringIO()
        command.downgrade(config, "0002_access:0001_baseline", sql=True)
        downgrade = output.getvalue()
        assert downgrade.index("DROP TABLE public.user_session") < downgrade.index(
            "DROP TABLE public.app_user"
        )
        assert "DROP FUNCTION public.guard_account()" in downgrade
        for table in ("app_user", "user_session", "login_limit"):
            assert f"CREATE TABLE public.{table} (" in upgrade
            assert f"DROP TABLE public.{table}" in downgrade
