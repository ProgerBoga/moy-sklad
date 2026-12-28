"""Immutable file adapter. No network calls, bank instructions or external acknowledgements."""

from uuid import uuid4

from psycopg.types.json import Jsonb
from sqlalchemy import text

from app.access import Denied


class JsonV1:
    format = "moy-sklad.finance/1"

    @staticmethod
    def document(event):
        row = dict(event, version=1)
        row["lines"] = (
            [
                {
                    k: event[k]
                    for k in ("sku", "title", "count", "price", "amount", "cost")
                    if k in event
                }
            ]
            if "sku" in event
            else []
        )
        return row

    def render(self, uid, package, book, events):
        party_ids = {e.get("party") for e in events}
        account_ids = {e.get(key) for e in events for key in ("account", "to")}
        return dict(
            format=self.format,
            warehouse=str(uid),
            package=package["id"],
            created=package["created"],
            author=package["actor"],
            authorId=package["actorId"],
            currency="RUB",
            unit="kopeck",
            timezone="UTC+03:00",
            vat="not_separated",
            start=book["start"],
            period={"from": package["from"], "to": package["to"]},
            parties=[p for p in book["parties"] if p["id"] in party_ids],
            accounts=[a for a in book["accounts"] if a["id"] in account_ids],
            documents=[self.document(e) for e in events],
        )


def prepare(conn, uid, book, meta, start, end):
    # A previous package is retried by ID. Even a failed download retains its claim.
    existing = {i for p in book["packages"] for i in p["ids"]}
    events = [e for e in book["events"] if start <= e["date"] <= end and e["id"] not in existing]
    if not events:
        raise Denied(
            422,
            "EMPTY_PACKAGE",
            "За период нет новых документов. Повторите скачивание готового пакета.",
        )
    package = {
        **meta,
        "id": str(uuid4()),
        "from": start,
        "to": end,
        "ids": [e["id"] for e in events],
        "status": "prepared",
        "error": "",
        "attempts": [],
    }
    payload = JsonV1().render(uid, package, book, events)
    conn.execute(
        text("INSERT INTO finance_package (owner_id,id,payload) VALUES (:uid,:id,:payload)"),
        {"uid": uid, "id": package["id"], "payload": Jsonb(payload)},
    )
    conn.execute(
        text("""INSERT INTO finance_export_item (owner_id,document_id,revision,package_id)
             VALUES (:uid,:doc,1,:id)"""),
        [{"uid": uid, "doc": doc, "id": package["id"]} for doc in package["ids"]],
    )
    book["packages"].append(package)


def download(conn, uid, package):
    payload = conn.scalar(
        text("SELECT payload FROM finance_package WHERE owner_id=:uid AND id=:id"),
        {"uid": uid, "id": package},
    )
    if payload is None:
        raise Denied(404, "NOT_FOUND", "Пакет не найден.")
    return payload
