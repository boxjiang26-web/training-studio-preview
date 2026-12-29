import type { ExerciseItem, ExerciseUnit, LoadUnit, SessionMetrics, SetLogEntry, SetLogUnit, WeeklyRing } from './types';

export const LB_TO_KG = 0.45359237;

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function calculateEpley1RM(weightKg: number, reps: number): number | null {
  if (!(weightKg > 0) || !Number.isInteger(reps) || reps < 1 || reps > 12) {
    return null;
  }
  if (reps === 1) {
    return round1(weightKg);
  }
  return round1(weightKg * (1 + reps / 30));
}

const fullBodyweightNames = new Set([
  '正握引体向上', '反握引体向上', '窄握引体向上', '宽握引体向上', '对握引体向上',
  '负重引体向上', '双杠宽距臂屈伸', '双杠窄距臂屈伸', '双力臂',
]);

export function isFullBodyweightExercise(name: string): boolean {
  return fullBodyweightNames.has(name) || (
    /引体向上|双杠臂屈伸|双力臂/.test(name) &&
    !/辅助|器械|坐姿|绳索|龙门架|弹力带|肩胛/.test(name)
  );
}

export function resolveDefaultBodyweightLoad(name: string, bodyWeightKg?: number | null): number | null {
  return bodyWeightKg != null && Number.isFinite(bodyWeightKg) && bodyWeightKg > 0 && isFullBodyweightExercise(name)
    ? round1(bodyWeightKg)
    : null;
}

export interface InitialLoadOptions {
  bodyWeightKg?: number | null;
  latestE1rms?: Record<string, number>;
}

export function hasFloorOverlay(items: readonly ExerciseItem[]): boolean {
  return items.some(item => item.adHoc || item.plannedSets != null);
}

// A saved revision can contain only a cancelled tap. Keep the revision for
// concurrent writes, but do not treat untouched targets as performed sets.
export function startedExerciseRows(
  items: ExerciseItem[],
  logs: SetLogEntry[][],
  options?: InitialLoadOptions,
): boolean[] {
  const initial = createInitialSetLogs(items);
  const suggested = options && createInitialSetLogs(items, null, null, options);
  return logs.map((row, index) => row.some((entry, set) => {
    const item = items[index];
    if (item.adHoc) {
      return entry.done || entry.rpe != null || entry.weight != null || entry.reps != null;
    }
    if (set >= (item.plannedSets ?? item.sets)) {
      return entry.done || entry.rpe != null;
    }
    const target = initial[index]?.[set];
    const suggestion = suggested?.[index]?.[set];
    const defaultLoad = target && entry.weight === target.weight && entry.unit === target.unit;
    const suggestedLoad = suggestion && entry.weight === suggestion.weight && entry.unit === suggestion.unit;
    return !target || entry.done || entry.rpe != null || entry.reps !== target.reps ||
      (!defaultLoad && !suggestedLoad);
  }));
}

export function createInitialSetLogs(
  items: ExerciseItem[],
  existing?: SetLogEntry[][] | null,
  fallbackSets?: boolean[][] | null,
  options?: InitialLoadOptions,
): SetLogEntry[][] {
  return items.map((item, itemIndex) => {
    const existingRow = existing?.[itemIndex];
    const fallbackRow = fallbackSets?.[itemIndex];
    const defaultUnit: SetLogUnit = item.loadUnit === 'lb' ? 'lb' : 'kg';
    const weighted = item.loadUnit !== '自重' && item.loadUnit !== '%1RM';

    return Array.from({ length: item.sets }, (_, setIndex) => {
      const saved = existingRow?.[setIndex];
      if (saved) {
        return {
          done: Boolean(saved.done),
          weight: saved.weight ?? null,
          unit: saved.unit === 'lb' ? 'lb' : 'kg',
          reps: saved.reps ?? null,
          rpe: saved.rpe ?? null,
          ...(saved.prefilled ? { prefilled: true } : {}),
          ...(saved.userEdited ? { userEdited: true } : {}),
        };
      }
      // Older feedback stored only check marks. Never count plan targets as actuals.
      if (fallbackRow) {
        return {
          done: Boolean(fallbackRow[setIndex]),
          weight: null,
          unit: defaultUnit,
          reps: null,
          rpe: null,
        };
      }
      const target = item.setTargets?.[setIndex];
      const load = target?.load === undefined ? item.load : target.load;
      let weight = weighted ? load ?? null : null;
      if (item.loadUnit === '%1RM' && load != null) {
        const latest = options?.latestE1rms?.[item.name];
        if (latest != null) weight = calculateSuggestedLoadFrom1RM(latest, load);
      }
      const bodyWeight = weight == null ? resolveDefaultBodyweightLoad(item.name, options?.bodyWeightKg) : null;
      return {
        done: false,
        weight: weight ?? bodyWeight,
        unit: bodyWeight != null ? 'kg' : defaultUnit,
        reps: target?.qty ?? item.qty,
        rpe: null,
      };
    });
  });
}

