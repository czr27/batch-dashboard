import React, { useEffect, useRef, useState } from "react";
import { Monitor, MousePointerClick, Pause, Play, Maximize2, Wifi, WifiOff } from "lucide-react";
import { buildWsUrl } from "../api";

export const ScreenMonitor: React.FC = () => {
  const [intervalSec, setIntervalSec] = useState<number>(() => {
    const raw = localStorage.getItem("bd_screen_interval");
    if (raw === null) return 0; // Default: Adaptive FPS
    const saved = Number(raw);
    return saved === 0 || saved === 1 || saved === 2 || saved === 5 ? saved : 0;
  });
  const [quality, setQuality] = useState<number>(() => {
    const saved = Number(localStorage.getItem("bd_screen_quality"));
    return saved === 60 || saved === 75 || saved === 90 ? saved : 75;
  });
  const [paused, setPaused] = useState(false);
  const [remoteControl, setRemoteControl] = useState(false);
  const [connected, setConnected] = useState(false);
  const [imgSrc, setImgSrc] = useState<string | null>(null);
  const [frameInfo, setFrameInfo] = useState<{ sizeKb: number; fps: number }>({
    sizeKb: 0,
    fps: 0,
  });

  const prevUrlRef = useRef<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const lastFrameTsRef = useRef<number>(0);
  const wsRef = useRef<WebSocket | null>(null);
  const intervalRef = useRef<number>(intervalSec);
  intervalRef.current = intervalSec;

  // Long-press (1s = right click) & click state
  const longPressTimerRef = useRef<number | null>(null);
  const longPressFiredRef = useRef<boolean>(false);
  const pointerDownPosRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    localStorage.setItem("bd_screen_interval", String(intervalSec));
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ interval: intervalSec, quality }));
    }
  }, [intervalSec]);

  useEffect(() => {
    localStorage.setItem("bd_screen_quality", String(quality));
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ interval: intervalSec, quality }));
    }
  }, [quality]);

  useEffect(() => {
    if (paused) {
      setConnected(false);
      return;
    }

    let disposed = false;
    let reconnectTimer: number | null = null;

    const connect = () => {
      if (disposed) return;
      const ws = new WebSocket(
        buildWsUrl(`/ws/screen?interval=${intervalRef.current}&quality=${quality}`)
      );
      wsRef.current = ws;
      ws.binaryType = "blob";

      ws.onopen = () => {
        if (!disposed) setConnected(true);
      };

      ws.onmessage = (ev) => {
        if (disposed) return;
        const blob = ev.data as Blob;
        const url = URL.createObjectURL(blob);
        if (prevUrlRef.current) {
          URL.revokeObjectURL(prevUrlRef.current);
        }
        prevUrlRef.current = url;
        setImgSrc(url);

        if (intervalRef.current === 0 && ws.readyState === WebSocket.OPEN) {
          ws.send("ack");
        }

        const nowMs = performance.now();
        const dt = lastFrameTsRef.current ? (nowMs - lastFrameTsRef.current) / 1000 : 0;
        lastFrameTsRef.current = nowMs;
        const instFps = dt > 0.01 ? 1 / dt : 0;

        setFrameInfo((prev) => ({
          sizeKb: Math.round(blob.size / 1024),
          fps: prev.fps ? prev.fps * 0.6 + instFps * 0.4 : instFps,
        }));
      };

      ws.onclose = () => {
        if (wsRef.current === ws) wsRef.current = null;
        setConnected(false);
        if (!disposed) {
          reconnectTimer = window.setTimeout(connect, 1000);
        }
      };
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [paused]);

  useEffect(() => {
    return () => {
      if (prevUrlRef.current) {
        URL.revokeObjectURL(prevUrlRef.current);
        prevUrlRef.current = null;
      }
    };
  }, []);

  // Keyboard capture & passthrough when remote control is enabled
  useEffect(() => {
    if (!remoteControl) return;
    const onKeyDown = (e: KeyboardEvent) => {
      // Ignore pure modifier key presses
      if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: "key",
            key: e.key,
            ctrl: e.ctrlKey,
            alt: e.altKey,
            shift: e.shiftKey,
          })
        );
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [remoteControl]);

  const getNormalizedCoords = (clientX: number, clientY: number) => {
    const img = imgRef.current;
    if (!img) return null;
    const rect = img.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const nx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    return { nx, ny };
  };

  const clearLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLImageElement>) => {
    if (!remoteControl) return;
    if (e.button === 2) {
      // Desktop right-click: trigger right-click immediately
      const coords = getNormalizedCoords(e.clientX, e.clientY);
      if (coords && wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({ type: "click", nx: coords.nx, ny: coords.ny, button: "right" })
        );
      }
      return;
    }
    const coords = getNormalizedCoords(e.clientX, e.clientY);
    if (!coords) return;

    longPressFiredRef.current = false;
    pointerDownPosRef.current = { x: e.clientX, y: e.clientY };
    clearLongPress();

    longPressTimerRef.current = window.setTimeout(() => {
      longPressFiredRef.current = true;
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "click", nx: coords.nx, ny: coords.ny, button: "right" }));
      }
    }, 1000);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLImageElement>) => {
    if (!remoteControl) return;
    if (e.button === 2) return;
    clearLongPress();
    if (longPressFiredRef.current) {
      longPressFiredRef.current = false;
      return;
    }
    const down = pointerDownPosRef.current;
    pointerDownPosRef.current = null;
    if (down) {
      const dist = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      if (dist > 10) return; // Ignore drag
    }
    const coords = getNormalizedCoords(e.clientX, e.clientY);
    if (!coords) return;
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: "click",
          nx: coords.nx,
          ny: coords.ny,
          button: e.button === 2 ? "right" : "left",
        })
      );
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLImageElement>) => {
    if (!remoteControl) return;
    const coords = getNormalizedCoords(e.clientX, e.clientY);
    if (!coords) return;
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: "wheel",
          nx: coords.nx,
          ny: coords.ny,
          delta: e.deltaY,
        })
      );
    }
  };

  const handleFullscreen = () => {
    if (!containerRef.current) return;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      containerRef.current.requestFullscreen().catch(() => {});
    }
  };

  return (
    <div ref={containerRef} className="h-full min-h-[calc(100vh-160px)] flex flex-col bg-[#f8f8f8] overflow-hidden">
      {/* Top Toolbar: Group 1 = Quality & Network/Latency, Group 2 = Control Buttons (all equal h-8) */}
      <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-2 px-3 sm:px-5 py-2.5 bg-white border-b border-[#e5e5e5] shrink-0">
        <div className="hidden sm:flex items-center gap-3 shrink-0">
          <div className="flex items-center gap-2">
            <Monitor className="w-4 h-4 text-[#007acc]" />
            <span className="font-semibold text-sm text-[#1f2328] whitespace-nowrap">本机屏幕实时监视</span>
          </div>
          <span className="text-[11px] text-[#616161] hidden 2xl:inline whitespace-nowrap">
            （仅在打开此标签页时按需采集，切走标签页自动停止，零后台开销）
          </span>
        </div>

        <div className="flex flex-col lg:flex-row lg:items-center gap-2 text-xs min-w-0">
          {/* Group 1: Quality + Refresh/Latency + Live Network Status (equal h-8) */}
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
            {/* Quality */}
            <div className="inline-flex items-center h-8 bg-[#eeeeee] border border-[#d4d4d4] rounded-md p-0.5 shrink-0">
              <span className="px-1.5 text-[11px] text-[#616161] whitespace-nowrap">画质</span>
              {[
                { val: 60, label: "流畅" },
                { val: 75, label: "标准" },
                { val: 90, label: "高清" },
              ].map((opt) => (
                <button
                  key={opt.val}
                  onClick={() => setQuality(opt.val)}
                  className={`h-full px-2 rounded font-medium transition whitespace-nowrap ${
                    quality === opt.val
                      ? "bg-white text-[#007acc] shadow-sm"
                      : "text-[#616161] hover:text-[#1f2328]"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {/* Refresh / Latency Mode */}
            <div className="inline-flex items-center h-8 bg-[#eeeeee] border border-[#d4d4d4] rounded-md p-0.5 shrink-0">
              <span className="px-1.5 text-[11px] text-[#616161] whitespace-nowrap">延迟</span>
              {[
                { val: 0, label: "自适应" },
                { val: 1, label: "1秒" },
                { val: 2, label: "2秒" },
                { val: 5, label: "5秒" },
              ].map((opt) => (
                <button
                  key={opt.val}
                  onClick={() => setIntervalSec(opt.val)}
                  className={`h-full px-2 rounded font-medium transition whitespace-nowrap ${
                    intervalSec === opt.val
                      ? "bg-white text-[#007acc] shadow-sm"
                      : "text-[#616161] hover:text-[#1f2328]"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {/* Live Network / FPS Status Pill */}
            <span
              className={`inline-flex items-center gap-1 h-8 px-2.5 rounded-md text-[11px] tabular-nums whitespace-nowrap shrink-0 ${
                paused
                  ? "bg-slate-100 text-slate-600 border border-slate-200"
                  : connected
                  ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                  : "bg-rose-50 text-rose-700 border border-rose-200"
              }`}
            >
              {paused ? (
                "已暂停"
              ) : connected ? (
                <>
                  <Wifi className="w-3.5 h-3.5 shrink-0" />
                  {frameInfo.sizeKb > 0
                    ? `${frameInfo.fps.toFixed(1)} fps · ${frameInfo.sizeKb} KB`
                    : "已连接"}
                </>
              ) : (
                <>
                  <WifiOff className="w-3.5 h-3.5 shrink-0" /> 连接中...
                </>
              )}
            </span>
          </div>

          {/* Group 2: Action Control Buttons (equal h-8) */}
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
            {/* Remote Control Toggle */}
            <button
              onClick={() => setRemoteControl((r) => !r)}
              title="开启后：单击画面=左键，长按1秒=右键，并透传键盘输入"
              className={`inline-flex items-center justify-center gap-1.5 h-8 px-3 rounded-md font-medium border transition whitespace-nowrap shrink-0 ${
                remoteControl
                  ? "bg-[#007acc] text-white border-[#0066b8] shadow-sm"
                  : "bg-[#f3f3f3] text-[#424242] hover:bg-[#e5e5e5] border-[#d0d7de]"
              }`}
            >
              <MousePointerClick className="w-3.5 h-3.5 shrink-0" />
              {remoteControl ? "远控已开启" : "远程控制"}
            </button>

            {/* Pause / Resume */}
            <button
              onClick={() => setPaused((p) => !p)}
              className={`inline-flex items-center justify-center gap-1 h-8 px-3 rounded-md font-medium border transition whitespace-nowrap shrink-0 ${
                paused
                  ? "bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100"
                  : "bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100"
              }`}
            >
              {paused ? (
                <>
                  <Play className="w-3.5 h-3.5 shrink-0" /> 继续监视
                </>
              ) : (
                <>
                  <Pause className="w-3.5 h-3.5 shrink-0" /> 暂停
                </>
              )}
            </button>

            {/* Fullscreen */}
            <button
              onClick={handleFullscreen}
              title="全屏查看"
              className="inline-flex items-center justify-center gap-1 h-8 px-3 rounded-md font-medium bg-[#f3f3f3] text-[#1f2328] hover:bg-[#e5e5e5] border border-[#d0d7de] transition whitespace-nowrap shrink-0"
            >
              <Maximize2 className="w-3.5 h-3.5 shrink-0" />
              全屏
            </button>
          </div>
        </div>
      </div>

      {/* Screen Viewport */}
      <div className="flex-1 min-h-0 p-4 flex flex-col items-center justify-center overflow-hidden bg-[#f0f2f5] relative">
        {remoteControl && (
          <div className="mb-2 px-3 py-1 rounded-full bg-[#007acc]/10 border border-[#007acc]/30 text-[11px] text-[#005a9e] font-medium shrink-0">
            远控已激活：单击画面 = 左键 · 长按 1 秒 = 右键 · 滚轮 & 键盘输入实时透传
          </div>
        )}
        {imgSrc ? (
          <img
            ref={imgRef}
            src={imgSrc}
            alt="本机屏幕实时画面"
            draggable={false}
            onPointerDown={handlePointerDown}
            onPointerUp={handlePointerUp}
            onPointerCancel={clearLongPress}
            onPointerLeave={clearLongPress}
            onWheel={handleWheel}
            onContextMenu={(e) => {
              if (remoteControl) e.preventDefault();
            }}
            className={`max-w-full max-h-full object-contain rounded-lg shadow-lg bg-black select-none ${
              remoteControl
                ? "border-2 border-[#007acc] cursor-crosshair"
                : "border border-[#d0d7de]"
            }`}
          />
        ) : (
          <div className="flex flex-col items-center gap-2 text-sm text-[#616161]">
            <Monitor className="w-10 h-10 text-[#b0b8c1] animate-pulse" />
            <span>正在获取本机屏幕画面...</span>
          </div>
        )}
      </div>
    </div>
  );
};
