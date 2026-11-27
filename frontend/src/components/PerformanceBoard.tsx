import React, { useMemo, useState } from "react";
import {
  Activity,
  ArrowDown,
  ArrowDownWideNarrow,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Cpu,
  HardDrive,
  Layers,
  LayoutGrid,
  MemoryStick,
  RotateCw,
  Square,
  Table2,
  TerminalSquare,
} from "lucide-react";
import { api } from "../api";
import type { MetricsPoint, ServiceSnapshot, SystemOverview } from "../types";
import type { MetricsRange } from "../App";

interface Props {
  system: SystemOverview;
  services: ServiceSnapshot[];
  historyByService: Record<string, MetricsPoint[]>;
  metricsRange: MetricsRange;
  onRangeChange: (r: MetricsRange) => void;
  onOpenTerminal: (serviceId: string) => void;
}

type SortKey = "cpu" | "memory" | "disk" | "disk_read" | "disk_write" | "procs" | "name" | "status" | "default";
type MetricKind = "cpu" | "mem" | "disk";
type ViewMode = "charts" | "table";

const PALETTE = [
  "#007acc", // VS Code blue
  "#059669", // emerald
  "#7c3aed", // violet
  "#d97706", // amber
  "#db2777", // pink
  "#0284c7", // sky
  "#dc2626", // red
  "#16a34a", // green
  "#4f46e5", // indigo
  "#9333ea", // purple
];

