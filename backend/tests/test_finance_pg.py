"""Exercise money and stock through the same HTTP transaction and warehouse version."""

import os
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4

import pytest
from test_team_pg import members  # noqa: F401
from test_warehouse_pg import URL, login, send, warehouse  # noqa: F401

from app.settlements import Ledger

pg = pytest.mark.skipif(os.getenv("RUN_PG_TESTS") != "1", reason="requires disposable PostgreSQL")
PRODUCT = dict(kind="product", sku="C", title="Коробка", price=150, min=2, onHand=0)


class Desk:
    def __init__(self, client):
        self.client = client
        self.state = client.get(URL).json()

    def post(self, action, expected=200, **options):
        result = send(self.client, self.state["version"], action, expected=expected, **options)
        if expected == 200:
            self.state = result
        return result

    @property
    def book(self):
        return self.state["finance"]

    @property
    def date(self):
        return self.state["today"]

    def fin(self, op, expected=200, **fields):
        return self.post(dict(kind="finance", entry=dict(op=op, **fields)), expected)

    def pay(self, kind, amount, expected=200, **fields):
        return self.fin(
            "cash",
            expected,
            kind=kind,
            amount=amount,
            account=self.account,
            date=self.date,
            **fields,
        )

    def setup(self):
        self.fin("start")
        self.fin("account", name="Касса", type="cash", amount=2_000_000)
        self.account = self.book["accounts"][0]["id"]
        self.fin("party", name="А", buyer=True, supplier=True)
        self.party = self.book["parties"][0]["id"]


@pytest.fixture
def desk(warehouse):  # noqa: F811
    client, users = warehouse
    login(client, users[0])
    return Desk(client)


@pg
@pytest.mark.parametrize("paid", [300_000, 250_000])
def test_control_example_end_to_end(desk, paid):
    d = desk
    d.setup()
    d.post(PRODUCT)
    d.post(
        dict(
            kind="purchase",
            product=0,
            title="А",
            party=d.party,
            count=100,
            price=10_000,
            due=d.date,
        )
    )
    assert len(d.book["events"]) == 1
    d.post(dict(kind="receive", index=0))
    purchase = d.book["events"][-1]
    d.pay(
        "supplier",
        1_000_000,
        party=d.party,
        allocations=[dict(doc=purchase["id"], amount=1_000_000)],
    )
    d.post(dict(kind="draft", customer="А", party=d.party, product=0, count=20, due=d.date))
    assert len(d.book["events"]) == 3
    d.post(dict(kind="reserve", id=1))
    d.post(dict(kind="ready", id=1))
    v, key = d.state["version"], str(uuid4())
    ship = dict(kind="ship", id=1, amount=20)
    d.post(ship, key=key)
    assert send(d.client, v, ship, key=key) == d.state
    sale = d.book["events"][-1]
    d.pay("customer", paid, party=d.party, allocations=[dict(doc=sale["id"], amount=paid)])
    ledger = Ledger(d.book)
    assert sale["amount"] == 300_000
    assert sale["cost"] == 200_000
    assert sale["amount"] - sale["cost"] == 100_000
    assert d.book["stock"][0]["value"] == 800_000
    assert d.state["inventory"][0]["onHand"] == d.book["stock"][0]["count"] == 80
    assert ledger.money[d.account] == 1_000_000 + paid
    assert ledger.money[d.account] - 2_000_000 == paid - 1_000_000
    assert ledger.due[purchase["id"]] == ledger.paid[purchase["id"]]
    assert ledger.due[sale["id"]] - ledger.paid[sale["id"]] == 300_000 - paid
    customer = d.book["events"][-1]
    d.post(dict(kind="return", source=sale["id"], count=5, damaged=False, reason="Возврат"))
    assert d.book["stock"][0]["value"] == 850_000
    available = paid - 225_000
    assert Ledger(d.book).available[customer["id"]] == available
    d.pay("customerRefund", available, party=d.party, source=customer["id"])
    d.pay("customerRefund", 1, 422, party=d.party, source=customer["id"])
    assert d.state["items"][0]["paidKop"] == 225_000
    assert d.state["inventory"][0]["onHand"] == 85


