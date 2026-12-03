import React, { useEffect, useRef, useState } from "react";
import {
  GripVertical,
  Play,
  Square,
  RotateCw,
  TerminalSquare,
  Pencil,
  Trash2,
  ShieldCheck,
  Clock,
  Hand,
  Layers,
  Search,
  Plus,
  RefreshCw,
  Zap,
} from "lucide-react";
import { api } from "../api";
import { ProcessManagerModal } from "./ProcessTreePanel";
import type { ServiceSnapshot, StartMode } from "../types";

interface Props {
  services: ServiceSnapshot[];
  portProtoMap: Record<string, "http" | "https" | null>;
  onReorder: (newOrderedIds: string[]) => void;
  onOpenTerminal: (serviceId: string) => void;
  onAddClick: () => void;
  onEditClick: (svc: ServiceSnapshot) => void;
  onRefresh: () => void;
  notify: (msg: string, kind?: "success" | "error" | "info") => void;
}

function formatDuration(startedAt: number | null): string {
  if (!startedAt) return "";
  const diff = Math.max(0, Math.floor(Date.now() / 1000 - startedAt));
  const h = Math.floor(diff / 3600);
  const m = Math.floor((diff % 3600) / 60);
  const s = diff % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  if (m > 0) return `${m}m ${String(s).padStart(2, "0")}s`;
  return `${s}s`;
}

