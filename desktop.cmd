@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
if exist "moy-sklad\desktop.cjs" cd /d "moy-sklad"
set "rt=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies"
if not exist "%rt%\python\pythonw.exe" goto missing
if not exist "%rt%\node\bin\node.exe" goto missing
if not exist "open_desktop.pyw" goto missing
start "" "%rt%\python\pythonw.exe" "%CD%\open_desktop.pyw"
exit /b
:missing
echo Не удалось открыть склад. Распакуйте архив целиком на компьютере с установленным складом и Codex.
pause
exit /b 1
