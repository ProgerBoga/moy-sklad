"""Bind employees to a warehouse and preserve the authors of successful changes."""

from alembic import op

revision = "0004_team"
down_revision = "0003_warehouse"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # There is no reliable way to infer an existing worker's employer. A null
    # association gives no warehouse access, including for previously issued sessions.
    op.execute("""
        ALTER TABLE public.app_user
            ADD COLUMN owner_id uuid REFERENCES public.app_user(id),
            ADD CONSTRAINT app_user_owner_check CHECK (
                owner_id IS NULL OR (role = 'worker' AND owner_id <> id)
            )
    """)
    op.execute("""
        CREATE INDEX app_user_staff_idx ON public.app_user (owner_id, id)
        WHERE role = 'worker'
    """)
    op.execute("""
        CREATE OR REPLACE FUNCTION public.guard_account() RETURNS trigger
        LANGUAGE plpgsql SET search_path = pg_catalog AS $$
        BEGIN
            -- Column grants alone would allow the API to create an owner or
            -- reset the owner's password. Only the trusted console may do that.
            IF current_user = 'moy_sklad_api' AND TG_OP IN ('INSERT', 'UPDATE') THEN
                IF NEW.role <> 'worker' OR NOT EXISTS (
                    SELECT FROM public.app_user
                    WHERE id = NEW.owner_id AND role = 'owner' AND state = 'active'
                ) THEN
                    RAISE EXCEPTION 'Invalid staff account' USING ERRCODE = '42501';
                END IF;
            END IF;
            IF TG_OP = 'INSERT' THEN
                RETURN NEW;
            END IF;
            PERFORM pg_advisory_xact_lock(hashtextextended(OLD.id::text, 0));
            IF OLD.role = 'owner' AND OLD.state = 'active'
               AND (TG_OP = 'DELETE' OR NEW.role <> 'owner' OR NEW.state <> 'active') THEN
                PERFORM id FROM public.app_user
                WHERE id <> OLD.id AND role = 'owner' AND state = 'active'
                ORDER BY id LIMIT 1 FOR UPDATE;
                IF NOT FOUND THEN
                    RAISE EXCEPTION 'Cannot remove the last active owner' USING ERRCODE = '23514';
                END IF;
            END IF;
            IF TG_OP = 'DELETE' THEN
                RETURN OLD;
            END IF;
            IF NEW.auth_epoch < OLD.auth_epoch THEN
                RAISE EXCEPTION 'Cannot lower auth_epoch' USING ERRCODE = '23514';
            END IF;
            IF (NEW.role, NEW.state, NEW.password_hash, NEW.mfa_ref, NEW.login_key, NEW.owner_id)
               IS DISTINCT FROM
               (OLD.role, OLD.state, OLD.password_hash, OLD.mfa_ref, OLD.login_key, OLD.owner_id)
            THEN
                NEW.auth_epoch := greatest(OLD.auth_epoch + 1, NEW.auth_epoch);
            END IF;
            NEW.version := OLD.version + 1;
            RETURN NEW;
        END;
        $$
    """)
    op.execute("""
        CREATE TRIGGER guard_staff_insert BEFORE INSERT ON public.app_user
        FOR EACH ROW EXECUTE FUNCTION public.guard_account()
    """)
    op.execute("""
        ALTER TABLE public.warehouse_event ADD COLUMN actor_id uuid, ADD COLUMN actor_name text
    """)
    # Before this revision only the owner could write warehouse events.
    op.execute("""
        UPDATE public.warehouse_event AS event
        SET actor_id = event.owner_id, actor_name = account.display_name
        FROM public.app_user AS account
        WHERE event.owner_id = account.id
    """)
    op.execute("""
        ALTER TABLE public.warehouse_event
            ALTER COLUMN actor_id SET NOT NULL,
            ALTER COLUMN actor_name SET NOT NULL,
            ADD FOREIGN KEY (actor_id) REFERENCES public.app_user(id)
    """)
    op.execute("""
        CREATE TABLE public.staff_event (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            owner_id uuid NOT NULL REFERENCES public.app_user(id),
            actor_id uuid NOT NULL REFERENCES public.app_user(id),
            worker_id uuid NOT NULL REFERENCES public.app_user(id),
            kind text NOT NULL CHECK (kind IN ('create', 'block', 'activate', 'password')),
            created_at timestamptz NOT NULL DEFAULT clock_timestamp()
        )
    """)
    op.execute("""
        GRANT INSERT (login_key, display_name, password_hash, role, state, owner_id),
              UPDATE (password_hash, state)
        ON public.app_user TO moy_sklad_api
    """)
    op.execute("GRANT SELECT, INSERT ON public.staff_event TO moy_sklad_api")


def downgrade() -> None:
    # Removing the association and actor columns would destroy audit information.
    raise RuntimeError("Preserve the journal. Restore the verified backup to a separate database.")
