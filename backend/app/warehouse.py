"""Authenticated, owner-scoped warehouse with optimistic concurrency."""

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Request
from psycopg.types.json import Jsonb
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import text

from app import access
from app.access import Denied

router = APIRouter()
SAFE_INTEGER = 9_007_199_254_740_991
Positive = Annotated[int, Field(ge=1, le=SAFE_INTEGER)]
Index = Annotated[int, Field(ge=0, le=SAFE_INTEGER)]
Rubles = Annotated[int, Field(ge=1, le=999_999_999)]
Count = Annotated[int, Field(ge=1, le=99_999)]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class Product(Input):
    kind: Literal["product"]
    sku: Annotated[Name, Field(max_length=64)]
    title: Name
    price: Rubles
    min: int = Field(ge=0, le=999_999_999)
    onHand: int = Field(ge=0, le=999_999_999)


class Purchase(Input):
    kind: Literal["purchase"]
    title: Name
    product: Index
    count: Count


class Receive(Input):
    kind: Literal["receive"]
    index: Index


class Expense(Input):
    kind: Literal["expense"]
    title: Name
    amount: Rubles


class Draft(Input):
    kind: Literal["draft"]
    customer: Name
    product: Index
    count: Count


class Transition(Input):
    kind: Literal["delete", "reserve", "pick", "ready"]
    id: Positive


class Fulfill(Input):
    kind: Literal["ship", "pay"]
    id: Positive
    amount: Positive


class Assignment(Input):
    kind: Literal["assign"]
    target: Literal["order", "purchase"]
    ref: Index
    worker: str = Field(max_length=36)


class Correction(Input):
    kind: Literal["adjust"]
    product: Index
    delta: int = Field(ge=-999_999_999, le=999_999_999)
    reason: Name


class Command(Input):
    version: Positive
    action: (
        Product
        | Purchase
        | Receive
        | Expense
        | Draft
        | Transition
        | Fulfill
        | Assignment
        | Correction
    ) = Field(discriminator="kind")


def invalid(message):
    raise Denied(422, "INVALID_FIELD", message)


def forbidden():
    raise Denied(403, "FORBIDDEN", "Нет доступа к этой операции.")


def member(conn, request):
    user, _ = access.current(conn, request)
    if request.method == "POST":
        access.check_csrf(request, user)
    if user.role == "owner":
        return user, user.id
    if user.role == "worker" and user.owner_id:
        return user, user.owner_id
    forbidden()


def available_tasks(state):
    for i, purchase in enumerate(state["purchases"]):
        if i not in state["received"]:
            yield "purchase", i, "receive", purchase
    for order in state["items"]:
        if order["status"] in ("picking", "ready", "partial"):
            kind = "ready" if order["status"] == "picking" else "ship"
            yield "order", order["id"], kind, order


def view(user, version, state):
    if user.role == "owner":
        return access.reply({"version": version, **state})
    tasks = []
    for target, ref, kind, row in available_tasks(state):
        if row.get("worker") != str(user.id):
            continue
        p = state["inventory"][row["product"]]
        tasks.append(
            dict(
                target=target,
                ref=ref,
                kind=kind,
                sku=p["sku"],
                title=p["title"],
                count=row["count"] - row.get("sent", 0),
            )
        )
    return access.reply({"version": version, "tasks": tasks})


def authorize(user, state, action):
    if user.role == "owner":
        return
    if action.kind in ("receive", "ready", "ship"):
        ref = action.index if isinstance(action, Receive) else action.id
        if any(
            kind == action.kind and num == ref and row.get("worker") == str(user.id)
            for _, num, kind, row in available_tasks(state)
        ):
            return
    forbidden()


def assign(conn, uid, state, action):
    row = next(
        (
            r
            for target, ref, _, r in available_tasks(state)
            if target == action.target and ref == action.ref
        ),
        None,
    )
    if row is None:
        invalid("Это поручение уже закрыто или ещё не готово.")
    if not action.worker:
        row.pop("worker", None)
        return
    try:
        worker_id = UUID(action.worker)
    except ValueError:
        invalid("Выберите сотрудника из списка.")
    found = conn.scalar(
        text("""
        SELECT id FROM app_user WHERE id=:worker AND role='worker' AND owner_id=:uid
            AND state='active' AND mfa_ref IS NULL
    """),
        {"worker": worker_id, "uid": uid},
    )
    if not found:
        invalid("Сотрудник недоступен. Проверьте его доступ и обновите список.")
    row["worker"] = str(found)