@pg
def test_split_partial_overpayment_sides_and_corrections(desk):
    d = desk
    d.setup()
    for side in ["buyer", "buyer", "supplier"]:
        d.fin("debt", party=d.party, side=side, amount=15_000, due="2022-01-01")
    _, a, b, supplier = [e["id"] for e in d.book["events"]]
    d.pay(
        "customer",
        40_000,
        party=d.party,
        allocations=[dict(doc=a, amount=7_000), dict(doc=b, amount=15_000)],
    )
    payment = d.book["events"][-1]["id"]
    d.fin("allocate", 422, source=payment, allocations=[dict(doc=supplier, amount=1)])
    d.fin("allocate", 422, source=payment, allocations=[dict(doc=a, amount=8_001)])
    d.fin("allocate", source=payment, allocations=[dict(doc=a, amount=8_000)])
    alloc = d.book["events"][-1]["id"]
    d.fin("reverse", 422, source=payment, comment="Проверка")
    d.fin("adjustDebt", source=b, amount=-1_000, comment="Скидка")
    assert Ledger(d.book).available[payment] == 11_000
    d.fin("reverse", source=alloc, comment="Ошибка зачёта")
    d.fin("reverse", 422, source=alloc, comment="Повтор")
    d.pay("customer", 8_000, party=d.party, allocations=[dict(doc=a, amount=8_000)])
    d.pay("supplier", 25_000, party=d.party, allocations=[dict(doc=supplier, amount=15_000)])
    payment2 = d.book["events"][-1]["id"]
    d.pay("supplierRefund", 10_000, source=payment2, party=d.party)
    ledger = Ledger(d.book)
    assert ledger.available[payment] == 19_000
    assert ledger.available[payment2] == 0
    assert ledger.paid[a] == 15_000


@pg
def test_legacy_is_not_zero_cost_or_a_second_payment(desk):
    d = desk
    d.post({**PRODUCT, "onHand": 3})
    d.post(dict(kind="expense", amount=170, title="Доставка"))
    d.setup()
    assert d.book["stock"][0]["value"] is None
    d.post(dict(kind="adjust", product=0, delta=-1, reason="Брак"), 422)
    d.fin("value", product=0, amount=1_000)
    d.fin("value", 422, product=0, amount=1_000)
    d.post(dict(kind="adjust", product=0, delta=-1, reason="Брак"))
    assert d.book["events"][-1]["cost"] == 333
    assert d.state["expenses"][0]["amount"] == 170
    assert Ledger(d.book).money[d.account] == 2_000_000


@pg
def test_transfer_retry_and_immutable_export(desk):
    d = desk
    d.setup()
    d.fin("account", name="Банк", type="bank", amount=0)
    bank = d.book["accounts"][1]["id"]
    d.pay("transfer", 2_000_001, 422, to=bank)
    d.pay("transfer", 100_001, to=bank)
    ledger = Ledger(d.book)
    assert ledger.money[bank] == 100_001 and sum(ledger.money.values()) == 2_000_000
    d.pay("expense", 4_000, category="Доставка", draft=True)
    draft = d.book["drafts"][0]["id"]
    d.fin("postDraft", source=draft)
    d.fin("postDraft", 422, source=draft)
    last = d.book["events"][-1]
    period = {"from": d.date, "to": d.date}
    d.fin("package", **period)
    package = d.book["packages"][0]
    path = "/api/v1/finance/packages/" + package["id"]
    export = d.client.get(path).json()
    assert export["format"] == "moy-sklad.finance/1"
    assert export["documents"][-1]["id"] == last["id"]
    d.fin("package", 422, **period)
    d.fin("failed", source=package["id"], comment="Ошибка сети")
    d.fin("exported", source=package["id"])
    assert d.book["packages"][0]["status"] == "exported"
    d.fin("reverse", source=last["id"], comment="Ошибочная выплата")
    assert d.client.get(path).json() == export
    d.fin("package", **period)
    assert d.book["packages"][1]["ids"] == [d.book["events"][-1]["id"]]
    assert sum(Ledger(d.book).money.values()) == 2_000_000


