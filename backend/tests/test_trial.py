from unittest.mock import patch

import certifi
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.pool import NullPool

from app import db
from app.main import app

HOST = "trial-warehouse.vercel.app"
DSN = "postgresql://moy_sklad_api:dummy@ep-trial-pooler.eu-central-1.aws.neon.tech/sklad_trial"


@pytest.fixture
def trial(monkeypatch):
    monkeypatch.setenv("VERCEL", "1")
    monkeypatch.setenv("VERCEL_ENV", "production")
    monkeypatch.setenv("VERCEL_PROJECT_PRODUCTION_URL", HOST)
    monkeypatch.setenv("SKLAD_DATABASE_URL", DSN)
    db.get_engine.cache_clear()
    yield
    db.get_engine.cache_clear()


@pytest.mark.parametrize(
    "env,host,proto,origin",
    [
        ("preview", HOST, "https", HOST),
        ("production", "other.vercel.app", "https", HOST),
        ("production", HOST, "http", HOST),
        ("production", HOST, "https", "external.example"),
        ("production", HOST, "https", ""),
    ],
)
def test_reject_before_database(trial, monkeypatch, env, host, proto, origin):
    monkeypatch.setenv("VERCEL_ENV", env)
    with (
        TestClient(app, base_url="https://" + host) as client,
        patch("app.db.get_engine") as engine,
    ):
        headers = {"X-Forwarded-Proto": proto}
        if origin:
            headers["Origin"] = "https://" + origin
        response = client.post(
            "/api/v1/session", headers=headers, json={"login": "test", "password": "unused"}
        )
        assert response.status_code == 403
        engine.assert_not_called()


@pytest.mark.parametrize(
    "dsn",
    [
        "",
        DSN.replace("moy_sklad_api", "neondb_owner"),
        DSN.replace("-pooler", ""),
        DSN.replace("neon.tech", "example.org"),
    ],
)
def test_trial_has_no_local_or_privileged_fallback(trial, monkeypatch, dsn):
    monkeypatch.setenv("SKLAD_DATABASE_URL", dsn)
    with pytest.raises(ValueError):
        db.get_engine()


def test_neon_pooler_tls(trial, monkeypatch):
    monkeypatch.setenv("SKLAD_DATABASE_URL", DSN + "?sslmode=disable&host=other.example&user=owner")
    with patch.object(db, "create_engine", wraps=db.create_engine) as create:
        engine = db.get_engine()
        assert isinstance(engine.pool, NullPool)
        assert engine.url.username == "moy_sklad_api"
        assert not engine.url.query
        args = create.call_args.kwargs["connect_args"]
        assert args["sslmode"] == "verify-full"
        assert args["sslrootcert"] == certifi.where()
        assert args["prepare_threshold"] is None
