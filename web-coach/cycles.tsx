import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { CycleReview } from './cycle-review';
import { DraftSession, DraftStatus, identify, useDraftSession, type Draft } from './components/draft-session';
import { PrescriptionEditor } from './components/prescription-editor';
import type { AnalyticsResponse, ApiClient, CustomExercise, MeResponse, TrainingTemplate, TrainingCycle } from '../shared/types';

function shiftDate(day: string, offsetDays: number): string {
  const date = new Date(day);
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

interface CycleDeskProps {
  api: ApiClient;
  student: number;
  name?: string;
  day: string;
  customExercises?: CustomExercise[];
  close: () => void;
  onPublish: (weekStart: string) => void;
}

interface WeekProps {
  api: ApiClient;
  scope: string;
  session: DraftSession;
  weekStart: string;
  weekIdx: number;
  busy: boolean;
  exercises: CustomExercise[];
  latestE1rms: Record<string, number>;
  onCustomChanged: () => Promise<void>;
  callCycle: <T>(action: string, args?: Record<string, unknown>) => Promise<T>;
  onPublish: (weekStart: string) => void;
}

function WeekEditor({
  api,
  scope,
  session,
  weekStart,
  weekIdx,
  busy,
  exercises,
  latestE1rms,
  onCustomChanged,
  callCycle,
  onPublish,
}: WeekProps) {
  const [dayTemplates, setDayTemplates] = useState<TrainingTemplate[]>([]);
  const [templateError, setTemplateError] = useState('');
  useEffect(() => {
    let active = true;
    api<{ templates: TrainingTemplate[] }>('coach/templates/list')
      .then(result => {
        if (active) setDayTemplates(result.templates);
      })
      .catch(error => {
        if (active) setTemplateError(error.message);
      });
    return () => { active = false; };
  }, [api, scope]);
  const [percent, setPercent] = useState(100);
  const [scaleTarget, setScaleTarget] = useState<'qty' | 'load'>('qty');
  const { draft, busy: updating } = useSyncExternalStore(session.subscribe, session.read);

  function copyWeek() {
    if (draft.days.some((items) => items.length) && !confirm('用上一周的安排替换本周编辑内容？')) return;
    void session.run(async ({ rev }) => {
      const copied = await callCycle<Pick<Draft, 'days'>>('copy', { rev, percent, scaleTarget });
      session.edit(copied.days.map((items) => items.map(({ id, ...item }) => identify(item))));
    });
  }

  function publish() {
    void session.run(async ({ rev, days }) => {
      const result = await callCycle<Draft>('publish', { rev, days });
      session.install(result, '本周已发布');
      onPublish(weekStart);
    });
  }

  return (
    <>
      <div className="program-head">
        <b>{weekStart} 至 {shiftDate(weekStart, 6)} · {draft?.published ? '已发布' : '周草稿'}</b>
        <DraftStatus session={session} />
      </div>
      {draft && (
        <fieldset className="week-program" disabled={busy || updating}>
          {weekIdx > 0 && !draft.published && (
            <div className="editor-row tools">
              <label>
                调整目标
                <select
                  aria-label="调整目标"
                  value={scaleTarget}
                  onChange={(event) => setScaleTarget(event.target.value as 'qty' | 'load')}
                >
                  <option value="qty">每组次数或时长</option>
                  <option value="load">负重负荷</option>
                </select>
              </label>
              <label>
                调整比例 (%)
                <input type="number" min={25} max={200} value={percent}
                  onChange={(event) => setPercent(Number(event.target.value))} />
              </label>
              <button onClick={copyWeek}>复用上一周</button>
            </div>
          )}
          {templateError && <small role="alert">{templateError}</small>}
          {draft.days.map((items, index) => (
            <div className="cycle-day" key={index}>
              <h3>
                周{'一二三四五六日'[index]} · {shiftDate(weekStart, index)}
                <small>{items.length ? items.length + ' 个动作' : '休息日'}</small>
              </h3>
              {!draft.published && dayTemplates.length > 0 && (
                <select value="" aria-label={shiftDate(weekStart, index) + ' 添加日模板'}
                  onChange={event => {
                    const selected = dayTemplates.find(row => row.id === event.target.value);
                    if (!selected) return;
                    if (items.length && !confirm('用模板替换当天的动作？')) return;
                    const replacement = selected.items.map(({ id, ...item }) => identify(item));
                    session.edit(draft.days.map((row, i) => index === i ? replacement : row));
                  }}>
                  <option value="">添加日模板</option>
                  {dayTemplates.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
                </select>
              )}
              <PrescriptionEditor
                api={api}
                scope={scope}
                exercises={exercises}
                latestE1rms={latestE1rms}
                onCustomChanged={onCustomChanged}
                items={items}
                readOnly={Boolean(draft.published)}
                onChange={(next) => session.edit(draft.days.map((day, i) => i === index ? next : day))}
              />
            </div>
          ))}
          {!draft.published && (
            <button disabled={!draft.days.some((items) => items.length)} onClick={publish}>
              确认发布本周
            </button>
          )}
        </fieldset>
      )}
    </>
  );
}

export function CycleDesk({ api, student, name, day, close, onPublish }: CycleDeskProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [list, setList] = useState<TrainingCycle[]>([]);
  const [cycleId, setCycleId] = useState('');
  const [weekIdx, setWeekIdx] = useState(0);
  const [templates, setTemplates] = useState<Array<{ id: string; name: string; weeks: number; goal: string }>>([]);
  const [templateId, setTemplateId] = useState('');
  const [goal, setGoal] = useState('');
  const [start, setStart] = useState(shiftDate(day, -((new Date(day).getUTCDay() + 6) % 7)));
  const [length, setLength] = useState(4);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [me, setMe] = useState<MeResponse>();
  const [latestE1rms, setLatestE1rms] = useState<Record<string, number>>({});
  const cycle = list.find((item) => item.id === cycleId);
  const scope = me && me.activeGym.id + ':' + me.user.id;
  const callCycle = <T,>(action: string, args: Record<string, unknown> = {}) =>
    api<T>('coach/cycle/' + action, { student, cycle: cycleId, idx: weekIdx, ...args });

  const session = useDraftSession({
    key: scope && cycle ? [scope, 'cycle', student, cycleId, weekIdx].join(':') : '',
    load: () => callCycle<Draft>('load'),
    save: ({ rev, days }) => callCycle<Draft>('save', { rev, days }),
  });

  async function runAction(action: () => Promise<void>) {
    setBusy(true);
    setMessage('');
    try {
      if (session && !(await session.flush())) return;
      await action();
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function refreshList(preferId = '') {
    const result = await callCycle<{ cycles: TrainingCycle[] }>('list');
    setList(result.cycles);
    setCycleId(preferId || result.cycles[0]?.id || '');
    setWeekIdx(0);
  }

  async function refreshTemplates() {
    const result = await callCycle<{ templates: typeof templates }>('templates');
    setTemplates(result.templates);
  }

  async function refreshExercises() {
    setMe(await api<MeResponse>('me'));
    window.dispatchEvent(new Event('studio:cycle-library-changed'));
  }

  const triggerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    triggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog.current?.showModal();
    void runAction(async () => {
      setMe(await api<MeResponse>('me'));
      await refreshList();
      await refreshTemplates();
      const data = await api<AnalyticsResponse>(
        'coach/student/analytics?student=' + student + '&range=year&day=' + day,
      );
      setLatestE1rms(data.latestE1rms);
    });
    return () => {
      const trigger = triggerRef.current;
      if (trigger && trigger.isConnected) {
        requestAnimationFrame(() => trigger.focus());
      }
    };
  }, []);

  function leave() {
    if (!busy && !session?.read().busy) void runAction(async () => close());
  }

  return (
    <dialog ref={dialog} className="desk cycle-desk" aria-label="多周训练周期"
      onCancel={(event) => {
        event.preventDefault();
        leave();
      }}
    >
      <div className="deskhead">
        <h2>{name} · 多周训练周期</h2>
        <button disabled={busy} onClick={leave}>关闭</button>
      </div>
      {message && <output>{message}</output>}
      <fieldset disabled={busy}>
        <legend>新建周期</legend>
        <label>本馆周期模板
          <select value={templateId} onChange={event => {
            const selected = templates.find(item => item.id === event.target.value);
            setTemplateId(event.target.value);
            setGoal(selected?.goal ?? '');
            setLength(selected?.weeks ?? 4);
          }}>
            <option value="">空白周期</option>
            {templates.map(item => <option key={item.id} value={item.id}>{item.name} · {item.weeks} 周</option>)}
          </select>
        </label>
        <label>
          周期目标
          <input maxLength={300} value={goal} onChange={(event) => setGoal(event.target.value)} />
        </label>
        <label>
          开始周一
          <input type="date" value={start} onChange={(event) => setStart(event.target.value)} />
        </label>
        <label>
          周期周数
          <input type="number" min={2} max={52} value={length} disabled={!!templateId}
            onChange={(event) => setLength(Number(event.target.value))} />
        </label>
        <button
          disabled={!goal.trim() || !me}
          onClick={() => runAction(async () => {
            const created = await callCycle<{ id: string }>('create', { goal, start, weeks: length, templateId });
            await refreshList(created.id);
            setTemplateId('');
            setGoal('');
          })}
        >
          建立周期
        </button>
      </fieldset>
      {cycle && session && (
        <>
          <div className="editor-row">
            <button className="alt" disabled={busy} onClick={() => {
              const title = prompt('保存整套周期为本馆模板，供其他学员复用。请输入模板名', cycle.goal);
              if (!title?.trim()) return;
              void runAction(async () => {
                await callCycle('save-template', { name: title.trim() });
                await refreshTemplates();
                setMessage('已保存周期模板，应用后可独立编辑');
              });
            }}>另存为周期模板</button>
            <label>
              当前周期
              <select
                disabled={busy}
                value={cycleId}
                onChange={(event) => {
                  const id = event.target.value;
                  void runAction(async () => {
                    setCycleId(id);
                    setWeekIdx(0);
                  });
                }}
              >
                {list.map((item) => (
                  <option key={item.id} value={item.id}>{item.goal} · {item.start_day}</option>
                ))}
              </select>
            </label>
            <label>
              编排周次
              <select
                disabled={busy}
                value={weekIdx}
                onChange={(event) => {
                  const index = Number(event.target.value);
                  void runAction(async () => setWeekIdx(index));
                }}
              >
                {Array.from({ length: cycle.weeks }, (_, index) => (
                  <option key={index} value={index}>
                    第 {index + 1} 周 · {shiftDate(cycle.start_day, 7 * index)}
                  </option>
                ))}
              </select>
            </label>
            <button
              className="alt"
              disabled={busy}
              onClick={() => {
                if (!confirm('确定删除周期「' + cycle.goal + '」？已发布的训练计划与反馈将保留。')) return;
                void runAction(async () => {
                  await callCycle('delete');
                  await refreshList();
                  setMessage('周期已删除');
                });
              }}
            >
              删除周期
            </button>
          </div>
          <CycleReview
            key={cycleId}
            load={() => callCycle('review')}
            save={(note, reviewRev) => callCycle('confirm-review', { note, reviewRev })}
          />
          <WeekEditor
            key={cycleId + ':' + weekIdx}
            session={session}
            api={api}
            scope={scope}
            callCycle={callCycle}
            weekStart={shiftDate(cycle.start_day, weekIdx * 7)}
            weekIdx={weekIdx}
            busy={busy}
            exercises={me.customExercises}
            latestE1rms={latestE1rms}
            onCustomChanged={refreshExercises}
            onPublish={onPublish}
          />
        </>
      )}
    </dialog>
  );
}
