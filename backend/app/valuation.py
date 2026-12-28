"""Inventory valuation for one owner's warehouse.

The warehouse snapshot and these entries are persisted by the same locked command.
All monetary values here are integer kopecks, except the legacy order.price (RUB).
"""

from datetime import date
from decimal import ROUND_HALF_UP, Decimal, localcontext

from app.access import Denied

MAX_AMOUNT = (1 << 53) - 1


def _invalid(message):
    raise Denied(422, "INVALID_FIELD", message)


def _line(product):
    return {"sku": product["sku"], "title": product["title"]}


def _stock(product):
    count = product["onHand"]
    return {**_line(product), "count": count, "value": None if count else 0}


def start(state, emit):
    """Cut over without generating money or revenue from pre-existing orders."""
    book = state["finance"]
    book["stock"] = [_stock(p) for p in state["inventory"]]
    for order in state["items"]:
        order.update(legacySent=order["sent"], legacyPaid=order["paid"], paidKop=0)


def _check_increase(book, amount):
    total = sum(row["value"] for row in book["stock"] if row["value"] is not None)
    if total + amount > MAX_AMOUNT:
        _invalid("Превышена допустимая общая стоимость запасов.")


def value(state, product, amount, emit):
    """Explicit opening total for a product which has not moved since cutover."""
    book = state["finance"]
    if not 0 <= product < len(book["stock"]):
        _invalid("Выберите товар из списка.")
    row = book["stock"][product]
    if row["value"] is not None or not row["count"]:
        _invalid("Начальная стоимость этого остатка уже определена.")
    if not 0 < amount <= MAX_AMOUNT:
        _invalid("Введите полную стоимость начального остатка.")
    _check_increase(book, amount)
    row["value"] = amount
    emit(
        "stock",
        amount,
        **_line(row),
        date=book["start"],
        count=row["count"],
        cost=amount,
        comment="Начальная стоимость запасов",
    )


def require_value(state, index):
    if state["finance"]["stock"][index]["value"] is None:
        _invalid("Сначала укажите начальную стоимость этого товара в разделе «Финансы».")


def require_document(state, row):
    if not row.get("party"):
        _invalid("Укажите контрагента, цену и срок для старого документа в разделе «Финансы».")
    require_value(state, row["product"])


def check_cost(count, unit_cost):
    if count > 0 and (not unit_cost or count * unit_cost > MAX_AMOUNT):
        _invalid("Укажите себестоимость единицы товара и проверьте общую стоимость.")
    if count <= 0 and unit_cost is not None:
        _invalid("Себестоимость можно задать только для добавляемого товара.")


