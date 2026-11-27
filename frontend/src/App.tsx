import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Clock,
  Globe,
  LayoutGrid,
  Monitor,
  RotateCw,
  TerminalSquare,
  X,
  Wifi,
  WifiOff,
  Cpu,
  MemoryStick,
} from "lucide-react";
import { api, buildWsUrl } from "./api";
import { AutomationTab } from "./components/AutomationTab";
import { PerformanceBoard } from "./components/PerformanceBoard";
import { QuickAccessTab } from "./components/QuickAccessTab";
import { ScreenMonitor } from "./components/ScreenMonitor";
import { ServiceList } from "./components/ServiceList";
import { ServiceModal } from "./components/ServiceModal";
import { TerminalTab } from "./components/TerminalTab";
import type {
  DashboardPayload,
  MetricsPoint,
  ServiceSnapshot,
  SystemOverview,
} from "./types";

interface ToastItem {
  id: number;
  msg: string;
  kind: "success" | "error" | "info";
}

const EMPTY_SYSTEM: SystemOverview = {
  ts: Date.now() / 1000,
  cpu_percent: 0,
  memory_percent: 0,
  memory_used_gb: 0,
  memory_total_gb: 0,
  total_services: 0,
  running_services: 0,
  keep_alive_total: 0,
  keep_alive_running: 0,
};

const MAX_HISTORY = 300;

export type MetricsRange = "3m" | "10m" | "1h" | "24h";

