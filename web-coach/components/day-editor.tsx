import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api } from '../api';
import { startedExerciseRows } from '../../shared/strength-calc';
import type { DayState, DraftSnapshot, MeResponse, TrainingTemplate } from '../../shared/types';
import { DraftStatus, useDraftSession, type Draft } from './draft-session';
import { PrescriptionEditor } from './prescription-editor';
import { WorkoutRecorder } from './workout-recorder';

interface DayProps {
  shiftDialog: React.RefObject<HTMLDialogElement | null>;
  latestE1rms: Record<string, number>;
  deskOpen: boolean;
  me: MeResponse;
  sid: number;
  day: string;
  changed: () => void;
  library: boolean;
  toggleLibrary: (open: boolean) => void;
  refreshProfile: () => Promise<void>;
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

export function DayEditor({
  shiftDialog,
  latestE1rms,
  deskOpen,
  me,
  sid,
  day,
  changed,
  library,
  toggleLibrary,
  refreshProfile,
}: DayProps) {
  const [shiftDir, setShiftDir] = useState<1 | -1>(1);
  const [offset, setOffset] = useState(1);
  const [shiftMode, setShiftMode] = useState('cascade');
  const [sourceDay, setSourceDay] = useState('');
  const [templates, setTemplates] = useState<TrainingTemplate[]>([]);
  const [templateId, setTemplateId] = useState('');
  const [templateError, setTemplateError] = useState('');
  const recorder = useRef<{ flush: () => Promise<boolean> }>(null);
  const scope = me.activeGym.id + ':' + me.user.id;

  async function load(): Promise<Draft> {
    const state = await api<DayState>('day?day=' + day + '&student=' + sid);
    const items = state.feedback ? state.plan.items : state.draft?.items ?? state.plan?.items ?? [];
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
      .catch((error: Error) => {
        if (current) setTemplateError(error.message);
      });
    return () => {
      current = false;
    };
  }, [deskOpen, session]);

  useEffect(() => {
    function refreshLibrary() {
      refreshProfile().catch((error: Error) => setTemplateError(error.message));
    }
    window.addEventListener('studio:cycle-library-changed', refreshLibrary);
    return () => window.removeEventListener('studio:cycle-library-changed', refreshLibrary);
  }, [refreshProfile]);

  const isAdhoc = state?.plan?.kind === 'adhoc';
  const hasChanges = !isAdhoc && (dirty || Boolean(state?.draft && state.draft.rev !== state.plan?.rev));
  const started = state && startedExercises(state);
  const locked = Boolean(state?.feedback || started || isAdhoc);

