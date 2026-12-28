"""Preserve original snapshots, seal posted entries and freeze export payloads."""

from alembic import op

revision = "0005_finance"
down_revision = "0004_team"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE public.finance_package (
            owner_id uuid NOT NULL REFERENCES public.warehouse(owner_id),
            id uuid NOT NULL,
            payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
            PRIMARY KEY (owner_id, id)
        );
        CREATE TABLE public.finance_export_item (
            owner_id uuid NOT NULL,
            document_id uuid NOT NULL,
            revision integer NOT NULL CHECK (revision > 0),
            package_id uuid NOT NULL,
            PRIMARY KEY (owner_id, document_id, revision),
            FOREIGN KEY (owner_id, package_id) REFERENCES public.finance_package(owner_id, id)
        );
        GRANT SELECT, INSERT ON public.finance_package, public.finance_export_item TO moy_sklad_api;
    """)
    op.execute("""
        CREATE FUNCTION public.guard_finance_history() RETURNS trigger
        LANGUAGE plpgsql SET search_path = pg_catalog AS $$
        BEGIN
            IF OLD.snapshot ? 'finance' AND (
                NEW.snapshot #>> '{finance,start}' IS DISTINCT FROM OLD.snapshot #>> '{finance,start}'
                OR jsonb_typeof(NEW.snapshot #> '{finance,events}') IS DISTINCT FROM 'array'
                OR EXISTS (
                    SELECT 1 FROM jsonb_array_elements(OLD.snapshot #> '{finance,events}')
                    WITH ORDINALITY AS e(item, n)
                    WHERE (NEW.snapshot #> '{finance,events}') -> (n::int - 1) IS DISTINCT FROM item
                )
            ) THEN
                RAISE EXCEPTION 'Cannot replace posted entries' USING ERRCODE = '23514';
            END IF;
            RETURN NEW;
        END;
        $$;
        CREATE TRIGGER finance_history_before_update BEFORE UPDATE OF snapshot ON public.warehouse
        FOR EACH ROW EXECUTE FUNCTION public.guard_finance_history();
    """)


def downgrade() -> None:
    op.execute("""
        DO $$ BEGIN
          IF EXISTS (SELECT FROM public.warehouse WHERE snapshot ? 'finance')
             OR EXISTS (SELECT FROM public.finance_package) THEN
            RAISE EXCEPTION 'Cannot roll back a warehouse with financial data';
          END IF;
        END $$;
        DROP TRIGGER finance_history_before_update ON public.warehouse;
        DROP FUNCTION public.guard_finance_history();
        DROP TABLE public.finance_export_item, public.finance_package;
    """)
