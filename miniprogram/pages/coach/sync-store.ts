import { errorText } from '../../utils/format';
import { createInitialSetLogs } from '../../utils/strength-calc';
import { clampPosition, differences, nextTurn } from '../../utils/workout-flow';
import type { Position } from '../../utils/workout-flow';
import type { DayState, ExerciseItem, FloorCancelResponse, FloorProgressResponse, SetLogEntry, WorkoutProgress } from '../../utils/types';
import {
  clearCoachOffline,
  CoachApiError,
  coachOfflineKey,
  coachRequest,
  loadCoachOffline,
  saveCoachOffline,
} from './api';
import { buildWeightTexts } from './helpers';

export type SyncStatus = 'idle' | 'pending' | 'syncing' | 'synced' | 'offline' | 'error' | 'conflict';
export type FloorViewMode = 'focus' | 'directory';

export interface BucketConflict {
  kind: 'same_plan' | 'plan_changed' | 'submitted';
  message: string;
  diffs: string[];
  remoteState: DayState;
}

export interface SessionOperation {
  time: string;
  description: string;
}

interface EditOperation {
  kind: 'apply' | 'undo';
  exercise: number;
  targets: number[];
}

interface PendingOperation {
  editSeq: number;
  kind: EditOperation['kind'];
  exercise: number;
  move: ExerciseItem;
  targets: Array<{ set: number; entry: SetLogEntry }>;
}

function appendOperation(bucket: SessionBucket, description: string): void {
  const time = new Date().toTimeString().slice(0, 8);
  bucket.operations = [...bucket.operations, { time, description }];
}

function sameReference(entry: SetLogEntry | undefined, expected: SetLogEntry): boolean {
  return Boolean(entry && !entry.done && entry.prefilled && !entry.userEdited &&
    entry.weight === expected.weight && entry.unit === expected.unit && entry.reps === expected.reps);
}

function confirmOperations(
  bucket: SessionBucket,
  frozenSeq: number,
  frozenRows: SetLogEntry[][],
  saved: WorkoutProgress,
): void {
  const pending = bucket.pendingOperations;
  bucket.pendingOperations = pending.filter(event => event.editSeq > frozenSeq);
  if (saved.rev !== bucket.workoutRev + 1 || saved.source !== 'coach' || saved.plan !== bucket.planId ||
      saved.reopenToken !== bucket.reopenToken || Boolean(saved.reopened) !== bucket.reopened) return;

  for (const event of pending) {
    const i = event.exercise;
    if (event.editSeq > frozenSeq || bucket.state.plan?.items[i] !== event.move) continue;
    const previous = bucket.state.workout?.setLogs[i];
    const name = bucket.state.plan?.items[i]?.name ?? '';
    const confirmed = event.targets.filter(({ set, entry }) => {
      const sent = frozenRows[i]?.[set];
      const received = saved.setLogs[i]?.[set];
      if (event.kind === 'undo') return previous?.[set]?.done && sent?.done === false && received?.done === false;
      return sameReference(sent, entry) && sameReference(received, entry) && !sameReference(previous?.[set], entry);
    });
    if (!confirmed.length) continue;
    appendOperation(bucket, event.kind === 'undo'
      ? `撤销勾选 · ${name} 第 ${confirmed[0].set + 1} 组`
      : `${name} · 套用到后续 ${confirmed.length} 组`);
  }
}

export interface SessionBucket {
  operations: SessionOperation[];
  pendingOperations: PendingOperation[];
  key: string;
  studentId: number;
  day: string;
  planId: number;
  planInstanceId: string | null;
  reopenToken?: string;
  reopened: boolean;
  reopenDraft?: WorkoutProgress['reopenDraft'];
  structuralSeq: number;
  submission?: { signature: string; id: string };
  planRev: number;
  workoutRev: number;
  editSeq: number;
  acknowledgedSeq: number;
  state: DayState;
  rows: SetLogEntry[][];
  weightTexts: string[][];
  focus: Position;
  floorView: FloorViewMode;
  writing: boolean;
  structuralPending: boolean;
  syncStatus: SyncStatus;
  syncError: string;
  conflict: BucketConflict | null;
  restDeadline: number;
  restPausedRemaining: number;
  setTimerDeadline: number;
  setTimerPos: Position | null;
  debounceTimer: ReturnType<typeof setTimeout> | null;
  writePromise: Promise<boolean> | null;
}