function formatTimeShort(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts * 1000);
  return `${String(d.getHours()).padStart(2, "0")}:${String(
    d.getMinutes()
  ).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
}

function niceBounds(rawMin: number, rawMax: number, minSpanFloor: number): { min: number; max: number } {
  if (!Number.isFinite(rawMin) || !Number.isFinite(rawMax) || rawMax < rawMin) {
    return { min: 0, max: minSpanFloor };
  }
  const span = rawMax - rawMin;
  if (span < minSpanFloor * 0.25) {
    const pad = Math.max(minSpanFloor * 0.5, rawMax * 0.1);
    const min = Math.max(0, rawMin - pad);
    const max = Math.max(min + minSpanFloor, rawMax + pad);
    return { min, max };
  }
  const pad = span * 0.12;
  const min = Math.max(0, rawMin - pad);
  const max = rawMax + pad;
  return { min, max: Math.max(min + 0.01, max) };
}

function formatAxisTick(v: number, unit: string): string {
  if (v === 0) return "0";
  if (unit === "%" || unit === "MB") {
    return v >= 10 ? v.toFixed(0) : v.toFixed(1);
  }
  return v >= 10 ? v.toFixed(1) : v.toFixed(2);
}

interface SparkAreaProps {
  points: MetricsPoint[];
  extractor: (p: MetricsPoint) => number;
  color: string;
  fixedMin: number;
  fixedMax: number;
  unit: string;
  label: string;
}

const SparkAreaChart: React.FC<SparkAreaProps> = ({
  points,
  extractor,
  color,
  fixedMin,
  fixedMax,
  unit,
  label,
}) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const svgW = 240;
  const svgH = 64;
  const padT = 6;
  const padB = 4;
  const plotW = svgW;
  const plotH = svgH - padT - padB;

  const sliced = useMemo(() => points.slice(-60), [points]);
  const values = useMemo(() => sliced.map(extractor), [sliced, extractor]);

  const { pathLine, pathArea, coords } = useMemo(() => {
    if (values.length === 0) {
      return { pathLine: "", pathArea: "", coords: [] as { x: number; y: number }[] };
    }
    const pts = values.length === 1 ? [values[0], values[0]] : values;
    const stepX = plotW / Math.max(1, pts.length - 1);
    const span = Math.max(0.0001, fixedMax - fixedMin);
    const c = pts.map((v, i) => {
      const x = i * stepX;
      const ratio = Math.min(1, Math.max(0, (v - fixedMin) / span));
      const y = padT + (1 - ratio) * plotH;
      return { x, y };
    });
    const line = c
      .map((pt, idx) => `${idx === 0 ? "M" : "L"}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`)
      .join(" ");
    const area = `${line} L${c[c.length - 1].x.toFixed(1)},${(padT + plotH).toFixed(
      1
    )} L0,${(padT + plotH).toFixed(1)} Z`;
    return { pathLine: line, pathArea: area, coords: c };
  }, [values, fixedMin, fixedMax, plotW, plotH]);

  const gradId = useMemo(
    () => `grad-${color.replace("#", "")}-${Math.random().toString(36).slice(2, 7)}`,
    [color]
  );

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (values.length === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const norm = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const idx = Math.min(values.length - 1, Math.max(0, Math.round(norm * (values.length - 1))));
    setHoverIdx(idx);
  };

  const yTicks = [1, 0.5, 0];
  const activeCoord =
    hoverIdx !== null && coords[hoverIdx] ? coords[hoverIdx] : null;
  const activeVal = hoverIdx !== null ? values[hoverIdx] : null;
  const activeTs = hoverIdx !== null && sliced[hoverIdx] ? sliced[hoverIdx].ts : 0;

  return (
    <div className="relative w-full h-[68px] flex items-stretch gap-1.5">
      {/* Independent HTML Y-Axis Labels (Never Stretched when 1/2/4/8 cols change) */}
      <div className="flex flex-col justify-between items-end text-[9.5px] text-[#616161] tabular-nums py-0.5 shrink-0 min-w-[28px] select-none">
        {yTicks.map((ratio) => {
          const tickVal = fixedMin + (fixedMax - fixedMin) * ratio;
          return (
            <span key={ratio} className="leading-none">
              {formatAxisTick(tickVal, unit)}
            </span>
          );
        })}
      </div>

      {/* Full-Width Stretched SVG Plot */}
      <div className="relative flex-1 min-w-0">
        <svg
          viewBox={`0 0 ${svgW} ${svgH}`}
          preserveAspectRatio="none"
          className="w-full h-full overflow-visible"
          onMouseMove={handleMouseMove}
          onMouseLeave={() => setHoverIdx(null)}
        >
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity="0.22" />
              <stop offset="100%" stopColor={color} stopOpacity="0.02" />
            </linearGradient>
          </defs>

          {yTicks.map((ratio) => {
            const y = padT + (1 - ratio) * plotH;
            return (
              <line
                key={ratio}
                x1={0}
                x2={svgW}
                y1={y}
                y2={y}
                stroke="rgba(0,0,0,0.08)"
                strokeDasharray={ratio === 0 ? undefined : "3 3"}
                vectorEffect="non-scaling-stroke"
              />
            );
          })}

          {pathArea && <path d={pathArea} fill={`url(#${gradId})`} />}
          {pathLine && (
            <path
              d={pathLine}
              fill="none"
              stroke={color}
              strokeWidth="1.7"
              vectorEffect="non-scaling-stroke"
            />
          )}

          {activeCoord && (
            <line
              x1={activeCoord.x}
              x2={activeCoord.x}
              y1={padT}
              y2={padT + plotH}
              stroke="#007acc"
              strokeWidth="1"
              strokeDasharray="2 2"
              vectorEffect="non-scaling-stroke"
            />
          )}
        </svg>

        {/* Top-layer Floating Tooltip */}
        {hoverIdx !== null && activeVal !== null && activeCoord && (
          <div
            className="absolute z-50 pointer-events-none bg-white/95 backdrop-blur-sm border border-[#d0d7de] rounded-md shadow-lg px-2.5 py-1.5 text-[11px] text-[#1f2328] whitespace-nowrap tabular-nums"
            style={{
              left: `${Math.min(78, Math.max(18, (activeCoord.x / svgW) * 100))}%`,
              top: "-6px",
              transform: "translate(-50%, -100%)",
            }}
          >
            <div className="text-[10px] text-[#616161]">{formatTimeShort(activeTs)}</div>
            <div className="font-semibold" style={{ color }}>
              {label}: {activeVal.toFixed(unit === "%" || unit === "MB" ? 1 : 2)} {unit}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export const PerformanceBoard: React.FC<Props> = ({
  system,
  services,
  historyByService,
  metricsRange,
  onRangeChange,
  onOpenTerminal,
}) => {
  const [onlyRunning, setOnlyRunning] = useState<boolean>(
    () => localStorage.getItem("bd_perf_only_running") === "1"
  );
  const [compareMetric, setCompareMetric] = useState<MetricKind>(() => {
    const s = localStorage.getItem("bd_perf_compare_metric");
    return s === "cpu" || s === "mem" || s === "disk" ? s : "cpu";
  });
  const [sortBy, setSortBy] = useState<SortKey>(() => {
    const s = localStorage.getItem("bd_perf_sort_by");
    return s === "cpu" || s === "memory" || s === "disk" || s === "procs" || s === "default"
      ? s
      : "cpu";
  });
  const [sortDir, setSortDir] = useState<"desc" | "asc">(() => {
    return localStorage.getItem("bd_perf_sort_dir") === "asc" ? "asc" : "desc";
  });
  const [colsPerRow, setColsPerRow] = useState<1 | 2 | 4 | 8>(() => {
    const n = Number(localStorage.getItem("bd_perf_cols"));
    return n === 1 || n === 2 || n === 4 || n === 8 ? n : 2;
  });
  const [viewMode, setViewMode] = useState<ViewMode>(() => {
    return localStorage.getItem("bd_perf_view_mode") === "table" ? "table" : "charts";
  });
  const [visibleMetrics, setVisibleMetrics] = useState<{
    cpu: boolean;
    mem: boolean;
    disk: boolean;
  }>(() => {
    try {
      const raw = localStorage.getItem("bd_perf_visible_metrics");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && (parsed.cpu || parsed.mem || parsed.disk)) {
          return {
            cpu: Boolean(parsed.cpu),
            mem: Boolean(parsed.mem),
            disk: Boolean(parsed.disk),
          };
        }
      }
    } catch {
      // ignore
    }
    return { cpu: true, mem: true, disk: true };
  });
  const [expandedProcs, setExpandedProcs] = useState<Record<string, boolean>>({});
  const [tableBusy, setTableBusy] = useState<Record<string, string>>({});
  const [multiHoverIdx, setMultiHoverIdx] = useState<number | null>(null);

  const runTableAction = async (id: string, action: "restart" | "stop") => {
    setTableBusy((prev) => ({ ...prev, [id]: action }));
    try {
      if (action === "restart") await api.restartService(id);
      else await api.stopService(id);
    } finally {
      setTableBusy((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
    }
  };

  React.useEffect(() => {
    localStorage.setItem("bd_perf_visible_metrics", JSON.stringify(visibleMetrics));
  }, [visibleMetrics]);

  const toggleVisibleMetric = (key: "cpu" | "mem" | "disk") => {
    setVisibleMetrics((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      if (!next.cpu && !next.mem && !next.disk) return prev; // Keep at least 1 selected
      return next;
    });
  };

  const visibleMetricCount =
    (visibleMetrics.cpu ? 1 : 0) +
    (visibleMetrics.mem ? 1 : 0) +
    (visibleMetrics.disk ? 1 : 0);

  const toggleProcExpand = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    setExpandedProcs((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  React.useEffect(() => {
    localStorage.setItem("bd_perf_view_mode", viewMode);
  }, [viewMode]);

  React.useEffect(() => {
    localStorage.setItem("bd_perf_only_running", onlyRunning ? "1" : "0");
  }, [onlyRunning]);
  React.useEffect(() => {
    localStorage.setItem("bd_perf_compare_metric", compareMetric);
  }, [compareMetric]);
  React.useEffect(() => {
    localStorage.setItem("bd_perf_sort_by", sortBy);
  }, [sortBy]);
  React.useEffect(() => {
    localStorage.setItem("bd_perf_sort_dir", sortDir);
  }, [sortDir]);
  React.useEffect(() => {
    localStorage.setItem("bd_perf_cols", String(colsPerRow));
  }, [colsPerRow]);

  const handleTableHeaderSort = (key: SortKey) => {
    if (sortBy === key) {
      setSortDir((d) => (d === "desc" ? "asc" : "desc"));
    } else {
      setSortBy(key);
      setSortDir(key === "name" ? "asc" : "desc");
    }
  };

  const visibleServices = useMemo(() => {
    const list = onlyRunning
      ? services.filter((s) => s.is_alive || s.status === "running")
      : services;

    if (sortBy === "default") return list;

    const dir = sortDir === "desc" ? 1 : -1;
    return [...list].sort((a, b) => {
      if (sortBy === "name") {
        return dir * b.config.name.localeCompare(a.config.name, "zh-CN");
      }
      const aRun = a.is_alive || a.status === "running" ? 1 : 0;
      const bRun = b.is_alive || b.status === "running" ? 1 : 0;
      if (sortBy === "status") {
        if (aRun !== bRun) return dir * (bRun - aRun);
        return b.metrics.cpu_percent - a.metrics.cpu_percent;
      }
      if (aRun !== bRun) return bRun - aRun;

      if (sortBy === "cpu") return dir * (b.metrics.cpu_percent - a.metrics.cpu_percent);
      if (sortBy === "memory") return dir * (b.metrics.memory_mb - a.metrics.memory_mb);
      if (sortBy === "procs") return dir * (b.process_count - a.process_count);
      if (sortBy === "disk_read") return dir * (b.metrics.disk_read_mb_s - a.metrics.disk_read_mb_s);
      if (sortBy === "disk_write") return dir * (b.metrics.disk_write_mb_s - a.metrics.disk_write_mb_s);
      return (
        dir *
        (b.metrics.disk_read_mb_s +
          b.metrics.disk_write_mb_s -
          (a.metrics.disk_read_mb_s + a.metrics.disk_write_mb_s))
      );
    });
  }, [services, onlyRunning, sortBy, sortDir]);

  const totals = useMemo(() => {
    let cpu = 0;
    let mem = 0;
    let diskR = 0;
    let diskW = 0;
    let procs = 0;
    for (const s of services) {
      cpu += s.metrics.cpu_percent;
      mem += s.metrics.memory_mb;
      diskR += s.metrics.disk_read_mb_s;
      diskW += s.metrics.disk_write_mb_s;
      procs += s.process_count;
    }
    return { cpu, mem, diskR, diskW, procs };
  }, [services]);

  // Unified global Y-axis scale [min, max] across ALL visible services in the displayed window
  const unifiedScales = useMemo(() => {
    let minCpu = Infinity;
    let maxCpu = -Infinity;
    let minMem = Infinity;
    let maxMem = -Infinity;
    let minDisk = Infinity;
    let maxDisk = -Infinity;

    for (const svc of visibleServices) {
      const pts = (historyByService[svc.id] || []).slice(-60);
      for (const p of pts) {
        if (p.cpu_percent < minCpu) minCpu = p.cpu_percent;
        if (p.cpu_percent > maxCpu) maxCpu = p.cpu_percent;
        if (p.memory_mb < minMem) minMem = p.memory_mb;
        if (p.memory_mb > maxMem) maxMem = p.memory_mb;
        const d = p.disk_read_mb_s + p.disk_write_mb_s;
        if (d < minDisk) minDisk = d;
        if (d > maxDisk) maxDisk = d;
      }
    }
    return {
      cpu: niceBounds(minCpu, maxCpu, 5),
      mem: niceBounds(minMem, maxMem, 10),
      disk: niceBounds(minDisk, maxDisk, 0.5),
    };
  }, [visibleServices, historyByService]);

  // Multi-series comparison SVG chart with explicit Y-axis, grid, and hover inspection
  const multiChart = useMemo(() => {
    const active = services.filter((s) => s.is_alive || s.status === "running");
    const maxPoints =
      metricsRange === "3m"
        ? 90
        : metricsRange === "10m"
        ? 300
        : metricsRange === "1h"
        ? 60
        : 288;
    const svgW = 900;
    const svgH = 190;
    const padL = 0;
    const padR = 0;
    const padT = 8;
    const padB = 4;
    const plotW = svgW - padL - padR;
    const plotH = svgH - padT - padB;

    let globalMin = Infinity;
    let globalMax = -Infinity;
    const series = active.map((svc, idx) => {
      const rawPts = (historyByService[svc.id] || []).slice(-maxPoints);
      const vals = rawPts.map((p) => {
        if (compareMetric === "cpu") return p.cpu_percent;
        if (compareMetric === "mem") return p.memory_mb;
        return p.disk_read_mb_s + p.disk_write_mb_s;
      });
      for (const v of vals) {
        if (v < globalMin) globalMin = v;
        if (v > globalMax) globalMax = v;
      }
      return {
        id: svc.id,
        name: svc.config.name,
        color: PALETTE[idx % PALETTE.length],
        rawPts,
        vals,
      };
    });

    const floor = compareMetric === "cpu" ? 5 : compareMetric === "mem" ? 10 : 0.5;
    const { min: bottomY, max: topY } = niceBounds(globalMin, globalMax, floor);
    const spanY = Math.max(0.0001, topY - bottomY);
    const stepX = plotW / Math.max(1, maxPoints - 1);

    const lines = series.map((s) => {
      if (s.vals.length === 0) return { ...s, d: "", coords: [] as { x: number; y: number }[] };
      const pts = s.vals.length === 1 ? [s.vals[0], s.vals[0]] : s.vals;
      const offsetSlots = maxPoints - pts.length;
      const coords = pts.map((v, i) => {
        const x = padL + (offsetSlots + i) * stepX;
        const ratio = Math.min(1, Math.max(0, (v - bottomY) / spanY));
        const y = padT + (1 - ratio) * plotH;
        return { x, y };
      });
      const d = coords
        .map((pt, i) => `${i === 0 ? "M" : "L"}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`)
        .join(" ");
      return { ...s, d, coords, offsetSlots };
    });

    // Determine timestamps from the longest series for X-axis / hover
    const longest = lines.reduce(
      (best, cur) => (cur.rawPts.length > best.length ? cur.rawPts : best),
      [] as MetricsPoint[]
    );

    return { svgW, svgH, padL, padR, padT, padB, plotW, plotH, maxPoints, bottomY, topY, lines, longest };
  }, [services, historyByService, compareMetric, metricsRange]);

  const multiUnit = compareMetric === "cpu" ? "%" : compareMetric === "mem" ? "MB" : "MB/s";

  const handleMultiMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (multiChart.lines.length === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * multiChart.svgW;
    const clampedX = Math.max(multiChart.padL, Math.min(multiChart.padL + multiChart.plotW, relX));
    const slot = Math.round(
      ((clampedX - multiChart.padL) / multiChart.plotW) * (multiChart.maxPoints - 1)
    );
    setMultiHoverIdx(Math.max(0, Math.min(multiChart.maxPoints - 1, slot)));
  };

  const multiHoverData = useMemo(() => {
    if (multiHoverIdx === null || multiChart.lines.length === 0) return null;
    const x =
      multiChart.padL +
      (multiHoverIdx / Math.max(1, multiChart.maxPoints - 1)) * multiChart.plotW;

    const items: { id: string; name: string; color: string; value: number; y: number }[] = [];
    let hoverTs = 0;

    for (const line of multiChart.lines) {
      const offset = multiChart.maxPoints - line.vals.length;
      const localIdx = multiHoverIdx - offset;
      if (localIdx >= 0 && localIdx < line.vals.length) {
        const val = line.vals[localIdx];
        const coord = line.coords[localIdx];
        if (!hoverTs && line.rawPts[localIdx]) {
          hoverTs = line.rawPts[localIdx].ts;
        }
        items.push({
          id: line.id,
          name: line.name,
          color: line.color,
          value: val,
          y: coord ? coord.y : multiChart.padT + multiChart.plotH,
        });
      }
    }
    items.sort((a, b) => b.value - a.value);
    if (items.length === 0) return null;
    return { x, hoverTs, items };
  }, [multiHoverIdx, multiChart]);

  return (
    <div className="h-full overflow-y-auto p-5 space-y-5 bg-[#f8f8f8]">
      {/* Top Overview Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white border border-[#e1e4e8] rounded-lg p-4 flex items-center justify-between shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
          <div>
            <div className="text-xs text-[#616161]">整机 CPU 利用率</div>
            <div className="text-2xl font-bold text-[#1f2328] tabular-nums mt-1">
              {system.cpu_percent.toFixed(1)}%
            </div>
            <div className="text-[11px] text-[#007acc] tabular-nums mt-1 font-medium">
              看板纳管服务合计: {totals.cpu.toFixed(1)}%
            </div>
          </div>
          <div className="w-11 h-11 rounded-lg bg-[#eef6ff] border border-[#cce4ff] flex items-center justify-center">
            <Cpu className="w-6 h-6 text-[#007acc]" />
          </div>
        </div>

        <div className="bg-white border border-[#e1e4e8] rounded-lg p-4 flex items-center justify-between shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
          <div>
            <div className="text-xs text-[#616161]">整机物理内存</div>
            <div className="text-2xl font-bold text-[#1f2328] tabular-nums mt-1">
              {system.memory_percent.toFixed(1)}%
              <span className="text-xs font-normal text-[#616161] ml-2">
                ({system.memory_used_gb.toFixed(1)} / {system.memory_total_gb.toFixed(1)} GB)
              </span>
            </div>
            <div className="text-[11px] text-emerald-700 tabular-nums mt-1 font-medium">
              看板纳管服务合计: {totals.mem.toFixed(1)} MB
            </div>
          </div>
          <div className="w-11 h-11 rounded-lg bg-emerald-50 border border-emerald-200 flex items-center justify-center">
            <MemoryStick className="w-6 h-6 text-emerald-600" />
          </div>
        </div>

        <div className="bg-white border border-[#e1e4e8] rounded-lg p-4 flex items-center justify-between shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
          <div>
            <div className="text-xs text-[#616161]">纳管服务实时磁盘吞吐</div>
            <div className="text-xl font-bold text-[#1f2328] tabular-nums mt-1">
              R {totals.diskR.toFixed(2)} / W {totals.diskW.toFixed(2)}
              <span className="text-xs font-normal text-[#616161] ml-1">MB/s</span>
            </div>
            <div className="text-[11px] text-amber-700 mt-1">
              按各服务完整子进程树 I/O 求和
            </div>
          </div>
          <div className="w-11 h-11 rounded-lg bg-amber-50 border border-amber-200 flex items-center justify-center">
            <HardDrive className="w-6 h-6 text-amber-600" />
          </div>
        </div>

        <div className="bg-white border border-[#e1e4e8] rounded-lg p-4 flex items-center justify-between shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
          <div>
            <div className="text-xs text-[#616161]">活跃服务 & 派生进程总数</div>
            <div className="text-2xl font-bold text-[#1f2328] tabular-nums mt-1">
              {system.running_services} / {system.total_services}
              <span className="text-xs font-normal text-[#616161] ml-2">
                ({totals.procs} 进程)
              </span>
            </div>
            <div className="inline-flex items-center gap-1.5 text-[11px] text-violet-700 mt-1">
              <span className="w-2 h-2 rounded-full bg-violet-500 animate-ping" />
              每 2.0 秒实时跳动采样
            </div>
          </div>
          <div className="w-11 h-11 rounded-lg bg-violet-50 border border-violet-200 flex items-center justify-center">
            <Layers className="w-6 h-6 text-violet-600" />
          </div>
        </div>
      </div>

      {/* Multi-Service Combined Trend Chart */}
      <div className="bg-white border border-[#e1e4e8] rounded-lg p-4 space-y-3 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-[#007acc]" />
            <h3 className="text-sm font-semibold text-[#1f2328]">
              运行中服务实时走势对比 (
              {metricsRange === "3m"
                ? "最近 3 分钟 · 2s/跳"
                : metricsRange === "10m"
                ? "最近 10 分钟 · 2s/跳"
                : metricsRange === "1h"
                ? "最近 1 小时 · 1分钟合并"
                : "最近 24 小时 · 5分钟合并"}
              )
            </h3>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Time Range & Granularity Switcher */}
            <div className="flex bg-[#eeeeee] border border-[#d4d4d4] rounded-md p-0.5 text-xs">
              {(
                [
                  { id: "3m", label: "-3m" },
                  { id: "10m", label: "-10m" },
                  { id: "1h", label: "-1h" },
                  { id: "24h", label: "-24h" },
                ] as const
              ).map((r) => (
                <button
                  key={r.id}
                  onClick={() => onRangeChange(r.id)}
                  className={`px-2.5 py-1 rounded font-medium tabular-nums transition ${
                    metricsRange === r.id
                      ? "bg-[#007acc] text-white shadow-sm"
                      : "text-[#616161] hover:text-[#1f2328]"
                  }`}
                >
                  {r.label}
                </button>
              ))}
            </div>

            <div className="flex bg-[#eeeeee] border border-[#d4d4d4] rounded-md p-0.5 text-xs">
              {[
                { id: "cpu", label: "CPU (%)" },
                { id: "mem", label: "内存 (MB)" },
                { id: "disk", label: "磁盘读写 (MB/s)" },
              ].map((m) => (
                <button
                  key={m.id}
                  onClick={() => setCompareMetric(m.id as MetricKind)}
                  className={`px-3 py-1 rounded font-medium transition ${
                    compareMetric === m.id
                      ? "bg-white text-[#007acc] shadow-sm"
                      : "text-[#616161] hover:text-[#1f2328]"
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Multi-line Graph: HTML Y/X Axis Labels + Full-Width Stretched SVG Plot */}
        <div className="bg-[#fafafa] border border-[#e5e5e5] rounded-md p-3">
          {multiChart.lines.length === 0 ? (
            <div className="h-52 flex items-center justify-center text-xs text-[#8c8c8c]">
              当前没有运行中的服务，启动任意服务后此处将每 2 秒绘制实时性能走势
            </div>
          ) : (
            <div className="flex flex-col gap-1.5">
              <div className="flex items-stretch gap-2 h-52">
                {/* Independent HTML Y-Axis Labels (Never Stretched) */}
                <div className="flex flex-col justify-between items-end text-[11px] text-[#616161] tabular-nums pr-1 py-0.5 shrink-0 min-w-[54px] select-none">
                  {[1, 0.75, 0.5, 0.25, 0].map((ratio) => {
                    const val =
                      multiChart.bottomY + (multiChart.topY - multiChart.bottomY) * ratio;
                    return (
                      <span key={ratio} className="leading-none">
                        {formatAxisTick(val, multiUnit)}
                        {ratio === 1 ? ` ${multiUnit}` : ""}
                      </span>
                    );
                  })}
                </div>

                {/* Full-Width SVG Plot Area */}
                <div className="relative flex-1 min-w-0">
                  <svg
                    viewBox={`0 0 ${multiChart.svgW} ${multiChart.svgH}`}
                    preserveAspectRatio="none"
                    className="w-full h-full overflow-visible"
                    onMouseMove={handleMultiMouseMove}
                    onMouseLeave={() => setMultiHoverIdx(null)}
                  >
                    {/* Horizontal Grid Lines */}
                    {[1, 0.75, 0.5, 0.25, 0].map((ratio) => {
                      const y = multiChart.padT + (1 - ratio) * multiChart.plotH;
                      return (
                        <line
                          key={ratio}
                          x1={0}
                          x2={multiChart.svgW}
                          y1={y}
                          y2={y}
                          stroke={ratio === 0 ? "rgba(0,0,0,0.18)" : "rgba(0,0,0,0.08)"}
                          strokeDasharray={ratio === 0 ? undefined : "4 4"}
                          vectorEffect="non-scaling-stroke"
                        />
                      );
                    })}

                    {/* Vertical Grid Lines */}
                    {[0.25, 0.5, 0.75].map((rx) => {
                      const x = rx * multiChart.svgW;
                      return (
                        <line
                          key={rx}
                          x1={x}
                          x2={x}
                          y1={multiChart.padT}
                          y2={multiChart.padT + multiChart.plotH}
                          stroke="rgba(0,0,0,0.06)"
                          strokeDasharray="4 4"
                          vectorEffect="non-scaling-stroke"
                        />
                      );
                    })}

                    {/* Data Lines */}
                    {multiChart.lines.map(
                      (line) =>
                        line.d && (
                          <path
                            key={line.id}
                            d={line.d}
                            fill="none"
                            stroke={line.color}
                            strokeWidth="2"
                            vectorEffect="non-scaling-stroke"
                          />
                        )
                    )}

                    {/* Hover Crosshair */}
                    {multiHoverData && (
                      <line
                        x1={multiHoverData.x}
                        x2={multiHoverData.x}
                        y1={multiChart.padT}
                        y2={multiChart.padT + multiChart.plotH}
                        stroke="#007acc"
                        strokeWidth="1.2"
                        strokeDasharray="3 3"
                        vectorEffect="non-scaling-stroke"
                      />
                    )}
                  </svg>

                  {/* Top-layer Floating Multi-Service Tooltip */}
                  {multiHoverData && (
                    <div
                      className="absolute z-50 pointer-events-none bg-white/95 backdrop-blur-sm border border-[#d0d7de] rounded-lg shadow-xl px-3 py-2 text-xs text-[#1f2328] min-w-[180px]"
                      style={{
                        left:
                          multiHoverData.x / multiChart.svgW > 0.65
                            ? undefined
                            : `${(multiHoverData.x / multiChart.svgW) * 100 + 2}%`,
                        right:
                          multiHoverData.x / multiChart.svgW > 0.65
                            ? `${100 - (multiHoverData.x / multiChart.svgW) * 100 + 2}%`
                            : undefined,
                        top: "6px",
                      }}
                    >
                      <div className="text-[11px] font-semibold text-[#616161] border-b border-[#eaecef] pb-1 mb-1.5 tabular-nums">
                        时间: {formatTimeShort(multiHoverData.hoverTs)}
                      </div>
                      <div className="space-y-1">
                        {multiHoverData.items.map((item) => (
                          <div
                            key={item.id}
                            className="flex items-center justify-between gap-4 tabular-nums"
                          >
                            <span className="inline-flex items-center gap-1.5 truncate max-w-[140px]">
                              <span
                                className="w-2 h-2 rounded-full shrink-0"
                                style={{ backgroundColor: item.color }}
                              />
                              <span className="truncate">{item.name}</span>
                            </span>
                            <span className="font-semibold">
                              {item.value.toFixed(multiUnit === "MB/s" ? 2 : 1)} {multiUnit}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Independent HTML X-Axis Time Labels (Never Stretched) */}
              <div className="flex items-center justify-between text-[11px] text-[#8c8c8c] pl-[62px] select-none">
                <span>
                  {metricsRange === "3m"
                    ? "-3分钟"
                    : metricsRange === "10m"
                    ? "-10分钟"
                    : metricsRange === "1h"
                    ? "-1小时"
                    : "-24小时"}
                </span>
                <span>
                  {metricsRange === "3m"
                    ? "-1.5分钟"
                    : metricsRange === "10m"
                    ? "-5分钟"
                    : metricsRange === "1h"
                    ? "-30分钟"
                    : "-12小时"}
                </span>
                <span>最新</span>
              </div>
            </div>
          )}
        </div>

        {/* Legend */}
        {multiChart.lines.length > 0 && (
          <div className="flex flex-wrap items-center gap-4 px-1">
            {multiChart.lines.map((line) => (
              <button
                key={line.id}
                onClick={() => onOpenTerminal(line.id)}
                className="inline-flex items-center gap-1.5 text-xs text-[#424242] hover:text-[#007acc] transition"
                title="点击打开该服务的终端标签页"
              >
                <span
                  className="w-2.5 h-2.5 rounded-full"
                  style={{ backgroundColor: line.color }}
                />
                <span>{line.name}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Individual Service Cards / Task Manager Table Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-[#e1e4e8] rounded-lg px-4 py-2.5 shadow-[0_1px_2px_rgba(0,0,0,0.02)]">
        <div className="flex flex-wrap items-center gap-3 text-xs text-[#57606a]">
          {/* View Mode Switcher: Charts vs Task Manager Table */}
          <div className="flex bg-[#eeeeee] border border-[#d4d4d4] rounded-md p-0.5">
            <button
              onClick={() => setViewMode("charts")}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded font-medium transition ${
                viewMode === "charts"
                  ? "bg-white text-[#007acc] shadow-sm"
                  : "text-[#616161] hover:text-[#1f2328]"
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              走势图
            </button>
            <button
              onClick={() => setViewMode("table")}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded font-medium transition ${
                viewMode === "table"
                  ? "bg-white text-[#007acc] shadow-sm"
                  : "text-[#616161] hover:text-[#1f2328]"
              }`}
            >
              <Table2 className="w-3.5 h-3.5" />
              任务管理器列表
            </button>
          </div>

          {viewMode === "charts" && (
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-2 px-2.5 py-1 rounded-md bg-[#f3f3f3] border border-[#d4d4d4]">
                <span className="text-[#616161]">显示指标:</span>
                {(
                  [
                    { key: "cpu", label: "CPU" },
                    { key: "mem", label: "内存" },
                    { key: "disk", label: "磁盘" },
                  ] as const
                ).map((m) => (
                  <label
                    key={m.key}
                    className="inline-flex items-center gap-1 cursor-pointer text-[#1f2328] font-medium select-none"
                  >
                    <input
                      type="checkbox"
                      checked={visibleMetrics[m.key]}
                      onChange={() => toggleVisibleMetric(m.key)}
                      className="rounded border-[#d0d7de] text-[#007acc]"
                    />
                    {m.label}
                  </label>
                ))}
              </div>
              <span className="px-2 py-0.5 rounded bg-[#eef6ff] text-[#007acc] border border-[#cce4ff] tabular-nums">
                统一量纲：
                {visibleMetrics.cpu &&
                  `CPU ${formatAxisTick(unifiedScales.cpu.min, "%")}~${formatAxisTick(
                    unifiedScales.cpu.max,
                    "%"
                  )}%`}
                {visibleMetrics.cpu && (visibleMetrics.mem || visibleMetrics.disk) ? " · " : ""}
                {visibleMetrics.mem &&
                  `内存 ${formatAxisTick(unifiedScales.mem.min, "MB")}~${formatAxisTick(
                    unifiedScales.mem.max,
                    "MB"
                  )} MB`}
                {visibleMetrics.mem && visibleMetrics.disk ? " · " : ""}
                {visibleMetrics.disk &&
                  `磁盘 ${formatAxisTick(unifiedScales.disk.min, "MB/s")}~${formatAxisTick(
                    unifiedScales.disk.max,
                    "MB/s"
                  )} MB/s`}
              </span>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {/* Fan-gear style column count switcher: 1 / 2 / 4 / 8 (Charts view only) */}
          {viewMode === "charts" && (
            <div className="flex items-center gap-1.5 text-xs">
              <span className="text-[#616161]">每行:</span>
              <div className="flex bg-[#eeeeee] border border-[#d4d4d4] rounded-md p-0.5">
                {([1, 2, 4, 8] as const).map((n) => (
                  <button
                    key={n}
                    onClick={() => setColsPerRow(n)}
                    title={`每行显示 ${n} 个服务`}
                    className={`w-7 py-0.5 rounded font-semibold tabular-nums transition ${
                      colsPerRow === n
                        ? "bg-[#007acc] text-white shadow-sm"
                        : "text-[#616161] hover:text-[#1f2328]"
                    }`}
                  >
                    {n}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="flex items-center gap-1.5 text-xs">
            <ArrowDownWideNarrow className="w-3.5 h-3.5 text-[#616161]" />
            <span className="text-[#616161]">排序:</span>
            <div className="flex bg-[#eeeeee] border border-[#d4d4d4] rounded-md p-0.5">
              {[
                { id: "cpu", label: "CPU" },
                { id: "memory", label: "内存" },
                { id: "disk", label: "磁盘" },
                { id: "procs", label: "进程数" },
                { id: "default", label: "默认" },
              ].map((s) => (
                <button
                  key={s.id}
                  onClick={() => setSortBy(s.id as SortKey)}
                  className={`px-2.5 py-0.5 rounded font-medium transition ${
                    sortBy === s.id
                      ? "bg-white text-[#007acc] shadow-sm"
                      : "text-[#616161] hover:text-[#1f2328]"
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>
            {sortBy !== "default" && (
              <button
                onClick={() => setSortDir((d) => (d === "desc" ? "asc" : "desc"))}
                title={sortDir === "desc" ? "当前：降序（点击切换升序）" : "当前：升序（点击切换降序）"}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white border border-[#d0d7de] text-[#1f2328] hover:bg-[#f3f3f3] font-medium transition"
              >
                {sortDir === "desc" ? (
                  <>
                    <ArrowDown className="w-3.5 h-3.5 text-[#007acc]" />
                    降序
                  </>
                ) : (
                  <>
                    <ArrowUp className="w-3.5 h-3.5 text-[#007acc]" />
                    升序
                  </>
                )}
              </button>
            )}
          </div>

          <label className="inline-flex items-center gap-1.5 text-xs text-[#424242] cursor-pointer">
            <input
              type="checkbox"
              checked={onlyRunning}
              onChange={(e) => setOnlyRunning(e.target.checked)}
              className="rounded border-[#d0d7de] text-[#007acc]"
            />
            仅显示运行中
          </label>
        </div>
      </div>

      {/* Individual Service Telemetry: Task Manager Table OR Charts Grid */}
      {viewMode === "table" ? (
        <div className="bg-white border border-[#e1e4e8] rounded-lg overflow-hidden shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[#f3f3f3] border-b border-[#e1e4e8] text-[#424242] select-none">
                  {[
                    { key: "name", label: "服务名称", align: "text-left" },
                    { key: "status", label: "状态", align: "text-left" },
                    { key: "procs", label: "进程数", align: "text-right" },
                    { key: "cpu", label: "CPU (%)", align: "text-right" },
                    { key: "memory", label: "内存 (MB)", align: "text-right" },
                    { key: "disk_read", label: "磁盘读 (MB/s)", align: "text-right" },
                    { key: "disk_write", label: "磁盘写 (MB/s)", align: "text-right" },
                  ].map((col) => {
                    const active = sortBy === col.key;
                    return (
                      <th
                        key={col.key}
                        onClick={() => handleTableHeaderSort(col.key as SortKey)}
                        className={`px-3.5 py-2.5 font-semibold cursor-pointer hover:bg-[#e8e8e8] transition whitespace-nowrap ${col.align}`}
                      >
                        <span className="inline-flex items-center gap-1">
                          {col.label}
                          {active &&
                            (sortDir === "desc" ? (
                              <ArrowDown className="w-3 h-3 text-[#007acc]" />
                            ) : (
                              <ArrowUp className="w-3 h-3 text-[#007acc]" />
                            ))}
                        </span>
                      </th>
                    );
                  })}
                  <th className="px-3.5 py-2.5 font-semibold">进程树明细</th>
                  <th className="px-3.5 py-2.5 font-semibold text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#eaecef]">
                {visibleServices.map((svc) => {
                  const isRunning = svc.is_alive || svc.status === "running";
                  return (
                    <tr
                      key={svc.id}
                      onDoubleClick={() => onOpenTerminal(svc.id)}
                      className={`hover:bg-[#f6f8fa] cursor-pointer transition ${
                        isRunning ? "" : "opacity-65"
                      }`}
                    >
                      <td className="px-3.5 py-2.5 font-semibold text-[#1f2328] whitespace-nowrap">
                        {svc.config.name}
                      </td>
                      <td className="px-3.5 py-2.5 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium ${
                            isRunning
                              ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                              : "bg-[#f3f3f3] text-[#616161] border border-[#e0e0e0]"
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              isRunning ? "bg-emerald-500" : "bg-slate-400"
                            }`}
                          />
                          {isRunning ? "运行中" : "已停止"}
                        </span>
                      </td>
                      <td className="px-3.5 py-2.5 text-right tabular-nums text-[#007acc] font-medium">
                        {svc.process_count}
                      </td>
                      <td
                        className={`px-3.5 py-2.5 text-right tabular-nums font-semibold ${
                          svc.metrics.cpu_percent > 30
                            ? "text-amber-700 bg-amber-50/60"
                            : "text-[#1f2328]"
                        }`}
                      >
                        {svc.metrics.cpu_percent.toFixed(1)}%
                      </td>
                      <td
                        className={`px-3.5 py-2.5 text-right tabular-nums font-semibold ${
                          svc.metrics.memory_mb > 500
                            ? "text-emerald-800 bg-emerald-50/60"
                            : "text-[#1f2328]"
                        }`}
                      >
                        {svc.metrics.memory_mb.toFixed(1)}
                      </td>
                      <td className="px-3.5 py-2.5 text-right tabular-nums text-[#424242]">
                        {svc.metrics.disk_read_mb_s.toFixed(2)}
                      </td>
                      <td className="px-3.5 py-2.5 text-right tabular-nums text-[#424242]">
                        {svc.metrics.disk_write_mb_s.toFixed(2)}
                      </td>
                      <td className="px-3.5 py-2.5 font-mono text-[11px] text-[#616161] max-w-xs truncate">
                        {svc.processes.length > 0
                          ? svc.processes.map((p) => `${p.name}(#${p.pid})`).join(", ")
                          : "-"}
                      </td>
                      <td
                        className="px-3.5 py-2.5 text-right whitespace-nowrap"
                        onDoubleClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center gap-1">
                          <button
                            onClick={() => onOpenTerminal(svc.id)}
                            title="打开终端"
                            className="p-1 rounded hover:bg-[#e8e8e8] text-[#007acc]"
                          >
                            <TerminalSquare className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => runTableAction(svc.id, "restart")}
                            disabled={
                              !!tableBusy[svc.id] ||
                              svc.status === "restarting" ||
                              svc.status === "stopping" ||
                              svc.status === "starting"
                            }
                            title="重启"
                            className="p-1 rounded hover:bg-[#e8e8e8] text-[#424242] disabled:opacity-35 disabled:cursor-not-allowed"
                          >
                            <RotateCw
                              className={`w-3.5 h-3.5 ${
                                tableBusy[svc.id] === "restart" || svc.status === "restarting"
                                  ? "animate-spin text-[#007acc]"
                                  : ""
                              }`}
                            />
                          </button>
                          <button
                            onClick={() => runTableAction(svc.id, "stop")}
                            disabled={
                              !isRunning ||
                              !!tableBusy[svc.id] ||
                              svc.status === "restarting" ||
                              svc.status === "stopping" ||
                              svc.status === "starting"
                            }
                            title="结束"
                            className="p-1 rounded hover:bg-rose-50 text-rose-600 disabled:opacity-30 disabled:cursor-not-allowed"
                          >
                            <Square className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div
          className={`grid gap-3 ${
            colsPerRow === 1
              ? "grid-cols-1"
              : colsPerRow === 2
              ? "grid-cols-1 lg:grid-cols-2"
              : colsPerRow === 4
              ? "grid-cols-1 sm:grid-cols-2 xl:grid-cols-4"
              : "grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 2xl:grid-cols-8"
          }`}
        >
        {visibleServices.map((svc) => {
          const isRunning = svc.is_alive || svc.status === "running";
          const pts = historyByService[svc.id] || [];

          return (
            <div
              key={svc.id}
              onDoubleClick={() => onOpenTerminal(svc.id)}
              className={`rounded-lg border p-4 space-y-3 transition cursor-pointer ${
                isRunning
                  ? "bg-white border-[#d0d7de] hover:border-[#007acc] shadow-[0_1px_2px_rgba(0,0,0,0.03)]"
                  : "bg-white/70 border-[#e5e5e5] opacity-75 hover:opacity-100"
              }`}
            >
              {/* Card Header */}
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                      isRunning
                        ? "bg-emerald-500 shadow-[0_0_6px_rgba(16,185,129,0.5)]"
                        : "bg-slate-400"
                    }`}
                  />
                  <span className="font-semibold text-sm text-[#1f2328] truncate">
                    {svc.config.name}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => toggleProcExpand(e, svc.id)}
                    title="点击展开/收起进程树父子关系"
                    className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full bg-[#eef6ff] text-[#007acc] border border-[#cce4ff] hover:bg-[#dceeff] tabular-nums shrink-0 transition"
                  >
                    {expandedProcs[svc.id] ? (
                      <ChevronDown className="w-3 h-3" />
                    ) : (
                      <ChevronRight className="w-3 h-3" />
                    )}
                    {svc.process_count} 进程
                  </button>
                </div>

                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenTerminal(svc.id);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs bg-[#f3f3f3] text-[#1f2328] hover:bg-[#e5e5e5] border border-[#d0d7de] transition shrink-0"
                >
                  <TerminalSquare className="w-3.5 h-3.5 text-[#007acc]" />
                  终端
                </button>
              </div>

              {/* Expandable Process Tree Hierarchy (Parent-Child vs Sibling) */}
              {expandedProcs[svc.id] && (
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="text-[11px] font-mono text-[#424242] bg-[#f6f8fa] px-3 py-2 rounded-md border border-[#e1e4e8] space-y-1"
                >
                  {svc.processes.length === 0 ? (
                    <div className="text-[#8c8c8c]">当前无运行进程</div>
                  ) : (
                    (() => {
                      const pidSet = new Set(svc.processes.map((p) => p.pid));
                      const childrenMap: Record<number, typeof svc.processes> = {};
                      const roots: typeof svc.processes = [];
                      for (const p of svc.processes) {
                        if (p.ppid && pidSet.has(p.ppid) && p.ppid !== p.pid) {
                          (childrenMap[p.ppid] ||= []).push(p);
                        } else {
                          roots.push(p);
                        }
                      }
                      const renderNode = (
                        node: (typeof svc.processes)[0],
                        depth: number
                      ): React.ReactNode => (
                        <div key={node.pid}>
                          <div
                            className="flex items-center gap-1.5 py-0.5"
                            style={{ paddingLeft: `${depth * 14}px` }}
                          >
                            <span className="text-[#8c8c8c]">
                              {depth === 0 ? "●" : "└─"}
                            </span>
                            <span className="font-semibold text-[#1f2328]">
                              {node.name}
                            </span>
                            <span className="text-[#007acc]">#{node.pid}</span>
                            {depth === 0 && roots.length > 1 && (
                              <span className="text-[10px] px-1 rounded bg-[#e8eaed] text-[#616161]">
                                并列
                              </span>
                            )}
                            {node.cmdline && (
                              <span
                                className="text-[10px] text-[#616161] truncate max-w-md"
                                title={node.cmdline}
                              >
                                {node.cmdline}
                              </span>
                            )}
                          </div>
                          {(childrenMap[node.pid] || []).map((child) =>
                            renderNode(child, depth + 1)
                          )}
                        </div>
                      );
                      return roots.map((r) => renderNode(r, 0));
                    })()
                  )}
                </div>
              )}

              {/* Mini Sparkline Panels: Dynamically adapt grid columns & redraw to full width */}
              <div
                className={`grid gap-2.5 ${
                  colsPerRow >= 4 || visibleMetricCount === 1
                    ? "grid-cols-1"
                    : visibleMetricCount === 2
                    ? "grid-cols-2"
                    : "grid-cols-3"
                }`}
              >
                {visibleMetrics.cpu && (
                  <div className="bg-[#fafafa] border border-[#e5e5e5] rounded-md p-2.5">
                    <div className="flex items-baseline justify-between mb-1">
                      <span className="text-[11px] text-[#616161]">CPU</span>
                      <span className="text-sm font-bold text-[#007acc] tabular-nums">
                        {svc.metrics.cpu_percent.toFixed(1)}%
                      </span>
                    </div>
                    <SparkAreaChart
                      points={pts}
                      extractor={(p) => p.cpu_percent}
                      color="#007acc"
                      fixedMin={unifiedScales.cpu.min}
                      fixedMax={unifiedScales.cpu.max}
                      unit="%"
                      label="CPU"
                    />
                  </div>
                )}

                {visibleMetrics.mem && (
                  <div className="bg-[#fafafa] border border-[#e5e5e5] rounded-md p-2.5">
                    <div className="flex items-baseline justify-between mb-1">
                      <span className="text-[11px] text-[#616161]">内存</span>
                      <span className="text-sm font-bold text-emerald-700 tabular-nums">
                        {svc.metrics.memory_mb.toFixed(1)} MB
                      </span>
                    </div>
                    <SparkAreaChart
                      points={pts}
                      extractor={(p) => p.memory_mb}
                      color="#059669"
                      fixedMin={unifiedScales.mem.min}
                      fixedMax={unifiedScales.mem.max}
                      unit="MB"
                      label="内存"
                    />
                  </div>
                )}

                {visibleMetrics.disk && (
                  <div className="bg-[#fafafa] border border-[#e5e5e5] rounded-md p-2.5">
                    <div className="flex items-baseline justify-between mb-1">
                      <span className="text-[11px] text-[#616161]">磁盘 R/W</span>
                      <span className="text-xs font-bold text-amber-700 tabular-nums">
                        {(
                          svc.metrics.disk_read_mb_s + svc.metrics.disk_write_mb_s
                        ).toFixed(2)}{" "}
                        MB/s
                      </span>
                    </div>
                    <SparkAreaChart
                      points={pts}
                      extractor={(p) => p.disk_read_mb_s + p.disk_write_mb_s}
                      color="#d97706"
                      fixedMin={unifiedScales.disk.min}
                      fixedMax={unifiedScales.disk.max}
                      unit="MB/s"
                      label="磁盘 R/W"
                    />
                    <div className="flex justify-between text-[10px] text-[#616161] tabular-nums mt-0.5">
                      <span>读 {svc.metrics.disk_read_mb_s.toFixed(2)}</span>
                      <span>写 {svc.metrics.disk_write_mb_s.toFixed(2)}</span>
                    </div>
                  </div>
                )}
              </div>
            </div>
          );
        })}
        </div>
      )}
    </div>
  );
};
