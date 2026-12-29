import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api } from '../api';
import { computeSessionMetrics, createInitialSetLogs, hasFloorOverlay, startedExerciseRows } from '../../shared/strength-calc';
import type { DayState, DraftSnapshot, ExerciseItem, MeResponse, TrainingTemplate } from '../../shared/types';
import type { LibraryExercise } from '../library';
import { DraftStatus, useDraftSession, type Draft } from './draft-session';
import { PrescriptionEditor } from './prescription-editor';
import { WorkoutRecorder } from './workout-recorder';

interface DayProps {
  shiftDialog: React.RefObject<HTMLDialogElement | null>;
  shiftOpenerRef?: React.RefObject<(() => void) | null>;
  latestE1rms: Record<string, number>;
  deskOpen: boolean;
  me: MeResponse;
  sid: number;
  studentName?: string;
  day: string;
  changed: () => void;
  library: boolean;
  toggleLibrary: (open: boolean) => void;
  refreshProfile: () => Promise<void>;
  inspectorRef?: React.RefObject<HTMLElement | null>;
  onReturnToQueue?: () => void;
}

interface ShiftMove {
  from: string;
  to: string;
  hasProgress?: boolean;
}

interface ShiftPreview {
  version: string;
  moves: ShiftMove[];
  payload: Record<string, unknown>;
}

function startedExercises(state: DayState): boolean[] | undefined {
  if (!state.workout || !state.plan) return undefined;
  const started = startedExerciseRows(state.plan.items, state.workout.setLogs, {
    bodyWeightKg: state.studentBodyWeightKg,
    latestE1rms: state.latestE1rms,
  });
  return started.some(Boolean) ? started : undefined;
}

function shiftLocalDate(day: string, delta: number): string {
  const date = new Date(day + 'T12:00:00');
  date.setDate(date.getDate() + delta);
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}

function summarizePrescription(items: ExerciseItem[], state?: DayState): {
  exerciseCount: number;
  plannedSets: number;
  loggedSets: number;
  totalSets: number;
  loggedVolumeKg: number;
} {
  const exerciseCount = items.length;
  const plannedSets = items.reduce((sum, item) => sum + Math.max(0, Number(item.sets) || 0), 0);
  if (!state?.plan) {
    return { exerciseCount, plannedSets, loggedSets: 0, totalSets: plannedSets, loggedVolumeKg: 0 };
  }
  const logs = createInitialSetLogs(
    state.plan.items,
    state.feedback?.setLogs ?? state.workout?.setLogs,
    state.feedback?.sets,
    { bodyWeightKg: state.studentBodyWeightKg, latestE1rms: state.latestE1rms },
  );
  const flat = logs.flat();
  const loggedSets = flat.filter((entry) => entry.done).length;
  const metrics = computeSessionMetrics(state.plan.items, logs);
  return {
    exerciseCount,
    plannedSets,
    loggedSets,
    totalSets: flat.length,
    loggedVolumeKg: metrics.totalVolumeKg,
  };
}

