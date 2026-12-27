from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.exc import OperationalError

from app.main import app

URL = "/api/v1/session"
ORIGIN = "https://localhost"
BODY = {"login": "tester", "password": "sensitive-test-value"}


@pytest.mark.parametrize(
    "base,headers",
    [
        ("http://localhost", {"Origin": ORIGIN, "X-Forwarded-Proto": "https"}),
        (ORIGIN, {}),
        (ORIGIN, {"Origin": "https://other.example"}),
        (ORIGIN, {"Origin": ORIGIN, "Host": "other.example"}),
    ],
)
def test_untrusted_login_rejected_before_database(monkeypatch, base, headers):
    monkeypatch.setenv("SKLAD_ORIGIN", ORIGIN)
    with TestClient(app, base_url=base) as client, patch("app.db.get_engine") as engine:
        result = client.post(URL, json=BODY, headers=headers)
        assert result.status_code == 403
        assert result.headers["cache-control"] == "no-store"
        engine.assert_not_called()


def test_no_credentials_in_errors(monkeypatch):
    monkeypatch.setenv("SKLAD_ORIGIN", ORIGIN)
    with TestClient(app, base_url=ORIGIN, headers={"Origin": ORIGIN}) as client:
        for bad in [{**BODY, "role": "owner"}, {**BODY, "password": [BODY["password"]]}]:
            result = client.post(URL, json=bad)
            assert result.status_code == 422
            assert BODY["password"] not in result.text
        with patch(
            "app.db.get_engine", side_effect=OperationalError("sql", {}, Exception("secret"))
        ):
            result = client.post(URL, json=BODY)
            assert result.status_code == 503
            assert "secret" not in result.text
