export type StartMode = "manual" | "keep_alive" | "scheduled";
export type ScheduleType = "on_boot" | "at_time" | "interval";
export type TimeMode = "daily" | "once";
export type ConflictPolicy = "skip" | "restart";
export type ServiceStatus = "stopped" | "starting" | "running" | "stopping" | "restarting";

export interface ScheduleConfig {
  schedule_type: ScheduleType;
  time_mode: TimeMode;
  daily_time: string;
  once_at: string;
  interval_seconds: number;
  run_on_boot_too: boolean;
  conflict_policy: ConflictPolicy;
}

export interface ServiceConfig {
  id: string;
  name: string;
  bat_path: string;
  working_dir: string;
  args: string;
  start_mode: StartMode;
  keep_alive_delay_sec: number;
  schedule: ScheduleConfig;
  hide_child_consoles: boolean;
  exempt_paths?: string[];
  sort_order: number;
  notes: string;
}

export interface ServiceFormPayload {
  name: string;
  bat_path: string;
  working_dir: string;
  args: string;
  start_mode: StartMode;
  keep_alive_delay_sec: number;
  schedule: ScheduleConfig;
  hide_child_consoles: boolean;
  exempt_paths: string[];
  notes: string;
}

export interface MetricsPoint {
  ts: number;
  cpu_percent: number;
  memory_mb: number;
  disk_read_mb_s: number;
  disk_write_mb_s: number;
  process_count: number;
}

export interface ProcessBrief {
  pid: number;
  name: string;
  ppid?: number | null;
  cmdline?: string;
  exe_path?: string;
  kind?: "root" | "child" | "detached";
  exempt?: boolean;
  bypass_mode?: "none" | "direct" | "inherited";
}

export interface ServiceSnapshot {
  id: string;
  config: ServiceConfig;
  status: ServiceStatus;
  is_alive: boolean;
  keep_alive_active: boolean;
  root_pid: number | null;
  process_count: number;
  processes: ProcessBrief[];
  listening_ports?: number[];
  started_at: number | null;
  last_stopped_at: number | null;
  restart_count: number;
  run_count?: number;
  avg_duration_sec?: number;
  next_run_at: number | null;
  metrics: MetricsPoint;
}

export interface SystemOverview {
  ts: number;
  cpu_percent: number;
  memory_percent: number;
  memory_used_gb: number;
  memory_total_gb: number;
  total_services: number;
  running_services: number;
  keep_alive_total: number;
  keep_alive_running: number;
}

export interface DashboardPayload {
  type: string;
  system: SystemOverview;
  services: ServiceSnapshot[];
  port_proto_map?: Record<string, "http" | "https" | null>;
}

export interface FsRootsResponse {
  default_dir: string;
  shortcuts: { label: string; path: string }[];
  drives: string[];
}

export interface FsEntryDir {
  name: string;
  path: string;
  kind: "dir";
}

export interface FsEntryFile {
  name: string;
  path: string;
  kind: "bat" | "lnk";
  target_path: string;
  working_dir: string;
  args: string;
  suggested_name: string;
}

export interface FsBrowseResponse {
  current_dir: string;
  parent_dir: string;
  directories: FsEntryDir[];
  files: FsEntryFile[];
}

export interface MetricsHistoryBundle {
  system: SystemOverview[];
  services: Record<
    string,
    {
      id: string;
      name: string;
      status: ServiceStatus;
      points: MetricsPoint[];
    }
  >;
}

export type AutomationTriggerType = "schedule" | "keyword" | "status";
export type AutomationScheduleKind = "daily" | "once" | "interval";
export type AutomationTargetStatus = "running" | "stopped" | "restarting";

export interface AutomationRule {
  id: string;
  name: string;
  enabled: boolean;
  trigger_type: AutomationTriggerType;
  schedule_kind: AutomationScheduleKind;
  daily_time: string;
  once_at: string;
  interval_seconds: number;
  target_service_id: string;
  keyword: string;
  use_regex: boolean;
  target_status: AutomationTargetStatus;
  cooldown_sec: number;
  commands: string[];
  working_dir: string;
  last_triggered_at: number | null;
  last_result: string;
  run_count: number;
}

export type UiModePreference = "auto" | "mobile" | "desktop";

export interface ClientModeContext {
  is_mobile_proxy: boolean;
  is_mobile_ua: boolean;
  suggested_mode: "mobile" | "desktop";
  reason: string;
}
