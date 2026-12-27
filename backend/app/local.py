"""Serve the local authenticated static export and API on one TLS origin."""

from pathlib import Path

from fastapi import Request
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from starlette.middleware.trustedhost import TrustedHostMiddleware

from app.main import app

web = Path(__file__).resolve().parents[2] / "frontend" / "out"
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["localhost"])


@app.middleware("http")
async def local_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; "
        "frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'"
    )
    if not request.url.path.startswith("/_next/static/"):
        response.headers["Cache-Control"] = "no-store"
    return response


@app.get("/")
def home():
    return FileResponse(web / "index.html")


@app.get("/{section}")
def page(section: str):
    if section in {
        "stock",
        "purchases",
        "orders",
        "money",
        "deliveries",
        "tasks",
        "partners",
        "reports",
        "documents",
    }:
        return FileResponse(web / (section + ".html"))
    return FileResponse(
        web / (section if section in {"warehouse.svg", "mark.svg"} else "404.html"),
        status_code=200 if section in {"warehouse.svg", "mark.svg"} else 404,
    )


# Only application assets are public. Never expose the export root, arbitrary
# report paths, database backups or files placed beside generated pages.
app.mount("/_next/static", StaticFiles(directory=web / "_next" / "static", check_dir=False))
