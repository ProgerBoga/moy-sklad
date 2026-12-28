"""RUN_PG_TESTS=1 requires a disposable, freshly migrated PostgreSQL database."""

import os
from contextlib import contextmanager
from datetime import UTC, datetime
from secrets import token_urlsafe
from types import SimpleNamespace
from uuid import uuid4

import pytest
from argon2 import PasswordHasher
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app import db
from app.main import app

pytestmark = pytest.mark.skipif(
    os.getenv("RUN_PG_TESTS") != "1", reason="requires disposable PostgreSQL"
)

ORIGIN = "https://localhost"
SESSION = "/api/v1/session"
LOGOUT = SESSION + "/logout"
COOKIE = "__Host-sklad"
STAFF = "/api/v1/staff"


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("SKLAD_ORIGIN", ORIGIN)
    with TestClient(app, base_url=ORIGIN, headers={"Origin": ORIGIN}) as client:
        yield client


@pytest.fixture
def team(monkeypatch):
    """Run the HTTP handlers as the real API role, rolling back all fixture data."""
    with db.get_engine().connect() as conn:
        assert not conn.scalar(text("SELECT count(*) FROM app_user WHERE role='owner'"))
        owner = {"login": str(uuid4()), "password": token_urlsafe(24)}
        owner_id = conn.scalar(
            text("""
                INSERT INTO app_user(login_key,display_name,role,state,password_hash)
                VALUES (:login,'Owner','owner','active',:password) RETURNING id
            """),
            {"login": owner["login"], "password": PasswordHasher().hash(owner["password"])},
        )

        @contextmanager
        def as_api():
            with conn.begin_nested():
                conn.execute(text("SET LOCAL ROLE moy_sklad_api"))
                yield conn
                conn.execute(text("RESET ROLE"))

        monkeypatch.setattr(db, "get_engine", lambda: SimpleNamespace(begin=as_api, connect=as_api))
        yield conn, owner, owner_id
        conn.rollback()


@pytest.fixture
def worker(team):
    conn, _, owner_id = team
    uid = uuid4()
    credentials = {"login": f"worker-{uid}", "password": token_urlsafe(24)}
    conn.execute(
        text("""
            INSERT INTO app_user (id, login_key, display_name, role, state, password_hash, owner_id)
            VALUES (:id, :login, 'Сотрудник', 'worker', 'active', :hash, :owner)
        """),
        {
            "id": uid,
            "login": credentials["login"],
            "hash": PasswordHasher().hash(credentials["password"]),
            "owner": owner_id,
        },
    )
    return uid, credentials


def assert_expired(response):
    assert response.status_code == 401
    assert response.json()["code"] == "SESSION_EXPIRED"


def test_login_rotate_and_logout(client, worker):
    uid, credentials = worker
    assert_expired(client.get(SESSION))
    first = client.post(SESSION, json=credentials)
    assert first.status_code == 200
    body = first.json()
    assert set(body) == {"userId", "displayName", "role", "expiresAt", "csrfToken"}
    assert body["userId"] == str(uid)
    assert body["displayName"] == "Сотрудник"
    assert body["role"] == "worker"
    assert datetime.fromisoformat(body["expiresAt"]) > datetime.now(UTC)
    cookie = first.headers["set-cookie"].lower()
    assert "domain=" not in cookie
    assert {"secure", "httponly", "samesite=lax", "path=/"} <= set(cookie.split("; "))
    assert client.get(SESSION).json() == body
    original = client.cookies[COOKIE]
    with db.get_engine().connect() as conn:
        hashes = conn.execute(
            text("SELECT token_hash, csrf_hash FROM user_session WHERE user_id = :id"),
            {"id": uid},
        ).one()
    assert original not in hashes
    assert body["csrfToken"] not in hashes

    second = client.post(SESSION, json=credentials)
    assert second.status_code == 200
    current = client.cookies[COOKIE]
    assert current != original
    assert_expired(client.get(SESSION, headers={"Cookie": f"{COOKIE}={original}"}))
    csrf = {"X-CSRF-Token": second.json()["csrfToken"]}
    assert client.post(LOGOUT).status_code == 403
    assert client.post(LOGOUT, headers={"X-CSRF-Token": body["csrfToken"]}).status_code == 403
    assert client.post(LOGOUT, headers={**csrf, "Origin": "https://other.test"}).status_code == 403
    assert client.get(SESSION).status_code == 200
    logout = client.post(LOGOUT, headers=csrf)
    assert logout.status_code == 200
    assert logout.json() == {"ok": True}
    assert COOKIE not in client.cookies
    assert_expired(client.get(SESSION, headers={"Cookie": f"{COOKIE}={current}"}))