export function computeSessionMetrics(items: ExerciseItem[], setLogs: SetLogEntry[][]): SessionMetrics {
  let totalRawKg = 0;

  const exercises = items.map((item, itemIndex) => {
    const row = setLogs[itemIndex];
    if (!Array.isArray(row) || item.unit !== '次') {
      return { volumeKg: 0, bestE1rmKg: null };
    }

    let exerciseRawKg = 0;
    let bestE1rmKg: number | null = null;

    for (const entry of row) {
      if (!entry.done) continue;
      if (!(entry.weight && entry.weight > 0) || !(entry.reps && entry.reps > 0)) continue;
      const weightKg = entry.unit === 'lb' ? entry.weight * LB_TO_KG : entry.weight;
      exerciseRawKg += weightKg * entry.reps;
      const e1rm = calculateEpley1RM(weightKg, entry.reps);
      if (e1rm !== null && (bestE1rmKg === null || e1rm > bestE1rmKg)) {
        bestE1rmKg = e1rm;
      }
    }

    totalRawKg += exerciseRawKg;
    return {
      volumeKg: round1(exerciseRawKg),
      bestE1rmKg,
    };
  });

  return {
    totalVolumeKg: round1(totalRawKg),
    exercises,
  };
}

export function formatPrescriptionTags(item: ExerciseItem): string[] {
  const tags: string[] = [];
  const methods = {
    normal: '普通组',
    superset: '超级组',
    compound: '复合组',
    progression: '递进组',
    drop: '递减组',
  };
  if (item.method && item.method !== 'normal') tags.push(methods[item.method]);
  if (item.setTargets?.length) {
    tags.push('逐组目标');
  } else if (item.load != null && item.loadUnit && item.loadUnit !== '自重') {
    tags.push(item.loadUnit === '%1RM' ? `${item.load}% 1RM` : `${item.load} ${item.loadUnit}`);
  } else if (item.loadUnit === '自重') {
    tags.push('自重');
  }
  if (!item.setTargets && item.targetRpe != null) tags.push(`目标 RPE ${item.targetRpe}`);
  if (item.restSec != null) tags.push(`间歇 ${item.restSec} 秒`);
  if (item.tempo) tags.push(`节奏 ${item.tempo}`);
  return tags;
}

export function calculateSuggestedLoadFrom1RM(
  e1rmKg: number,
  pct1RM: number,
  stepKg = 2.5
): number | null {
  if (![e1rmKg, pct1RM, stepKg].every(value => Number.isFinite(value) && value > 0)) {
    return null;
  }
  const steps = Math.round((e1rmKg * pct1RM / 100) / stepKg);
  return Number((steps * stepKg).toPrecision(12));
}

export function getIsoWeekBounds(day: string): { weekStart: string; weekEnd: string } {
  const date = new Date(day + 'T00:00:00Z');
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day) {
    throw new RangeError('日期无效');
  }
  date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
  const weekStart = date.toISOString().slice(0, 10);
  date.setUTCDate(date.getUTCDate() + 6);
  return { weekStart, weekEnd: date.toISOString().slice(0, 10) };
}

