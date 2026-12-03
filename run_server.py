"""Entrypoint to launch Batch Dashboard on port 51773."""

from __future__ import annotations

import argparse
import os
from pathlib import Path
import socket
import subprocess
import sys
import threading
import time
import webbrowser

import psutil
import uvicorn

# When launched via pythonw.exe (windowless), sys.stdout/stderr are None.
# Redirect them to data/gateway.log so uvicorn logging never crashes!
if sys.stdout is None or sys.stderr is None:
    _log_file = Path(__file__).resolve().parent / "data" / "gateway.log"
    _log_file.parent.mkdir(parents=True, exist_ok=True)
    _f = open(_log_file, "a", encoding="utf-8", buffering=1)
    if sys.stdout is None:
        sys.stdout = _f
    if sys.stderr is None:
        sys.stderr = _f


def _load_dotenv_defaults() -> None:
    dotenv_path = Path(__file__).resolve().parent / ".env"
    if not dotenv_path.is_file():
        return
    try:
        for raw_line in dotenv_path.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, val = line.split("=", 1)
            key = key.strip()
            val = val.strip().strip('"').strip("'")
            if key:
                os.environ.setdefault(key, val)
    except Exception:
        pass


_load_dotenv_defaults()


def _is_port_in_use(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.4)
        return s.connect_ex(("127.0.0.1", port)) == 0


def _kill_port_listener(port: int) -> None:
    """Terminate any existing process listening on `port` (e.g. old Web Gateway)
    without touching the detached 51774 daemon.
    """
    my_pid = os.getpid()
    killed_pids = []
    for conn in psutil.net_connections(kind="inet"):
        if conn.status == psutil.CONN_LISTEN and conn.laddr and conn.laddr.port == port:
            pid = conn.pid
            if pid and pid != my_pid and pid not in killed_pids:
                try:
                    p = psutil.Process(pid)
                    p.terminate()
                    killed_pids.append(pid)
                except (psutil.NoSuchProcess, psutil.AccessDenied):
                    pass

    if killed_pids:
        print(f"[Batch Dashboard] 正在关闭旧看板进程 (PID: {killed_pids})...")
        deadline = time.monotonic() + 5.0
        while time.monotonic() < deadline:
            if not _is_port_in_use(port):
                break
            time.sleep(0.15)
        for pid in killed_pids:
            try:
                p = psutil.Process(pid)
                if p.is_running():
                    p.kill()
            except (psutil.NoSuchProcess, psutil.AccessDenied):
                pass
        time.sleep(0.2)


def _open_browser_when_ready(url: str, port: int) -> None:
    deadline = time.monotonic() + 15.0
    while time.monotonic() < deadline:
        if _is_port_in_use(port):
            webbrowser.open(url)
            return
        time.sleep(0.2)


def main() -> None:
    parser = argparse.ArgumentParser(description="Batch Dashboard Server")
    parser.add_argument(
        "--host",
        default=os.environ.get("BATCH_DASHBOARD_HOST", "0.0.0.0"),
        help="Host to bind (default: 0.0.0.0)",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=int(os.environ.get("BATCH_DASHBOARD_PORT", "51773")),
        help="Port to bind (default: 51773)",
    )
    parser.add_argument(
        "--no-browser",
        action="store_true",
        help="Do not automatically open the web browser on startup",
    )
    parser.add_argument(
        "--delay",
        type=float,
        default=0.0,
        help="Delay seconds before taking over port",
    )
    args = parser.parse_args()

    if args.delay > 0:
        time.sleep(args.delay)

    url = f"http://127.0.0.1:{args.port}"

    if _is_port_in_use(args.port):
        _kill_port_listener(args.port)

    print("=" * 58)
    print(f"  Batch Dashboard 批处理看板正在启动")
    print(f"  本地访问地址: {url}")
    print("=" * 58)

    # Hide own console window when launched via bat/desktop so no black window lingers
    try:
        import ctypes
        hwnd = ctypes.windll.kernel32.GetConsoleWindow()
        if hwnd:
            ctypes.windll.user32.ShowWindow(hwnd, 0)
    except Exception:
        pass

    if not args.no_browser:
        threading.Thread(
            target=_open_browser_when_ready,
            args=(url, args.port),
            daemon=True,
        ).start()

    uvicorn.run(
        "backend.main:app",
        host=args.host,
        port=args.port,
        log_level="info",
    )


if __name__ == "__main__":
    main()