def test_block_and_reactivate_do_not_restore_session(client, worker):
    engine = db.get_engine()
    uid, credentials = worker
    assert client.post(SESSION, json=credentials).status_code == 200
    token = client.cookies[COOKIE]
    for state in ("blocked", "active"):
        with engine.begin() as conn:
            conn.execute(
                text("UPDATE app_user SET state = :state WHERE id = :id"),
                {"state": state, "id": uid},
            )
        assert_expired(client.get(SESSION, headers={"Cookie": f"{COOKIE}={token}"}))
        login = client.post(SESSION, json=credentials)
        if state == "blocked":
            assert login.status_code == 401
            assert login.json()["code"] == "LOGIN_FAILED"
        else:
            assert login.status_code == 200


def test_expired_session(client, worker, team):
    conn, _, _ = team
    uid, credentials = worker
    assert client.post(SESSION, json=credentials).status_code == 200
    conn.execute(
        text("""
            UPDATE user_session SET created_at = now() - interval '2 days',
                                    expires_at = now() - interval '1 day'
            WHERE user_id = :id
        """),
        {"id": uid},
    )
    assert_expired(client.get(SESSION))


def test_wrong_password_and_rate_limit(client, worker):
    _, credentials = worker
    wrong = {**credentials, "password": "wrong"}
    unknown = client.post(SESSION, json={**wrong, "login": str(uuid4())})
    assert unknown.status_code == 401
    for _ in range(5):
        response = client.post(SESSION, json=wrong)
        assert response.status_code == 401
        assert response.json()["code"] == "LOGIN_FAILED"
        assert response.json()["message"] == unknown.json()["message"]
        assert COOKIE not in client.cookies
    limited = client.post(SESSION, json=credentials)
    assert limited.status_code == 429
    assert limited.json()["code"] == "TRY_LATER"
    assert COOKIE not in client.cookies


def test_staff_visibility_and_revocation(client, worker, team):
    uid, credentials = worker
    conn, owner, owner_id = team
    with pytest.raises(IntegrityError), conn.begin_nested():
        conn.execute(text("UPDATE app_user SET state='blocked' WHERE id=:id"), {"id": owner_id})
    conn.execute(
        text("""
            INSERT INTO app_user(login_key,display_name,role,state,password_hash,owner_id)
            VALUES (:login,'Second','worker','blocked','disabled',:owner)
        """),
        {"login": str(uuid4()), "owner": owner_id},
    )
    assert client.get(STAFF).status_code == 401
    assert client.post(SESSION, json=credentials).status_code == 200
    for query in ({}, {"id": str(uid)}, {"id": str(uuid4())}, {"cursor": "bad"}):
        assert client.get(STAFF, params=query).status_code == 403
    assert client.post(SESSION, json=owner).status_code == 200
    page = client.get(STAFF, params={"limit": 1}).json()
    last = client.get(STAFF, params={"limit": 1, "cursor": page["nextCursor"]}).json()
    assert "nextCursor" not in last
    assert page["items"][0]["id"] != last["items"][0]["id"]
    result = client.get(STAFF, params={"id": str(uid), "q": "Сотр"}).json()
    assert result["items"] == [
        {
            "id": str(uid),
            "login": credentials["login"],
            "displayName": "Сотрудник",
            "role": "worker",
            "state": "active",
            "version": 1,
        }
    ]
    assert client.get(STAFF, params={"limit": 101}).status_code == 422
    conn.execute(text("UPDATE app_user SET auth_epoch=auth_epoch+1 WHERE id=:id"), {"id": owner_id})
    assert_expired(client.get(STAFF))


