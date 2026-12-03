"""Standalone persistent Process Daemon Engine (127.0.0.1:51774).
Holds WinJobObjects, ConPTY terminals, keep-alive/schedule loops, and 24h metrics.
Survives Web Dashboard restarts so managed batch services are never interrupted.
"""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
import json
import os
from pathlib import Path

from typing import List

from fastapi import FastAPI, HTTPException, Query, WebSocket, WebSocketDisconnect
from pydantic import BaseModel
import uvicorn

from .automation import AutomationEngine, AutomationRule, AutomationStore
from .models import ReorderRequest, ServiceCreateUpdate
from .process_manager import ProcessManager
from .store import ServiceStore

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_FILE = BASE_DIR / "data" / "services.json"
AUTOMATION_FILE = BASE_DIR / "data" / "automations.json"

store = ServiceStore(DATA_FILE)
automation_store = AutomationStore(AUTOMATION_FILE)
automation_engine = AutomationEngine(automation_store)
manager = ProcessManager(store, automation_engine=automation_engine)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    await automation_engine.startup()
    await manager.startup()
    try:
        yield
    finally:
        await manager.shutdown()
        await automation_engine.shutdown()


daemon_app = FastAPI(title="Batch Dashboard Daemon", version="1.0.0", lifespan=lifespan)


@daemon_app.get("/health")
async def health():
    return {"ok": True, "services": len(manager.runtimes)}


@daemon_app.post("/api/daemon/prepare-restart")
async def prepare_restart():
    ids = manager.save_restore_running_list()
    return {"ok": True, "restore_count": len(ids)}


@daemon_app.get("/api/services")
async def list_services():
    return manager.build_current_payload()


@daemon_app.post("/api/services")
async def create_service(payload: ServiceCreateUpdate):
    rt = await asyncio.to_thread(manager.add_service, payload)
    return rt.to_snapshot()


@daemon_app.put("/api/services/reorder")
async def reorder_services(req: ReorderRequest):
    await asyncio.to_thread(manager.reorder_services, req.ordered_ids)
    return {"ok": True}


@daemon_app.put("/api/services/{service_id}")
async def update_service(service_id: str, payload: ServiceCreateUpdate):
    try:
        rt = await asyncio.to_thread(manager.update_service, service_id, payload)
        return rt.to_snapshot()
    except KeyError:
        raise HTTPException(status_code=404, detail="服务不存在")


@daemon_app.delete("/api/services/{service_id}")
async def delete_service(service_id: str):
    try:
        await manager.delete_service(service_id)
        return {"ok": True}
    except KeyError:
        raise HTTPException(status_code=404, detail="服务不存在")


@daemon_app.post("/api/services/{service_id}/start")
async def start_service(service_id: str):
    rt = manager.runtimes.get(service_id)
    if not rt:
        raise HTTPException(status_code=404, detail="服务不存在")
    ok = await rt.start(reason="手动启动")
    return {"ok": ok, "service": rt.to_snapshot()}


@daemon_app.post("/api/services/{service_id}/stop")
async def stop_service(service_id: str):
    rt = manager.runtimes.get(service_id)
    if not rt:
        raise HTTPException(status_code=404, detail="服务不存在")
    await rt.stop(reason="手动结束", disarm_keep_alive=True)
    return {"ok": True, "service": rt.to_snapshot()}


@daemon_app.post("/api/services/{service_id}/restart")
async def restart_service(service_id: str):
    rt = manager.runtimes.get(service_id)
    if not rt:
        raise HTTPException(status_code=404, detail="服务不存在")
    ok = await rt.restart(reason="手动重启")
    return {"ok": ok, "service": rt.to_snapshot()}


@daemon_app.post("/api/services/{service_id}/clear-terminal")
async def clear_service_terminal(service_id: str):
    rt = manager.runtimes.get(service_id)
    if not rt:
        raise HTTPException(status_code=404, detail="服务不存在")
    rt.buffer.clear()
    return {"ok": True}


class ExemptPathRequest(BaseModel):
    exe_path: str
    exempt: bool


@daemon_app.post("/api/services/{service_id}/exempt-path")
async def toggle_exempt_path(service_id: str, req: ExemptPathRequest):
    try:
        rt = await asyncio.to_thread(manager.set_exempt_path, service_id, req.exe_path, req.exempt)
        return {"ok": True, "service": rt.to_snapshot()}
    except KeyError:
        raise HTTPException(status_code=404, detail="服务不存在")


@daemon_app.post("/api/keep-alive/start-missing")
async def start_missing_keep_alive():
    result = await manager.start_missing_keep_alive()
    return {"ok": True, **result}


@daemon_app.post("/api/keep-alive/restart-all")
async def restart_all_keep_alive():
    result = await manager.restart_all_keep_alive()
    return {"ok": True, **result}


@daemon_app.get("/api/metrics/history")
async def get_metrics_history(range: str = Query(default="3m")):
    if range not in ("3m", "10m", "1h", "24h"):
        range = "3m"
    return manager.get_metrics_history_bundle(range)


class QuickAccessCheckRequest(BaseModel):
    ports: List[int] = []


@daemon_app.post("/api/quick-access/check")
async def check_quick_access_ports(req: QuickAccessCheckRequest):
    status = await manager.probe_active_ports_now(req.ports)
    return {"status": status}


