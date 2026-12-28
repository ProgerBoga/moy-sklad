"""One financial book per warehouse, committed under its existing owner lock."""

from datetime import date, datetime, timedelta, timezone
from typing import Annotated, Literal
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import text

from app import exchange, valuation
from app.access import Denied
from app.settlements import CASH, DOCUMENTS, LIMIT, PAYMENTS, REFUNDS, Ledger, invalid

MOSCOW = timezone(timedelta(hours=3))
RIGHTS = ["view", "create", "post", "correct", "export"]
Right = Literal["view", "create", "post", "correct", "export"]
Key = Annotated[str, Field(pattern=r"^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$")]
Day = Annotated[str, Field(pattern=r"^\d{4}-\d{2}-\d{2}$")]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
Text = Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)]
Amount = Annotated[int, Field(gt=0, le=LIMIT)]
Index = Annotated[int, Field(ge=0, le=LIMIT)]


def today():
    return datetime.now(MOSCOW).date().isoformat()


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)


class Start(Input):
    op: Literal["start"]


class Account(Input):
    op: Literal["account"]
    name: Name
    type: Literal["cash", "bank"]
    amount: Index


class Toggle(Input):
    op: Literal["toggle"]
    account: Key
    active: bool


class Party(Input):
    op: Literal["party"]
    name: Name
    supplier: bool
    buyer: bool
    details: Text = ""
    contacts: Text = ""


class Debt(Input):
    op: Literal["debt"]
    party: Key
    side: Literal["buyer", "supplier"]
    amount: Amount
    due: Day
    comment: Text = ""


class Link(Input):
    op: Literal["link"]
    party: Key
    due: Day
    price: Amount
    order: Amount | None = None
    purchase: Index | None = None


class Value(Input):
    op: Literal["value"]
    product: Index
    amount: Amount


class Correction(Input):
    op: Literal["adjustDebt"]
    source: Key
    amount: int = Field(ge=-LIMIT, le=LIMIT)
    comment: Text


class Reason(Input):
    op: Literal["reverse", "failed"]
    source: Key
    comment: Text


class Reference(Input):
    op: Literal["postDraft", "exported"]
    source: Key


class Allocation(Input):
    doc: Key
    amount: Amount


class Allocate(Input):
    op: Literal["allocate"]
    source: Key
    allocations: list[Allocation] = Field(min_length=1, max_length=500)
    comment: Text = ""


class Cash(Input):
    op: Literal["cash"]
    kind: Literal[
        "customer", "supplier", "income", "expense", "customerRefund", "supplierRefund", "transfer"
    ]
    date: Day
    account: Key
    amount: Amount
    comment: Text = ""
    party: Key | None = None
    to: Key | None = None
    source: Key | None = None
    category: Text = ""
    allocations: list[Allocation] = Field(default_factory=list, max_length=500)
    draft: bool = False
    draftId: Key | None = None


class Package(Input):
    op: Literal["package"]
    from_: Day = Field(alias="from")
    to: Day


class Grant(Input):
    op: Literal["rights"]
    worker: Key
    rights: list[Right] = Field(max_length=5)


class Finance(Input):
    kind: Literal["finance"]
    entry: (
        Start
        | Account
        | Toggle
        | Party
        | Debt
        | Link
        | Value
        | Correction
        | Reason
        | Reference
        | Allocate
        | Cash
        | Package
        | Grant
    ) = Field(discriminator="op")


def rights(user, state):
    if user.role == "owner":
        return RIGHTS
    return state.get("financeGrants", {}).get(str(user.id), [])


def require(user, state, *requested):
    if not set(requested).issubset(rights(user, state)):
        raise Denied(403, "FORBIDDEN", "Нет доступа к этой финансовой операции.")


def authorize(user, state, entry):
    if user.role == "owner":
        return
    require(user, state, "view")
    if entry.op in ("package", "exported", "failed"):
        require(user, state, "export")
    elif entry.op in ("reverse", "adjustDebt"):
        require(user, state, "correct", "post")
    elif entry.op == "cash" and entry.draft:
        require(user, state, "create")
    elif entry.op == "postDraft":
        require(user, state, "post")
    elif entry.op in ("cash", "allocate"):
        require(user, state, "create", "post")
    else:
        raise Denied(403, "FORBIDDEN", "Для этой настройки нужны права администратора.")