def test_staff_lifecycle_and_audit(client, team):
    conn, admin, admin_id = team
    password = token_urlsafe(8)[:6]
    data = {"login": "  Worker  ", "displayName": "  Сотрудник  ", "password": password}
    assert client.post(STAFF, json=data).status_code == 401
    csrf = client.post(SESSION, json=admin).json()["csrfToken"]
    assert client.post(STAFF, json=data).status_code == 403
    client.headers["X-CSRF-Token"] = csrf
    assert (
        client.post(STAFF, json=data, headers={"Origin": "https://other.test"}).status_code == 403
    )
    for invalid in (
        {"role": "owner"},
        {"owner_id": str(admin_id)},
        {"login": "  "},
        {"login": "two words"},
        {"displayName": "  "},
        {"password": "я" * 5},
        {"password": "я" * 11},
    ):
        result = client.post(STAFF, json={**data, **invalid})
        assert result.status_code == 422
        assert password not in result.text
    result = client.post(STAFF, json=data)
    assert result.status_code == 200
    created = result.json()
    assert created == {
        "id": created["id"],
        "login": "worker",
        "displayName": "Сотрудник",
        "role": "worker",
        "state": "active",
        "version": 1,
    }
    assert client.post(STAFF, json={**data, "login": "worker"}).status_code == 409
    url = f"{STAFF}/{created['id']}"
    credentials = {"login": created["login"], "password": password}
    block = {"version": 1, "state": "blocked"}
    assert client.post(f"{STAFF}/{admin_id}", json=block).status_code == 404
    assert client.post(url, json={**block, "password": password}).status_code == 422
    assert client.post(url, json=block, headers={"X-CSRF-Token": "bad"}).status_code == 403
    with TestClient(app, base_url=ORIGIN, headers={"Origin": ORIGIN}) as employee:
        login = employee.post(SESSION, json=credentials)
        assert login.status_code == 200
        employee.headers["X-CSRF-Token"] = login.json()["csrfToken"]
        assert employee.post(STAFF, json=data).status_code == 403
        assert employee.post(url, json=block).status_code == 403
        assert employee.post(url, json={"version": 1, "password": password}).status_code == 403
        assert client.post(url, json=block).json()["version"] == 2
        assert client.post(url, json=block).status_code == 409
        assert_expired(employee.get(SESSION))
        assert_expired(employee.get("/api/v1/warehouse"))
        assert employee.post(SESSION, json=credentials).status_code == 401
        enable = {"version": 2, "state": "active"}
        assert client.post(url, json=enable).json()["version"] == 3
        assert_expired(employee.get(SESSION))
        assert employee.post(SESSION, json=credentials).status_code == 200
        new_password = token_urlsafe(10)[:10]
        reset = {"version": 3, "password": new_password}
        assert client.post(url, json=reset).json()["version"] == 4
        assert_expired(employee.get(SESSION))
        assert employee.post(SESSION, json=credentials).status_code == 401
        credentials["password"] = new_password
        assert employee.post(SESSION, json=credentials).status_code == 200

    history = conn.execute(
        text("SELECT owner_id, actor_id, worker_id, kind FROM staff_event ORDER BY created_at")
    ).all()
    assert [r.kind for r in history] == ["create", "block", "activate", "password"]
    for row in history:
        assert row.actor_id == row.owner_id == admin_id
        assert str(row.worker_id) == created["id"]


