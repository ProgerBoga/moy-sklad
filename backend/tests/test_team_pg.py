"""Exercise real commits with independent API connections on a disposable database."""

import os
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from secrets import token_urlsafe
from threading import Barrier
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event

from app import db
from app.bootstrap import create_owner
from app.main import app

pytestmark = pytest.mark.skipif(
    os.getenv("RUN_TEAM_PG_TESTS") != "1", reason="requires a dedicated empty PostgreSQL database"
)
ORIGIN = "https://localhost"
BASE = "/api/v1/"
WH = BASE + "warehouse"
STAFF = BASE + "staff"
LOGIN = BASE + "session"


def command(client, version, kind, key=None, **fields):
    return client.post(
        WH,
        json={"version": version, "action": dict(kind=kind, **fields)},
        headers={"Idempotency-Key": key or str(uuid4())},
    )


def signin(client, login, password):
    response = client.post(LOGIN, json=dict(login=login, password=password))
    assert response.status_code == 200
    client.headers["X-CSRF-Token"] = response.json()["csrfToken"]


@pytest.fixture
def members(monkeypatch):
    monkeypatch.setenv("SKLAD_ORIGIN", ORIGIN)
    engine = db.get_engine()
    password = token_urlsafe(6)
    login = uuid4().hex
    # create_owner itself refuses any nonempty database.
    create_owner(login, "Администратор", password)

    def as_api(conn):
        conn.exec_driver_sql("SET LOCAL ROLE moy_sklad_api")

    event.listen(engine, "begin", as_api)
    try:
        with ExitStack() as stack:
            clients = [
                stack.enter_context(TestClient(app, base_url=ORIGIN, headers={"Origin": ORIGIN}))
                for _ in range(3)
            ]
            signin(clients[0], login, password)
            users = []
            for client in clients[1:]:
                worker = dict(login=uuid4().hex, displayName="Сборщик", password=token_urlsafe(6))
                response = clients[0].post(STAFF, json=worker)
                assert response.status_code == 200, response.text
                users.append(response.json()["id"])
                signin(client, worker["login"], worker["password"])
            yield *clients, *users
    finally:
        event.remove(engine, "begin", as_api)
        # This test commits changes. Its runner disposes of the entire test DB.


def test_restricted_workspace_and_concurrency(members):
    owner, worker, other, wid, other_id = members
    with TestClient(app, base_url=ORIGIN, headers={"Origin": ORIGIN}) as guest:
        for path in (WH, WH + "/history", WH + "/version", STAFF, STAFF + "/history"):
            assert guest.get(path).status_code == 401
        assert command(guest, 1, "receive", index=0).status_code == 401
        assert guest.post(BASE + "register", json={}).status_code == 404
    assert (
        command(
            owner, 1, "product", title="Кабель", sku="C", min=1, onHand=4, price=597
        ).status_code
        == 200
    )
    assert command(owner, 2, "purchase", title="Поставщик", product=0, count=5).status_code == 200
    assert command(worker, 3, "receive", index=0).status_code == 403
    assert command(worker, 3, "expense", title="Нельзя", amount=10).status_code == 403
    assert command(worker, 3, "assign", target="purchase", ref=0, worker=wid).status_code == 403
    assert worker.get(WH + "/history").status_code == 403
    assert worker.get(STAFF).status_code == 403
    assert worker.get(STAFF + "/history").status_code == 403
    assert command(owner, 3, "assign", target="purchase", ref=0, worker=wid).status_code == 200
    assert other.get(WH).json() == {"version": 4, "tasks": []}
    assert command(other, 4, "receive", index=0).status_code == 403
    assert worker.get(WH).json() == {
        "version": 4,
        "tasks": [dict(target="purchase", ref=0, kind="receive", sku="C", title="Кабель", count=5)],
    }
    # Two authorized sessions try to receive the same goods simultaneously.
    barrier = Barrier(2)

    def receive(client):
        barrier.wait(timeout=5)
        return command(client, 4, "receive", index=0)

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(receive, (owner, worker)))
    assert sorted(r.status_code for r in results)[0] == 200
    assert sum(r.status_code == 200 for r in results) == 1
    assert owner.get(WH).json()["inventory"][0]["onHand"] == 9
    assert command(owner, 5, "draft", customer="Клиент", product=0, count=3).status_code == 200
    assert command(owner, 6, "reserve", id=1).status_code == 200
    assert command(owner, 7, "assign", target="order", ref=1, worker=wid).status_code == 200
    assert command(worker, 8, "ship", id=1, amount=1).status_code == 403
    assert command(worker, 8, "ready", id=1).status_code == 200
    assert command(owner, 9, "assign", target="order", ref=1, worker=other_id).status_code == 200
    assert command(worker, 10, "ship", id=1, amount=1).status_code == 403
    assert worker.get(WH).json()["tasks"] == []
    key = str(uuid4())
    for _ in range(2):
        result = command(other, 10, "ship", key, id=1, amount=2)
        assert result.status_code == 200
        assert result.json()["tasks"][0]["count"] == 1
    assert command(other, 11, "adjust", product=0, delta=-1, reason="Брак").status_code == 403
    assert command(owner, 11, "adjust", product=0, delta=-7, reason="Брак").status_code == 422
    assert command(owner, 11, "adjust", product=0, delta=-1, reason="Брак").status_code == 200
    assert owner.get(WH).json()["inventory"][0]["onHand"] == 6
    events = owner.get(WH + "/history").json()["items"]
    assert len(events) == 11
    assert events[0]["action"]["reason"] == "Брак"
    assert events[1]["actorId"] == other_id
    assert (
        owner.post(STAFF + "/" + other_id, json={"version": 1, "state": "blocked"}).status_code
        == 200
    )
    assert other.get(WH).status_code == 401
    assert command(other, 12, "ship", id=1, amount=1).status_code == 401
    assert (
        owner.post(STAFF + "/" + other_id, json={"version": 2, "state": "active"}).status_code
        == 200
    )
    assert other.get(WH).status_code == 401
    state = owner.get(WH).json()
    assert "worker" not in state["items"][0]
    assert state["version"] == 13
    assert owner.get(WH + "/history").json()["items"][0]["action"]["kind"] == "revoke"
    audit = owner.get(STAFF + "/history").json()["items"]
    assert [row["kind"] for row in audit] == ["activate", "block", "create", "create"]
    assert (
        len(owner.get(STAFF + "/history", params={"before": audit[1]["id"]}).json()["items"]) == 2
    )
