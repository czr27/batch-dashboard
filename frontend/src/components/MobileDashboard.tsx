import React, { useMemo, useState } from "react";
import {
  Activity,
  Clock,
  Cpu,
  Globe,
  Hand,
  Laptop,
  LayoutGrid,
  Layers,
  MemoryStick,
  Monitor,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  Search,
  Settings2,
  ShieldCheck,
  Smartphone,
  Square,
  TerminalSquare,
  Wifi,
  WifiOff,
  X,
  Zap,
} from "lucide-react";
import { api } from "../api";
import type {
  ClientModeContext,
  MetricsPoint,
  ServiceSnapshot,
  StartMode,
  SystemOverview,
  UiModePreference,
} from "../types";
import type { MetricsRange } from "../App";
import { AutomationTab } from "./AutomationTab";
import { PerformanceBoard } from "./PerformanceBoard";
import { ProcessManagerModal } from "./ProcessTreePanel";
import { QuickAccessTab } from "./QuickAccessTab";
import { ScreenMonitor } from "./ScreenMonitor";
import { TerminalTab } from "./TerminalTab";

interface Props {
  system: SystemOverview;
  services: ServiceSnapshot[];
  serviceMap: Record<string, ServiceSnapshot>;
  historyByService: Record<string, MetricsPoint[]>;
  metricsRange: MetricsRange;
  onRangeChange: (nextRange: MetricsRange) => void;
  portProtoMap: Record<string, "http" | "https" | null>;
  onRefreshPorts: () => Promise<void>;
  wsOnline: boolean;
  activeTab: string;
  setActiveTab: (tab: string) => void;
  openTermIds: string[];
  onOpenTerminal: (serviceId: string) => void;
  onCloseTerminalTab: (e: React.MouseEvent, serviceId: string) => void;
  onAddClick: () => void;
  onEditClick: (svc: ServiceSnapshot) => void;
  onRefresh: () => void;
  onOpenRestartModal: () => void;
  notify: (msg: string, kind?: "success" | "error" | "info") => void;
  uiModePref: UiModePreference;
  clientCtx: ClientModeContext;
  onChangeUiMode: (next: UiModePreference) => void;
}

type MobileSection = "services" | "quick" | "performance" | "terminal" | "more";
type MoreSubTab = "automations" | "screen" | "settings";

function formatDuration(startedAt: number | null): string {
  if (!startedAt) return "";
  const diff = Math.max(0, Math.floor(Date.now() / 1000 - startedAt));
  const h = Math.floor(diff / 3600);
  const m = Math.floor((diff % 3600) / 60);
  const s = diff % 60;
  if (h > 0) return `${h}h${String(m).padStart(2, "0")}m`;
  if (m > 0) return `${m}m${String(s).padStart(2, "0")}s`;
  return `${s}s`;
}

