"""Local HTTPS and isolated Vercel trial access."""

import hashlib
import os
import re
import secrets
from datetime import UTC, datetime
from uuid import uuid4

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError
from fastapi import APIRouter, FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from app import db

router = APIRouter()
COOKIE = "__Host-sklad"
hasher = PasswordHasher()
_dummy = hasher.hash(secrets.token_urlsafe(32))

# Used after locking both accounts. Old workers without a verified owner stay locked out.
ACTIVE_ACCOUNT = """
    u.state='active' AND u.mfa_ref IS NULL
    AND u.owner_id IS NOT DISTINCT FROM :owner
    AND (
        (u.role='owner' AND u.owner_id IS NULL)
        OR (u.role='worker' AND EXISTS (
            SELECT 1 FROM app_user a
            WHERE a.id=u.owner_id AND a.role='owner' AND a.state='active'
        ))
    )
"""


class Login(BaseModel):
    model_config = ConfigDict(extra="forbid", str_min_length=1, str_max_length=1000)
    login: str
    password: str = Field(repr=False)
    otp: str | None = Field(default=None, repr=False)


class Denied(Exception):
    def __init__(self, status, code, message):
        self.status, self.code, self.message = status, code, message


def reply(data, status=200):
    return JSONResponse(data, status_code=status, headers={"Cache-Control": "no-store"})


def install_handlers(app: FastAPI):
    @app.exception_handler(Denied)
    async def denied(request, exc):
        return reply(
            {"code": exc.code, "message": exc.message, "traceId": str(uuid4())}, exc.status
        )

    @app.exception_handler(RequestValidationError)
    async def invalid(request, exc):
        return await denied(request, Denied(422, "INVALID_FIELD", "Проверьте поля запроса."))

    @app.exception_handler(SQLAlchemyError)
    async def unavailable(request, exc):
        return await denied(request, Denied(503, "UNAVAILABLE", "Сервис временно недоступен."))


def check_origin(request: Request):
    origin = os.getenv("SKLAD_ORIGIN", "")
    secure = request.url.scheme == "https"
    if db.on_vercel():
        host = os.getenv("VERCEL_PROJECT_PRODUCTION_URL", "")
        origin = "https://" + host
        forwarded = request.headers.getlist("x-forwarded-proto")
        secure = forwarded == ["https"] if forwarded else secure
        allowed = os.getenv("VERCEL_ENV") == "production" and re.fullmatch(
            r"[a-z0-9][a-z0-9-]{0,62}\.vercel\.app", host
        )
    else:
        allowed = re.fullmatch(r"https://(?:localhost|127\.0\.0\.1)(?::[0-9]{1,5})?", origin)
    if not (
        allowed
        and secure
        and request.headers.getlist("host") == [origin[8:]]
        and (request.method == "GET" or request.headers.getlist("origin") == [origin])
    ):
        raise Denied(403, "FORBIDDEN", "Доступ запрещён.")


def digest(value: str):
    return hashlib.sha256(value.encode()).hexdigest()


def csrf(token):
    return digest("csrf:" + token)


def check_csrf(request, user):
    values = request.headers.getlist("x-csrf-token")
    if len(values) != 1 or not secrets.compare_digest(user.csrf_hash, digest(values[0])):
        raise Denied(403, "FORBIDDEN", "Проверьте сеанс.")


def access_engine():
    try:
        return db.get_engine()
    except ValueError:
        raise Denied(503, "UNAVAILABLE", "Сервис временно недоступен.") from None


def charge(login):
    # Commit separately so an unsuccessful authentication still consumes its quota.
    with access_engine().begin() as conn:
        for key, maximum in (("global", 50), (digest(login), 5)):
            count = conn.scalar(
                text("""
                INSERT INTO login_limit AS l (bucket, attempts) VALUES (:key, 1)
                ON CONFLICT (bucket) DO UPDATE SET
                    attempts = CASE WHEN l.started_at <= now() - interval '1 minute'
                                    THEN 1 ELSE l.attempts + 1 END,
                    started_at = CASE WHEN l.started_at <= now() - interval '1 minute'
                                         THEN now() ELSE l.started_at END
                RETURNING attempts
            """),
                {"key": key},
            )
            if count > maximum:
                return False
            if key == "global" and count == 1:
                conn.execute(
                    text("DELETE FROM login_limit WHERE started_at < now() - interval '1 day'")
                )
    return True


def session_body(user, expires, token):
    return reply(
        {
            "userId": str(user.id),
            "displayName": user.display_name,
            "role": user.role,
            "expiresAt": expires.isoformat(),
            "csrfToken": csrf(token),
        }
    )


def revoke(conn, token):
    conn.execute(
        text("""
        UPDATE user_session SET revoked_at=clock_timestamp()
        WHERE token_hash=:hash AND revoked_at IS NULL
    """),
        {"hash": digest(token)},
    )


