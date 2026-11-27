@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Batch Dashboard 批处理看板 (Port 51773)

set "BATCH_DASHBOARD_PORT=51773"

if not exist ".venv\Scripts\python.exe" (
    echo [初始化] 正在创建 Python 虚拟环境并安装依赖...
    where py >nul 2>&1
    if %errorlevel% equ 0 (
        py -3.10 -m venv .venv
    ) else (
        python -m venv .venv
    )
    ".venv\Scripts\python.exe" -m pip install -r requirements.txt
)

if not exist "frontend\dist\index.html" (
    echo [初始化] 正在构建前端页面...
    pushd frontend
    call npm install
    call npm run build
    popd
)

if exist ".venv\Scripts\pythonw.exe" (
    start "" ".venv\Scripts\pythonw.exe" run_server.py --port %BATCH_DASHBOARD_PORT% --no-browser
    timeout /t 2 /nobreak >nul
    start "" "http://127.0.0.1:%BATCH_DASHBOARD_PORT%"
) else (
    ".venv\Scripts\python.exe" run_server.py --port %BATCH_DASHBOARD_PORT%
    if errorlevel 1 (
        echo.
        echo [错误] 看板服务异常退出，请查看上方日志信息。
        pause
    )
)
