import React, { useRef } from "react";
import { Layers, X } from "lucide-react";
import { api } from "../api";
import type { ServiceSnapshot } from "../types";

export const ProcessTreePanel: React.FC<{
  svc: ServiceSnapshot;
}> = ({ svc }) => {
  const handleToggleBypass = async (exePath: string, nextBypass: boolean) => {
    try {
      await api.setExemptPath(svc.id, exePath, nextBypass);
    } catch {
      // ignore
    }
  };

  if (svc.processes.length === 0) {
    return (
      <div className="text-[11px] font-mono text-[#8c8c8c] bg-[#f6f8fa] px-3 py-2 rounded-md border border-[#e1e4e8]">
        当前无运行进程
      </div>
    );
  }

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
  ): React.ReactNode => {
    const kind =
      node.kind ||
      (svc.root_pid && node.pid === svc.root_pid
        ? "root"
        : depth > 0
        ? "child"
        : "detached");
    const kindBadge =
      kind === "root"
        ? { label: "主进程", cls: "bg-[#eef6ff] text-[#007acc] border-[#cce4ff]" }
        : kind === "child"
        ? { label: "父子进程", cls: "bg-teal-50 text-teal-700 border-teal-200" }
        : { label: "派生进程", cls: "bg-violet-50 text-violet-700 border-violet-200" };

    const bypassMode =
      node.bypass_mode || (node.exempt ? "direct" : "none");

    return (
      <div key={node.pid}>
        <div
          className={`flex flex-wrap items-center justify-between gap-2 py-1.5 border-b border-[#eaecef]/60 last:border-b-0 ${
            bypassMode !== "none" ? "opacity-80" : ""
          }`}
          style={{ paddingLeft: `${depth * 16}px` }}
        >
          <div className="flex items-center gap-1.5 min-w-0 flex-1">
            <span className="text-[#8c8c8c] shrink-0">{depth === 0 ? "●" : "└─"}</span>
            <span
              className={`text-[10px] px-1.5 py-0.2 rounded border shrink-0 ${kindBadge.cls}`}
            >
              {kindBadge.label}
            </span>
            <span className="font-semibold text-[#1f2328] shrink-0">{node.name}</span>
            <span className="text-[#007acc] shrink-0">#{node.pid}</span>

            {bypassMode === "direct" && (
              <span className="text-[10px] px-1.5 py-0.2 rounded bg-amber-100 text-amber-800 border border-amber-300 font-semibold shrink-0">
                Bypass
              </span>
            )}
            {bypassMode === "inherited" && (
              <span className="text-[10px] px-1.5 py-0.2 rounded bg-amber-50 text-amber-700 border border-dashed border-amber-300 shrink-0">
                跟随 Bypass
              </span>
            )}

            {(node.cmdline || node.exe_path) && (
              <span
                className="text-[10px] text-[#616161] truncate max-w-md"
                title={
                  node.exe_path
                    ? `路径: ${node.exe_path}\n命令行: ${node.cmdline || ""}`
                    : node.cmdline
                }
              >
                {node.cmdline || node.exe_path}
              </span>
            )}
          </div>

          {svc.id !== "__self__" && (node.cmdline || node.exe_path) && (
            <label
              className="inline-flex items-center gap-1 text-[10px] text-[#424242] hover:text-[#007acc] cursor-pointer shrink-0 select-none"
              title={`Bypass 匹配: ${node.cmdline || node.exe_path}\n勾选后，重启/结束此服务时将绕过该进程及其子进程，并忽略其性能与端口统计`}
            >
              <input
                type="checkbox"
                checked={bypassMode === "direct"}
                onChange={() =>
                  handleToggleBypass(
                    (node.cmdline || node.exe_path)!,
                    bypassMode !== "direct"
                  )
                }
                className="rounded border-[#d0d7de] text-amber-600"
              />
              Bypass
            </label>
          )}
        </div>
        {(childrenMap[node.pid] || []).map((child) => renderNode(child, depth + 1))}
      </div>
    );
  };

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className="text-[11px] font-mono text-[#424242] bg-[#f6f8fa] px-3 py-2 rounded-md border border-[#e1e4e8] space-y-0.5"
    >
      {roots.map((r) => renderNode(r, 0))}
    </div>
  );
};

export const ProcessManagerModal: React.FC<{
  svc: ServiceSnapshot | null;
  onClose: () => void;
}> = ({ svc, onClose }) => {
  const backdropDownRef = useRef(false);
  if (!svc) return null;

  return (
    <div
      onMouseDown={(e) => {
        backdropDownRef.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (backdropDownRef.current && e.target === e.currentTarget) {
          onClose();
        }
        backdropDownRef.current = false;
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 backdrop-blur-[2px] p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-white border border-[#d0d7de] rounded-xl shadow-2xl w-full max-w-3xl max-h-[85vh] flex flex-col overflow-hidden"
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#e5e5e5] bg-[#f8f8f8]">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-[#007acc]" />
            <h3 className="text-sm font-semibold text-[#1f2328]">
              进程管理 & Bypass · {svc.config.name}
            </h3>
            <span className="text-xs px-2 py-0.5 rounded-full bg-[#eef6ff] text-[#007acc] border border-[#cce4ff] tabular-nums">
              {svc.process_count} 进程
            </span>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded-md text-[#616161] hover:bg-[#e8e8e8]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-3">
          <div className="text-xs text-[#616161]">
            勾选 <strong className="text-[#1f2328]">Bypass</strong> 后（按完整命令行含参数匹配），重启或结束该服务时将绕过该进程及其所有子进程，并忽略它们的性能与端口统计。
          </div>
          <ProcessTreePanel svc={svc} />
        </div>
      </div>
    </div>
  );
};
