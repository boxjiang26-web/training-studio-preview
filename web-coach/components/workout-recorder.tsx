import React, { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import type {
  AdHocEntry,
  CustomExercise,
  DayState,
  ExerciseItem,
  ExerciseUnit,
  FloorCancelResponse,
  FloorMutationRequest,
  FloorProgressResponse,
  SetLogEntry,
  SetLogUnit,
  TrainingTemplate,
  WorkoutProgress,
} from '../../shared/types';
import {
  computeSessionMetrics,
  createInitialSetLogs,
  formatPrescriptionTags,
  LB_TO_KG,
} from '../../shared/strength-calc';
import { api } from '../api';
import {
  Library,
  libraryExerciseUnit,
  libraryLoadUnit,
  lookup,
  parseMuscleTags,
  type LibraryExercise,
} from '../library';

export interface RecorderHandle {
  flush: () => Promise<boolean>;
  undoSingle: () => Promise<boolean>;
  focus: () => void;
}

export function planIdentity(state: Pick<DayState, 'plan' | 'workout' | 'feedback'>): string {
  return JSON.stringify([
    state.plan?.id, state.plan?.instanceId, Boolean(state.workout?.reopened),
    state.workout?.reopenToken, state.feedback?.id,
  ]);
}

const finalWrites = new Set<Promise<boolean>>();
const mountedRecorders = new Set<() => Promise<boolean>>();

export async function flushRecorders(): Promise<boolean> {
  const saving = [...mountedRecorders].map((prepare) => prepare());
  return (await Promise.all([...finalWrites, ...saving])).every(Boolean);
}

interface PendingOperation {
  sequence: number;
  kind: 'apply' | 'undo';
  exercise: number;
  move: ExerciseItem;
  targets: Array<{ set: number; entry: SetLogEntry }>;
}

function sameReference(entry: SetLogEntry | undefined, expected: SetLogEntry): boolean {
  return Boolean(entry?.prefilled && !entry.done && !entry.userEdited &&
    entry.weight === expected.weight && entry.unit === expected.unit && entry.reps === expected.reps);
}

interface RecorderProps {
  ref: React.Ref<RecorderHandle>;
  operations: string[];
  isCurrent: () => boolean;
  onEdit: () => void;
  onSaved: (saved: WorkoutProgress, descriptions: string[]) => void;
  onDiscard: () => void;
  onRefresh: (expected?: FloorProgressResponse, description?: string, remote?: DayState) => Promise<void>;
  disabled: boolean;
  state: DayState;
  exercises: CustomExercise[];
  scope: string;
  onCustomChanged: () => Promise<void>;
  sid: number;
  studentName?: string;
  day: string;
  expanded: boolean;
  onExpandedChange: (next: boolean) => void;
}

type FloorLoadUnit = 'kg' | 'lb' | '自重';
type FloorChange = Partial<FloorMutationRequest> & { op: FloorMutationRequest['op'] };

const methodLabels: Record<string, string> = {
  normal: '普通组',
  superset: '超级组',
  compound: '复合组',
  progression: '递进组',
  drop: '递减组',
};

function prescribedSet(item: ExerciseItem, index: number): string {
  const target = item.setTargets?.[index] ?? item;
  const weight = target.load != null ? `${target.load}${item.loadUnit || 'kg'} × ` : '';
  const rpe = target.targetRpe != null ? ` · RPE ${target.targetRpe}` : '';
  return `${weight}${target.qty} ${item.unit}${rpe}`;
}

function isExtraSet(item: ExerciseItem, index: number): boolean {
  return !item.adHoc && item.plannedSets != null && index >= item.plannedSets;
}

function setHint(item: ExerciseItem, index: number): string {
  if (item.adHoc) return '临场实际（无预设目标）';
  if (isExtraSet(item, index)) return '现场加练 · 无预设目标';
  return '目标 ' + prescribedSet(item, index);
}

function roundLoad(value: number, unit: SetLogUnit): number {
  const factor = unit === 'kg' ? 10 : 100;
  return Math.round(value * factor) / factor;
}

function applyActual(entry: SetLogEntry, patch: Partial<SetLogEntry>): SetLogEntry {
  const next = { ...entry, ...patch };
  const hasValue = next.weight != null || next.reps != null;
  const supplied = patch.weight != null || patch.reps != null || patch.unit != null;
  next.userEdited = hasValue && (supplied || Boolean(entry.userEdited));
  next.prefilled = !next.userEdited && hasValue && Boolean(entry.prefilled);
  return next;
}

function editedResult(entry: SetLogEntry): boolean {
  return Boolean(entry.userEdited && !entry.prefilled && (entry.weight != null || entry.reps != null));
}

function makeClientRequestId(): string {
  return 'bk-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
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

interface WeightFieldProps {
  label: string;
  placeholder: string;
  unit: SetLogUnit;
  value: number | null;
  disabled: boolean;
  onCommit: (value: number | null) => void;
}

function WeightField({ label, placeholder, unit, value, disabled, onCommit }: WeightFieldProps) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      type="number"
      min="0"
      max="2000"
      step={unit === 'kg' ? 0.1 : 0.01}
      disabled={disabled}
      aria-label={label}
      placeholder={placeholder}
      value={draft ?? (value ?? '')}
      onChange={(event) => {
        const raw = event.target.value;
        setDraft(raw);
        if (raw === '') {
          onCommit(null);
          return;
        }
        const parsed = Number(raw);
        if (Number.isFinite(parsed)) onCommit(roundLoad(parsed, unit));
      }}
      onBlur={() => setDraft(null)}
    />
  );
}