export interface SyncStoreHooks {
  onBucketChange: (bucket: SessionBucket) => void;
  onAuthInvalid: () => void;
}

const DEBOUNCE_MS = 350;

function cloneRows(rows: SetLogEntry[][]): SetLogEntry[][] {
  return rows.map(row => row.map(entry => ({ ...entry })));
}

function defaultFocus(state: DayState, rows: SetLogEntry[][], preferred?: Position): Position {
  const items = state.plan?.items ?? [];
  if (!items.length) return { exercise: 0, set: 0 };
  if (preferred) return clampPosition(items, rows, preferred);
  return nextTurn(items, rows) ?? { exercise: 0, set: 0 };
}

function buildInitialRows(state: DayState): SetLogEntry[][] {
  const items = state.plan?.items ?? [];
  return createInitialSetLogs(
    items,
    state.feedback?.setLogs ?? state.workout?.setLogs,
    state.feedback?.sets,
    {
      bodyWeightKg: state.studentBodyWeightKg,
      latestE1rms: state.latestE1rms,
    },
  );
}

function identity(state: DayState) {
  return {
    planId: state.plan?.id ?? 0,
    planInstanceId: state.plan?.instanceId ?? null,
    reopenToken: state.workout?.reopenToken,
    reopened: Boolean(state.workout?.reopened),
    reopenDraft: state.workout?.reopenDraft,
  };
}

function sameSession(local: Pick<SessionBucket, 'planId' | 'planInstanceId' | 'reopened' | 'reopenToken'>, remote: DayState): boolean {
  const current = identity(remote);
  return local.planId === current.planId &&
    (local.planInstanceId ?? null) === current.planInstanceId &&
    local.reopenToken === current.reopenToken && Boolean(local.reopened) === current.reopened;
}

function structure(state: DayState): string {
  // During a reopen, even a change in exercise order keeps the original plan id.
  return JSON.stringify(state.plan?.items ?? []);
}

function persist(bucket: SessionBucket): void {
  saveCoachOffline(bucket.key, {
    ...identity(bucket.state),
    structure: structure(bucket.state),
    workoutRev: bucket.workoutRev,
    rows: cloneRows(bucket.rows),
    updatedAt: Date.now(),
  });
}

export function writeTarget(bucket: SessionBucket) {
  return {
    student: bucket.studentId,
    day: bucket.day,
    plan: bucket.planId,
    planInstanceId: bucket.planInstanceId,
    ...(bucket.reopenToken ? { reopenToken: bucket.reopenToken } : {}),
    rev: bucket.planRev,
    workoutRev: bucket.workoutRev,
  };
}

export function readStamp(bucket: SessionBucket) {
  return {
    key: bucket.key,
    editSeq: bucket.editSeq,
    structuralSeq: bucket.structuralSeq,
    workoutRev: bucket.workoutRev,
    pending: bucket.writing || bucket.structuralPending || bucket.editSeq > bucket.acknowledgedSeq,
  };
}

export class CoachSyncStore {
  private buckets = new Map<string, SessionBucket>();
  private hooks: SyncStoreHooks;

  constructor(hooks: SyncStoreHooks) {
    this.hooks = hooks;
  }

  keyFor(coachUserId: number, gymId: number, studentId: number, day: string): string {
    return coachOfflineKey(coachUserId, gymId, studentId, day);
  }

  get(key: string): SessionBucket | undefined {
    return this.buckets.get(key);
  }

  valid(bucket: SessionBucket): boolean {
    return this.buckets.get(bucket.key) === bucket;
  }

  discardPending(bucket: SessionBucket | null): void {
    if (bucket) bucket.pendingOperations = [];
  }

