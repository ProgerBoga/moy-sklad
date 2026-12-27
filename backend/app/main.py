from fastapi import APIRouter, FastAPI, Response, status

from app import access, db, staff, warehouse

app = FastAPI(title="Мой склад", openapi_url=None, docs_url=None, redoc_url=None)

api_v1 = APIRouter(prefix="/api/v1")
access.install_handlers(app)
api_v1.include_router(access.router)
api_v1.include_router(staff.router)
api_v1.include_router(warehouse.router)
app.include_router(api_v1)


@app.get("/health/live", include_in_schema=False)
def live() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/health/ready", include_in_schema=False)
def ready(response: Response) -> dict[str, str]:
    try:
        available = db.check_schema()
    except Exception:
        # Ошибки конфигурации и драйвера могут содержать параметры подключения.
        available = False

    if not available:
        response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE
        return {"status": "unavailable"}
    return {"status": "ok"}
