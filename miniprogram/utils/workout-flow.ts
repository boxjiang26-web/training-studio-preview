import { computeSessionMetrics, formatPrescriptionTags } from './strength-calc';
import type { ExerciseItem, SetLogEntry } from './types';

export type Position = { exercise: number; set: number };
export type WorkoutView = 'home' | 'focus' | 'directory' | 'review';

interface Turn extends Position {
  start: number;
  end: number;
}

function grouped(item: ExerciseItem): boolean {
  return Boolean(item.groupId && (item.method === 'superset' || item.method === 'compound'));
}

export function isExtraSet(item: ExerciseItem, set: number): boolean {
  return Boolean(!item.adHoc && item.plannedSets != null && set >= item.plannedSets);
}

// Only adjacent members participate. A shorter exercise drops out of later rounds.
function sequence(items: ExerciseItem[]): Turn[] {
  const turns: Turn[] = [];
  for (let start = 0; start < items.length;) {
    const first = items[start];
    let end = start + 1;
    if (grouped(first)) {
      while (end < items.length && items[end].groupId === first.groupId &&
        items[end].method === first.method) {
        end++;
      }
    }
    const rounds = Math.max(...items.slice(start, end).map(item => item.sets));
    for (let set = 0; set < rounds; set++) {
      for (let exercise = start; exercise < end; exercise++) {
        if (items[exercise].sets > set) turns.push({ exercise, set, start, end });
      }
    }
    start = end;
  }
  return turns;
}

function same(a: Position, b: Position): boolean {
  return a.exercise === b.exercise && a.set === b.set;
}

export function clampPosition(items: ExerciseItem[], logs: SetLogEntry[][], position: Position): Position {
  if (!items.length || !logs.length) return { exercise: 0, set: 0 };
  const exercise = Math.max(0, Math.min(items.length - 1, position.exercise));
  const row = logs[exercise] ?? [];
  const set = row.length ? Math.max(0, Math.min(row.length - 1, position.set)) : 0;
  return { exercise, set };
}

export function nextTurn(items: ExerciseItem[], logs: SetLogEntry[][], after?: Position): Position | null {
  const turns = sequence(items);
  if (!turns.length) return null;
  const found = after ? turns.findIndex(turn => same(turn, after)) : -1;
  const start = found >= 0 ? found + 1 : 0;
  for (let index = 0; index < turns.length; index++) {
    const { exercise, set } = turns[(start + index) % turns.length];
    if (logs[exercise]?.[set] && !logs[exercise][set].done) return { exercise, set };
  }
  return null;
}

export function restAfter(items: ExerciseItem[], logs: SetLogEntry[][], position: Position): number {
  const turn = sequence(items).find(candidate => same(candidate, position));
  if (!turn) return 0;
  const { exercise, set, start, end } = turn;
  const item = items[exercise];
  if (item.method === 'drop' && (logs[exercise] ?? []).some(entry => !entry.done)) return 0;
  if (grouped(item)) {
    let rest = items[start].restSec ?? 0;
    for (let member = start; member < end; member++) {
      const entry = logs[member]?.[set];
      if (!entry) continue;
      if (!entry.done) return 0;
      rest = items[member].restSec ?? rest;
    }
    return rest;
  }
  return item.restSec ?? 0;
}

function targetText(item: ExerciseItem, set: number): string {
  if (item.adHoc) return '临场记录 · 无预设目标';
  if (isExtraSet(item, set)) return '现场加练 · 无预设目标';
  const target = item.setTargets?.[set] ?? item;
  const bodyweight = item.loadUnit === '自重' || (!item.loadUnit && target.load == null);
  const load = bodyweight ? '自重' :
    target.load == null ? '' : target.load + ' ' + (item.loadUnit || 'kg');
  const effort = target.targetRpe == null ? '' : '目标 RPE ' + target.targetRpe;
  return [load, target.qty + ' ' + item.unit, effort].filter(Boolean).join(' · ');
}

function roundLabel(item: ExerciseItem, set: number): string {
  return '第 ' + (set + 1) + (grouped(item) ? ' 轮' : ' 组');
}

export function workoutSummary(items: ExerciseItem[], logs: SetLogEntry[][]) {
  const entries = logs.flat();
  const completed = entries.filter(entry => entry.done).length;
  const directory = items.map((item, exercise) => {
    const row = logs[exercise] ?? [];
    const pending = row.findIndex(entry => !entry.done);
    const tags = formatPrescriptionTags({
      ...item,
      load: null,
      targetRpe: null,
      restSec: grouped(item) || item.method === 'drop' ? null : item.restSec,
    });
    if (item.adHoc) tags.unshift('临场');
    if (item.method === 'drop') tags.push('连续完成');
    if (grouped(item)) tags.push('每轮后休息');
    return {
      count: row.filter(entry => entry.done).length,
      resume: Math.max(0, pending),
      tags,
      sets: row.map((entry, set) => ({
        done: entry.done,
        target: targetText(item, set),
        label: roundLabel(item, set),
        warmup: Boolean(!isExtraSet(item, set) && item.setTargets?.[set]?.warmup),
        extra: isExtraSet(item, set),
      })),
    };
  });
  return {
    metrics: computeSessionMetrics(items, logs),
    completed,
    planned: entries.length,
    percent: entries.length ? Math.round(completed / entries.length * 100) : 0,
    directory,
  };
}

export function focusDetails(items: ExerciseItem[], logs: SetLogEntry[][], position: Position) {
  const safe = clampPosition(items, logs, position);
  const { exercise, set } = safe;
  const next = nextTurn(items, logs, safe);
  return {
    exercise,
    set,
    entry: logs[exercise]?.[set] ?? null,
    nextLabel: next && !same(next, safe)
      ? items[next.exercise].name + ' · ' + roundLabel(items[next.exercise], next.set)
      : '',
  };
}

export function differences(items: ExerciseItem[], local: SetLogEntry[][], cloud: SetLogEntry[][]): string[] {
  if (local.length !== items.length || cloud.length !== items.length) return [];
  function describe(entry: SetLogEntry | undefined, unit: string): string {
    if (!entry) return '—';
    const load = entry.weight == null ? '' : entry.weight + entry.unit + ' × ';
    return (entry.done ? '✓ ' : '未完成 ') + load + (entry.reps ?? '—') + unit;
  }
  const changes: string[] = [];
  items.forEach((item, index) => {
    const localRow = local[index] ?? [];
    const cloudRow = cloud[index] ?? [];
    const count = Math.min(localRow.length, cloudRow.length);
    for (let set = 0; set < count; set++) {
      const here = describe(localRow[set], item.unit);
      const there = describe(cloudRow[set], item.unit);
      if (here !== there) {
        changes.push(item.name + ' ' + roundLabel(item, set) + ' · 本机 ' + here + ' / 云端 ' + there);
      }
    }
  });
  return changes;
}
