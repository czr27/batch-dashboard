"""Pydantic data models for Batch Dashboard."""

from __future__ import annotations

from typing import Dict, List, Literal, Optional
import uuid

from pydantic import BaseModel, Field


StartMode = Literal["manual", "keep_alive", "scheduled"]
ScheduleType = Literal["on_boot", "at_time", "interval"]
TimeMode = Literal["daily", "once"]
ConflictPolicy = Literal["skip", "restart"]
ServiceStatus = Literal["stopped", "starting", "running", "stopping", "restarting"]
PortProtocol = Literal["http", "https"]


class ScheduleConfig(BaseModel):
    schedule_type: ScheduleType = "on_boot"
    # Used when schedule_type == "at_time"
    time_mode: TimeMode = "daily"
    daily_time: str = "08:00"  # "HH:MM" or "HH:MM:SS"
    once_at: str = ""  # "YYYY-MM-DDTHH:MM" or "YYYY-MM-DD HH:MM:SS"
    # Used when schedule_type == "interval"
    interval_seconds: int = Field(default=3600, ge=5)
    # Optional behavior flags
    run_on_boot_too: bool = False
    conflict_policy: ConflictPolicy = "skip"


class ServiceConfig(BaseModel):
    id: str = Field(default_factory=lambda: uuid.uuid4().hex[:12])
    name: str
    bat_path: str
    working_dir: str = ""
    args: str = ""
    start_mode: StartMode = "manual"
    keep_alive_delay_sec: int = Field(default=3, ge=1, le=3600)
    schedule: ScheduleConfig = Field(default_factory=ScheduleConfig)
    hide_child_consoles: bool = True
    exempt_paths: List[str] = Field(default_factory=list)
    sort_order: int = 0
    notes: str = ""


class ServiceCreateUpdate(BaseModel):
    name: str
    bat_path: str
    working_dir: str = ""
    args: str = ""
    start_mode: StartMode = "manual"
    keep_alive_delay_sec: int = Field(default=3, ge=1, le=3600)
    schedule: ScheduleConfig = Field(default_factory=ScheduleConfig)
    hide_child_consoles: bool = True
    exempt_paths: List[str] = Field(default_factory=list)
    notes: str = ""


class ReorderRequest(BaseModel):
    ordered_ids: List[str]


class MetricsPoint(BaseModel):
    ts: float
    cpu_percent: float = 0.0
    memory_mb: float = 0.0
    disk_read_mb_s: float = 0.0
    disk_write_mb_s: float = 0.0
    process_count: int = 0


class ProcessBrief(BaseModel):
    pid: int
    name: str
    ppid: Optional[int] = None
    cmdline: str = ""
    exe_path: str = ""
    kind: Literal["root", "child", "detached"] = "child"
    exempt: bool = False
    bypass_mode: Literal["none", "direct", "inherited"] = "none"


class ServiceRuntimeSnapshot(BaseModel):
    id: str
    config: ServiceConfig
    status: ServiceStatus
    is_alive: bool
    keep_alive_active: bool
    root_pid: Optional[int] = None
    process_count: int = 0
    processes: List[ProcessBrief] = Field(default_factory=list)
    listening_ports: List[int] = Field(default_factory=list)
    started_at: Optional[float] = None
    last_stopped_at: Optional[float] = None
    restart_count: int = 0
    run_count: int = 0
    avg_duration_sec: float = 0.0
    next_run_at: Optional[float] = None
    metrics: MetricsPoint


class SystemOverview(BaseModel):
    ts: float
    cpu_percent: float
    memory_percent: float
    memory_used_gb: float
    memory_total_gb: float
    total_services: int
    running_services: int
    keep_alive_total: int
    keep_alive_running: int


class DashboardPushPayload(BaseModel):
    type: str = "dashboard_tick"
    system: SystemOverview
    services: List[ServiceRuntimeSnapshot]
    port_proto_map: Dict[str, Optional[PortProtocol]] = Field(default_factory=dict)
