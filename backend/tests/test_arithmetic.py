"""Check stock conservation and whole-ruble arithmetic without a database."""

import json
from copy import deepcopy
from types import SimpleNamespace

import pytest
from pydantic import ValidationError

from app import warehouse
from app.access import Denied

MAX_EXACT = (1 << 53) - 1
PRICE_LIMIT = 999_999_999
COUNT_LIMIT = 99_999


class Store:
    def __init__(self):
        self.state = dict(inventory=[], items=[], purchases=[], received=[], expenses=[])
        self.next_order = 1

    def run(self, kind, **fields):
        action = warehouse.Command(version=1, action=dict(kind=kind, **fields)).action
        self.next_order = warehouse.apply(self.state, action, self.next_order, "Администратор")

    def reject(self, kind, *, status=422, **fields):
        before = deepcopy(self.state)
        with pytest.raises(Denied) as exc:
            self.run(kind, **fields)
        assert exc.value.status == status
        assert self.state == before

    def product(self, sku, quantity, price):
        self.run("product", sku=sku, title=sku, onHand=quantity, price=price, min=0)

    def check(self, stock, *, sales=0, paid=0, debt=0, expenses=0):
        """Reconcile the physical, reserved and free stock with open orders."""
        inventory = self.state["inventory"]
        orders = self.state["items"]
        assert len(inventory) == len(stock)
        for i, (product, expected) in enumerate(zip(inventory, stock, strict=True)):
            hand, held = product["onHand"], product["reserved"]
            assert 0 <= held <= hand
            assert (hand, held, hand - held) == expected
            assert held == sum(
                o["count"] - o["sent"]
                for o in orders
                if o["product"] == i and o["status"] in {"picking", "ready", "partial"}
            )
        issued = [o["sent"] * inventory[o["product"]]["price"] for o in orders]
        assert sum(issued) == sales
        assert sum(o["paid"] for o in orders) == paid
        assert sum(e["amount"] for e in self.state["expenses"]) == expenses
        balances = []
        for o, value in zip(orders, issued, strict=True):
            assert 0 <= o["sent"] <= o["count"]
            assert 0 <= o["paid"] <= value
            balances.append(value - o["paid"])
        assert sum(balances) == debt == sales - paid


def test_interleaved_orders_receipts_adjustments_and_partial_payments():
    s = Store()
    s.product("A", 8, 127)
    s.product("B", 0, 863)
    s.run("purchase", product=0, count=6, title="Первая поставка")
    s.run("purchase", product=1, count=7, title="Вторая поставка")
    for product, count in [(0, 5), (0, 4), (1, 4)]:
        s.run("draft", product=product, count=count, customer="Покупатель")
    s.check([(8, 0, 8), (0, 0, 0)])
    s.run("reserve", id=1)
    s.reject("reserve", id=2, status=409)
    s.reject("reserve", id=3, status=409)
    s.run("receive", index=1)
    s.reject("receive", index=1)
    s.run("reserve", id=3)
    s.check([(8, 5, 3), (7, 4, 3)])
    s.run("receive", index=0)
    s.run("reserve", id=2)
    assert s.state["received"] == [1, 0]
    assert [p["status"] for p in s.state["purchases"]] == ["Принято", "Принято"]
    s.check([(14, 9, 5), (7, 4, 3)])

    original = deepcopy(s.state)
    s.run("adjust", product=0, delta=-5, reason="Брак")
    s.reject("adjust", product=0, delta=-1, reason="Нельзя списать из резерва")
    s.run("adjust", product=1, delta=2, reason="Пересчёт")
    for key in ("items", "purchases", "received", "expenses"):
        assert s.state[key] == original[key]
    s.check([(9, 9, 0), (9, 4, 5)])

    s.reject("ship", id=1, amount=1)
    s.reject("delete", id=2)
    for number in (1, 2, 3):
        s.run("ready", id=number)
    s.reject("pay", id=1, amount=1)
    s.run("ship", id=1, amount=2)
    s.run("pay", id=1, amount=139)
    s.reject("pay", id=1, amount=116)  # 2 × 127 − 139 = 115
    s.reject("ship", id=1, amount=4)  # Seven held across orders, only three on this one.
    s.run("ship", id=3, amount=3)
    s.run("pay", id=3, amount=500)
    s.run("ship", id=2, amount=4)
    s.run("pay", id=2, amount=508)
    s.run("expense", title="Доставка", amount=924)
    s.run("expense", title="Упаковка", amount=307)
    s.check([(3, 3, 0), (6, 1, 5)], sales=3351, paid=1147, debt=2204, expenses=1231)
    assert [o["status"] for o in s.state["items"]] == ["partial", "shipped", "partial"]

    s.run("pay", id=1, amount=115)
    s.run("ship", id=1, amount=3)
    s.run("ship", id=3, amount=1)
    s.check([(0, 0, 0), (5, 0, 5)], sales=4595, paid=1262, debt=3333, expenses=1231)
    s.run("pay", id=1, amount=381)
    s.run("pay", id=3, amount=2952)
    s.reject("pay", id=3, amount=1)
    s.reject("ship", id=3, amount=1)
    s.check([(0, 0, 0), (5, 0, 5)], sales=4595, paid=4595, expenses=1231)


