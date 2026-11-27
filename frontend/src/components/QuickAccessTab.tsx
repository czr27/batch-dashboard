import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ExternalLink, Globe, RefreshCw, RotateCw } from "lucide-react";
import { api } from "../api";
import type { ServiceSnapshot } from "../types";

interface Props {
  services: ServiceSnapshot[];
}

function extractPortFromNotes(notes: string): number | null {
  if (!notes) return null;
  const matches = notes.match(/\b\d{2,5}\b/g);
  if (!matches) return null;
  for (const m of matches) {
    const n = Number(m);
    if (n >= 1 && n <= 65535) return n;
  }
  return null;
}

export const QuickAccessTab: React.FC<Props> = ({ services }) => {
  const [portStatus, setPortStatus] = useState<Record<string, boolean>>({});
  const [checking, setChecking] = useState(false);
  const [restartingMap, setRestartingMap] = useState<Record<string, boolean>>({});

  const handleRestartService = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    setRestartingMap((prev) => ({ ...prev, [id]: true }));
    try {
      await api.restartService(id);
    } finally {
      setRestartingMap((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
    }
  };

  const items = useMemo(() => {
    const list = services
      .map((svc) => {
        const port = extractPortFromNotes(svc.config.notes || "");
        if (!port) return null;
        const isRunning = svc.is_alive || svc.status === "running";
        return { svc, port, isRunning };
      })
      .filter((x): x is { svc: ServiceSnapshot; port: number; isRunning: boolean } => x !== null);

    // Running services first, stopped services at the back
    return list.sort((a, b) => {
      if (a.isRunning !== b.isRunning) return a.isRunning ? -1 : 1;
      return a.svc.config.sort_order - b.svc.config.sort_order;
    });
  }, [services]);

  const runningPortsKey = useMemo(
    () =>
      items
        .filter((i) => i.isRunning)
        .map((i) => i.port)
        .sort((a, b) => a - b)
        .join(","),
    [items]
  );

  const checkPorts = useCallback(async () => {
    const ports = items.filter((i) => i.isRunning).map((i) => i.port);
    if (ports.length === 0) {
      setPortStatus({});
      return;
    }
    setChecking(true);
    try {
      const res = await api.checkQuickAccessPorts(ports);
      setPortStatus(res.status || {});
    } catch {
      // ignore
    } finally {
      setChecking(false);
    }
  }, [items]);

  useEffect(() => {
    // Immediate check + 10s delayed re-check when service running state changes
    checkPorts();
    const delay10s = window.setTimeout(checkPorts, 10_000);
    // Periodic check every 3 minutes (180,000 ms)
    const timer = window.setInterval(checkPorts, 180_000);
    return () => {
      window.clearTimeout(delay10s);
      window.clearInterval(timer);
    };
  }, [runningPortsKey, checkPorts]);

  const openUrl = (port: number) => {
    window.open(`http://127.0.0.1:${port}`, "_blank", "noopener,noreferrer");
  };

  return (
    <div className="h-full flex flex-col p-5 gap-4 overflow-hidden bg-[#f8f8f8]">
      <div className="flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5">
          <Globe className="w-4 h-4 text-[#007acc]" />
          <span className="font-semibold text-sm text-[#1f2328]">
            Web 服务快速访问（自动识别备注中的端口号）
          </span>
          <span className="text-xs text-[#616161]">
            · 绿灯：HTTP 可连通 · 红灯：运行中但 HTTP 未响应 · 灰灯：未运行
          </span>
        </div>

        <button
          onClick={checkPorts}
          disabled={checking}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium bg-white text-[#1f2328] hover:bg-[#eeeeee] border border-[#d0d7de] disabled:opacity-50 transition"
        >
          <RefreshCw className={`w-3.5 h-3.5 text-[#007acc] ${checking ? "animate-spin" : ""}`} />
          立即检测
        </button>
      </div>

      <div className="flex-1 overflow-y-auto pr-1">
        {items.length === 0 ? (
          <div className="h-64 flex flex-col items-center justify-center border border-dashed border-[#d0d7de] rounded-lg bg-white text-[#616161] gap-2">
            <Globe className="w-10 h-10 text-[#b0b8c1]" />
            <div className="text-sm">
              暂无带端口号备注的服务，请在「服务看板」编辑服务备注（如填写“端口 8787”）
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
            {items.map(({ svc, port, isRunning }) => {
              const httpOk = isRunning ? portStatus[String(port)] === true : false;
              const dotClass = !isRunning
                ? "bg-slate-400"
                : httpOk
                ? "bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.6)]"
                : "bg-rose-500 shadow-[0_0_8px_rgba(244,63,94,0.5)]";
              const statusText = !isRunning
                ? "未运行"
                : httpOk
                ? "HTTP 可连通"
                : "HTTP 未连通";

              return (
                <div
                  key={svc.id}
                  onClick={() => openUrl(port)}
                  className={`group bg-white border rounded-lg p-4 flex items-center justify-between gap-3 cursor-pointer transition ${
                    isRunning
                      ? "border-[#d0d7de] hover:border-[#007acc] shadow-[0_1px_2px_rgba(0,0,0,0.03)]"
                      : "border-[#e5e5e5] opacity-65 hover:opacity-100"
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span
                      className={`w-3 h-3 rounded-full shrink-0 ${dotClass}`}
                      title={statusText}
                    />
                    <div className="min-w-0">
                      <div className="font-semibold text-sm text-[#1f2328] group-hover:text-[#007acc] truncate transition">
                        {svc.config.name}
                      </div>
                      <div className="text-xs font-mono text-[#616161] truncate mt-0.5">
                        http://127.0.0.1:{port}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <span
                      className={`text-[11px] px-2 py-0.5 rounded-full border ${
                        !isRunning
                          ? "bg-[#f3f3f3] text-[#616161] border-[#e0e0e0]"
                          : httpOk
                          ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                          : "bg-rose-50 text-rose-700 border-rose-200"
                      }`}
                    >
                      {statusText}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => handleRestartService(e, svc.id)}
                      disabled={
                        !!restartingMap[svc.id] ||
                        svc.status === "restarting" ||
                        svc.status === "stopping" ||
                        svc.status === "starting"
                      }
                      title="重启此服务"
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium bg-[#eef6ff] text-[#007acc] border border-[#cce4ff] hover:bg-[#dceeff] disabled:opacity-40 disabled:cursor-not-allowed transition"
                    >
                      <RotateCw
                        className={`w-3.5 h-3.5 ${
                          restartingMap[svc.id] || svc.status === "restarting"
                            ? "animate-spin"
                            : ""
                        }`}
                      />
                    </button>
                    <ExternalLink className="w-4 h-4 text-[#8c8c8c] group-hover:text-[#007acc] transition" />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
