from collections.abc import Iterator
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from app.main import app


@pytest.fixture
def client() -> Iterator[TestClient]:
    with TestClient(app) as client:
        yield client


def test_live_does_not_require_database(client: TestClient) -> None:
    with patch("app.db.check_schema") as check_schema:
        response = client.get("/health/live")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}
    check_schema.assert_not_called()


@pytest.mark.parametrize(
    "failure",
    [False, RuntimeError("sensitive connection details")],
    ids=["revision-mismatch", "database-error"],
)
def test_readiness_recovers(
    client: TestClient, failure: bool | Exception, caplog: pytest.LogCaptureFixture
) -> None:
    with patch("app.db.check_schema", side_effect=[failure, True]):
        unavailable = client.get("/health/ready")
        recovered = client.get("/health/ready")

    assert unavailable.status_code == 503
    assert unavailable.json() == {"status": "unavailable"}
    assert "sensitive connection details" not in caplog.text
    assert recovered.status_code == 200
    assert recovered.json() == {"status": "ok"}


def test_ready_rejects_post_before_checking_database(client: TestClient) -> None:
    with patch("app.db.check_schema") as check_schema:
        response = client.post("/health/ready")

    assert response.status_code == 405
    check_schema.assert_not_called()


@pytest.mark.parametrize(
    "path", ["/docs", "/redoc", "/openapi.json", "/api/v1/health/live", "/api/v1/health/ready"]
)
def test_docs_and_versioned_probes_are_absent(client: TestClient, path: str) -> None:
    assert client.get(path).status_code == 404
