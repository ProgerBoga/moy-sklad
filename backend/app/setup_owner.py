"""Interactive Windows setup. Passwords never pass through command-line arguments."""

import tkinter as tk
from tkinter import ttk

from sqlalchemy.exc import SQLAlchemyError

from app.bootstrap import PASSWORD_HINT, create_owner


def main():
    window = tk.Tk()
    window.title("Мой склад  ·  Первый вход")
    window.configure(bg="white")
    window.resizable(False, False)
    window.attributes("-topmost", True)
    window.after(1200, lambda: window.attributes("-topmost", False))
    area = tk.Frame(window, bg="white", padx=32, pady=24)
    area.pack(fill="both", expand=True)

    def label(text, size=10, color="#263b59", bold=False):
        result = tk.Label(
            area,
            text=text,
            fg=color,
            bg="white",
            anchor="w",
            justify="left",
            font=("Segoe UI", size, "bold" if bold else "normal"),
        )
        result.pack(fill="x")
        return result

    label("Создайте владельца", 18, bold=True)
    label("Эти данные понадобятся для входа в «Мой склад».", 10, "#485f7d")
    boxes = []
    for i, caption in enumerate(
        ("Логин", "Ваше имя", f"Пароль · {PASSWORD_HINT}", "Повторите пароль")
    ):
        label(caption, 10, bold=True).pack_configure(pady=(11, 3))
        field = ttk.Entry(area, width=38, font=("Segoe UI", 12), show="•" if i >= 2 else "")
        field.pack(fill="x", ipady=4)
        boxes.append(field)
    feedback = label("", 10, "#b02332")
    feedback.configure(wraplength=395)
    feedback.pack_configure(pady=8)

    def submit(event=None):
        login, name, password, repeat = (field.get() for field in boxes)
        if not login.strip() or not name.strip():
            feedback.configure(text="Заполните логин и имя.")
            return
        if password != repeat:
            feedback.configure(text="Пароли не совпадают. Повторите ввод.")
            boxes[3].focus_set()
            boxes[3].selection_range(0, tk.END)
            return
        try:
            create_owner(login, name, password)
        except ValueError as exc:
            feedback.configure(text=str(exc))
            return
        except SQLAlchemyError:
            feedback.configure(text="Не удалось сохранить данные. Проверьте запуск базы.")
            return
        window.destroy()

    tk.Button(
        area,
        text="Создать и открыть сайт",
        font=("Segoe UI", 11, "bold"),
        relief="flat",
        bg="#2463eb",
        fg="white",
        pady=9,
        command=submit,
    ).pack(fill="x")
    window.bind("<Return>", submit)
    window.protocol("WM_DELETE_WINDOW", lambda: window.destroy())
    window.update_idletasks()
    window.geometry(
        f"+{max(0, (window.winfo_screenwidth() - window.winfo_width()) // 2)}+{max(0, (window.winfo_screenheight() - window.winfo_height()) // 2)}"
    )
    boxes[0].focus_force()
    window.mainloop()


if __name__ == "__main__":
    main()
