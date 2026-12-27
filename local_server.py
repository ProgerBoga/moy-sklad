"""Local Windows entry point. Runtime and database live in the excluded .local directory."""

import json
import os
import secrets
import ssl
import subprocess
import sys
import time
import urllib.request
import webbrowser
from pathlib import Path

import psycopg
from psycopg import sql

ROOT = Path(__file__).resolve().parent
LOCAL = ROOT / ".local"
BIN = LOCAL / "postgres" / "bin"
ADMIN = "postgres"
MIGRATE = "moy_sklad_migrate"
API = "moy_sklad_api"
PORT = 56438
SITE = 8443
ORIGIN = f"https://localhost:{SITE}"
DATA = LOCAL / "data"
HIDDEN = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def pg(*args, check=True):
    return subprocess.run(
        [BIN / (args[0] + ".exe"), *args[1:]],
        cwd=LOCAL,
        check=check,
        creationflags=HIDDEN,
        stdout=subprocess.DEVNULL,
    ).returncode


def start():
    if pg("pg_ctl", "-D", "data", "status", check=False):
        pg(
            "pg_ctl",
            "-D",
            "data",
            "-l",
            "postgres.log",
            "-o",
            f"-h 127.0.0.1 -p {PORT}",
            "-w",
            "start",
        )


def connect(role):
    return psycopg.connect(
        host="127.0.0.1",
        port=PORT,
        dbname="postgres",
        user=role,
        password=passwords[role],
        connect_timeout=4,
    )


def init():
    if not (DATA / "PG_VERSION").exists():
        tmp = LOCAL / "initpw"
        tmp.write_text(passwords[ADMIN], encoding="ascii")
        try:
            pg(
                "initdb",
                "-D",
                "data",
                "-U",
                ADMIN,
                "--pwfile=initpw",
                "-A",
                "scram-sha-256",
                "--locale=C",
                "-E",
                "UTF8",
            )
        finally:
            tmp.unlink(missing_ok=True)
    start()
    with connect(ADMIN) as conn:
        if not conn.execute(
            "SELECT 1 FROM pg_roles WHERE rolname=%s", (API,)
        ).fetchone():
            conn.execute("SET LOCAL log_statement='none'")
            conn.execute("SET LOCAL log_min_error_statement='panic'")
            for role in (MIGRATE, API):
                conn.execute(
                    sql.SQL("CREATE ROLE {} LOGIN PASSWORD {}").format(
                        sql.Identifier(role), sql.Literal(passwords[role])
                    )
                )
            conn.execute("""
                REVOKE ALL ON DATABASE postgres FROM PUBLIC;
                GRANT CONNECT ON DATABASE postgres TO moy_sklad_migrate, moy_sklad_api;
                REVOKE ALL ON SCHEMA public FROM PUBLIC;
                GRANT USAGE, CREATE ON SCHEMA public TO moy_sklad_migrate;
                GRANT USAGE ON SCHEMA public TO moy_sklad_api;
                ALTER DEFAULT PRIVILEGES FOR ROLE moy_sklad_migrate IN SCHEMA public
                    GRANT SELECT ON TABLES TO moy_sklad_api;
            """)


def env(role):
    return dict(
        os.environ,
        POSTGRES_DB="postgres",
        POSTGRES_PORT=str(PORT),
        POSTGRES_HOST="127.0.0.1",
        POSTGRES_USER=role,
        POSTGRES_PASSWORD=passwords[role],
        SKLAD_ORIGIN=ORIGIN,
        PYTHONPATH=str(LOCAL / "libs"),
        PYTHONDONTWRITEBYTECODE="1",
    )


def migrate():
    subprocess.run(
        [sys.executable, "-m", "alembic", "upgrade", "head"],
        cwd=ROOT / "backend",
        env=env(MIGRATE),
        check=True,
    )


def ready():
    context = ssl.create_default_context(cafile=str(LOCAL / "localhost.pem"))
    try:
        with urllib.request.urlopen(
            ORIGIN + "/health/ready", context=context, timeout=2
        ) as result:
            return result.status == 200
    except OSError:
        return False


def serve():
    if ready():
        return
    with (LOCAL / "server.log").open("ab") as log:
        proc = subprocess.Popen(
            [
                sys.executable,
                "-m",
                "uvicorn",
                "app.local:app",
                "--host",
                "127.0.0.1",
                "--port",
                str(SITE),
                "--no-proxy-headers",
                "--no-access-log",
                "--ssl-keyfile",
                str(LOCAL / "localhost.key"),
                "--ssl-certfile",
                str(LOCAL / "localhost.pem"),
            ],
            cwd=ROOT / "backend",
            env=env(API),
            stdout=log,
            stderr=log,
            stdin=subprocess.DEVNULL,
            creationflags=HIDDEN,
        )
        for _ in range(45):
            if proc.poll() is not None:
                break
            if ready():
                (LOCAL / "server.pid").write_text(str(proc.pid))
                return
            time.sleep(0.4)
        raise SystemExit("Не удалось запустить сайт. Проверьте .local/server.log.")


def owner():
    with connect(MIGRATE) as conn:
        exists = conn.execute("SELECT EXISTS(SELECT 1 FROM app_user)").fetchone()[0]
    if not exists:
        print(
            "Первый запуск. Создайте учётную запись владельца. Пароль при вводе скрыт."
        )
        subprocess.run(
            [sys.executable, "-m", "app.setup_owner"],
            cwd=ROOT / "backend",
            env=env(MIGRATE),
            check=True,
        )


if __name__ == "__main__":
    mode = sys.argv[1] if len(sys.argv) > 1 else "open"
    path = LOCAL / "roles.json"
    if mode == "init" and not path.exists() and not DATA.exists():
        with path.open("x", encoding="utf-8") as f:
            json.dump(
                {role: secrets.token_urlsafe(34) for role in (ADMIN, MIGRATE, API)}, f
            )
    passwords = json.loads(path.read_text(encoding="utf-8"))
    if mode == "init":
        init()
        migrate()
    else:
        start()
        if mode == "open":
            owner()
            with connect(MIGRATE) as connection:
                if not connection.execute(
                    "SELECT EXISTS(SELECT 1 FROM app_user)"
                ).fetchone()[0]:
                    sys.exit(0)
        serve()
        if mode == "open":
            webbrowser.open(ORIGIN)
