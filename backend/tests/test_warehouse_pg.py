"""Run only on a disposable migrated DB with SET ROLE moy_sklad_api."""

import os
from contextlib import contextmanager
from secrets import token_urlsafe
from types import SimpleNamespace
from uuid import uuid4

import pytest
from argon2 import PasswordHasher
from fastapi.testclient import TestClient
from sqlalchemy import text

from app import db
from app.main import app

pytestmark = pytest.mark.skipif(
    os.getenv("RUN_PG_TESTS") != "1", reason="requires disposable PostgreSQL"
)
ORIGIN = "https://localhost"
URL = "/api/v1/warehouse"
LOGIN = "/api/v1/session"
PRODUCT = dict(kind="product", sku="Box", title="Коробка", price=100, min=2, onHand=10)


@pytest.fixture
def warehouse(monkeypatch):
    monkeypatch.setenv("SKLAD_ORIGIN", ORIGIN)
    with db.get_engine().connect() as conn:
        password = token_urlsafe(24)
        hashed = PasswordHasher().hash(password)
        users = []
        for role in ("owner", "owner", "worker"):
            login = str(uuid4())
            users.append({"login": login, "password": password})
            conn.execute(
                text("""
                INSERT INTO app_user(login_key,display_name,role,state,password_hash)
                VALUES (:login,'Тест',:role,'active',:hashed)
            """),
                {"login": login, "role": role, "hashed": hashed},
            )

        @contextmanager
        def as_api():
            with conn.begin_nested():
                conn.execute(text("SET LOCAL ROLE moy_sklad_api"))
                yield conn
                conn.execute(text("RESET ROLE"))

        monkeypatch.setattr(db, "get_engine", lambda: SimpleNamespace(begin=as_api, connect=as_api))
        with TestClient(app, base_url=ORIGIN, headers={"Origin": ORIGIN}) as client:
            yield client, users
        conn.rollback()


def login(client, credentials):
    response = client.post(LOGIN, json=credentials)
    assert response.status_code == 200
    client.headers["X-CSRF-Token"] = response.json()["csrfToken"]


def send(client, version, action, *, key=None, expected=200):
    response = client.post(
        URL,
        json={"version": version, "action": action},
        headers={"Idempotency-Key": key or str(uuid4())},
    )
    assert response.status_code == expected, response.text
    return response.json()


def test_identity_and_concurrent_writes(warehouse):
    client, (first, second, worker) = warehouse
    assert client.get(URL).status_code == 401
    # A legacy worker with no owner must never inherit an arbitrary warehouse.
    assert client.post(LOGIN, json=worker).status_code == 401
    assert client.get(URL).status_code == 401
    send(client, 1, PRODUCT, expected=401)
    login(client, first)
    csrf = client.headers.pop("X-CSRF-Token")
    send(client, 1, PRODUCT, expected=403)
    client.headers["X-CSRF-Token"] = csrf
    send(client, 1, PRODUCT, key="bad", expected=400)
    assert client.get(URL).json()["inventory"] == []
    key = str(uuid4())
    state = send(client, 1, PRODUCT, key=key)
    assert state["version"] == 2
    assert send(client, 1, PRODUCT, key=key) == state
    assert send(client, 1, {**PRODUCT, "min": 1}, key=key, expected=409)["code"] == "KEY_REUSED"
    assert send(client, 1, PRODUCT, expected=409)["code"] == "STALE_VERSION"
    send(client, 2, {**PRODUCT, "sku": " box "}, expected=422)
    send(client, 2, {**PRODUCT, "sku": "abc", "reserved": 5}, expected=422)
    send(client, 2, {**PRODUCT, "sku": "abc", "price": True}, expected=422)
    login(client, second)
    assert client.get(URL).json()["inventory"] == []
    login(client, first)
    assert client.get(URL).json() == state


def test_order_receipt_and_money(warehouse):
    client, users = warehouse
    login(client, users[0])
    send(client, 1, PRODUCT)
    draft = dict(kind="draft", customer="Клиент", product=0, count=7)
    send(client, 2, draft)
    send(client, 3, dict(kind="delete", id=1))
    state = send(client, 4, draft)
    assert state["items"][0]["id"] == 2
    send(client, 5, dict(kind="reserve", id=2))
    send(client, 6, dict(kind="ship", id=2, amount=4), expected=422)
    send(client, 6, dict(kind="ready", id=2))
    send(client, 7, dict(kind="ship", id=2, amount=4))
    send(client, 8, dict(kind="pay", id=2, amount=401), expected=422)
    state = send(client, 8, dict(kind="pay", id=2, amount=250))
    assert state["inventory"][0]["onHand"] == 6
    assert state["inventory"][0]["reserved"] == 3
    assert state["items"][0]["paid"] == 250
    send(client, 9, draft)
    assert send(client, 10, dict(kind="reserve", id=3), expected=409)["code"] == "STOCK_SHORTAGE"
    send(client, 10, dict(kind="purchase", product=0, title="Поставщик", count=4))
    send(client, 11, dict(kind="receive", index=0))
    send(client, 12, dict(kind="receive", index=0), expected=422)
    send(client, 12, dict(kind="reserve", id=3))
    send(client, 13, dict(kind="ship", id=2, amount=3))
    send(client, 14, dict(kind="pay", id=2, amount=450))
    state = send(client, 15, dict(kind="expense", title="Доставка", amount=130))
    assert state["inventory"][0]["onHand"] == state["inventory"][0]["reserved"] == 7
    assert state["items"][1]["paid"] == 700
    assert state["items"][1]["status"] == "shipped"
    assert state["expenses"] == [{"title": "Доставка", "amount": 130}]
    assert state["received"] == [0]
    assert client.get(URL).json() == state
