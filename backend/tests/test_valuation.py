"""Exercise physical movement and the value posted in the same warehouse transaction."""

from copy import deepcopy
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app import valuation, warehouse
from app.access import Denied

DUE = "2027-01-21"
BUYER = str(uuid4())
SUPPLIER = str(uuid4())


class Store:
    def __init__(self):
        self.state = dict(inventory=[], items=[], purchases=[], expenses=[], received=[])
        self.num = 1

    def start(self):
        self.state["finance"] = dict(
            parties=[
                dict(id=BUYER, name="А", buyer=True, supplier=False),
                dict(id=SUPPLIER, name="А", buyer=False, supplier=True),
            ],
            start="2026-12-28",
            events=[],
            stock=[],
        )
        valuation.start(self.state, self.emit)

    @property
    def events(self):
        return self.state["finance"]["events"]

    def emit(self, kind, amount=0, **values):
        entry = dict(kind=kind, id=str(uuid4()), amount=amount, **values)
        self.events.append(entry)
        return entry

    def run(self, kind, **fields):
        action = warehouse.Command(version=1, action=dict(kind=kind, **fields)).action
        number = warehouse.apply(self.state, action, self.num, "Владелец")
        if "finance" in self.state:
            valuation.record(self.state, action, self.emit)
        self.num = number

    def reject(self, kind, **fields):
        before = deepcopy(self.state)
        with pytest.raises(Denied):
            self.run(kind, **fields)
        assert before == self.state

    def product(self, count=0, **fields):
        self.run("product", sku="X", title="Коробка", price=150, onHand=count, min=0, **fields)

    def stock(self, count, value):
        assert self.state["inventory"][0]["onHand"] == count
        row = self.state["finance"]["stock"][0]
        assert (row["count"], row["value"]) == (count, value)

    def purchase(self, count, price):
        self.run(
            "purchase", party=SUPPLIER, price=price, product=0, title="Б", count=count, due=DUE
        )

    def ready(self, count):
        self.run("draft", party=BUYER, product=0, customer="Б", count=count, due=DUE)
        self.run("reserve", id=self.num - 1)
        self.run("ready", id=self.num - 1)


def test_partial_receipts_and_shipments_freeze_document_prices():
    s = Store()
    s.start()
    s.product()
    s.purchase(100, 10_000)
    assert not s.events
    s.run("receive", index=0, count=60)
    s.stock(60, 600_000)
    assert s.state["received"] == []
    assert s.state["purchases"][0]["accepted"] == 60
    assert s.state["purchases"][0]["title"] == "А"
    s.reject("receive", index=0, count=41)
    s.run("receive", index=0)
    s.reject("receive", index=0)
    assert s.state["received"] == [0]
    assert [r["amount"] for r in s.events] == [600_000, 400_000]
    assert all(r["party"] == SUPPLIER and r["due"] == DUE for r in s.events)
    s.ready(20)
    assert len(s.events) == 2
    assert s.state["items"][0]["customer"] == "А"
    s.state["inventory"][0]["price"] = 199
    s.run("ship", id=1, amount=11)
    s.run("ship", id=1, amount=9)
    s.stock(80, 800_000)
    sales = deepcopy(s.events[2:])
    assert all(r["party"] == BUYER and r["price"] == 15_000 for r in sales)
    assert sum(r["amount"] for r in sales) == 300_000
    assert sum(r["cost"] for r in sales) == 200_000
    s.purchase(20, 15_000)
    s.run("receive", index=1)
    s.stock(100, 1_100_000)
    assert sales == s.events[2:4]
    s.ready(10)
    s.run("ship", id=2, amount=10)
    assert s.events[-1]["cost"] == 110_000
    assert s.events[-1]["price"] == 19_900
    s.reject("pay", id=1, amount=20)
    s.reject("expense", amount=10, title="Доставка")


