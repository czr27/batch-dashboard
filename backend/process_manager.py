"""Core runtime manager: ConPTY terminals, Win32 Job Objects, keep-alive, scheduler, and 2s metrics."""

from __future__ import annotations

import asyncio
from collections import deque
from datetime import datetime, timedelta
import os
from pathlib import Path
import re
import shutil
import threading
import time
from typing import Awaitable, Callable, Deque, Dict, List, Optional, Set, Tuple

import httpx
import psutil
import winpty

from .job_object import (
    WinJobObject,
    build_clean_child_env,
    hide_console_windows_for_pids,
    resolve_lnk_batch,
)
from .models import (
    DashboardPushPayload,
    MetricsPoint,
    ProcessBrief,
    ScheduleConfig,
    ServiceConfig,
    ServiceCreateUpdate,
    ServiceRuntimeSnapshot,
    ServiceStatus,
    SystemOverview,
)
from .store import ServiceStore

LOGICAL_CPUS = max(1, psutil.cpu_count(logical=True) or 1)
HISTORY_RAW_MAX_POINTS = 300  # 300 * 2s = 10 minutes raw 2s resolution
HISTORY_1M_MAX_POINTS = 1440  # 1440 * 1m = 24 hours 1-minute buckets
TERMINAL_BUFFER_MAX_CHARS = 300_000


def _now_str() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def _sys_banner(text: str, color_code: str = "36") -> str:
    return f"\r\n\x1b[{color_code}m━━━ [{_now_str()}] {text} ━━━\x1b[0m\r\n"


_CONPTY_BLANK_WIPE_RE = re.compile(r"\x1b7(?:\x1b\[\d+;1H\x1b\[0m +)+\x1b8")


def _strip_conpty_blank_wipe(text: str) -> str:
    """Remove ConPTY's full-viewport blank space wipe triggered by `chcp` so that
    previous run's final output stays visible in the continuous xterm.js tab.
    """
    if "\x1b7" in text:
        text = _CONPTY_BLANK_WIPE_RE.sub("", text)
    return text


def _detect_utf8_bat_needs_chcp(bat_path: str) -> bool:
    """Return True if the batch file has UTF-8 non-ASCII chars AND doesn't already call chcp 65001."""
    try:
        raw = Path(bat_path).read_bytes()[:16384]
        if b"65001" in raw:
            return False
        if raw.startswith(b"\xef\xbb\xbf"):
            return True
        decoded = raw.decode("utf-8")
        return any(ord(ch) > 127 for ch in decoded)
    except Exception:
        return False


class TerminalRingBuffer:
    """Thread-safe ring buffer storing recent ANSI VT output for instant tab replay."""

    def __init__(self, max_chars: int = TERMINAL_BUFFER_MAX_CHARS) -> None:
        self._max_chars = max_chars
        self._chunks: Deque[str] = deque()
        self._total_len = 0
        self._lock = threading.Lock()

    def append(self, data: str) -> None:
        if not data:
            return
        with self._lock:
            self._chunks.append(data)
            self._total_len += len(data)
            while self._total_len > self._max_chars and len(self._chunks) > 1:
                removed = self._chunks.popleft()
                self._total_len -= len(removed)

    def snapshot(self) -> str:
        with self._lock:
            return "".join(self._chunks)

    def clear(self) -> None:
        with self._lock:
            self._chunks.clear()
            self._total_len = 0


def compute_next_schedule_ts(sched: ScheduleConfig, now_ts: Optional[float] = None) -> Optional[float]:
    """Compute the next UNIX timestamp when a scheduled service should trigger."""
    now = now_ts if now_ts is not None else time.time()
    dt_now = datetime.fromtimestamp(now)

    if sched.schedule_type == "on_boot":
        return None

    if sched.schedule_type == "interval":
        return now + max(5, sched.interval_seconds)

    if sched.schedule_type == "at_time":
        if sched.time_mode == "daily":
            parts = sched.daily_time.strip().split(":")
            try:
                hh = int(parts[0])
                mm = int(parts[1]) if len(parts) > 1 else 0
                ss = int(parts[2]) if len(parts) > 2 else 0
                candidate = dt_now.replace(hour=hh, minute=mm, second=ss, microsecond=0)
                if candidate.timestamp() <= now + 0.5:
                    candidate += timedelta(days=1)
                return candidate.timestamp()
            except Exception:
                return None
        elif sched.time_mode == "once":
            raw = sched.once_at.strip().replace("T", " ")
            if not raw:
                return None
            for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M"):
                try:
                    target = datetime.strptime(raw, fmt)
                    if target.timestamp() > now:
                        return target.timestamp()
                    return None
                except ValueError:
                    continue
    return None


