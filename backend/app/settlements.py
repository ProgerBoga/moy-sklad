"""Rebuild balances from posted entries. All units are integer kopecks."""

from collections import Counter

from app.access import Denied

LIMIT = 9_007_199_254_740_991
PAYMENTS = {"customer", "supplier"}
REFUNDS = {"customerRefund", "supplierRefund"}
DOCUMENTS = {"receipt", "shipment", "debt"}
CASH = PAYMENTS | REFUNDS | {"transfer", "income", "expense"}


def invalid(message):
    raise Denied(422, "INVALID_FIELD", message)


class Ledger:
    def __init__(self, book):
        self.by_id = {}
        self.reversed = set()
        self.money = Counter()
        self.due = Counter()
        self.paid = Counter()
        self.available = Counter()
        self.links = Counter()
        self.turnover = 0
        for e in book["events"]:
            self.apply(e)

    def apply(self, e):
        self.by_id[e["id"]] = e
        kind = e.get("originalKind", e["kind"])
        amount = e["amount"]
        self.turnover += abs(amount) + abs(e.get("cost") or 0)
        source = e.get("originalSource", e.get("source"))
        if e["kind"] == "reverse":
            self.reversed.add(e["source"])
        if "account" in e:
            credit = kind in {"opening", "customer", "supplierRefund", "income"}
            self.money[e["account"]] += amount if credit else -amount
            if kind == "transfer":
                self.money[e["to"]] += amount
        if kind in DOCUMENTS:
            self.due[e["id"]] = amount
        elif kind in PAYMENTS:
            payment = e["source"] if e["kind"] == "reverse" else e["id"]
            self.available[payment] += amount
        elif kind in REFUNDS:
            self.available[source] -= amount
        elif kind in {"adjustDebt", "return"}:
            self.due[source] += amount if kind == "adjustDebt" else -amount
        for m in e.get("matches", []):
            self.match(m)

    def match(self, m):
        key = (m["via"], m["payment"], m["doc"])
        self.links[key] += m["amount"]
        self.paid[m["doc"]] += m["amount"]
        self.available[m["payment"]] -= m["amount"]

    def allocate(self, event, payment, allocations):
        for part in allocations:
            doc, amount = part["doc"], part["amount"]
            original = self.by_id.get(doc)
            if (
                doc not in self.due
                or original["party"] != event["party"]
                or original["side"] != event["side"]
            ):
                invalid("Выберите документы одного контрагента и одной стороны расчётов.")
            if amount <= 0 or amount > self.due[doc] - self.paid[doc]:
                invalid("Зачёт превышает оставшийся долг по документу.")
            if amount > self.available[payment]:
                invalid("Недостаточно нераспределённых денег в платеже.")
            m = dict(doc=doc, payment=payment, amount=amount, via=event["id"])
            self.match(m)
            event.setdefault("matches", []).append(m)

    def release(self, event, *, via=None, doc=None, limit=None):
        # Release newest links first; previous returns may have consumed part of a link.
        for (link, payment, ref), value in reversed(self.links.items()):
            if (via and link != via) or (doc and ref != doc) or not value:
                continue
            amount = value if limit is None else min(value, limit)
            m = dict(doc=ref, payment=payment, amount=-amount, via=link)
            self.match(m)
            event.setdefault("matches", []).append(m)
            if limit is not None:
                limit -= amount
                if limit == 0:
                    break

    def validate(self, state, last):
        for doc, amount in self.due.items():
            if amount < 0:
                invalid("Долг стал отрицательным. Сначала отмените уменьшение по документу.")
            if self.paid[doc] > amount:
                self.release(last, doc=doc, limit=self.paid[doc] - amount)
        if any(value < 0 for value in self.available.values()):
            invalid("Платёж уже использован. Сначала отмените связанные зачёты или возвраты.")
        if any(value < 0 for value in self.money.values()):
            invalid("На счёте недостаточно денег. Проверьте сумму и остаток.")
        if self.turnover > LIMIT:
            invalid("Сумма превышает точность отчёта. Проверьте цены и количество.")
        paid = Counter()
        for doc, amount in self.paid.items():
            e = self.by_id[doc]
            if e["kind"] == "shipment":
                paid[e["order"]] += amount
        for order in state["items"]:
            order["paidKop"] = paid[order["id"]]

    def source(self, key, kinds):
        e = self.by_id.get(key)
        if not e or e["kind"] not in kinds or key in self.reversed:
            invalid("Связанная операция не найдена или уже отменена.")
        return e