def test_returns_reverse_original_cost_and_separate_damaged_stock():
    s = Store()
    s.start()
    s.product(2, unitCost=10)
    s.run("adjust", product=0, delta=1, unitCost=11, reason="Пересчёт")
    s.ready(3)
    s.run("ship", id=1, amount=3)
    sale = s.events[-1]
    assert sale["cost"] == 31
    s.stock(0, 0)
    s.purchase(1, 1000)
    s.run("receive", index=0)
    request = dict(count=1, reason="Возврат по чеку")
    s.reject("return", source=s.events[-1]["id"], damaged=False, **request)
    for damaged in (False, True, False):
        s.run("return", source=sale["id"], damaged=damaged, **request)
    s.reject("return", source=sale["id"], damaged=False, **request)
    assert [e["cost"] for e in s.events[-3:]] == [10, 11, 10]
    assert sum(e["amount"] for e in s.events[-3:]) == sale["amount"]
    assert s.events[-2]["damaged"] is True
    assert s.state["items"][0]["returned"] == 3
    s.stock(3, 1020)


def test_writeoffs_round_half_up_leave_no_residue_and_protect_reservations():
    s = Store()
    s.start()
    s.product(1, unitCost=1001)
    s.purchase(1, 1002)
    s.run("receive", index=0)
    s.ready(1)
    s.reject("adjust", product=0, delta=-2, reason="Брак")
    s.run("adjust", product=0, delta=-1, reason="Брак")
    assert s.events[-1]["kind"] == "writeoff"
    assert s.events[-1]["cost"] == 1002
    s.stock(1, 1001)
    s.run("ship", id=1, amount=1)
    assert s.events[-1]["cost"] == 1001
    s.stock(0, 0)


def test_cutover_requires_explicit_values_and_only_books_future_movements():
    s = Store()
    s.product(10)
    s.run("draft", customer="Прежний клиент", count=4, product=0)
    s.run("reserve", id=1)
    s.run("ready", id=1)
    s.run("ship", id=1, amount=2)
    s.run("pay", id=1, amount=100)
    s.run("purchase", product=0, count=2, title="Старая поставка")
    s.reject("receive", index=0, count=1)
    s.start()
    s.stock(8, None)
    order = s.state["items"][0]
    assert (order["legacyPaid"], order["legacySent"]) == (100, 2)
    assert s.events == []
    s.reject("ship", id=1, amount=1)
    s.reject("receive", index=0)
    valuation.link(s.state, 1, None, BUYER, DUE, 16_000)
    valuation.link(s.state, None, 0, SUPPLIER, DUE, 12_300)
    assert order["legacyName"] == "Прежний клиент"
    with pytest.raises(Denied):
        valuation.link(s.state, 1, None, BUYER, DUE, 17_000)
    s.reject("ship", id=1, amount=1)
    s.reject("receive", index=0)
    s.reject("adjust", product=0, delta=-1, reason="Брак")
    assert s.events == []
    valuation.value(s.state, 0, 80_000, s.emit)
    with pytest.raises(Denied):
        valuation.value(s.state, 0, 90_000, s.emit)
    s.run("ship", id=1, amount=2)
    assert (s.events[-1]["cost"], s.events[-1]["amount"]) == (20_000, 32_000)
    s.run("receive", index=0)
    s.stock(8, 84_600)
    assert [e["kind"] for e in s.events] == ["stock", "shipment", "receipt"]


def test_reject_ambiguous_documents_and_unpriced_stock():
    s = Store()
    s.start()
    with pytest.raises(Denied):
        s.product(1)
    s.product()
    s.reject("adjust", product=0, delta=1, reason="Пересчёт")
    s.reject("draft", customer="А", product=0, count=1, party=SUPPLIER, due=DUE)
    s.reject("draft", customer="А", product=0, count=1, party=BUYER, due="2026-02-29")
    s.reject("purchase", title="А", product=0, count=1, party=SUPPLIER, due=DUE)
    s.reject("purchase", title="А", product=0, count=1, price=100, party=BUYER, due=DUE)
    with pytest.raises(ValidationError):
        s.purchase(1, 100.1)
    with pytest.raises(Denied):
        s.purchase(2, (1 << 53) - 1)
    assert not s.events
