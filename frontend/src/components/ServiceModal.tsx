import React, { useEffect, useRef, useState } from "react";
import {
  Clock,
  Folder,
  FolderOpen,
  HardDrive,
  Link2,
  FileTerminal,
  CornerLeftUp,
  Search,
  ShieldCheck,
  Hand,
  X,
  Check,
} from "lucide-react";
import { api } from "../api";
import type {
  FsBrowseResponse,
  FsEntryFile,
  FsRootsResponse,
  ScheduleConfig,
  ServiceFormPayload,
  ServiceSnapshot,
  StartMode,
} from "../types";

interface Props {
  open: boolean;
  editingService: ServiceSnapshot | null;
  onClose: () => void;
  onSaved: () => void;
  notify: (msg: string, kind?: "success" | "error" | "info") => void;
}

const DEFAULT_SCHEDULE: ScheduleConfig = {
  schedule_type: "interval",
  time_mode: "daily",
  daily_time: "08:00",
  once_at: "",
  interval_seconds: 1800,
  run_on_boot_too: false,
  conflict_policy: "skip",
};

export const ServiceModal: React.FC<Props> = ({
  open,
  editingService,
  onClose,
  onSaved,
  notify,
}) => {
  const [name, setName] = useState("");
  const [batPath, setBatPath] = useState("");
  const [workingDir, setWorkingDir] = useState("");
  const [args, setArgs] = useState("");
  const [startMode, setStartMode] = useState<StartMode>("manual");
  const [keepAliveDelay, setKeepAliveDelay] = useState(3);
  const [schedule, setSchedule] = useState<ScheduleConfig>(DEFAULT_SCHEDULE);
  const [hideChildConsoles, setHideChildConsoles] = useState(true);
  const [exemptPathsText, setExemptPathsText] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);

  // Interval helper unit for friendlier UI
  const [intervalValue, setIntervalValue] = useState(30);
  const [intervalUnit, setIntervalUnit] = useState<"sec" | "min" | "hour">("min");

  // File Browser Drawer state
  const [browserOpen, setBrowserOpen] = useState(false);
  const [roots, setRoots] = useState<FsRootsResponse | null>(null);
  const [browseData, setBrowseData] = useState<FsBrowseResponse | null>(null);
  const [browseFilter, setBrowseFilter] = useState("");
  const [browseLoading, setBrowseLoading] = useState(false);
  const backdropDownRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    if (editingService) {
      const c = editingService.config;
      setName(c.name);
      setBatPath(c.bat_path);
      setWorkingDir(c.working_dir);
      setArgs(c.args);
      setStartMode(c.start_mode);
      setKeepAliveDelay(c.keep_alive_delay_sec);
      setSchedule({ ...DEFAULT_SCHEDULE, ...c.schedule });
      setHideChildConsoles(c.hide_child_consoles);
      setExemptPathsText((c.exempt_paths || []).join("\n"));
      setNotes(c.notes || "");

      const secs = c.schedule?.interval_seconds || 1800;
      if (secs % 3600 === 0) {
        setIntervalUnit("hour");
        setIntervalValue(secs / 3600);
      } else if (secs % 60 === 0) {
        setIntervalUnit("min");
        setIntervalValue(secs / 60);
      } else {
        setIntervalUnit("sec");
        setIntervalValue(secs);
      }
      setBrowserOpen(false);
    } else {
      setName("");
      setBatPath("");
      setWorkingDir("");
      setArgs("");
      setStartMode("keep_alive");
      setKeepAliveDelay(3);
      setSchedule({ ...DEFAULT_SCHEDULE });
      setIntervalUnit("min");
      setIntervalValue(30);
      setHideChildConsoles(true);
      setExemptPathsText("");
      setNotes("");
      setBrowserOpen(false);
    }
  }, [open, editingService]);

  const loadDirectory = async (dirPath?: string) => {
    setBrowseLoading(true);
    try {
      const data = await api.browseFs(dirPath);
      setBrowseData(data);
      setBrowseFilter("");
    } catch (err: any) {
      notify(err.message || "无法读取目录", "error");
    } finally {
      setBrowseLoading(false);
    }
  };

  const openFileBrowser = async () => {
    setBrowserOpen(true);
    try {
      let r = roots;
      if (!r) {
        r = await api.getFsRoots();
        setRoots(r);
      }
      const startDir = workingDir || r.default_dir;
      await loadDirectory(startDir);
    } catch (err: any) {
      notify(err.message || "打开文件浏览器失败", "error");
    }
  };

  const handleSelectFile = (file: FsEntryFile) => {
    setBatPath(file.target_path);
    setWorkingDir(file.working_dir);
    if (file.args && !args) setArgs(file.args);
    if (!name.trim()) setName(file.suggested_name);
    setBrowserOpen(false);
  };

  const handleResolveTypedPath = async () => {
    const trimmed = batPath.trim();
    if (!trimmed) return;
    try {
      const res = await api.resolvePath(trimmed);
      setBatPath(res.bat_path);
      if (!workingDir.trim()) setWorkingDir(res.working_dir);
      if (!name.trim()) setName(res.suggested_name);
      if (res.args && !args.trim()) setArgs(res.args);
    } catch {
      // ignore
    }
  };

  const computeIntervalSeconds = () => {
    const v = Math.max(1, Number(intervalValue) || 1);
    if (intervalUnit === "hour") return v * 3600;
    if (intervalUnit === "min") return v * 60;
    return Math.max(5, v);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!batPath.trim()) {
      notify("请填写或浏览选择批处理文件路径", "error");
      return;
    }
    setSaving(true);
    try {
      const payload: ServiceFormPayload = {
        name: name.trim(),
        bat_path: batPath.trim(),
        working_dir: workingDir.trim(),
        args: args.trim(),
        start_mode: startMode,
        keep_alive_delay_sec: Math.max(1, Number(keepAliveDelay) || 3),
        schedule: {
          ...schedule,
          interval_seconds: computeIntervalSeconds(),
        },
        hide_child_consoles: hideChildConsoles,
        exempt_paths: exemptPathsText
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean),
        notes: notes.trim(),
      };

      if (editingService) {
        await api.updateService(editingService.id, payload);
        notify(`已更新服务「${payload.name || "未命名"}」`, "success");
      } else {
        await api.createService(payload);
        notify(`已添加服务「${payload.name || "新服务"}」`, "success");
      }
      onSaved();
      onClose();
    } catch (err: any) {
      notify(err.message || "保存失败", "error");
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  const filteredDirs =
    browseData?.directories.filter((d) =>
      d.name.toLowerCase().includes(browseFilter.toLowerCase())
    ) || [];
  const filteredFiles =
    browseData?.files.filter(
      (f) =>
        f.name.toLowerCase().includes(browseFilter.toLowerCase()) ||
        f.target_path.toLowerCase().includes(browseFilter.toLowerCase())
    ) || [];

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
        className="bg-white border border-[#d0d7de] rounded-xl shadow-2xl w-full max-w-3xl max-h-[92vh] flex flex-col overflow-hidden text-[#1f2328]"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-[#e5e5e5] bg-[#f8f8f8]">
          <div className="flex items-center gap-2.5">
            <FileTerminal className="w-5 h-5 text-[#007acc]" />
            <h2 className="text-base font-semibold text-[#1f2328]">
              {editingService ? "编辑批处理服务" : "注册新批处理服务"}
            </h2>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-md text-[#616161] hover:text-[#1f2328] hover:bg-[#e8e8e8] transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-6 space-y-5 bg-white">
          {/* Batch File Path + File Browser Trigger */}
          <div>
            <label className="block text-xs font-medium text-[#424242] mb-1.5">
              可执行路径 / 命令 (.bat / .cmd / .lnk / .exe 或 python、npm、pip 等无后缀命令) <span className="text-rose-600">*</span>
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={batPath}
                onChange={(e) => setBatPath(e.target.value)}
                onBlur={handleResolveTypedPath}
                placeholder="例如 D:\scripts\start_app.bat 或 C:\Python310\python.exe 或 python"
                className="flex-1 bg-white border border-[#d0d7de] rounded-md px-3.5 py-2 text-sm font-mono text-[#1f2328] placeholder:text-[#8c8c8c] focus:outline-none focus:border-[#007acc]"
              />
              <button
                type="button"
                onClick={() => (browserOpen ? setBrowserOpen(false) : openFileBrowser())}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md text-sm font-medium bg-[#eef6ff] text-[#007acc] border border-[#cce4ff] hover:bg-[#dceeff] transition shrink-0"
              >
                <FolderOpen className="w-4 h-4" />
                {browserOpen ? "收起浏览" : "浏览定位"}
              </button>
            </div>
          </div>

          {/* Embedded File Browser Panel */}
          {browserOpen && (
            <div className="bg-[#f8f9fa] border border-[#007acc]/35 rounded-lg p-3.5 space-y-3">
              {/* Shortcuts & Drives */}
              <div className="flex flex-wrap items-center gap-1.5">
                {roots?.shortcuts.map((sc) => (
                  <button
                    key={sc.path}
                    type="button"
                    onClick={() => loadDirectory(sc.path)}
                    className="px-2.5 py-1 rounded text-xs bg-[#eef6ff] text-[#007acc] hover:bg-[#dceeff] border border-[#cce4ff] transition"
                  >
                    ★ {sc.label}
                  </button>
                ))}
                <span className="text-[#d4d4d4] mx-1">|</span>
                {roots?.drives.map((drv) => (
                  <button
                    key={drv}
                    type="button"
                    onClick={() => loadDirectory(drv)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs bg-white text-[#424242] hover:bg-[#eeeeee] border border-[#d0d7de] transition font-mono"
                  >
                    <HardDrive className="w-3 h-3 text-[#616161]" />
                    {drv}
                  </button>
                ))}
              </div>

              {/* Current Path Bar & Filter */}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!browseData?.parent_dir}
                  onClick={() => browseData?.parent_dir && loadDirectory(browseData.parent_dir)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-xs bg-white text-[#1f2328] hover:bg-[#eeeeee] border border-[#d0d7de] disabled:opacity-40 transition shrink-0"
                >
                  <CornerLeftUp className="w-3.5 h-3.5" />
                  上级
                </button>
                <div className="flex-1 bg-white border border-[#d0d7de] rounded-md px-3 py-1.5 text-xs font-mono text-[#424242] truncate">
                  {browseData?.current_dir || "加载中..."}
                </div>
                <div className="relative w-44">
                  <Search className="w-3.5 h-3.5 text-[#8c8c8c] absolute left-2.5 top-2" />
                  <input
                    type="text"
                    value={browseFilter}
                    onChange={(e) => setBrowseFilter(e.target.value)}
                    placeholder="过滤文件..."
                    className="w-full bg-white border border-[#d0d7de] rounded-md pl-8 pr-2.5 py-1 text-xs text-[#1f2328] focus:outline-none focus:border-[#007acc]"
                  />
                </div>
              </div>

              {/* Directory & File List */}
              <div className="max-h-56 overflow-y-auto divide-y divide-[#eaecef] border border-[#d0d7de] rounded-md bg-white">
                {browseLoading ? (
                  <div className="p-6 text-center text-xs text-[#616161]">正在读取目录...</div>
                ) : filteredDirs.length === 0 && filteredFiles.length === 0 ? (
                  <div className="p-6 text-center text-xs text-[#8c8c8c]">
                    当前目录下没有子文件夹或 .bat / .cmd / .lnk 文件
                  </div>
                ) : (
                  <>
                    {filteredDirs.map((dir) => (
                      <button
                        key={dir.path}
                        type="button"
                        onClick={() => loadDirectory(dir.path)}
                        className="w-full flex items-center gap-2.5 px-3 py-2 text-left text-xs hover:bg-[#f3f3f3] transition"
                      >
                        <Folder className="w-4 h-4 text-amber-500 shrink-0" />
                        <span className="text-[#1f2328] font-medium truncate">{dir.name}</span>
                      </button>
                    ))}
                    {filteredFiles.map((f) => (
                      <button
                        key={f.path}
                        type="button"
                        onClick={() => handleSelectFile(f)}
                        className="w-full flex items-center justify-between gap-3 px-3 py-2 text-left text-xs hover:bg-[#eef6ff] transition group"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          {f.kind === "lnk" ? (
                            <Link2 className="w-4 h-4 text-violet-600 shrink-0" />
                          ) : (
                            <FileTerminal className="w-4 h-4 text-emerald-600 shrink-0" />
                          )}
                          <div className="min-w-0">
                            <div className="text-[#1f2328] font-medium truncate">{f.name}</div>
                            {f.kind === "lnk" && (
                              <div className="text-[11px] font-mono text-[#616161] truncate">
                                → {f.target_path}
                              </div>
                            )}
                          </div>
                        </div>
                        <span className="px-2 py-0.5 rounded bg-[#007acc] text-white opacity-0 group-hover:opacity-100 transition shrink-0">
                          选择此项
                        </span>
                      </button>
                    ))}
                  </>
                )}
              </div>
            </div>
          )}

          {/* Service Name & Notes */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-[#424242] mb-1.5">
                服务显示名称
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="留空则自动使用文件名"
                className="w-full bg-white border border-[#d0d7de] rounded-md px-3.5 py-2 text-sm text-[#1f2328] placeholder:text-[#8c8c8c] focus:outline-none focus:border-[#007acc]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#424242] mb-1.5">
                备注说明 (可选)
              </label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="例如：内网穿透客户端 / 每日数据同步"
                className="w-full bg-white border border-[#d0d7de] rounded-md px-3.5 py-2 text-sm text-[#1f2328] placeholder:text-[#8c8c8c] focus:outline-none focus:border-[#007acc]"
              />
            </div>
          </div>

          {/* Working Directory & Arguments */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-[#424242] mb-1.5">
                工作目录 (默认取批处理所在目录)
              </label>
              <input
                type="text"
                value={workingDir}
                onChange={(e) => setWorkingDir(e.target.value)}
                placeholder="自动设置为批处理所在文件夹"
                className="w-full bg-white border border-[#d0d7de] rounded-md px-3.5 py-2 text-sm font-mono text-[#1f2328] placeholder:text-[#8c8c8c] focus:outline-none focus:border-[#007acc]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#424242] mb-1.5">
                附加启动参数 (可选)
              </label>
              <input
                type="text"
                value={args}
                onChange={(e) => setArgs(e.target.value)}
                placeholder="例如 --env prod"
                className="w-full bg-white border border-[#d0d7de] rounded-md px-3.5 py-2 text-sm font-mono text-[#1f2328] placeholder:text-[#8c8c8c] focus:outline-none focus:border-[#007acc]"
              />
            </div>
          </div>

          {/* Start Mode Selector */}
          <div>
            <label className="block text-xs font-medium text-[#424242] mb-2">启动方式</label>
            <div className="grid grid-cols-3 gap-3">
              <button
                type="button"
                onClick={() => setStartMode("keep_alive")}
                className={`flex items-center gap-2.5 p-3 rounded-lg border text-left transition ${
                  startMode === "keep_alive"
                    ? "bg-emerald-50 border-emerald-500 text-emerald-900"
                    : "bg-[#f8f9fa] border-[#e1e4e8] text-[#616161] hover:border-[#b0b8c1]"
                }`}
              >
                <ShieldCheck className="w-5 h-5 text-emerald-600 shrink-0" />
                <div>
                  <div className="text-sm font-semibold">维持</div>
                  <div className="text-[11px] opacity-80">退出自动拉起 · 支持全局一键维持</div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setStartMode("scheduled")}
                className={`flex items-center gap-2.5 p-3 rounded-lg border text-left transition ${
                  startMode === "scheduled"
                    ? "bg-violet-50 border-violet-500 text-violet-900"
                    : "bg-[#f8f9fa] border-[#e1e4e8] text-[#616161] hover:border-[#b0b8c1]"
                }`}
              >
                <Clock className="w-5 h-5 text-violet-600 shrink-0" />
                <div>
                  <div className="text-sm font-semibold">计划</div>
                  <div className="text-[11px] opacity-80">随看板自启 / 指定时刻 / 周期执行</div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setStartMode("manual")}
                className={`flex items-center gap-2.5 p-3 rounded-lg border text-left transition ${
                  startMode === "manual"
                    ? "bg-[#eef6ff] border-[#007acc] text-[#005a9e]"
                    : "bg-[#f8f9fa] border-[#e1e4e8] text-[#616161] hover:border-[#b0b8c1]"
                }`}
              >
                <Hand className="w-5 h-5 text-[#007acc] shrink-0" />
                <div>
                  <div className="text-sm font-semibold">手动</div>
                  <div className="text-[11px] opacity-80">仅在手动点击启动按钮时运行</div>
                </div>
              </button>
            </div>
          </div>

          {/* Keep-Alive Specific Options */}
          {startMode === "keep_alive" && (
            <div className="bg-emerald-50/70 border border-emerald-200 rounded-lg p-4 flex items-center justify-between gap-4">
              <div>
                <div className="text-xs font-medium text-emerald-900">维持守护重拉间隔</div>
                <div className="text-[11px] text-[#57606a] mt-0.5">
                  当服务所有进程意外退出后，等待指定秒数自动重新启动（手动点击“结束”则暂停维持）
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <input
                  type="number"
                  min={1}
                  max={3600}
                  value={keepAliveDelay}
                  onChange={(e) => setKeepAliveDelay(Number(e.target.value))}
                  className="w-20 bg-white border border-[#d0d7de] rounded-md px-2.5 py-1.5 text-sm text-center text-[#1f2328]"
                />
                <span className="text-xs text-[#424242]">秒</span>
              </div>
            </div>
          )}

          {/* Schedule Specific Options */}
          {startMode === "scheduled" && (
            <div className="bg-violet-50/60 border border-violet-200 rounded-lg p-4 space-y-4">
              <div className="flex flex-wrap gap-2">
                {[
                  { id: "at_time", label: "指定时间启动" },
                  { id: "interval", label: "周期性启动" },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() =>
                      setSchedule((s) => ({ ...s, schedule_type: opt.id as any }))
                    }
                    className={`px-3 py-1.5 rounded-md text-xs font-medium border transition ${
                      schedule.schedule_type === opt.id
                        ? "bg-violet-600 border-violet-600 text-white"
                        : "bg-white border-[#d0d7de] text-[#424242] hover:bg-[#f3f3f3]"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {schedule.schedule_type === "at_time" && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs text-[#424242] mb-1">时间触发模式</label>
                    <select
                      value={schedule.time_mode}
                      onChange={(e) =>
                        setSchedule((s) => ({ ...s, time_mode: e.target.value as any }))
                      }
                      className="w-full bg-white border border-[#d0d7de] rounded-md px-3 py-2 text-xs text-[#1f2328]"
                    >
                      <option value="daily">每天固定时刻</option>
                      <option value="once">单次指定日期与时间</option>
                    </select>
                  </div>

                  {schedule.time_mode === "daily" ? (
                    <div>
                      <label className="block text-xs text-[#424242] mb-1">每日启动时刻</label>
                      <input
                        type="time"
                        step="1"
                        value={schedule.daily_time}
                        onChange={(e) =>
                          setSchedule((s) => ({ ...s, daily_time: e.target.value }))
                        }
                        className="w-full bg-white border border-[#d0d7de] rounded-md px-3 py-1.5 text-sm text-[#1f2328]"
                      />
                    </div>
                  ) : (
                    <div>
                      <label className="block text-xs text-[#424242] mb-1">指定日期时间</label>
                      <input
                        type="datetime-local"
                        value={schedule.once_at}
                        onChange={(e) =>
                          setSchedule((s) => ({ ...s, once_at: e.target.value }))
                        }
                        className="w-full bg-white border border-[#d0d7de] rounded-md px-3 py-1.5 text-sm text-[#1f2328]"
                      />
                    </div>
                  )}
                </div>
              )}

              {schedule.schedule_type === "interval" && (
                <div className="flex flex-wrap items-center gap-3">
                  <span className="text-xs text-[#424242]">每隔</span>
                  <input
                    type="number"
                    min={1}
                    value={intervalValue}
                    onChange={(e) => setIntervalValue(Number(e.target.value))}
                    className="w-24 bg-white border border-[#d0d7de] rounded-md px-3 py-1.5 text-sm text-[#1f2328] text-center"
                  />
                  <select
                    value={intervalUnit}
                    onChange={(e) => setIntervalUnit(e.target.value as any)}
                    className="bg-white border border-[#d0d7de] rounded-md px-3 py-1.5 text-xs text-[#1f2328]"
                  >
                    <option value="sec">秒 (至少5秒)</option>
                    <option value="min">分钟</option>
                    <option value="hour">小时</option>
                  </select>
                  <span className="text-xs text-[#424242]">触发一次</span>
                </div>
              )}

              {schedule.schedule_type !== "on_boot" && (
                <div className="flex flex-wrap items-center justify-end gap-4 pt-2 border-t border-violet-200/70">
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-[#57606a]">到点时若仍在运行:</span>
                    <select
                      value={schedule.conflict_policy}
                      onChange={(e) =>
                        setSchedule((s) => ({
                          ...s,
                          conflict_policy: e.target.value as any,
                        }))
                      }
                      className="bg-white border border-[#d0d7de] rounded-md px-2.5 py-1 text-xs text-[#1f2328]"
                    >
                      <option value="skip">跳过本次（保持运行）</option>
                      <option value="restart">杀光进程树并重启</option>
                    </select>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Independent Run-on-Boot Checkbox (Applies to Keep-Alive / Scheduled / Manual) */}
          <label className="flex items-center justify-between p-3.5 rounded-lg bg-[#f8f9fa] border border-[#e1e4e8] cursor-pointer">
            <div>
              <div className="text-xs font-medium text-[#1f2328]">
                跟随看板初始启动时自动启动
              </div>
              <div className="text-[11px] text-[#57606a] mt-0.5">
                独立于上方「维持 / 计划 / 手动」模式，勾选后每次看板守护引擎启动时自动拉起该服务
              </div>
            </div>
            <input
              type="checkbox"
              checked={schedule.run_on_boot_too}
              onChange={(e) =>
                setSchedule((s) => ({ ...s, run_on_boot_too: e.target.checked }))
              }
              className="w-4 h-4 rounded border-[#d0d7de] text-[#007acc]"
            />
          </label>

          {/* Child Console Suppression Toggle */}
          <label className="flex items-center justify-between p-3.5 rounded-lg bg-[#f8f9fa] border border-[#e1e4e8] cursor-pointer">
            <div>
              <div className="text-xs font-medium text-[#1f2328]">
                自动隐藏批处理内 <code className="text-[#007acc]">start</code> 派生的独立黑窗
              </div>
              <div className="text-[11px] text-[#57606a] mt-0.5">
                防止含 <code className="text-[#1f2328]">start xxx.exe</code> 的脚本在桌面弹出多余黑色窗口（不影响浏览器和普通 GUI 窗口）
              </div>
            </div>
            <input
              type="checkbox"
              checked={hideChildConsoles}
              onChange={(e) => setHideChildConsoles(e.target.checked)}
              className="w-4 h-4 rounded border-[#d0d7de] text-[#007acc]"
            />
          </label>

          {/* Bypass Detached Process Paths / Command Lines */}
          <div>
            <label className="block text-xs font-medium text-[#424242] mb-1">
              重启 / 结束时 Bypass 的派生进程（每行一条，支持完整命令行含启动参数或可执行文件路径）
            </label>
            <textarea
              rows={2}
              value={exemptPathsText}
              onChange={(e) => setExemptPathsText(e.target.value)}
              placeholder={"例如：E:\\Tools\\helper.exe\n也可以点击服务的「n 进程」或到「性能看板」直接勾选添加"}
              className="w-full bg-white border border-[#d0d7de] rounded-md px-3 py-2 text-xs font-mono text-[#1f2328] placeholder:text-[#8c8c8c] focus:outline-none focus:border-[#007acc]"
            />
          </div>

          {/* Footer Buttons */}
          <div className="flex items-center justify-end gap-3 pt-2 border-t border-[#e5e5e5]">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-md text-sm text-[#424242] bg-[#f3f3f3] border border-[#d0d7de] hover:bg-[#e5e5e5] transition"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-5 py-2 rounded-md text-sm font-medium bg-[#007acc] hover:bg-[#0066b8] text-white transition disabled:opacity-50"
            >
              <Check className="w-4 h-4" />
              {saving ? "保存中..." : editingService ? "保存修改" : "添加服务"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