def terms(state, row, side, party, due, price):
    """Resolve the selected ID once and lock the terms before any movement."""
    partner = next((p for p in state["finance"]["parties"] if p["id"] == party), None)
    if not partner or not partner[side]:
        _invalid("Выберите контрагента с нужной ролью в разделе «Финансы».")
    try:
        if date.fromisoformat(due).isoformat() != due:
            raise ValueError
    except (TypeError, ValueError):
        _invalid("Укажите срок оплаты в формате ГГГГ-ММ-ДД.")
    remaining = row["count"] - row.get("sent", 0)
    if not price or not 0 < remaining * price <= MAX_AMOUNT:
        _invalid("Укажите цену и проверьте общую стоимость документа.")
    if side == "buyer":
        if price % 100 or price > 999_999_999 * 100:
            _invalid("Для продажи укажите цену в целых рублях до 999 999 999 ₽.")
        row.update(customer=partner["name"], price=price // 100)
    else:
        row.update(title=partner["name"], price=price)
    row.update(party=party, due=due)


def link(state, order, purchase, party, due, price):
    """Explicitly complete an outstanding old document, only for future movements."""
    if (order is None) == (purchase is None):
        _invalid("Выберите один открытый заказ или поставку.")
    if order is not None:
        row = next((o for o in state["items"] if o["id"] == order), None)
        if not row or row.get("party") or row["sent"] >= row["count"]:
            _invalid("Заказ не найден, уже привязан или полностью выдан.")
        side, name = "buyer", row["customer"]
    else:
        if not 0 <= purchase < len(state["purchases"]) or purchase in state["received"]:
            _invalid("Поставка уже принята или не найдена.")
        row = state["purchases"][purchase]
        if row.get("party"):
            _invalid("Контрагент для этой поставки уже указан.")
        side, name = "supplier", row["title"]
    terms(state, row, side, party, due, price)
    row["legacyName"] = name


def _share(amount, units, count):
    """ROUND_HALF_UP once per line, leaving the exact remainder for the last unit."""
    with localcontext() as ctx:
        ctx.prec = 50
        part = Decimal(amount) * units / count
        return int(part.to_integral_value(rounding=ROUND_HALF_UP))


def return_terms(state, source, count):
    events = state["finance"]["events"]
    sale = next((e for e in events if e["id"] == source and e["kind"] == "shipment"), None)
    if not sale or sale.get("cost") is None:
        _invalid("Выберите отгрузку с зафиксированной себестоимостью.")
    returns = [e for e in events if e["kind"] == "return" and e["source"] == source]
    total = count + sum(e["count"] for e in returns)
    if total > sale["count"]:
        _invalid("Нельзя вернуть больше, чем осталось по этой отгрузке.")
    order = next(o for o in state["items"] if o["id"] == sale["order"])
    # The cumulative share ensures that a series of returns exactly recovers the
    # original line cost, even if its division by quantity leaves fractional kopecks.
    cost = _share(sale["cost"], total, sale["count"]) - sum(e["cost"] for e in returns)
    return sale, order, cost


def _move(state, index, delta, cost):
    book = state["finance"]
    row = book["stock"][index]
    product = state["inventory"][index]
    if row["sku"] != product["sku"] or row["count"] + delta != product["onHand"]:
        _invalid("Количество товара не совпадает с движением склада.")
    if cost > 0:
        _check_increase(book, cost)
    row["count"] += delta
    row["value"] += cost


def record(state, action, emit):
    """Post the financial consequence of one already applied physical movement."""
    book = state["finance"]
    if action.kind == "product":
        index = len(state["inventory"]) - 1
        if index != len(book["stock"]):
            _invalid("Начальный остаток товара уже учтён.")
        book["stock"].append({**_line(state["inventory"][index]), "count": 0, "value": 0})
        if not action.onHand:
            return
        delta, comment = action.onHand, "Остаток нового товара"
    elif action.kind == "adjust":
        index, delta, comment = action.product, action.delta, action.reason
    elif action.kind == "receive":
        purchase = state["purchases"][action.index]
        index = purchase["product"]
        row = book["stock"][index]
        count = state["inventory"][index]["onHand"] - row["count"]
        if count <= 0:
            _invalid("Количество к приёмке должно быть положительным.")
        amount = purchase["price"] * count
        _move(state, index, count, amount)
        emit(
            "receipt",
            amount,
            **_line(row),
            purchase=action.index,
            party=purchase["party"],
            side="supplier",
            due=purchase["due"],
            count=count,
            price=purchase["price"],
        )
        return
    elif action.kind == "ship":
        order = next(o for o in state["items"] if o["id"] == action.id)
        index = order["product"]
        row = book["stock"][index]
        price = order["price"] * 100
        cost = _share(row["value"], action.amount, row["count"])
        _move(state, index, -action.amount, -cost)
        emit(
            "shipment",
            price * action.amount,
            **_line(row),
            order=order["id"],
            party=order["party"],
            side="buyer",
            due=order["due"],
            count=action.amount,
            price=price,
            cost=cost,
        )
        return
    elif action.kind == "return":
        sale, order, cost = return_terms(state, action.source, action.count)
        if not action.damaged:
            _move(state, order["product"], action.count, cost)
        emit(
            "return",
            sale["price"] * action.count,
            **_line(sale),
            source=sale["id"],
            order=order["id"],
            party=sale["party"],
            side="buyer",
            count=action.count,
            price=sale["price"],
            cost=cost,
            damaged=action.damaged,
            comment=action.reason,
        )
        return
    else:
        return

    row = book["stock"][index]
    if delta > 0:
        amount = action.unitCost * delta
        _move(state, index, delta, amount)
        emit(
            "stock",
            amount,
            **_line(row),
            count=delta,
            price=action.unitCost,
            cost=amount,
            comment=comment,
        )
    else:
        cost = _share(row["value"], -delta, row["count"])
        _move(state, index, delta, -cost)
        emit("writeoff", cost, **_line(row), count=-delta, cost=cost, comment=comment)
