"""Authenticated, owner-scoped warehouse with optimistic concurrency."""

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Request
from psycopg.types.json import Jsonb
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import text

from app import access, exchange, finance, valuation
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
    unitCost: Positive | None = None


class Purchase(Input):
    kind: Literal["purchase"]
    title: Name
    product: Index
    count: Count
    party: Name | None = None
    price: Positive | None = None
    due: Name | None = None


class Receive(Input):
    kind: Literal["receive"]
    index: Index
    count: Count | None = None


class Expense(Input):
    kind: Literal["expense"]
    title: Name
    amount: Rubles


class Draft(Input):
    kind: Literal["draft"]
    customer: Name
    product: Index
    count: Count
    party: Name | None = None
    due: Name | None = None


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
    unitCost: Positive | None = None


class Return(Input):
    kind: Literal["return"]
    source: Name
    count: Count
    damaged: bool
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
        | Return
        | finance.Finance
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
    grants = finance.rights(user, state)
    if user.role == "owner":
        return access.reply(
            {"version": version, "financeRights": grants, "today": finance.today(), **state}
        )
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
                count=row["count"] - row.get("sent", row.get("accepted", 0)),
                **({"partial": True} if target == "purchase" and "finance" in state else {}),
            )
        )
    result = {"version": version, "tasks": tasks}
    if "view" in grants:
        result.update(financeRights=grants, today=finance.today())
        if "finance" in state:
            result["finance"] = {**state["finance"]}
            if "export" not in grants:
                result["finance"]["packages"] = []
    return access.reply(result)


def authorize(user, state, action):
    if user.role == "owner":
        return
    if isinstance(action, Receive) and action.count is not None and "finance" not in state:
        forbidden()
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
        if "finance" in state:
            valuation.require_document(state, order)
        issued = sum(
            (item["sent"] - item.get("legacySent", 0))
            * item.get("price", state["inventory"][item["product"]]["price"])
            for item in state["items"]
        )
        if issued + action.amount * order.get("price", p["price"]) > SAFE_INTEGER:
            invalid("Превышена допустимая сумма продаж.")
        order["sent"] += action.amount
        p["reserved"] -= action.amount
        p["onHand"] -= action.amount
        order["status"] = "shipped" if order["sent"] == order["count"] else "partial"
    elif action.kind == "pay" and status in ("partial", "shipped"):
        if "finance" in state:
            invalid("Проведите оплату в разделе «Финансы» и укажите счёт.")
        if action.amount > order["sent"] * order.get("price", p["price"]) - order["paid"]:
            invalid("Сумма превышает долг за выданный товар.")
        order["paid"] += action.amount
    else:
        invalid("Это действие недоступно на текущем этапе заказа.")


def apply(state, action, next_order, display_name):
    inventory = state["inventory"]
    active = "finance" in state
    now = datetime.now(finance.MOSCOW) if active else datetime.now().astimezone()
    if isinstance(action, (Purchase, Draft, Correction)) and action.product >= len(inventory):
        invalid("Выберите товар из списка.")
    values = action.model_dump(exclude={"kind", "unitCost"}, exclude_none=True)
    if any(isinstance(v, str) and "\x00" in v for v in values.values()):
        invalid("Недопустимый символ в названии.")
    if not active and (
        isinstance(action, Return)
        or (isinstance(action, Receive) and action.count is not None)
        or (isinstance(action, (Draft, Purchase)) and {"party", "due", "price"} & values.keys())
        or getattr(action, "unitCost", None) is not None
    ):
        invalid("Сначала включите учёт в разделе «Финансы».")
    if isinstance(action, Correction):
        p = inventory[action.product]
        if not action.delta or not p["reserved"] <= p["onHand"] + action.delta <= SAFE_INTEGER:
            invalid("Проверьте количество. Нельзя списывать зарезервированный товар.")
        if active:
            valuation.require_value(state, action.product)
            valuation.check_cost(action.delta, action.unitCost)
        p["onHand"] += action.delta
    elif isinstance(action, Product):
        if any(p["sku"].casefold() == action.sku.casefold() for p in inventory):
            invalid("Товар с таким артикулом уже существует.")
        if active:
            valuation.check_cost(action.onHand, action.unitCost)
        inventory.append({**values, "reserved": 0})
    elif isinstance(action, Purchase):
        if active:
            valuation.terms(state, values, "supplier", action.party, action.due, action.price)
            values["accepted"] = 0
        state["purchases"].append({**values, "status": "В пути", "date": now.strftime("%d.%m.%Y")})
    elif isinstance(action, Receive):
        if action.index >= len(state["purchases"]) or action.index in state["received"]:
            invalid("Поставка уже принята или не найдена.")
        purchase = state["purchases"][action.index]
        if active:
            valuation.require_document(state, purchase)
        left = purchase["count"] - purchase.get("accepted", 0)
        count = left if action.count is None else action.count
        if count > left:
            invalid("Количество превышает остаток по поставке.")
        product = inventory[purchase["product"]]
        balance = product["onHand"] + count
        if balance > SAFE_INTEGER:
            invalid("Превышен допустимый остаток товара.")
        product["onHand"] = balance
        if active:
            purchase["accepted"] = purchase["count"] - left + count
        purchase["status"] = "Принято" if count == left else "Частично"
        if count == left:
            state["received"].append(action.index)
    elif isinstance(action, Return):
        _, order, _ = valuation.return_terms(state, action.source, action.count)
        product = inventory[order["product"]]
        if not action.damaged:
            if product["onHand"] + action.count > SAFE_INTEGER:
                invalid("Превышен допустимый остаток товара.")
            product["onHand"] += action.count
        order["returned"] = order.get("returned", 0) + action.count
    elif isinstance(action, Expense):
        if active:
            invalid("Проведите выплату в разделе «Финансы» и укажите счёт.")
        if sum(e["amount"] for e in state["expenses"]) + action.amount > SAFE_INTEGER:
            invalid("Превышена допустимая сумма расходов.")
        state["expenses"].insert(0, values)
    elif isinstance(action, Draft):
        if active:
            price = inventory[action.product]["price"] * 100
            valuation.terms(state, values, "buyer", action.party, action.due, price)
            values["paidKop"] = 0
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
        action = body.action.model_dump(exclude_none=True, by_alias=True)
        if isinstance(body.action, finance.Finance):
            finance.authorize(user, state, body.action.entry)
        if stored:
            if (
                stored.actor_id != user.id
                or stored.version != body.version + 1
                or stored.action != action
            ):
                raise Denied(409, "KEY_REUSED", "Этот ключ уже использован для другой команды.")
            return view(user, version, state)
        if not isinstance(body.action, finance.Finance):
            authorize(user, state, body.action)
        if body.version != version:
            raise Denied(
                409, "STALE_VERSION", "Склад изменился. Обновите данные и повторите действие."
            )
        if isinstance(body.action, finance.Finance):
            finance.apply(conn, uid, user, state, body.action.entry, request_id)
        elif isinstance(body.action, Assignment):
            assign(conn, uid, state, body.action)
        else:
            next_order = apply(state, body.action, next_order, user.display_name)
            if "finance" in state:
                finance.record_stock(state, body.action, user, request_id)
        persist(conn, params, version, next_order, state, action)
        return view(user, version + 1, state)


@router.get("/finance/packages/{package}")
def download_package(request: Request, package: UUID):
    access.check_origin(request)
    with access.access_engine().begin() as conn:
        user, uid = member(conn, request)
        _, _, state = load(conn, uid)
        finance.require(user, state, "view", "export")
        return access.reply(exchange.download(conn, uid, package))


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