def load(conn, uid):
    row = conn.execute(
        text("SELECT version, next_order, snapshot FROM warehouse WHERE owner_id=:uid"),
        {"uid": uid},
    ).first()
    if row:
        return row.version, row.next_order, row.snapshot
    return 1, 1, {"items": [], "inventory": [], "expenses": [], "purchases": [], "received": []}


def update_order(state, action):
    order = next((o for o in state["items"] if o["id"] == action.id), None)
    if not order:
        raise Denied(404, "NOT_FOUND", "Заказ не найден.")
    p = state["inventory"][order["product"]]
    status = order["status"]
    if action.kind == "delete" and status == "draft":
        state["items"].remove(order)
    elif action.kind in ("reserve", "pick") and status == (
        "draft" if action.kind == "reserve" else "new"
    ):
        if p["onHand"] - p["reserved"] < order["count"]:
            raise Denied(409, "STOCK_SHORTAGE", "Недостаточно свободного товара.")
        p["reserved"] += order["count"]
        order["status"] = "picking"
    elif action.kind == "ready" and status == "picking":
        order["status"] = "ready"
    elif action.kind == "ship" and status in ("ready", "partial"):
        if action.amount > min(order["count"] - order["sent"], p["reserved"], p["onHand"]):
            invalid("Нельзя выдать больше, чем осталось в заказе и на складе.")
        issued = sum(
            item["sent"] * state["inventory"][item["product"]]["price"] for item in state["items"]
        )
        if issued + action.amount * p["price"] > SAFE_INTEGER:
            invalid("Превышена допустимая сумма продаж.")
        order["sent"] += action.amount
        p["reserved"] -= action.amount
        p["onHand"] -= action.amount
        order["status"] = "shipped" if order["sent"] == order["count"] else "partial"
    elif action.kind == "pay" and status in ("partial", "shipped"):
        if action.amount > order["sent"] * p["price"] - order["paid"]:
            invalid("Сумма превышает долг за выданный товар.")
        order["paid"] += action.amount
    else:
        invalid("Это действие недоступно на текущем этапе заказа.")


def apply(state, action, next_order, display_name):
    inventory = state["inventory"]
    now = datetime.now().astimezone()
    if isinstance(action, (Purchase, Draft, Correction)) and action.product >= len(inventory):
        invalid("Выберите товар из списка.")
    values = action.model_dump(exclude={"kind"})
    if any(isinstance(v, str) and "\x00" in v for v in values.values()):
        invalid("Недопустимый символ в названии.")
    if isinstance(action, Correction):
        p = inventory[action.product]
        if not action.delta or not p["reserved"] <= p["onHand"] + action.delta <= SAFE_INTEGER:
            invalid("Проверьте количество. Нельзя списывать зарезервированный товар.")
        p["onHand"] += action.delta
    elif isinstance(action, Product):
        if any(p["sku"].casefold() == action.sku.casefold() for p in inventory):
            invalid("Товар с таким артикулом уже существует.")
        inventory.append({**values, "reserved": 0})
    elif isinstance(action, Purchase):
        state["purchases"].append({**values, "status": "В пути", "date": now.strftime("%d.%m.%Y")})
    elif isinstance(action, Receive):
        if action.index >= len(state["purchases"]) or action.index in state["received"]:
            invalid("Поставка уже принята или не найдена.")
        purchase = state["purchases"][action.index]
        product = inventory[purchase["product"]]
        balance = product["onHand"] + purchase["count"]
        if balance > SAFE_INTEGER:
            invalid("Превышен допустимый остаток товара.")
        product["onHand"] = balance
        purchase["status"] = "Принято"
        state["received"].append(action.index)
    elif isinstance(action, Expense):
        if sum(e["amount"] for e in state["expenses"]) + action.amount > SAFE_INTEGER:
            invalid("Превышена допустимая сумма расходов.")
        state["expenses"].insert(0, values)
    elif isinstance(action, Draft):
        state["items"].insert(
            0,
            {
                **values,
                "id": next_order,
                "status": "draft",
                "owner": display_name,
                "sent": 0,
                "paid": 0,
                "time": now.strftime("%d.%m.%Y %H:%M"),
            },
        )
        next_order += 1
    else:
        update_order(state, action)
    return next_order


@router.get("/warehouse")
def get_warehouse(request: Request):
    access.check_origin(request)
    with access.access_engine().begin() as conn:
        user, uid = member(conn, request)
        version, _, state = load(conn, uid)
        return view(user, version, state)