def find(rows, key):
    row = next((r for r in rows if r["id"] == key), None)
    if row is None:
        invalid("Запись не найдена в этом складе. Обновите список.")
    return row


def check_date(value):
    try:
        date.fromisoformat(value)
    except ValueError:
        invalid("Укажите существующую дату.")


def check_party(book, key, side):
    if not key or not find(book["parties"], key)[side]:
        invalid("Выберите контрагента с нужной ролью.")


def issue(state, user, request_id):
    stamp = datetime.now(timezone.utc)
    meta = dict(actor=user.display_name, actorId=str(user.id), created=stamp.isoformat())
    day = stamp.astimezone(MOSCOW).date().isoformat()

    def emit(kind, amount=0, **fields):
        entry = dict(
            id=str(uuid4()),
            kind=kind,
            amount=amount,
            date=day,
            comment="",
            requestId=str(request_id),
            **meta,
        )
        entry.update(fields)
        state["finance"]["events"].append(entry)
        return entry

    return meta, day, emit


def post_cash(book, row, ledger, emit, day):
    if row.date != day:
        invalid("Денежная операция проводится только сегодняшней датой по Москве.")
    if not find(book["accounts"], row.account)["active"]:
        invalid("Этот счёт закрыт.")
    kind = row.kind
    if row.allocations and kind not in PAYMENTS:
        invalid("Распределять можно только оплаты.")
    if (kind == "transfer") != bool(row.to) or (kind in REFUNDS) != bool(row.source):
        invalid("Проверьте счёт назначения и основание возврата.")
    fields = row.model_dump(exclude={"op", "draft", "draftId", "kind", "amount"}, exclude_none=True)
    if kind == "transfer":
        if row.party or row.to == row.account or not find(book["accounts"], row.to)["active"]:
            invalid("Выберите два разных активных счёта склада.")
    elif kind in PAYMENTS | REFUNDS:
        side = "buyer" if kind.startswith("customer") else "supplier"
        fields["side"] = side
        check_party(book, row.party, side)
        if kind in REFUNDS:
            payment = ledger.source(row.source, PAYMENTS)
            if payment["side"] != side or payment["party"] != row.party:
                invalid("Проверьте сторону и контрагента исходного платежа.")
            if row.amount > ledger.available[row.source]:
                invalid("Возврат превышает свободный остаток платежа.")
    else:
        if not row.category:
            invalid("Укажите категорию операции.")
        if row.party:
            find(book["parties"], row.party)
    e = emit(kind, row.amount, **fields)
    ledger.apply(e)
    if kind in PAYMENTS:
        ledger.allocate(e, e["id"], fields["allocations"])
    return e


def reverse(entry, ledger, emit):
    if not entry.comment:
        invalid("Укажите причину исправления.")
    old = ledger.source(entry.source, CASH | {"allocate", "adjustDebt"})
    fields = {
        k: old[k]
        for k in ("account", "to", "party", "side", "category", "order", "purchase")
        if k in old
    }
    if "source" in old:
        fields["originalSource"] = old["source"]
    e = emit(
        "reverse",
        -old["amount"],
        originalKind=old["kind"],
        source=entry.source,
        comment=entry.comment,
        **fields,
    )
    ledger.apply(e)
    if old["kind"] in PAYMENTS | {"allocate"}:
        ledger.release(e, via=old["id"])
    return e