def test_deleted_draft_id_is_never_reused_and_worker_sees_only_remainder():
    s = Store()
    s.product("A", 5, 3)
    s.run("draft", customer="Первый", product=0, count=2)
    s.run("delete", id=1)
    s.run("draft", customer="Другой", product=0, count=5)
    s.reject("reserve", id=1, status=404)
    s.run("reserve", id=2)
    s.state["items"][0]["worker"] = "worker"
    worker = SimpleNamespace(role="worker", id="worker")

    def tasks():
        return json.loads(warehouse.view(worker, 1, s.state).body)["tasks"]

    assert tasks()[0]["count"] == 5
    s.run("ready", id=2)
    s.run("ship", id=2, amount=3)
    assert [(t["ref"], t["kind"], t["count"]) for t in tasks()] == [(2, "ship", 2)]
    s.run("ship", id=2, amount=2)
    assert tasks() == []
    s.check([(0, 0, 0)], sales=15, debt=15)


@pytest.mark.parametrize("price", [1, 597, PRICE_LIMIT])
def test_splitting_shipment_and_payment_does_not_change_final_totals(price):
    s = Store()
    s.product("A", 2 * COUNT_LIMIT, price)
    for number in (1, 2):
        s.run("draft", customer="Покупатель", product=0, count=COUNT_LIMIT)
        s.run("reserve", id=number)
        s.run("ready", id=number)
    total = COUNT_LIMIT * price
    s.run("ship", id=1, amount=COUNT_LIMIT)
    s.run("pay", id=1, amount=total)
    for count in (1, 23_457, 76_541):
        s.run("ship", id=2, amount=count)
        s.reject("pay", id=2, amount=count * price + 1)
        s.run("pay", id=2, amount=1)
        if count * price > 1:
            s.run("pay", id=2, amount=count * price - 1)
    s.check([(0, 0, 0)], sales=2 * total, paid=2 * total)
    for order in s.state["items"]:
        assert (order["status"], order["sent"], order["paid"]) == ("shipped", COUNT_LIMIT, total)


@pytest.mark.parametrize("value", [True, False, 0, -1, 1.5, "1", None, MAX_EXACT + 1])
def test_non_positive_inexact_and_wrong_type_quantities(value):
    for action in (
        dict(kind="purchase", product=0, title="Поставка", count=value),
        dict(kind="draft", product=0, customer="Покупатель", count=value),
        dict(kind="pay", id=1, amount=value),
        dict(kind="ship", id=1, amount=value),
        dict(kind="expense", title="Упаковка", amount=value),
    ):
        with pytest.raises(ValidationError):
            warehouse.Command(version=1, action=action)


def test_field_limits_and_missing_records():
    s = Store()
    s.product("П-1", PRICE_LIMIT, PRICE_LIMIT)
    with pytest.raises(ValidationError):
        s.product("П-2", 0, PRICE_LIMIT + 1)
    with pytest.raises(ValidationError):
        s.run("draft", product=0, customer="Покупатель", count=COUNT_LIMIT + 1)
    with pytest.raises(ValidationError):
        s.run("purchase", product=0, title="Поставка", count=COUNT_LIMIT + 1)
    with pytest.raises(ValidationError):
        s.run("adjust", product=0, delta=1, reason="   ")
    s.reject("product", sku=" п-1 ", title="Дубликат", price=1, min=0, onHand=3)
    s.reject("receive", index=0)
    s.reject("draft", product=1, customer="Покупатель", count=1)
    s.reject("adjust", product=0, delta=0, reason="Пересчёт")
    s.run("adjust", product=0, delta=-PRICE_LIMIT, reason="Списание")
    s.reject("adjust", product=0, delta=-1, reason="Ниже нуля")
    s.check([(0, 0, 0)])


def test_exact_stock_limit_and_rejected_receipt_are_atomic():
    s = Store()
    s.product("A", 0, 1)
    # A long sequence of accepted positive adjustments can reach this value.
    s.state["inventory"][0]["onHand"] = MAX_EXACT - 1
    for _ in range(2):
        s.run("purchase", product=0, count=1, title="Поставка")
    s.run("receive", index=0)
    s.reject("adjust", product=0, delta=1, reason="Превышение")
    s.reject("receive", index=1)
    s.run("adjust", product=0, delta=-1, reason="Пересчёт")
    s.run("receive", index=1)
    s.check([(MAX_EXACT, 0, MAX_EXACT)])


def test_expense_overflow_does_not_append_a_rejected_payment(monkeypatch):
    # Exercise the aggregate guard with three valid input amounts instead of
    # allocating nine million individual expense records.
    monkeypatch.setattr(warehouse, "SAFE_INTEGER", PRICE_LIMIT + 1)
    s = Store()
    s.run("expense", amount=PRICE_LIMIT, title="Транспорт")
    s.run("expense", amount=1, title="Упаковка")
    s.reject("expense", amount=1, title="Превышение")
    s.check([], expenses=PRICE_LIMIT + 1)


def test_exact_sales_limit_then_rejection_of_one_more_ruble():
    s = Store()
    units, tail = divmod(MAX_EXACT, PRICE_LIMIT)
    s.product("A", units, PRICE_LIMIT)
    s.product("B", 1, tail)
    s.product("C", 1, 1)

    def ready(index, count):
        number = s.next_order
        s.run("draft", product=index, customer="Покупатель", count=count)
        s.run("reserve", id=number)
        s.run("ready", id=number)
        return number

    while units:
        count = min(units, COUNT_LIMIT)
        number = ready(0, count)
        s.run("ship", id=number, amount=count)
        s.run("pay", id=number, amount=count * PRICE_LIMIT)
        units -= count
    number = ready(1, 1)
    s.run("ship", id=number, amount=1)
    s.run("pay", id=number, amount=tail)
    s.reject("ship", id=ready(2, 1), amount=1)
    s.check([(0, 0, 0), (0, 0, 0), (1, 1, 0)], sales=MAX_EXACT, paid=MAX_EXACT)