@pg
def test_draft_edit_and_replay_cannot_duplicate_cash(desk):
    d = desk
    d.setup()
    d.pay("income", 123, category="Аренда", draft=True)
    key = d.book["drafts"][0]["id"]
    d.pay("income", 321, category="Аренда", draft=True, draftId=key)
    assert Ledger(d.book).money[d.account] == 2_000_000
    d.pay("income", 456, category="Аренда", draftId=key)
    assert not d.book["drafts"]
    assert d.book["events"][-1]["draftId"] == key
    d.fin("postDraft", 422, source=key)
    d.pay("income", 456, 422, category="Аренда", draftId=key)
    d.fin(
        "cash",
        422,
        date="2001-01-01",
        kind="income",
        amount=10,
        account=d.account,
        category="Аренда",
    )
    d.pay("income", 0.1, 422, category="Аренда")
    assert Ledger(d.book).money[d.account] == 2_000_456


@pg
def test_legacy_link_preserves_history_and_prohibits_unpriced_acceptance(desk):
    d = desk
    d.post(PRODUCT)
    d.post(dict(kind="purchase", product=0, title="Контрагент", count=4))
    d.setup()
    d.post(dict(kind="receive", index=0, count=2), 422)
    d.fin("link", purchase=0, party=d.party, due=d.date, price=1025)
    d.post(dict(kind="receive", index=0, count=2))
    d.post(dict(kind="receive", index=0, count=3), 422)
    d.post(dict(kind="receive", index=0, count=2))
    assert d.state["purchases"][0]["legacyName"] == "Контрагент"
    assert d.book["stock"][0]["value"] == 4100
    assert [row["amount"] for row in d.book["events"][1:]] == [2050, 2050]
    d.post(dict(kind="expense", title="Попытка", amount=123), 422)
    d.fin("start", 422)
    assert d.client.get(URL).json() == d.state


@pytest.mark.skipif(
    os.getenv("RUN_FINANCE_PG_TESTS") != "1", reason="requires separate empty PostgreSQL"
)
def test_permissions_and_competing_allocations(members):  # noqa: F811
    owner, worker, other, worker_id, _ = members
    d = Desk(owner)
    d.setup()
    d.fin("debt", party=d.party, side="buyer", amount=10_000, due=d.date)
    debt = d.book["events"][-1]["id"]
    d.pay("customer", 10_000, party=d.party)
    payment = d.book["events"][-1]["id"]
    assert set(worker.get(URL).json()) == {"version", "tasks"}
    d.fin("package", **{"from": d.date, "to": d.date})
    path = "/api/v1/finance/packages/" + d.book["packages"][0]["id"]
    assert worker.get(path).status_code == 403
    d.fin("rights", worker=worker_id, rights=["view", "create"])
    w = Desk(worker)
    assert w.book["events"] == d.book["events"]
    w.account = d.account
    w.pay("expense", 1, 403, category="Курьер")
    w.fin("rights", 403, worker=worker_id, rights=["view", "post"])
    w.fin("reverse", 403, source=payment, comment="Проверка")
    assert worker.get(path).status_code == 403
    w.pay("expense", 1, category="Курьер", draft=True)
    d = Desk(owner)
    d.fin("rights", worker=worker_id, rights=["view", "create", "post", "export"])
    assert worker.get(path).status_code == 200
    assert other.get(path).status_code == 403
    barrier = Barrier(2)

    def allocate(client):
        barrier.wait(timeout=10)
        return client.post(
            URL,
            headers={"Idempotency-Key": str(uuid4())},
            json={
                "version": d.state["version"],
                "action": dict(
                    kind="finance",
                    entry=dict(
                        op="allocate", source=payment, allocations=[dict(doc=debt, amount=10_000)]
                    ),
                ),
            },
        )

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(allocate, [owner, worker]))
    assert sorted(r.status_code for r in results) == [200, 409]
    d = Desk(owner)
    assert Ledger(d.book).paid[debt] == 10_000 and Ledger(d.book).available[payment] == 0
    d.fin("allocate", 422, source=payment, allocations=[dict(doc=debt, amount=1)])
    d.fin("rights", worker=worker_id, rights=[])
    assert set(worker.get(URL).json()) == {"version", "tasks"}
    assert worker.get(path).status_code == 403
