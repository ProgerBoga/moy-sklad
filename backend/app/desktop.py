"""Private, per-window ASGI transport for the installed Windows client.

No socket listener. The client owns the other ends of stdin/stdout. Keep the
same login, cookie jar, Origin, CSRF, permission and database checks as the site.
"""

import asyncio
import base64
import json
import os
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlsplit

import httpx

from app import db
from app.local import app

ORIGIN = "https://localhost:18641"
REQUEST_HEADERS = {"content-type", "x-csrf-token", "idempotency-key", "origin"}
RESPONSE_HEADERS = {
    "content-type",
    "cache-control",
    "x-content-type-options",
    "x-frame-options",
    "referrer-policy",
    "content-security-policy",
}


def initialize(storage: Path, test: bool) -> None:
    role = "moy_sklad_api"
    if not (storage / "data" / "PG_VERSION").is_file() or not (storage / "roles.json").is_file():
        raise RuntimeError("Missing installation")
    if not test:
        ctl = storage / "postgres" / "bin" / "pg_ctl.exe"

        def pg(*args):
            return subprocess.run(
                [str(ctl), "-D", "data", *args],
                cwd=storage,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                timeout=70,
            ).returncode

        if pg("status") and pg("-l", "postgres.log", "-o", "-h 127.0.0.1 -p 56438", "-w", "start"):
            raise RuntimeError("Database unavailable")
    os.environ.update(
        SKLAD_ORIGIN=ORIGIN,
        POSTGRES_DB="warehouse_test" if test else "postgres",
        POSTGRES_USER=role,
        POSTGRES_HOST="127.0.0.1",
        POSTGRES_PORT="56438",
        POSTGRES_PASSWORD=json.loads((storage / "roles.json").read_text(encoding="utf-8"))[role],
    )
    if not db.check_schema():
        raise RuntimeError("Schema mismatch")


def emit(message):
    sys.stdout.buffer.write(json.dumps(message, ensure_ascii=True).encode("ascii") + b"\n")
    sys.stdout.buffer.flush()


async def dispatch(client, request):
    path = request["path"]
    method = request["method"]
    if not path.startswith("/") or path.startswith("//") or "\\" in path or urlsplit(path).netloc:
        raise ValueError("Invalid resource")
    if method not in ("GET", "POST") or (method == "POST" and not path.startswith("/api/v1/")):
        raise ValueError("Invalid action")
    headers = {k: v for k, v in request["headers"].items() if k in REQUEST_HEADERS}
    response = await client.request(
        method,
        ORIGIN + path,
        headers=headers,
        content=base64.b64decode(request["body"], validate=True),
    )
    return dict(
        status=response.status_code,
        headers={k: v for k, v in response.headers.items() if k in RESPONSE_HEADERS},
        body=base64.b64encode(response.content).decode("ascii"),
    )


async def run():
    initialize(Path(sys.argv[1]), sys.argv[2:] == ["--test-db"])
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app, raise_app_exceptions=False),
        base_url=ORIGIN,
        trust_env=False,
        follow_redirects=False,
    ) as client:
        emit({"ready": True})
        try:
            while line := await asyncio.to_thread(sys.stdin.buffer.readline):
                item = json.loads(line)
                try:
                    result = await dispatch(client, item)
                    emit({"id": item["id"], **result})
                except Exception:
                    emit({"id": item["id"], "status": 503, "headers": {}, "body": ""})
        finally:
            # Close the current session on normal window exit, including the X button.
            if client.cookies:
                session = await client.get("/api/v1/session")
                if session.status_code == 200:
                    await client.post(
                        "/api/v1/session/logout",
                        json={},
                        headers={
                            "Origin": ORIGIN,
                            "X-CSRF-Token": session.json()["csrfToken"],
                        },
                    )


if __name__ == "__main__":
    try:
        asyncio.run(run())
    except Exception:
        # Never log connection details or request bodies.
        sys.exit(1)