export function WorkoutRecorder({
  ref,
  disabled,
  state,
  exercises,
  scope,
  onCustomChanged,
  sid,
  studentName,
  day,
  expanded,
  onExpandedChange,
  onRefresh,
  onSaved,
  isCurrent,
  onEdit,
  onDiscard,
  operations,
}: RecorderProps) {
  const { plan, feedback, workout } = state;
  const reopened = Boolean(workout?.reopened);
  const reopenToken = workout?.reopenToken;
  const [logs, setLogs] = useState<SetLogEntry[][]>(() => executionRows(state));
  const [source, setSource] = useState(state.workout?.source);
  const [preview, setPreview] = useState('');
  const [rating, setRating] = useState(workout?.reopenDraft?.rpe ? String(workout.reopenDraft.rpe) : '');
  const [coachNote, setCoachNote] = useState(workout?.reopenDraft?.coachNote ?? '');
  const [submitting, setSubmitting] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [structuralBusy, setStructuralBusy] = useState(false);
  const [error, setError] = useState('');
  const [syncError, setSyncError] = useState('');
  const [adhocOpen, setAdhocOpen] = useState(false);
  const [entryName, setEntryName] = useState('');
  const [entryMuscles, setEntryMuscles] = useState('');
  const [entryLoadUnit, setEntryLoadUnit] = useState<FloorLoadUnit>('kg');
  const [entryUnit, setEntryUnit] = useState<ExerciseUnit>('次');
  const [entrySets, setEntrySets] = useState('');
  const [entryNote, setEntryNote] = useState('');
  const [pickerMode, setPickerMode] = useState<'append' | 'rename' | null>(null);
  const [renameIndex, setRenameIndex] = useState(0);
  const [attrIndex, setAttrIndex] = useState<number | null>(null);
  const [attrCue, setAttrCue] = useState('');
  const [attrRest, setAttrRest] = useState('');
  const [attrUnit, setAttrUnit] = useState<ExerciseUnit>('次');
  const [attrLoadUnit, setAttrLoadUnit] = useState<FloorLoadUnit>('kg');
  const [templateOpen, setTemplateOpen] = useState(false);
  const [templateName, setTemplateName] = useState('');
  const [includeLoad, setIncludeLoad] = useState(false);
  const [startTemplates, setStartTemplates] = useState<TrainingTemplate[]>([]);
  const [startTemplateId, setStartTemplateId] = useState('');
  const container = useRef<HTMLDivElement>(null);
  const revision = useRef(state.workout?.rev ?? 0);
  const pending = useRef<SetLogEntry[][] | null>(null);
  const inFlight = useRef<Promise<boolean> | null>(null);
  const structural = useRef(false);
  const submission = useRef<{ signature: string; id: string } | null>(null);
  const debounce = useRef<number>(0);
  const mounted = useRef(true);
  const confirmed = useRef(state.workout);
  const editSeq = useRef(0);
  const events = useRef<PendingOperation[]>([]);
  const [hint, setApplyHint] = useState('');
  const identity = planIdentity(state);
  const busy = disabled || submitting || reloading || structuralBusy;
  const active = () => mounted.current && isCurrent();
  const flushActive = useRef(flush);
  const refresh = useRef(onRefresh);
  const reportSave = useRef(onSaved);
  const discard = useRef(onDiscard);
  useLayoutEffect(() => {
    flushActive.current = flush;
    refresh.current = onRefresh;
    reportSave.current = onSaved;
    discard.current = onDiscard;
  });
  useImperativeHandle(ref, () => ({
    flush: () => structural.current ? Promise.resolve(false) : flush(),
    undoSingle,
    focus: () => {
      container.current?.focus({ preventScroll: true });
      container.current?.scrollIntoView({ block: 'start' });
    },
  }));

  function receive(next: DayState) {
    if (!active() || planIdentity(next) !== identity) return;
    const rev = next.workout?.rev ?? 0;
    if (rev <= revision.current) return;
    events.current = [];
    if (pending.current) {
      setSyncError('另一端已更新记录，请刷新核对。');
      return;
    }
    confirmed.current = next.workout;
    revision.current = rev;
    setApplyHint('');
    setLogs(executionRows(next));
    setSource(next.workout?.source);
    setError('');
  }

  useLayoutEffect(() => {
    receive(state);
  }, [state]);

  function acknowledge(snapshot: SetLogEntry[][], sequence: number, saved: WorkoutProgress): string[] {
    const batch = events.current.filter((event) => event.sequence <= sequence);
    events.current = events.current.filter((event) => event.sequence > sequence);
    if (saved.rev !== revision.current + 1 || saved.source !== 'coach') return [];
    const descriptions: string[] = [];
    for (const event of batch) {
      const i = event.exercise;
      if (plan.items[i] !== event.move) continue;
      const targets = event.targets.filter(({ set, entry }) => {
        const previous = confirmed.current?.setLogs[i]?.[set];
        const sent = snapshot[i]?.[set];
        const received = saved.setLogs[i]?.[set];
        if (sent !== entry || pending.current?.[i]?.[set] !== entry) return false;
        if (event.kind === 'undo') return previous?.done && !sent.done && received?.done === false;
        return !sameReference(previous, entry) && sameReference(sent, entry) && sameReference(received, entry);
      });
      if (targets.length) {
        descriptions.push(event.kind === 'undo'
          ? `撤销勾选 · ${event.move.name} 第 ${targets[0].set + 1} 组`
          : `${event.move.name} · 套用到后续 ${targets.length} 组`);
      }
    }
    return descriptions;
  }

  function workoutPayload(setLogs: SetLogEntry[][]) {
    return {
      student: sid,
      day,
      plan: plan?.id,
      planInstanceId: plan?.instanceId ?? null,
      ...(reopenToken ? { reopenToken } : {}),
      rev: revision.current,
      setLogs,
    };
  }

  function floorTarget() {
    return {
      student: sid,
      day,
      plan: plan?.id,
      rev: plan?.rev,
      workoutRev: revision.current,
      planInstanceId: plan?.instanceId ?? null,
      ...(reopenToken ? { reopenToken } : {}),
    };
  }

  function flush(): Promise<boolean> {
    window.clearTimeout(debounce.current);
    if (inFlight.current) return inFlight.current;
    if (!pending.current || !plan) return Promise.resolve(true);
    const save = async (): Promise<boolean> => {
      try {
        while (pending.current) {
          // Rows are immutable. New edits replace the affected entry while this snapshot is in flight.
          const snapshot = pending.current;
          const sequence = editSeq.current;
          const saved = await api<WorkoutProgress>('coach/workout', workoutPayload(snapshot));
          if (saved.plan !== plan.id || saved.reopenToken !== reopenToken ||
              Boolean(saved.reopened) !== reopened || saved.rev < revision.current) {
            throw new Error('计划身份已变化，请刷新核对。');
          }
          const changes = acknowledge(snapshot, sequence, saved);
          if (saved.rev > revision.current + 1 || saved.source !== 'coach') {
            events.current = [];
            if (mounted.current) discard.current();
          }
          revision.current = saved.rev;
          confirmed.current = saved;
          if (snapshot === pending.current) {
            pending.current = null;
            if (active()) setLogs(createInitialSetLogs(plan.items, saved.setLogs));
          }
          if (active()) {
            setSource(saved.source);
            reportSave.current(saved, changes);
          }
        }
        if (active()) setError('');
        return true;
      } catch (err) {
        events.current = [];
        if (mounted.current) {
          discard.current();
          setError((err as Error).message);
        } else {
          window.alert(day + ' 的训练记录未能同步，请返回该日期核对。' + (err as Error).message);
        }
        return false;
      } finally {
        inFlight.current = null;
        if (mounted.current) setSaving(false);
      }
    };
    inFlight.current = save();
    return inFlight.current;
  }

  useLayoutEffect(() => {
    mounted.current = true;
    const prepare = () => structural.current ? Promise.resolve(false) : flushActive.current();
    mountedRecorders.add(prepare);
    const leave = (event: BeforeUnloadEvent) => {
      if (!pending.current) return;
      void flushActive.current();
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', leave);
    return () => {
      mounted.current = false;
      window.removeEventListener('beforeunload', leave);
      mountedRecorders.delete(prepare);
      events.current = [];
      if (pending.current) {
        const write = flushActive.current();
        finalWrites.add(write);
        void write.finally(() => finalWrites.delete(write));
      }
    };
  }, []);

  useEffect(() => {
    if (!plan || feedback || busy) return;
    let listening = true;
    let polling = false;
    async function sync() {
      if (polling || document.hidden || !container.current?.getClientRects().length || pending.current) return;
      const sequence = editSeq.current;
      polling = true;
      try {
        const next = await api<DayState>(`day?student=${sid}&day=${day}`);
        if (!listening || !active() || structural.current || pending.current || sequence !== editSeq.current) return;
        if (planIdentity(next) !== identity || (next.workout?.rev ?? 0) > revision.current) {
          events.current = [];
          discard.current();
          await refresh.current(undefined, undefined, next);
        }
        if (listening && active()) setSyncError('');
      } catch (err) {
        if (listening && active()) setSyncError((err as Error).message);
      } finally {
        polling = false;
      }
    }
    const timer = window.setInterval(sync, expanded ? 4500 : 15000);
    window.addEventListener('focus', sync);
    if (expanded) void sync();
    return () => {
      listening = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', sync);
    };
  }, [sid, day, scope, plan?.id, plan?.instanceId, reopened, reopenToken, feedback?.id, expanded, busy]);

  useEffect(() => {
    if (plan || !adhocOpen) return;
    let current = true;
    api<{ templates: TrainingTemplate[] }>('coach/templates/list')
      .then(({ templates }) => {
        if (!current) return;
        setStartTemplates(templates);
        setStartTemplateId((previous) => (templates.some((item) => item.id === previous) ? previous : ''));
      })
      .catch((err: Error) => {
        if (current) setError(err.message);
      });
    return () => {
      current = false;
    };
  }, [plan, adhocOpen]);

  function queueRow(i: number, row: SetLogEntry[], kind?: PendingOperation['kind'], targets: number[] = []) {
    const updated = logs.map((existing, index) => index === i ? row : existing);
    onEdit();
    editSeq.current++;
    if (kind) {
      events.current.push({
        sequence: editSeq.current,
        kind,
        exercise: i,
        move: plan.items[i],
        targets: targets.map((set) => ({ set, entry: row[set] })),
      });
    }
    pending.current = updated;
    setLogs(updated);
    setSaving(true);
    window.clearTimeout(debounce.current);
    debounce.current = window.setTimeout(flush, 350);
  }

  function edit(i: number, j: number, patch: Partial<SetLogEntry>) {
    if (feedback || busy || structural.current) return;
    setApplyHint('');
    const row = logs[i].map((entry, index) => index === j ? applyActual(entry, patch) : entry);
    queueRow(i, row, patch.done === false ? 'undo' : undefined, [j]);
  }

  async function undoSingle(): Promise<boolean> {
    if (structural.current || feedback || !active() || pending.current) return false;
    const rows = confirmed.current?.setLogs;
    if (rows?.flat().filter((entry) => entry.done).length !== 1) return false;
    const i = rows.findIndex((row) => row.some((entry) => entry.done));
    const j = rows[i].findIndex((entry) => entry.done);
    queueRow(i, logs[i].map((entry, index) => index === j ? { ...entry, done: false } : entry), 'undo', [j]);
    return flush();
  }

  function applyToRemaining(i: number, j: number) {
    if (feedback || busy || structural.current) return;
    const source = logs[i][j];
    if (source.weight == null && source.reps == null) {
      setApplyHint('请先输入参考重量或' + (plan.items[i].unit === '秒' ? '时长' : '次数'));
      return;
    }
    let completed = 0;
    let edited = 0;
    const targets: number[] = [];
    const row = logs[i].map((entry, index) => {
      if (index <= j) return entry;
      if (entry.done) {
        completed++;
        return entry;
      }
      if (entry.userEdited) {
        edited++;
        return entry;
      }
      const next = {
        ...entry,
        ...(source.weight != null ? { weight: source.weight, unit: source.unit } : {}),
        ...(source.reps != null ? { reps: source.reps } : {}),
        done: false,
        prefilled: true,
        userEdited: false,
      };
      if (sameReference(entry, next)) return entry;
      targets.push(index);
      return next;
    });
    setApplyHint(`套用 ${targets.length} 组，跳过已完成 ${completed} 组、手填 ${edited} 组`);
    if (targets.length) queueRow(i, row, 'apply', targets);
  }

  function stepWeight(i: number, j: number, delta: number) {
    const entry = logs[i]?.[j];
    if (!entry) return;
    edit(i, j, { weight: Math.max(0, roundLoad((entry.weight ?? 0) + delta, entry.unit)) });
  }

  async function reload() {
    if (structural.current || inFlight.current) return;
    if (pending.current && !window.confirm('放弃本机未同步的修改，读取最新训练记录？')) return;
    structural.current = true;
    setReloading(true);
    window.clearTimeout(debounce.current);
    events.current = [];
    discard.current();
    try {
      const next = await api<DayState>(`day?student=${sid}&day=${day}`);
      if (!active()) return;
      pending.current = null;
      revision.current = -1;
      receive(next);
      await refresh.current(undefined, undefined, next);
      if (!active()) return;
      setSyncError('');
      setApplyHint('');
      setError('');
    } catch (err) {
      if (mounted.current) setSyncError((err as Error).message);
    } finally {
      structural.current = false;
      if (mounted.current) setReloading(false);
    }
  }

  async function runStructural(
    action: () => Promise<FloorProgressResponse | { cancelled: true } | void>,
    description?: string,
  ) {
    if (structural.current || !active()) return;
    structural.current = true;
    setStructuralBusy(true);
    setError('');
    try {
      if (!feedback && !(await flush())) return;
      if (!active()) return;
      const result = await action();
      if (!active() || !result) return;
      events.current = [];
      if ('cancelled' in result) {
        discard.current();
        await refresh.current();
      } else {
        await refresh.current(result, description);
      }
    } catch (err) {
      if (mounted.current) {
        discard.current();
        setError((err as Error).message);
      }
    } finally {
      structural.current = false;
      if (mounted.current) setStructuralBusy(false);
    }
  }

  function mutate(change: FloorChange, prompt?: string) {
    if (!plan || feedback) return;
    if (prompt && !window.confirm(prompt)) return;
    const labels: Record<FloorChange['op'], string> = {
      add_set: '加组',
      remove_set: '删组',
      remove_exercise: '删除动作',
      cancel_adhoc: '撤销速记',
      rename_exercise: '替换动作',
      update_exercise: '修改属性',
      move_exercise: '移动动作',
      set_group: '修改组合',
    };
    const name = plan.items[change.exerciseIndex]?.name ?? '';
    void runStructural(() => api<FloorProgressResponse | FloorCancelResponse>('coach/floor/mutate', {
      ...floorTarget(),
      ...change,
    }), labels[change.op] + ' · ' + name + (change.name ? ' → ' + change.name : ''));
  }

  function updateFloorType(index: number, change: FloorChange, promptName?: string) {
    const item = plan?.items[index];
    if (!item?.adHoc) return;
    const unitChanged = change.unit !== undefined && change.unit !== item.unit;
    const loadChanged = change.loadUnit !== undefined &&
      (change.loadUnit === '自重') !== (item.loadUnit === '自重');
    const resetLogs = unitChanged || loadChanged;
    const hasLogs = (logs[index] ?? []).some((entry) => entry.done || entry.weight != null || entry.reps != null);
    const prompt = resetLogs && hasLogs
      ? `「${promptName ?? item.name}」从 ${item.loadUnit ?? '自重'} / ${item.unit} 改为 ` +
        `${change.loadUnit ?? item.loadUnit} / ${change.unit ?? item.unit}，将清空该动作的实绩与勾选。确认继续？`
      : undefined;
    mutate({ ...change, exerciseIndex: index, exerciseId: item.id, resetLogs }, prompt);
  }

  function openAttributes(index: number) {
    const item = plan?.items[index];
    if (!item?.adHoc) return;
    setAttrIndex(index);
    setAttrCue(item.cue ?? '');
    setAttrRest(item.restSec == null ? '' : String(item.restSec));
    setAttrUnit(item.unit);
    setAttrLoadUnit(item.loadUnit === 'lb' || item.loadUnit === 'kg' ? item.loadUnit : '自重');
  }

  function saveAttributes() {
    if (attrIndex == null) return;
    const restSec = attrRest === '' ? null : Number(attrRest);
    if (restSec != null && (!Number.isInteger(restSec) || restSec < 0 || restSec > 1800)) {
      setError('间歇须为 0–1800 秒整数');
      return;
    }
    const index = attrIndex;
    setAttrIndex(null);
    updateFloorType(index, { op: 'update_exercise', cue: attrCue.trim(), restSec, unit: attrUnit, loadUnit: attrLoadUnit });
  }

  function groupFloor(index: number, method: 'normal' | 'superset' | 'compound') {
    const items = plan?.items ?? [];
    const current = items[index];
    if (!current?.adHoc || !current.id) return;
    const members = method === 'normal'
      ? items.filter((item) => item.groupId && item.groupId === current.groupId)
      : items.slice(index, index + 2);
    if (!members.length || members.some((item) => !item.adHoc || !item.id)) return;
    if (method !== 'normal' && members.length < 2) {
      setError('组合至少需要两个相邻临场动作');
      return;
    }
    mutate({
      op: 'set_group',
      exerciseIndex: index,
      exerciseId: current.id,
      method,
      exerciseIds: members.map((item) => item.id!),
    });
  }

  function removeFloorExercise(index: number) {
    const item = plan?.items[index];
    if (!item?.adHoc) return;
    const last = plan?.kind === 'adhoc' && plan.items.length === 1;
    if (last) {
      const done = logs.flat().filter((entry) => entry.done).length;
      mutate(
        { op: 'remove_exercise', exerciseIndex: index, exerciseId: item.id, confirmCancel: true },
        done
          ? `已有 ${done} 组完成，撤销会清空当日全部实绩，无法恢复。确定撤销本次速记？`
          : '撤销本次速记并清空当日实绩？原有排课草稿会保留。',
      );
      return;
    }
    mutate(
      { op: 'remove_exercise', exerciseIndex: index, exerciseId: item.id },
      `删除临场动作「${item.name}」及其全部实绩？`,
    );
  }

  function cancelAdhoc() {
    if (!plan || plan.kind !== 'adhoc' || reopened) return;
    const done = logs.flat().filter((entry) => entry.done).length;
    mutate(
      { op: 'cancel_adhoc', exerciseIndex: 0, confirmCancel: true },
      done
        ? `已有 ${done} 组完成，撤销会清空当日全部实绩，无法恢复。确定撤销本次速记？`
        : '撤销本次速记并清空当日实绩？原有排课草稿会保留。',
    );
  }

  function renameFromLibrary(index: number, row: LibraryExercise) {
    updateFloorType(index, {
      op: 'rename_exercise',
      name: row.name,
      muscles: row.muscles,
      unit: libraryExerciseUnit(row),
      loadUnit: libraryLoadUnit(row),
    });
  }

  function buildEntry(): AdHocEntry | null {
    const name = entryName.trim();
    if (!name) return null;
    const sets = entrySets === '' ? null : Number(entrySets);
    return {
      name,
      unit: entryUnit,
      loadUnit: entryLoadUnit,
      ...(sets != null && Number.isInteger(sets) ? { sets } : {}),
      ...(entryMuscles.trim() ? { muscles: parseMuscleTags(entryMuscles) } : {}),
      ...(entryNote.trim() ? { note: entryNote.trim() } : {}),
    };
  }

  function resetEntryInputs() {
    setEntryName('');
    setEntryMuscles('');
    setEntrySets('');
    setEntryNote('');
  }

  function toEntry(row: LibraryExercise): AdHocEntry {
    return {
      name: row.name,
      unit: libraryExerciseUnit(row),
      loadUnit: libraryLoadUnit(row),
      ...(row.muscles.length ? { muscles: row.muscles } : {}),
    };
  }

  function addFloorEntries(entries: AdHocEntry[]) {
    if (!entries.length) return;
    void runStructural(async () => {
      if (plan) {
        return api<FloorProgressResponse>('coach/floor/append', {
          ...floorTarget(),
          entries,
          prefill: true,
        });
      } else {
        return api<FloorProgressResponse>('coach/adhoc/save', {
          student: sid,
          day,
          plan: null,
          rev: 0,
          workoutRev: 0,
          planInstanceId: null,
          entries,
          prefill: true,
          confirm: false,
        });
      }
    }, '临场新增 · ' + entries.map((entry) => entry.name).join('、'));
  }

  function startFrom(mode: 'last_session' | 'template') {
    if (plan) return;
    if (mode === 'template' && !startTemplateId) {
      setError('请先选择要套用的本馆模板');
      return;
    }
    void runStructural(async () => {
      return api<FloorProgressResponse>('coach/floor/start-from', {
        student: sid,
        day,
        planInstanceId: null,
        mode,
        ...(mode === 'template' ? { templateId: startTemplateId } : {}),
      });
    }, mode === 'template' ? '套用模板开练' : '沿用上次课开练');
  }

  function reopenFeedback() {
    if (!plan || !feedback) return;
    if (!window.confirm('重新打开修改？原结课数据会保留到重新保存。')) return;
    void runStructural(async () => {
      return api<FloorProgressResponse>('coach/feedback/reopen', {
        student: sid,
        day,
        plan: plan.id,
        planInstanceId: plan.instanceId ?? null,
        feedbackId: feedback.id,
      });
    }, '重开修改');
  }

  function cancelReopen() {
    if (!plan || !reopenToken) return;
    if (!window.confirm('放弃本次全部修改，恢复原结课记录？')) return;
    void runStructural(async () => {
      const target = floorTarget();
      return api<{ cancelled: true }>('coach/feedback/reopen-cancel', target);
    });
  }

  function saveTemplate() {
    const name = templateName.trim();
    if (!plan) return;
    if (!name) {
      setError('请填写模板名');
      return;
    }
    void runStructural(async () => {
      await api('coach/templates/create', {
        ...floorTarget(),
        source: 'plan',
        feedbackId: feedback?.id,
        name,
        includeLoad,
      });
      if (!mounted.current) return;
      setTemplateOpen(false);
      setTemplateName('');
      setIncludeLoad(false);
    });
  }

  const suggestionNames = Array.from(
    new Set([
      ...(state.recentExerciseNames ?? []),
      ...Object.keys(state.previousPerformances ?? {}),
      ...exercises.map((item) => item.name),
    ]),
  );

  const picker = pickerMode && (
    <Library
      scope={scope}
      coach
      api={api}
      customExercises={exercises}
      onCustomChanged={onCustomChanged}
      replace={pickerMode === 'rename'}
      allowFreeName
      capacity={Math.max(1, 50 - (plan?.items.length ?? 0))}
      confirmLabel={pickerMode === 'rename' ? '替换动作' : '加入本次记录'}
      onPick={(rows) => {
        if (pickerMode === 'rename') {
          if (rows[0]) renameFromLibrary(renameIndex, rows[0]);
        } else {
          addFloorEntries(rows.map(toEntry));
        }
      }}
      onClose={() => setPickerMode(null)}
    />
  );

  const previewDialog = preview && (
    <Library initial={preview} customExercises={exercises} onClose={() => setPreview('')} />
  );

  const entryForm = (
    <div className="adhoc-box">
      <div className="editor-row">
        <label>
          动作名称（优先历史名）
          <input
            aria-label="临场动作名称"
            list="floor-recent-exercises"
            maxLength={60}
            placeholder="如 箱式深蹲"
            value={entryName}
            onChange={(event) => setEntryName(event.target.value)}
          />
          <datalist id="floor-recent-exercises">
            {suggestionNames.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </label>
        <label>
          目标肌群（逗号分隔，选填）
          <input
            aria-label="临场目标肌群"
            maxLength={120}
            placeholder="股四头、臀"
            value={entryMuscles}
            onChange={(event) => setEntryMuscles(event.target.value)}
          />
        </label>
        <label>
          负重方式
          <select
            aria-label="临场负重方式"
            value={entryLoadUnit}
            onChange={(event) => setEntryLoadUnit(event.target.value as FloorLoadUnit)}
          >
            <option value="kg">kg</option>
            <option value="lb">lb</option>
            <option value="自重">自重</option>
          </select>
        </label>
        <label>
          单位
          <select
            aria-label="临场单位"
            value={entryUnit}
            onChange={(event) => setEntryUnit(event.target.value as ExerciseUnit)}
          >
            <option value="次">次</option>
            <option value="秒">秒</option>
          </select>
        </label>
        <label>
          组数（留空按历史有效组数）
          <input
            aria-label="临场组数"
            type="number"
            min="1"
            max="30"
            value={entrySets}
            onChange={(event) => setEntrySets(event.target.value)}
          />
        </label>
        <label>
          单条备注
          <input
            aria-label="临场备注"
            maxLength={120}
            placeholder="如 离心更稳"
            value={entryNote}
            onChange={(event) => setEntryNote(event.target.value)}
          />
        </label>
      </div>
      <div className="record-toolbar" style={{ marginTop: 8 }}>
        <button type="button" className="alt" disabled={busy} onClick={() => setPickerMode('append')}>
          从动作库多选
        </button>
        <button
          type="button"
          disabled={busy || !entryName.trim()}
          onClick={() => {
            const entry = buildEntry();
            if (!entry) return;
            resetEntryInputs();
            setAdhocOpen(false);
            addFloorEntries([entry]);
          }}
        >
          {plan ? '追加到本次记录' : '暂存开练'}
        </button>
      </div>
    </div>
  );

  if (!plan) {
    return (
      <div className="workout-recorder" tabIndex={-1} ref={container}>
        {picker}
        {previewDialog}
        <div className="record-toolbar">
          <h2>现场临场记录</h2>
          <button
            type="button"
            className={adhocOpen ? 'alt' : ''}
            disabled={busy}
            onClick={() => setAdhocOpen(!adhocOpen)}
          >
            {adhocOpen ? '收起临场记录' : '+ 无计划直接记录'}
          </button>
        </div>
        <p>当天尚未发布处方计划。可直接临场记录实际表现（不写入草稿、不混入计划目标），也可先在上方编排并发布计划。</p>
        {error && <aside role="alert">{error}</aside>}
        {adhocOpen && (
          <>
            <div className="editor-row">
              <button type="button" className="alt" disabled={busy} onClick={() => startFrom('last_session')}>
                沿用上次课开练
              </button>
              <label>
                套用本馆模板开练
                <select
                  aria-label="开练模板"
                  value={startTemplateId}
                  disabled={busy}
                  onChange={(event) => setStartTemplateId(event.target.value)}
                >
                  <option value="">{startTemplates.length ? '选择模板' : '暂无模板'}</option>
                  {startTemplates.map((template) => (
                    <option key={template.id} value={template.id}>{template.name}</option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className="alt"
                disabled={busy || !startTemplateId}
                onClick={() => startFrom('template')}
              >
                套用模板开练
              </button>
            </div>
            {entryForm}
          </>
        )}
      </div>
    );
  }

  const metrics = computeSessionMetrics(plan.items, logs);
  const total = logs.flat().length;
  const done = logs.flat().filter((set) => set.done).length;
  const editedCount = logs.flat().filter(editedResult).length;
  const canFinish = done > 0 || editedCount > 0;
  const status = source === 'coach' ? '教练代记' : '学员记录';

  async function finish() {
    if (!plan) return;
    const auto = done === 0;
    if (auto && !editedCount) {
      setError('请先勾选完成组或手填实绩');
      return;
    }
    if (auto && !window.confirm(`检测到 ${editedCount} 组已手填实绩但未勾选，是否自动勾选并结课？`)) return;
    const setLogs = logs.map((row) => row.map((entry) => ({
      ...entry,
      done: entry.done || (auto && editedResult(entry)),
    })));
    const ignored = plan.items.filter((item, index) => item.adHoc && !setLogs[index]?.some((entry) => entry.done));
    if (ignored.length && !window.confirm('将忽略未完成的临场动作：' + ignored.map((item) => item.name).join('、') + '。确认结课？')) {
      return;
    }
    if (!window.confirm(`已完成 ${logs.flat().filter((entry) => entry.done).length}/${total} 组。确认代为结课？提交后双方均不能再修改本次训练。`)) {
      return;
    }
    if (structural.current) return;
    structural.current = true;
    setSubmitting(true);
    setError('');
    try {
      if (!(await flush()) || !active()) return;
      const payload = {
        student: sid,
        day,
        plan: plan.id,
        planInstanceId: plan.instanceId ?? null,
        ...(reopenToken ? { reopenToken } : {}),
        rev: revision.current,
        setLogs,
        trimAdhoc: true,
        rpe: rating ? Number(rating) : null,
        coachNote: coachNote.trim(),
      };
      const signature = JSON.stringify(payload);
      if (submission.current?.signature !== signature) {
        submission.current = { signature, id: makeClientRequestId() };
      }
      await api('coach/feedback', { ...payload, clientRequestId: submission.current.id });
      if (!active()) return;
      submission.current = null;
      discard.current();
      await refresh.current();
    } catch (err) {
      if (mounted.current) {
        discard.current();
        setError((err as Error).message);
      }
    } finally {
      structural.current = false;
      if (mounted.current) setSubmitting(false);
    }
  }

  return (
    <div className="workout-recorder" tabIndex={-1} ref={container}>
      {picker}
      {previewDialog}
      {reopened && (
        <div className="reopen-banner" role="status">
          <span>正在修改已结课记录 · 原结课数据已保留，重新保存后生效</span>
          <button type="button" className="alt" disabled={busy} onClick={cancelReopen}>
            放弃修改恢复原记录
          </button>
        </div>
      )}
      <div className="record-toolbar">
        <h2>学员执行记录</h2>
        <span className="record-count">{done} / {total} 组 · {metrics.totalVolumeKg} kg</span>
        {!feedback && (
          <button className={expanded ? 'alt' : ''} onClick={() => onExpandedChange(!expanded)}>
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
      {hint && <small role="status">{hint}</small>}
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
          {plan.items.map((item, i) => {
            const group = item.groupId;
            const previous = plan.items[i - 1];
            const next = plan.items[i + 1];
            const groupStart = Boolean(group && previous?.groupId !== group);
            const groupEnd = Boolean(group && next?.groupId !== group);
            const row = logs[i] ?? [];
            return (
              <article
                key={item.id || i}
                className="record-exercise"
                data-grouped={Boolean(group)}
                data-start={groupStart}
                data-end={groupEnd}
              >
                {groupStart && (
                  <div className="group-title">
                    {methodLabels[item.method ?? 'normal']} · {plan.items.filter((other) => other.groupId === group).length} 个动作轮流执行
                  </div>
                )}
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
                  {!feedback && (
                    <button className="alt" disabled={busy} onClick={() => mutate({ op: 'add_set', exerciseIndex: i, exerciseId: item.id })}>
                      + 加组
                    </button>
                  )}
                  {!feedback && item.adHoc && (
                    <>
                      <button
                        className="alt"
                        disabled={busy}
                        onClick={() => {
                          setRenameIndex(i);
                          setPickerMode('rename');
                        }}
                      >
                        改名/换动作
                      </button>
                      <button className="alt" disabled={busy} onClick={() => openAttributes(i)}>属性与备注</button>
                      <button className="alt" disabled={busy} onClick={() => mutate({ op: 'move_exercise', exerciseIndex: i, exerciseId: item.id, delta: -1 })}>
                        上移
                      </button>
                      <button className="alt" disabled={busy} onClick={() => mutate({ op: 'move_exercise', exerciseIndex: i, exerciseId: item.id, delta: 1 })}>
                        下移
                      </button>
                      <button className="alt" disabled={busy} onClick={() => groupFloor(i, 'superset')}>与下一项绑超级组</button>
                      <button className="alt" disabled={busy} onClick={() => groupFloor(i, 'compound')}>与下一项绑复合组</button>
                      {group && (
                        <button className="alt" disabled={busy} onClick={() => groupFloor(i, 'normal')}>解除组合</button>
                      )}
                      <button className="alt" disabled={busy} onClick={() => removeFloorExercise(i)}>
                        删除动作
                      </button>
                    </>
                  )}
                </div>
                {row.map((entry, j) => {
                  const name = `${item.name} 第${j + 1}组`;
                  const warmup = item.setTargets?.[j]?.warmup;
                  const removable = item.adHoc
                    ? row.length > 1
                    : item.plannedSets != null && j >= item.plannedSets;
                  return (
                    <div key={j} className={`record-set${entry.done ? ' is-done' : entry.prefilled ? ' is-reference' : ''}`}>
                      <span className="record-ordinal">{warmup ? '热身' : j + 1}</span>
                      <small>{setHint(item, j)}</small>
                      {feedback ? (
                        <span>
                          {entry.done ? '已完成' : '未完成'}
                          {entry.done && entry.weight != null && ` · ${entry.weight} ${entry.unit}`}
                          {entry.done && entry.reps != null && ` · ${entry.reps} ${item.unit}`}
                          {entry.done && entry.rpe != null && ` · RPE ${entry.rpe}`}
                        </span>
                      ) : (
                        <div className="record-values">
                          <button
                            className="alt"
                            disabled={busy}
                            aria-label={name + '重量减 0.5'}
                            onClick={() => stepWeight(i, j, -0.5)}
                          >
                            −0.5
                          </button>
                          <WeightField
                            label={name + '实际重量'}
                            placeholder={item.loadUnit === '自重' ? '自重' : entry.unit}
                            unit={entry.unit}
                            value={entry.weight}
                            disabled={busy}
                            onCommit={(weight) => edit(i, j, { weight })}
                          />
                          <button
                            className="alt"
                            disabled={busy}
                            aria-label={name + '重量加 0.5'}
                            onClick={() => stepWeight(i, j, 0.5)}
                          >
                            +0.5
                          </button>
                          <button className="alt" disabled={busy} aria-label={name + '换算重量单位'}
                            onClick={() => {
                              const pounds = entry.unit === 'lb';
                              const factor = pounds ? LB_TO_KG : 1 / LB_TO_KG;
                              edit(i, j, {
                                unit: pounds ? 'kg' : 'lb',
                                weight: entry.weight == null
                                  ? null
                                  : Number((entry.weight * factor).toFixed(pounds ? 1 : 2)),
                              });
                            }}>{entry.unit}</button>
                          <span>×</span>
                          <input type="number" min="0" max="3600" step="1" disabled={busy}
                            aria-label={name + '实际数量'} value={entry.reps ?? ''}
                            onChange={(event) => edit(i, j, { reps: event.target.value === '' ? null : Number(event.target.value) })} />
                          <span>{item.unit}</span>
                          <input type="checkbox" checked={entry.done} disabled={busy} aria-label={name + '完成'}
                            onChange={(event) => edit(i, j, { done: event.target.checked })} />
                          {j + 1 < row.length && (
                            <button
                              type="button"
                              className="alt"
                              aria-label={name + '套用后续'}
                              disabled={busy || !row.slice(j + 1).some((target) => !target.done)}
                              onClick={() => applyToRemaining(i, j)}
                            >
                              套用后续
                            </button>
                          )}
                          {removable && (
                            <button
                              className="alt"
                              disabled={busy}
                              aria-label={name + '删除'}
                              onClick={() => mutate(
                                { op: 'remove_set', exerciseIndex: i, exerciseId: item.id, setIndex: j },
                                `删除「${item.name}」第 ${j + 1} 组？`,
                              )}
                            >
                              删组
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
                {metrics.exercises[i]?.volumeKg > 0 && (
                  <small>
                    容量 {metrics.exercises[i].volumeKg} kg
                    {metrics.exercises[i].bestE1rmKg != null && ` · 预估 1RM ${metrics.exercises[i].bestE1rmKg} kg`}
                  </small>
                )}
              </article>
            );
          })}
          {feedback ? (
            <>
              <output>
                {feedback.rpe != null ? `全课 RPE ${feedback.rpe}` : '未报告全课 RPE'}
                {feedback.note && <p>{feedback.note}</p>}
                {feedback.coachNote && <p>教练课后备注：{feedback.coachNote}</p>}
                {feedback.painFlags && (
                  <p>不适 · {feedback.painFlags.areas.join('、')} {feedback.painFlags.level}/10 {feedback.painFlags.note}</p>
                )}
              </output>
              <div className="record-toolbar">
                <button type="button" disabled={busy} onClick={reopenFeedback}>重新打开修改</button>
                <button type="button" className="alt" disabled={busy} onClick={() => setTemplateOpen(true)}>
                  另存为本馆模板
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="record-toolbar">
                <button type="button" className="alt" disabled={busy} onClick={() => setAdhocOpen(!adhocOpen)}>
                  {adhocOpen ? '收起临场加记' : '+ 临场加记动作'}
                </button>
                {plan.kind === 'adhoc' && !reopened && (
                  <button type="button" className="alt" disabled={busy} onClick={cancelAdhoc}>撤销本次速记</button>
                )}
                <button type="button" className="alt" disabled={busy} onClick={() => setTemplateOpen(true)}>
                  另存为本馆模板
                </button>
                <label>全课 RPE（选填）
                  <select value={rating} disabled={busy} onChange={(event) => setRating(event.target.value)}>
                    <option value="">未报告</option>
                    {Array.from({ length: 10 }, (_, index) => <option key={index}>{index + 1}</option>)}
                  </select>
                </label>
                <button disabled={!canFinish || busy || !!error} onClick={finish}>
                  {reopened ? '保存修改并重新结课' : '确认代为结课'}
                </button>
              </div>
              <label className="coach-note-field">
                教练课后备注（不会覆盖学员日志）
                <textarea
                  maxLength={1000}
                  rows={2}
                  disabled={busy}
                  value={coachNote}
                  onChange={(event) => setCoachNote(event.target.value)}
                />
              </label>
              {adhocOpen && entryForm}
            </>
          )}
          {templateOpen && (
            <div className="adhoc-box">
              <div className="editor-row">
                <label>
                  模板名称
                  <input
                    aria-label="模板名称"
                    maxLength={60}
                    value={templateName}
                    onChange={(event) => setTemplateName(event.target.value)}
                  />
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={includeLoad}
                    onChange={(event) => setIncludeLoad(event.target.checked)}
                  />
                  保留本次重量作为参考
                </label>
                <button type="button" disabled={busy || !templateName.trim()} onClick={saveTemplate}>保存模板</button>
                <button type="button" className="alt" disabled={busy} onClick={() => setTemplateOpen(false)}>取消</button>
              </div>
            </div>
          )}
          {attrIndex != null && plan.items[attrIndex] && (
            <div className="adhoc-box">
              <div className="editor-row">
                <label>
                  备注
                  <input
                    aria-label="临场动作备注"
                    maxLength={120}
                    value={attrCue}
                    onChange={(event) => setAttrCue(event.target.value)}
                  />
                </label>
                <label>
                  间歇(秒)
                  <input
                    aria-label="临场动作间歇"
                    type="number"
                    min={0}
                    max={1800}
                    value={attrRest}
                    onChange={(event) => setAttrRest(event.target.value)}
                  />
                </label>
                <label>
                  单位
                  <select
                    aria-label="临场动作单位"
                    value={attrUnit}
                    onChange={(event) => setAttrUnit(event.target.value as ExerciseUnit)}
                  >
                    <option value="次">次</option>
                    <option value="秒">秒</option>
                  </select>
                </label>
                <label>
                  负重方式
                  <select
                    aria-label="临场动作负重方式"
                    value={attrLoadUnit}
                    onChange={(event) => setAttrLoadUnit(event.target.value as FloorLoadUnit)}
                  >
                    <option value="kg">kg</option>
                    <option value="lb">lb</option>
                    <option value="自重">自重</option>
                  </select>
                </label>
                <button type="button" disabled={busy} onClick={saveAttributes}>保存属性</button>
                <button type="button" className="alt" disabled={busy} onClick={() => setAttrIndex(null)}>取消</button>
              </div>
            </div>
          )}
        </>
      )}
      <details className="recorder-history">
        <summary>本次打开期间的操作记录，仅在本机显示（{operations.length}）</summary>
        <ol>
          {operations.map((operation, index) => <li key={index}>{operation}</li>)}
        </ol>
      </details>
    </div>
  );
}
