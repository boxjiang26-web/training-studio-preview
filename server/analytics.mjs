import {
  calculateEpley1RM,
  computeWeeklyRing,
  computeSessionMetrics,
  getIsoWeekBounds,
  LB_TO_KG,
} from '../shared/strength-calc.ts';
import { MACRO_MUSCLE_GROUPS, muscleGroupFor } from '../shared/muscle-groups.ts';
import catalog from './catalog.json' with { type: 'json' };
import { check } from './auth.mjs';
import { decodeJson, isPainAlert } from './profile-pain.mjs';
import { isLowReadiness } from './readiness.mjs';
import { studentScope } from './scope.mjs';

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

function periodStart(day, range) {
  if (range === 'week') return getIsoWeekBounds(day).weekStart;
  const months = { month: 1, quarter: 3, year: 12 }[range];
  check(Number.isInteger(months), '统计周期无效');
  const date = new Date(day);
  date.setUTCMonth(Math.floor(date.getUTCMonth() / months) * months, 1);
  return date.toISOString().slice(0, 10);
}

const metrics = {
  e1rm: ['kg', 'e1rmKg'],
  max_weight: ['kg', 'weightKg'],
  max_reps: ['次', 'reps'],
  max_duration: ['秒', 'seconds'],
};

function sessionBests(items, logs, sets) {
  const bests = new Map();
  function update(exercise, kind, value) {
    if (!(value > 0)) return;
    const key = JSON.stringify([exercise, kind]);
    const [unit, metric] = metrics[kind];
    if (value > (bests.get(key)?.value ?? 0)) {
      bests.set(key, { exercise, kind, value, unit, metric });
    }
  }
  items.forEach((item, i) => {
    const row = logs?.[i] ?? (sets?.[i] ?? []).map((done) => ({ done }));
    for (const [index, entry] of row.entries()) {
      if (!entry.done) continue;
      if (item.unit === '秒') {
        update(item.name, 'max_duration', entry.reps ?? item.setTargets?.[index]?.qty ?? item.qty);
      } else if (entry.weight > 0) {
        if (item.unit !== '次' || !(entry.reps > 0)) continue;
        const kg = entry.weight * (entry.unit === 'lb' ? LB_TO_KG : 1);
        update(item.name, 'e1rm', calculateEpley1RM(kg, entry.reps));
        update(item.name, 'max_weight', Number(kg.toFixed(2)));
      } else {
        const reps = entry.reps ?? item.setTargets?.[index]?.qty ?? item.qty;
        update(item.name, 'max_reps', reps);
      }
    }
  });
  for (const record of bests.values()) {
    if (record.kind === 'max_weight') bests.delete(JSON.stringify([record.exercise, 'max_reps']));
  }
  return bests;
}

function recordChanges(records, bests, day) {
  const changes = [];
  for (const [key, best] of bests) {
    const previous = records.get(key)?.value ?? null;
    if (previous !== null && previous >= best.value) continue;
    const delta = previous === null ? null : Number((best.value - previous).toFixed(2));
    const record = { ...best, day, previous, delta };
    records.set(key, record);
    changes.push(record);
  }
  return changes;
}

function decodeSession(row) {
  return {
    ...row,
    items: decodeJson(row.items),
    logs: decodeJson(row.set_logs) ?? [],
    sets: decodeJson(row.sets),
  };
}

export async function detectSessionPrs(db, studentId, currentPlanId, currentDay, items, setLogs, sets) {
  const history = await db.all(
    `SELECT p.day,p.items,f.set_logs,f.sets FROM plans p JOIN feedback f ON f.plan=p.id
     WHERE p.owner=? AND p.id<>? AND p.day<=? ORDER BY p.day,p.id`,
    studentId,
    currentPlanId,
    currentDay,
  );
  const records = new Map();
  for (const row of history) {
    const previous = decodeSession(row);
    recordChanges(records, sessionBests(previous.items, previous.logs, previous.sets), row.day);
  }
  return recordChanges(records, sessionBests(items, setLogs, sets), currentDay).map(
    ({ exercise, kind, value, previous, delta, unit }) => ({ exercise, kind, value, previous, delta, unit }),
  );
}

