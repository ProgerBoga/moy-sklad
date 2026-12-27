"""Store the owner workspace and successful commands in a single transaction."""

from alembic import op

revision = "0003_warehouse"
down_revision = "0002_access"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE public.warehouse (
            owner_id uuid PRIMARY KEY REFERENCES public.app_user(id),
            version bigint NOT NULL CHECK (version BETWEEN 1 AND 9007199254740991),
            next_order bigint NOT NULL CHECK (next_order > 0),
            snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object')
        )
    """)
    op.execute("""
        CREATE TABLE public.warehouse_event (
            owner_id uuid NOT NULL REFERENCES public.warehouse(owner_id),
            request_id uuid NOT NULL,
            version bigint NOT NULL CHECK (version > 1),
            action jsonb NOT NULL CHECK (jsonb_typeof(action) = 'object'),
            created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            PRIMARY KEY (owner_id, request_id),
            UNIQUE (owner_id, version)
        )
    """)
    op.execute("""
        GRANT SELECT, INSERT, UPDATE (snapshot, version, next_order)
        ON public.warehouse TO moy_sklad_api
    """)
    op.execute("GRANT SELECT, INSERT ON public.warehouse_event TO moy_sklad_api")


def downgrade() -> None:
    # Back up before rollback. These tables contain all warehouse data.
    op.execute("DROP TABLE public.warehouse_event")
    op.execute("DROP TABLE public.warehouse")