  // The same bucket object can be rebound to a new plan or reopen while a response is pending.
  guardSession(bucket: SessionBucket): () => boolean {
    const { planId, planInstanceId, reopenToken, reopened } = bucket;
    return () => this.valid(bucket) && bucket.planId === planId && bucket.planInstanceId === planInstanceId &&
      bucket.reopenToken === reopenToken && bucket.reopened === reopened;
  }

  canMerge(bucket: SessionBucket, stamp: ReturnType<typeof readStamp>): boolean {
    return this.valid(bucket) && !stamp.pending && !bucket.writing && !bucket.structuralPending &&
      !bucket.conflict && !this.hasDirty(bucket) && stamp.key === bucket.key &&
      stamp.editSeq === bucket.editSeq && stamp.structuralSeq === bucket.structuralSeq &&
      stamp.workoutRev === bucket.workoutRev;
  }

  hasDirty(bucket?: SessionBucket | null): boolean {
    return Boolean(bucket && bucket.editSeq > bucket.acknowledgedSeq);
  }

  hydrate(
    key: string,
    studentId: number,
    day: string,
    remoteState: DayState,
    preserveView = true,
  ): SessionBucket {
    const existing = this.buckets.get(key);
    // Never overwrite a bucket that currently has unacknowledged edits, in-flight write, or unresolved conflict
    if (
      existing &&
      (existing.editSeq > existing.acknowledgedSeq || existing.writing || existing.structuralPending || existing.conflict)
    ) {
      return existing;
    }

    const remoteRows = buildInitialRows(remoteState);
    const planId = remoteState.plan?.id ?? 0;
    const planRev = remoteState.plan?.rev ?? 0;
    const workoutRev = remoteState.workout?.rev ?? 0;
    const keepView = preserveView && existing && sameSession(existing, remoteState) &&
      structure(existing.state) === structure(remoteState) ? existing : undefined;
    const floorView: FloorViewMode = keepView?.floorView ?? 'focus';

    let rows = remoteRows;
    let editSeq = 0;
    const acknowledgedSeq = 0;
    let syncStatus: SyncStatus = planId ? 'synced' : 'idle';
    let syncError = '';
    let conflict: BucketConflict | null = null;

    // Check offline persisted backup
    const backup = loadCoachOffline(key);
    if (backup) {
      if (!remoteState.plan || !sameSession(backup, remoteState) ||
          backup.rows.length !== remoteRows.length ||
          backup.rows.some((row, i) => !Array.isArray(row) || row.length !== remoteRows[i].length) ||
          (backup.structure && backup.structure !== structure(remoteState))) {
        conflict = {
          kind: 'plan_changed',
          message: '计划或重开记录已变化，本机旧记录不能覆盖当前训练。',
          diffs: [],
          remoteState,
        };
        syncStatus = 'conflict';
      } else if (remoteState.feedback) {
        conflict = {
          kind: 'submitted',
          message: '该训练日已结课，本机离线记录未覆盖云端。',
          diffs: backup.planId === planId
            ? differences(remoteState.plan.items, backup.rows, remoteRows)
            : [],
          remoteState,
        };
        syncStatus = 'conflict';
      } else if (backup.workoutRev !== workoutRev) {
        const diffs = differences(remoteState.plan.items, backup.rows, remoteRows);
        const flagsChanged = backup.rows.some((row, index) => row.some((entry, set) => {
          const remote = remoteRows[index][set];
          return Boolean(entry.userEdited) !== Boolean(remote.userEdited) ||
            Boolean(entry.prefilled) !== Boolean(remote.prefilled);
        }));
        if (flagsChanged) diffs.push('本机和云端的手填、预填标记不同');
        if (diffs.length) {
          rows = cloneRows(backup.rows);
          editSeq = 1;
          conflict = {
            kind: 'same_plan',
            message: '检测到离线记录与云端进度不一致，请选择保留哪一份。',
            diffs,
            remoteState,
          };
          syncStatus = 'conflict';
        } else {
          clearCoachOffline(key);
        }
      } else {
        // Same plan & same base rev: restore offline draft as pending local edits
        rows = cloneRows(backup.rows);
        editSeq = 1;
        syncStatus = 'offline';
        syncError = '有离线暂存记录待同步';
      }
    }

    const focus = defaultFocus(
      remoteState,
      rows,
      keepView ? keepView.focus : undefined,
    );

    const bucket: SessionBucket = {
      key,
      studentId,
      day,
      ...identity(remoteState),
      operations: existing && sameSession(existing, remoteState) ? existing.operations : [],
      pendingOperations: [],
      structuralSeq: 0,
      planRev,
      workoutRev,
      editSeq,
      acknowledgedSeq,
      state: remoteState,
      rows,
      weightTexts: buildWeightTexts(rows),
      focus,
      floorView,
      writing: false,
      structuralPending: false,
      syncStatus,
      syncError,
      conflict,
      restDeadline: keepView ? keepView.restDeadline : 0,
      restPausedRemaining: keepView ? keepView.restPausedRemaining : 0,
      setTimerDeadline: keepView ? keepView.setTimerDeadline : 0,
      setTimerPos: keepView ? keepView.setTimerPos : null,
      debounceTimer: null,
      writePromise: null,
    };

    this.buckets.set(key, bucket);
    return bucket;
  }