@router.get("/warehouse/version")
def warehouse_version(request: Request):
    access.check_origin(request)
    with access.access_engine().begin() as conn:
        user, uid = member(conn, request)
        version = conn.scalar(
            text("SELECT version FROM warehouse WHERE owner_id=:uid"), {"uid": uid}
        )
        return access.reply({"userId": str(user.id), "version": version or 1})


def persist(conn, params, version, next_order, state, action):
    params.update(version=version + 1, num=next_order, data=Jsonb(state), action=Jsonb(action))
    conn.execute(
        text("""
            INSERT INTO warehouse (owner_id, version, next_order, snapshot)
            VALUES (:uid, :version, :num, :data)
            ON CONFLICT (owner_id) DO UPDATE SET version=excluded.version,
                next_order=excluded.next_order, snapshot=excluded.snapshot
        """),
        params,
    )
    conn.execute(
        text("""
            INSERT INTO warehouse_event(owner_id, request_id, version, action, actor_id, actor_name)
            VALUES (:uid, :key, :version, :action, :actor, :name)
        """),
        params,
    )


def release_tasks(conn, admin, worker_id):
    """Called under the owner lock in the same transaction as the account block."""
    version, next_order, state = load(conn, admin.id)
    released = []
    for target, ref, _, row in available_tasks(state):
        if row.get("worker") == str(worker_id):
            del row["worker"]
            released.append({"target": target, "ref": ref})
    if released:
        params = dict(uid=admin.id, key=uuid4(), actor=admin.id, name=admin.display_name)
        action = dict(kind="revoke", worker=str(worker_id), tasks=released)
        persist(conn, params, version, next_order, state, action)


@router.post("/warehouse")
def post_warehouse(request: Request, body: Command):
    access.check_origin(request)
    with access.access_engine().begin() as conn:
        # All members hold the owner's advisory lock until the transaction commits.
        user, uid = member(conn, request)
        try:
            (key,) = request.headers.getlist("idempotency-key")
            request_id = UUID(key)
        except ValueError:
            raise Denied(400, "INVALID_REQUEST", "Требуется UUID в Idempotency-Key.") from None
        version, next_order, state = load(conn, uid)
        params = {"uid": uid, "key": request_id, "actor": user.id, "name": user.display_name}
        stored = conn.execute(
            text("""
                SELECT version, action, actor_id FROM warehouse_event
                WHERE owner_id=:uid AND request_id=:key
            """),
            params,
        ).first()
        action = body.action.model_dump()
        if stored:
            if (
                stored.actor_id != user.id
                or stored.version != body.version + 1
                or stored.action != action
            ):
                raise Denied(409, "KEY_REUSED", "Этот ключ уже использован для другой команды.")
            return view(user, version, state)
        authorize(user, state, body.action)
        if body.version != version:
            raise Denied(
                409, "STALE_VERSION", "Склад изменился. Обновите данные и повторите действие."
            )
        if isinstance(body.action, Assignment):
            assign(conn, uid, state, body.action)
        else:
            next_order = apply(state, body.action, next_order, user.display_name)
        persist(conn, params, version, next_order, state, action)
        return view(user, version + 1, state)


@router.get("/warehouse/history")
def history(request: Request, before: int = SAFE_INTEGER + 1):
    access.check_origin(request)
    with access.access_engine().begin() as conn:
        user, uid = member(conn, request)
        if user.role != "owner":
            forbidden()
        if not 1 <= before <= SAFE_INTEGER + 1:
            invalid("Обновите историю.")
        rows = conn.execute(
            text("""
            SELECT e.version, e.created_at, e.actor_name, e.actor_id, e.action,
                   w.display_name AS assignee
            FROM warehouse_event e
            LEFT JOIN app_user w ON w.id::text=e.action->>'worker' AND w.owner_id=e.owner_id
            WHERE e.owner_id=:uid AND e.version<:before
            ORDER BY e.version DESC LIMIT 51
        """),
            {"uid": uid, "before": before},
        ).all()
        return access.reply(
            {
                "items": [
                    dict(
                        version=r.version,
                        at=r.created_at.isoformat(),
                        actor=r.actor_name,
                        actorId=str(r.actor_id),
                        action=r.action,
                        assignee=r.assignee,
                    )
                    for r in rows[:50]
                ],
                "more": len(rows) > 50,
            }
        )
