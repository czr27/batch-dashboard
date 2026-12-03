"""Web Dashboard Gateway (Port 51773):
- Serves static frontend SPA, local file browser (/api/fs/*), and screen monitor (/ws/screen).
- Proxies all service lifecycle, terminal, and metrics traffic to the persistent Daemon (127.0.0.1:51774).
- Can be restarted freely at any time without interrupting running batch services!
"""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
import ctypes
import io
import json
import os
from pathlib import Path
import re
import socket
import string
import subprocess
import sys
import time
from typing import List, Optional

from fastapi import FastAPI, HTTPException, Query, Request, Response, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
import httpx
from pydantic import BaseModel
import websockets

from .job_object import resolve_lnk_batch
from .remote_input import perform_key_press, perform_mouse_click, perform_mouse_wheel

BASE_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIST = BASE_DIR / "frontend" / "dist"


def _load_dotenv_defaults(dotenv_path: Path) -> None:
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


_load_dotenv_defaults(BASE_DIR / ".env")

DEFAULT_BATS_DIR = os.environ.get("BATCH_DEFAULT_BATS_DIR", "").strip()

DAEMON_PORT = int(os.environ.get("BATCH_DAEMON_PORT", "51774"))
DAEMON_HTTP = f"http://127.0.0.1:{DAEMON_PORT}"
DAEMON_WS = f"ws://127.0.0.1:{DAEMON_PORT}"

_http_client: Optional[httpx.AsyncClient] = None


def _is_daemon_alive() -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.3)
        return s.connect_ex(("127.0.0.1", DAEMON_PORT)) == 0


def ensure_daemon_running() -> None:
    """Start the detached persistent daemon process if not already running."""
    if _is_daemon_alive():
        print(f"[Gateway] 热继承已存在的守护引擎 (127.0.0.1:{DAEMON_PORT})")
        return

    print(f"[Gateway] 正在后台拉起常驻守护引擎 (127.0.0.1:{DAEMON_PORT})...")
    CREATE_NEW_PROCESS_GROUP = 0x00000200
    CREATE_NO_WINDOW = 0x08000000
    creationflags = CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW

    py_exe = sys.executable
    pyw_exe = str(Path(sys.executable).with_name("pythonw.exe"))
    if os.path.isfile(pyw_exe):
        py_exe = pyw_exe

    subprocess.Popen(
        [py_exe, "-m", "backend.daemon"],
        cwd=str(BASE_DIR),
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=creationflags,
        close_fds=True,
    )

    deadline = time.monotonic() + 12.0
    while time.monotonic() < deadline:
        if _is_daemon_alive():
            print(f"[Gateway] 守护引擎已就绪 (127.0.0.1:{DAEMON_PORT})")
            return
        time.sleep(0.15)
    print("[Gateway] Warning: 守护引擎启动超时")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global _http_client
    await asyncio.to_thread(ensure_daemon_running)
    _http_client = httpx.AsyncClient(base_url=DAEMON_HTTP, timeout=30.0, trust_env=False)
    try:
        yield
    finally:
        if _http_client is not None:
            await _http_client.aclose()
            _http_client = None