  applyEdit(
    bucket: SessionBucket,
    mutator: (rows: SetLogEntry[][], weightTexts: string[][]) => void,
    options?: { immediate?: boolean; operation?: EditOperation },
  ): void {
    if (!this.valid(bucket) || !bucket.state.plan || bucket.state.feedback || bucket.structuralPending || bucket.conflict) return;
    mutator(bucket.rows, bucket.weightTexts);
    bucket.editSeq += 1;
    const operation = options?.operation;
    if (operation) {
      const { kind, exercise, targets } = operation;
      bucket.pendingOperations.push({
        kind,
        exercise,
        move: bucket.state.plan.items[exercise],
        editSeq: bucket.editSeq,
        targets: targets.map(set => ({ set, entry: bucket.rows[exercise][set] })),
      });
    }
    bucket.syncStatus = 'pending';
    bucket.syncError = '';

    persist(bucket);

    this.hooks.onBucketChange(bucket);

    if (bucket.debounceTimer) {
      clearTimeout(bucket.debounceTimer);
      bucket.debounceTimer = null;
    }

    if (options?.immediate) {
      void this.flush(bucket);
    } else {
      bucket.debounceTimer = setTimeout(() => {
        bucket.debounceTimer = null;
        void this.flush(bucket);
      }, DEBOUNCE_MS);
    }
  }