export function DayEditor({
  shiftDialog,
  shiftOpenerRef,
  latestE1rms,
  deskOpen,
  me,
  sid,
  studentName,
  day,
  changed,
  library,
  toggleLibrary,
  refreshProfile,
  inspectorRef,
  onReturnToQueue,
}: DayProps) {
  const [shiftDir, setShiftDir] = useState<1 | -1>(1);
  const [offset, setOffset] = useState(1);
  const [shiftMode, setShiftMode] = useState('cascade');
  const [shiftPreview, setShiftPreview] = useState<ShiftPreview | null>(null);
  const [shiftError, setShiftError] = useState('');
  const [sourceDay, setSourceDay] = useState('');
  const [templates, setTemplates] = useState<TrainingTemplate[]>([]);
  const [templateId, setTemplateId] = useState('');
  const [templateError, setTemplateError] = useState('');
  const recorder = useRef<{ flush: () => Promise<boolean> }>(null);
  const shiftTriggerRef = useRef<HTMLElement | null>(null);
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});
  const scope = me.activeGym.id + ':' + me.user.id;
  const targetLabel = `${studentName ? `${studentName} · ` : ''}${day.slice(5)}`;

  async function load(): Promise<Draft> {
    const state = await api<DayState>('day?day=' + day + '&student=' + sid);
    const planItems = state.plan?.items ?? [];
    const items = state.feedback || state.workout?.reopened
      ? planItems
      : state.plan && hasFloorOverlay(planItems)
        ? planItems
        : state.draft?.items ?? planItems;
    return { state, rev: state.draft?.rev ?? 0, days: [items] };
  }

  const session = useDraftSession({
    key: scope + ':day:' + sid + ':' + day,
    load,
    changed,
    save: async ({ rev, days, state }) => {
      const draft = await api<DraftSnapshot>('draft', { student: sid, day, rev, items: days[0] });
      return { rev: draft.rev, days: [draft.items], state: { ...state, draft } };
    },
  });
  const { draft, dirty, busy, error } = useSyncExternalStore(session.subscribe, session.read);
  const state = draft?.state;

  useEffect(() => {
    setShiftPreview(null);
    setShiftError('');
  }, [shiftDir, offset, shiftMode, sid, day]);

  useEffect(() => {
    if (deskOpen) {
      void session.flush();
      return;
    }
    let current = true;
    api<{ templates: TrainingTemplate[] }>('coach/templates/list')
      .then(({ templates }) => {
        if (!current) return;
        setTemplates(templates);
        setTemplateError('');
        setTemplateId((previous) => (templates.some((t) => t.id === previous) ? previous : ''));
      })
      .catch((err: Error) => {
        if (current) setTemplateError(err.message);
      });
    return () => {
      current = false;
    };
  }, [deskOpen, session]);

  useEffect(() => {
    function refreshLibrary() {
      refreshProfile().catch((err: Error) => setTemplateError(err.message));
    }
    window.addEventListener('studio:cycle-library-changed', refreshLibrary);
    return () => window.removeEventListener('studio:cycle-library-changed', refreshLibrary);
  }, [refreshProfile]);

  const isAdhoc = state?.plan?.kind === 'adhoc';
  const floorOverlay = Boolean(state?.plan && hasFloorOverlay(state.plan.items));
  const reopened = Boolean(state?.workout?.reopened);
  const planRev = state?.plan?.rev;
  const draftRev = state?.draft?.rev;
  const draftAhead = !reopened && state?.draft != null && (planRev == null || draftRev! > planRev);
  const draftStale = state?.draft != null && planRev != null && draftRev! < planRev;
  const hasChanges = !isAdhoc && !reopened && (
    dirty || draftAhead || (!floorOverlay && !draftStale && state?.draft != null && draftRev !== planRev)
  );
  const started = state && startedExercises(state);
  const locked = Boolean(state?.feedback || started || isAdhoc);
  const structureLocked = floorOverlay || reopened;
  const expandedKey = sid + ':' + day;
  const autoExpand = Boolean(isAdhoc || reopened || started);
  const expanded = expandedKeys[expandedKey] ?? autoExpand;

  function openShiftDialog() {
    shiftTriggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setShiftPreview(null);
    setShiftError('');
    shiftDialog.current?.showModal();
  }

  useEffect(() => {
    if (!shiftOpenerRef) return;
    shiftOpenerRef.current = openShiftDialog;
    return () => {
      shiftOpenerRef.current = null;
    };
  });

  function closeShiftDialog() {
    setShiftPreview(null);
    setShiftError('');
    shiftDialog.current?.close();
    const trigger = shiftTriggerRef.current;
    if (trigger && trigger.isConnected) {
      shiftTriggerRef.current = null;
      requestAnimationFrame(() => trigger.focus());
    }
  }

  function submit(
    route: 'publish' | 'draft/copy' | 'draft/import-template' | 'draft/delete',
    payload: Record<string, unknown>,
    message: string,
  ) {
    if (route === 'draft/delete' && !confirm('清空未发布草稿？已发布的计划将保留。')) return;
    if (hasChanges && (route === 'draft/copy' || route === 'draft/import-template') &&
      !confirm('替换当前草稿中的所有动作？')) return;
    if (route === 'publish' && state?.plan && !confirm('将当前草稿更新发布给学员？')) return;
    void session.run(async ({ rev }) => {
      if (route === 'publish' && recorder.current && !(await recorder.current.flush())) {
        throw new Error('请先处理未同步的训练记录，再更新发布。');
      }
      await api(route, {
        student: sid,
        ...(route === 'draft/copy' ? { targetDay: day } : { day }),
        rev,
        ...payload,
      });
      session.install(await load(), message);
      changed();
    });
  }

  const fixedDay = Boolean(state?.feedback || !draft?.days[0].length);
  const effectiveShiftMode =
    started && !fixedDay && (shiftMode === 'one' || shiftMode === 'all') ? 'cascade' : shiftMode;
  const afterOnly = fixedDay || effectiveShiftMode === 'later';
  const cascade = !fixedDay && effectiveShiftMode === 'cascade';
  const backward = shiftDir < 0;
  const shiftWord = backward ? '回退' : '顺延';
  const shiftStep = backward ? '前移' : '后移';
  const validOffset = Number.isInteger(offset) && offset >= 1 && offset <= 365;
  const targetPreview = !afterOnly && validOffset ? shiftLocalDate(day, shiftDir * offset) : '';

  const singleCheck = state?.workout?.setLogs.flat().filter((entry) => entry.done).length === 1;

  function undoCheck() {
    if (!singleCheck || !state?.plan || !state.workout || state.feedback) return;
    if (!confirm('撤销当天唯一的完成勾选？已填写的重量、次数和计划均保留。')) return;
    void session.run(async () => {
      if (recorder.current && !(await recorder.current.flush())) throw new Error('请先同步训练记录');
      await api('coach/workout', {
        student: sid,
        day,
        plan: state.plan!.id,
        rev: state.workout!.rev,
        setLogs: state.workout!.setLogs.map((row) => row.map((entry) => ({ ...entry, done: false }))),
      });
      await session.refreshDay();
      setShiftMode('cascade');
      setShiftPreview(null);
      changed();
    });
  }

  function requestShiftPreview() {
    setShiftError('');
    setShiftPreview(null);
    void session.run(async () => {
      if (recorder.current && !(await recorder.current.flush())) {
        throw new Error('请先同步训练记录');
      }
      const payload = {
        student: sid,
        day,
        offset: backward ? -offset : offset,
        afterOnly,
        cascade,
        plan: state?.plan?.id,
        following: afterOnly || effectiveShiftMode === 'all',
      };
      try {
        const result = await api<{ version: string; moves: ShiftMove[] }>('reschedule', payload);
        setShiftPreview({
          version: result.version,
          moves: result.moves,
          payload,
        });
      } catch (err) {
        setShiftError((err as Error).message);
      }
    });
  }

  function commitShift() {
    if (!shiftPreview || busy) return;
    setShiftError('');
    const currentPreview = shiftPreview;
    void session.run(async () => {
      try {
        await api('reschedule', { ...currentPreview.payload, version: currentPreview.version });
        closeShiftDialog();
        session.install(
          await load(),
          `已${shiftWord} ${currentPreview.moves.length} 个训练日，首日移至 ${currentPreview.moves[0].to}`,
        );
        changed();
      } catch (err) {
        setShiftError((err as Error).message);
        setShiftPreview(null);
      }
    });
  }

  const clearDraft = () => submit('draft/delete', {}, '已清空未发布草稿');

  function replaceExercise(index: number, row: LibraryExercise) {
    if (!confirm(`将第 ${index + 1} 个动作改为「${row.name}」并保留组次与负荷？`)) return;
    void session.run(async () => {
      if (recorder.current && !(await recorder.current.flush())) {
        throw new Error('请先处理未同步的训练记录，再换动作。');
      }
      const fresh = await api<DayState>('day?day=' + day + '&student=' + sid);
      if (!fresh.plan) throw new Error('当天没有可替换的计划，请刷新后重试。');
      await api('replace-exercise', {
        student: sid,
        day,
        plan: fresh.plan.id,
        rev: fresh.plan.rev,
        workoutRev: fresh.workout?.rev ?? 0,
        planInstanceId: fresh.plan.instanceId ?? null,
        ...(fresh.workout?.reopenToken ? { reopenToken: fresh.workout.reopenToken } : {}),
        index,
        name: row.name,
      });
      session.install(await load(), `已换为「${row.name}」`);
      changed();
    });
  }

  const statusTone = !state
    ? 'rest'
    : state.feedback
      ? 'completed'
      : started
        ? 'pending'
        : hasChanges
          ? 'draft'
          : state.plan
            ? 'active'
            : 'rest';
  const statusLabel = !state
    ? '正在读取'
    : state.feedback
      ? '已反馈'
      : started
        ? '训练中'
        : hasChanges
          ? '草稿'
          : state.plan
            ? isAdhoc
              ? '进行中（无预设目标）'
              : '已发布'
            : '待编排';

  const summaryItems = (isAdhoc || floorOverlay || reopened) && state?.plan ? state.plan.items : (draft?.days[0] ?? []);
  const summary = summarizePrescription(summaryItems, state);
  const progressMoves = shiftPreview?.moves.filter((move) => move.hasProgress) ?? [];

  function handleInspectorKeyDown(event: React.KeyboardEvent<HTMLElement>) {
    if (event.key !== 'Escape' || !onReturnToQueue) return;
    const target = event.target as HTMLElement | null;
    if (!target || target.closest('dialog')) return;
    const tag = target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    event.preventDefault();
    onReturnToQueue();
  }

  return (
    <section
      ref={inspectorRef}
      tabIndex={-1}
      className="program-day inspector-surface"
      aria-label="日计划详情检查器"
      onKeyDown={handleInspectorKeyDown}
    >
      <div className="program-head">
        <div className="program-head-title">
          <div className="inspector-meta">
            <span className={`status-dot is-${statusTone}`} aria-hidden="true" />
            <small>{studentName ? `${studentName} · ` : ''}{day}</small>
          </div>
          <h2>
            {isAdhoc ? '临场记录' : '日计划'} · {statusLabel}
          </h2>
        </div>
        <div className="inline-actions">
          {singleCheck && state && !state.feedback && (
            <button type="button" className="alt" disabled={busy} onClick={undoCheck}>
              撤销误勾的 1 组
            </button>
          )}
          <button type="button" className="alt" onClick={openShiftDialog}>顺延/回退</button>
        </div>
      </div>

      {state && (
        <div className="inspector-summary" aria-label="当日计划与执行核验">
          <span>
            <small>动作 / 组数</small>
            <strong>
              {summary.exerciseCount} 项 · {state.plan ? `${summary.loggedSets}/${summary.totalSets}` : summary.plannedSets} 组
            </strong>
          </span>
          <span>
            <small>已录容量</small>
            <strong>{summary.loggedVolumeKg > 0 ? `${summary.loggedVolumeKg} kg` : '—'}</strong>
          </span>
          <span>
            <small>当前状态</small>
            <strong>{hasChanges ? '草稿未发布' : state.feedback ? '已结课存档' : state.plan ? '已发布生效' : '未发布'}</strong>
          </span>
        </div>
      )}

      <div className="inspector-draft-bar">
        <DraftStatus session={session} targetLabel={targetLabel} />
      </div>

      <dialog
        className="shift-dialog"
        ref={shiftDialog}
        aria-label="计划顺延或回退"
        onCancel={(event) => {
          if (busy) {
            event.preventDefault();
            return;
          }
          event.preventDefault();
          closeShiftDialog();
        }}
      >
        <div className="deskhead">
          <h2>计划顺延 / 回退</h2>
          <button type="button" className="alt" disabled={busy} onClick={closeShiftDialog}>返回</button>
        </div>
        <p className="shift-target">
          {studentName ? `${studentName} · ` : ''}{day} · {!state ? '正在读取计划' : state.feedback ? '已完成' : started ? '训练中'
            : fixedDay ? '当天未安排' : '未开始'}
        </p>
        {singleCheck && state && !state.feedback && (
          <div className="inline-actions">
            <button type="button" className="alt" disabled={busy} onClick={undoCheck}>撤销误勾的 1 组</button>
          </div>
        )}
        <div className="shift-direction" role="group" aria-label="调整方向">
          <button
            type="button"
            className={shiftDir > 0 ? '' : 'alt'}
            aria-pressed={shiftDir > 0}
            disabled={busy}
            onClick={() => setShiftDir(1)}
          >
            向后顺延
          </button>
          <button
            type="button"
            className={shiftDir < 0 ? '' : 'alt'}
            aria-pressed={shiftDir < 0}
            disabled={busy}
            onClick={() => setShiftDir(-1)}
          >
            向前回退
          </button>
        </div>
        {state && (fixedDay ? (
          <p>保留当天，仅{shiftWord}该日期之后未开始的计划。</p>
        ) : (
          <label>{shiftWord}范围
            <select
              disabled={busy}
              value={effectiveShiftMode}
              onChange={(event) => setShiftMode(event.target.value)}
            >
              <option value="cascade">移动当天，遇占用依次{shiftStep}</option>
              <option value="later">保留当天，仅{shiftWord}后续</option>
              {!started && <option value="one">仅当天，遇占用停止</option>}
              {!started && <option value="all">当天及以后未开始的计划</option>}
            </select>
          </label>
        ))}
        <label>{shiftWord}天数
          <input
            aria-label={`${shiftWord}天数`}
            type="number"
            min={1}
            max={365}
            disabled={busy}
            value={offset || ''}
            onChange={(event) => setOffset(Number(event.target.value))}
          />
        </label>
        {targetPreview && <p className="shift-target">当天将移至 {targetPreview}</p>}
        <p className="shift-hint">
          {cascade
            ? `目标日已有计划时，每个被占用的训练日${shiftStep}一天，排到首个空位为止。已同步的组次随计划移动，已完成的训练不可移动。`
            : '跳过训练中和已完成的日期。遇到排期冲突，整批保持原样。'}
        </p>

        {shiftPreview && (
          <div className="shift-preview-box" aria-label="排期双向影响预览">
            <div className="shift-preview-head">
              <strong>
                {afterOnly ? `保留当天，仅${shiftWord}后续` : `${shiftWord}`} {shiftPreview.moves.length} 个训练日
              </strong>
              {progressMoves.length > 0 && (
                <small className="num-warn">
                  含已录组次将一并移动：{progressMoves.map((move) => move.from).join('、')}
                </small>
              )}
            </div>
            <table className="shift-impact-table" aria-label="释放与占用日期对照">
              <thead>
                <tr>
                  <th>释放原日期</th>
                  <th>占用目标日期</th>
                  <th>附带数据</th>
                </tr>
              </thead>
              <tbody>
                {shiftPreview.moves.slice(0, 8).map((move) => (
                  <tr key={move.from + ':' + move.to}>
                    <td>{move.from}</td>
                    <td>{move.to}</td>
                    <td>{move.hasProgress ? '含已录组次' : '仅计划'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {shiftPreview.moves.length > 8 && (
              <small>… 共 {shiftPreview.moves.length} 日，最后一日移至 {shiftPreview.moves[shiftPreview.moves.length - 1].to}</small>
            )}
          </div>
        )}

        {(shiftError || error) && (
          <p role="alert" className="draft-error">{shiftError || error}</p>
        )}

        <div className="editor-row">
          <button type="button" className="alt" disabled={busy} onClick={closeShiftDialog}>取消</button>
          {shiftPreview ? (
            <button type="button" disabled={busy} onClick={commitShift}>
              确认{shiftWord}（{shiftPreview.moves.length} 日）
            </button>
          ) : (
            <button type="button" disabled={busy || !state || !validOffset} onClick={requestShiftPreview}>
              预览{shiftWord}
            </button>
          )}
        </div>
      </dialog>

      {state && (
        <>
          {isAdhoc ? (
            <p className="muted-hint">当天为临场直接记录（无预设处方目标），不混入计划组数。</p>
          ) : (
            <>
              {state.feedback && <p className="muted-hint">训练已反馈，处方只读。</p>}
              {started && !structureLocked && <p className="muted-hint">训练中仅可原位替换未开始的动作，更新发布后生效。</p>}
              {structureLocked && (
                <p className="muted-hint">当天含现场加记或正在修改已结课记录，处方仅可原位替换未开始的动作。</p>
              )}
              <fieldset disabled={busy} className="day-controls">
                {!locked && (
                  <div className="editor-row tools">
                    <label>
                      复制历史日课表
                      <input type="date" value={sourceDay} onChange={(event) => setSourceDay(event.target.value)} />
                    </label>
                    <button
                      type="button"
                      className="alt"
                      disabled={!sourceDay || sourceDay === day}
                      onClick={() => submit('draft/copy', { sourceDay }, '已复制到草稿')}
                    >
                      复制该日课表
                    </button>
                    <label>
                      导入本馆训练模板
                      <select value={templateId} onChange={(event) => setTemplateId(event.target.value)}>
                        <option value="">{templates.length ? '选择模板' : '暂无模板'}</option>
                        {templates.map((template) => (
                          <option key={template.id} value={template.id}>{template.name}</option>
                        ))}
                      </select>
                    </label>
                    <button
                      type="button"
                      className="alt"
                      disabled={!templateId}
                      onClick={() => submit('draft/import-template', { templateId }, '模板已导入草稿')}
                    >
                      导入模板
                    </button>
                    {templateError && <small role="alert">{templateError}</small>}
                  </div>
                )}
                <PrescriptionEditor
                  key={locked ? 'locked' : 'editable'}
                  api={api}
                  scope={scope}
                  exercises={me.customExercises}
                  latestE1rms={state.latestE1rms ?? latestE1rms}
                  previousPerformances={state.previousPerformances}
                  bodyWeightKg={state.studentBodyWeightKg}
                  onCustomChanged={refreshProfile}
                  items={draft.days[0]}
                  onChange={(items) => session.edit([items])}
                  onEmpty={hasChanges ? clearDraft : () => window.alert('已发布的单动作计划可直接换动作。')}
                  readOnly={Boolean(state.feedback)}
                  startedItems={started}
                  structureLocked={structureLocked}
                  onReplace={started || structureLocked ? replaceExercise : undefined}
                  library={library}
                  closeLibrary={() => toggleLibrary(false)}
                />
                {!state.feedback && !structureLocked && (
                  <div className="publish-row">
                    <button type="button" className="danger" disabled={!hasChanges || busy} onClick={clearDraft}>
                      清空未发布草稿
                    </button>
                    <button type="button" disabled={!hasChanges || busy} onClick={() => submit('publish', {}, '计划已发布')}>
                      {state.plan ? '更新发布' : '发布计划'}
                    </button>
                  </div>
                )}
              </fieldset>
              <hr />
            </>
          )}
          <WorkoutRecorder
            ref={recorder}
            disabled={busy}
            key={(state.plan?.id ?? 0) + (reopened ? ':reopened' : '')}
            state={state}
            exercises={me.customExercises}
            scope={scope}
            onCustomChanged={refreshProfile}
            sid={sid}
            studentName={studentName}
            day={day}
            expanded={expanded}
            onExpandedChange={(next: boolean) => {
              setExpandedKeys((previous) => ({ ...previous, [expandedKey]: next }));
            }}
            onRefresh={async () => {
              if (!(await session.flush())) return;
              session.install(await load());
              changed();
            }}
          />
        </>
      )}
    </section>
  );
}