def check_second_factor(conn, user, body):
    if not db.on_vercel():
        return
    if user.role != "owner":
        if "otp" in body.model_fields_set:
            raise Denied(400, "INVALID_REQUEST", "Проверьте параметры входа.")
        return

    import pyotp

    # A trial has exactly one owner. Never accept a missing key as password-only access.
    secret = os.getenv("SKLAD_OWNER_TOTP", "")
    if not re.fullmatch(r"[A-Z2-7]{32}", secret):
        raise Denied(503, "UNAVAILABLE", "Вход администратора ещё не настроен.")
    if body.otp is None:
        raise Denied(401, "OTP_REQUIRED", "Введите код из приложения.")
    totp = pyotp.TOTP(secret)
    now = datetime.now(UTC)
    if not re.fullmatch(r"[0-9]{6}", body.otp) or not totp.verify(body.otp, for_time=now):
        raise Denied(401, "LOGIN_FAILED", "Не удалось войти.")
    # Claim this time step atomically with the session, even across different instances.
    claimed = conn.scalar(
        text("""
            INSERT INTO login_limit (bucket, attempts) VALUES (:key, 1)
            ON CONFLICT DO NOTHING RETURNING attempts
        """),
        {"key": f"totp:{user.id}:{totp.timecode(now)}"},
    )
    if not claimed:
        raise Denied(401, "LOGIN_FAILED", "Не удалось войти.")


@router.post("/session")
def sign_in(request: Request, body: Login):
    check_origin(request)
    if request.headers.get("content-type", "").split(";")[0].strip().lower() != "application/json":
        raise Denied(400, "INVALID_REQUEST", "Требуется JSON.")
    login = body.login.strip().casefold()
    if "\x00" in login or ("otp" in body.model_fields_set and not db.on_vercel()):
        raise Denied(400, "INVALID_REQUEST", "Проверьте параметры входа.")
    if not charge(login):
        raise Denied(429, "TRY_LATER", "Повторите вход через минуту.")
    engine = access_engine()
    with engine.connect() as conn:
        account = conn.execute(
            text("""
            SELECT id, owner_id, password_hash, auth_epoch FROM app_user WHERE login_key=:login
        """),
            {"login": login},
        ).first()
    try:
        valid = hasher.verify(account.password_hash if account else _dummy, body.password)
    except (VerificationError, InvalidHashError):
        valid = False
    if not valid or not account:
        raise Denied(401, "LOGIN_FAILED", "Не удалось войти.")
    token = secrets.token_urlsafe(32)
    with engine.begin() as conn:
        lock_membership(conn, account)
        user = conn.execute(
            text(f"""
            SELECT u.id, u.role, u.display_name FROM app_user u
            WHERE u.id=:id AND u.auth_epoch=:epoch AND {ACTIVE_ACCOUNT}
        """),
            {"id": account.id, "epoch": account.auth_epoch, "owner": account.owner_id},
        ).first()
        if not user:
            raise Denied(401, "LOGIN_FAILED", "Не удалось войти.")
        check_second_factor(conn, user, body)
        if old := request.cookies.get(COOKIE):
            revoke(conn, old)
        expires = conn.scalar(
            text("""
            INSERT INTO user_session (user_id, token_hash, csrf_hash, auth_epoch, expires_at)
            VALUES (:id,:token,:csrf,:epoch, now()+interval '8 hours') RETURNING expires_at
        """),
            {
                "id": user.id,
                "token": digest(token),
                "csrf": digest(csrf(token)),
                "epoch": account.auth_epoch,
            },
        )
    response = session_body(user, expires, token)
    response.set_cookie(COOKIE, token, secure=True, httponly=True, samesite="lax", path="/")
    return response


def lock_account(conn, uid):
    conn.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:uid, 0))"), {"uid": str(uid)})


def lock_membership(conn, account):
    # Staff changes and stock writes share this transaction lock, including the first
    # warehouse mutation. Always take the owner lock before the worker lock.
    if account.owner_id is not None:
        lock_account(conn, account.owner_id)
    lock_account(conn, account.id)


def current(conn, request):
    token = request.cookies.get(COOKIE, "")
    params = {"hash": digest(token)}
    account = conn.execute(
        text("""
            SELECT u.id, u.owner_id FROM user_session s JOIN app_user u ON u.id=s.user_id
            WHERE s.token_hash=:hash AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()
        """),
        params,
    ).first()
    if account:
        lock_membership(conn, account)
        user = conn.execute(
            text(f"""
            SELECT u.id, u.owner_id, u.display_name, u.role, s.expires_at, s.csrf_hash
            FROM user_session s JOIN app_user u ON u.id=s.user_id
            WHERE s.token_hash=:hash AND u.id=:id
              AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()
              AND u.auth_epoch=s.auth_epoch AND {ACTIVE_ACCOUNT}
            FOR UPDATE OF s
        """),
            {**params, "id": account.id, "owner": account.owner_id},
        ).first()
        if user:
            return user, token
    raise Denied(401, "SESSION_EXPIRED", "Войдите заново.")


@router.get("/session")
def get_session(request: Request):
    check_origin(request)
    with access_engine().begin() as conn:
        user, token = current(conn, request)
        return session_body(user, user.expires_at, token)


@router.post("/session/logout")
def logout(request: Request):
    check_origin(request)
    with access_engine().begin() as conn:
        user, token = current(conn, request)
        check_csrf(request, user)
        revoke(conn, token)
    response = reply({"ok": True})
    response.delete_cookie(COOKIE, secure=True, httponly=True, samesite="lax", path="/")
    return response