app = FastAPI(
    title="Batch Dashboard Gateway",
    version="2.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ── Transparent HTTP Proxy to Persistent Daemon ───────────────────────────

async def _proxy_to_daemon(request: Request, target_path: str) -> Response:
    assert _http_client is not None
    body = await request.body()
    headers = {
        k: v
        for k, v in request.headers.items()
        if k.lower() not in ("host", "content-length", "connection")
    }
    try:
        resp = await _http_client.request(
            method=request.method,
            url=target_path,
            params=request.query_params,
            content=body,
            headers=headers,
        )
        return Response(
            content=resp.content,
            status_code=resp.status_code,
            media_type=resp.headers.get("content-type", "application/json"),
        )
    except httpx.RequestError as exc:
        raise HTTPException(status_code=503, detail=f"守护引擎未响应: {exc}")


@app.api_route("/api/services", methods=["GET", "POST"])
@app.api_route("/api/services/{rest:path}", methods=["GET", "POST", "PUT", "DELETE"])
async def proxy_services(request: Request, rest: str = ""):
    path = f"/api/services/{rest}" if rest else "/api/services"
    return await _proxy_to_daemon(request, path)


@app.api_route("/api/keep-alive/{rest:path}", methods=["POST"])
async def proxy_keep_alive(request: Request, rest: str):
    return await _proxy_to_daemon(request, f"/api/keep-alive/{rest}")


@app.get("/api/metrics/history")
async def proxy_metrics_history(request: Request):
    return await _proxy_to_daemon(request, "/api/metrics/history")


@app.api_route("/api/automations", methods=["GET", "POST"])
@app.api_route("/api/automations/{rest:path}", methods=["GET", "POST", "PUT", "DELETE"])
async def proxy_automations(request: Request, rest: str = ""):
    path = f"/api/automations/{rest}" if rest else "/api/automations"
    return await _proxy_to_daemon(request, path)


class RestartBoardRequest(BaseModel):
    mode: str = "gateway"  # "gateway" | "all"


@app.post("/api/system/restart-board")
async def restart_board(req: RestartBoardRequest):
    """Restart either only the 51773 Web Gateway (hot-inherit) or both Gateway + 51774 Daemon."""
    mode = req.mode if req.mode in ("gateway", "all") else "gateway"
    log_path = BASE_DIR / "data" / "gateway.log"
    log_path.parent.mkdir(parents=True, exist_ok=True)

    def _append_log(msg: str) -> None:
        ts = time.strftime("%Y-%m-%d %H:%M:%S")
        with open(log_path, "a", encoding="utf-8") as f:
            f.write(f"[{ts}] {msg}\n")

    _append_log(f"Received restart-board request: mode={mode}")

    if mode == "all" and _http_client is not None:
        try:
            r = await _http_client.post("/api/daemon/prepare-restart")
            _append_log(f"prepare-restart response: {r.status_code} {r.text}")
        except Exception as exc:
            _append_log(f"prepare-restart failed: {exc}")

    port = int(os.environ.get("BATCH_DASHBOARD_PORT", "51773"))
    if mode == "all":
        import psutil
        pids = [
            c.pid
            for c in psutil.net_connections(kind="inet")
            if c.status == "LISTEN" and c.laddr and c.laddr.port == DAEMON_PORT and c.pid
        ]
        _append_log(f"Terminating daemon PIDs on port {DAEMON_PORT}: {pids}")
        for p in set(pids):
            try:
                psutil.Process(p).terminate()
            except Exception as exc:
                _append_log(f"Failed to terminate daemon PID {p}: {exc}")

        # Wait until 51774 is completely closed before spawning new gateway
        deadline = time.monotonic() + 6.0
        while time.monotonic() < deadline:
            if not _is_daemon_alive():
                break
            await asyncio.sleep(0.15)
        _append_log(f"Daemon port {DAEMON_PORT} alive={_is_daemon_alive()}")

    log_f = open(log_path, "ab")
    cmd = [sys.executable, "run_server.py", "--port", str(port), "--no-browser", "--delay", "1.0"]
    try:
        proc = subprocess.Popen(
            cmd,
            cwd=str(BASE_DIR),
            stdin=subprocess.DEVNULL,
            stdout=log_f,
            stderr=log_f,
            creationflags=0x01000208,  # CREATE_BREAKAWAY_FROM_JOB | DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
            close_fds=True,
        )
        _append_log(f"Spawned new gateway helper PID={proc.pid} (breakaway)")
    except OSError as exc:
        _append_log(f"Breakaway spawn failed ({exc}), falling back to 0x00000208")
        proc = subprocess.Popen(
            cmd,
            cwd=str(BASE_DIR),
            stdin=subprocess.DEVNULL,
            stdout=log_f,
            stderr=log_f,
            creationflags=0x00000208,
            close_fds=True,
        )
        _append_log(f"Spawned new gateway helper PID={proc.pid} (detached)")
    return {"ok": True, "mode": mode}


# ── WebSocket Bridge to Persistent Daemon ─────────────────────────────────

async def _bridge_ws(client_ws: WebSocket, upstream_path: str) -> None:
    await client_ws.accept()
    try:
        async with websockets.connect(
            f"{DAEMON_WS}{upstream_path}",
            max_size=16 * 1024 * 1024,
        ) as upstream_ws:

            async def _client_to_upstream() -> None:
                while True:
                    msg = await client_ws.receive_text()
                    await upstream_ws.send(msg)

            async def _upstream_to_client() -> None:
                async for msg in upstream_ws:
                    if isinstance(msg, bytes):
                        await client_ws.send_bytes(msg)
                    else:
                        await client_ws.send_text(msg)

            t1 = asyncio.create_task(_client_to_upstream())
            t2 = asyncio.create_task(_upstream_to_client())
            done, pending = await asyncio.wait(
                {t1, t2},
                return_when=asyncio.FIRST_COMPLETED,
            )
            for t in pending:
                t.cancel()
    except (WebSocketDisconnect, Exception):
        pass


@app.websocket("/ws/dashboard")
async def ws_dashboard_bridge(ws: WebSocket):
    await _bridge_ws(ws, "/ws/dashboard")


@app.websocket("/ws/terminal/{service_id}")
async def ws_terminal_bridge(ws: WebSocket, service_id: str):
    await _bridge_ws(ws, f"/ws/terminal/{service_id}")


# ── Local File Browser & Shortcut Resolver ────────────────────────────────

def _get_windows_drives() -> List[str]:
    drives: List[str] = []
    bitmask = ctypes.windll.kernel32.GetLogicalDrives()
    for idx, letter in enumerate(string.ascii_uppercase):
        if bitmask & (1 << idx):
            drives.append(f"{letter}:\\")
    return drives


@app.get("/api/fs/roots")
async def get_fs_roots():
    shortcuts = []
    has_default_bats = bool(DEFAULT_BATS_DIR and os.path.isdir(DEFAULT_BATS_DIR))
    if has_default_bats:
        shortcuts.append({"label": f"常用批处理 ({DEFAULT_BATS_DIR})", "path": DEFAULT_BATS_DIR})
    desktop = os.path.join(os.path.expanduser("~"), "Desktop")
    if os.path.isdir(desktop) and (
        not has_default_bats or os.path.normcase(desktop) != os.path.normcase(DEFAULT_BATS_DIR)
    ):
        shortcuts.append({"label": "用户桌面", "path": desktop})
    shortcuts.append({"label": "当前项目目录", "path": str(BASE_DIR)})

    default_dir = DEFAULT_BATS_DIR if has_default_bats else str(BASE_DIR)
    return {
        "default_dir": default_dir,
        "shortcuts": shortcuts,
        "drives": _get_windows_drives(),
    }


@app.get("/api/fs/browse")
async def browse_directory(path: Optional[str] = Query(default=None)):
    target_dir = (path or "").strip().strip('"')
    if not target_dir:
        target_dir = (
            DEFAULT_BATS_DIR
            if (DEFAULT_BATS_DIR and os.path.isdir(DEFAULT_BATS_DIR))
            else str(BASE_DIR)
        )

    target_dir = os.path.abspath(target_dir)
    if not os.path.isdir(target_dir):
        raise HTTPException(status_code=400, detail=f"目录不存在: {target_dir}")

    def _scan_sync():
        dirs = []
        bat_files = []
        lnk_paths = []
        lnk_entries = []

        try:
            with os.scandir(target_dir) as it:
                for entry in it:
                    try:
                        name = entry.name
                        if name.startswith("$"):
                            continue
                        if entry.is_dir(follow_symlinks=False):
                            dirs.append({"name": name, "path": entry.path, "kind": "dir"})
                        elif entry.is_file(follow_symlinks=False):
                            lower = name.lower()
                            if lower.endswith((".bat", ".cmd")):
                                stem = Path(name).stem
                                bat_files.append(
                                    {
                                        "name": name,
                                        "path": entry.path,
                                        "kind": "bat",
                                        "target_path": entry.path,
                                        "working_dir": target_dir,
                                        "args": "",
                                        "suggested_name": stem,
                                    }
                                )
                            elif lower.endswith(".lnk"):
                                lnk_paths.append(entry.path)
                                lnk_entries.append((name, entry.path))
                    except OSError:
                        continue
        except PermissionError:
            raise HTTPException(status_code=403, detail=f"无权限访问目录: {target_dir}")

        resolved_map = resolve_lnk_batch(lnk_paths) if lnk_paths else {}
        for name, full_path in lnk_entries:
            info = resolved_map.get(full_path) or {}
            t_path = info.get("target") or ""
            cwd = info.get("cwd") or (os.path.dirname(t_path) if t_path else target_dir)
            args = info.get("args") or ""
            stem = Path(name).stem
            if stem.lower().endswith((".bat", ".cmd")):
                stem = Path(stem).stem
            bat_files.append(
                {
                    "name": name,
                    "path": full_path,
                    "kind": "lnk",
                    "target_path": t_path or full_path,
                    "working_dir": cwd,
                    "args": args,
                    "suggested_name": stem,
                }
            )

        dirs.sort(key=lambda x: x["name"].lower())
        bat_files.sort(key=lambda x: x["name"].lower())

        parent_dir = os.path.dirname(target_dir.rstrip("\\/"))
        if parent_dir and os.path.normcase(parent_dir) == os.path.normcase(target_dir):
            parent_dir = ""
        elif len(target_dir) <= 3 and target_dir.endswith(":\\"):
            parent_dir = ""

        return {
            "current_dir": target_dir,
            "parent_dir": parent_dir,
            "directories": dirs,
            "files": bat_files,
        }

    return await asyncio.to_thread(_scan_sync)


class ResolvePathRequest(BaseModel):
    path: str


@app.post("/api/fs/resolve")
async def resolve_input_path(req: ResolvePathRequest):
    raw = req.path.strip().strip('"')
    if not raw:
        raise HTTPException(status_code=400, detail="路径为空")

    def _resolve_sync():
        p = os.path.abspath(raw)
        if p.lower().endswith(".lnk") and os.path.isfile(p):
            info = resolve_lnk_batch([p]).get(p) or {}
            target = info.get("target") or p
            cwd = info.get("cwd") or os.path.dirname(target)
            args = info.get("args") or ""
            stem = Path(p).stem
            if stem.lower().endswith((".bat", ".cmd")):
                stem = Path(stem).stem
            return {
                "bat_path": target,
                "working_dir": cwd,
                "args": args,
                "suggested_name": stem,
                "exists": os.path.isfile(target),
            }
        return {
            "bat_path": p,
            "working_dir": os.path.dirname(p),
            "args": "",
            "suggested_name": Path(p).stem,
            "exists": os.path.isfile(p),
        }

    return await asyncio.to_thread(_resolve_sync)


# ── WebSocket: On-Demand Screen Monitor Stream (mss + WebP + Static Skip) ─

def _capture_screen_webp_sync(
    quality: int = 75,
    max_width: int = 1920,
    prev_thumb: Optional[bytes] = None,
) -> tuple[Optional[bytes], Optional[bytes]]:
    from PIL import Image, ImageGrab

    img = None
    try:
        import mss

        with mss.mss() as sct:
            monitor = sct.monitors[0]
            raw = sct.grab(monitor)
            img = Image.frombytes("RGB", raw.size, raw.bgra, "raw", "BGRX")
    except Exception:
        try:
            img = ImageGrab.grab(all_screens=True)
            if img.mode != "RGB":
                img = img.convert("RGB")
        except Exception:
            # Desktop is locked / RDP disconnected / screen off: return a lightweight placeholder
            from PIL import ImageDraw
            img = Image.new("RGB", (960, 540), (243, 244, 246))
            draw = ImageDraw.Draw(img)
            draw.text(
                (300, 255),
                "Screen unavailable (Desktop locked or display off)...",
                fill=(75, 85, 99),
            )

    # Fast 64x36 thumbnail comparison to skip identical static frames
    thumb = img.resize((64, 36), Image.Resampling.NEAREST).tobytes()
    if prev_thumb is not None and thumb == prev_thumb:
        return None, thumb

    if img.width > max_width:
        ratio = max_width / float(img.width)
        img = img.resize((max_width, max(1, int(img.height * ratio))), Image.Resampling.BILINEAR)

    buf = io.BytesIO()
    img.save(buf, format="WEBP", quality=quality, method=0)
    return buf.getvalue(), thumb


@app.websocket("/ws/screen")
async def ws_screen(
    ws: WebSocket,
    interval: float = Query(default=0.0, ge=0.0, le=10.0),
    quality: int = Query(default=75, ge=30, le=95),
):
    """Stream screen WebP frames on-demand using mss + static-frame skip.
    Supports live parameter updates (interval/quality) over the same WebSocket
    without disconnecting, and ACK-paced adaptive FPS with zero artificial cap.
    """
    await ws.accept()
    state = {"interval": interval, "quality": quality}
    ack_event = asyncio.Event()

    async def _recv_loop() -> None:
        while True:
            msg = await ws.receive_text()
            if msg == "ack":
                ack_event.set()
            elif msg.startswith("{"):
                try:
                    import json
                    cfg = json.loads(msg)
                    mtype = cfg.get("type")
                    if mtype == "click":
                        await asyncio.to_thread(
                            perform_mouse_click,
                            float(cfg.get("nx", 0.5)),
                            float(cfg.get("ny", 0.5)),
                            str(cfg.get("button", "left")),
                        )
                        continue
                    if mtype == "wheel":
                        await asyncio.to_thread(
                            perform_mouse_wheel,
                            float(cfg.get("nx", 0.5)),
                            float(cfg.get("ny", 0.5)),
                            int(cfg.get("delta", 0)),
                        )
                        continue
                    if mtype == "key":
                        await asyncio.to_thread(
                            perform_key_press,
                            str(cfg.get("key", "")),
                            bool(cfg.get("ctrl", False)),
                            bool(cfg.get("alt", False)),
                            bool(cfg.get("shift", False)),
                        )
                        continue
                    if "interval" in cfg:
                        state["interval"] = max(0.0, min(10.0, float(cfg["interval"])))
                    if "quality" in cfg:
                        state["quality"] = max(30, min(95, int(cfg["quality"])))
                    ack_event.set()
                except Exception:
                    pass

    recv_task = asyncio.create_task(_recv_loop())
    cur_quality = state["quality"]
    prev_thumb: Optional[bytes] = None
    try:
        while not recv_task.done():
            t0 = time.monotonic()
            adaptive = state["interval"] <= 0.0
            base_q = state["quality"]
            if not adaptive:
                cur_quality = base_q

            frame, prev_thumb = await asyncio.to_thread(
                _capture_screen_webp_sync, cur_quality, 1920, prev_thumb
            )
            if frame is None:
                # Screen hasn't changed: sleep briefly and re-check without wasting bandwidth
                await asyncio.sleep(0.15 if adaptive else min(0.5, state["interval"]))
                continue

            ack_event.clear()
            await ws.send_bytes(frame)

            if adaptive:
                try:
                    await asyncio.wait_for(ack_event.wait(), timeout=5.0)
                except asyncio.TimeoutError:
                    pass
                rtt = time.monotonic() - t0
                if rtt < 0.08:
                    cur_quality = min(90, base_q + 5)
                    await asyncio.sleep(0)
                elif rtt < 0.22:
                    cur_quality = base_q
                    await asyncio.sleep(0.03)
                else:
                    cur_quality = max(45, base_q - 20)
                    await asyncio.sleep(0.15)
            else:
                elapsed = time.monotonic() - t0
                await asyncio.sleep(max(0.05, state["interval"] - elapsed))
    except (WebSocketDisconnect, Exception):
        pass
    finally:
        recv_task.cancel()


_MOBILE_UA_RE = re.compile(
    r"iPhone|iPad|iPod|Android|Mobile|Pyto|Windows Phone|webOS|BlackBerry",
    re.IGNORECASE,
)


def _detect_client_context(request: Request) -> dict:
    """Detect whether the caller is accessing via mobile proxy or mobile browser
    based on HTTP request headers.
    """
    hdrs = request.headers
    hbtp_client = (hdrs.get("x-hbtp-client") or "").strip()
    mobile_proxy_hdr = (hdrs.get("x-mobile-proxy") or "").strip().lower()
    bridge_client = (hdrs.get("x-bridge-client") or "").strip()
    sec_ch_mobile = (hdrs.get("sec-ch-ua-mobile") or "").strip()
    ua = (hdrs.get("user-agent") or "").strip()

    is_mobile_proxy = False
    reason = "桌面浏览器"

    if mobile_proxy_hdr in ("1", "true", "yes", "mobile", "iphone"):
        is_mobile_proxy = True
        reason = f"代理请求头 X-Mobile-Proxy={mobile_proxy_hdr}"
    elif hbtp_client and any(k in hbtp_client.lower() for k in ("iphone", "mobile", "ios", "android", "pyto")):
        is_mobile_proxy = True
        reason = f"代理请求头 X-HBTP-Client={hbtp_client}"
    elif bridge_client and any(k in bridge_client.lower() for k in ("iphone", "mobile", "ios", "android", "pyto")):
        is_mobile_proxy = True
        reason = f"代理请求头 X-Bridge-Client={bridge_client}"

    is_mobile_ua = (sec_ch_mobile == "?1") or bool(_MOBILE_UA_RE.search(ua))
    if not is_mobile_proxy and is_mobile_ua:
        reason = "HTTP Header: Sec-CH-UA-Mobile" if sec_ch_mobile == "?1" else "HTTP Header: Mobile User-Agent"

    suggested_mode = "mobile" if (is_mobile_proxy or is_mobile_ua) else "desktop"
    return {
        "is_mobile_proxy": is_mobile_proxy,
        "is_mobile_ua": is_mobile_ua,
        "suggested_mode": suggested_mode,
        "reason": reason,
    }


@app.get("/api/client-mode")
async def get_client_mode(request: Request):
    """Return HTTP-header-based mobile/desktop UI suggestion."""
    return JSONResponse(
        content=_detect_client_context(request),
        headers={"Cache-Control": "no-store"},
    )


@app.post("/api/quick-access/check")
async def check_quick_access_ports(request: Request):
    """Proxy port HTTP/HTTPS reachability check to the persistent Daemon."""
    return await _proxy_to_daemon(request, "/api/quick-access/check")


# ── Static Frontend Hosting (SPA) ─────────────────────────────────────────

if FRONTEND_DIST.is_dir():
    assets_dir = FRONTEND_DIST / "assets"
    if assets_dir.is_dir():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/{full_path:path}")
    async def serve_spa(request: Request, full_path: str):
        candidate = FRONTEND_DIST / full_path
        if full_path and candidate.is_file():
            return FileResponse(str(candidate))
        index_file = FRONTEND_DIST / "index.html"
        if index_file.is_file():
            ctx = _detect_client_context(request)
            ctx_json = json.dumps(ctx, ensure_ascii=False).replace("</", "<\\/")
            html = index_file.read_text(encoding="utf-8")
            inject = f"<script>window.__BD_CLIENT_CONTEXT__={ctx_json};</script>"
            if "</head>" in html:
                html = html.replace("</head>", f"  {inject}\n  </head>", 1)
            else:
                html = inject + html
            return HTMLResponse(content=html, headers={"Cache-Control": "no-store"})
        raise HTTPException(status_code=404, detail="Frontend not built yet")
