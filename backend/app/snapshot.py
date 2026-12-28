"""Local data-only snapshots for supported warehouse schema revisions."""

import argparse
import hashlib
import json
import os
import sys
from pathlib import Path
from tempfile import NamedTemporaryFile

from app import db

FORMAT = "moy-sklad-copy-1"
TABLES = {
    "0003_warehouse": ("app_user", "warehouse", "warehouse_event"),
    "0004_team": ("app_user", "warehouse", "warehouse_event", "staff_event"),
    "0005_finance": (
        "app_user",
        "warehouse",
        "warehouse_event",
        "staff_event",
        "finance_package",
        "finance_export_item",
    ),
}
EXCLUDED = ("user_session", "login_limit")
ROOT = Path(__file__).resolve().parents[2]
PUBLIC = {"public", "static", "www", "wwwroot", "htdocs", "_next", "out", "dist"}
# The first column of every included table is a UUID. A PostgreSQL text COPY
# record escapes embedded newlines and cannot be mistaken for this separator.
SEPARATOR = b".\n"


class Refused(Exception):
    """Only fixed, non-sensitive diagnostic messages may be printed."""


def archive_path(path: Path) -> Path:
    if not path.is_absolute() or path.is_symlink() or not path.name:
        raise Refused("Укажите абсолютный путь к файлу вне проекта.")
    folder = path.parent.resolve(strict=True)
    if folder.is_relative_to(ROOT) or any(part.casefold() in PUBLIC for part in folder.parts):
        raise Refused("Выберите закрытый каталог вне проекта и сайта.")
    if any((p / ".git").exists() for p in (folder, *folder.parents)):
        raise Refused("Нельзя хранить резервные копии в репозитории.")
    return folder / path.name


def schema(conn):
    result = conn.exec_driver_sql(
        "SELECT version_num, current_database() FROM public.alembic_version"
    ).one_or_none()
    if not result or result[0] not in TABLES:
        raise Refused("Поддерживаются версии 0003_warehouse, 0004_team и 0005_finance.")
    return result


def settings(conn):
    conn.exec_driver_sql("SET LOCAL search_path = pg_catalog")
    conn.exec_driver_sql("SET LOCAL DateStyle = 'ISO, YMD'")
    conn.exec_driver_sql("SET LOCAL TIME ZONE 'UTC'")


def backup(path: Path) -> str:
    if path.exists():
        raise Refused("Файл уже существует. Выберите новое имя.")
    # Publish only a complete file. A hard link never replaces an existing path.
    output = NamedTemporaryFile(dir=path.parent, delete=False)
    try:
        with output, db.get_engine().begin() as conn:
            conn.exec_driver_sql("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
            settings(conn)
            conn.exec_driver_sql("LOCK TABLE public.app_user IN ACCESS SHARE MODE")
            revision, source = schema(conn)
            header = json.dumps([FORMAT, revision, source]).encode("ascii") + b"\n"
            output.write(header)
            digest = hashlib.sha256(header)
            with conn.connection.driver_connection.cursor() as cursor:
                for table in TABLES[revision]:
                    # The target names come exclusively from the constants above.
                    with cursor.copy(f"COPY public.{table} TO STDOUT (ENCODING 'UTF8')") as stream:
                        for block in stream:
                            output.write(block)
                            digest.update(block)
                    output.write(SEPARATOR)
                    digest.update(SEPARATOR)
            output.write(digest.hexdigest().encode("ascii") + b"\n")
            output.flush()
            os.fsync(output.fileno())
        os.link(output.name, path)
    finally:
        Path(output.name).unlink(missing_ok=True)
    return revision


def check_target(conn, revision, source):
    current, database = schema(conn)
    if database == source:
        raise Refused("Для восстановления нужна другая база с новым именем.")
    if current != revision:
        raise Refused("Версии базы и копии должны совпадать.")
    tables = TABLES[current] + EXCLUDED
    names = ", ".join("public." + name for name in (*tables, "alembic_version"))
    conn.exec_driver_sql(f"LOCK TABLE {names} IN ACCESS EXCLUSIVE MODE NOWAIT")
    if schema(conn)[0] != revision:
        raise Refused("Версия базы изменилась.")
    found = conn.exec_driver_sql(
        "SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname = 'public'"
    ).scalars()
    if set(found) != {*tables, "alembic_version"}:
        raise Refused("Состав таблиц отличается от схемы склада.")
    for table in tables:
        if conn.exec_driver_sql(f"SELECT 1 FROM public.{table} LIMIT 1").first():
            raise Refused("Целевая база должна быть пустой.")


def restore(path: Path) -> str:
    if not path.is_file():
        raise Refused("Укажите существующий файл копии.")
    invalid = "Файл неполный или повреждён."
    with path.open("rb") as archive, db.get_engine().begin() as conn:
        header = archive.readline(2048)
        tag, revision, source = json.loads(header)
        if tag != FORMAT or not isinstance(source, str) or not source or revision not in TABLES:
            raise Refused(invalid)
        settings(conn)
        check_target(conn, revision, source)
        digest = hashlib.sha256(header)
        with conn.connection.driver_connection.cursor() as cursor:
            for table in TABLES[revision]:
                with cursor.copy(f"COPY public.{table} FROM STDIN (ENCODING 'UTF8')") as stream:
                    for row in archive:
                        digest.update(row)
                        if row == SEPARATOR:
                            break
                        stream.write(row)
                    else:
                        raise Refused(invalid)
        if archive.read(66) != digest.hexdigest().encode("ascii") + b"\n":
            raise Refused(invalid)
    return revision


def main():
    parser = argparse.ArgumentParser(description="Резервная копия данных склада")
    parser.add_argument("command", choices=["backup", "restore"])
    parser.add_argument("path", type=Path)
    args = parser.parse_args()
    try:
        path = archive_path(args.path)
        if args.command == "backup":
            revision = backup(path)
            print(f"Копия создана. Версия {revision}.")
        else:
            revision = restore(path)
            print(f"Данные восстановлены. Версия {revision}.")
    except Refused as exc:
        sys.exit(str(exc))
    except Exception:
        # Database exceptions may contain credentials, hashes or complete rows.
        sys.exit("Операция не завершена. Проверьте копию, права, подключение и доступность базы.")


if __name__ == "__main__":
    main()