  flush(bucket: SessionBucket): Promise<boolean> {
    if (!this.valid(bucket)) return Promise.resolve(false);
    if (bucket.debounceTimer) {
      clearTimeout(bucket.debounceTimer);
      bucket.debounceTimer = null;
    }
    if (!bucket.state.plan || bucket.state.feedback) return Promise.resolve(true);
    if (bucket.conflict) return Promise.resolve(false);
    if (bucket.editSeq <= bucket.acknowledgedSeq) return Promise.resolve(true);
    if (bucket.writePromise) {
      return bucket.writePromise.then(() => {
        if (bucket.editSeq > bucket.acknowledgedSeq && !bucket.conflict && bucket.syncStatus !== 'offline' && bucket.syncStatus !== 'error') {
          return this.flush(bucket);
        }
        return bucket.editSeq <= bucket.acknowledgedSeq;
      });
    }

    const runner = (async (): Promise<boolean> => {
      const current = this.guardSession(bucket);
      const sessionRows = bucket.rows;
      bucket.writing = true;
      bucket.syncStatus = 'syncing';
      bucket.syncError = '';
      this.hooks.onBucketChange(bucket);

      try {
        while (bucket.editSeq > bucket.acknowledgedSeq && !bucket.conflict) {
          // The serial writer also picks up edits made while the previous request was in flight.
          if (bucket.debounceTimer) clearTimeout(bucket.debounceTimer);
          bucket.debounceTimer = null;
          const frozenSeq = bucket.editSeq;
          const frozenRev = bucket.workoutRev;
          const frozenRows = cloneRows(bucket.rows);
          // Each edit replaces its entry. Discard superseded targets before freezing this batch.
          for (const event of bucket.pendingOperations) {
            event.targets = event.targets.filter(({ set, entry }) => sessionRows[event.exercise]?.[set] === entry);
          }

          const saved = await coachRequest<WorkoutProgress>('workout', {
            ...writeTarget(bucket),
            rev: frozenRev,
            setLogs: frozenRows,
          });

          // If a structural op replaced the plan while this response was in flight, drop stale response
          if (!current() || sessionRows !== bucket.rows) return false;
          confirmOperations(bucket, frozenSeq, frozenRows, saved);

          // Always advance confirmed server rev even if user typed newer edits while in flight (P0-3)
          bucket.workoutRev = saved.rev;
          bucket.state = { ...bucket.state, workout: saved };

          if (bucket.editSeq === frozenSeq) {
            bucket.acknowledgedSeq = frozenSeq;
            bucket.syncStatus = 'synced';
            bucket.syncError = '';
            clearCoachOffline(bucket.key);
            this.hooks.onBucketChange(bucket);
            return true;
          }
          // Newer local edits arrived while writing: persist updated base rev and loop once more
          persist(bucket);
        }
        return bucket.editSeq <= bucket.acknowledgedSeq;
      } catch (err) {
        if (!current() || sessionRows !== bucket.rows) return false;
        this.discardPending(bucket);
        if (err instanceof CoachApiError) {
          if (err.status === 401) {
            bucket.syncStatus = 'error';
            bucket.syncError = err.message;
            this.hooks.onBucketChange(bucket);
            this.hooks.onAuthInvalid();
            return false;
          }
          if (err.status === 409) {
            await this.handleConflict(bucket, err.message);
            return false;
          }
          if (err.network) {
            bucket.syncStatus = 'offline';
            bucket.syncError = err.message;
            this.hooks.onBucketChange(bucket);
            return false;
          }
          // 400 / 403 / 413 / other explicit server rejection: never label as offline
          bucket.syncStatus = 'error';
          bucket.syncError = err.message;
          this.hooks.onBucketChange(bucket);
          return false;
        }
        bucket.syncStatus = 'offline';
        bucket.syncError = errorText(err);
        this.hooks.onBucketChange(bucket);
        return false;
      } finally {
        bucket.writing = false;
        bucket.writePromise = null;
        if (this.valid(bucket)) this.hooks.onBucketChange(bucket);
      }
    })();

    bucket.writePromise = runner;
    return runner;
  }

  private async handleConflict(bucket: SessionBucket, message: string): Promise<void> {
    try {
      const remoteState = await coachRequest<DayState>(
        `day?student=${bucket.studentId}&day=${bucket.day}`,
      );
      if (!this.valid(bucket)) return;
      const remoteRows = buildInitialRows(remoteState);
      if (!remoteState.plan || !sameSession(bucket, remoteState) ||
          structure(bucket.state) !== structure(remoteState)) {
        bucket.conflict = {
          kind: 'plan_changed',
          message: '计划或重开记录已变化，请采用最新记录。',
          diffs: [],
          remoteState,
        };
      } else if (remoteState.feedback) {
        bucket.conflict = {
          kind: 'submitted',
          message: '该训练已被另一端结课，不可覆盖。',
          diffs: remoteState.plan?.id === bucket.planId
            ? differences(remoteState.plan.items, bucket.rows, remoteRows)
            : [],
          remoteState,
        };
      } else {
        bucket.conflict = {
          kind: 'same_plan',
          message: message || '云端训练进度已更新，请选择采用云端或保留本机。',
          diffs: differences(remoteState.plan.items, bucket.rows, remoteRows),
          remoteState,
        };
      }
      bucket.syncStatus = 'conflict';
      bucket.syncError = bucket.conflict.message;
    } catch (readErr) {
      if (!this.valid(bucket)) return;
      bucket.syncStatus = 'error';
      bucket.syncError = message + '（读取最新状态失败：' + errorText(readErr) + '）';
    }
    this.hooks.onBucketChange(bucket);
  }