export const MobileDashboard: React.FC<Props> = ({
  system,
  services,
  serviceMap,
  historyByService,
  metricsRange,
  onRangeChange,
  portProtoMap,
  onRefreshPorts,
  wsOnline,
  activeTab,
  setActiveTab,
  openTermIds,
  onOpenTerminal,
  onCloseTerminalTab,
  onAddClick,
  onEditClick,
  onRefresh,
  onOpenRestartModal,
  notify,
  uiModePref,
  clientCtx,
  onChangeUiMode,
}) => {
  const [search, setSearch] = useState("");
  const [modeFilter, setModeFilter] = useState<"all" | "running" | StartMode>("all");
  const [busyMap, setBusyMap] = useState<Record<string, string>>({});
  const [globalBusy, setGlobalBusy] = useState(false);
  const [procModalSvcId, setProcModalSvcId] = useState<string | null>(null);
  const [moreSubTab, setMoreSubTab] = useState<MoreSubTab>("automations");

  const currentSection: MobileSection = useMemo(() => {
    if (activeTab.startsWith("term:") || activeTab === "terminal") return "terminal";
    if (activeTab === "quick") return "quick";
    if (activeTab === "performance") return "performance";
    if (activeTab === "automations" || activeTab === "screen" || activeTab === "more") {
      return "more";
    }
    return "services";
  }, [activeTab]);

  const effectiveMoreSub: MoreSubTab = useMemo(() => {
    if (activeTab === "automations") return "automations";
    if (activeTab === "screen") return "screen";
    return moreSubTab;
  }, [activeTab, moreSubTab]);

  const activeTermId = useMemo(() => {
    if (activeTab.startsWith("term:")) {
      const id = activeTab.slice(5);
      if (openTermIds.includes(id)) return id;
    }
    return openTermIds[openTermIds.length - 1] || null;
  }, [activeTab, openTermIds]);

  const filteredServices = useMemo(() => {
    const q = search.trim().toLowerCase();
    return services.filter((svc) => {
      const running = svc.is_alive || svc.status === "running";
      if (modeFilter === "running" && !running) return false;
      if (
        (modeFilter === "keep_alive" || modeFilter === "manual" || modeFilter === "scheduled") &&
        svc.config.start_mode !== modeFilter
      ) {
        return false;
      }
      if (!q) return true;
      return (
        svc.config.name.toLowerCase().includes(q) ||
        svc.config.bat_path.toLowerCase().includes(q) ||
        (svc.listening_ports || []).some((p) => String(p).includes(q))
      );
    });
  }, [services, search, modeFilter]);

  const setItemBusy = (id: string, action: string | null) => {
    setBusyMap((prev) => {
      const next = { ...prev };
      if (action) next[id] = action;
      else delete next[id];
      return next;
    });
  };

  const handleServiceAction = async (
    svc: ServiceSnapshot,
    action: "start" | "stop" | "restart"
  ) => {
    setItemBusy(svc.id, action);
    try {
      if (action === "start") {
        await api.startService(svc.id);
        notify(`已启动「${svc.config.name}」`, "success");
      } else if (action === "stop") {
        await api.stopService(svc.id);
        notify(`已停止「${svc.config.name}」`, "info");
      } else {
        await api.restartService(svc.id);
        notify(`已重启「${svc.config.name}」`, "success");
      }
      onRefresh();
    } catch (err: any) {
      notify(err.message || "操作失败", "error");
    } finally {
      setItemBusy(svc.id, null);
    }
  };

  const handleStartMissingKeepAlive = async () => {
    setGlobalBusy(true);
    try {
      const res = await api.startMissingKeepAlive();
      notify(`已启动 ${res.started} 个未运行守护服务`, "success");
      onRefresh();
    } catch (err: any) {
      notify(err.message || "批量启动失败", "error");
    } finally {
      setGlobalBusy(false);
    }
  };

  const openPortUrl = (port: number, proto: "http" | "https") => {
    const host = window.location.hostname || "127.0.0.1";
    window.open(`${proto}://${host}:${port}/`, "_blank", "noopener,noreferrer");
  };

  const procModalSvc = procModalSvcId ? serviceMap[procModalSvcId] || null : null;

  return (
    <div className="min-h-screen w-full flex flex-col bg-[#f3f5f8] text-[#1f2328] select-none">
      {/* Sticky Mobile Top Bar (reserves Dynamic Island / status bar height) */}
      <header className="sticky top-0 z-30 shrink-0 bg-white/95 backdrop-blur-sm border-b border-[#e5e7eb] pt-[calc(env(safe-area-inset-top,0px)+8px)] pb-2 pl-[max(0.75rem,env(safe-area-inset-left,0px))] pr-[max(0.75rem,env(safe-area-inset-right,0px))] flex items-center justify-between gap-2 shadow-xs">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-[#007acc]/10 border border-[#007acc]/25 flex items-center justify-center shrink-0">
            <Smartphone className="w-4 h-4 text-[#007acc]" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="font-bold text-sm tracking-tight text-[#1f2328] truncate">
                批处理看板
              </span>
              <span
                className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-medium ${
                  wsOnline
                    ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                    : "bg-rose-50 text-rose-700 border border-rose-200"
                }`}
              >
                {wsOnline ? <Wifi className="w-2.5 h-2.5" /> : <WifiOff className="w-2.5 h-2.5" />}
                {wsOnline ? "在线" : "重连"}
              </span>
            </div>
            <div className="flex items-center gap-2 text-[11px] text-[#616161] tabular-nums">
              <span className="inline-flex items-center gap-0.5">
                <Cpu className="w-3 h-3 text-[#007acc]" />
                {(system.cpu_percent ?? 0).toFixed(0)}%
              </span>
              <span className="inline-flex items-center gap-0.5">
                <MemoryStick className="w-3 h-3 text-emerald-600" />
                {(system.memory_percent ?? 0).toFixed(0)}%
              </span>
              <span>
                运行 {system.running_services}/{system.total_services}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            onClick={() => onChangeUiMode("desktop")}
            title="切换并记住桌面版 UI"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[#f3f4f6] active:bg-[#e5e7eb] text-[#374151] border border-[#d1d5db]"
          >
            <Laptop className="w-3.5 h-3.5 text-[#007acc]" />
            <span>桌面版</span>
          </button>
          <button
            onClick={onOpenRestartModal}
            title="重启看板"
            className="p-1.5 rounded-lg bg-[#f3f4f6] active:bg-[#e5e7eb] text-[#374151] border border-[#d1d5db]"
          >
            <RotateCw className="w-4 h-4 text-[#007acc]" />
          </button>
        </div>
      </header>

      {/* Main Content Area (Natural Document Flow — no fixed/100dvh viewport lock) */}
      <main className="flex-1 flex flex-col relative">
        {/* 1. Mobile Services Tab */}
        {currentSection === "services" && (
          <div className="px-3 py-3 space-y-3 pb-4">
            {/* Search & Action Row */}
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-[#9ca3af] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="搜索服务名、路径或端口..."
                  className="w-full pl-9 pr-3 py-2 rounded-xl bg-white border border-[#d1d5db] text-sm focus:outline-none focus:border-[#007acc] select-text"
                />
              </div>
              <button
                onClick={onAddClick}
                className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-[#007acc] active:bg-[#0062a3] text-white text-xs font-semibold shrink-0 shadow-xs"
              >
                <Plus className="w-4 h-4" />
                新增
              </button>
            </div>

            {/* Filter Pills + Keep-Alive Quick Start */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
                {(
                  [
                    ["all", "全部"],
                    ["running", "运行中"],
                    ["keep_alive", "守护"],
                    ["manual", "手动"],
                    ["scheduled", "定时"],
                  ] as const
                ).map(([val, label]) => (
                  <button
                    key={val}
                    onClick={() => setModeFilter(val)}
                    className={`px-3 py-1.5 rounded-full text-xs font-medium shrink-0 transition ${
                      modeFilter === val
                        ? "bg-[#007acc] text-white shadow-xs"
                        : "bg-white text-[#4b5563] border border-[#e5e7eb]"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <button
                onClick={handleStartMissingKeepAlive}
                disabled={globalBusy}
                title="一键启动所有未运行的守护服务"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-200 shrink-0 disabled:opacity-50"
              >
                <Zap className="w-3.5 h-3.5" />
                守护
              </button>
            </div>

            {/* Service Cards */}
            {filteredServices.length === 0 ? (
              <div className="bg-white rounded-2xl border border-[#e5e7eb] p-8 text-center text-sm text-[#6b7280]">
                没有匹配的服务
              </div>
            ) : (
              <div className="space-y-2.5">
                {filteredServices.map((svc) => {
                  const isRunning = svc.is_alive || svc.status === "running";
                  const busy = busyMap[svc.id];
                  const ports = svc.listening_ports || [];
                  const procCount = (svc.processes || []).length;
                  return (
                    <div
                      key={svc.id}
                      className="bg-white rounded-2xl border border-[#e5e7eb] p-3.5 shadow-xs space-y-2.5"
                    >
                      {/* Card Top: Status + Name + Mode */}
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={`w-2.5 h-2.5 rounded-full shrink-0 mt-0.5 ${
                              isRunning ? "bg-emerald-500" : "bg-slate-300"
                            }`}
                          />
                          <div className="min-w-0">
                            <div className="font-semibold text-[15px] text-[#111827] truncate">
                              {svc.config.name}
                            </div>
                            <div className="flex items-center gap-2 text-[11px] text-[#6b7280] mt-0.5 tabular-nums flex-wrap">
                              {svc.config.start_mode === "keep_alive" && (
                                <span className="inline-flex items-center gap-0.5 text-emerald-700">
                                  <ShieldCheck className="w-3 h-3" /> 守护
                                </span>
                              )}
                              {svc.config.start_mode === "manual" && (
                                <span className="inline-flex items-center gap-0.5 text-slate-600">
                                  <Hand className="w-3 h-3" /> 手动
                                </span>
                              )}
                              {svc.config.start_mode === "scheduled" && (
                                <span className="inline-flex items-center gap-0.5 text-amber-700">
                                  <Clock className="w-3 h-3" /> 定时
                                </span>
                              )}
                              {isRunning && svc.started_at && (
                                <span>已运行 {formatDuration(svc.started_at)}</span>
                              )}
                              {isRunning && (
                                <span>
                                  CPU {(svc.metrics?.cpu_percent ?? 0).toFixed(1)}% · {(svc.metrics?.memory_mb ?? 0).toFixed(0)}MB
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        {procCount > 0 && (
                          <button
                            onClick={() => setProcModalSvcId(svc.id)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium bg-[#f3f4f6] text-[#374151] border border-[#e5e7eb] shrink-0"
                          >
                            <Layers className="w-3 h-3 text-[#007acc]" />
                            {procCount}进程
                          </button>
                        )}
                      </div>

                      {/* Port Chips */}
                      {ports.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {ports.map((p) => {
                            const proto = portProtoMap[String(p)];
                            if (proto === "http" || proto === "https") {
                              return (
                                <button
                                  key={p}
                                  onClick={() => openPortUrl(p, proto)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold bg-[#1e3a8a] text-white active:opacity-85 tabular-nums"
                                >
                                  <Globe className="w-3 h-3" />
                                  {proto.toUpperCase()} :{p}
                                </button>
                              );
                            }
                            return (
                              <span
                                key={p}
                                className="inline-flex items-center px-2 py-0.5 rounded-lg text-[11px] font-medium bg-[#f3f4f6] text-[#6b7280] border border-[#e5e7eb] tabular-nums"
                              >
                                :{p}
                              </span>
                            );
                          })}
                        </div>
                      )}

                      {/* Touch Action Buttons */}
                      <div className="grid grid-cols-4 gap-2 pt-1">
                        {isRunning ? (
                          <button
                            disabled={!!busy}
                            onClick={() => handleServiceAction(svc, "stop")}
                            className="inline-flex items-center justify-center gap-1 py-2 rounded-xl text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200 active:bg-rose-100 disabled:opacity-50"
                          >
                            <Square className="w-3.5 h-3.5" />
                            停止
                          </button>
                        ) : (
                          <button
                            disabled={!!busy}
                            onClick={() => handleServiceAction(svc, "start")}
                            className="inline-flex items-center justify-center gap-1 py-2 rounded-xl text-xs font-semibold bg-emerald-600 text-white active:bg-emerald-700 disabled:opacity-50"
                          >
                            <Play className="w-3.5 h-3.5" />
                            启动
                          </button>
                        )}

                        <button
                          disabled={!!busy}
                          onClick={() => handleServiceAction(svc, "restart")}
                          className="inline-flex items-center justify-center gap-1 py-2 rounded-xl text-xs font-semibold bg-[#eff6ff] text-[#007acc] border border-[#bfdbfe] active:bg-[#dbeafe] disabled:opacity-50"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${busy === "restart" ? "animate-spin" : ""}`} />
                          重启
                        </button>

                        <button
                          onClick={() => onOpenTerminal(svc.id)}
                          className="inline-flex items-center justify-center gap-1 py-2 rounded-xl text-xs font-semibold bg-[#f3f4f6] text-[#1f2937] border border-[#e5e7eb] active:bg-[#e5e7eb]"
                        >
                          <TerminalSquare className="w-3.5 h-3.5 text-[#007acc]" />
                          终端
                        </button>

                        <button
                          onClick={() => onEditClick(svc)}
                          className="inline-flex items-center justify-center gap-1 py-2 rounded-xl text-xs font-semibold bg-[#f3f4f6] text-[#1f2937] border border-[#e5e7eb] active:bg-[#e5e7eb]"
                        >
                          <Pencil className="w-3.5 h-3.5 text-[#6b7280]" />
                          编辑
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* 2. Quick Access Tab */}
        {currentSection === "quick" && (
          <div className="w-full">
            <QuickAccessTab
              services={services}
              portProtoMap={portProtoMap}
              onRefreshPorts={onRefreshPorts}
            />
          </div>
        )}

        {/* 3. Performance Tab */}
        {currentSection === "performance" && (
          <div className="w-full">
            <PerformanceBoard
              system={system}
              services={services}
              historyByService={historyByService}
              metricsRange={metricsRange}
              onRangeChange={onRangeChange}
              onOpenTerminal={onOpenTerminal}
            />
          </div>
        )}

        {/* 4. Terminal Tab */}
        <div
          className={`flex flex-col ${
            currentSection === "terminal" ? "min-h-[calc(100vh-112px)]" : "hidden"
          }`}
        >
          {openTermIds.length === 0 ? (
            <div className="p-4 space-y-3">
              <div className="bg-white rounded-2xl border border-[#e5e7eb] p-5 text-center space-y-2">
                <TerminalSquare className="w-8 h-8 text-[#007acc] mx-auto" />
                <div className="font-semibold text-sm text-[#111827]">
                  尚未打开服务终端
                </div>
                <div className="text-xs text-[#6b7280]">
                  选择下方服务即可查看实时输出与发送命令
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                {services.map((svc) => {
                  const run = svc.is_alive || svc.status === "running";
                  return (
                    <button
                      key={svc.id}
                      onClick={() => onOpenTerminal(svc.id)}
                      className="flex items-center gap-2 p-3 rounded-xl bg-white border border-[#e5e7eb] active:bg-[#f3f4f6] text-left"
                    >
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${
                          run ? "bg-emerald-500" : "bg-slate-300"
                        }`}
                      />
                      <span className="text-xs font-medium truncate">
                        {svc.config.name}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <>
              <div className="shrink-0 bg-white border-b border-[#e5e7eb] px-2 py-1.5 flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                {openTermIds.map((sid) => {
                  const svc = serviceMap[sid];
                  const isAct = activeTermId === sid;
                  const isRun = svc?.is_alive || svc?.status === "running";
                  return (
                    <div
                      key={sid}
                      onClick={() => setActiveTab(`term:${sid}`)}
                      className={`inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1.5 rounded-lg text-xs font-medium border shrink-0 max-w-[170px] ${
                        isAct
                          ? "bg-[#eff6ff] text-[#007acc] border-[#93c5fd]"
                          : "bg-[#f3f4f6] text-[#4b5563] border-transparent"
                      }`}
                    >
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${
                          isRun ? "bg-emerald-500" : "bg-slate-400"
                        }`}
                      />
                      <span className="truncate">{svc?.config.name || "终端"}</span>
                      <button
                        onClick={(e) => onCloseTerminalTab(e, sid)}
                        className="p-0.5 rounded active:bg-[#d1d5db]"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
              <div className="flex-1 min-h-[calc(100vh-156px)] h-[calc(100vh-156px)] relative">
                {openTermIds.map((sid) => (
                  <TerminalTab
                    key={sid}
                    serviceId={sid}
                    service={serviceMap[sid]}
                    visible={currentSection === "terminal" && activeTermId === sid}
                    notify={notify}
                  />
                ))}
              </div>
            </>
          )}
        </div>

        {/* 5. More Tab: Automations / Screen Monitor / UI Mode Settings */}
        {currentSection === "more" && (
          <div className="flex flex-col flex-1">
            <div className="sticky top-[calc(env(safe-area-inset-top,0px)+54px)] z-20 shrink-0 bg-white border-b border-[#e5e7eb] px-3 py-2 flex items-center gap-2">
              {(
                [
                  ["automations", "自动化", Clock],
                  ["screen", "屏幕监视", Monitor],
                  ["settings", "界面模式", Settings2],
                ] as const
              ).map(([id, label, Icon]) => (
                <button
                  key={id}
                  onClick={() => {
                    setMoreSubTab(id);
                    if (id === "automations") setActiveTab("automations");
                    else if (id === "screen") setActiveTab("screen");
                    else setActiveTab("more");
                  }}
                  className={`flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-xs font-semibold transition ${
                    effectiveMoreSub === id
                      ? "bg-[#007acc] text-white"
                      : "bg-[#f3f4f6] text-[#4b5563]"
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {label}
                </button>
              ))}
            </div>

            <div className="flex-1">
              {effectiveMoreSub === "automations" && (
                <AutomationTab services={services} notify={notify} />
              )}
              {effectiveMoreSub === "screen" && <ScreenMonitor />}
              {effectiveMoreSub === "settings" && (
                <div className="p-4 space-y-4">
                  <div className="bg-white rounded-2xl border border-[#e5e7eb] p-4 space-y-3 shadow-xs">
                    <div className="flex items-center gap-2">
                      <Smartphone className="w-4 h-4 text-[#007acc]" />
                      <h3 className="text-sm font-semibold text-[#111827]">
                        界面模式与自动切换设置
                      </h3>
                    </div>
                    <div className="text-xs text-[#6b7280] space-y-1 bg-[#f8fafc] rounded-xl p-3 border border-[#e5e7eb]">
                      <div>
                        <span className="text-[#4b5563] font-medium">HTTP Header 检测结果：</span>
                        {clientCtx.reason}
                      </div>
                      <div>
                        <span className="text-[#4b5563] font-medium">建议模式：</span>
                        {clientCtx.suggested_mode === "mobile" ? "手机代理优化版" : "桌面完整版"}
                      </div>
                      <div>
                        <span className="text-[#4b5563] font-medium">当前偏好：</span>
                        {uiModePref === "auto"
                          ? "自动跟随 HTTP Header"
                          : uiModePref === "mobile"
                          ? "已手动锁定手机版（已记录）"
                          : "已手动锁定桌面版（已记录）"}
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-2 pt-1">
                      {(
                        [
                          ["auto", "自动切换"],
                          ["mobile", "锁定手机版"],
                          ["desktop", "锁定桌面版"],
                        ] as const
                      ).map(([pref, label]) => (
                        <button
                          key={pref}
                          onClick={() => onChangeUiMode(pref)}
                          className={`py-2.5 rounded-xl text-xs font-semibold border transition ${
                            uiModePref === pref
                              ? "bg-[#007acc] text-white border-[#007acc]"
                              : "bg-white text-[#374151] border-[#d1d5db] active:bg-[#f3f4f6]"
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </main>

      {/* Sticky Bottom Tab Navigation (zero WKWebView bottom gap) */}
      <nav className="sticky bottom-0 z-30 mt-auto shrink-0 bg-white border-t border-[#e5e7eb] px-1 pt-1.5 pb-[max(10px,env(safe-area-inset-bottom))] grid grid-cols-5">
        {(
          [
            ["services", "服务", LayoutGrid, () => setActiveTab("services")],
            ["quick", "快捷", Globe, () => setActiveTab("quick")],
            ["performance", "性能", Activity, () => setActiveTab("performance")],
            [
              "terminal",
              "终端",
              TerminalSquare,
              () => setActiveTab(activeTermId ? `term:${activeTermId}` : "terminal"),
            ],
            ["more", "更多", Settings2, () => setActiveTab("more")],
          ] as const
        ).map(([id, label, Icon, onClick]) => {
          const active = currentSection === id;
          return (
            <button
              key={id}
              onClick={onClick}
              className={`relative flex flex-col items-center justify-center gap-0.5 py-1 rounded-xl transition ${
                active ? "text-[#007acc] font-semibold" : "text-[#6b7280]"
              }`}
            >
              <div className="relative">
                <Icon className="w-5 h-5" />
                {id === "terminal" && openTermIds.length > 0 && (
                  <span className="absolute -top-1.5 -right-2.5 min-w-[16px] h-4 px-1 rounded-full bg-[#007acc] text-white text-[10px] font-bold flex items-center justify-center">
                    {openTermIds.length}
                  </span>
                )}
              </div>
              <span className="text-[11px] leading-tight">{label}</span>
            </button>
          );
        })}
      </nav>

      {/* Process Manager Modal (Bypass management) */}
      {procModalSvc && (
        <ProcessManagerModal
          svc={procModalSvc}
          onClose={() => {
            setProcModalSvcId(null);
            onRefresh();
          }}
        />
      )}
    </div>
  );
};
