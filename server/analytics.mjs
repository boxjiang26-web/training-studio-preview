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
import { aliasMaps, canonicalItems, canonicalTests, summarizeSets } from './aliases.mjs';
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

export function plannedSetsFor(kind, items) {
  if (kind === 'adhoc') return 0;
  return items.reduce((sum, item) => sum + (item.adHoc ? 0 : item.sets), 0);
}

function sessionBests(items, logs, sets) {
  const bests = new Map();
  function update(item, kind, value) {
    const exercise = item.name;
    if (!(value > 0)) return;
    const key = JSON.stringify([exercise, kind]);
    const [unit, metric] = metrics[kind];
    if (value > (bests.get(key)?.value ?? 0)) {
      bests.set(key, { exercise, rawName: item.rawName ?? exercise, kind, value, unit, metric });
    }
  }
  items.forEach((item, i) => {
    const row = logs?.[i] ?? (sets?.[i] ?? []).map((done) => ({ done }));
    for (const [index, entry] of row.entries()) {
      if (!entry.done) continue;
      if (item.unit === '秒') {
        update(item, 'max_duration', entry.reps ?? (item.adHoc ? null : item.setTargets?.[index]?.qty ?? item.qty));
      } else if (entry.weight > 0) {
        if (item.unit !== '次' || (!(entry.reps > 0) && !(item.adHoc && entry.reps == null))) continue;
        const kg = entry.weight * (entry.unit === 'lb' ? LB_TO_KG : 1);
        update(item, 'e1rm', calculateEpley1RM(kg, entry.reps));
        update(item, 'max_weight', Number(kg.toFixed(2)));
      } else {
        const reps = entry.reps ?? (item.adHoc ? null : item.setTargets?.[index]?.qty ?? item.qty);
        update(item, 'max_reps', reps);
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

function decodeSession(row, aliases) {
  return {
    ...row,
    items: canonicalItems(decodeJson(row.items), aliases),
    logs: decodeJson(row.set_logs) ?? [],
    sets: decodeJson(row.sets),
  };
}

export async function detectSessionPrs(db, student, currentPlanId, currentDay, items, setLogs, sets) {
  const { exercise: aliases } = await aliasMaps(db, student.gym_id);
  const history = await db.all(
    `SELECT p.day,p.items,f.set_logs,f.sets FROM plans p JOIN feedback f ON f.plan=p.id
     WHERE p.owner=? AND p.id<>? AND p.day<=? ORDER BY p.day,p.id`,
    student.id,
    currentPlanId,
    currentDay,
  );
  const records = new Map();
  for (const row of history) {
    const previous = decodeSession(row, aliases);
    recordChanges(records, sessionBests(previous.items, previous.logs, previous.sets), row.day);
  }
  const current = canonicalItems(items, aliases);
  return recordChanges(records, sessionBests(current, setLogs, sets), currentDay).map(
    ({ exercise, rawName, kind, value, previous, delta, unit }) => ({ exercise, rawName, kind, value, previous, delta, unit }),
  );
}

// The caller has resolved this student through the active membership.
export async function trainingHistoryFor(db, student, beforeDay, filterItems, currentItems = filterItems) {
  if (filterItems?.length === 0) return { previousPerformances: {}, latestE1rms: {} };
  const { exercise: aliases } = await aliasMaps(db, student.gym_id);
  const requested = new Map();
  for (const item of currentItems ?? []) {
    const name = aliases.get(item.name) ?? item.name;
    if (!requested.has(name)) requested.set(name, new Map());
    requested.get(name).set(item.name, item.unit);
  }
  const performances = new Map();
  const latest = new Map();
  const rows = await db.all(
    `SELECT p.day,p.items,f.set_logs FROM plans p JOIN feedback f ON f.plan=p.id
     WHERE p.owner=? AND p.day<? AND f.set_logs IS NOT NULL ORDER BY p.day DESC,p.id DESC`,
    student.id, beforeDay,
  );
  for (const row of rows) {
    const items = canonicalItems(decodeJson(row.items), aliases);
    const logs = decodeJson(row.set_logs);
    const daily = new Map();
    items.forEach(({ name, rawName = name, unit }, index) => {
      if (filterItems && !requested.has(name)) return;
      const completed = (logs[index] ?? []).filter(entry => entry.done && (entry.reps > 0 || entry.weight > 0));
      if (!completed.length) return;
      const targets = new Map(requested.get(name));
      if (!filterItems && !targets.has(name)) targets.set(name, unit);
      for (const [target, expectedUnit] of targets) {
        if (unit !== expectedUnit || performances.has(target)) continue;
        const data = daily.get(target) ?? { rawName, unit, sets: [] };
        if (data.unit === unit) data.sets.push(...completed);
        daily.set(target, data);
      }
    });
    for (const [name, data] of daily) {
      performances.set(name, { day: row.day, ...data, summary: summarizeSets(data.sets, data.unit) });
    }
    for (const { exercise, kind, value } of sessionBests(items, logs).values()) {
      if (kind !== 'e1rm') continue;
      if (!filterItems && !latest.has(exercise)) latest.set(exercise, value);
      for (const [name, unit] of requested.get(exercise) ?? []) {
        if (unit === '次' && !latest.has(name)) latest.set(name, value);
      }
    }
  }
  return {
    previousPerformances: Object.fromEntries(performances),
    latestE1rms: Object.fromEntries(latest),
  };
}

export async function latestPerformancesFor(db, student, beforeDay, currentItems) {
  return (await trainingHistoryFor(db, student, beforeDay, undefined, currentItems)).previousPerformances;
}

const builtinMuscles = new Map(catalog.map(item => [item.name, item.muscles]));

// Batch both histories for the roster. A day detail uses the same scope plus the chosen student.
export async function recentRecords(db, session, day, studentId) {
  const { where, params } = studentScope(session);
  const scope = studentId == null ? where : where + ' AND s.id=?';
  if (studentId != null) params.push(studentId);
  const sessions = await db.all(
    `SELECT p.owner,p.day,p.items,f.sets,
       CASE WHEN ROW_NUMBER() OVER (PARTITION BY p.owner ORDER BY p.day DESC,p.id DESC)=1
            THEN f.set_logs END AS set_logs
     FROM students s
     JOIN plans p ON p.owner=s.id JOIN feedback f ON f.plan=p.id
     WHERE ${scope} AND p.day<=? ORDER BY p.day DESC,p.id DESC`,
    ...params, day,
  );
  const tests = await db.all(
    `SELECT a.student,a.day,a.metric,a.unit,a.condition,a.score,a.note
     FROM students s JOIN assessments a ON a.student=s.id
     WHERE ${scope} AND a.day<=? ORDER BY a.day DESC,a.metric,a.unit,a.condition`,
    ...params, day,
  );
  const byStudent = Map.groupBy(sessions, row => row.owner);
  const byMetric = Map.groupBy(tests, row => row.student);
  return id => {
    const history = byStudent.get(id) ?? [];
    const names = new Set();
    const exercises = [];
    for (const row of history) {
      const sets = decodeJson(row.sets);
      const logs = row === history[0] ? decodeJson(row.set_logs) : null;
      decodeJson(row.items).forEach(({ name, unit }, index) => {
        if (!sets[index]?.some(Boolean)) return;
        names.add(name);
        if (exercises.length >= 3) return;
        const done = logs?.[index]?.filter(set => set.done && (set.reps != null || set.weight > 0));
        if (done?.length) exercises.push({ name, unit, summary: summarizeSets(done, unit) });
      });
    }
    const assessments = [];
    const metrics = new Map();
    for (const { metric, unit, condition, score, day, note } of byMetric.get(id) ?? []) {
      if (assessments.length < 3) assessments.push({ day, metric, unit, condition, score, note });
      const key = JSON.stringify([metric, unit, condition]);
      if (!metrics.has(key)) metrics.set(key, { metric, unit, condition, lastScore: score, lastDay: day });
    }
    return {
      recentHighlights: { day: history[0]?.day ?? null, exercises, assessments },
      recentExerciseNames: [...names],
      recentAssessmentMetrics: [...metrics.values()],
    };
  };
}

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
    const key = JSON.stringify([item.name, item.unit]);
    const exercise = totals.get(key) ?? { ...emptyTotals(), name: item.name, unit: item.unit, rawNames: new Set() };
    exercise.rawNames.add(item.rawName ?? item.name);
    exercise[previous ? 'prevSets' : 'sets'] += done;
    exercise[previous ? 'prevVolumeKg' : 'volumeKg'] += metrics.exercises[index].volumeKg;
    exercise[previous ? 'prevDurationSec' : 'durationSec'] += timedSeconds(item, logs[index] ?? []);
    totals.set(key, exercise);
  });
}

async function compareMuscles(db, gymId, totals) {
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
  const aliases = await aliasMaps(db, studentRow.gym_id);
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
    `SELECT p.day,p.kind,p.items,f.sets,f.set_logs,f.rpe,f.pain_flags FROM plans p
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
    completedTargets = 0,
    completedSets = 0,
    volume = 0,
    priorVolume = 0;
  for (const row of rows) {
    const { day, rpe } = row;
    const session = decodeSession(row, aliases.exercise);
    const { items, logs, sets } = session;
    if (day >= weekStart) plannedSets += plannedSetsFor(row.kind, items);
    if (day > referenceDay || row.sets == null) continue;
    const week = getIsoWeekBounds(day).weekStart;
    weeks.set(week, (weeks.get(week) ?? 0) + 1);
    if (day >= weekStart) {
      sets.forEach((entries, index) => {
        const count = entries.filter(Boolean).length;
        completedSets += count;
        if (row.kind === 'scheduled' && !items[index].adHoc) completedTargets += count;
      });
    }
    const bests = sessionBests(items, logs, sets);
    track(session, recordChanges(records, bests, day));
    for (const { exercise, rawName, kind, value } of bests.values()) {
      if (kind !== 'e1rm') continue;
      latest.set(exercise, value);
      if (day >= start) {
        const point = { exercise, day, value };
        if (rawName !== exercise) point.rawName = rawName;
        e1rmSeries.push(point);
      }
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
  const ring = computeWeeklyRing(weeks.get(weekStart) ?? 0, goal, completedTargets, plannedSets);
  const weeklyRing = {
    ...ring,
    completedSets,
    completedTargets,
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
    `SELECT day,metric,unit,score,condition,note FROM assessments
     WHERE student=? AND day BETWEEN ? AND ? ORDER BY day,metric,unit,condition`,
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
    assessments: canonicalTests(assessments, aliases.assessment),
    highlights,
  };
}

export async function computeCoachOverview(db, session, day, churnDays = 7) {
  checkDay(day);
  check(Number.isInteger(churnDays), '断练天数无效');
  churnDays = Math.max(1, Math.min(90, churnDays));
  const { where, params } = studentScope(session);
  const aliases = await aliasMaps(db, session.activeGymId);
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
    `SELECT p.owner,p.day,p.kind,p.items,f.rpe,f.sets,f.set_logs,f.pain_flags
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
      const completed = decodeSession(row, aliases.exercise);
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
