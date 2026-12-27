import React, { useEffect, useImperativeHandle, useRef, useState } from 'react';
import type {
  AdHocEntry,
  CustomExercise,
  DayState,
  ExerciseItem,
  ExerciseUnit,
  SetLogEntry,
  WorkoutProgress,
} from '../../shared/types';
import {
  computeSessionMetrics,
  createInitialSetLogs,
  formatPrescriptionTags,
  LB_TO_KG,
} from '../../shared/strength-calc';
import { api } from '../api';
import { Library, lookup } from '../library';

interface RecorderProps {
  ref: React.Ref<{ flush: () => Promise<boolean> }>;
  disabled: boolean;
  state: DayState;
  exercises: CustomExercise[];
  sid: number;
  studentName?: string;
  day: string;
  onRefresh: () => Promise<void>;
}

function prescribedSet(item: ExerciseItem, index: number): string {
  const target = item.setTargets?.[index] ?? item;
  const weight = target.load != null ? `${target.load}${item.loadUnit || 'kg'} × ` : '';
  const rpe = target.targetRpe != null ? ` · RPE ${target.targetRpe}` : '';
  return `${weight}${target.qty} ${item.unit}${rpe}`;
}

function executionRows(state: DayState): SetLogEntry[][] {
  const { plan, feedback, workout } = state;
  return createInitialSetLogs(
    plan?.items ?? [],
    feedback?.setLogs ?? workout?.setLogs,
    feedback?.sets,
    { bodyWeightKg: state.studentBodyWeightKg, latestE1rms: state.latestE1rms },
  );
}