  async resolveConflict(bucket: SessionBucket, choice: 'cloud' | 'local'): Promise<boolean> {
    if (!this.valid(bucket)) return false;
    const conflict = bucket.conflict;
    if (!conflict) return true;
    this.discardPending(bucket);
    const remote = conflict.remoteState;
    if (choice === 'cloud' || conflict.kind !== 'same_plan') {
      this.applyDay(bucket, remote);
      return true;
    }
    // Same plan only: rebase local rows onto latest server workout rev and flush
    bucket.conflict = null;
    bucket.workoutRev = remote.workout?.rev ?? 0;
    bucket.state = { ...bucket.state, workout: remote.workout };
    bucket.editSeq += 1;
    bucket.syncStatus = 'pending';
    bucket.syncError = '';
    persist(bucket);
    this.hooks.onBucketChange(bucket);
    return this.flush(bucket);
  }

  async runStructural<T>(
    bucket: SessionBucket,
    action: (freshBucket: SessionBucket) => Promise<T>,
  ): Promise<T> {
    if (bucket.structuralPending) {
      throw new Error('正在更新训练结构，请稍候');
    }
    if (!this.valid(bucket) || bucket.conflict) throw new Error('请先核对最新训练记录');
    bucket.structuralPending = true;
    bucket.structuralSeq++;
    try {
      this.hooks.onBucketChange(bucket);
      if (bucket.state.plan && !bucket.state.feedback && !await this.flush(bucket)) {
        throw new Error(bucket.syncError || '请先处理当前未同步修改');
      }
      if (!this.valid(bucket)) throw new Error('当前训练已切换');
      return await action(bucket);
    } finally {
      bucket.structuralPending = false;
      if (this.valid(bucket)) this.hooks.onBucketChange(bucket);
    }
  }

  applyDay(bucket: SessionBucket, state: DayState, preferred?: Position, operation?: string): void {
    if (!this.valid(bucket)) return;
    this.discardPending(bucket);
    if (bucket.debounceTimer) clearTimeout(bucket.debounceTimer);
    bucket.debounceTimer = null;
    bucket.restDeadline = 0;
    bucket.restPausedRemaining = 0;
    bucket.setTimerDeadline = 0;
    bucket.setTimerPos = null;
    bucket.structuralSeq++;
    bucket.submission = undefined;
    if (!sameSession(bucket, state)) bucket.operations = [];
    Object.assign(bucket, identity(state));
    if (operation) appendOperation(bucket, operation);
    bucket.state = state;
    bucket.planRev = state.plan?.rev ?? 0;
    bucket.workoutRev = state.workout?.rev ?? 0;
    bucket.rows = buildInitialRows(state);
    bucket.weightTexts = buildWeightTexts(bucket.rows);
    bucket.focus = defaultFocus(state, bucket.rows, preferred);
    bucket.editSeq = 0;
    bucket.acknowledgedSeq = 0;
    bucket.conflict = null;
    bucket.syncStatus = state.plan ? 'synced' : 'idle';
    bucket.syncError = '';
    clearCoachOffline(bucket.key);
    this.hooks.onBucketChange(bucket);
  }

  async refreshDay(bucket: SessionBucket): Promise<void> {
    if (!this.valid(bucket)) return;
    const current = this.guardSession(bucket);
    const state = await coachRequest<DayState>(`day?student=${bucket.studentId}&day=${bucket.day}`);
    if (current()) this.applyDay(bucket, state);
  }