function formatNextRun(nextTs: number | null): string {
  if (!nextTs) return "";
  const diff = Math.round(nextTs - Date.now() / 1000);
  if (diff <= 0) return "即将执行";
  if (diff < 60) return `${diff}秒后`;
  const d = new Date(nextTs * 1000);
  return `${String(d.getHours()).padStart(2, "0")}:${String(
    d.getMinutes()
  ).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
}

function describeSchedule(svc: ServiceSnapshot): string {
  const s = svc.config.schedule;
  if (s.schedule_type === "on_boot") return "随看板启动";
  if (s.schedule_type === "at_time") {
    if (s.time_mode === "daily") return `每日 ${s.daily_time}`;
    return `单次 ${s.once_at.replace("T", " ")}`;
  }
  const secs = s.interval_seconds;
  if (secs % 3600 === 0) return `每 ${secs / 3600} 小时`;
  if (secs % 60 === 0) return `每 ${secs / 60} 分钟`;
  return `每 ${secs} 秒`;
}

export const ServiceList: React.FC<Props> = ({
  services,
  portProtoMap,
  onReorder,
  onOpenTerminal,
  onAddClick,
  onEditClick,
  onRefresh,
  notify,
}) => {
  const [search, setSearch] = useState("");
  const [modeFilter, setModeFilter] = useState<"all" | "running" | StartMode>("all");
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const [busyMap, setBusyMap] = useState<Record<string, string>>({});
  const [globalBusy, setGlobalBusy] = useState<string | null>(null);
  const [procModalSvcId, setProcModalSvcId] = useState<string | null>(null);
  const filterGroupRef = useRef<HTMLDivElement | null>(null);
  const [filterWidth, setFilterWidth] = useState<number>(0);

  useEffect(() => {
    const el = filterGroupRef.current;
    if (!el) return;
    const update = () => setFilterWidth(el.offsetWidth);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const setItemBusy = (id: string, action: string | null) => {
    setBusyMap((prev) => {
      const next = { ...prev };
      if (action) next[id] = action;
      else delete next[id];
      return next;
    });
  };

  const handleAction = async (
    e: React.MouseEvent,
    svc: ServiceSnapshot,
    action: "start" | "stop" | "restart" | "delete"
  ) => {
    e.stopPropagation();
    if (action === "delete") {
      if (!window.confirm(`确定删除服务「${svc.config.name}」吗？若正在运行将同时关闭其所有子进程。`)) {
        return;
      }
    }
    setItemBusy(svc.id, action);
    try {
      if (action === "start") {
        await api.startService(svc.id);
        notify(`已启动「${svc.config.name}」`, "success");
      } else if (action === "stop") {
        await api.stopService(svc.id);
        notify(`已结束「${svc.config.name}」及所有子进程`, "info");
      } else if (action === "restart") {
        await api.restartService(svc.id);
        notify(`已重启「${svc.config.name}」`, "success");
      } else if (action === "delete") {
        await api.deleteService(svc.id);
        notify(`已删除「${svc.config.name}」`, "info");
      }
      onRefresh();
    } catch (err: any) {
      notify(err.message || "操作失败", "error");
    } finally {
      setItemBusy(svc.id, null);
    }
  };

  const handleGlobalKeepAlive = async (mode: "start-missing" | "restart-all") => {
    if (
      mode === "restart-all" &&
      !window.confirm("确定重启全部「维持」服务吗？所有正在运行的维持服务子进程将被彻底杀死后重新拉起，未启动的也会一并启动。")
    ) {
      return;
    }
    setGlobalBusy(mode);
    try {
      if (mode === "start-missing") {
        const res = await api.startMissingKeepAlive();
        notify(
          `启动维持完成：补启动 ${res.started} 项（原有 ${res.already_running} 项已在运行）`,
          "success"
        );
      } else {
        const res = await api.restartAllKeepAlive();
        notify(
          `重启维持完成：重启 ${res.restarted} 项，新启动 ${res.started} 项`,
          "success"
        );
      }
      onRefresh();
    } catch (err: any) {
      notify(err.message || "全局维持操作失败", "error");
    } finally {
      setGlobalBusy(null);
    }
  };

  // Drag & Drop Sorting (only active when not filtering)
  const isFiltered = search.trim() !== "" || modeFilter !== "all";

  const handleDrop = (targetId: string) => {
    if (!draggingId || draggingId === targetId || isFiltered) {
      setDraggingId(null);
      setDragOverId(null);
      return;
    }
    const ids = services.map((s) => s.id);
    const fromIdx = ids.indexOf(draggingId);
    const toIdx = ids.indexOf(targetId);
    if (fromIdx === -1 || toIdx === -1) return;

    const nextIds = [...ids];
    const [moved] = nextIds.splice(fromIdx, 1);
    nextIds.splice(toIdx, 0, moved);

    setDraggingId(null);
    setDragOverId(null);
    onReorder(nextIds);
  };

  const filteredServices = services.filter((svc) => {
    if (modeFilter === "running") {
      if (!(svc.is_alive || svc.status === "running")) return false;
    } else if (modeFilter !== "all") {
      if (svc.config.start_mode !== modeFilter) return false;
    }
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      svc.config.name.toLowerCase().includes(q) ||
      svc.config.bat_path.toLowerCase().includes(q) ||
      (svc.config.notes || "").toLowerCase().includes(q)
    );
  });

  const keepAliveTotal = services.filter((s) => s.config.start_mode === "keep_alive").length;
  const keepAliveRunning = services.filter(
    (s) => s.config.start_mode === "keep_alive" && (s.is_alive || s.status === "running")
  ).length;

  return (
    <div className="h-full flex flex-col p-5 gap-4 overflow-hidden bg-[#f8f8f8]">
      {/* Action Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            onClick={onAddClick}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md text-sm font-medium bg-[#007acc] hover:bg-[#0066b8] text-white shadow-sm transition"
          >
            <Plus className="w-4 h-4 stroke-[2.5]" />
            添加批处理
          </button>

          <div className="h-6 w-px bg-[#d4d4d4] mx-1 hidden sm:block" />

          {/* Global Keep-Alive Controls */}
          <button
            onClick={() => handleGlobalKeepAlive("start-missing")}
            disabled={!!globalBusy || keepAliveTotal === 0}
            title="把目前未启动的维持服务全部补启动（已在运行的不受影响）"
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100 disabled:opacity-40 transition"
          >
            <Zap className="w-4 h-4 text-emerald-600" />
            <span>启动维持</span>
            <span className="px-1.5 py-0.5 rounded bg-emerald-200/70 text-emerald-800 tabular-nums font-semibold">
              {keepAliveRunning}/{keepAliveTotal}
            </span>
          </button>

          <button
            onClick={() => handleGlobalKeepAlive("restart-all")}
            disabled={!!globalBusy || keepAliveTotal === 0}
            title="杀死所有维持服务的全部进程树并重启，未启动的维持服务也会一并启动"
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md text-xs font-medium bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100 disabled:opacity-40 transition"
          >
            <RefreshCw
              className={`w-4 h-4 text-amber-600 ${
                globalBusy === "restart-all" ? "animate-spin" : ""
              }`}
            />
            <span>重启维持</span>
          </button>
        </div>

        {/* Right: Mode Filter Pills */}
        <div
          ref={filterGroupRef}
          className="flex items-center bg-[#eeeeee] border border-[#d4d4d4] rounded-md p-0.5 text-xs ml-auto"
        >
          {[
            { id: "all", label: `全部 (${services.length})` },
            {
              id: "running",
              label: `运行中 (${
                services.filter((s) => s.is_alive || s.status === "running").length
              })`,
            },
            { id: "keep_alive", label: "维持" },
            { id: "scheduled", label: "计划" },
            { id: "manual", label: "手动" },
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => setModeFilter(tab.id as any)}
              className={`px-2.5 py-1 rounded font-medium transition ${
                modeFilter === tab.id
                  ? "bg-white text-[#007acc] shadow-sm"
                  : "text-[#616161] hover:text-[#1f2328]"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Second Row: Helper Tip (Left) + Keyword Search (Right) */}
      <div className="flex flex-wrap items-center justify-between gap-3 text-[11px] text-[#616161] px-1 shrink-0">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span>
            提示：双击任意服务行即可打开其专属命令行交互标签页（关闭标签页不影响后台运行）；左侧手柄可上下拖动排序。
          </span>
          {isFiltered && (
            <span className="text-amber-700 font-medium">
              （当前处于搜索/筛选状态，清除筛选后可拖拽排序）
            </span>
          )}
        </div>

        <div
          className="relative ml-auto shrink-0"
          style={{ width: filterWidth > 0 ? `${filterWidth}px` : "16rem" }}
        >
          <Search className="w-4 h-4 text-[#8c8c8c] absolute left-3 top-2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索服务名 / 路径 / 备注..."
            className="w-full bg-white border border-[#d0d7de] rounded-md pl-9 pr-3 py-1.5 text-xs text-[#1f2328] placeholder:text-[#8c8c8c] focus:outline-none focus:border-[#007acc]"
          />
        </div>
      </div>

      {/* Service Rows List */}
      <div className="flex-1 overflow-y-auto space-y-2 pr-1">
        {filteredServices.length === 0 ? (
          <div className="h-64 flex flex-col items-center justify-center border border-dashed border-[#d0d7de] rounded-lg bg-white text-[#616161] gap-3">
            <TerminalSquare className="w-10 h-10 text-[#b0b8c1]" />
            <div className="text-sm">
              {services.length === 0
                ? "暂未注册任何批处理服务，点击左上角「添加批处理」开始管理"
                : "没有符合当前筛选条件的服务"}
            </div>
          </div>
        ) : (
          filteredServices.map((svc) => {
            const isSelf = svc.id === "__self__";
            const isRunning = svc.is_alive || svc.status === "running";
            const isTransition =
              svc.status === "starting" ||
              svc.status === "stopping" ||
              svc.status === "restarting";
            const busy = busyMap[svc.id];

            return (
              <div
                key={svc.id}
                draggable={!isFiltered && !isSelf}
                onDragStart={() => !isSelf && setDraggingId(svc.id)}
                onDragOver={(e) => {
                  if (!isFiltered && !isSelf) {
                    e.preventDefault();
                    if (dragOverId !== svc.id) setDragOverId(svc.id);
                  }
                }}
                onDragLeave={() => {
                  if (dragOverId === svc.id) setDragOverId(null);
                }}
                onDrop={() => !isSelf && handleDrop(svc.id)}
                onDragEnd={() => {
                  setDraggingId(null);
                  setDragOverId(null);
                }}
                onDoubleClick={() => onOpenTerminal(svc.id)}
                className={`group flex flex-wrap lg:flex-nowrap items-center justify-between gap-4 px-4 py-3 rounded-lg border transition select-none cursor-pointer ${
                  dragOverId === svc.id && draggingId !== svc.id
                    ? "border-[#007acc] bg-[#eef6ff]"
                    : isRunning
                    ? "bg-white border-[#d0d7de] hover:border-emerald-400 shadow-[0_1px_2px_rgba(0,0,0,0.03)]"
                    : "bg-white/80 border-[#e5e5e5] hover:border-[#b0b8c1]"
                } ${draggingId === svc.id ? "opacity-45" : ""}`}
              >
                {/* Left: Drag Handle + Status Dot + Name & Path */}
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <div
                    className={`text-[#b0b8c1] group-hover:text-[#616161] ${
                      isFiltered ? "opacity-25 cursor-not-allowed" : "cursor-grab active:cursor-grabbing"
                    }`}
                    title={isFiltered ? "清除筛选后可拖拽排序" : "按住拖动调整顺序"}
                  >
                    <GripVertical className="w-4 h-4" />
                  </div>

                  {/* Status Badge */}
                  <div className="w-24 shrink-0">
                    {svc.status === "restarting" || busy === "restart" ? (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-sky-50 text-sky-700 border border-sky-200">
                        <RotateCw className="w-3 h-3 animate-spin" />
                        重启中
                      </span>
                    ) : svc.status === "starting" || busy === "start" ? (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                        <RotateCw className="w-3 h-3 animate-spin" />
                        启动中
                      </span>
                    ) : svc.status === "stopping" || busy === "stop" ? (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-amber-50 text-amber-700 border border-amber-200">
                        <RotateCw className="w-3 h-3 animate-spin" />
                        停止中
                      </span>
                    ) : isRunning ? (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                        <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                        运行中
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-[#f3f3f3] text-[#616161] border border-[#e0e0e0]">
                        <span className="w-2 h-2 rounded-full bg-[#9ca3af]" />
                        已停止
                      </span>
                    )}
                  </div>

                  {/* Title, Notes & Bat Path */}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold text-sm text-[#1f2328] truncate">
                        {svc.config.name}
                      </span>
                      {svc.config.notes && (
                        <span className="text-xs px-2 py-0.5 rounded bg-[#f0f2f5] text-[#424242] truncate max-w-xs">
                          {svc.config.notes}
                        </span>
                      )}
                      {isRunning &&
                        svc.listening_ports &&
                        svc.listening_ports.length > 0 &&
                        svc.listening_ports.map((port) => {
                          const proto = portProtoMap[String(port)];
                          const isWeb = proto === "http" || proto === "https";
                          return (
                            <button
                              key={port}
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                if (isWeb) {
                                  window.open(
                                    `${proto}://127.0.0.1:${port}`,
                                    "_blank",
                                    "noopener,noreferrer"
                                  );
                                }
                              }}
                              title={
                                isWeb
                                  ? `${proto.toUpperCase()} 可连通 (${port})，点击在浏览器打开`
                                  : `进程正在监听端口 ${port}（非 HTTP/HTTPS 或暂未响应）`
                              }
                              className={`text-[11px] font-mono px-1.5 py-0.5 rounded border tabular-nums transition ${
                                isWeb
                                  ? "bg-[#007acc] text-white border-[#0066b8] hover:bg-[#0066b8] cursor-pointer shadow-sm"
                                  : "bg-[#f5f9ff] text-[#8ab4e0] border-[#e2ecf7] cursor-default"
                              }`}
                            >
                              :{port}
                            </button>
                          );
                        })}
                      {isRunning && svc.started_at && (
                        <span className="text-[11px] text-emerald-700 tabular-nums">
                          已运行 {formatDuration(svc.started_at)}
                        </span>
                      )}
                    </div>
                    <div className="text-xs font-mono text-[#616161] truncate mt-0.5">
                      {svc.config.bat_path}
                      {svc.config.args ? ` ${svc.config.args}` : ""}
                    </div>
                  </div>
                </div>

                {/* Middle: Start Mode & Process Tree Count & Live 2s Metrics */}
                <div className="flex flex-wrap items-center gap-3 shrink-0">
                  {/* Start Mode Badge */}
                  <div className="w-36">
                    {svc.config.start_mode === "keep_alive" && (
                      <div className="flex flex-col">
                        <span
                          className={`inline-flex items-center gap-1 text-xs font-medium ${
                            svc.keep_alive_active ? "text-emerald-700" : "text-[#616161]"
                          }`}
                        >
                          <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                          维持 {svc.keep_alive_active ? "· 守护中" : "· 待启动"}
                        </span>
                        {svc.next_run_at && !isRunning && (
                          <span className="text-[11px] text-amber-700 tabular-nums">
                            {formatNextRun(svc.next_run_at)}自动拉起
                          </span>
                        )}
                      </div>
                    )}

                    {svc.config.start_mode === "scheduled" && (
                      <div className="flex flex-col">
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-violet-700">
                          <Clock className="w-3.5 h-3.5 text-violet-600" />
                          {describeSchedule(svc)}
                        </span>
                        {svc.next_run_at && (
                          <span className="text-[11px] text-[#616161] tabular-nums">
                            下次: {formatNextRun(svc.next_run_at)}
                          </span>
                        )}
                        <span className="text-[11px] text-[#616161] tabular-nums">
                          已运行 {svc.run_count ?? 0} 次
                          {svc.avg_duration_sec && svc.avg_duration_sec > 0
                            ? ` · 均 ${
                                svc.avg_duration_sec >= 60
                                  ? `${Math.floor(svc.avg_duration_sec / 60)}m${Math.round(
                                      svc.avg_duration_sec % 60
                                    )}s`
                                  : `${svc.avg_duration_sec.toFixed(1)}s`
                              }`
                            : ""}
                        </span>
                      </div>
                    )}

                    {svc.config.start_mode === "manual" && (
                      <span className="inline-flex items-center gap-1 text-xs text-[#616161]">
                        <Hand className="w-3.5 h-3.5 text-[#8c8c8c]" />
                        手动启动
                      </span>
                    )}
                  </div>

                  {/* Process Tree Count + Metrics Capsule */}
                  <div className="hidden xl:flex items-center gap-3 bg-[#f6f8fa] border border-[#e1e4e8] rounded-md px-3 py-1.5 text-xs tabular-nums w-72 justify-between">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setProcModalSvcId(svc.id);
                      }}
                      className="flex items-center gap-1 text-[#007acc] font-medium hover:underline cursor-pointer"
                      title="点击打开进程管理 & Bypass 面板"
                    >
                      <Layers className="w-3.5 h-3.5 text-[#616161]" />
                      <span>{svc.process_count} 进程</span>
                    </button>
                    <div className="text-[#57606a]">
                      CPU{" "}
                      <span
                        className={
                          svc.metrics.cpu_percent > 30
                            ? "text-amber-700 font-semibold"
                            : "text-[#1f2328] font-medium"
                        }
                      >
                        {svc.metrics.cpu_percent.toFixed(1)}%
                      </span>
                    </div>
                    <div className="text-[#57606a]">
                      <span className="text-[#1f2328] font-medium">
                        {svc.metrics.memory_mb.toFixed(1)}
                      </span>{" "}
                      MB
                    </div>
                  </div>
                </div>

                {/* Right: Action Buttons */}
                <div
                  className="flex items-center gap-1.5 shrink-0"
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  <button
                    onClick={(e) => handleAction(e, svc, "start")}
                    disabled={isSelf || isRunning || isTransition || !!busy}
                    title={isSelf ? "看板自身不可在此启动" : "启动批处理"}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100 disabled:opacity-40 disabled:cursor-not-allowed transition"
                  >
                    {busy === "start" || svc.status === "starting" ? (
                      <>
                        <RotateCw className="w-3.5 h-3.5 animate-spin" />
                        正在启动
                      </>
                    ) : (
                      <>
                        <Play className="w-3.5 h-3.5" />
                        启动
                      </>
                    )}
                  </button>

                  <button
                    onClick={(e) => handleAction(e, svc, "restart")}
                    disabled={isSelf || !isRunning || isTransition || !!busy}
                    title={
                      isSelf
                        ? "请使用右上角「重启看板」"
                        : !isRunning
                        ? "服务未启动"
                        : "彻底杀死全部关联进程后重新执行该批处理"
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-xs font-medium bg-[#eef6ff] text-[#007acc] border border-[#cce4ff] hover:bg-[#dceeff] disabled:opacity-40 disabled:cursor-not-allowed transition"
                  >
                    <RotateCw
                      className={`w-3.5 h-3.5 ${
                        busy === "restart" || svc.status === "restarting" ? "animate-spin" : ""
                      }`}
                    />
                    {busy === "restart" || svc.status === "restarting" ? "正在重启" : "重启"}
                  </button>

                  <button
                    onClick={(e) => handleAction(e, svc, "stop")}
                    disabled={isSelf || !isRunning || isTransition || !!busy}
                    title={isSelf ? "看板自身不可在此结束" : "结束服务并杀死所有关联子进程"}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-xs font-medium bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100 disabled:opacity-40 disabled:cursor-not-allowed transition"
                  >
                    {busy === "stop" || svc.status === "stopping" ? (
                      <>
                        <RotateCw className="w-3.5 h-3.5 animate-spin" />
                        正在结束
                      </>
                    ) : (
                      <>
                        <Square className="w-3.5 h-3.5" />
                        结束
                      </>
                    )}
                  </button>

                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenTerminal(svc.id);
                    }}
                    title="打开命令行回显与交互标签页"
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-xs font-medium bg-[#f3f3f3] text-[#1f2328] hover:bg-[#e5e5e5] border border-[#d0d7de] transition"
                  >
                    <TerminalSquare className="w-3.5 h-3.5 text-[#007acc]" />
                    回显
                  </button>

                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      if (!isSelf) onEditClick(svc);
                    }}
                    disabled={isSelf}
                    title={isSelf ? "内置服务不可编辑" : "编辑服务配置"}
                    className="p-1.5 rounded-md text-[#616161] hover:text-[#1f2328] hover:bg-[#eeeeee] disabled:opacity-35 disabled:cursor-not-allowed transition"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>

                  <button
                    onClick={(e) => handleAction(e, svc, "delete")}
                    disabled={isSelf || !!busy}
                    title={isSelf ? "内置服务不可删除" : "删除服务"}
                    className="p-1.5 rounded-md text-[#616161] hover:text-rose-600 hover:bg-rose-50 disabled:opacity-35 disabled:cursor-not-allowed transition"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      <ProcessManagerModal
        svc={services.find((s) => s.id === procModalSvcId) || null}
        onClose={() => setProcModalSvcId(null)}
      />
    </div>
  );
};