export function WorkoutRecorder({
  ref,
  disabled,
  state,
  exercises,
  sid,
  studentName,
  day,
  onRefresh,
}: RecorderProps) {
  const { plan, feedback } = state;
  const [logs, setLogs] = useState<SetLogEntry[][]>(() => executionRows(state));
  const [source, setSource] = useState(state.workout?.source);
  const [preview, setPreview] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [rating, setRating] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [syncError, setSyncError] = useState('');
  const [adhocOpen, setAdhocOpen] = useState(false);
  const [adhocName, setAdhocName] = useState('');
  const [adhocLoad, setAdhocLoad] = useState('');
  const [adhocLoadUnit, setAdhocLoadUnit] = useState<'kg' | 'lb' | '自重'>('kg');
  const [adhocReps, setAdhocReps] = useState('5');
  const [adhocUnit, setAdhocUnit] = useState<ExerciseUnit>('次');
  const [adhocNote, setAdhocNote] = useState('');
  const [adhocDrafts, setAdhocDrafts] = useState<AdHocEntry[]>([]);
  const container = useRef<HTMLDivElement>(null);
  const revision = useRef(state.workout?.rev ?? 0);
  const pending = useRef<SetLogEntry[][] | null>(null);
  const inFlight = useRef<Promise<boolean> | null>(null);
  const debounce = useRef<number>(0);
  const mounted = useRef(true);
  const refresh = useRef(onRefresh);
  refresh.current = onRefresh;
  const busy = disabled || submitting || reloading;
  useImperativeHandle(ref, () => ({ flush }));

  function receive(next: DayState) {
    if (!mounted.current || plan?.id !== next.plan?.id) return;
    if (!next.feedback && (pending.current || (next.workout?.rev ?? 0) <= revision.current)) return;
    revision.current = next.workout?.rev ?? 0;
    pending.current = null;
    setLogs(executionRows(next));
    setSource(next.workout?.source);
    setError('');
  }

  useEffect(() => {
    receive(state);
  }, [state]);

  function flush(): Promise<boolean> {
    window.clearTimeout(debounce.current);
    if (inFlight.current) return inFlight.current;
    if (!pending.current) return Promise.resolve(true);
    const save = async (): Promise<boolean> => {
      try {
        while (pending.current) {
          const snapshot = pending.current;
          const saved = await api<WorkoutProgress>('coach/workout', {
            student: sid, day, plan: plan.id, rev: revision.current, setLogs: snapshot,
          });
          revision.current = saved.rev;
          if (snapshot === pending.current) pending.current = null;
          if (mounted.current) setSource(saved.source);
        }
        if (mounted.current) {
          setError('');
          void refresh.current().catch((err: Error) => setSyncError(err.message));
        }
        return true;
      } catch (err) {
        if (mounted.current) setError((err as Error).message);
        else window.alert(day + ' 的训练记录未能同步，请返回该日期核对。' + (err as Error).message);
        return false;
      } finally {
        inFlight.current = null;
        if (mounted.current) setSaving(false);
      }
    };
    inFlight.current = save();
    return inFlight.current;
  }

  useEffect(() => {
    mounted.current = true;
    const leave = (event: BeforeUnloadEvent) => {
      if (!pending.current) return;
      void flush();
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', leave);
    return () => {
      mounted.current = false;
      window.removeEventListener('beforeunload', leave);
      void flush();
    };
  }, []);

  useEffect(() => {
    if (!plan || feedback || busy) return;
    let active = true;
    let polling = false;
    async function sync() {
      if (polling || document.hidden || !container.current?.getClientRects().length || pending.current) return;
      polling = true;
      try {
        const next = await api<DayState>(`day?student=${sid}&day=${day}`);
        if (!active || pending.current) return;
        if (next.feedback || next.plan?.id !== plan.id || next.workout?.rev > revision.current) {
          receive(next);
          await refresh.current();
        }
        if (active) setSyncError('');
      } catch (err) {
        if (active) setSyncError((err as Error).message);
      } finally {
        polling = false;
      }
    }
    const timer = window.setInterval(sync, expanded ? 4500 : 15000);
    window.addEventListener('focus', sync);
    if (expanded) void sync();
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', sync);
    };
  }, [plan?.id, feedback?.id, expanded, busy]);

  function edit(i: number, j: number, patch: Partial<SetLogEntry>) {
    if (feedback || busy) return;
    const updated = logs.map((row, index) => index !== i ? row :
      row.map((set, position) => position === j ? { ...set, ...patch } : set));
    pending.current = updated;
    setLogs(updated);
    setSaving(true);
    window.clearTimeout(debounce.current);
    debounce.current = window.setTimeout(flush, 350);
  }

  async function reload() {
    if (pending.current && !window.confirm('放弃本机未同步的修改，读取最新训练记录？')) return;
    setReloading(true);
    try {
      const next = await api<DayState>(`day?student=${sid}&day=${day}`);
      pending.current = null;
      revision.current = -1;
      receive(next);
      await refresh.current();
      setSyncError('');
      setError('');
    } catch (err) {
      setSyncError((err as Error).message);
    } finally {
      setReloading(false);
    }
  }

  const suggestionNames = Array.from(
    new Set([
      ...(state.recentExerciseNames ?? []),
      ...Object.keys(state.previousPerformances ?? {}),
      ...exercises.map((item) => item.name),
    ]),
  );

  function buildAdHocEntry(): AdHocEntry | null {
    const name = adhocName.trim();
    if (!name) return null;
    const loadVal = adhocLoadUnit === '自重' || adhocLoad === '' ? null : Number(adhocLoad);
    const repsVal = adhocReps === '' ? null : Number(adhocReps);
    return {
      name,
      unit: adhocUnit,
      loadUnit: adhocLoadUnit,
      load: loadVal != null && Number.isFinite(loadVal) ? loadVal : null,
      reps: repsVal != null && Number.isFinite(repsVal) ? repsVal : null,
      note: adhocNote.trim(),
    };
  }

  function resetAdHocInputs() {
    setAdhocName('');
    setAdhocLoad('');
    setAdhocReps('5');
    setAdhocNote('');
  }

  async function saveAdHoc(confirmNow: boolean) {
    const current = buildAdHocEntry();
    const entries = current ? [...adhocDrafts, current] : adhocDrafts;
    if (!entries.length) {
      setError('请先填写至少一个临场动作');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      await api('coach/adhoc/save', {
        student: sid,
        day,
        plan: null,
        rev: 0,
        workoutRev: 0,
        entries,
        rpe: confirmNow && rating ? Number(rating) : null,
        confirm: confirmNow,
      });
      setAdhocDrafts([]);
      resetAdHocInputs();
      setAdhocOpen(false);
      await refresh.current();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  async function appendFloorExercise() {
    const entry = buildAdHocEntry();
    if (!entry || !plan) {
      setError('请填写要加记的动作名称');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      if (!(await flush())) return;
      await api('coach/floor/append', {
        student: sid,
        day,
        plan: plan.id,
        rev: plan.rev,
        workoutRev: revision.current,
        entry,
      });
      resetAdHocInputs();
      setAdhocOpen(false);
      await refresh.current();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  if (!plan) {
    return (
      <div className="workout-recorder" ref={container}>
        <div className="record-toolbar">
          <h2>现场临场记录</h2>
          <button type="button" className={adhocOpen ? 'alt' : ''} disabled={busy} onClick={() => setAdhocOpen(!adhocOpen)}>
            {adhocOpen ? '收起临场记录' : '+ 无计划直接记录'}
          </button>
        </div>
        <p>当天尚未发布处方计划。可直接临场记录实际表现（不写入草稿、不混入计划目标），也可先在上方编排并发布计划。</p>
        {error && <aside role="alert">{error}</aside>}
        {adhocOpen && (
          <div className="adhoc-box">
            <div className="editor-row">
              <label>
                动作名称（优先历史名）
                <input
                  aria-label="临场动作名称"
                  list="floor-recent-exercises"
                  maxLength={60}
                  placeholder="如 箱式深蹲"
                  value={adhocName}
                  onChange={(e) => setAdhocName(e.target.value)}
                />
                <datalist id="floor-recent-exercises">
                  {suggestionNames.map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
              </label>
              <label>
                负重方式
                <select value={adhocLoadUnit} onChange={(e) => setAdhocLoadUnit(e.target.value as 'kg' | 'lb' | '自重')}>
                  <option value="kg">kg</option>
                  <option value="lb">lb</option>
                  <option value="自重">自重</option>
                </select>
              </label>
              {adhocLoadUnit !== '自重' && (
                <label>
                  实际负重
                  <input
                    aria-label="临场实际负重"
                    type="number"
                    min="0"
                    max="2000"
                    step="0.5"
                    placeholder={adhocLoadUnit}
                    value={adhocLoad}
                    onChange={(e) => setAdhocLoad(e.target.value)}
                  />
                </label>
              )}
              <label>
                次数 / 秒数
                <input
                  aria-label="临场次数或秒数"
                  type="number"
                  min="1"
                  max="3600"
                  value={adhocReps}
                  onChange={(e) => setAdhocReps(e.target.value)}
                />
              </label>
              <label>
                单位
                <select value={adhocUnit} onChange={(e) => setAdhocUnit(e.target.value as ExerciseUnit)}>
                  <option value="次">次</option>
                  <option value="秒">秒</option>
                </select>
              </label>
              <label>
                单条备注
                <input
                  aria-label="临场备注"
                  maxLength={120}
                  placeholder="如 离心更稳"
                  value={adhocNote}
                  onChange={(e) => setAdhocNote(e.target.value)}
                />
              </label>
            </div>
            {adhocDrafts.length > 0 && (
              <ul className="adhoc-preview-list">
                {adhocDrafts.map((item, idx) => (
                  <li key={idx}>
                    {item.name} · {item.load != null ? `${item.load}${item.loadUnit}` : '自重'} × {item.reps ?? 1}
                    {item.unit}
                    {item.note ? `（${item.note}）` : ''}
                    <button
                      type="button"
                      className="alt"
                      onClick={() => setAdhocDrafts((prev) => prev.filter((_, i) => i !== idx))}
                    >
                      移除
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="record-toolbar" style={{ marginTop: 8 }}>
              <button
                type="button"
                className="alt"
                disabled={busy || !adhocName.trim()}
                onClick={() => {
                  const next = buildAdHocEntry();
                  if (!next) return;
                  setAdhocDrafts((prev) => [...prev, next]);
                  resetAdHocInputs();
                }}
              >
                加入下一项
              </button>
              <button type="button" className="alt" disabled={busy} onClick={() => void saveAdHoc(false)}>
                暂存练中记录
              </button>
              <button type="button" disabled={busy} onClick={() => void saveAdHoc(true)}>
                确认记录并生效
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }
  const metrics = computeSessionMetrics(plan.items, logs);
  const total = logs.flat().length;
  const done = logs.flat().filter((set) => set.done).length;
  const status = source === 'coach' ? '教练代记' : '学员记录';

  async function finish() {
    if (!window.confirm(`已完成 ${done}/${total} 组。确认代为结课？提交后双方均不能再修改本次训练。`)) return;
    setSubmitting(true);
    try {
      if (!(await flush())) return;
      await api('coach/feedback', {
        student: sid,
        day,
        plan: plan.id,
        rev: revision.current,
        setLogs: logs,
        rpe: rating ? Number(rating) : null,
      });
      await refresh.current();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="workout-recorder" ref={container}>
      {preview && <Library initial={preview} customExercises={exercises} onClose={() => setPreview('')} />}
      <div className="record-toolbar">
        <h2>学员执行记录</h2>
        <span className="record-count">{done} / {total} 组 · {metrics.totalVolumeKg} kg</span>
        {!feedback && (
          <button className={expanded ? 'alt' : ''} onClick={() => setExpanded(!expanded)}>
            {expanded ? '收起记录' : '教练代记'}
          </button>
        )}
      </div>
      <progress value={done} max={total} aria-label="已完成组数" />
      <div className="record-toolbar">
        {feedback ? (
          <strong>{feedback.source === 'coach' ? '教练代记' : '学员提交'} · 已结课</strong>
        ) : (
          <small role="status">
            {saving ? '正在保存…' : error ? '记录未同步' : source ? status + ' · 已同步' : '等待开始'}
          </small>
        )}
        <button className="alt" disabled={saving || busy} onClick={reload}>刷新记录</button>
      </div>
      {(error || syncError) && (
        <div role="alert">
          <span>{error || syncError}</span>
          {pending.current && (
            <button type="button" className="alt" disabled={saving || busy} onClick={() => void flush()}>
              {`重试保存「${studentName ? `${studentName} · ` : ''}${day.slice(5)}」`}
            </button>
          )}
        </div>
      )}
      {(expanded || feedback) && (
        <>
          {plan.items.map((item, i) => (
            <article key={item.id || i}>
              <div className="record-toolbar">
                <strong>{i + 1}. {item.name}</strong>
                {item.adHoc && <span className="pill warn">临场记录</span>}
                <small>{formatPrescriptionTags(item).join(' · ')}</small>
                {item.adHoc && item.cue && <small>备注：{item.cue}</small>}
                {state.previousPerformances?.[item.name] && (
                  <small className="record-prev">
                    上次 {state.previousPerformances[item.name].day.slice(5)}：{state.previousPerformances[item.name].summary}
                  </small>
                )}
                {(lookup.has(item.name) || exercises.some((exercise) => exercise.name === item.name)) && (
                  <button className="alt" onClick={() => setPreview(item.name)}>查看动作示范</button>
                )}
              </div>
              {logs[i].map((entry, j) => {
                const name = `${item.name} 第${j + 1}组`;
                const warmup = item.setTargets?.[j]?.warmup;
                return (
                  <div key={j} className={`record-set${entry.done ? ' is-done' : ''}`}>
                    <span className="record-ordinal">{warmup ? '热身' : j + 1}</span>
                    <small>{item.adHoc ? '临场实际（无预设目标）' : '目标 ' + prescribedSet(item, j)}</small>
                    {feedback ? (
                      <span>
                        {entry.done ? '已完成' : '未完成'}
                        {entry.done && entry.weight != null && ` · ${entry.weight} ${entry.unit}`}
                        {entry.done && entry.reps != null && ` · ${entry.reps} ${item.unit}`}
                        {entry.done && entry.rpe != null && ` · RPE ${entry.rpe}`}
                      </span>
                    ) : (
                      <div className="record-values">
                        <input type="number" min="0" max="2000" step={entry.unit === 'kg' ? 0.5 : 0.01} disabled={busy}
                          aria-label={name + '实际重量'}
                          placeholder={item.loadUnit === '自重' ? '自重' : entry.unit}
                          value={entry.weight ?? ''}
                          onChange={(e) => edit(i, j, { weight: e.target.value === '' ? null
                            : Math.round(Number(e.target.value) * 100) / 100 })} />
                        <button className="alt" disabled={busy} aria-label={name + '换算重量单位'}
                          onClick={() => {
                            const pounds = entry.unit === 'lb';
                            const factor = pounds ? LB_TO_KG : 1 / LB_TO_KG;
                            edit(i, j, {
                              unit: pounds ? 'kg' : 'lb',
                              weight: entry.weight == null ? null : Number((entry.weight * factor).toFixed(pounds ? 1 : 2)),
                            });
                          }}>{entry.unit}</button>
                        <span>×</span>
                        <input type="number" min="0" max="3600" step="1" disabled={busy}
                          aria-label={name + '实际数量'} value={entry.reps ?? ''}
                          onChange={(e) => edit(i, j, { reps: e.target.value === '' ? null : Number(e.target.value) })} />
                        <span>{item.unit}</span>
                        <input type="checkbox" checked={entry.done} disabled={busy} aria-label={name + '完成'}
                          onChange={(e) => edit(i, j, { done: e.target.checked })} />
                      </div>
                    )}
                  </div>
                );
              })}
              {metrics.exercises[i].volumeKg > 0 && (
                <small>
                  容量 {metrics.exercises[i].volumeKg} kg
                  {metrics.exercises[i].bestE1rmKg != null && ` · 预估 1RM ${metrics.exercises[i].bestE1rmKg} kg`}
                </small>
              )}
            </article>
          ))}
          {feedback ? (
            <output>
              {feedback.rpe != null ? `全课 RPE ${feedback.rpe}` : '未报告全课 RPE'}
              {feedback.note && <p>{feedback.note}</p>}
              {feedback.painFlags && (
                <p>不适 · {feedback.painFlags.areas.join('、')} {feedback.painFlags.level}/10 {feedback.painFlags.note}</p>
              )}
            </output>
          ) : (
            <>
              <div className="record-toolbar">
                <button type="button" className="alt" disabled={busy} onClick={() => setAdhocOpen(!adhocOpen)}>
                  {adhocOpen ? '收起临场加记' : '+ 临场加记动作'}
                </button>
                <label>学员报告的全课 RPE
                  <select value={rating} disabled={busy} onChange={(e) => setRating(e.target.value)}>
                    <option value="">未报告</option>
                    {Array.from({ length: 10 }, (_, i) => <option key={i}>{i + 1}</option>)}
                  </select>
                </label>
                <button disabled={!done || busy || !!error} onClick={finish}>确认代为结课</button>
              </div>
              {adhocOpen && (
                <div className="adhoc-box">
                  <div className="editor-row">
                    <label>
                      加记动作名
                      <input
                        aria-label="加记动作名称"
                        list="floor-append-exercises"
                        maxLength={60}
                        placeholder="如 单腿臀桥"
                        value={adhocName}
                        onChange={(e) => setAdhocName(e.target.value)}
                      />
                      <datalist id="floor-append-exercises">
                        {suggestionNames.map((name) => (
                          <option key={name} value={name} />
                        ))}
                      </datalist>
                    </label>
                    <label>
                      负重
                      <input
                        aria-label="加记实际负重"
                        type="number"
                        min="0"
                        max="2000"
                        step="0.5"
                        value={adhocLoad}
                        onChange={(e) => setAdhocLoad(e.target.value)}
                      />
                    </label>
                    <label>
                      次数 / 秒
                      <input
                        aria-label="加记次数或秒数"
                        type="number"
                        min="1"
                        max="3600"
                        value={adhocReps}
                        onChange={(e) => setAdhocReps(e.target.value)}
                      />
                    </label>
                    <label>
                      单位
                      <select value={adhocUnit} onChange={(e) => setAdhocUnit(e.target.value as ExerciseUnit)}>
                        <option value="次">次</option>
                        <option value="秒">秒</option>
                      </select>
                    </label>
                    <label>
                      备注
                      <input
                        aria-label="加记备注"
                        maxLength={120}
                        value={adhocNote}
                        onChange={(e) => setAdhocNote(e.target.value)}
                      />
                    </label>
                    <button type="button" disabled={busy || !adhocName.trim()} onClick={() => void appendFloorExercise()}>
                      追加到本次记录
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