  async applyCancelResult(
    bucket: SessionBucket,
    result: Pick<FloorCancelResponse, 'cancelled'>,
    operation?: string,
  ): Promise<void> {
    if (!this.valid(bucket) || !result.cancelled) return;
    bucket.floorView = 'focus';
    this.applyDay(bucket, { ...bucket.state, plan: null, workout: null, feedback: null }, undefined, operation);
    await this.refreshDay(bucket);
  }

  applyFloorResult(
    bucket: SessionBucket,
    result: FloorProgressResponse,
    jumpTo?: Position,
    operation?: string,
  ): void {
    if (!this.valid(bucket)) return;
    const nextState: DayState = {
      ...bucket.state,
      plan: result.plan,
      workout: result.workout,
      feedback: null,
      ...(result.previousPerformances ? { previousPerformances: result.previousPerformances } : {}),
      ...(result.latestE1rms ? { latestE1rms: result.latestE1rms } : {}),
    };
    const nextRows = cloneRows(result.workout.setLogs);
    this.discardPending(bucket);
    if (!sameSession(bucket, nextState)) bucket.operations = [];
    if (operation) appendOperation(bucket, operation);
    bucket.state = nextState;
    Object.assign(bucket, identity(nextState));
    bucket.submission = undefined;
    bucket.setTimerDeadline = 0;
    bucket.setTimerPos = null;
    bucket.planRev = result.plan.rev;
    bucket.workoutRev = result.workout.rev;
    bucket.rows = nextRows;
    bucket.weightTexts = buildWeightTexts(nextRows);
    bucket.editSeq = 0;
    bucket.acknowledgedSeq = 0;
    bucket.conflict = null;
    bucket.syncStatus = 'synced';
    bucket.syncError = '';
    bucket.focus = defaultFocus(nextState, nextRows, jumpTo ?? bucket.focus);
    clearCoachOffline(bucket.key);
    this.hooks.onBucketChange(bucket);
  }

  mergeRemotePoll(bucket: SessionBucket, latest: DayState, stamp: ReturnType<typeof readStamp>): boolean {
    const same = sameSession(bucket, latest) && structure(bucket.state) === structure(latest);
    if (!this.canMerge(bucket, stamp)) {
      if (this.valid(bucket) && stamp.key === bucket.key && stamp.structuralSeq === bucket.structuralSeq &&
          stamp.workoutRev === bucket.workoutRev && (!same || latest.feedback ||
            (latest.workout?.rev ?? 0) !== bucket.workoutRev || latest.plan?.rev !== bucket.state.plan?.rev)) {
        this.discardPending(bucket);
      }
      return false;
    }
    if (same && (latest.workout?.rev ?? 0) === bucket.workoutRev &&
        latest.plan?.rev === bucket.state.plan?.rev && !latest.feedback && !bucket.state.feedback) {
      return false;
    }
    this.applyDay(bucket, latest, same ? bucket.focus : undefined);
    return true;
  }

  flushAllDirty(): Promise<boolean[]> {
    const tasks: Array<Promise<boolean>> = [];
    for (const bucket of this.buckets.values()) {
      if (bucket.debounceTimer) {
        clearTimeout(bucket.debounceTimer);
        bucket.debounceTimer = null;
      }
      if (bucket.editSeq > bucket.acknowledgedSeq && !bucket.conflict && !bucket.structuralPending) {
        tasks.push(this.flush(bucket));
      }
    }
    return Promise.all(tasks);
  }

  invalidateStudent(studentId: number, days?: readonly string[]): void {
    const daySet = days ? new Set(days) : null;
    for (const [key, bucket] of this.buckets.entries()) {
      if (bucket.studentId !== studentId) continue;
      if (daySet && !daySet.has(bucket.day)) continue;
      this.discardPending(bucket);
      if (bucket.debounceTimer) clearTimeout(bucket.debounceTimer);
      bucket.operations = [];
      this.buckets.delete(key);
    }
  }

  clearAll(): void {
    for (const bucket of this.buckets.values()) {
      this.discardPending(bucket);
      bucket.operations = [];
      if (bucket.debounceTimer) clearTimeout(bucket.debounceTimer);
    }
    this.buckets.clear();
  }
}
