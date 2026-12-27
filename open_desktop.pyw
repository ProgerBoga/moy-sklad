"""Show a clear startup error without keeping a command window on the desktop."""

import os
import subprocess
import sys
from pathlib import Path
from tkinter import messagebox

root = Path(__file__).resolve().parent
node = Path(sys.executable).resolve().parents[1] / "node" / "bin" / "node.exe"
try:
    result = subprocess.run(
        [node, root / "desktop.cjs"],
        cwd=root,
        check=False,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        env={
            k: v
            for k, v in os.environ.items()
            if not k.startswith(("POSTGRES_", "E2E_", "PGPASSWORD"))
        },
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    failed = bool(result.returncode)
except OSError:
    failed = True
if failed:
    messagebox.showerror(
        "Мой склад",
        "Не удалось запустить склад. Распакуйте архив целиком на компьютере с установленной базой «Мой склад». Проверьте, что установлен Яндекс Браузер или Chrome.",
    )
