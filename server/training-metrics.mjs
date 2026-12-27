import { calculateEpley1RM, LB_TO_KG } from '../shared/strength-calc.ts';
import { MACRO_MUSCLE_GROUPS, muscleGroupFor } from '../shared/muscle-groups.ts';
import catalog from './catalog.json' with { type: 'json' };
import { check } from './auth.mjs';
import { decodeJson } from './profile-pain.mjs';
import { canonicalItems } from './aliases.mjs';

export function shift(day, days) {
  const date = new Date(day);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function checkDay(day) {
  check(
    typeof day === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(day) &&
      new Date(day).toJSON()?.slice(0, 10) === day,
    '日期无效',
  );
}

const metrics = {
  e1rm: ['kg', 'e1rmKg'],
  max_weight: ['kg', 'weightKg'],
  max_reps: ['次', 'reps'],
  max_duration: ['秒', 'seconds'],
};

export function plannedSetsForItem(kind, item) {
  return kind === 'adhoc' || item.adHoc ? 0 : item.plannedSets ?? item.sets;
}

export function completedTargetSetsForItem(kind, item, row) {
  const planned = plannedSetsForItem(kind, item);
  return row.slice(0, planned).filter(Boolean).length;
}

export function plannedSetsFor(kind, items) {
  return items.reduce((sum, item) => sum + plannedSetsForItem(kind, item), 0);
}

export function completedTargetSetsFor(kind, items, sets) {
  if (!sets) return 0;
  return items.reduce((sum, item, index) => sum + completedTargetSetsForItem(kind, item, sets[index]), 0);
}

export function sessionBests(items, logs, sets, { measuredOnly = false } = {}) {
  const bests = new Map();
  function update(item, kind, value, reps = null) {
    const exercise = item.name;
    if (!(value > 0)) return;
    const key = JSON.stringify([exercise, kind]);
    const [unit, metric] = metrics[kind];
    const previous = bests.get(key);
    if (!previous || value > previous.value ||
        (measuredOnly && value === previous.value && reps > previous.reps)) {
      const record = { exercise, rawName: item.rawName ?? exercise, kind, value, unit, metric };
      if (measuredOnly) record.reps = reps;
      bests.set(key, record);
    }
  }
  items.forEach((item, i) => {
    const row = logs?.[i] ?? (sets?.[i] ?? []).map((done) => ({ done }));
    for (const [index, entry] of row.entries()) {
      if (!entry.done) continue;
      // Legacy PRs use the prescription as fallback. New reports require actual results.
      const extra = item.adHoc || (item.plannedSets != null && index >= item.plannedSets);
      const reps = entry.reps ?? (measuredOnly || extra ? null : item.setTargets?.[index]?.qty ?? item.qty);
      if (item.unit === '秒') {
        update(item, 'max_duration', reps);
      } else if (entry.weight > 0) {
        if (item.unit !== '次' || (!(entry.reps > 0) && !(item.adHoc && entry.reps == null))) continue;
        const kg = entry.weight * (entry.unit === 'lb' ? LB_TO_KG : 1);
        update(item, 'e1rm', calculateEpley1RM(kg, entry.reps), reps);
        update(item, 'max_weight', Number(kg.toFixed(2)), reps);
      } else {
        update(item, 'max_reps', reps);
      }
    }
  });
  for (const record of bests.values()) {
    if (record.kind === 'max_weight') bests.delete(JSON.stringify([record.exercise, 'max_reps']));
  }
  return bests;
}

export function decodeSession(row, aliases) {
  return {
    ...row,
    items: canonicalItems(decodeJson(row.items), aliases),
    logs: decodeJson(row.set_logs) ?? [],
    sets: decodeJson(row.sets),
  };
}

const builtinMuscles = new Map(catalog.map(item => [item.name, item.muscles]));

function emptyTotals() {
  return { sets: 0, prevSets: 0, volumeKg: 0, prevVolumeKg: 0, durationSec: 0, prevDurationSec: 0 };
}

function compareTotals(totals) {
  const volumeKg = Number(totals.volumeKg.toFixed(1));
  const prevVolumeKg = Number(totals.prevVolumeKg.toFixed(1));
  return {
    ...totals,
    volumeKg,
    prevVolumeKg,
    setsDelta: totals.sets - totals.prevSets,
    volumeDeltaPct: prevVolumeKg ? Math.round((volumeKg / prevVolumeKg - 1) * 1000) / 10 : null,
    durationDeltaSec: totals.durationSec - totals.prevDurationSec,
  };
}

export function timedSeconds(item, logs) {
  if (item.unit !== '秒') return 0;
  return logs.reduce((total, entry) => total + (entry.done ? entry.reps ?? 0 : 0), 0);
}

export function accumulateMuscles(totals, { items, sets, logs }, metrics, previous) {
  items.forEach((item, index) => {
    const done = sets[index].filter(Boolean).length;
    if (!done) return;
    const key = JSON.stringify([item.name, item.unit]);
    const exercise = totals.get(key) ?? { ...emptyTotals(), name: item.name, unit: item.unit, rawNames: new Set() };
    exercise.rawNames.add(item.rawName ?? item.name);
    exercise[previous ? 'prevSets' : 'sets'] += done;
    exercise[previous ? 'prevVolumeKg' : 'volumeKg'] += metrics.exercises[index].volumeKg;
    exercise[previous ? 'prevDurationSec' : 'durationSec'] += timedSeconds(item, logs[index] ?? []);
    totals.set(key, exercise);
  });
}

export async function compareMuscles(db, gymId, totals) {
  const customRows = await db.all('SELECT name,muscles FROM custom_exercises WHERE gym_id=?', gymId);
  const custom = new Map(customRows.map(row => [row.name, decodeJson(row.muscles)]));
  const groups = new Map(MACRO_MUSCLE_GROUPS.map(group => [group, []]));
  for (const { name, unit, rawNames, ...stats } of totals.values()) {
    const group = muscleGroupFor(name, custom.get(name) ?? builtinMuscles.get(name));
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push({ name, unit, rawNames: [...rawNames], ...compareTotals(stats) });
  }
  return Array.from(groups, ([group, exercises]) => {
    const total = emptyTotals();
    for (const exercise of exercises) {
      for (const key of Object.keys(total)) total[key] += exercise[key];
    }
    return { group, ...compareTotals(total), exercises };
  });
}