export const App: React.FC = () => {
  const [system, setSystem] = useState<SystemOverview>(EMPTY_SYSTEM);
  const [services, setServices] = useState<ServiceSnapshot[]>([]);
  const [metricsRange, setMetricsRange] = useState<MetricsRange>(() => {
    const saved = localStorage.getItem("bd_metrics_range");
    return saved === "3m" || saved === "10m" || saved === "1h" || saved === "24h"
      ? saved
      : "3m";
  });
  const [historyByService, setHistoryByService] = useState<
    Record<string, MetricsPoint[]>
  >({});
  const [wsOnline, setWsOnline] = useState(false);

  // Tabs: "services" | "performance" | "screen" | "automations" | "quick" | `term:${id}`
  const [activeTab, setActiveTab] = useState<string>(() => {
    const saved = localStorage.getItem("bd_active_tab");
    return saved === "services" ||
      saved === "performance" ||
      saved === "screen" ||
      saved === "automations" ||
      saved === "quick"
      ? saved
      : "services";
  });
  const [openTermIds, setOpenTermIds] = useState<string[]>(() => {
    try {
      const saved = sessionStorage.getItem("bd_open_tabs");
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  // Add / Edit Modal
  const [modalOpen, setModalOpen] = useState(false);
  const [editingService, setEditingService] = useState<ServiceSnapshot | null>(null);

  // Restart Board Modal
  const [restartModalOpen, setRestartModalOpen] = useState(false);
  const [confirmAllStep, setConfirmAllStep] = useState(false);
  const [restartingBoard, setRestartingBoard] = useState(false);
  const [restartingOverlay, setRestartingOverlay] = useState<string | null>(null);
  const restartBackdropDownRef = useRef(false);

  const handleRestartBoard = async (mode: "gateway" | "all") => {
    setRestartingBoard(true);
    try {
      await api.restartBoard(mode);
      setRestartModalOpen(false);
      setConfirmAllStep(false);
      setRestartingOverlay(
        mode === "gateway"
          ? "正在重启 Web 网关（运行中服务保持不断），就绪后自动刷新..."
          : "正在重启网关与守护进程，就绪后自动刷新..."
      );

      // Poll /api/services until the restarted board & daemon are ready, then reload
      const deadline = Date.now() + 30000;
      const waitAndReload = async () => {
        await new Promise((r) => setTimeout(r, 1500));
        while (Date.now() < deadline) {
          try {
            const ctrl = new AbortController();
            const t = window.setTimeout(() => ctrl.abort(), 1500);
            const res = await fetch("/api/services", {
              cache: "no-store",
              signal: ctrl.signal,
            });
            window.clearTimeout(t);
            if (res.ok) {
              window.location.reload();
              return;
            }
          } catch {
            // still restarting
          }
          await new Promise((r) => setTimeout(r, 500));
        }
        setRestartingOverlay(null);
        notify("重启超时，请手动刷新页面", "error");
      };
      waitAndReload();
    } catch (err: any) {
      notify(err.message || "重启指令发送失败", "error");
    } finally {
      setRestartingBoard(false);
    }
  };

  // Toast notifications
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const notify = useCallback(
    (msg: string, kind: "success" | "error" | "info" = "info") => {
      const id = Date.now() + Math.random();
      setToasts((prev) => [...prev.slice(-3), { id, msg, kind }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 3400);
    },
    []
  );

  useEffect(() => {
    try {
      sessionStorage.setItem("bd_open_tabs", JSON.stringify(openTermIds));
    } catch {
      // ignore
    }
  }, [openTermIds]);

  useEffect(() => {
    if (
      activeTab === "services" ||
      activeTab === "performance" ||
      activeTab === "screen" ||
      activeTab === "automations" ||
      activeTab === "quick"
    ) {
      localStorage.setItem("bd_active_tab", activeTab);
    }
  }, [activeTab]);

  const fetchInitialData = useCallback(async (range: MetricsRange = metricsRange) => {
    try {
      const [dash, hist] = await Promise.all([
        api.getServices(),
        api.getMetricsHistory(range),
      ]);
      setSystem(dash.system);
      setServices(dash.services);

      const map: Record<string, MetricsPoint[]> = {};
      for (const [sid, bundle] of Object.entries(hist.services || {})) {
        map[sid] = bundle.points || [];
      }
      setHistoryByService(map);
    } catch {
      // handled by websocket retry
    }
  }, [metricsRange]);

  const handleRangeChange = useCallback(
    (nextRange: MetricsRange) => {
      setMetricsRange(nextRange);
      localStorage.setItem("bd_metrics_range", nextRange);
      fetchInitialData(nextRange);
    },
    [fetchInitialData]
  );

  useEffect(() => {
    fetchInitialData();
  }, [fetchInitialData]);

  // Global Dashboard WebSocket (2s metrics tick + instant state updates)
  useEffect(() => {
    let disposed = false;
    let timer: number | null = null;
    let ws: WebSocket | null = null;

    const connect = () => {
      if (disposed) return;
      ws = new WebSocket(buildWsUrl("/ws/dashboard"));

      ws.onopen = () => {
        if (!disposed) setWsOnline(true);
      };

      ws.onmessage = (ev) => {
        try {
          const data: DashboardPayload = JSON.parse(ev.data);
          if (!data || !data.services) return;
          setSystem(data.system);
          setServices(data.services);

          if (data.type === "dashboard_tick" && (metricsRange === "3m" || metricsRange === "10m")) {
            const limit = metricsRange === "3m" ? 90 : 300;
            setHistoryByService((prev) => {
              const next = { ...prev };
              for (const svc of data.services) {
                const arr = next[svc.id] ? [...next[svc.id]] : [];
                arr.push(svc.metrics);
                if (arr.length > limit) {
                  arr.splice(0, arr.length - limit);
                }
                next[svc.id] = arr;
              }
              return next;
            });
          }
        } catch {
          // ignore
        }
      };

      ws.onclose = () => {
        setWsOnline(false);
        if (!disposed) {
          timer = window.setTimeout(connect, 1800);
        }
      };
    };

    connect();

    return () => {
      disposed = true;
      if (timer) window.clearTimeout(timer);
      if (ws) ws.close();
    };
  }, []);

  // Clean up closed/deleted services from openTermIds automatically
  useEffect(() => {
    if (services.length === 0) return;
    const validIds = new Set(services.map((s) => s.id));
    setOpenTermIds((prev) => {
      const filtered = prev.filter((id) => validIds.has(id));
      return filtered.length === prev.length ? prev : filtered;
    });
  }, [services]);

  const serviceMap = useMemo(() => {
    const m: Record<string, ServiceSnapshot> = {};
    for (const s of services) m[s.id] = s;
    return m;
  }, [services]);

  const handleOpenTerminal = useCallback((serviceId: string) => {
    setOpenTermIds((prev) =>
      prev.includes(serviceId) ? prev : [...prev, serviceId]
    );
    setActiveTab(`term:${serviceId}`);
  }, []);

  const handleCloseTerminalTab = useCallback(
    (e: React.MouseEvent, serviceId: string) => {
      e.stopPropagation();
      setOpenTermIds((prev) => {
        const idx = prev.indexOf(serviceId);
        const next = prev.filter((id) => id !== serviceId);
        if (activeTab === `term:${serviceId}`) {
          if (next.length > 0) {
            const fallbackId = next[Math.max(0, idx - 1)];
            setActiveTab(`term:${fallbackId}`);
          } else {
            setActiveTab("services");
          }
        }
        return next;
      });
    },
    [activeTab]
  );

  const handleReorder = async (newOrderedIds: string[]) => {
    // Optimistic UI update
    const reordered: ServiceSnapshot[] = [];
    for (const id of newOrderedIds) {
      if (serviceMap[id]) reordered.push(serviceMap[id]);
    }
    setServices(reordered);

    try {
      await api.reorderServices(newOrderedIds);
    } catch (err: any) {
      notify(err.message || "保存排序失败", "error");
      fetchInitialData();
    }
  };

  return (
    <div className="h-screen w-screen flex flex-col bg-[#ffffff] text-[#1f2328] select-none overflow-hidden">
      {/* Top Navigation & Tab Bar (VS Code Light) */}
      <header className="flex items-center justify-between gap-3 px-4 h-12 bg-[#f3f3f3] border-b border-[#e5e5e5] shrink-0">
        {/* Brand + Fixed Tabs + Dynamic Terminal Tabs */}
        <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-x-auto py-1">
          {/* App Logo (Click to refresh dashboard) */}
          <button
            type="button"
            onClick={() => window.location.reload()}
            title="刷新看板首页"
            className="flex items-center gap-2 pr-3 mr-1 border-r border-[#d4d4d4] shrink-0 cursor-pointer hover:opacity-80 transition"
          >
            <div className="w-7 h-7 rounded-md bg-[#007acc] flex items-center justify-center text-white font-bold text-xs shadow-sm">
              BAT
            </div>
            <span className="font-semibold text-sm tracking-wide text-[#1f2328] hidden sm:inline">
              批处理看板
            </span>
          </button>

          {/* Primary Tab 1: Service Manager */}
          <button
            onClick={() => setActiveTab("services")}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition shrink-0 ${
              activeTab === "services"
                ? "bg-white text-[#007acc] border border-[#d4d4d4] shadow-sm"
                : "text-[#616161] hover:text-[#1f2328] hover:bg-[#e8e8e8] border border-transparent"
            }`}
          >
            <LayoutGrid className="w-3.5 h-3.5" />
            <span>服务看板</span>
            <span className="px-1.5 py-0.2 rounded bg-[#e8eaed] text-[#424242] tabular-nums text-[11px]">
              {system.running_services}/{system.total_services}
            </span>
          </button>

          {/* Primary Tab 2: Performance Board */}
          <button
            onClick={() => setActiveTab("performance")}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition shrink-0 ${
              activeTab === "performance"
                ? "bg-white text-[#007acc] border border-[#d4d4d4] shadow-sm"
                : "text-[#616161] hover:text-[#1f2328] hover:bg-[#e8e8e8] border border-transparent"
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            <span>性能看板</span>
            <span className="text-[10px] px-1.5 rounded bg-emerald-100 text-emerald-700 font-semibold">
              2s
            </span>
          </button>

          {/* Primary Tab 3: Scheduled & Event-Driven Automations */}
          <button
            onClick={() => setActiveTab("automations")}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition shrink-0 ${
              activeTab === "automations"
                ? "bg-white text-[#007acc] border border-[#d4d4d4] shadow-sm"
                : "text-[#616161] hover:text-[#1f2328] hover:bg-[#e8e8e8] border border-transparent"
            }`}
          >
            <Clock className="w-3.5 h-3.5" />
            <span>计划任务</span>
          </button>

          {/* Primary Tab 4: Quick Access */}
          <button
            onClick={() => setActiveTab("quick")}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition shrink-0 ${
              activeTab === "quick"
                ? "bg-white text-[#007acc] border border-[#d4d4d4] shadow-sm"
                : "text-[#616161] hover:text-[#1f2328] hover:bg-[#e8e8e8] border border-transparent"
            }`}
          >
            <Globe className="w-3.5 h-3.5" />
            <span>快速访问</span>
          </button>

          {/* Primary Tab 5 (Last): On-Demand Screen Monitor */}
          <button
            onClick={() => setActiveTab("screen")}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition shrink-0 ${
              activeTab === "screen"
                ? "bg-white text-[#007acc] border border-[#d4d4d4] shadow-sm"
                : "text-[#616161] hover:text-[#1f2328] hover:bg-[#e8e8e8] border border-transparent"
            }`}
          >
            <Monitor className="w-3.5 h-3.5" />
            <span>屏幕监视</span>
          </button>

          {openTermIds.length > 0 && (
            <div className="h-4 w-px bg-[#d4d4d4] mx-1 shrink-0" />
          )}

          {/* Dynamic Service Terminal Tabs */}
          {openTermIds.map((sid) => {
            const svc = serviceMap[sid];
            const isAct = activeTab === `term:${sid}`;
            const isRun = svc?.is_alive || svc?.status === "running";
            return (
              <div
                key={sid}
                onClick={() => setActiveTab(`term:${sid}`)}
                onAuxClick={(e) => {
                  if (e.button === 1) handleCloseTerminalTab(e, sid);
                }}
                className={`group inline-flex items-center gap-2 pl-3 pr-1.5 py-1.5 rounded-md text-xs font-medium border cursor-pointer transition shrink-0 max-w-[200px] ${
                  isAct
                    ? "bg-white text-[#1f2328] border-[#007acc]/50 shadow-sm"
                    : "bg-[#ececec] text-[#616161] border-transparent hover:bg-[#e4e4e4] hover:text-[#1f2328]"
                }`}
              >
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    isRun ? "bg-emerald-500" : "bg-slate-400"
                  }`}
                />
                <TerminalSquare className="w-3.5 h-3.5 text-[#007acc] shrink-0" />
                <span className="truncate">{svc?.config.name || "终端"}</span>
                <button
                  onClick={(e) => handleCloseTerminalTab(e, sid)}
                  title="关闭标签页（不影响后台运行）"
                  className="p-0.5 rounded hover:bg-[#d4d4d4] text-[#616161] hover:text-[#1f2328] transition shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
        </div>

        {/* Right Global System Telemetry & Connection Status */}
        <div className="hidden md:flex items-center gap-3 text-xs text-[#616161] shrink-0 tabular-nums">
          <span className="inline-flex items-center gap-1">
            <Cpu className="w-3.5 h-3.5 text-[#007acc]" />
            CPU {system.cpu_percent.toFixed(1)}%
          </span>
          <span className="inline-flex items-center gap-1">
            <MemoryStick className="w-3.5 h-3.5 text-emerald-600" />
            RAM {system.memory_percent.toFixed(1)}%
          </span>
          <span
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] ${
              wsOnline
                ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                : "bg-rose-50 text-rose-700 border border-rose-200"
            }`}
          >
            {wsOnline ? (
              <>
                <Wifi className="w-3 h-3" /> 实时同步
              </>
            ) : (
              <>
                <WifiOff className="w-3 h-3" /> 重连中...
              </>
            )}
          </span>

          <button
            onClick={() => {
              setConfirmAllStep(false);
              setRestartModalOpen(true);
            }}
            title="重启看板（可选仅重启网关或重启网关和守护）"
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium bg-white text-[#424242] hover:bg-[#e8e8e8] border border-[#d0d7de] transition"
          >
            <RotateCw className="w-3.5 h-3.5 text-[#007acc]" />
            重启看板
          </button>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="flex-1 min-h-0 relative">
        {activeTab === "services" && (
          <ServiceList
            services={services}
            onReorder={handleReorder}
            onOpenTerminal={handleOpenTerminal}
            onAddClick={() => {
              setEditingService(null);
              setModalOpen(true);
            }}
            onEditClick={(svc) => {
              setEditingService(svc);
              setModalOpen(true);
            }}
            onRefresh={fetchInitialData}
            notify={notify}
          />
        )}

        {activeTab === "performance" && (
          <PerformanceBoard
            system={system}
            services={services}
            historyByService={historyByService}
            metricsRange={metricsRange}
            onRangeChange={handleRangeChange}
            onOpenTerminal={handleOpenTerminal}
          />
        )}

        {activeTab === "screen" && <ScreenMonitor />}

        {activeTab === "automations" && (
          <AutomationTab services={services} notify={notify} />
        )}

        {activeTab === "quick" && <QuickAccessTab services={services} />}

        {/* Keep opened terminal tabs mounted while open so switching tabs is instantaneous */}
        {openTermIds.map((sid) => (
          <TerminalTab
            key={sid}
            serviceId={sid}
            service={serviceMap[sid]}
            visible={activeTab === `term:${sid}`}
            notify={notify}
          />
        ))}
      </main>

      {/* Add / Edit Service Modal */}
      <ServiceModal
        open={modalOpen}
        editingService={editingService}
        onClose={() => setModalOpen(false)}
        onSaved={fetchInitialData}
        notify={notify}
      />

      {/* Restart Board Modal */}
      {restartModalOpen && (
        <div
          onMouseDown={(e) => {
            restartBackdropDownRef.current = e.target === e.currentTarget;
          }}
          onClick={(e) => {
            if (restartBackdropDownRef.current && e.target === e.currentTarget) {
              setRestartModalOpen(false);
            }
            restartBackdropDownRef.current = false;
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 backdrop-blur-[2px] p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white border border-[#d0d7de] rounded-xl shadow-2xl w-full max-w-md overflow-hidden"
          >
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#e5e5e5] bg-[#f8f8f8]">
              <div className="flex items-center gap-2">
                <RotateCw className="w-4 h-4 text-[#007acc]" />
                <h3 className="text-sm font-semibold text-[#1f2328]">重启看板</h3>
              </div>
              <button
                onClick={() => setRestartModalOpen(false)}
                className="p-1 rounded-md text-[#616161] hover:bg-[#e8e8e8]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3">
              {!confirmAllStep ? (
                <>
                  <button
                    onClick={() => handleRestartBoard("gateway")}
                    disabled={restartingBoard}
                    className="w-full text-left p-3.5 rounded-lg border border-[#d0d7de] hover:border-[#007acc] hover:bg-[#eef6ff]/50 transition"
                  >
                    <div className="text-sm font-semibold text-[#1f2328]">
                      仅重启网关（热继承 · 推荐）
                    </div>
                    <div className="text-xs text-[#616161] mt-1">
                      仅重启 51773 Web 看板，所有正在运行的批处理服务与终端回显完全不断。
                    </div>
                  </button>

                  <button
                    onClick={() => setConfirmAllStep(true)}
                    disabled={restartingBoard}
                    className="w-full text-left p-3.5 rounded-lg border border-amber-200 bg-amber-50/40 hover:border-amber-400 hover:bg-amber-50 transition"
                  >
                    <div className="text-sm font-semibold text-amber-900">
                      重启网关和守护
                    </div>
                    <div className="text-xs text-amber-800/80 mt-1">
                      同时重启 51773 网关与 51774 守护引擎（用于更新后端代码）。
                    </div>
                  </button>
                </>
              ) : (
                <div className="space-y-4">
                  <div className="flex items-start gap-3 p-3.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-900">
                    <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
                    <div className="text-xs space-y-1">
                      <div className="font-semibold text-sm">警告：所有正在运行的服务都会重启</div>
                      <div>
                        重启守护进程会先关闭当前所有正在运行的批处理及其子进程；守护进程重启完成后，会自动重新启动原本正在运行的服务。
                      </div>
                    </div>
                  </div>

                  <div className="flex justify-end gap-2.5">
                    <button
                      onClick={() => setConfirmAllStep(false)}
                      className="px-3.5 py-1.5 rounded-md text-xs font-medium text-[#424242] hover:bg-[#eeeeee]"
                    >
                      返回
                    </button>
                    <button
                      onClick={() => handleRestartBoard("all")}
                      disabled={restartingBoard}
                      className="px-4 py-1.5 rounded-md text-xs font-semibold bg-rose-600 hover:bg-rose-700 text-white disabled:opacity-50"
                    >
                      {restartingBoard ? "正在重启..." : "确认重启网关和守护"}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Restarting Overlay */}
      {restartingOverlay && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-white/80 backdrop-blur-sm">
          <div className="bg-white border border-[#d0d7de] rounded-xl shadow-2xl px-6 py-5 flex items-center gap-3.5">
            <RotateCw className="w-5 h-5 text-[#007acc] animate-spin shrink-0" />
            <span className="text-sm font-medium text-[#1f2328]">{restartingOverlay}</span>
          </div>
        </div>
      )}

      {/* Floating Toasts */}
      <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 pointer-events-none">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`px-4 py-2.5 rounded-lg text-xs font-medium shadow-lg border backdrop-blur-md pointer-events-auto transition ${
              t.kind === "error"
                ? "bg-rose-50 border-rose-200 text-rose-800"
                : t.kind === "success"
                ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                : "bg-white border-[#d0d7de] text-[#1f2328]"
            }`}
          >
            {t.msg}
          </div>
        ))}
      </div>
    </div>
  );
};