def apply(conn, uid, user, state, entry, request_id):
    authorize(user, state, entry)
    args = entry.model_dump(exclude={"op"}, exclude_none=True)
    if any(isinstance(v, str) and "\x00" in v for v in args.values()):
        invalid("Недопустимый символ в тексте.")
    meta, day, emit = issue(state, user, request_id)
    book = state.get("finance")
    op = entry.op
    if op == "rights":
        if entry.rights and "view" not in entry.rights:
            invalid("Для работы с финансами разрешите просмотр.")
        if not conn.scalar(
            text("""SELECT 1 FROM app_user WHERE owner_id=:uid AND id=:worker
                AND role='worker'"""),
            {"uid": uid, "worker": entry.worker},
        ):
            invalid("Сотрудник не найден.")
        state.setdefault("financeGrants", {})[entry.worker] = sorted(set(entry.rights))
        return
    if op == "start" and not book:
        state["finance"] = dict(
            start=day, accounts=[], parties=[], events=[], drafts=[], packages=[], stock=[]
        )
        valuation.start(state, emit)
        return
    if op == "start" or not book:
        invalid("Проверьте дату начала учёта. Начать можно только один раз.")
    ledger = Ledger(book)
    if op == "account":
        if any(a["name"].casefold() == entry.name.casefold() for a in book["accounts"]):
            invalid("Счёт с таким названием уже есть.")
        key = str(uuid4())
        book["accounts"].append(dict(id=key, name=entry.name, type=entry.type, active=True))
        emit("opening", entry.amount, account=key, date=book["start"])
    elif op == "toggle":
        if not entry.active and ledger.money[entry.account]:
            invalid("Сначала переведите остаток со счёта.")
        find(book["accounts"], entry.account)["active"] = entry.active
    elif op == "party":
        if not entry.buyer and not entry.supplier:
            invalid("Выберите хотя бы одну роль контрагента.")
        book["parties"].append(dict(id=str(uuid4()), **args))
    elif op == "debt":
        check_party(book, entry.party, entry.side)
        check_date(entry.due)
        emit("debt", date=book["start"], **args)
    elif op == "value":
        valuation.value(state, entry.product, entry.amount, emit)
    elif op == "link":
        check_date(entry.due)
        valuation.link(state, entry.order, entry.purchase, entry.party, entry.due, entry.price)
    elif op == "package":
        check_date(entry.from_)
        check_date(entry.to)
        if not book["start"] <= entry.from_ <= entry.to <= day:
            invalid("Выберите период с начала учёта по сегодняшний день.")
        exchange.prepare(conn, uid, book, meta, entry.from_, entry.to)
    elif op in ("exported", "failed"):
        package = find(book["packages"], entry.source)
        status = "exported" if op == "exported" else "error"
        error = entry.comment if op == "failed" else ""
        package["attempts"].append(dict(**meta, status=status, error=error))
        if package["status"] != "exported":
            package.update(status=status, error=error)
    elif op in ("cash", "postDraft"):
        draft = None
        if op == "cash" and entry.draftId:
            draft = find(book["drafts"], entry.draftId)
            if user.role != "owner" and draft["actorId"] != str(user.id):
                raise Denied(403, "FORBIDDEN", "Редактировать можно только свой черновик.")
        if op == "cash" and entry.draft:
            if entry.date != day:
                invalid("Укажите сегодняшний день.")
            cash = entry.model_dump(exclude={"draft", "draftId", "op"}, exclude_none=True)
            if draft:
                draft["cash"] = cash
            else:
                book["drafts"].append(dict(id=str(uuid4()), **meta, cash=cash))
            return
        if op == "postDraft":
            draft = find(book["drafts"], entry.source)
            cash = Cash(op="cash", **draft["cash"])
        else:
            cash = entry
        e = post_cash(book, cash, ledger, emit, day)
        if draft:
            e["draftId"] = draft["id"]
            book["drafts"].remove(draft)
        ledger.validate(state, e)
        return
    elif op == "allocate":
        payment = ledger.source(entry.source, PAYMENTS)
        e = emit(
            "allocate",
            sum(a.amount for a in entry.allocations),
            party=payment["party"],
            side=payment["side"],
            **args,
        )
        ledger.allocate(e, entry.source, args["allocations"])
    elif op == "adjustDebt":
        original = ledger.source(entry.source, DOCUMENTS)
        if not entry.comment or not entry.amount:
            invalid("Укажите ненулевую сумму и причину корректировки.")
        emit("adjustDebt", party=original["party"], side=original["side"], **args)
    elif op == "reverse":
        e = reverse(entry, ledger, emit)
        if any(
            not find(book["accounts"], e[key])["active"] for key in ("account", "to") if key in e
        ):
            invalid("Сначала активируйте связанные с операцией счета.")
        ledger.validate(state, e)
        return
    else:
        invalid("Неизвестная операция.")
    validate(state)


def validate(state):
    book = state["finance"]
    if book["events"]:
        Ledger(book).validate(state, book["events"][-1])


def record_stock(state, action, user, request_id):
    _, _, emit = issue(state, user, request_id)
    valuation.record(state, action, emit)
    validate(state)