function summarizeSets(sets, unit) {
  const first = sets[0];
  const reps = sets.map(entry => entry.reps).join('/');
  if (sets.every(entry => !entry.weight)) return reps + unit;
  if (sets.every(entry => entry.weight === first.weight && entry.unit === first.unit)) {
    return first.weight + first.unit + ' × ' + reps + (unit === '秒' ? unit : '');
  }
  return sets.map(entry => {
    const weight = entry.weight ? entry.weight + entry.unit + ' × ' : '';
    return weight + entry.reps + unit;
  }).join(' / ');
}

// Callers resolve the student through the current membership before loading history.
export async function trainingHistoryFor(db, studentId, beforeDay, filterNames) {
  const names = filterNames && new Set(filterNames);
  const performances = new Map();
  const latest = new Map();
  if (!names || names.size) {
    const rows = await db.all(
      `SELECT p.day,p.items,f.set_logs FROM plans p JOIN feedback f ON f.plan=p.id
       WHERE p.owner=? AND p.day<? AND f.set_logs IS NOT NULL ORDER BY p.day DESC,p.id DESC`,
      studentId, beforeDay,
    );
    for (const row of rows) {
      const items = decodeJson(row.items);
      const logs = decodeJson(row.set_logs);
      const daily = new Map();
      items.forEach(({ name, unit }, index) => {
        if (names && !names.has(name)) return;
        const completed = (logs[index] ?? []).filter(entry => entry.done && entry.reps > 0);
        if (!completed.length) return;
        if (!performances.has(name)) {
          const sets = daily.get(name)?.sets ?? [];
          sets.push(...completed);
          daily.set(name, { sets, unit });
        }
      });
      for (const [name, { sets, unit }] of daily) {
        performances.set(name, { day: row.day, sets, summary: summarizeSets(sets, unit) });
      }
      for (const { exercise, kind, value } of sessionBests(items, logs).values()) {
        if (kind === 'e1rm' && !latest.has(exercise) && (!names || names.has(exercise))) {
          latest.set(exercise, value);
        }
      }
      if (names && latest.size === names.size && performances.size === names.size) break;
    }
  }
  return {
    previousPerformances: Object.fromEntries(performances),
    latestE1rms: Object.fromEntries(latest),
  };
}