export function computeWeeklyRing(
  completedSessions: number,
  weeklyGoal: number,
  completedSets: number,
  plannedSets: number
): WeeklyRing {
  return {
    completedSessions,
    weeklyGoal,
    completedSets,
    plannedSets,
    sessionRatio: weeklyGoal > 0 ? completedSessions / weeklyGoal : 0,
    setRatio: plannedSets > 0 ? completedSets / plannedSets : 0
  };
}

const cardioMachine = /跑步机|椭圆机|登阶机|动感单车|固定自行车|划船机|风阻单车|登山机/;
const strengthMachine = /倒蹬机|坐姿臂屈伸机|哈克机|腿举机|腿屈伸机|腿弯举机|史密斯机|下拉机|推胸机|肩推机|蝴蝶机/;

export function inferExerciseUnit(name: string): ExerciseUnit {
  if (strengthMachine.test(name)) return '次';
  return cardioMachine.test(name) || /支撑(?!划船)|静态|等长|悬挂|挂杠|拉伸|放松|慢跑|跑步|骑行|行走|跳绳|爬行|熊爬|静蹲|保持/.test(name) ? '秒' : '次';
}

export function inferLoadUnit(name: string, equipment: string | readonly string[] = []): Exclude<LoadUnit, '%1RM'> {
  const description = name + ' ' + (typeof equipment === 'string' ? equipment : equipment.join(' '));
  if (cardioMachine.test(description)) return '自重';
  if (strengthMachine.test(description)) return 'kg';
  if (/杠铃|哑铃|壶铃|绳索|龙门架|器械|配重|负重|史密斯|拉力器|地雷杠|杠片|药球|铅球|雪橇|EZ杠/i.test(description)) return 'kg';
  if (isFullBodyweightExercise(name) || /徒手|自重|俯卧撑|平板支撑|拉伸|放松|卷腹|跳箱|跳深|波比|开合跳|靠墙/.test(description) || inferExerciseUnit(name) === '秒') return '自重';
  return 'kg';
}

export function cleanupBrokenGroups<T extends ExerciseItem>(items: T[]): T[] {
  const result = [...items];
  const reserved = new Set(items.map(item => item.groupId).filter(Boolean));
  const used = new Set<string>();
  for (let start = 0; start < items.length;) {
    const groupId = items[start].groupId;
    const method = items[start].method;
    if (!groupId) {
      start++;
      continue;
    }
    let end = start + 1;
    while (end < items.length && items[end].groupId === groupId && items[end].method === method) end++;
    if (end - start === 1 || (method !== 'superset' && method !== 'compound')) {
      for (let index = start; index < end; index++) {
        const item = { ...items[index], method: 'normal' as const };
        delete item.groupId;
        result[index] = item;
      }
    } else {
      let nextId = groupId;
      if (used.has(groupId)) {
        let suffix = start;
        do {
          nextId = groupId.slice(0, 80) + '-split-' + suffix++;
        } while (reserved.has(nextId));
        reserved.add(nextId);
      }
      used.add(nextId);
      if (nextId !== groupId) {
        for (let index = start; index < end; index++) result[index] = { ...items[index], groupId: nextId };
      }
    }
    start = end;
  }
  return result;
}

export function moveExerciseBlock<T extends ExerciseItem>(items: T[], index: number, delta: number): T[] {
  if (!items[index] || !delta) return items;
  const groupId = items[index].groupId;
  let start = index;
  let end = index + 1;
  if (groupId) {
    while (start > 0 && items[start - 1].groupId === groupId) start--;
    while (end < items.length && items[end].groupId === groupId) end++;
  }
  const neighbor = delta < 0 ? start - 1 : end;
  if (!items[neighbor]) return items;
  const other = items[neighbor].groupId;
  let boundary = neighbor;
  if (delta < 0) {
    while (other && boundary > 0 && items[boundary - 1].groupId === other) boundary--;
    return [...items.slice(0, boundary), ...items.slice(start, end), ...items.slice(boundary, start), ...items.slice(end)];
  }
  while (other && boundary + 1 < items.length && items[boundary + 1].groupId === other) boundary++;
  return [...items.slice(0, start), ...items.slice(end, boundary + 1), ...items.slice(start, end), ...items.slice(boundary + 1)];
}
