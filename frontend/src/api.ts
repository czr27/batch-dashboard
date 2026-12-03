import type {
  AutomationRule,
  DashboardPayload,
  FsBrowseResponse,
  FsRootsResponse,
  MetricsHistoryBundle,
  ServiceFormPayload,
  ServiceSnapshot,
} from "./types";

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json" },
    ...init,
  });
  if (!res.ok) {
    let msg = `请求失败 (${res.status})`;
    try {
      const data = await res.json();
      if (data?.detail) msg = String(data.detail);
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

export const api = {
  getServices: () => req<DashboardPayload>("/api/services"),

  createService: (payload: ServiceFormPayload) =>
    req<ServiceSnapshot>("/api/services", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  updateService: (id: string, payload: ServiceFormPayload) =>
    req<ServiceSnapshot>(`/api/services/${id}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),

  deleteService: (id: string) =>
    req<{ ok: boolean }>(`/api/services/${id}`, {
      method: "DELETE",
    }),

  reorderServices: (orderedIds: string[]) =>
    req<{ ok: boolean }>("/api/services/reorder", {
      method: "PUT",
      body: JSON.stringify({ ordered_ids: orderedIds }),
    }),

  startService: (id: string) =>
    req<{ ok: boolean; service: ServiceSnapshot }>(`/api/services/${id}/start`, {
      method: "POST",
    }),

  stopService: (id: string) =>
    req<{ ok: boolean; service: ServiceSnapshot }>(`/api/services/${id}/stop`, {
      method: "POST",
    }),

  restartService: (id: string) =>
    req<{ ok: boolean; service: ServiceSnapshot }>(`/api/services/${id}/restart`, {
      method: "POST",
    }),

  clearTerminal: (id: string) =>
    req<{ ok: boolean }>(`/api/services/${id}/clear-terminal`, {
      method: "POST",
    }),

  setExemptPath: (id: string, exePath: string, exempt: boolean) =>
    req<{ ok: boolean; service: ServiceSnapshot }>(`/api/services/${id}/exempt-path`, {
      method: "POST",
      body: JSON.stringify({ exe_path: exePath, exempt }),
    }),

  startMissingKeepAlive: () =>
    req<{ ok: boolean; started: number; already_running: number }>(
      "/api/keep-alive/start-missing",
      { method: "POST" }
    ),

  restartAllKeepAlive: () =>
    req<{ ok: boolean; restarted: number; started: number }>(
      "/api/keep-alive/restart-all",
      { method: "POST" }
    ),

  getMetricsHistory: (range: "3m" | "10m" | "1h" | "24h" = "3m") =>
    req<MetricsHistoryBundle>(`/api/metrics/history?range=${range}`),

  getFsRoots: () => req<FsRootsResponse>("/api/fs/roots"),

  browseFs: (path?: string) =>
    req<FsBrowseResponse>(
      `/api/fs/browse${path ? `?path=${encodeURIComponent(path)}` : ""}`
    ),

  resolvePath: (path: string) =>
    req<{
      bat_path: string;
      working_dir: string;
      args: string;
      suggested_name: string;
      exists: boolean;
    }>("/api/fs/resolve", {
      method: "POST",
      body: JSON.stringify({ path }),
    }),

  getAutomations: () => req<{ rules: AutomationRule[] }>("/api/automations"),

  createAutomation: (rule: Partial<AutomationRule>) =>
    req<AutomationRule>("/api/automations", {
      method: "POST",
      body: JSON.stringify(rule),
    }),

  updateAutomation: (id: string, rule: Partial<AutomationRule>) =>
    req<AutomationRule>(`/api/automations/${id}`, {
      method: "PUT",
      body: JSON.stringify(rule),
    }),

  deleteAutomation: (id: string) =>
    req<{ ok: boolean }>(`/api/automations/${id}`, {
      method: "DELETE",
    }),

  runAutomationNow: (id: string) =>
    req<{ ok: boolean; result: string }>(`/api/automations/${id}/run`, {
      method: "POST",
    }),

  restartBoard: (mode: "gateway" | "all") =>
    req<{ ok: boolean; mode: string }>("/api/system/restart-board", {
      method: "POST",
      body: JSON.stringify({ mode }),
    }),

  checkQuickAccessPorts: (ports: number[]) =>
    req<{ status: Record<string, "http" | "https" | null> }>("/api/quick-access/check", {
      method: "POST",
      body: JSON.stringify({ ports }),
    }),

  getClientMode: () =>
    req<{
      is_mobile_proxy: boolean;
      is_mobile_ua: boolean;
      suggested_mode: "mobile" | "desktop";
      reason: string;
    }>("/api/client-mode", { cache: "no-store" }),
};

export function buildWsUrl(path: string): string {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}${path}`;
}