export async function latestPerformancesFor(db, studentId, beforeDay, filterNames) {
  return (await trainingHistoryFor(db, studentId, beforeDay, filterNames)).previousPerformances;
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

function accumulateMuscles(totals, { items, sets, logs }, metrics, previous) {
  items.forEach((item, index) => {
    const done = sets[index].filter(Boolean).length;
    if (!done) return;
    const exercise = totals.get(item.name) ?? emptyTotals();
    exercise[previous ? 'prevSets' : 'sets'] += done;
    exercise[previous ? 'prevVolumeKg' : 'volumeKg'] += metrics.exercises[index].volumeKg;
    exercise[previous ? 'prevDurationSec' : 'durationSec'] += timedSeconds(item, logs[index] ?? []);
    totals.set(item.name, exercise);
  });
}

async function compareMuscles(db, gymId, totals) {
  const customRows = await db.all('SELECT name,muscles FROM custom_exercises WHERE gym_id=?', gymId);
  const custom = new Map(customRows.map(row => [row.name, decodeJson(row.muscles)]));
  const groups = new Map(MACRO_MUSCLE_GROUPS.map(group => [group, []]));
  for (const [name, stats] of totals) {
    const group = muscleGroupFor(name, custom.get(name) ?? builtinMuscles.get(name));
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push({ name, ...compareTotals(stats) });
  }
  return Array.from(groups, ([group, exercises]) => {
    const total = emptyTotals();
    for (const exercise of exercises) {
      for (const key of Object.keys(total)) total[key] += exercise[key];
    }
    return { group, ...compareTotals(total), exercises };
  });
}

// Match each check-in to the first subsequent session, preferring a same-day check-in.
function divergenceTracker(student, readiness, alerts) {
  const previous = new Map();
  let index = 0;
  return (row, changes) => {
    let assessment;
    while (index < readiness.length && readiness[index].day <= row.day) {
      assessment = readiness[index++];
    }
    const { items, logs } = row;
    const bestReps = new Map();
    items.forEach((item, i) => {
      if (item.unit !== '次') return;
      for (const entry of logs?.[i] ?? []) {
        if (!entry.done || !(entry.reps > 0)) continue;
        const kg = (entry.weight ?? 0) * (entry.unit === 'lb' ? LB_TO_KG : 1);
        const key = JSON.stringify([item.name, kg.toFixed(2)]);
        bestReps.set(key, Math.max(bestReps.get(key) ?? 0, entry.reps));
      }
    });
    let drop = false;
    for (const [key, reps] of bestReps) {
      if (previous.get(key) - reps >= 2) drop = true;
      previous.set(key, reps);
    }
    if (!assessment) return;
    const sets = row.sets.flat();
    const completion = sets.length ? sets.filter(Boolean).length / sets.length : 0;
    const pr = changes.some(record => record.previous != null);
    const { score } = assessment;
    const { rpe } = row;
    let kind;
    if (score >= 4.5 && (rpe >= 9 || drop)) kind = 'overreporting';
    if (score <= 2.5 && ((completion >= 0.9 && rpe != null && rpe <= 8) || pr)) kind = 'underreporting';
    if (kind) {
      alerts.push({
        id: student.id, name: student.name, day: row.day, readinessDay: assessment.day,
        kind, score, rpe, completion, performanceDrop: drop, newPr: pr,
      });
    }
  };
}

export async function computeStudentAnalytics(db, studentRow, range, referenceDay) {
  checkDay(referenceDay);
  const start = periodStart(referenceDay, range);
  const prior = periodStart(shift(start, -1), range);
  const { weekStart, weekEnd } = getIsoWeekBounds(referenceDay);
  const id = studentRow.id;
  const since = shift(referenceDay, -6);
  const elapsedDays = (Date.parse(referenceDay) - Date.parse(start)) / 86400000 + 1;
  const comparisonStart = shift(start, -elapsedDays);
  const muscleTotals = new Map();
  const readiness = await db.all(
    'SELECT day,score FROM readiness WHERE student=? AND day BETWEEN ? AND ? ORDER BY day',
    id, start < since ? start : since, referenceDay,
  );
  const divergenceAlerts = [];
  const track = divergenceTracker(studentRow, readiness.filter(row => row.day >= since), divergenceAlerts);
  const goal = studentRow.weekly_goal;
  const rows = await db.all(
    `SELECT p.day,p.items,f.sets,f.set_logs,f.rpe,f.pain_flags FROM plans p
     LEFT JOIN feedback f ON f.plan=p.id
     WHERE p.owner=? AND p.day<=? AND (p.day>=? OR f.plan IS NOT NULL)
       AND p.rev=(SELECT MAX(q.rev) FROM plans q WHERE q.owner=p.owner AND q.day=p.day)
     ORDER BY p.day`,
    id,
    weekEnd,
    weekStart,
  );
  const weeks = new Map();
  const records = new Map();
  const latest = new Map();
  const volumeSeries = [],
    rpeSeries = [],
    e1rmSeries = [],
    painHistory = [],
    highlights = [];
  let plannedSets = 0,
    completedSets = 0,
    volume = 0,
    priorVolume = 0;
  for (const row of rows) {
    const { day, rpe } = row;
    const session = decodeSession(row);
    const { items, logs, sets } = session;
    if (day >= weekStart) plannedSets += items.reduce((sum, item) => sum + item.sets, 0);
    if (day > referenceDay || row.sets == null) continue;
    const week = getIsoWeekBounds(day).weekStart;
    weeks.set(week, (weeks.get(week) ?? 0) + 1);
    if (day >= weekStart) completedSets += sets.flat().filter(Boolean).length;
    const bests = sessionBests(items, logs, sets);
    track(session, recordChanges(records, bests, day));
    for (const { exercise, kind, value } of bests.values()) {
      if (kind !== 'e1rm') continue;
      latest.set(exercise, value);
      if (day >= start) e1rmSeries.push({ exercise, day, value });
    }
    if (day < prior && day < comparisonStart) continue;
    const metrics = computeSessionMetrics(items, logs);
    if (day >= comparisonStart) accumulateMuscles(muscleTotals, session, metrics, day < start);
    if (day < prior) continue;
    const { totalVolumeKg } = metrics;
    if (day < start) {
      priorVolume += totalVolumeKg;
      continue;
    }
    volume += totalVolumeKg;
    volumeSeries.push({ day, value: totalVolumeKg });
    if (rpe != null) rpeSeries.push({ day, value: rpe });
    const pain = decodeJson(row.pain_flags);
    if (pain) painHistory.push({ day, ...pain });
  }
  const ring = computeWeeklyRing(weeks.get(weekStart) ?? 0, goal, completedSets, plannedSets);
  const weeklyRing = {
    ...ring,
    weekStart,
    weekEnd,
    sessionPct: Math.round(ring.sessionRatio * 100),
    setPct: Math.round(ring.setRatio * 100),
  };
  let streakWeeks = 0;
  let cursor = ring.completedSessions >= goal ? weekStart : shift(weekStart, -7);
  while (weeks.get(cursor) >= goal) {
    streakWeeks++;
    cursor = shift(cursor, -7);
  }
  const personalRecords = [...records.values()];
  if (streakWeeks) highlights.push(`连续 ${streakWeeks} 周达到每周 ${goal} 次训练目标`);
  if (priorVolume > 0) {
    const change = Math.round((volume / priorVolume - 1) * 100);
    highlights.push(`本期累计训练容量较上期${change >= 0 ? '增加' : '减少'} ${Math.abs(change)}%`);
  } else if (volume > 0) highlights.push(`本期累计训练容量 ${Number(volume.toFixed(1))} kg`);
  for (const record of personalRecords) {
    if (record.day >= start && record.kind === 'e1rm' && record.delta) {
      highlights.push(`${record.exercise} 预估 1RM 提升 ${record.delta} kg`);
    }
  }
  const readinessSeries = readiness.filter(row => row.day >= start).map(({ day, score }) => ({ day, value: score }));
  const muscleComparison = await compareMuscles(db, studentRow.gym_id, muscleTotals);
  const assessments = await db.all(
    'SELECT day,metric,unit,score FROM assessments WHERE student=? AND day BETWEEN ? AND ? ORDER BY day,metric,unit',
    id,
    start,
    referenceDay,
  );
  return {
    range,
    muscleComparison,
    hasTimedWork: muscleComparison.some(row => row.durationSec > 0 || row.prevDurationSec > 0),
    divergenceAlerts,
    weeklyRing,
    streakWeeks,
    volumeSeries,
    rpeSeries,
    e1rmSeries,
    latestE1rms: Object.fromEntries(latest),
    personalRecords,
    readinessSeries,
    painHistory,
    assessments,
    highlights,
  };
}

export async function computeCoachOverview(db, session, day, churnDays = 7) {
  checkDay(day);
  check(Number.isInteger(churnDays), '断练天数无效');
  churnDays = Math.max(1, Math.min(90, churnDays));
  const { where, params } = studentScope(session);
  const { weekStart } = getIsoWeekBounds(day);
  const since = shift(day, -6);
  const cutoff = shift(day, -churnDays);
  const students = await db.all(
    `SELECT s.id,s.name,s.profile,s.weekly_goal,s.created_at,r.score,r.sleep,r.soreness,r.fatigue,
      d.rev AS draft_rev,p.id AS plan_id,
      (SELECT MIN(day) FROM plans WHERE owner=s.id) AS first_plan,
      (SELECT MAX(q.day) FROM plans q JOIN feedback f ON f.plan=q.id
       WHERE q.owner=s.id AND q.day<=?) AS last_day
     FROM students s LEFT JOIN readiness r ON r.student=s.id AND r.day=?
     LEFT JOIN drafts d ON d.owner=s.id AND d.day=?
     LEFT JOIN plans p ON p.owner=s.id AND p.day=? AND p.rev=(SELECT MAX(rev) FROM plans WHERE owner=s.id AND day=p.day)
     WHERE ${where} ORDER BY s.id DESC`,
    day,
    day,
    day,
    day,
    ...params,
  );
  const history = await db.all(
    `SELECT p.owner,p.day,p.items,f.rpe,f.sets,f.set_logs,f.pain_flags
     FROM students s JOIN plans p ON p.owner=s.id JOIN feedback f ON f.plan=p.id
     WHERE ${where} AND p.day<=?
       AND EXISTS (SELECT 1 FROM plans q JOIN feedback r ON r.plan=q.id
                   WHERE q.owner=s.id AND q.day BETWEEN ? AND ?)
     ORDER BY p.day,p.id`,
    ...params,
    day,
    since,
    day,
  );
  const readiness = await db.all(
    `SELECT r.student,r.day,r.score FROM students s JOIN readiness r ON r.student=s.id
     WHERE ${where} AND r.day BETWEEN ? AND ? ORDER BY r.day`,
    ...params, since, day,
  );
  const scoresByStudent = Map.groupBy(readiness, row => row.student);
  const divergenceAlerts = [];
  const byStudent = Map.groupBy(history, (row) => row.owner);
  const highRpeAlerts = [],
    lowReadinessAlerts = [],
    painAlerts = [],
    churnAlerts = [],
    recentPrs = [];
  let achieved = 0,
    pendingToday = 0,
    completedToday = 0;
  const rosterToday = students.map((student) => {
    const { id, name } = student;
    const label = { id, name };
    const rows = byStudent.get(id) ?? [];
    const lastDay = student.last_day;
    if (
      lastDay
        ? lastDay <= cutoff
        : student.created_at.slice(0, 10) <= cutoff || (student.first_plan && student.first_plan <= cutoff)
    ) {
      churnAlerts.push({ ...label, lastDay });
    }
    if (student.score != null && isLowReadiness(student)) {
      const { score, sleep, fatigue, soreness } = student;
      lowReadinessAlerts.push({ ...label, day, score, sleep, fatigue, soreness });
    }
    if (rows.filter((row) => row.day >= weekStart).length >= student.weekly_goal) achieved++;
    const records = new Map();
    const track = divergenceTracker(student, scoresByStudent.get(id) ?? [], divergenceAlerts);
    for (const row of rows) {
      const completed = decodeSession(row);
      const changes = recordChanges(records, sessionBests(completed.items, completed.logs, completed.sets), row.day);
      track(completed, changes);
      if (row.day < since) continue;
      for (const change of changes) recentPrs.push({ ...label, ...change });
      if (row.rpe >= 9) highRpeAlerts.push({ ...label, day: row.day, rpe: row.rpe });
      const pain = decodeJson(row.pain_flags);
      if (isPainAlert(pain)) painAlerts.push({ ...label, day: row.day, ...pain });
    }
    const today = lastDay === day ? rows.at(-1) : null;
    const status = today ? 'completed' : student.plan_id ? 'pending' : student.draft_rev ? 'draft' : 'rest';
    if (status === 'completed') completedToday++;
    if (status === 'pending') pendingToday++;
    const pain = decodeJson(today?.pain_flags);
    const volumeKg = today?.set_logs
      ? computeSessionMetrics(decodeJson(today.items), decodeJson(today.set_logs)).totalVolumeKg
      : null;
    return {
      ...label,
      status,
      rpe: today?.rpe ?? null,
      volumeKg,
      painLevel: pain?.level ?? null,
      painAreas: pain?.areas ?? [],
      injuryTags: decodeJson(student.profile)?.injuryTags ?? [],
      readinessScore: student.score,
    };
  });
  for (const list of [highRpeAlerts, painAlerts, recentPrs, divergenceAlerts]) list.sort((a, b) => b.day.localeCompare(a.day));
  const totalStudents = students.length;
  const weeklyCompletionRate = totalStudents ? Math.round((achieved * 100) / totalStudents) : 0;
  return {
    day,
    churnDays,
    totalStudents,
    weeklyCompletionRate,
    pendingToday,
    completedToday,
    divergenceAlerts,
    highRpeAlerts,
    lowReadinessAlerts,
    painAlerts,
    churnAlerts,
    recentPrs,
    rosterToday,
  };
}
