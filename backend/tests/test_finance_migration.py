"""Run against an explicitly named, empty disposable database only."""

import os
from uuid import uuid4

import pytest
from alembic import command
from alembic.config import Config
from psycopg.types.json import Jsonb
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app import db

pytestmark = pytest.mark.skipif(
    os.getenv("RUN_FINANCE_MIGRATION_TEST") != "1",
    reason="requires an empty fin_migration_test database",
)


def test_upgrade_preserves_unknown_cost_and_old_rubles():
    engine = db.get_engine()
    with engine.connect() as conn:
        assert conn.scalar(text("select current_database()")) == "fin_migration_test"
        assert not conn.scalar(text("select to_regclass('public.warehouse')"))
    config = Config(str(db.ALEMBIC_INI))
    command.upgrade(config, "0004_team")
    uid = uuid4()
    before = {
        "items": [{"paid": 2500, "sent": 20, "id": 1}],
        "inventory": [{"onHand": 80, "price": 150}],
        "expenses": [{"amount": 17, "title": "Ранее"}],
        "purchases": [],
        "received": [],
    }
    with engine.begin() as conn:
        conn.execute(
            text("""INSERT INTO app_user(id, login_key,display_name,role,state,password_hash)
                VALUES (:id,'old','Старые сведения','owner','active','unusable')"""),
            {"id": uid},
        )
        conn.execute(
            text("""INSERT INTO warehouse(owner_id,version,next_order,snapshot)
                VALUES (:id,2,2,:data)"""),
            {"id": uid, "data": Jsonb(before)},
        )
    command.upgrade(config, "head")
    assert db.check_schema()
    with engine.begin() as conn:
        conn.exec_driver_sql("SET LOCAL ROLE moy_sklad_api")
        assert conn.scalar(text("select snapshot from warehouse")) == before
        conn.execute(
            text("update warehouse set snapshot=:data"),
            {
                "data": Jsonb(
                    {
                        **before,
                        "finance": {
                            "start": "2026-01-01",
                            "events": [{"kind": "opening", "amount": 42}],
                        },
                    }
                )
            },
        )
        with pytest.raises(IntegrityError), conn.begin_nested():
            conn.execute(text("update warehouse set snapshot=:data"), {"data": Jsonb(before)})
        assert not conn.scalar(text("select has_table_privilege('finance_package','UPDATE')"))
        assert not conn.scalar(text("select has_table_privilege('finance_export_item','DELETE')"))
