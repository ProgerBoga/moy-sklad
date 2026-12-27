"""One-time owner setup from a trusted local console, using the migration role."""

import sys
from getpass import getpass

from argon2 import PasswordHasher
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from app import db

PASSWORD_MIN = 6
PASSWORD_MAX = 10
PASSWORD_HINT = f"от {PASSWORD_MIN} до {PASSWORD_MAX} символов"


def create_owner(login: str, display: str, password: str) -> None:
    login = login.strip().casefold()
    display = display.strip()
    if not (1 <= len(login) <= 1000 and 1 <= len(display) <= 1000):
        raise ValueError("Логин и имя должны содержать от 1 до 1000 символов.")
    if not password.strip() or not PASSWORD_MIN <= len(password) <= PASSWORD_MAX:
        raise ValueError(f"Введите пароль длиной {PASSWORD_HINT}, не одни пробелы.")
    if any("\x00" in item for item in (login, display, password)):
        raise ValueError("Недопустимый символ.")
    hashed = PasswordHasher().hash(password)
    with db.get_engine().begin() as conn:
        conn.execute(text("LOCK TABLE app_user IN SHARE ROW EXCLUSIVE MODE"))
        if conn.scalar(text("SELECT EXISTS(SELECT 1 FROM app_user)")):
            raise ValueError("В базе уже есть пользователи. Первичная настройка недоступна.")
        conn.execute(
            text("""
            INSERT INTO app_user(login_key, display_name, password_hash, role, state)
            VALUES (:login, :name, :hashed, 'owner', 'active')
        """),
            {"login": login, "name": display, "hashed": hashed},
        )


def main():
    if not sys.stdin.isatty():
        sys.exit("Запустите команду в интерактивном терминале.")
    login = input("Логин владельца: ")
    display = input("Отображаемое имя: ")
    password = getpass(f"Пароль ({PASSWORD_HINT}): ")
    if password != getpass("Повторите пароль: "):
        sys.exit("Пароли не совпадают.")
    try:
        create_owner(login, display, password)
    except ValueError as exc:
        sys.exit(str(exc))
    except SQLAlchemyError:
        sys.exit("Не удалось создать владельца. Проверьте подключение, права и миграции.")
    print("Учётная запись владельца создана.")


if __name__ == "__main__":
    main()
