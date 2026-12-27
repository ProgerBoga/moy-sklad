"""Administrator-only management of employees in one warehouse."""

from base64 import urlsafe_b64decode, urlsafe_b64encode
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text

from app import access, warehouse
from app.access import Denied
from app.bootstrap import PASSWORD_HINT, PASSWORD_MAX, PASSWORD_MIN

router = APIRouter(prefix="/staff")
FIELDS = "id, login_key, display_name, role, state, version"


class StaffInput(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class CreateWorker(StaffInput):
    login: str
    displayName: str
    password: str = Field(repr=False)


class ChangeState(StaffInput):
    version: int = Field(ge=1, le=9_007_199_254_740_991)
    state: Literal["active", "blocked"]


class ResetPassword(StaffInput):
    version: int = Field(ge=1, le=9_007_199_254_740_991)
    password: str = Field(repr=False)


def administrator(conn, request):
    user, _ = access.current(conn, request)
    if user.role != "owner":
        raise Denied(403, "FORBIDDEN", "Доступно только администратору.")
    if request.method != "GET":
        access.check_csrf(request, user)
    return user


def password_hash(password):
    if (
        not PASSWORD_MIN <= len(password) <= PASSWORD_MAX
        or not password.strip()
        or "\x00" in password
    ):
        raise Denied(
            422, "INVALID_FIELD", f"Введите пароль длиной {PASSWORD_HINT}, не одни пробелы."
        )
    return access.hasher.hash(password)


def worker_info(row):
    return {
        "id": str(row.id),
        "login": row.login_key,
        "displayName": row.display_name,
        "role": row.role,
        "state": row.state,
        "version": row.version,
    }


def audit(conn, admin, worker, kind):
    conn.execute(
        text("""
            INSERT INTO staff_event(owner_id,actor_id,worker_id,kind)
            VALUES (:owner,:owner,:worker,:kind)
        """),
        {"owner": admin.id, "worker": worker.id, "kind": kind},
    )


def cursor_for(uid):
    return urlsafe_b64encode(uid.bytes).decode().rstrip("=")


@router.get("")
def staff(request: Request):
    access.check_origin(request)
    with access.access_engine().begin() as conn:
        admin = administrator(conn, request)
        params = request.query_params
        try:
            limit = int(params.get("limit", "30"))
            q = params.get("q", "")
            if not 1 <= limit <= 100 or ("q" in params and not 1 <= len(q) <= 1000) or "\x00" in q:
                raise ValueError
            filters = [
                "owner_id=:owner",
                "role='worker'",
                "(strpos(lower(display_name),lower(:q))>0 OR strpos(login_key,lower(:q))>0)",
            ]
            args = {"owner": admin.id, "q": q, "limit": limit + 1}
            if "id" in params:
                args["id"] = UUID(params["id"])
                filters.append("id=:id")
            if "cursor" in params:
                after = UUID(bytes=urlsafe_b64decode(params["cursor"] + "=="))
                if cursor_for(after) != params["cursor"]:
                    raise ValueError
                args["after"] = after
                filters.append("id>:after")
        except ValueError:
            raise Denied(422, "INVALID_FIELD", "Проверьте параметры списка.") from None
        rows = conn.execute(
            text(
                f"SELECT {FIELDS} FROM app_user WHERE "
                + " AND ".join(filters)
                + " ORDER BY id LIMIT :limit"
            ),
            args,
        ).all()
        page = {
            "asOf": conn.scalar(text("SELECT now()")).isoformat(),
            "items": [worker_info(row) for row in rows[:limit]],
        }
        if len(rows) > limit:
            page["nextCursor"] = cursor_for(rows[limit - 1].id)
        return access.reply(page)


@router.post("")
def add_worker(request: Request, body: CreateWorker):
    access.check_origin(request)
    with access.access_engine().begin() as conn:
        admin = administrator(conn, request)
        login = body.login.strip().casefold()
        name = body.displayName.strip()
        if not 1 <= len(login) <= 64 or not login.isprintable() or " " in login:
            raise Denied(422, "INVALID_FIELD", "Введите логин до 64 символов без пробелов.")
        if not 1 <= len(name) <= 120 or not name.isprintable():
            raise Denied(422, "INVALID_FIELD", "Введите имя сотрудника до 120 символов.")
        row = conn.execute(
            text(f"""
                INSERT INTO app_user(login_key,display_name,password_hash,role,state,owner_id)
                VALUES (:login,:name,:hash,'worker','active',:owner)
                ON CONFLICT (login_key) DO NOTHING RETURNING {FIELDS}
            """),
            {"login": login, "name": name, "hash": password_hash(body.password), "owner": admin.id},
        ).first()
        if not row:
            raise Denied(409, "LOGIN_TAKEN", "Этот логин занят. Выберите другой.")
        audit(conn, admin, row, "create")
        return access.reply(worker_info(row))


@router.get("/history")
def staff_history(request: Request, before: UUID | None = None):
    access.check_origin(request)
    with access.access_engine().begin() as conn:
        admin = administrator(conn, request)
        rows = conn.execute(
            text("""
                SELECT e.id, e.created_at, e.kind, a.display_name AS actor,
                       w.display_name AS worker, w.login_key AS login
                FROM staff_event e
                JOIN app_user a ON a.id=e.actor_id AND a.id=e.owner_id
                JOIN app_user w ON w.id=e.worker_id AND w.owner_id=e.owner_id
                WHERE e.owner_id=:owner AND (
                    CAST(:before AS uuid) IS NULL OR (e.created_at,e.id) < (
                        SELECT created_at,id FROM staff_event WHERE id=:before AND owner_id=:owner
                    )
                )
                ORDER BY e.created_at DESC, e.id DESC LIMIT 51
            """),
            {"owner": admin.id, "before": before},
        ).all()
        return access.reply(
            {
                "items": [
                    dict(
                        id=str(row.id),
                        at=row.created_at.isoformat(),
                        kind=row.kind,
                        actor=row.actor,
                        worker=row.worker,
                        login=row.login,
                    )
                    for row in rows[:50]
                ],
                "more": len(rows) > 50,
            }
        )


@router.post("/{worker_id}")
def update_worker(worker_id: UUID, request: Request, body: ChangeState | ResetPassword):
    access.check_origin(request)
    with access.access_engine().begin() as conn:
        admin = administrator(conn, request)
        params = {"owner": admin.id, "worker": worker_id}
        # The owner lock acquired by current() serializes updates with worker requests.
        target = "id=:worker AND role='worker' AND owner_id=:owner"
        previous = conn.execute(
            text(f"SELECT version, state FROM app_user WHERE {target} FOR UPDATE"), params
        ).first()
        if not previous:
            raise Denied(404, "NOT_FOUND", "Сотрудник не найден.")
        if body.version != previous.version:
            raise Denied(409, "STALE_VERSION", "Доступ уже изменён. Обновите список сотрудников.")
        if isinstance(body, ChangeState):
            if body.state == previous.state:
                raise Denied(409, "STATE_UNCHANGED", "У сотрудника уже такой статус.")
            change = "state=:value"
            params["value"] = body.state
            kind = "block" if body.state == "blocked" else "activate"
        else:
            change = "password_hash=:value"
            params["value"] = password_hash(body.password)
            kind = "password"
        # guard_account increments auth_epoch and version in this same transaction.
        row = conn.execute(
            text(f"UPDATE app_user SET {change} WHERE {target} RETURNING {FIELDS}"), params
        ).one()
        if kind == "block":
            warehouse.release_tasks(conn, admin, worker_id)
        audit(conn, admin, row, kind)
        return access.reply(worker_info(row))