  function submit(
    route: 'publish' | 'draft/copy' | 'draft/import-template' | 'draft/delete',
    payload: Record<string, unknown>,
    message: string,
  ) {
    if (route === 'draft/delete' && !confirm('清空未发布草稿？已发布的计划将保留。')) return;
    if (hasChanges && (route === 'draft/copy' || route === 'draft/import-template') &&
      !confirm('替换当前草稿中的所有动作？')) return;
    if (route === 'publish' && state.plan && !confirm('将当前草稿更新发布给学员？')) return;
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

  const singleCheck = state?.workout?.setLogs.flat().filter(entry => entry.done).length === 1;

  function undoCheck() {
    if (!singleCheck || state.feedback || !confirm('撤销当天唯一的完成勾选？已填写的重量、次数和计划均保留。')) return;
    void session.run(async () => {
      if (recorder.current && !(await recorder.current.flush())) throw new Error('请先同步训练记录');
      await api('coach/workout', {
        student: sid, day, plan: state.plan.id, rev: state.workout.rev,
        setLogs: state.workout.setLogs.map(row => row.map(entry => ({ ...entry, done: false }))),
      });
      await session.refreshDay();
      setShiftMode('cascade');
      changed();
    });
  }

  function postpone() {
    void session.run(async () => {
      if (recorder.current && !(await recorder.current.flush())) throw new Error('请先同步训练记录');
      const payload = {
        student: sid,
        day,
        offset: backward ? -offset : offset,
        afterOnly,
        cascade,
        plan: state?.plan?.id,
        following: afterOnly || effectiveShiftMode === 'all',
      };
      const { version, moves } = await api<{ version: string; moves: { from: string; to: string; hasProgress?: boolean }[] }>(
        'reschedule', payload,
      );
      const progress = moves.filter(move => move.hasProgress).map(move => move.from);
      const warning = progress.length ? '以下日期已记录的组次将随计划移动：' + progress.join('、') + '。\n' : '';
      const preview = warning + moves.slice(0, 8).map(move => move.from + ' → ' + move.to).join('\n');
      if (!confirm((afterOnly ? `保留当天，仅${shiftWord}后续 ` : `${shiftWord} `) + moves.length + ' 个训练日。\n' + preview +
        (moves.length > 8 ? '\n… 最后一天移至 ' + moves[moves.length - 1].to : ''))) return;
      await api('reschedule', { ...payload, version });
      shiftDialog.current?.close();
      session.install(await load(), `已${shiftWord} ` + moves.length + ' 个训练日，首日移至 ' + moves[0].to);
      changed();
    });
  }

  const clearDraft = () => submit('draft/delete', {}, '已清空未发布草稿');

  return (
    <section className="program-day">
      <div className="program-head">
        <div>
          <small>{day}</small>
          <h2>
            {isAdhoc ? '临场记录' : '日计划'} · {!state ? '正在读取' : state.feedback ? '已反馈' : started ? '训练中'
              : hasChanges ? '草稿' : state.plan ? (isAdhoc ? '进行中（无预设目标）' : '已发布') : '待编排'}
          </h2>
        </div>
        <button className="alt" onClick={() => shiftDialog.current?.showModal()}>顺延/回退</button>
        <DraftStatus session={session} />
      </div>
      <dialog className="shift-dialog" ref={shiftDialog} aria-label="计划顺延或回退"
        onCancel={event => { if (busy) event.preventDefault(); }}>
        <h2>计划顺延 / 回退</h2>
        <p>{day} · {!state ? '正在读取计划' : state.feedback ? '已完成' : started ? '训练中'
          : fixedDay ? '当天未安排' : '未开始'}</p>
        {singleCheck && !state.feedback && (
          <button className="alt" disabled={busy} onClick={undoCheck}>撤销误勾的 1 组</button>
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
            <select disabled={busy} value={effectiveShiftMode}
              onChange={event => setShiftMode(event.target.value)}>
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
            onChange={event => setOffset(Number(event.target.value))}
          />
        </label>
        {targetPreview && <p className="shift-target">当天将移至 {targetPreview}</p>}
        <p>{cascade
          ? `目标日已有计划时，每个被占用的训练日${shiftStep}一天，排到首个空位为止。已同步的组次随计划移动，已完成的训练不可移动。`
          : '跳过训练中和已完成的日期。遇到排期冲突，整批保持原样。'}</p>
        {error && <p role="alert" className="draft-error">{error}</p>}
        <div className="editor-row">
          <button className="alt" disabled={busy} onClick={() => shiftDialog.current?.close()}>取消</button>
          <button disabled={busy || !state || !validOffset}
            onClick={postpone}>预览{shiftWord}</button>
        </div>
      </dialog>
      {state && (
        <>
          {isAdhoc ? (
            <p>当天为临场直接记录（无预设处方目标），不混入计划组数。</p>
          ) : (
            <>
              {state.feedback && <p>训练已反馈，处方只读。</p>}
              {started && <p>训练中仅可原位替换未开始的动作，更新发布后生效。</p>}
              <fieldset disabled={busy} className="day-controls">
                {!locked && (
                  <div className="editor-row tools">
                    <label>
                      复制历史日课表
                      <input type="date" value={sourceDay} onChange={(event) => setSourceDay(event.target.value)} />
                    </label>
                    <button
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
                  library={library}
                  closeLibrary={() => toggleLibrary(false)}
                />
                {!state.feedback && (
                  <div className="publish-row">
                    <button className="danger" disabled={!hasChanges} onClick={clearDraft}>清空未发布草稿</button>
                    <button disabled={!hasChanges} onClick={() => submit('publish', {}, '计划已发布')}>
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
            key={state.plan?.id ?? 0}
            state={state}
            exercises={me.customExercises}
            sid={sid}
            day={day}
            onRefresh={async () => {
              await session.refreshDay();
              changed();
            }}
          />
        </>
      )}
    </section>
  );
}
