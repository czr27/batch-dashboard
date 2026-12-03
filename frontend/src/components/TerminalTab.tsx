import React, { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "@xterm/xterm/css/xterm.css";
import {
  Play,
  Square,
  RotateCw,
  Eraser,
  ArrowDownToLine,
  Cpu,
  HardDrive,
  Layers,
  TerminalSquare,
  Ban,
} from "lucide-react";
import { api, buildWsUrl } from "../api";
import { ProcessManagerModal } from "./ProcessTreePanel";
import type { ServiceSnapshot } from "../types";

interface Props {
  serviceId: string;
  service: ServiceSnapshot | undefined;
  visible: boolean;
  notify: (msg: string, kind?: "success" | "error" | "info") => void;
}

export const TerminalTab: React.FC<Props> = ({
  serviceId,
  service,
  visible,
  notify,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [procModalOpen, setProcModalOpen] = useState(false);

  useEffect(() => {
    if (!containerRef.current) return;

    const term = new Terminal({
      cursorBlink: true,
      fontSize: 13.5,
      lineHeight: 1.28,
      fontFamily: '"Cascadia Mono", "JetBrains Mono", Consolas, "Microsoft YaHei Mono", monospace',
      scrollback: 8000,
      convertEol: false,
      theme: {
        background: "#ffffff",
        foreground: "#1f2328",
        cursor: "#007acc",
        cursorAccent: "#ffffff",
        selectionBackground: "rgba(0, 122, 204, 0.22)",
        black: "#1f2328",
        red: "#cd3131",
        green: "#008000",
        yellow: "#949800",
        blue: "#0451a5",
        magenta: "#bc05bc",
        cyan: "#0598bc",
        white: "#555555",
        brightBlack: "#666666",
        brightRed: "#cd3131",
        brightGreen: "#14ce14",
        brightYellow: "#b5ba00",
        brightBlue: "#0451a5",
        brightMagenta: "#bc05bc",
        brightCyan: "#0598bc",
        brightWhite: "#1f2328",
      },
    });

    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.loadAddon(new WebLinksAddon());
    term.open(containerRef.current);

    termRef.current = term;
    fitRef.current = fitAddon;

    let disposed = false;
    let reconnectTimer: number | null = null;

    const connectWs = () => {
      if (disposed) return;
      const ws = new WebSocket(buildWsUrl(`/ws/terminal/${serviceId}`));
      wsRef.current = ws;

      ws.onopen = () => {
        if (disposed) return;
        setWsConnected(true);
        try {
          fitAddon.fit();
          ws.send(
            JSON.stringify({
              type: "resize",
              cols: term.cols,
              rows: term.rows,
            })
          );
        } catch {
          // ignore
        }
      };

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === "history") {
            term.reset();
            if (msg.data) term.write(msg.data);
          } else if (msg.type === "output" && msg.data) {
            term.write(msg.data);
          }
        } catch {
          // ignore malformed packet
        }
      };

      ws.onclose = () => {
        setWsConnected(false);
        if (!disposed) {
          reconnectTimer = window.setTimeout(connectWs, 1500);
        }
      };
    };

    connectWs();

    const dataSub = term.onData((data) => {
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "input", data }));
      }
    });

    const resizeObserver = new ResizeObserver(() => {
      if (!containerRef.current || containerRef.current.clientWidth === 0) return;
      try {
        fitAddon.fit();
        const ws = wsRef.current;
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(
            JSON.stringify({
              type: "resize",
              cols: term.cols,
              rows: term.rows,
            })
          );
        }
      } catch {
        // ignore
      }
    });
    resizeObserver.observe(containerRef.current);

    return () => {
      disposed = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      resizeObserver.disconnect();
      dataSub.dispose();
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
      term.dispose();
    };
  }, [serviceId]);

  // Refit & focus when tab becomes visible
  useEffect(() => {
    if (visible && fitRef.current && termRef.current) {
      const timer = window.setTimeout(() => {
        try {
          fitRef.current?.fit();
          termRef.current?.focus();
          const ws = wsRef.current;
          if (ws && ws.readyState === WebSocket.OPEN && termRef.current) {
            ws.send(
              JSON.stringify({
                type: "resize",
                cols: termRef.current.cols,
                rows: termRef.current.rows,
              })
            );
          }
        } catch {
          // ignore
        }
      }, 40);
      return () => window.clearTimeout(timer);
    }
  }, [visible]);

  const runAction = async (
    actionName: string,
    fn: () => Promise<any>,
    okText: string
  ) => {
    setBusyAction(actionName);
    try {
      await fn();
      notify(okText, "info");
      termRef.current?.focus();
    } catch (err: any) {
      notify(err.message || "操作失败", "error");
    } finally {
      setBusyAction(null);
    }
  };

  const sendCtrlC = () => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "input", data: "\x03" }));
      termRef.current?.focus();
    }
  };

  const handleClear = async () => {
    termRef.current?.clear();
    try {
      await api.clearTerminal(serviceId);
    } catch {
      // ignore
    }
    termRef.current?.focus();
  };

  const isRunning = service?.is_alive || service?.status === "running";
  const isTransitioning =
    service?.status === "starting" ||
    service?.status === "stopping" ||
    service?.status === "restarting";

  return (
    <div
      className={`flex flex-col h-full bg-white ${
        visible ? "flex" : "hidden"
      }`}
    >
      {/* Top Interactive Action & Telemetry Bar */}
      <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-2 px-3 sm:px-4 py-2 bg-[#f8f8f8] border-b border-[#e5e5e5] shrink-0">
        <div className="flex items-center justify-between sm:justify-start gap-2.5 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                isRunning
                  ? "bg-emerald-500 shadow-[0_0_6px_rgba(16,185,129,0.5)]"
                  : isTransitioning
                  ? "bg-amber-500 animate-pulse"
                  : "bg-slate-400"
              }`}
            />
            <span className="font-semibold text-sm text-[#1f2328] truncate">
              {service?.config.name || "服务终端"}
            </span>
          </div>

          <span className="text-xs font-mono text-[#616161] hidden lg:inline truncate max-w-md">
            {service?.config.bat_path}
          </span>

          {/* Process Tree Pill (Click to open Process Manager & Bypass Modal) */}
          {service && service.process_count > 0 && (
            <button
              type="button"
              onClick={() => setProcModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-2.5 h-6 rounded-full text-xs bg-[#eef6ff] text-[#0066b8] border border-[#cce4ff] hover:bg-[#dceeff] cursor-pointer transition whitespace-nowrap shrink-0"
              title="点击打开进程管理 & Bypass 面板"
            >
              <Layers className="w-3.5 h-3.5 shrink-0" />
              <span className="tabular-nums">{service.process_count} 进程</span>
              <span className="text-[#57606a] hidden xl:inline truncate max-w-xs">
                ({service.processes.map((p) => `${p.name}:${p.pid}`).join(", ")})
              </span>
            </button>
          )}

          {/* Live Metrics Pill */}
          {service && isRunning && (
            <div className="hidden md:flex items-center gap-3 text-xs text-[#424242] tabular-nums bg-white px-3 py-1 rounded-md border border-[#e0e0e0] shrink-0">
              <span className="inline-flex items-center gap-1">
                <Cpu className="w-3.5 h-3.5 text-[#007acc]" />
                {service.metrics.cpu_percent.toFixed(1)}%
              </span>
              <span className="text-[#d4d4d4]">|</span>
              <span>内存 {service.metrics.memory_mb.toFixed(1)} MB</span>
              <span className="text-[#d4d4d4]">|</span>
              <span className="inline-flex items-center gap-1">
                <HardDrive className="w-3.5 h-3.5 text-amber-600" />
                R {service.metrics.disk_read_mb_s.toFixed(2)} / W{" "}
                {service.metrics.disk_write_mb_s.toFixed(2)} MB/s
              </span>
            </div>
          )}
        </div>

        {/* Right Controls: Start / Restart / Stop / Ctrl+C / Clear (single row, equal height, no wrap) */}
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar max-w-full">
          <span
            className={`inline-flex items-center h-8 text-[11px] px-2 rounded-md whitespace-nowrap shrink-0 ${
              wsConnected
                ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                : "bg-rose-50 text-rose-700 border border-rose-200"
            }`}
          >
            <span className="sm:hidden">{wsConnected ? "已连接" : "重连中"}</span>
            <span className="hidden sm:inline">
              {wsConnected ? "交互已连接 · 可直接键入" : "重连终端流..."}
            </span>
          </span>

          {!isRunning ? (
            <button
              onClick={() =>
                runAction(
                  "start",
                  () => api.startService(serviceId),
                  `已启动「${service?.config.name}」`
                )
              }
              disabled={!!busyAction || isTransitioning}
              className="inline-flex items-center justify-center gap-1 h-8 px-2.5 sm:px-3 rounded-md text-xs font-medium bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-45 disabled:cursor-not-allowed transition whitespace-nowrap shrink-0"
            >
              {busyAction === "start" || service?.status === "starting" ? (
                <>
                  <RotateCw className="w-3.5 h-3.5 animate-spin shrink-0" />
                  启动中
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5 shrink-0" />
                  启动
                </>
              )}
            </button>
          ) : (
            <button
              onClick={sendCtrlC}
              disabled={!!busyAction || isTransitioning}
              title="向当前命令行发送 Ctrl+C 中断信号"
              className="inline-flex items-center justify-center gap-1 h-8 px-2.5 rounded-md text-xs font-medium bg-white text-[#424242] hover:bg-[#f0f0f0] border border-[#d0d7de] disabled:opacity-45 disabled:cursor-not-allowed transition whitespace-nowrap shrink-0"
            >
              <Ban className="w-3.5 h-3.5 text-amber-600 shrink-0" />
              Ctrl+C
            </button>
          )}

          <button
            onClick={() =>
              runAction(
                "restart",
                () => api.restartService(serviceId),
                `已重启「${service?.config.name}」（旧进程树已全部清理）`
              )
            }
            disabled={!isRunning || !!busyAction || isTransitioning}
            title={!isRunning ? "服务未启动" : "彻底杀死所有关联子进程后重新启动批处理"}
            className="inline-flex items-center justify-center gap-1 h-8 px-2.5 sm:px-3 rounded-md text-xs font-medium bg-[#007acc] text-white hover:bg-[#0066b8] disabled:opacity-45 disabled:cursor-not-allowed transition whitespace-nowrap shrink-0"
          >
            <RotateCw
              className={`w-3.5 h-3.5 shrink-0 ${
                service?.status === "restarting" || busyAction === "restart"
                  ? "animate-spin"
                  : ""
              }`}
            />
            {service?.status === "restarting" || busyAction === "restart" ? "重启中" : "重启"}
          </button>

          <button
            onClick={() =>
              runAction(
                "stop",
                () => api.stopService(serviceId),
                `已结束「${service?.config.name}」及其所有派生子进程`
              )
            }
            disabled={!isRunning || !!busyAction || isTransitioning}
            className="inline-flex items-center justify-center gap-1 h-8 px-2.5 sm:px-3 rounded-md text-xs font-medium bg-rose-600 text-white hover:bg-rose-700 disabled:opacity-40 disabled:cursor-not-allowed transition whitespace-nowrap shrink-0"
          >
            {service?.status === "stopping" || busyAction === "stop" ? (
              <>
                <RotateCw className="w-3.5 h-3.5 animate-spin shrink-0" />
                结束中
              </>
            ) : (
              <>
                <Square className="w-3.5 h-3.5 shrink-0" />
                结束
              </>
            )}
          </button>

          <div className="h-4 w-px bg-[#d4d4d4] mx-0.5 shrink-0" />

          <button
            onClick={() => termRef.current?.scrollToBottom()}
            title="滚动到底部"
            className="inline-flex items-center justify-center w-8 h-8 rounded-md text-[#616161] hover:text-[#1f2328] hover:bg-[#e8e8e8] transition shrink-0"
          >
            <ArrowDownToLine className="w-4 h-4" />
          </button>

          <button
            onClick={handleClear}
            title="清空终端回显缓存"
            className="inline-flex items-center justify-center w-8 h-8 rounded-md text-[#616161] hover:text-[#1f2328] hover:bg-[#e8e8e8] transition shrink-0"
          >
            <Eraser className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Xterm.js Full Interactive Canvas */}
      <div className="flex-1 min-h-0 relative bg-white" onClick={() => termRef.current?.focus()}>
        <div ref={containerRef} className="w-full h-full" />
        {!service && (
          <div className="absolute inset-0 flex items-center justify-center bg-white/90 text-[#616161] text-sm gap-2">
            <TerminalSquare className="w-5 h-5" />
            该服务已被移除
          </div>
        )}
      </div>

      <ProcessManagerModal
        svc={procModalOpen && service ? service : null}
        onClose={() => setProcModalOpen(false)}
      />
    </div>
  );
};
