"""One ASGI entry point for the Vercel trial. No local file server."""

import os
import sys
from pathlib import Path

if os.getenv("VERCEL") != "1":
    raise RuntimeError("Use app.local for local deployments")

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
from app.main import app as app  # noqa: E402
