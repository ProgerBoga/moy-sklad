"""Add individual accounts, revocable sessions and shared login counters."""

from alembic import op

revision = "0002_access"
down_revision = "0001_baseline"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE public.app_user (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            login_key text NOT NULL UNIQUE CHECK (length(btrim(login_key)) BETWEEN 1 AND 1000),
            display_name text NOT NULL CHECK (length(btrim(display_name)) BETWEEN 1 AND 1000),
            role text NOT NULL CHECK (role IN ('owner', 'worker')),
            state text NOT NULL CHECK (state IN ('active', 'blocked')),
            password_hash text NOT NULL CHECK (password_hash <> ''),
            mfa_ref text,
            auth_epoch bigint NOT NULL DEFAULT 1 CHECK (auth_epoch > 0),
            version bigint NOT NULL DEFAULT 1 CHECK (version > 0)
        )
    """)
    op.execute("""
        CREATE FUNCTION public.guard_account() RETURNS trigger
        LANGUAGE plpgsql SET search_path = pg_catalog AS $$
        BEGIN
            PERFORM pg_advisory_xact_lock(hashtextextended(OLD.id::text, 0));
            IF OLD.role = 'owner' AND OLD.state = 'active'
               AND (TG_OP = 'DELETE' OR NEW.role <> 'owner' OR NEW.state <> 'active') THEN
                -- Lock a surviving owner so concurrent demotions cannot both succeed.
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
            IF (NEW.role, NEW.state, NEW.password_hash, NEW.mfa_ref, NEW.login_key)
               IS DISTINCT FROM
               (OLD.role, OLD.state, OLD.password_hash, OLD.mfa_ref, OLD.login_key) THEN
                NEW.auth_epoch := greatest(OLD.auth_epoch + 1, NEW.auth_epoch);
            END IF;
            NEW.version := OLD.version + 1;
            RETURN NEW;
        END;
        $$
    """)
    op.execute("""
        CREATE TRIGGER guard_account BEFORE UPDATE OR DELETE ON public.app_user
        FOR EACH ROW EXECUTE FUNCTION public.guard_account()
    """)
    op.execute("""
        CREATE TABLE public.user_session (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            user_id uuid NOT NULL REFERENCES public.app_user(id),
            token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
            csrf_hash text NOT NULL CHECK (csrf_hash ~ '^[0-9a-f]{64}$'),
            auth_epoch bigint NOT NULL CHECK (auth_epoch > 0),
            created_at timestamptz NOT NULL DEFAULT now(),
            expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
            revoked_at timestamptz
        )
    """)
    op.execute("CREATE INDEX user_session_user_idx ON public.user_session (user_id)")
    op.execute("""
        CREATE TABLE public.login_limit (
            bucket text PRIMARY KEY,
            started_at timestamptz NOT NULL DEFAULT now(),
            attempts integer NOT NULL CHECK (attempts >= 0)
        )
    """)
    op.execute("GRANT SELECT ON public.app_user, public.user_session TO moy_sklad_api")
    op.execute("GRANT INSERT, UPDATE (revoked_at) ON public.user_session TO moy_sklad_api")
    op.execute("GRANT SELECT, INSERT, UPDATE, DELETE ON public.login_limit TO moy_sklad_api")


def downgrade() -> None:
    # Destructive: preserve the database backup before reverting to the empty baseline.
    op.execute("DROP TABLE public.login_limit")
    op.execute("DROP TABLE public.user_session")
    op.execute("DROP TABLE public.app_user")
    op.execute("DROP FUNCTION public.guard_account()")
