"""Automation & Scheduled Task Engine:
Supports:
1. Time / Interval triggers (daily, once, interval)
2. Terminal output keyword matching (specific service or all services, plain or regex)
3. Service status change triggers (specific service or all services -> target status)
Actions: Execute one or more shell commands sequentially (headless, clean env).
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta
import json
import os
from pathlib import Path
import re
import subprocess
import threading
import time
from typing import Dict, List, Literal, Optional
import uuid

from pydantic import BaseModel, Field

TriggerType = Literal["schedule", "keyword", "status"]
ScheduleKind = Literal["daily", "once", "interval"]
TargetStatus = Literal["running", "stopped", "restarting"]


class AutomationRule(BaseModel):
    id: str = Field(default_factory=lambda: uuid.uuid4().hex[:12])
    name: str
    enabled: bool = True
    trigger_type: TriggerType = "schedule"

    # Schedule trigger fields
    schedule_kind: ScheduleKind = "interval"
    daily_time: str = "08:00"
    once_at: str = ""
    interval_seconds: int = Field(default=300, ge=5)

    # Keyword / Status trigger fields
    target_service_id: str = "*"  # "*" means all services
    keyword: str = ""
    use_regex: bool = False
    target_status: TargetStatus = "stopped"
    cooldown_sec: int = Field(default=5, ge=0, le=3600)

    # Action: one or more command lines
    commands: List[str] = Field(default_factory=list)
    working_dir: str = ""

    # Runtime telemetry
    last_triggered_at: Optional[float] = None
    last_result: str = ""
    run_count: int = 0


class AutomationStore:
    def __init__(self, data_file: Path) -> None:
        self.data_file = data_file
        self._lock = threading.RLock()
        self.data_file.parent.mkdir(parents=True, exist_ok=True)

    def load_all(self) -> List[AutomationRule]:
        with self._lock:
            if not self.data_file.exists():
                return []
            try:
                raw = json.loads(self.data_file.read_text(encoding="utf-8"))
                items = raw.get("rules", []) if isinstance(raw, dict) else raw
                return [AutomationRule.model_validate(x) for x in items]
            except Exception as exc:
                print(f"[AutomationStore] Warning: failed to load {self.data_file}: {exc}")
                return []

    def save_all(self, rules: List[AutomationRule]) -> None:
        with self._lock:
            payload = {
                "version": 1,
                "rules": [r.model_dump(mode="json") for r in rules],
            }
            tmp = self.data_file.with_suffix(".json.tmp")
            tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
            os.replace(tmp, self.data_file)


def _compute_next_rule_ts(rule: AutomationRule, now_ts: Optional[float] = None) -> Optional[float]:
    if not rule.enabled or rule.trigger_type != "schedule":
        return None
    now = now_ts if now_ts is not None else time.time()
    dt_now = datetime.fromtimestamp(now)

    if rule.schedule_kind == "interval":
        return now + max(5, rule.interval_seconds)

    if rule.schedule_kind == "daily":
        parts = rule.daily_time.strip().split(":")
        try:
            hh = int(parts[0])
            mm = int(parts[1]) if len(parts) > 1 else 0
            ss = int(parts[2]) if len(parts) > 2 else 0
            cand = dt_now.replace(hour=hh, minute=mm, second=ss, microsecond=0)
            if cand.timestamp() <= now + 0.5:
                cand += timedelta(days=1)
            return cand.timestamp()
        except Exception:
            return None

    if rule.schedule_kind == "once":
        raw = rule.once_at.strip().replace("T", " ")
        for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M"):
            try:
                t = datetime.strptime(raw, fmt)
                return t.timestamp() if t.timestamp() > now else None
            except ValueError:
                continue
    return None


class AutomationEngine:
    def __init__(self, store: AutomationStore) -> None:
        self.store = store
        self.rules: Dict[str, AutomationRule] = {}
        self._ordered_ids: List[str] = []
        self._next_run: Dict[str, Optional[float]] = {}
        self._last_event_ts: Dict[str, float] = {}
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self._task: Optional[asyncio.Task[None]] = None

    async def startup(self) -> None:
        self._loop = asyncio.get_running_loop()
        for rule in self.store.load_all():
            self.rules[rule.id] = rule
            self._ordered_ids.append(rule.id)
            self._next_run[rule.id] = _compute_next_rule_ts(rule)
        self._task = asyncio.create_task(self._scheduler_loop())

    async def shutdown(self) -> None:
        if self._task:
            self._task.cancel()

    def list_rules(self) -> List[AutomationRule]:
        return [self.rules[rid] for rid in self._ordered_ids if rid in self.rules]

    def _persist(self) -> None:
        self.store.save_all(self.list_rules())

    def add_rule(self, rule: AutomationRule) -> AutomationRule:
        self.rules[rule.id] = rule
        self._ordered_ids.append(rule.id)
        self._next_run[rule.id] = _compute_next_rule_ts(rule)
        self._persist()
        return rule

    def update_rule(self, rule_id: str, updated: AutomationRule) -> AutomationRule:
        if rule_id not in self.rules:
            raise KeyError(rule_id)
        old = self.rules[rule_id]
        updated.id = rule_id
        updated.last_triggered_at = old.last_triggered_at
        updated.last_result = old.last_result
        updated.run_count = old.run_count
        self.rules[rule_id] = updated
        self._next_run[rule_id] = _compute_next_rule_ts(updated)
        self._persist()
        return updated

    def delete_rule(self, rule_id: str) -> None:
        if rule_id not in self.rules:
            raise KeyError(rule_id)
        self.rules.pop(rule_id, None)
        self._next_run.pop(rule_id, None)
        self._ordered_ids = [rid for rid in self._ordered_ids if rid != rule_id]
        self._persist()

    async def _scheduler_loop(self) -> None:
        while True:
            try:
                await asyncio.sleep(1.0)
                now = time.time()
                for rid in list(self._ordered_ids):
                    rule = self.rules.get(rid)
                    if not rule or not rule.enabled or rule.trigger_type != "schedule":
                        continue
                    nxt = self._next_run.get(rid)
                    if nxt is not None and now >= nxt:
                        self._next_run[rid] = _compute_next_rule_ts(rule, now_ts=now + 1.0)
                        asyncio.create_task(self.execute_rule(rid, reason="定时/周期触发"))
            except asyncio.CancelledError:
                break
            except Exception as exc:
                print(f"[Automation] Scheduler error: {exc}")

    def on_terminal_output(self, service_id: str, text: str) -> None:
        if not text or not self._loop:
            return
        now = time.time()
        for rid in list(self._ordered_ids):
            rule = self.rules.get(rid)
            if not rule or not rule.enabled or rule.trigger_type != "keyword":
                continue
            if rule.target_service_id not in ("*", service_id):
                continue
            if not rule.keyword:
                continue
            if now - self._last_event_ts.get(rid, 0.0) < rule.cooldown_sec:
                continue

            matched = False
            try:
                if rule.use_regex:
                    matched = bool(re.search(rule.keyword, text))
                else:
                    matched = rule.keyword in text
            except Exception:
                matched = False

            if matched:
                self._last_event_ts[rid] = now
                self._loop.call_soon_threadsafe(
                    lambda r_id=rid, s_id=service_id: asyncio.create_task(
                        self.execute_rule(r_id, reason=f"关键字匹配 ({s_id})")
                    )
                )

    def on_status_change(self, service_id: str, new_status: str) -> None:
        if not self._loop:
            return
        now = time.time()
        for rid in list(self._ordered_ids):
            rule = self.rules.get(rid)
            if not rule or not rule.enabled or rule.trigger_type != "status":
                continue
            if rule.target_service_id not in ("*", service_id):
                continue
            if rule.target_status != new_status:
                continue
            if now - self._last_event_ts.get(rid, 0.0) < rule.cooldown_sec:
                continue

            self._last_event_ts[rid] = now
            self._loop.call_soon_threadsafe(
                lambda r_id=rid, s_id=service_id, st=new_status: asyncio.create_task(
                    self.execute_rule(r_id, reason=f"状态变更 ({s_id} -> {st})")
                )
            )

    async def execute_rule(self, rule_id: str, reason: str = "手动执行") -> dict:
        rule = self.rules.get(rule_id)
        if not rule:
            raise KeyError(rule_id)

        cmds = [c.strip() for c in rule.commands if c.strip()]
        if not cmds:
            rule.last_triggered_at = time.time()
            rule.last_result = f"[{reason}] 无可执行命令"
            self._persist()
            return {"ok": True, "result": rule.last_result}

        cwd = rule.working_dir.strip().strip('"') or str(Path(__file__).resolve().parent.parent)
        if not os.path.isdir(cwd):
            cwd = str(Path(__file__).resolve().parent.parent)

        def _run_cmds_sync() -> str:
            outputs = []
            for idx, cmd in enumerate(cmds, 1):
                try:
                    proc = subprocess.run(
                        cmd,
                        shell=True,
                        cwd=cwd,
                        capture_output=True,
                        text=True,
                        timeout=60,
                        creationflags=subprocess.CREATE_NO_WINDOW,
                    )
                    out = (proc.stdout or "").strip() or (proc.stderr or "").strip()
                    snippet = out[:160].replace("\r", " ").replace("\n", " ")
                    outputs.append(f"#{idx}(exit={proc.returncode}): {snippet or 'OK'}")
                except Exception as exc:
                    outputs.append(f"#{idx}(err): {exc}")
            return " | ".join(outputs)

        summary = await asyncio.to_thread(_run_cmds_sync)
        rule.last_triggered_at = time.time()
        rule.run_count += 1
        rule.last_result = f"[{reason}] {summary}"
        self._persist()
        return {"ok": True, "result": rule.last_result}
