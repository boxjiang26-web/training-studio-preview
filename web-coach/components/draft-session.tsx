import React, { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { DayState, ExerciseItem, WorkoutProgress } from '../../shared/types';

export interface Draft {
  days: ExerciseItem[][];
  rev: number;
  published?: number;
  state?: DayState;
}

interface DraftOptions {
  key: string;
  load: () => Promise<Draft>;
  save: (draft: Draft) => Promise<Draft>;
  changed?: () => void;
}

interface Snapshot {
  draft?: Draft;
  dirty: boolean;
  saving: boolean;
  busy: boolean;
  error: string;
  message: string;
}

// Symbols survive immutable item edits and reordering, but never enter API payloads.
const rowKey = Symbol('draft row');
let sequence = 0;
type Row = ExerciseItem & { [rowKey]?: number };

export function identify(item: ExerciseItem): Row {
  return { ...item, [rowKey]: ++sequence };
}

export function keyOf(item: Row): number {
  return item[rowKey];
}

function reconcile(sent: Draft, current: Draft, saved: Draft): Draft {
  const assigned = new Map<number, string>();
  sent.days.forEach((items, day) => {
    items.forEach((item, index) => {
      const id = saved.days[day][index].id;
      if (id) assigned.set(keyOf(item), id);
    });
  });
  return {
    ...saved,
    state: current.state ? { ...current.state, draft: saved.state.draft } : undefined,
    days: current.days.map((items) => items.map((item) => {
      const id = assigned.get(keyOf(item));
      return id ? { ...item, id } : item;
    })),
  };
}

// Keep an outstanding write reachable when the keyed day editor unmounts.
// Going back to that date reattaches to the same revision chain, even after a failure.
const pending = new Map<string, DraftSession>();

// Include days that just unmounted and are still draining their debounced drafts.
export async function flushPendingDrafts(): Promise<boolean> {
  const sessions = [...pending.values()];
  if (sessions.some((session) => session.read().busy)) return false;
  const results = await Promise.all(sessions.map((session) => session.flush()));
  return results.every(Boolean) && !pending.size;
}

function warnBeforeExit(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = true;
}

export class DraftSession {
  private snapshot: Snapshot = { dirty: false, saving: false, busy: false, error: '', message: '' };
  private listeners = new Set<() => void>();
  private timer?: number;
  private writing?: Promise<boolean>;
  private refreshVersion = 0;
  private options: DraftOptions;

  constructor(options: DraftOptions) {
    this.options = options;
  }

  read = () => this.snapshot;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private update(patch: Partial<Snapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    const { dirty, busy, draft } = this.snapshot;
    const { key } = this.options;
    if (dirty || (busy && draft)) pending.set(key, this);
    else if (pending.get(key) === this) pending.delete(key);

    if (pending.size) window.addEventListener('beforeunload', warnBeforeExit);
    else window.removeEventListener('beforeunload', warnBeforeExit);
    this.listeners.forEach((listener) => listener());
  }

  install(draft: Draft, message = '') {
    this.refreshVersion++;
    this.update({
      draft: { ...draft, days: draft.days.map((items) => items.map(identify)) },
      dirty: false,
      error: '',
      message,
    });
  }

  async reload() {
    if (this.snapshot.busy || this.writing) return;
    if (this.snapshot.dirty && !confirm('放弃本地未保存的修改，载入服务器最新版本？')) return;
    window.clearTimeout(this.timer);
    this.update({ busy: true });
    try {
      const version = ++this.refreshVersion;
      const draft = await this.options.load();
      if (version === this.refreshVersion) this.install(draft);
    } catch (error) {
      this.update({ error: (error as Error).message });
    } finally {
      this.update({ busy: false });
    }
  }

  acceptWorkout(workout: WorkoutProgress) {
    const { draft } = this.snapshot;
    this.refreshVersion++;
    this.update({ draft: { ...draft, state: { ...draft.state, workout } } });
  }

  edit(days: ExerciseItem[][]) {
    this.update({
      draft: { ...this.snapshot.draft, days },
      dirty: true,
      error: '',
      message: '',
    });
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      void this.flush();
    }, 550);
  }

  private async drain(): Promise<boolean> {
    this.update({ saving: true, error: '' });
    try {
      while (this.snapshot.dirty) {
        const sent = this.snapshot.draft;
        const saved = await this.options.save(sent);
        const current = this.snapshot.draft;
        const dirty = sent.days !== current.days;
        this.update({
          draft: reconcile(sent, current, saved),
          dirty,
          message: dirty ? '' : '草稿已自动保存',
        });
        this.options.changed?.();
      }
      return true;
    } catch (error) {
      this.update({ error: (error as Error).message });
      if (!this.listeners.size) {
        window.alert('刚才的草稿未能保存，请返回原日期重试。' + (error as Error).message);
      }
      return false;
    } finally {
      this.update({ saving: false });
    }
  }

  flush(): Promise<boolean> {
    window.clearTimeout(this.timer);
    if (this.writing) return this.writing;
    if (!this.snapshot.dirty) return Promise.resolve(true);
    this.writing = this.drain().finally(() => {
      this.writing = undefined;
    });
    return this.writing;
  }

  async run(action: (draft: Draft) => Promise<void>) {
    if (this.snapshot.busy) return;
    this.update({ busy: true, message: '' });
    try {
      if (await this.flush()) {
        this.update({ error: '' });
        await action(this.snapshot.draft);
      }
    } catch (error) {
      this.update({ error: (error as Error).message });
    } finally {
      this.update({ busy: false });
    }
  }
}

export function useDraftSession(options: DraftOptions) {
  const session = useMemo(
    () => options.key ? pending.get(options.key) ?? new DraftSession(options) : null,
    [options.key],
  );
  useEffect(() => {
    if (!session) return;
    if (!session.read().draft) void session.reload();
    function flushOnHide() {
      if (document.hidden) void session.flush();
    }
    document.addEventListener('visibilitychange', flushOnHide);
    return () => {
      document.removeEventListener('visibilitychange', flushOnHide);
      if (!session.read().busy) void session.flush();
    };
  }, [session]);
  return session;
}

export function DraftStatus({ session, targetLabel }: { session: DraftSession; targetLabel?: string }) {
  const { dirty, saving, error, message } = useSyncExternalStore(session.subscribe, session.read);
  if (error) {
    return (
      <div role="alert" className="draft-error">
        <span>{dirty && '草稿未保存 · '}{error}</span>
        <div className="inline-actions">
          {dirty && (
            <button type="button" onClick={() => void session.flush()}>
              {targetLabel ? `重试保存「${targetLabel}」` : '重试保存'}
            </button>
          )}
          <button type="button" className="alt" onClick={() => void session.reload()}>载入最新版本</button>
        </div>
      </div>
    );
  }
  return <span role="status" className="draft-status">{saving ? '正在保存…' : dirty ? '等待自动保存…' : message}</span>;
}