def test_cross_warehouse_and_inactive_membership(client, team, worker):
    conn, _, owner_id = team
    uid, credentials = worker
    other = {"login": str(uuid4()), "password": token_urlsafe(20)}
    conn.execute(
        text("""
            INSERT INTO app_user(login_key,display_name,role,state,password_hash)
            VALUES (:login,'Other','owner','active',:hash)
        """),
        {"login": other["login"], "hash": PasswordHasher().hash(other["password"])},
    )
    client.headers["X-CSRF-Token"] = client.post(SESSION, json=other).json()["csrfToken"]
    assert client.get(STAFF).json()["items"] == []
    for change in ({"state": "blocked"}, {"password": token_urlsafe(6)}):
        assert client.post(f"{STAFF}/{uid}", json={"version": 1, **change}).status_code == 404
    assert client.post(SESSION, json=credentials).status_code == 200
    conn.execute(text("UPDATE app_user SET state='blocked' WHERE id=:id"), {"id": owner_id})
    assert_expired(client.get(SESSION))
    assert client.post(SESSION, json=credentials).status_code == 401
    orphan = {"login": str(uuid4()), "password": token_urlsafe(12)}
    conn.execute(
        text("""
            INSERT INTO app_user(login_key,display_name,role,state,password_hash)
            VALUES (:login,'Orphan','worker','active',:hash)
        """),
        {"login": orphan["login"], "hash": PasswordHasher().hash(orphan["password"])},
    )
    assert client.post(SESSION, json=orphan).status_code == 401


@pytest.mark.parametrize("length", [6, 10])
def test_bootstrap_only_once(monkeypatch, length):
    from app.bootstrap import create_owner

    with db.get_engine().connect() as conn:

        @contextmanager
        def nested():
            with conn.begin_nested():
                yield conn

        monkeypatch.setattr(db, "get_engine", lambda: SimpleNamespace(begin=nested))
        password = token_urlsafe(12)[:length]
        for invalid_length in (5, 11):
            with pytest.raises(ValueError, match="от 6 до 10"):
                create_owner("Tester", "Owner", "я" * invalid_length)
        create_owner(" Tester ", "Owner", password)
        with pytest.raises(ValueError):
            create_owner("other", "Owner", password)
        row = conn.execute(text("SELECT login_key,role,password_hash FROM app_user")).one()
        assert (row.login_key, row.role) == ("tester", "owner")
        assert PasswordHasher().verify(row.password_hash, password)
        conn.rollback()


def test_vercel_owner_totp_and_staff(monkeypatch, team, worker):
    import pyotp

    _, owner, _ = team
    _, staff = worker
    instant = datetime(2026, 1, 1, tzinfo=UTC)
    monkeypatch.setattr("app.access.datetime", SimpleNamespace(now=lambda tz: instant))
    host = "isolated-trial.vercel.app"
    origin = "https://" + host
    monkeypatch.setenv("VERCEL", "1")
    monkeypatch.setenv("VERCEL_ENV", "production")
    monkeypatch.setenv("VERCEL_PROJECT_PRODUCTION_URL", host)
    monkeypatch.delenv("SKLAD_OWNER_TOTP", raising=False)
    with TestClient(app, base_url=origin, headers={"Origin": origin}) as client:
        assert client.get("/api/v1/warehouse").status_code == 401
        assert client.post(SESSION, json=owner).status_code == 503
        secret = pyotp.random_base32()
        monkeypatch.setenv("SKLAD_OWNER_TOTP", secret)
        challenge = client.post(SESSION, json=owner)
        assert challenge.status_code == 401 and challenge.json()["code"] == "OTP_REQUIRED"
        assert COOKIE not in client.cookies
        assert client.post(SESSION, json={**owner, "otp": "abcdef"}).status_code == 401
        otp = pyotp.TOTP(secret).at(instant)
        login = client.post(SESSION, json={**owner, "otp": otp})
        assert login.status_code == 200 and login.json()["role"] == "owner"
        assert client.get("/api/v1/warehouse").status_code == 200
        client.cookies.clear()
        assert client.post(SESSION, json={**owner, "otp": otp}).status_code == 401
        assert COOKIE not in client.cookies
        assert client.post(SESSION, json=staff).status_code == 200
        assert client.get(STAFF).status_code == 403
