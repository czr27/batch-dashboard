import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  Check,
  Clock,
  Pencil,
  Play,
  Plus,
  SearchCode,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../api";
import type {
  AutomationRule,
  AutomationScheduleKind,
  AutomationTargetStatus,
  AutomationTriggerType,
  ServiceSnapshot,
} from "../types";

interface Props {
  services: ServiceSnapshot[];
  notify: (msg: string, kind?: "success" | "error" | "info") => void;
}

export const AutomationTab: React.FC<Props> = ({ services, notify }) => {
  const [rules, setRules] = useState<AutomationRule[]>([]);
  const [loading, setLoading] = useState(true);
  const [runningId, setRunningId] = useState<string | null>(null);

  // Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<AutomationRule | null>(null);

  const [name, setName] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [triggerType, setTriggerType] = useState<AutomationTriggerType>("schedule");
  const [scheduleKind, setScheduleKind] = useState<AutomationScheduleKind>("interval");
  const [dailyTime, setDailyTime] = useState("08:00");
  const [onceAt, setOnceAt] = useState("");
  const [intervalVal, setIntervalVal] = useState(5);
  const [intervalUnit, setIntervalUnit] = useState<"sec" | "min" | "hour">("min");
  const [targetServiceId, setTargetServiceId] = useState("*");
  const [keyword, setKeyword] = useState("");
  const [useRegex, setUseRegex] = useState(false);
  const [targetStatus, setTargetStatus] = useState<AutomationTargetStatus>("stopped");
  const [cooldownSec, setCooldownSec] = useState(5);
  const [commandsText, setCommandsText] = useState("");
  const [workingDir, setWorkingDir] = useState("");
  const [saving, setSaving] = useState(false);
  const backdropDownRef = useRef(false);

  const loadRules = useCallback(async () => {
    try {
      const res = await api.getAutomations();
      setRules(res.rules || []);
    } catch (err: any) {
      notify(err.message || "加载计划任务失败", "error");
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    loadRules();
  }, [loadRules]);

  const openCreate = () => {
    setEditing(null);
    setName("");
    setEnabled(true);
    setTriggerType("schedule");
    setScheduleKind("interval");
    setDailyTime("08:00");
    setOnceAt("");
    setIntervalVal(5);
    setIntervalUnit("min");
    setTargetServiceId("*");
    setKeyword("");
    setUseRegex(false);
    setTargetStatus("stopped");
    setCooldownSec(5);
    setCommandsText("");
    setWorkingDir("");
    setModalOpen(true);
  };

  const openEdit = (r: AutomationRule) => {
    setEditing(r);
    setName(r.name);
    setEnabled(r.enabled);
    setTriggerType(r.trigger_type);
    setScheduleKind(r.schedule_kind);
    setDailyTime(r.daily_time || "08:00");
    setOnceAt(r.once_at || "");
    const secs = r.interval_seconds || 300;
    if (secs % 3600 === 0) {
      setIntervalUnit("hour");
      setIntervalVal(secs / 3600);
    } else if (secs % 60 === 0) {
      setIntervalUnit("min");
      setIntervalVal(secs / 60);
    } else {
      setIntervalUnit("sec");
      setIntervalVal(secs);
    }
    setTargetServiceId(r.target_service_id || "*");
    setKeyword(r.keyword || "");
    setUseRegex(Boolean(r.use_regex));
    setTargetStatus(r.target_status || "stopped");
    setCooldownSec(r.cooldown_sec ?? 5);
    setCommandsText((r.commands || []).join("\n"));
    setWorkingDir(r.working_dir || "");
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const cmds = commandsText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (cmds.length === 0) {
      notify("请至少填写一条要执行的命令行", "error");
      return;
    }
    if (triggerType === "keyword" && !keyword.trim()) {
      notify("请填写要匹配的回显关键字", "error");
      return;
    }

    const v = Math.max(1, Number(intervalVal) || 1);
    const intervalSeconds =
      intervalUnit === "hour" ? v * 3600 : intervalUnit === "min" ? v * 60 : Math.max(5, v);

    const payload: Partial<AutomationRule> = {
      name: name.trim() || "未命名计划任务",
      enabled,
      trigger_type: triggerType,
      schedule_kind: scheduleKind,
      daily_time: dailyTime,
      once_at: onceAt,
      interval_seconds: intervalSeconds,
      target_service_id: targetServiceId,
      keyword: keyword.trim(),
      use_regex: useRegex,
      target_status: targetStatus,
      cooldown_sec: Math.max(0, Number(cooldownSec) || 0),
      commands: cmds,
      working_dir: workingDir.trim(),
    };

    setSaving(true);
    try {
      if (editing) {
        await api.updateAutomation(editing.id, payload);
        notify(`已更新计划任务「${payload.name}」`, "success");
      } else {
        await api.createAutomation(payload);
        notify(`已创建计划任务「${payload.name}」`, "success");
      }
      setModalOpen(false);
      await loadRules();
    } catch (err: any) {
      notify(err.message || "保存失败", "error");
    } finally {
      setSaving(false);
    }
  };

  const handleToggleEnabled = async (r: AutomationRule) => {
    try {
      await api.updateAutomation(r.id, { ...r, enabled: !r.enabled });
      await loadRules();
    } catch (err: any) {
      notify(err.message || "切换失败", "error");
    }
  };

  const handleDelete = async (r: AutomationRule) => {
    if (!window.confirm(`确定删除计划任务「${r.name}」吗？`)) return;
    try {
      await api.deleteAutomation(r.id);
      notify(`已删除「${r.name}」`, "info");
      await loadRules();
    } catch (err: any) {
      notify(err.message || "删除失败", "error");
    }
  };

  const handleRunNow = async (r: AutomationRule) => {
    setRunningId(r.id);
    try {
      const res = await api.runAutomationNow(r.id);
      notify(`执行完成：${res.result}`, "success");
      await loadRules();
    } catch (err: any) {
      notify(err.message || "执行失败", "error");
    } finally {
      setRunningId(null);
    }
  };

  const serviceNameById = (sid: string) => {
    if (sid === "*") return "全部服务";
    return services.find((s) => s.id === sid)?.config.name || sid;
  };

  const describeTrigger = (r: AutomationRule) => {
    if (r.trigger_type === "schedule") {
      if (r.schedule_kind === "daily") return `每日 ${r.daily_time}`;
      if (r.schedule_kind === "once") return `单次 ${r.once_at.replace("T", " ")}`;
      const s = r.interval_seconds;
      if (s % 3600 === 0) return `每 ${s / 3600} 小时`;
      if (s % 60 === 0) return `每 ${s / 60} 分钟`;
      return `每 ${s} 秒`;
    }
    if (r.trigger_type === "keyword") {
      return `「${serviceNameById(r.target_service_id)}」回显匹配 ${
        r.use_regex ? "正则" : "关键字"
      } "${r.keyword}"`;
    }
    const statusLabel =
      r.target_status === "stopped"
        ? "已停止"
        : r.target_status === "running"
        ? "运行中"
        : "重启中";
    return `「${serviceNameById(r.target_service_id)}」状态变为 ${statusLabel}`;
  };

  return (
    <div className="h-full flex flex-col p-5 gap-4 overflow-hidden bg-[#f8f8f8]">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3">
          <button
            onClick={openCreate}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md text-sm font-medium bg-[#007acc] hover:bg-[#0066b8] text-white shadow-sm transition"
          >
            <Plus className="w-4 h-4 stroke-[2.5]" />
            新建计划任务
          </button>
          <span className="text-xs text-[#616161]">
            支持定时/周期执行命令行、监听服务回显关键字触发、以及服务状态变更联动（后台常驻运行）
          </span>
        </div>
      </div>

      {/* Rules List */}
      <div className="flex-1 overflow-y-auto space-y-2.5 pr-1">
        {loading ? (
          <div className="p-10 text-center text-xs text-[#616161]">加载中...</div>
        ) : rules.length === 0 ? (
          <div className="h-64 flex flex-col items-center justify-center border border-dashed border-[#d0d7de] rounded-lg bg-white text-[#616161] gap-3">
            <Clock className="w-10 h-10 text-[#b0b8c1]" />
            <div className="text-sm">
              暂无计划任务，点击左上角「新建计划任务」配置定时命令或事件联动
            </div>
          </div>
        ) : (
          rules.map((r) => (
            <div
              key={r.id}
              className={`bg-white border rounded-lg p-4 flex flex-wrap lg:flex-nowrap items-center justify-between gap-4 transition ${
                r.enabled ? "border-[#d0d7de]" : "border-[#e5e5e5] opacity-65"
              }`}
            >
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex items-center gap-2.5 flex-wrap">
                  <button
                    onClick={() => handleToggleEnabled(r)}
                    className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border transition ${
                      r.enabled
                        ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                        : "bg-[#f3f3f3] text-[#616161] border-[#d4d4d4]"
                    }`}
                  >
                    {r.enabled ? "已启用" : "已停用"}
                  </button>
                  <span className="font-semibold text-sm text-[#1f2328]">{r.name}</span>
                  <span className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded bg-[#eef6ff] text-[#007acc] border border-[#cce4ff]">
                    {r.trigger_type === "schedule" ? (
                      <Clock className="w-3 h-3" />
                    ) : r.trigger_type === "keyword" ? (
                      <SearchCode className="w-3 h-3" />
                    ) : (
                      <Activity className="w-3 h-3" />
                    )}
                    {describeTrigger(r)}
                  </span>
                  <span className="text-[11px] text-[#616161] tabular-nums">
                    已触发 {r.run_count} 次
                  </span>
                </div>

                <div className="text-xs font-mono text-[#424242] bg-[#f6f8fa] border border-[#e1e4e8] rounded px-2.5 py-1.5 truncate">
                  <Terminal className="w-3.5 h-3.5 inline mr-1.5 text-[#007acc]" />
                  {r.commands.join("  &&  ")}
                </div>

                {r.last_result && (
                  <div className="text-[11px] text-[#57606a] truncate">
                    最近结果：{r.last_result}
                  </div>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  onClick={() => handleRunNow(r)}
                  disabled={runningId === r.id}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100 disabled:opacity-40 transition"
                >
                  <Play className="w-3.5 h-3.5" />
                  {runningId === r.id ? "执行中..." : "立即执行"}
                </button>
                <button
                  onClick={() => openEdit(r)}
                  className="p-1.5 rounded-md text-[#616161] hover:text-[#1f2328] hover:bg-[#eeeeee] transition"
                  title="编辑"
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={() => handleDelete(r)}
                  className="p-1.5 rounded-md text-[#616161] hover:text-rose-600 hover:bg-rose-50 transition"
                  title="删除"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))
        )}
      </div>

      {/* Create / Edit Modal */}
      {modalOpen && (
        <div
          onMouseDown={(e) => {
            backdropDownRef.current = e.target === e.currentTarget;
          }}
          onClick={(e) => {
            if (backdropDownRef.current && e.target === e.currentTarget) {
              setModalOpen(false);
            }
            backdropDownRef.current = false;
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 backdrop-blur-[2px] p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white border border-[#d0d7de] rounded-xl shadow-2xl w-full max-w-2xl max-h-[92vh] flex flex-col overflow-hidden"
          >
            <div className="flex items-center justify-between px-6 py-4 border-b border-[#e5e5e5] bg-[#f8f8f8]">
              <h3 className="text-base font-semibold text-[#1f2328]">
                {editing ? "编辑计划任务" : "新建计划任务"}
              </h3>
              <button
                onClick={() => setModalOpen(false)}
                className="p-1.5 rounded-md text-[#616161] hover:bg-[#e8e8e8]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSave} className="flex-1 overflow-y-auto p-6 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-[#424242] mb-1">
                    任务名称
                  </label>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="例如：每日清理日志 / 报错自动通知"
                    className="w-full bg-white border border-[#d0d7de] rounded-md px-3 py-2 text-sm text-[#1f2328] focus:outline-none focus:border-[#007acc]"
                  />
                </div>
                <label className="inline-flex items-center gap-2 text-xs text-[#1f2328] pb-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={enabled}
                    onChange={(e) => setEnabled(e.target.checked)}
                    className="rounded border-[#d0d7de] text-[#007acc]"
                  />
                  启用此计划任务
                </label>
              </div>

              {/* Trigger Type */}
              <div>
                <label className="block text-xs font-medium text-[#424242] mb-1.5">
                  触发条件
                </label>
                <div className="grid grid-cols-3 gap-2.5">
                  {[
                    { id: "schedule", label: "定时 / 周期", icon: Clock },
                    { id: "keyword", label: "回显关键字匹配", icon: SearchCode },
                    { id: "status", label: "服务状态变更", icon: Activity },
                  ].map((t) => {
                    const Icon = t.icon;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setTriggerType(t.id as AutomationTriggerType)}
                        className={`flex items-center justify-center gap-1.5 py-2 px-3 rounded-md border text-xs font-medium transition ${
                          triggerType === t.id
                            ? "bg-[#eef6ff] border-[#007acc] text-[#007acc]"
                            : "bg-[#f8f9fa] border-[#e1e4e8] text-[#616161] hover:border-[#b0b8c1]"
                        }`}
                      >
                        <Icon className="w-4 h-4" />
                        {t.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Trigger Details */}
              {triggerType === "schedule" && (
                <div className="bg-[#f8f9fa] border border-[#e1e4e8] rounded-lg p-3.5 space-y-3">
                  <div className="flex gap-2">
                    {[
                      { id: "interval", label: "周期性执行" },
                      { id: "daily", label: "每日固定时刻" },
                      { id: "once", label: "单次指定时间" },
                    ].map((k) => (
                      <button
                        key={k.id}
                        type="button"
                        onClick={() => setScheduleKind(k.id as AutomationScheduleKind)}
                        className={`px-3 py-1 rounded text-xs font-medium border ${
                          scheduleKind === k.id
                            ? "bg-[#007acc] text-white border-[#007acc]"
                            : "bg-white text-[#424242] border-[#d0d7de]"
                        }`}
                      >
                        {k.label}
                      </button>
                    ))}
                  </div>

                  {scheduleKind === "interval" && (
                    <div className="flex items-center gap-2 text-xs">
                      <span>每隔</span>
                      <input
                        type="number"
                        min={1}
                        value={intervalVal}
                        onChange={(e) => setIntervalVal(Number(e.target.value))}
                        className="w-20 bg-white border border-[#d0d7de] rounded px-2 py-1 text-center"
                      />
                      <select
                        value={intervalUnit}
                        onChange={(e) => setIntervalUnit(e.target.value as any)}
                        className="bg-white border border-[#d0d7de] rounded px-2 py-1"
                      >
                        <option value="sec">秒 (至少5秒)</option>
                        <option value="min">分钟</option>
                        <option value="hour">小时</option>
                      </select>
                      <span>执行一次</span>
                    </div>
                  )}

                  {scheduleKind === "daily" && (
                    <div className="flex items-center gap-2 text-xs">
                      <span>每天</span>
                      <input
                        type="time"
                        step="1"
                        value={dailyTime}
                        onChange={(e) => setDailyTime(e.target.value)}
                        className="bg-white border border-[#d0d7de] rounded px-2.5 py-1"
                      />
                      <span>执行</span>
                    </div>
                  )}

                  {scheduleKind === "once" && (
                    <div className="flex items-center gap-2 text-xs">
                      <span>指定时间</span>
                      <input
                        type="datetime-local"
                        value={onceAt}
                        onChange={(e) => setOnceAt(e.target.value)}
                        className="bg-white border border-[#d0d7de] rounded px-2.5 py-1"
                      />
                    </div>
                  )}
                </div>
              )}

              {triggerType === "keyword" && (
                <div className="bg-[#f8f9fa] border border-[#e1e4e8] rounded-lg p-3.5 space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs text-[#424242] mb-1">监听服务</label>
                      <select
                        value={targetServiceId}
                        onChange={(e) => setTargetServiceId(e.target.value)}
                        className="w-full bg-white border border-[#d0d7de] rounded px-2.5 py-1.5 text-xs"
                      >
                        <option value="*">全部服务</option>
                        {services.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.config.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs text-[#424242] mb-1">防抖冷却 (秒)</label>
                      <input
                        type="number"
                        min={0}
                        value={cooldownSec}
                        onChange={(e) => setCooldownSec(Number(e.target.value))}
                        className="w-full bg-white border border-[#d0d7de] rounded px-2.5 py-1.5 text-xs"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs text-[#424242] mb-1">
                      新增回显匹配关键字
                    </label>
                    <input
                      type="text"
                      value={keyword}
                      onChange={(e) => setKeyword(e.target.value)}
                      placeholder="例如 ERROR 或 Exception|Timeout"
                      className="w-full bg-white border border-[#d0d7de] rounded px-3 py-1.5 text-xs font-mono"
                    />
                  </div>
                  <label className="inline-flex items-center gap-2 text-xs text-[#424242] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={useRegex}
                      onChange={(e) => setUseRegex(e.target.checked)}
                      className="rounded border-[#d0d7de] text-[#007acc]"
                    />
                    使用正则表达式匹配
                  </label>
                </div>
              )}

              {triggerType === "status" && (
                <div className="bg-[#f8f9fa] border border-[#e1e4e8] rounded-lg p-3.5 grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs text-[#424242] mb-1">监听服务</label>
                    <select
                      value={targetServiceId}
                      onChange={(e) => setTargetServiceId(e.target.value)}
                      className="w-full bg-white border border-[#d0d7de] rounded px-2.5 py-1.5 text-xs"
                    >
                      <option value="*">全部服务</option>
                      {services.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.config.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs text-[#424242] mb-1">状态变更为</label>
                    <select
                      value={targetStatus}
                      onChange={(e) => setTargetStatus(e.target.value as AutomationTargetStatus)}
                      className="w-full bg-white border border-[#d0d7de] rounded px-2.5 py-1.5 text-xs"
                    >
                      <option value="stopped">已停止 (stopped)</option>
                      <option value="running">运行中 (running)</option>
                      <option value="restarting">重启中 (restarting)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs text-[#424242] mb-1">防抖冷却 (秒)</label>
                    <input
                      type="number"
                      min={0}
                      value={cooldownSec}
                      onChange={(e) => setCooldownSec(Number(e.target.value))}
                      className="w-full bg-white border border-[#d0d7de] rounded px-2.5 py-1.5 text-xs"
                    />
                  </div>
                </div>
              )}

              {/* Commands */}
              <div>
                <label className="block text-xs font-medium text-[#424242] mb-1">
                  要执行的命令行（每行一条，按顺序无黑窗执行） <span className="text-rose-600">*</span>
                </label>
                <textarea
                  rows={4}
                  value={commandsText}
                  onChange={(e) => setCommandsText(e.target.value)}
                  placeholder={"echo 触发时间 %date% %time% >> D:\\scripts\\auto.log\ncurl -s http://127.0.0.1:8080/ping"}
                  className="w-full bg-white border border-[#d0d7de] rounded-md px-3 py-2 text-xs font-mono text-[#1f2328] focus:outline-none focus:border-[#007acc]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#424242] mb-1">
                  工作目录 (可选，默认看板根目录)
                </label>
                <input
                  type="text"
                  value={workingDir}
                  onChange={(e) => setWorkingDir(e.target.value)}
                  placeholder="例如 D:\scripts"
                  className="w-full bg-white border border-[#d0d7de] rounded-md px-3 py-1.5 text-xs font-mono text-[#1f2328]"
                />
              </div>

              <div className="flex justify-end gap-3 pt-2 border-t border-[#e5e5e5]">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 rounded-md text-sm text-[#424242] bg-[#f3f3f3] border border-[#d0d7de] hover:bg-[#e5e5e5] transition"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 px-5 py-2 rounded-md text-sm font-medium bg-[#007acc] hover:bg-[#0066b8] text-white disabled:opacity-50"
                >
                  <Check className="w-4 h-4" />
                  {saving ? "保存中..." : "保存"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