class ServiceRuntime:
    """Holds runtime state, ConPTY, WinJobObject, terminal subscribers, and metrics history."""

    def __init__(
        self,
        config: ServiceConfig,
        loop: asyncio.AbstractEventLoop,
        on_state_change: Callable[[], None],
        on_terminal_hook: Optional[Callable[[str, str], None]] = None,
        on_status_hook: Optional[Callable[[str, str], None]] = None,
    ) -> None:
        self.config = config
        self._loop = loop
        self._on_state_change = on_state_change
        self._on_terminal_hook = on_terminal_hook
        self._on_status_hook = on_status_hook

        self.op_lock = asyncio.Lock()
        self.status: ServiceStatus = "stopped"
        self.keep_alive_armed: bool = False
        self.pending_keep_alive_at: Optional[float] = None
        self.next_schedule_at: Optional[float] = None

        self.pty: Optional[winpty.PTY] = None
        self.job: Optional[WinJobObject] = None
        self.root_pid: Optional[int] = None
        self.started_at: Optional[float] = None
        self.last_stopped_at: Optional[float] = None
        self.restart_count: int = 0
        self.run_count: int = 0
        self.total_duration_sec: float = 0.0
        self.completed_runs: int = 0

        self.cols: int = 120
        self.rows: int = 32
        self._generation: int = 0
        self._reader_thread: Optional[threading.Thread] = None

        self.buffer = TerminalRingBuffer()
        self.subscribers: Set[asyncio.Queue[str]] = set()

        # Latest cached process snapshot & metrics
        self.active_processes: List[ProcessBrief] = []
        self.listening_ports: List[int] = []
        self.latest_metrics = MetricsPoint(ts=time.time())
        self.metrics_history: Deque[MetricsPoint] = deque(maxlen=HISTORY_RAW_MAX_POINTS)
        self.metrics_1m_history: Deque[MetricsPoint] = deque(maxlen=HISTORY_1M_MAX_POINTS)
        self._cur_1m_bucket: Optional[int] = None
        self._cur_1m_samples: List[MetricsPoint] = []

        self.refresh_schedule_timer()

    def record_metrics_point(self, point: MetricsPoint) -> None:
        self.latest_metrics = point
        self.metrics_history.append(point)

        bucket = int(point.ts // 60)
        if self._cur_1m_bucket is None:
            self._cur_1m_bucket = bucket
            self._cur_1m_samples = [point]
            return

        if bucket == self._cur_1m_bucket:
            self._cur_1m_samples.append(point)
        else:
            # Flush completed 1-minute bucket
            if self._cur_1m_samples:
                n = len(self._cur_1m_samples)
                agg = MetricsPoint(
                    ts=float(self._cur_1m_bucket * 60),
                    cpu_percent=round(sum(p.cpu_percent for p in self._cur_1m_samples) / n, 1),
                    memory_mb=round(sum(p.memory_mb for p in self._cur_1m_samples) / n, 1),
                    disk_read_mb_s=round(sum(p.disk_read_mb_s for p in self._cur_1m_samples) / n, 2),
                    disk_write_mb_s=round(sum(p.disk_write_mb_s for p in self._cur_1m_samples) / n, 2),
                    process_count=max(p.process_count for p in self._cur_1m_samples),
                )
                self.metrics_1m_history.append(agg)
            self._cur_1m_bucket = bucket
            self._cur_1m_samples = [point]

    def get_points_for_range(self, range_key: str) -> List[MetricsPoint]:
        if range_key == "3m":
            return list(self.metrics_history)[-90:]
        if range_key == "10m":
            return list(self.metrics_history)[-300:]

        # Build 1m series including current in-progress minute
        pts_1m = list(self.metrics_1m_history)
        if self._cur_1m_samples and self._cur_1m_bucket is not None:
            n = len(self._cur_1m_samples)
            pts_1m.append(
                MetricsPoint(
                    ts=float(self._cur_1m_bucket * 60),
                    cpu_percent=round(sum(p.cpu_percent for p in self._cur_1m_samples) / n, 1),
                    memory_mb=round(sum(p.memory_mb for p in self._cur_1m_samples) / n, 1),
                    disk_read_mb_s=round(sum(p.disk_read_mb_s for p in self._cur_1m_samples) / n, 2),
                    disk_write_mb_s=round(sum(p.disk_write_mb_s for p in self._cur_1m_samples) / n, 2),
                    process_count=max(p.process_count for p in self._cur_1m_samples),
                )
            )

        if range_key == "1h":
            return pts_1m[-60:]

        # "24h": aggregate 1-minute buckets into 5-minute buckets (up to 288 points)
        buckets_5m: Dict[int, List[MetricsPoint]] = {}
        for p in pts_1m:
            b5 = int(p.ts // 300)
            buckets_5m.setdefault(b5, []).append(p)
        result: List[MetricsPoint] = []
        for b5 in sorted(buckets_5m.keys())[-288:]:
            group = buckets_5m[b5]
            n = len(group)
            result.append(
                MetricsPoint(
                    ts=float(b5 * 300),
                    cpu_percent=round(sum(p.cpu_percent for p in group) / n, 1),
                    memory_mb=round(sum(p.memory_mb for p in group) / n, 1),
                    disk_read_mb_s=round(sum(p.disk_read_mb_s for p in group) / n, 2),
                    disk_write_mb_s=round(sum(p.disk_write_mb_s for p in group) / n, 2),
                    process_count=max(p.process_count for p in group),
                )
            )
        return result

    def refresh_schedule_timer(self) -> None:
        if self.config.start_mode == "scheduled":
            self.next_schedule_at = compute_next_schedule_ts(self.config.schedule)
        else:
            self.next_schedule_at = None

    def emit_terminal_data(self, text: str) -> None:
        if not text:
            return
        self.buffer.append(text)
        if self._on_terminal_hook is not None:
            try:
                self._on_terminal_hook(self.config.id, text)
            except Exception:
                pass
        if not self.subscribers:
            return

        def _dispatch() -> None:
            dead_queues: List[asyncio.Queue[str]] = []
            for q in list(self.subscribers):
                try:
                    if q.full():
                        try:
                            q.get_nowait()
                        except asyncio.QueueEmpty:
                            pass
                    q.put_nowait(text)
                except Exception:
                    dead_queues.append(q)
            for q in dead_queues:
                self.subscribers.discard(q)

        self._loop.call_soon_threadsafe(_dispatch)

    def write_input(self, data: str) -> bool:
        pty = self.pty
        if pty is None or self.status not in ("running", "starting"):
            return False
        try:
            pty.write(data)
            return True
        except Exception:
            return False

    def resize_terminal(self, cols: int, rows: int) -> None:
        cols = max(20, min(500, int(cols)))
        rows = max(5, min(200, int(rows)))
        self.cols = cols
        self.rows = rows
        pty = self.pty
        if pty is not None:
            try:
                pty.set_size(cols, rows)
            except Exception:
                pass

    def check_alive_raw(self) -> List[psutil.Process]:
        """Return currently alive non-conhost processes belonging to this service."""
        job = self.job
        if job is not None and job.is_open:
            procs = job.get_active_processes(exclude_SystemConhost=True)
            if procs:
                return procs
        pty = self.pty
        if pty is not None:
            try:
                if pty.isalive() and pty.pid:
                    p = psutil.Process(pty.pid)
                    if p.is_running() and p.status() != psutil.STATUS_ZOMBIE:
                        return [p]
            except Exception:
                pass
        return []

    async def start(self, reason: str = "手动启动", count_as_restart: bool = False) -> bool:
        async with self.op_lock:
            return await self._start_unlocked(reason=reason, count_as_restart=count_as_restart)

    async def _start_unlocked(self, reason: str = "启动", count_as_restart: bool = False) -> bool:
        alive = await asyncio.to_thread(self.check_alive_raw)
        if alive:
            self.status = "running"
            if self.config.start_mode == "keep_alive":
                self.keep_alive_armed = True
                self.pending_keep_alive_at = None
            return True

        # Clean up any leftover handles from previous run
        await asyncio.to_thread(self._cleanup_handles_sync)

        bat_path = self.config.bat_path.strip().strip('"')
        working_dir = self.config.working_dir.strip().strip('"')
        extra_args = self.config.args.strip()

        # Automatically resolve .lnk if someone entered a .lnk path directly
        if bat_path.lower().endswith(".lnk") and os.path.exists(bat_path):
            resolved = await asyncio.to_thread(resolve_lnk_batch, [bat_path])
            info = resolved.get(bat_path) or {}
            if info.get("target"):
                bat_path = info["target"]
            if not working_dir and info.get("cwd"):
                working_dir = info["cwd"]
            if not extra_args and info.get("args"):
                extra_args = info["args"]

        resolved_exec = bat_path
        if not os.path.isfile(resolved_exec):
            which_hit = shutil.which(bat_path)
            if which_hit:
                resolved_exec = which_hit
            else:
                self.emit_terminal_data(
                    _sys_banner(f"启动失败：找不到可执行文件或命令 {bat_path}", "31")
                )
                self.status = "stopped"
                self._on_state_change()
                return False

        if not working_dir or not os.path.isdir(working_dir):
            if os.path.isabs(resolved_exec) and os.path.isfile(resolved_exec):
                working_dir = os.path.dirname(os.path.abspath(resolved_exec))
            else:
                working_dir = os.getcwd()

        bat_path = resolved_exec

        self.status = "starting"
        if self.config.start_mode == "keep_alive":
            self.keep_alive_armed = True
            self.pending_keep_alive_at = None
        if count_as_restart:
            self.restart_count += 1
        self._on_state_change()

        self.emit_terminal_data(
            _sys_banner(f"{reason} · {self.config.name} ({bat_path})", "36")
        )

        try:
            job, pty, pid = await asyncio.to_thread(
                self._spawn_pty_and_job_sync,
                bat_path,
                working_dir,
                extra_args,
                self.cols,
                self.rows,
            )
        except Exception as exc:
            self.emit_terminal_data(_sys_banner(f"启动异常: {exc}", "31"))
            self.status = "stopped"
            self._on_state_change()
            return False

        self.job = job
        self.pty = pty
        self.root_pid = pid
        self.started_at = time.time()
        self.run_count += 1
        self.status = "running"
        self._generation += 1
        gen = self._generation

        reader = threading.Thread(
            target=self._pty_reader_loop,
            args=(pty, gen),
            name=f"pty-reader-{self.config.id}-{gen}",
            daemon=True,
        )
        self._reader_thread = reader
        reader.start()

        # Refresh immediate process snapshot
        procs = await asyncio.to_thread(self.check_alive_raw)
        self.active_processes = self._build_process_briefs(procs)
        self._on_state_change()
        return True

    @staticmethod
    def _spawn_pty_and_job_sync(
        bat_path: str,
        working_dir: str,
        extra_args: str,
        cols: int,
        rows: int,
    ) -> Tuple[WinJobObject, winpty.PTY, Optional[int]]:
        job = WinJobObject()
        try:
            pty = winpty.PTY(cols, rows)
            comspec = os.environ.get("COMSPEC", r"C:\Windows\System32\cmd.exe")
            needs_chcp = _detect_utf8_bat_needs_chcp(bat_path)
            prefix = "chcp 65001 >nul & " if needs_chcp else ""
            if extra_args:
                cmdline = f' /s /c "{prefix}call "{bat_path}" {extra_args}"'
            else:
                cmdline = f' /s /c "{prefix}call "{bat_path}""'

            env_block = build_clean_child_env()
            pty.spawn(comspec, cmdline=cmdline, cwd=working_dir, env=env_block)
            pid = pty.pid
            if pid:
                job.assign_process_tree(pid)
            return job, pty, pid
        except Exception:
            job.close()
            raise

    def _pty_reader_loop(self, pty: winpty.PTY, gen: int) -> None:
        """Dedicated background thread blocking on ConPTY output until EOF."""
        while True:
            try:
                chunk = pty.read(blocking=True)
                if chunk:
                    cleaned = _strip_conpty_blank_wipe(chunk)
                    if cleaned:
                        self.emit_terminal_data(cleaned)
                else:
                    if pty.iseof() or not pty.isalive():
                        break
                    time.sleep(0.02)
            except Exception:
                break

        # Drain any trailing non-blocking bytes
        try:
            tail = pty.read(blocking=False)
            if tail:
                self.emit_terminal_data(tail)
        except Exception:
            pass

    async def stop(self, reason: str = "手动结束", disarm_keep_alive: bool = True) -> None:
        async with self.op_lock:
            if disarm_keep_alive:
                self.keep_alive_armed = False
                self.pending_keep_alive_at = None
            await self._stop_unlocked(reason=reason)

    async def _stop_unlocked(self, reason: str = "结束") -> None:
        was_active = bool(await asyncio.to_thread(self.check_alive_raw)) or self.status in (
            "running",
            "starting",
            "restarting",
        )
        if not was_active and self.job is None and self.pty is None:
            self.status = "stopped"
            self._on_state_change()
            return

        self.status = "stopping"
        self._on_state_change()

        await asyncio.to_thread(self._kill_all_and_wait_sync)

        if self.started_at:
            self.total_duration_sec += max(0.0, time.time() - self.started_at)
            self.completed_runs += 1
        self.status = "stopped"
        self.root_pid = None
        self.started_at = None
        self.last_stopped_at = time.time()
        self.active_processes = []
        self.latest_metrics = MetricsPoint(ts=time.time())
        self.emit_terminal_data(_sys_banner(f"{reason} · 所有关联子进程已清理完毕", "33"))
        self._on_state_change()

    def _kill_all_and_wait_sync(self) -> None:
        # 1. Kill non-exempt processes in the Windows Job Object and wait until they exit
        exempt_pids: List[int] = []
        if self.job is not None:
            try:
                exempt_pids = self.job.terminate_and_wait(
                    timeout=8.0,
                    exempt_paths=self.config.exempt_paths,
                )
            except Exception:
                pass

        # 2. Also ensure root ConPTY pid is dead if not exempt
        if self.pty is not None:
            try:
                pid = self.pty.pid
                if pid and pid not in exempt_pids and psutil.pid_exists(pid):
                    psutil.Process(pid).kill()
            except Exception:
                pass
            try:
                self.pty.cancel_io()
            except Exception:
                pass

        # 3. Wait briefly for reader thread to flush final output
        reader = self._reader_thread
        if reader is not None and reader.is_alive():
            reader.join(timeout=0.35)

        self._cleanup_handles_sync()

    def _cleanup_handles_sync(self) -> None:
        if self.job is not None:
            try:
                self.job.close()
            except Exception:
                pass
            self.job = None
        self.pty = None
        self._reader_thread = None

    async def restart(self, reason: str = "手动重启") -> bool:
        """Strictly kill ALL processes spawned by this service first, verify zero alive,
        and then launch a fresh instance of the batch script.
        """
        async with self.op_lock:
            self.status = "restarting"
            if self.config.start_mode == "keep_alive":
                self.keep_alive_armed = True
                self.pending_keep_alive_at = None
            self._on_state_change()

            self.emit_terminal_data(
                _sys_banner(f"{reason} · 正在终止全部子进程树...", "35")
            )
            await asyncio.to_thread(self._kill_all_and_wait_sync)
            self.active_processes = []
            self.last_stopped_at = time.time()

            # Small settle pause so OS releases bound TCP ports cleanly
            await asyncio.sleep(0.15)
            return await self._start_unlocked(reason=f"{reason}完成，重新启动", count_as_restart=True)

    @staticmethod
    def _safe_brief(p: psutil.Process) -> ProcessBrief:
        try:
            cmd = " ".join(p.cmdline() or [])
            if len(cmd) > 240:
                cmd = cmd[:237] + "..."
            exe = ""
            try:
                exe = p.exe()
            except Exception:
                pass
            return ProcessBrief(
                pid=p.pid,
                name=p.name(),
                ppid=p.ppid(),
                cmdline=cmd,
                exe_path=exe,
            )
        except Exception:
            return ProcessBrief(pid=p.pid, name="process", ppid=None, cmdline="", exe_path="")

    @staticmethod
    def _matches_bypass_rule(b: ProcessBrief, rules: List[str]) -> bool:
        if not rules:
            return False
        norm_cmd = " ".join((b.cmdline or "").strip().lower().split())
        norm_exe = (
            os.path.normcase(os.path.normpath(b.exe_path)) if b.exe_path else ""
        )
        for raw in rules:
            r = raw.strip()
            if not r:
                continue
            r_cmd = " ".join(r.strip('"').lower().split())
            if norm_cmd and norm_cmd == r_cmd:
                return True
            if norm_exe and os.path.normcase(os.path.normpath(r.strip('"'))) == norm_exe:
                return True
        return False

    def _build_process_briefs(self, procs: List[psutil.Process]) -> List[ProcessBrief]:
        briefs = [self._safe_brief(p) for p in procs]
        pid_set = {b.pid for b in briefs}
        rules = [x.strip() for x in (self.config.exempt_paths or []) if x and x.strip()]
        direct_pids: Set[int] = set()
        for b in briefs:
            if self.root_pid and b.pid == self.root_pid:
                b.kind = "root"
            elif b.ppid and b.ppid in pid_set and b.ppid != b.pid:
                b.kind = "child"
            else:
                b.kind = "detached"
            if rules and self._matches_bypass_rule(b, rules):
                b.exempt = True
                b.bypass_mode = "direct"
                direct_pids.add(b.pid)

        # Propagate inherited Bypass to all descendants of direct Bypass processes
        if direct_pids:
            bypassed = set(direct_pids)
            changed = True
            while changed:
                changed = False
                for b in briefs:
                    if b.pid not in bypassed and b.ppid and b.ppid in bypassed:
                        bypassed.add(b.pid)
                        b.exempt = True
                        b.bypass_mode = "inherited"
                        changed = True
        return briefs

    def to_snapshot(self) -> ServiceRuntimeSnapshot:
        next_run = self.pending_keep_alive_at or self.next_schedule_at
        avg_dur = (
            round(self.total_duration_sec / self.completed_runs, 1)
            if self.completed_runs > 0
            else 0.0
        )
        return ServiceRuntimeSnapshot(
            id=self.config.id,
            config=self.config,
            status=self.status,
            is_alive=(self.status == "running" or len(self.active_processes) > 0),
            keep_alive_active=(
                self.config.start_mode == "keep_alive" and self.keep_alive_armed
            ),
            root_pid=self.root_pid,
            process_count=len(self.active_processes),
            processes=list(self.active_processes),
            listening_ports=list(self.listening_ports),
            started_at=self.started_at,
            last_stopped_at=self.last_stopped_at,
            restart_count=self.restart_count,
            run_count=self.run_count,
            avg_duration_sec=avg_dur,
            next_run_at=next_run,
            metrics=self.latest_metrics,
        )


class ProcessManager:
    """Orchestrates all registered batch services, 0.5s supervisor loop, and 2.0s metrics loop."""

    def __init__(self, store: ServiceStore, automation_engine=None) -> None:
        self.store = store
        self.automation_engine = automation_engine
        self.runtimes: Dict[str, ServiceRuntime] = {}
        self._ordered_ids: List[str] = []
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self._supervisor_task: Optional[asyncio.Task[None]] = None
        self._metrics_task: Optional[asyncio.Task[None]] = None
        self._port_probe_task: Optional[asyncio.Task[None]] = None
        self._port_probe_event: Optional[asyncio.Event] = None

        self._dashboard_subscribers: Set[asyncio.Queue[DashboardPushPayload]] = set()

        # Background HTTP/HTTPS reachability cache for active listening ports (including __self__)
        self.port_proto_map: Dict[str, Optional[str]] = {}
        self._latest_pid_ports: Dict[int, Set[int]] = {}
        self._self_listening_ports: List[int] = [51773, 51774]
        self._last_probed_port_set: Set[int] = set()

        # Cached psutil.Process instances for accurate delta CPU% and Disk IO/s across 2s intervals
        self._proc_cache: Dict[Tuple[int, float], psutil.Process] = {}
        self._io_cache: Dict[Tuple[int, float], Tuple[int, int, float]] = {}

        # System history (300 * 2s = 10 minutes)
        self.system_history: Deque[SystemOverview] = deque(maxlen=HISTORY_RAW_MAX_POINTS)
        self.latest_system = SystemOverview(
            ts=time.time(),
            cpu_percent=0.0,
            memory_percent=0.0,
            memory_used_gb=0.0,
            memory_total_gb=0.0,
            total_services=0,
            running_services=0,
            keep_alive_total=0,
            keep_alive_running=0,
        )

        # Prime psutil system cpu counter
        psutil.cpu_percent(None)

    async def startup(self) -> None:
        self._loop = asyncio.get_running_loop()
        configs = self.store.load_all()
        for cfg in configs:
            rt = ServiceRuntime(
                cfg,
                self._loop,
                self._notify_state_changed,
                on_terminal_hook=self.automation_engine.on_terminal_output if self.automation_engine else None,
                on_status_hook=self.automation_engine.on_status_change if self.automation_engine else None,
            )
            self.runtimes[cfg.id] = rt
            self._ordered_ids.append(cfg.id)

        self._port_probe_event = asyncio.Event()
        self._supervisor_task = asyncio.create_task(self._supervisor_loop())
        self._metrics_task = asyncio.create_task(self._metrics_loop())
        self._port_probe_task = asyncio.create_task(self._port_probe_loop())

        # Trigger scheduled services configured to run on dashboard startup
        asyncio.create_task(self._run_boot_schedules())

    def save_restore_running_list(self) -> List[str]:
        """Persist currently running service IDs so the next daemon startup can auto-restore them."""
        running_ids = [
            rt.config.id
            for rt in self.get_ordered_runtimes()
            if rt.status == "running" or len(rt.active_processes) > 0
        ]
        restore_file = self.store.data_file.parent / "restore_running.json"
        import json
        restore_file.write_text(
            json.dumps({"service_ids": running_ids}, ensure_ascii=False),
            encoding="utf-8",
        )
        return running_ids

    async def _run_boot_schedules(self) -> None:
        await asyncio.sleep(0.4)
        restore_file = self.store.data_file.parent / "restore_running.json"
        restore_ids: Set[str] = set()
        if restore_file.exists():
            try:
                import json
                data = json.loads(restore_file.read_text(encoding="utf-8"))
                restore_ids = set(data.get("service_ids", []))
            except Exception:
                pass
            try:
                restore_file.unlink()
            except Exception:
                pass

        tasks = []
        for sid in list(self._ordered_ids):
            rt = self.runtimes.get(sid)
            if not rt:
                continue
            if sid in restore_ids:
                tasks.append(rt.start(reason="守护重启 · 自动恢复运行"))
                continue
            sched = rt.config.schedule
            if sched.run_on_boot_too or (
                rt.config.start_mode == "scheduled" and sched.schedule_type == "on_boot"
            ):
                tasks.append(rt.start(reason="看板初始启动 · 自动拉起"))
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)

    async def shutdown(self) -> None:
        for task in (self._supervisor_task, self._metrics_task, self._port_probe_task):
            if task:
                task.cancel()
        # Cleanly stop all managed processes on backend shutdown
        stops = [
            rt.stop(reason="看板服务关闭", disarm_keep_alive=True)
            for rt in self.runtimes.values()
        ]
        if stops:
            await asyncio.gather(*stops, return_exceptions=True)

    def get_ordered_runtimes(self) -> List[ServiceRuntime]:
        return [self.runtimes[sid] for sid in self._ordered_ids if sid in self.runtimes]

    def _persist_configs(self) -> None:
        configs = []
        for idx, sid in enumerate(self._ordered_ids):
            rt = self.runtimes.get(sid)
            if rt:
                rt.config.sort_order = idx
                configs.append(rt.config)
        self.store.save_all(configs)

    # ── CRUD & Reordering ─────────────────────────────────────────────────

    def add_service(self, payload: ServiceCreateUpdate) -> ServiceRuntime:
        assert self._loop is not None
        bat_path = payload.bat_path.strip().strip('"')
        working_dir = payload.working_dir.strip().strip('"')
        args = payload.args.strip()

        if bat_path.lower().endswith(".lnk") and os.path.exists(bat_path):
            resolved = resolve_lnk_batch([bat_path]).get(bat_path) or {}
            if resolved.get("target"):
                bat_path = resolved["target"]
            if not working_dir and resolved.get("cwd"):
                working_dir = resolved["cwd"]
            if not args and resolved.get("args"):
                args = resolved["args"]

        if not working_dir and bat_path:
            working_dir = os.path.dirname(os.path.abspath(bat_path))

        cfg = ServiceConfig(
            name=payload.name.strip() or Path(bat_path).stem,
            bat_path=bat_path,
            working_dir=working_dir,
            args=args,
            start_mode=payload.start_mode,
            keep_alive_delay_sec=payload.keep_alive_delay_sec,
            schedule=payload.schedule,
            hide_child_consoles=payload.hide_child_consoles,
            exempt_paths=[p.strip().strip('"') for p in payload.exempt_paths if p.strip()],
            sort_order=len(self._ordered_ids),
            notes=payload.notes.strip(),
        )
        rt = ServiceRuntime(
            cfg,
            self._loop,
            self._notify_state_changed,
            on_terminal_hook=self.automation_engine.on_terminal_output if self.automation_engine else None,
            on_status_hook=self.automation_engine.on_status_change if self.automation_engine else None,
        )
        self.runtimes[cfg.id] = rt
        self._ordered_ids.append(cfg.id)
        self._persist_configs()
        self._notify_state_changed()
        return rt

    def update_service(self, service_id: str, payload: ServiceCreateUpdate) -> ServiceRuntime:
        rt = self.runtimes.get(service_id)
        if not rt:
            raise KeyError(service_id)

        bat_path = payload.bat_path.strip().strip('"')
        working_dir = payload.working_dir.strip().strip('"')
        args = payload.args.strip()

        if bat_path.lower().endswith(".lnk") and os.path.exists(bat_path):
            resolved = resolve_lnk_batch([bat_path]).get(bat_path) or {}
            if resolved.get("target"):
                bat_path = resolved["target"]
            if not working_dir and resolved.get("cwd"):
                working_dir = resolved["cwd"]
            if not args and resolved.get("args"):
                args = resolved["args"]

        if not working_dir and bat_path:
            working_dir = os.path.dirname(os.path.abspath(bat_path))

        old_mode = rt.config.start_mode
        rt.config.name = payload.name.strip() or Path(bat_path).stem
        rt.config.bat_path = bat_path
        rt.config.working_dir = working_dir
        rt.config.args = args
        rt.config.start_mode = payload.start_mode
        rt.config.keep_alive_delay_sec = payload.keep_alive_delay_sec
        rt.config.schedule = payload.schedule
        rt.config.hide_child_consoles = payload.hide_child_consoles
        rt.config.exempt_paths = [p.strip().strip('"') for p in payload.exempt_paths if p.strip()]
        rt.config.notes = payload.notes.strip()

        if payload.start_mode != "keep_alive":
            rt.keep_alive_armed = False
            rt.pending_keep_alive_at = None
        elif old_mode != "keep_alive" and rt.status == "running":
            rt.keep_alive_armed = True

        rt.refresh_schedule_timer()
        self._persist_configs()
        self._notify_state_changed()
        return rt

    def set_exempt_path(self, service_id: str, exe_path: str, exempt: bool) -> ServiceRuntime:
        rt = self.runtimes.get(service_id)
        if not rt:
            raise KeyError(service_id)
        cleaned = exe_path.strip()
        if not cleaned:
            return rt
        norm_target = " ".join(cleaned.strip('"').lower().split())
        existing = list(rt.config.exempt_paths or [])
        filtered = [
            x for x in existing if " ".join(x.strip().strip('"').lower().split()) != norm_target
        ]
        if exempt:
            filtered.append(cleaned)
        rt.config.exempt_paths = filtered
        # Refresh exempt flags (including inherited children) on current active_processes immediately
        rt.active_processes = rt._build_process_briefs(
            [psutil.Process(b.pid) for b in rt.active_processes if psutil.pid_exists(b.pid)]
        )
        self._persist_configs()
        self._notify_state_changed()
        return rt

    async def delete_service(self, service_id: str) -> None:
        rt = self.runtimes.get(service_id)
        if not rt:
            raise KeyError(service_id)
        await rt.stop(reason="服务已从看板移除", disarm_keep_alive=True)
        self.runtimes.pop(service_id, None)
        self._ordered_ids = [sid for sid in self._ordered_ids if sid != service_id]
        self._persist_configs()
        self._notify_state_changed()

    def reorder_services(self, ordered_ids: List[str]) -> None:
        seen: Set[str] = set()
        new_order: List[str] = []
        for sid in ordered_ids:
            if sid in self.runtimes and sid not in seen:
                new_order.append(sid)
                seen.add(sid)
        for sid in self._ordered_ids:
            if sid in self.runtimes and sid not in seen:
                new_order.append(sid)
                seen.add(sid)
        self._ordered_ids = new_order
        self._persist_configs()
        self._notify_state_changed()

    # ── Global Keep-Alive Batch Actions ───────────────────────────────────

    async def start_missing_keep_alive(self) -> Dict[str, int]:
        """Start all 'keep_alive' services that are not currently running or busy transitioning."""
        targets: List[ServiceRuntime] = []
        already_running = 0
        for rt in self.get_ordered_runtimes():
            if rt.config.start_mode == "keep_alive":
                # Do not interfere with services currently starting/stopping/restarting
                if rt.op_lock.locked() or rt.status in ("starting", "stopping", "restarting"):
                    already_running += 1
                    continue
                rt.keep_alive_armed = True
                alive = await asyncio.to_thread(rt.check_alive_raw)
                if alive or rt.status == "running":
                    already_running += 1
                else:
                    targets.append(rt)

        started_count = 0
        for rt in targets:
            try:
                ok = await asyncio.wait_for(
                    rt.start(reason="全局操作 · 启动维持"),
                    timeout=10.0,
                )
                if ok:
                    started_count += 1
            except asyncio.TimeoutError:
                print(f"[KeepAlive] 启动超时 (>10s)，跳过并接力下一个: {rt.config.name}")
                rt.emit_terminal_data(_sys_banner("启动维持超时 (>10s)，已自动接力下一个服务", "33"))
            except Exception as exc:
                print(f"[KeepAlive] 启动异常 ({rt.config.name}): {exc}")

        self._notify_state_changed()
        return {"started": started_count, "already_running": already_running}

    async def restart_all_keep_alive(self) -> Dict[str, int]:
        """Restart ALL 'keep_alive' services (kill existing tree & start; start stopped ones too)."""
        to_restart: List[ServiceRuntime] = []
        to_start: List[ServiceRuntime] = []
        for rt in self.get_ordered_runtimes():
            if rt.config.start_mode == "keep_alive":
                # Skip services that are already mid-transition (starting/stopping/restarting)
                if rt.op_lock.locked() or rt.status in ("starting", "stopping", "restarting"):
                    continue
                rt.keep_alive_armed = True
                alive = await asyncio.to_thread(rt.check_alive_raw)
                if alive or rt.status == "running":
                    to_restart.append(rt)
                else:
                    to_start.append(rt)

        coros = [
            *(rt.restart(reason="全局操作 · 重启维持") for rt in to_restart),
            *(rt.start(reason="全局操作 · 重启维持(补启)") for rt in to_start),
        ]
        if coros:
            await asyncio.gather(*coros, return_exceptions=True)
        self._notify_state_changed()
        return {"restarted": len(to_restart), "started": len(to_start)}

    # ── 0.5s Supervisor Loop (Liveness, Child Console Hiding, Keep-Alive, Schedule) ──

    async def _supervisor_loop(self) -> None:
        while True:
            try:
                await asyncio.sleep(0.5)
                await self._supervisor_tick()
            except asyncio.CancelledError:
                break
            except Exception as exc:
                print(f"[Supervisor] Error: {exc}")

    async def _supervisor_tick(self) -> None:
        now = time.time()
        pids_to_hide_console: Set[int] = set()
        state_dirty = False

        for rt in self.get_ordered_runtimes():
            # Skip inspection while an explicit start/stop/restart operation is mid-flight
            if rt.op_lock.locked():
                continue

            alive_procs = await asyncio.to_thread(rt.check_alive_raw)

            # Collect child console PIDs to hide if enabled
            if alive_procs and rt.config.hide_child_consoles and rt.job is not None:
                raw_pids = await asyncio.to_thread(rt.job.get_raw_pids)
                pids_to_hide_console.update(raw_pids)

            briefs = rt._build_process_briefs(alive_procs)
            if len(briefs) != len(rt.active_processes):
                rt.active_processes = briefs
                state_dirty = True
            else:
                rt.active_processes = briefs

            if rt.status == "running" and not alive_procs:
                # All processes in this service have exited!
                if rt.started_at:
                    rt.total_duration_sec += max(0.0, now - rt.started_at)
                    rt.completed_runs += 1
                rt.status = "stopped"
                if self.automation_engine:
                    self.automation_engine.on_status_change(rt.config.id, "stopped")
                rt.root_pid = None
                rt.started_at = None
                rt.last_stopped_at = now
                rt.latest_metrics = MetricsPoint(ts=now)
                await asyncio.to_thread(rt._cleanup_handles_sync)
                rt.emit_terminal_data(_sys_banner("服务所有关联进程已退出", "90"))

                if rt.config.start_mode == "keep_alive" and rt.keep_alive_armed:
                    delay = max(1, rt.config.keep_alive_delay_sec)
                    rt.pending_keep_alive_at = now + delay
                    rt.emit_terminal_data(
                        _sys_banner(f"维持守护：{delay} 秒后将自动重新拉起...", "33")
                    )
                state_dirty = True

            elif rt.status == "stopped" and alive_procs:
                rt.status = "running"
                if self.automation_engine:
                    self.automation_engine.on_status_change(rt.config.id, "running")
                state_dirty = True

            # Check pending keep-alive auto-restart
            if (
                rt.config.start_mode == "keep_alive"
                and rt.keep_alive_armed
                and rt.status == "stopped"
                and rt.pending_keep_alive_at is not None
                and now >= rt.pending_keep_alive_at
            ):
                rt.pending_keep_alive_at = None
                asyncio.create_task(
                    rt.start(reason="维持守护 · 自动重拉", count_as_restart=True)
                )

            # Check scheduled trigger
            if (
                rt.config.start_mode == "scheduled"
                and rt.next_schedule_at is not None
                and now >= rt.next_schedule_at
            ):
                sched = rt.config.schedule
                rt.next_schedule_at = compute_next_schedule_ts(sched, now_ts=now + 1.0)
                if rt.status == "running" or alive_procs:
                    if sched.conflict_policy == "restart":
                        asyncio.create_task(rt.restart(reason="计划任务 · 到达设定时间重启"))
                    else:
                        rt.emit_terminal_data(
                            _sys_banner("计划时间到达：服务已在运行，按策略跳过本次启动", "90")
                        )
                else:
                    asyncio.create_task(
                        rt.start(reason="计划任务 · 到达设定时间启动", count_as_restart=True)
                    )
                state_dirty = True

        if pids_to_hide_console:
            await asyncio.to_thread(hide_console_windows_for_pids, pids_to_hide_console)

        if state_dirty:
            self._notify_state_changed()

    # ── 2.0s Performance Sampling Loop ────────────────────────────────────

    async def _metrics_loop(self) -> None:
        while True:
            loop_start = time.monotonic()
            try:
                payload = await asyncio.to_thread(self._sample_all_metrics_sync)
                self._broadcast_dashboard(payload)
            except asyncio.CancelledError:
                break
            except Exception as exc:
                print(f"[Metrics] Error: {exc}")

            elapsed = time.monotonic() - loop_start
            await asyncio.sleep(max(0.2, 2.0 - elapsed))

    def _sample_all_metrics_sync(self) -> DashboardPushPayload:
        now = time.time()
        seen_keys: Set[Tuple[int, float]] = set()

        runtimes = self.get_ordered_runtimes()
        running_count = 0
        ka_total = 0
        ka_running = 0

        # Collect all TCP listening ports mapped by PID once per 2s tick
        pid_ports: Dict[int, Set[int]] = {}
        try:
            for conn in psutil.net_connections(kind="inet"):
                if conn.status == psutil.CONN_LISTEN and conn.pid and conn.laddr:
                    pid_ports.setdefault(conn.pid, set()).add(conn.laddr.port)
        except Exception:
            pass

        for rt in runtimes:
            if rt.config.start_mode == "keep_alive":
                ka_total += 1

            job = rt.job
            procs: List[psutil.Process] = []
            if job is not None and job.is_open:
                procs = job.get_active_processes(exclude_SystemConhost=False)
            elif rt.pty is not None:
                try:
                    if rt.pty.isalive() and rt.pty.pid:
                        procs = [psutil.Process(rt.pty.pid)]
                except Exception:
                    procs = []

            app_procs = [
                p
                for p in procs
                if self._safe_proc_name_lower(p) not in ("conhost.exe", "openconsole.exe")
            ]

            if not app_procs:
                point = MetricsPoint(
                    ts=now,
                    cpu_percent=0.0,
                    memory_mb=0.0,
                    disk_read_mb_s=0.0,
                    disk_write_mb_s=0.0,
                    process_count=0,
                )
                rt.listening_ports = []
                rt.record_metrics_point(point)
                continue

            running_count += 1
            if rt.config.start_mode == "keep_alive":
                ka_running += 1

            total_cpu_raw = 0.0
            total_rss = 0
            total_read_bps = 0.0
            total_write_bps = 0.0

            briefs = rt._build_process_briefs(app_procs)
            bypassed_pids = {b.pid for b in briefs if b.exempt}
            measured_app_count = sum(1 for b in briefs if not b.exempt)

            for p in procs:
                if p.pid in bypassed_pids:
                    continue
                try:
                    ctime = p.create_time()
                    key = (p.pid, ctime)
                    seen_keys.add(key)

                    cached = self._proc_cache.get(key)
                    if cached is None:
                        self._proc_cache[key] = p
                        # First time seeing this process: prime cpu_percent and estimate initial burst
                        p.cpu_percent(None)
                        age = max(0.2, now - ctime)
                        if age <= 3.0:
                            ct = p.cpu_times()
                            total_cpu_raw += ((ct.user + ct.system) / age) * 100.0
                    else:
                        total_cpu_raw += cached.cpu_percent(None)

                    total_rss += p.memory_info().rss

                    try:
                        io = p.io_counters()
                        prev = self._io_cache.get(key)
                        if prev is not None:
                            prev_r, prev_w, prev_ts = prev
                            dt = max(0.2, now - prev_ts)
                            total_read_bps += max(0, io.read_bytes - prev_r) / dt
                            total_write_bps += max(0, io.write_bytes - prev_w) / dt
                        else:
                            age = max(0.5, min(2.0, now - ctime))
                            if now - ctime <= 2.5:
                                total_read_bps += io.read_bytes / age
                                total_write_bps += io.write_bytes / age
                        self._io_cache[key] = (io.read_bytes, io.write_bytes, now)
                    except (psutil.AccessDenied, AttributeError):
                        pass
                except (psutil.NoSuchProcess, psutil.AccessDenied):
                    continue

            cpu_norm = round(min(100.0, max(0.0, total_cpu_raw / LOGICAL_CPUS)), 1)
            mem_mb = round(total_rss / (1024.0 * 1024.0), 1)
            read_mb_s = round(total_read_bps / (1024.0 * 1024.0), 2)
            write_mb_s = round(total_write_bps / (1024.0 * 1024.0), 2)

            point = MetricsPoint(
                ts=now,
                cpu_percent=cpu_norm,
                memory_mb=mem_mb,
                disk_read_mb_s=read_mb_s,
                disk_write_mb_s=write_mb_s,
                process_count=measured_app_count,
            )
            rt.record_metrics_point(point)
            rt.active_processes = briefs
            svc_ports: Set[int] = set()
            for p in app_procs:
                if p.pid in bypassed_pids:
                    continue
                svc_ports.update(pid_ports.get(p.pid, ()))
            rt.listening_ports = sorted(svc_ports)

        # Garbage-collect dead PID caches
        for dead_key in set(self._proc_cache.keys()) - seen_keys:
            self._proc_cache.pop(dead_key, None)
            self._io_cache.pop(dead_key, None)

        vm = psutil.virtual_memory()
        sys_overview = SystemOverview(
            ts=now,
            cpu_percent=round(psutil.cpu_percent(None), 1),
            memory_percent=round(vm.percent, 1),
            memory_used_gb=round(vm.used / (1024.0**3), 2),
            memory_total_gb=round(vm.total / (1024.0**3), 2),
            total_services=len(runtimes) + 1,
            running_services=running_count + 1,
            keep_alive_total=ka_total + 1,
            keep_alive_running=ka_running + 1,
        )
        self.latest_system = sys_overview
        self.system_history.append(sys_overview)

        self._latest_pid_ports = pid_ports
        self_snap = self._build_self_snapshot(now, pid_ports)

        active_ports = self._collect_active_ports()
        if active_ports != self._last_probed_port_set:
            self._last_probed_port_set = set(active_ports)
            if self._loop and self._port_probe_event is not None:
                self._loop.call_soon_threadsafe(self._port_probe_event.set)

        return DashboardPushPayload(
            type="dashboard_tick",
            system=sys_overview,
            services=[self_snap, *(rt.to_snapshot() for rt in runtimes)],
            port_proto_map=dict(self.port_proto_map),
        )

    @staticmethod
    def _safe_proc_name_lower(p: psutil.Process) -> str:
        try:
            return p.name().lower()
        except Exception:
            return ""

    def _build_self_snapshot(self, now: float, pid_ports: Dict[int, Set[int]]) -> ServiceRuntimeSnapshot:
        """Build a read-only pinned snapshot for Batch Dashboard itself (51773 Gateway + 51774 Daemon)."""
        self_pids: Set[int] = {os.getpid()}
        for port in (51773, 51774):
            for p, ports in pid_ports.items():
                if port in ports:
                    self_pids.add(p)

        procs: List[psutil.Process] = []
        for pid in sorted(self_pids):
            try:
                p = psutil.Process(pid)
                if p.is_running() and p.status() != psutil.STATUS_ZOMBIE:
                    procs.append(p)
            except (psutil.NoSuchProcess, psutil.AccessDenied):
                continue

        total_cpu = 0.0
        total_rss = 0
        ports_set: Set[int] = set()
        briefs: List[ProcessBrief] = []
        for p in procs:
            try:
                total_cpu += p.cpu_percent(None)
                total_rss += p.memory_info().rss
                ports_set.update(pid_ports.get(p.pid, ()))
                briefs.append(ServiceRuntime._safe_brief(p))
            except (psutil.NoSuchProcess, psutil.AccessDenied):
                continue

        sorted_ports = sorted(ports_set)
        if pid_ports:
            self._self_listening_ports = sorted_ports
        elif not sorted_ports and self._self_listening_ports:
            sorted_ports = list(self._self_listening_ports)

        cfg = ServiceConfig(
            id="__self__",
            name="Batch Dashboard",
            bat_path="run_server.py (51773 网关 + 51774 守护)",
            working_dir=str(self.store.data_file.parent.parent),
            start_mode="keep_alive",
            sort_order=-1,
            notes="看板自身 · 内置只读",
        )
        return ServiceRuntimeSnapshot(
            id="__self__",
            config=cfg,
            status="running",
            is_alive=True,
            keep_alive_active=True,
            root_pid=os.getpid(),
            process_count=len(briefs),
            processes=briefs,
            listening_ports=sorted_ports,
            started_at=None,
            last_stopped_at=None,
            restart_count=0,
            next_run_at=None,
            metrics=MetricsPoint(
                ts=now,
                cpu_percent=round(min(100.0, total_cpu / LOGICAL_CPUS), 1),
                memory_mb=round(total_rss / (1024.0 * 1024.0), 1),
                disk_read_mb_s=0.0,
                disk_write_mb_s=0.0,
                process_count=len(briefs),
            ),
        )

    def build_current_payload(self) -> DashboardPushPayload:
        runtimes = self.get_ordered_runtimes()
        running_count = sum(
            1 for rt in runtimes if rt.status == "running" or len(rt.active_processes) > 0
        )
        ka_total = sum(1 for rt in runtimes if rt.config.start_mode == "keep_alive")
        ka_running = sum(
            1
            for rt in runtimes
            if rt.config.start_mode == "keep_alive"
            and (rt.status == "running" or len(rt.active_processes) > 0)
        )
        sys_copy = self.latest_system.model_copy(
            update={
                "total_services": len(runtimes) + 1,
                "running_services": running_count + 1,
                "keep_alive_total": ka_total + 1,
                "keep_alive_running": ka_running + 1,
            }
        )
        self_snap = self._build_self_snapshot(now := time.time(), self._latest_pid_ports)
        return DashboardPushPayload(
            type="state_update",
            system=sys_copy,
            services=[self_snap, *(rt.to_snapshot() for rt in runtimes)],
            port_proto_map=dict(self.port_proto_map),
        )

    # ── Background HTTP/HTTPS Port Reachability Probe Loop ────────────────

    def _collect_active_ports(self) -> Set[int]:
        ports: Set[int] = set(self._self_listening_ports)
        for rt in self.get_ordered_runtimes():
            if rt.status == "running" or len(rt.active_processes) > 0:
                for p in rt.listening_ports:
                    if 1 <= p <= 65535:
                        ports.add(p)
        return ports

    @staticmethod
    async def _probe_single_port(
        client: httpx.AsyncClient, port: int
    ) -> Tuple[int, Optional[str]]:
        for scheme in ("http", "https"):
            for host in ("127.0.0.1", "localhost"):
                try:
                    await client.get(f"{scheme}://{host}:{port}/")
                    return port, scheme
                except Exception:
                    pass
        return port, None

    async def probe_active_ports_now(
        self, extra_ports: Optional[List[int]] = None
    ) -> Dict[str, Optional[str]]:
        target_ports = self._collect_active_ports()
        if extra_ports:
            for p in extra_ports:
                if 1 <= int(p) <= 65535:
                    target_ports.add(int(p))

        if not target_ports:
            if self.port_proto_map:
                self.port_proto_map = {}
                self._notify_state_changed()
            return {}

        sorted_ports = sorted(target_ports)
        async with httpx.AsyncClient(
            timeout=2.0, follow_redirects=False, verify=False, trust_env=False
        ) as client:
            results = await asyncio.gather(
                *(self._probe_single_port(client, p) for p in sorted_ports)
            )

        next_map: Dict[str, Optional[str]] = {
            str(port): proto for port, proto in results
        }
        if next_map != self.port_proto_map:
            self.port_proto_map = next_map
            self._notify_state_changed()
        return dict(self.port_proto_map)

    async def _port_probe_loop(self) -> None:
        # Allow initial metrics tick (~0.3s) to populate PID listening ports first
        await asyncio.sleep(0.35)
        while True:
            try:
                if self._port_probe_event is not None:
                    self._port_probe_event.clear()
                await self.probe_active_ports_now()
            except asyncio.CancelledError:
                break
            except Exception as exc:
                print(f"[PortProbe] Error: {exc}")

            try:
                if self._port_probe_event is not None:
                    await asyncio.wait_for(self._port_probe_event.wait(), timeout=5.0)
                else:
                    await asyncio.sleep(5.0)
            except asyncio.TimeoutError:
                pass
            except asyncio.CancelledError:
                break

    def _notify_state_changed(self) -> None:
        if not self._loop or not self._dashboard_subscribers:
            return
        payload = self.build_current_payload()
        self._broadcast_dashboard(payload)

    def _broadcast_dashboard(self, payload: DashboardPushPayload) -> None:
        if not self._loop or not self._dashboard_subscribers:
            return

        def _send() -> None:
            dead = []
            for q in list(self._dashboard_subscribers):
                try:
                    if q.full():
                        try:
                            q.get_nowait()
                        except asyncio.QueueEmpty:
                            pass
                    q.put_nowait(payload)
                except Exception:
                    dead.append(q)
            for q in dead:
                self._dashboard_subscribers.discard(q)

        self._loop.call_soon_threadsafe(_send)

    def subscribe_dashboard(self) -> asyncio.Queue[DashboardPushPayload]:
        q: asyncio.Queue[DashboardPushPayload] = asyncio.Queue(maxsize=8)
        self._dashboard_subscribers.add(q)
        return q

    def unsubscribe_dashboard(self, q: asyncio.Queue[DashboardPushPayload]) -> None:
        self._dashboard_subscribers.discard(q)

    def get_metrics_history_bundle(self, range_key: str = "3m") -> dict:
        return {
            "range": range_key,
            "system": [pt.model_dump(mode="json") for pt in self.system_history],
            "services": {
                rt.config.id: {
                    "id": rt.config.id,
                    "name": rt.config.name,
                    "status": rt.status,
                    "points": [
                        pt.model_dump(mode="json")
                        for pt in rt.get_points_for_range(range_key)
                    ],
                }
                for rt in self.get_ordered_runtimes()
            },
        }
