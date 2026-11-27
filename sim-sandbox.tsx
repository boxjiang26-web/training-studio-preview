import React, { useEffect, useRef, useState } from 'react';
import type { ApiClient } from './types';

interface SimStudentSummary {
  id: number;
  name: string;
  key: string;
  archetype: string;
  todayStatus: 'rest' | 'pending' | 'completed';
  readinessScore: number | null;
  needsReply: boolean;
}

interface SimStatusResponse {
  enabled: boolean;
  aiConfigured: boolean;
  aiModel: string;
  day: string;
  count: number;
  todayPending: number;
  todayCompleted: number;
  todayReadiness: number;
  waitingReplyCount: number;
  students: SimStudentSummary[];
}

interface SimSandboxProps {
  api: ApiClient;
  today: string;
  onChanged: () => Promise<void> | void;
}

const STATUS_TEXT: Record<SimStudentSummary['todayStatus'], string> = {
  rest: '今日未排课',
  pending: '待打卡',
  completed: '已完成',
};

export function SimSandbox({ api, today, onChanged }: SimSandboxProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<SimStatusResponse | null>(null);
  const [weeks, setWeeks] = useState(3);
  const [includeTodayPlan, setIncludeTodayPlan] = useState(true);
  const [useAi, setUseAi] = useState(true);
  const [busy, setBusy] = useState(false);
  const [logLines, setLogLines] = useState<string[]>([]);
  const [err, setErr] = useState('');

  async function loadStatus() {
    const res: SimStatusResponse = await api('coach/sim/status?day=' + today);
    setStatus(res);
  }

  useEffect(() => {
    if (!open) return;
    dialog.current?.showModal();
    setErr('');
    loadStatus().catch((error: Error) => setErr(error.message));
  }, [open, today]);

  async function runSeed() {
    setBusy(true);
    setErr('');
    try {
      const res = await api('coach/sim/seed', { weeks, day: today, includeTodayPlan });
      setLogLines([
        `初始化完成：当前虚拟学员 ${res.totalSimulated} 人（本次新建 ${res.createdStudents} 人）`,
        `回填历史 ${res.weeks} 周：计划 ${res.seededPlans} 场、反馈 ${res.seededFeedback} 条、晨起状态 ${res.seededReadiness} 条、测评 ${res.seededAssessments} 条、初始消息 ${res.seededMessages} 条、今日预排课 ${res.todayPlansCreated} 场`,
      ]);
      await loadStatus();
      await onChanged();
    } catch (error) {
      setErr((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function runStep() {
    setBusy(true);
    setErr('');
    try {
      const res = await api('coach/sim/step', { day: today, useAi });
      const engineLabel =
        res.engineMode === 'live'
          ? `DeepSeek 真实模型（${res.modelName}）`
          : `本地仿真引擎（${res.fallbackReason || '本地模式'}）`;
      const summaryLine = `${res.day} 执行完成 [${engineLabel}]：晨起打卡 ${res.readinessLogged} 人、提交训练 ${res.workoutsLogged} 场、疼痛预警 ${res.painAlertsTriggered} 条、回复教练消息 ${res.repliesSent} 条、主动留言 ${res.messagesSent} 条`;
      const perStudent = (res.details || []).map(
        (d: { name: string; actions: string[] }) => `- ${d.name}：${d.actions.join('；')}`
      );
      setLogLines([summaryLine, ...perStudent]);
      await loadStatus();
      await onChanged();
    } catch (error) {
      setErr((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function runClear() {
    setBusy(true);
    setErr('');
    try {
      const res = await api('coach/sim/clear', {});
      setLogLines([`已清空全部虚拟学员（共清理 ${res.clearedStudents} 人及其关联训练/消息/测评，真实学员零影响）`]);
      await loadStatus();
      await onChanged();
    } catch (error) {
      setErr((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" className="alt" onClick={() => setOpen(true)}>
        虚拟学员沙盒
      </button>

      {open && (
        <dialog
          ref={dialog}
          className="desk"
          aria-label="DeepSeek 虚拟学员沙盒"
          onCancel={() => {
            if (!busy) setOpen(false);
          }}
        >
          <div className="deskhead">
            <h2>DeepSeek 虚拟学员沙盒</h2>
            <button type="button" disabled={busy} onClick={() => setOpen(false)}>
              关闭
            </button>
          </div>

          <small>
            同库打标隔离（所有虚拟学员带有「模拟」徽章，一键清空绝不触碰真实学员）。夜间无人值守批量模拟可在另一台电脑运行{' '}
            <code>node simulate-athletes.mjs --seed --step --days 7</code>。
          </small>

          {status && (
            <div className="crud-box">
              <div className="editor-row">
                <span className="model-tag">
                  AI 状态：
                  {status.aiConfigured
                    ? `DeepSeek 已就绪（${status.aiModel}）`
                    : `未配置 DEEPSEEK_API_KEY（当前走本地仿真）`}
                </span>
                <small>
                  虚拟学员 {status.count} 人 · 今日待练 {status.todayPending} · 已完成 {status.todayCompleted} · 待回复{' '}
                  {status.waitingReplyCount}
                </small>
              </div>
            </div>
          )}

          <div className="crud-box">
            <h3>1. 批量初始化多角色历史数据</h3>
            <div className="editor-row">
              <label>
                历史周数
                <select
                  aria-label="模拟历史周数"
                  value={weeks}
                  disabled={busy}
                  onChange={(e) => setWeeks(Number(e.target.value))}
                >
                  {[1, 2, 3, 4].map((w) => (
                    <option key={w} value={w}>
                      近 {w} 周
                    </option>
                  ))}
                </select>
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={includeTodayPlan}
                  disabled={busy}
                  onChange={(e) => setIncludeTodayPlan(e.target.checked)}
                />
                同时预排今日示范课表
              </label>
              <button type="button" disabled={busy} onClick={runSeed}>
                {busy ? '处理中…' : '一键初始化 7 名虚拟学员'}
              </button>
            </div>
          </div>

          <div className="crud-box">
            <h3>2. 驱动虚拟学员今日互动（打卡 / 反馈 / 回复消息）</h3>
            <div className="editor-row">
              <label className="check">
                <input
                  type="checkbox"
                  checked={useAi}
                  disabled={busy}
                  onChange={(e) => setUseAi(e.target.checked)}
                />
                优先使用 DeepSeek 驱动（无 Key 自动降级本地）
              </label>
              <button type="button" disabled={busy || !status?.count} onClick={runStep}>
                {busy ? '驱动中…' : '触发虚拟学员今日打卡并回复消息'}
              </button>
            </div>
          </div>

          {status && status.students.length > 0 && (
            <div className="sim-list">
              <h3>当前模拟学员团（{status.students.length} 人）</h3>
              {status.students.map((s) => (
                <div key={s.id} className="sim-row">
                  <strong>
                    {s.name} <span className="sim-badge">模拟</span>
                  </strong>
                  <small>{s.archetype}</small>
                  <small>{STATUS_TEXT[s.todayStatus]}</small>
                  {s.readinessScore != null && <small>状态 {s.readinessScore}</small>}
                  {s.needsReply && <small className="ov-unread">待回复教练</small>}
                </div>
              ))}
            </div>
          )}

          {logLines.length > 0 && (
            <div className="tool-trace" role="status">
              {logLines.map((line, i) => (
                <div key={i}>
                  <small>{line}</small>
                </div>
              ))}
            </div>
          )}

          <div className="editor-row" style={{ marginTop: 12 }}>
            <button type="button" className="alt" disabled={busy || !status?.count} onClick={runClear}>
              一键清空全部虚拟学员
            </button>
          </div>

          {err && <aside role="alert">{err}</aside>}
        </dialog>
      )}
    </>
  );
}
