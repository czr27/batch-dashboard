import React, { useMemo, useState } from "react";
import { ExternalLink, Globe, RefreshCw, RotateCw } from "lucide-react";
import { api } from "../api";
import type { ServiceSnapshot } from "../types";

interface Props {
  services: ServiceSnapshot[];
  portProtoMap: Record<string, "http" | "https" | null>;
  onRefreshPorts: () => Promise<void>;
}

export const QuickAccessTab: React.FC<Props> = ({
  services,
  portProtoMap,
  onRefreshPorts,
}) => {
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

  const handleManualRefresh = async () => {
    setChecking(true);
    try {
      await onRefreshPorts();
    } finally {
      setChecking(false);
    }
  };

  // Collect all reachable HTTP/HTTPS ports from running services (including Batch Dashboard itself)
  const reachableItems = useMemo(() => {
    const list: { svc: ServiceSnapshot; port: number; proto: "http" | "https" }[] = [];
    for (const svc of services) {
      const isRunning = svc.is_alive || svc.status === "running";
      if (!isRunning) continue;
      for (const port of svc.listening_ports || []) {
        const proto = portProtoMap[String(port)];
        if (proto === "http" || proto === "https") {
          list.push({ svc, port, proto });
        }
      }
    }
    return list;
  }, [services, portProtoMap]);

  const openUrl = (proto: "http" | "https", port: number) => {
    window.open(`${proto}://127.0.0.1:${port}`, "_blank", "noopener,noreferrer");
  };

  return (
    <div className="h-full flex flex-col p-5 gap-4 overflow-hidden bg-[#f8f8f8]">
      <div className="flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5">
          <Globe className="w-4 h-4 text-[#007acc]" />
          <span className="font-semibold text-sm text-[#1f2328]">
            Web 服务快速访问（自动发现 HTTP / HTTPS 可连通端口）
          </span>
        </div>

        <button
          onClick={handleManualRefresh}
          disabled={checking}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium bg-white text-[#1f2328] hover:bg-[#eeeeee] border border-[#d0d7de] disabled:opacity-50 transition"
        >
          <RefreshCw
            className={`w-3.5 h-3.5 text-[#007acc] ${checking ? "animate-spin" : ""}`}
          />
          立即检测
        </button>
      </div>

      <div className="flex-1 overflow-y-auto pr-1">
        {reachableItems.length === 0 ? (
          <div className="h-64 flex flex-col items-center justify-center border border-dashed border-[#d0d7de] rounded-lg bg-white text-[#616161] gap-2">
            <Globe className="w-10 h-10 text-[#b0b8c1]" />
            <div className="text-sm">
              {checking
                ? "正在探测运行中服务的 HTTP / HTTPS 端口..."
                : "暂未发现可连通的 HTTP / HTTPS 服务端口"}
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
            {reachableItems.map(({ svc, port, proto }) => (
              <div
                key={`${svc.id}-${port}`}
                onClick={() => openUrl(proto, port)}
                className="group bg-white border border-[#d0d7de] hover:border-[#007acc] rounded-lg p-4 flex items-center justify-between gap-3 cursor-pointer shadow-[0_1px_2px_rgba(0,0,0,0.03)] transition"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span
                    className="w-3 h-3 rounded-full shrink-0 bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.6)]"
                    title={`${proto.toUpperCase()} 可连通`}
                  />
                  <div className="min-w-0">
                    <div className="font-semibold text-sm text-[#1f2328] group-hover:text-[#007acc] truncate transition">
                      {svc.config.name}
                    </div>
                    <div className="text-xs font-mono text-[#616161] truncate mt-0.5">
                      {proto}://127.0.0.1:{port}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <span className="text-[11px] px-2 py-0.5 rounded-full border bg-emerald-50 text-emerald-700 border-emerald-200 uppercase">
                    {proto}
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
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
