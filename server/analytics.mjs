import {
  calculateEpley1RM,
  computeWeeklyRing,
  computeSessionMetrics,
  getIsoWeekBounds,
  LB_TO_KG,
} from '../shared/strength-calc.ts';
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
      if (entry.weight > 0) {
        if (item.unit !== '次' || !(entry.reps > 0)) continue;
        const kg = entry.weight * (entry.unit === 'lb' ? LB_TO_KG : 1);
        update(item.name, 'e1rm', calculateEpley1RM(kg, entry.reps));
        update(item.name, 'max_weight', Number(kg.toFixed(2)));
      } else {
        const reps = entry.reps ?? item.setTargets?.[index]?.qty ?? item.qty;
        update(item.name, item.unit === '秒' ? 'max_duration' : 'max_reps', reps);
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

function rowBests(row) {
  return sessionBests(decodeJson(row.items), decodeJson(row.set_logs), decodeJson(row.sets));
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
  for (const row of history) recordChanges(records, rowBests(row), row.day);
  return recordChanges(records, sessionBests(items, setLogs, sets), currentDay).map(
    ({ exercise, kind, value, previous, delta, unit }) => ({ exercise, kind, value, previous, delta, unit }),
  );
}

export async function computeStudentAnalytics(db, studentRow, range, referenceDay) {
  checkDay(referenceDay);
  const start = periodStart(referenceDay, range);
  const prior = periodStart(shift(start, -1), range);
  const { weekStart, weekEnd } = getIsoWeekBounds(referenceDay);
  const id = studentRow.id;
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
    const items = decodeJson(row.items);
    if (day >= weekStart) plannedSets += items.reduce((sum, item) => sum + item.sets, 0);
    if (day > referenceDay || row.sets == null) continue;
    const week = getIsoWeekBounds(day).weekStart;
    weeks.set(week, (weeks.get(week) ?? 0) + 1);
    if (day >= weekStart) completedSets += decodeJson(row.sets).flat().filter(Boolean).length;
    const bests = rowBests(row);
    recordChanges(records, bests, day);
    for (const { exercise, kind, value } of bests.values()) {
      if (kind !== 'e1rm') continue;
      latest.set(exercise, value);
      if (day >= start) e1rmSeries.push({ exercise, day, value });
    }
    if (day < prior) continue;
    const { totalVolumeKg } = computeSessionMetrics(items, decodeJson(row.set_logs) ?? []);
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
  const readinessSeries = await db.all(
    'SELECT day,score AS value FROM readiness WHERE student=? AND day BETWEEN ? AND ? ORDER BY day',
    id,
    start,
    referenceDay,
  );
  const assessments = await db.all(
    'SELECT day,metric,unit,score FROM assessments WHERE student=? AND day BETWEEN ? AND ? ORDER BY day,metric,unit',
    id,
    start,
    referenceDay,
  );
  return {
    range,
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
    for (const row of rows) {
      const changes = recordChanges(records, rowBests(row), row.day);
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
  for (const list of [highRpeAlerts, painAlerts, recentPrs]) list.sort((a, b) => b.day.localeCompare(a.day));
  const totalStudents = students.length;
  const weeklyCompletionRate = totalStudents ? Math.round((achieved * 100) / totalStudents) : 0;
  return {
    day,
    churnDays,
    totalStudents,
    weeklyCompletionRate,
    pendingToday,
    completedToday,
    highRpeAlerts,
    lowReadinessAlerts,
    painAlerts,
    churnAlerts,
    recentPrs,
    rosterToday,
  };
}