# ── Automation & Scheduled Rules ──────────────────────────────────────────

@daemon_app.get("/api/automations")
async def list_automations():
    return {"rules": [r.model_dump(mode="json") for r in automation_engine.list_rules()]}


@daemon_app.post("/api/automations")
async def create_automation(rule: AutomationRule):
    created = automation_engine.add_rule(rule)
    return created.model_dump(mode="json")


@daemon_app.put("/api/automations/{rule_id}")
async def update_automation(rule_id: str, rule: AutomationRule):
    try:
        updated = automation_engine.update_rule(rule_id, rule)
        return updated.model_dump(mode="json")
    except KeyError:
        raise HTTPException(status_code=404, detail="计划任务不存在")


@daemon_app.delete("/api/automations/{rule_id}")
async def delete_automation(rule_id: str):
    try:
        automation_engine.delete_rule(rule_id)
        return {"ok": True}
    except KeyError:
        raise HTTPException(status_code=404, detail="计划任务不存在")


@daemon_app.post("/api/automations/{rule_id}/run")
async def run_automation_now(rule_id: str):
    try:
        return await automation_engine.execute_rule(rule_id, reason="手动测试")
    except KeyError:
        raise HTTPException(status_code=404, detail="计划任务不存在")


@daemon_app.websocket("/ws/dashboard")
async def ws_dashboard(ws: WebSocket):
    await ws.accept()
    queue = manager.subscribe_dashboard()
    try:
        initial = manager.build_current_payload()
        await ws.send_json(initial.model_dump(mode="json"))

        while True:
            send_task = asyncio.create_task(queue.get())
            recv_task = asyncio.create_task(ws.receive_text())
            done, pending = await asyncio.wait(
                {send_task, recv_task},
                return_when=asyncio.FIRST_COMPLETED,
            )
            for t in pending:
                t.cancel()

            if recv_task in done:
                msg = recv_task.result()
                if msg == "ping":
                    await ws.send_json({"type": "pong"})

            if send_task in done:
                payload = send_task.result()
                await ws.send_json(payload.model_dump(mode="json"))
    except (WebSocketDisconnect, Exception):
        pass
    finally:
        manager.unsubscribe_dashboard(queue)


@daemon_app.websocket("/ws/terminal/{service_id}")
async def ws_terminal(ws: WebSocket, service_id: str):
    if service_id == "__self__":
        await ws.accept()
        log_file = BASE_DIR / "data" / "gateway.log"
        last_size = 0
        try:
            if log_file.is_file():
                raw = log_file.read_text(encoding="utf-8", errors="replace")
                last_size = log_file.stat().st_size
                banner = "\x1b[36m━━━ Batch Dashboard 自身日志 (data/gateway.log) ━━━\x1b[0m\r\n"
                await ws.send_json({"type": "history", "data": banner + raw.replace("\n", "\r\n")})
            else:
                await ws.send_json({"type": "history", "data": "\x1b[36m━━━ Batch Dashboard 运行中（暂无重启日志） ━━━\x1b[0m\r\n"})
            while True:
                await asyncio.sleep(1.0)
                if log_file.is_file():
                    sz = log_file.stat().st_size
                    if sz > last_size:
                        with open(log_file, "r", encoding="utf-8", errors="replace") as f:
                            f.seek(last_size)
                            delta = f.read()
                        last_size = sz
                        if delta:
                            await ws.send_json({"type": "output", "data": delta.replace("\n", "\r\n")})
        except (WebSocketDisconnect, Exception):
            pass
        return

    rt = manager.runtimes.get(service_id)
    if not rt:
        await ws.close(code=4404)
        return

    await ws.accept()
    sub_queue: asyncio.Queue[str] = asyncio.Queue(maxsize=512)
    rt.subscribers.add(sub_queue)

    async def _sender():
        history = rt.buffer.snapshot()
        if history:
            await ws.send_json({"type": "history", "data": history})
        while True:
            chunk = await sub_queue.get()
            await ws.send_json({"type": "output", "data": chunk})

    async def _receiver():
        while True:
            raw = await ws.receive_text()
            try:
                msg = json.loads(raw)
            except Exception:
                continue
            mtype = msg.get("type")
            if mtype == "input":
                data = msg.get("data", "")
                if isinstance(data, str) and data:
                    await asyncio.to_thread(rt.write_input, data)
            elif mtype == "resize":
                cols = int(msg.get("cols", 120))
                rows = int(msg.get("rows", 32))
                await asyncio.to_thread(rt.resize_terminal, cols, rows)

    sender_task = asyncio.create_task(_sender())
    receiver_task = asyncio.create_task(_receiver())
    try:
        done, pending = await asyncio.wait(
            {sender_task, receiver_task},
            return_when=asyncio.FIRST_COMPLETED,
        )
        for t in pending:
            t.cancel()
    except Exception:
        pass
    finally:
        rt.subscribers.discard(sub_queue)
        sender_task.cancel()
        receiver_task.cancel()


def main() -> None:
    port = int(os.environ.get("BATCH_DAEMON_PORT", "51774"))
    uvicorn.run(daemon_app, host="127.0.0.1", port=port, log_level="warning")


if __name__ == "__main__":
    main()
