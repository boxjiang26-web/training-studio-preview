import { computeSessionMetrics, getIsoWeekBounds } from '../shared/strength-calc.ts';
import { aliasMaps, canonicalTests } from './aliases.mjs';
import { check } from './auth.mjs';
import { cycleReport } from './cycle-reports.mjs';
import { decodeJson } from './profile-pain.mjs';
import {
  accumulateMuscles, checkDay, compareMuscles, decodeSession, plannedSetsFor, sessionBests, shift,
} from './training-metrics.mjs';

function round(value, digits = 1) {
  const rounded = Number(value.toFixed(digits));
  return Object.is(rounded, -0) ? 0 : rounded;
}

const sum = (rows, key) => rows.reduce((total, row) => total + row[key], 0);
const pct = (value, total) => total ? Math.min(100, round(100 * value / total)) : 0;

function average(rows, key) {
  const valid = rows.filter(row => row[key] != null);
  return valid.length ? round(sum(valid, key) / valid.length) : null;
}

function change(value, previous) {
  if (value == null || !previous) return null;
  return round(100 * (value - previous) / Math.abs(previous));
}

export function trainingSession(session, metrics) {
  const { day, items, sets, rpe } = session;
  let completed = 0;
  let targets = 0;
  items.forEach((item, index) => {
    const count = sets[index].filter(Boolean).length;
    completed += count;
    if (session.kind === 'scheduled' && !item.adHoc) targets += count;
  });
  return {
    day,
    week: getIsoWeekBounds(day).weekStart,
    sets: completed,
    targets,
    volumeKg: metrics.totalVolumeKg,
    rpe,
  };
}

function loadPoint(day, sessions) {
  return {
    day,
    label: day.slice(5),
    sessions: sessions.length,
    sets: sum(sessions, 'sets'),
    volumeKg: round(sum(sessions, 'volumeKg')),
    rpe: average(sessions, 'rpe'),
  };
}

const muscleLabels = new Map([
  ['臀腿', '腿部'], ['背', '背部'], ['胸', '胸部'], ['肩', '肩部'], ['手臂', '手臂'], ['核心', '核心'],
]);

function ratioStatus(first, second, high, low) {
  if (!first && !second) return '待补充';
  if (first > second * 1.5) return high;
  if (second > first * 1.5) return low;
  return '均衡';
}

function structure(groups, total) {
  const counts = Object.fromEntries(groups.map(row => [row.group, row.sets]));
  const lowerSets = counts['腿部'];
  const upperSets = counts['胸部'] + counts['背部'] + counts['肩部'] + counts['手臂'];
  let pushSets = counts['胸部'];
  let pullSets = counts['背部'];
  for (const group of groups) {
    if (!['肩部', '手臂'].includes(group.group)) continue;
    for (const exercise of group.exercises) {
      if (/推|臂屈伸|三头|下压/.test(exercise.name)) pushSets += exercise.sets;
      else if (/拉|划船|弯举|二头|反向飞鸟/.test(exercise.name)) pullSets += exercise.sets;
    }
  }
  return {
    pushSets,
    pullSets,
    pushPullRatio: pullSets ? round(pushSets / pullSets, 2) : null,
    pushPullStatus: ratioStatus(pushSets, pullSets, '推偏多', '拉偏多'),
    upperSets,
    lowerSets,
    upperLowerRatio: lowerSets ? round(upperSets / lowerSets, 2) : null,
    upperLowerStatus: ratioStatus(upperSets, lowerSets, '上肢偏多', '下肢偏多'),
    coreSharePct: pct(counts['核心'], total),
  };
}

function assessmentKey(row) {
  return JSON.stringify([row.metric, row.unit, row.condition]);
}

function groupAssessments(rows) {
  // Pin same-day alias order independently of the database's text collation.
  rows.sort((a, b) => {
    const left = JSON.stringify([a.day, a.metric, a.unit, a.condition, a.rawName ?? a.metric]);
    const right = JSON.stringify([b.day, b.metric, b.unit, b.condition, b.rawName ?? b.metric]);
    return left < right ? -1 : left > right ? 1 : 0;
  });
  return Array.from(Map.groupBy(rows, assessmentKey).values(), tests => {
    const first = tests[0];
    const latest = tests.at(-1);
    return {
      metric: first.metric,
      unit: first.unit,
      condition: first.condition,
      count: tests.length,
      firstDay: first.day,
      firstScore: first.score,
      latestDay: latest.day,
      latestScore: latest.score,
      delta: round(latest.score - first.score, 2),
      deltaPct: change(latest.score, first.score),
      points: tests.map(({ day, score, note }) => ({ day, score, note })),
    };
  });
}

function period(sessions, tests) {
  return {
    assessments: groupAssessments(tests),
    sessions: sessions.length,
    sets: sum(sessions, 'sets'),
    volume: round(sum(sessions, 'volumeKg')),
    rpe: average(sessions, 'rpe'),
  };
}

export function recordPriority(record) {
  return Number(record.delta > 0) * 2 + Number(record.kind === 'max_weight');
}

function bestResult(rows) {
  return rows.reduce((best, row) => {
    if (row.value !== best.value) return row.value > best.value ? row : best;
    return (row.reps ?? 0) >= (best.reps ?? 0) ? row : best;
  });
}

function liftComparisons(sessions, start) {
  const history = new Map();
  for (const { day, bests } of sessions) {
    for (const [key, record] of bests) {
      if (!history.has(key)) history.set(key, []);
      history.get(key).push({ ...record, day });
    }
  }
  const representatives = new Map();
  for (const rows of history.values()) {
    const active = rows.filter(row => row.day >= start);
    if (!active.length) continue;
    const prior = rows.filter(row => row.day < start);
    // With no earlier period, reserve the first measured day for the baseline.
    const baseline = prior.length ? bestResult(prior) : active.length > 1 ? active.shift() : null;
    const { exercise: name, kind, unit, value, day, reps } = bestResult(active);
    const candidate = {
      name, kind, unit,
      priorValue: baseline?.value ?? null,
      priorDay: baseline?.day ?? null,
      currentValue: value,
      currentDay: day,
      delta: baseline ? round(value - baseline.value) : null,
      reps,
    };
    const selected = representatives.get(name);
    if (!selected || recordPriority(candidate) > recordPriority(selected)) {
      representatives.set(name, candidate);
    }
  }
  return [...representatives.values()].sort((a, b) =>
    Number(b.delta > 0) - Number(a.delta > 0) ||
    Number(b.delta != null) - Number(a.delta != null) ||
    Math.abs(b.delta) - Math.abs(a.delta) ||
    b.currentDay.localeCompare(a.currentDay)
  ).slice(0, 4);
}

function milestones(current, prior, lifts) {
  const tests = [];
  const previousTests = new Map(prior.assessments.map(row => [assessmentKey(row), row]));
  for (const test of current.assessments) {
    const previous = test.count > 1 ? test.firstScore : previousTests.get(assessmentKey(test))?.latestScore;
    if (previous == null) continue;
    const timedRace = /^(秒|s|ms|毫秒|分|min)$/i.test(test.unit) &&
      /跑|冲刺|折返|游泳|用时|耗时|反应|\d+\s*(米|m)/i.test(test.metric);
    const direction = timedRace ? -1 : 1;
    const delta = round(test.latestScore - previous, 2);
    if (direction * delta <= 0) continue;
    tests.push({
      kind: 'assessment', day: test.latestDay, name: test.metric, condition: test.condition,
      value: test.latestScore, unit: test.unit, delta,
    });
  }
  tests.sort((a, b) => b.day.localeCompare(a.day));
  const exercises = lifts.filter(row => row.delta > 0).map(row => ({
    kind: 'exercise', day: row.currentDay, name: row.name, metric: row.kind,
    value: row.currentValue, unit: row.unit, delta: row.delta,
  }));
  return [...tests, ...exercises].slice(0, 4);
}

export function trainingLoad(sessions, comparisons, start) {
  const active = sessions.filter(row => row.day >= start);
  const sets = sum(active, 'sets');
  const priorSets = sum(sessions, 'sets') - sets;
  const groups = Array.from(muscleLabels, ([key, group]) => {
    const row = comparisons.find(entry => entry.group === key);
    return {
      ...row,
      group,
      sharePct: pct(row.sets, sets),
      prevSharePct: pct(row.prevSets, priorSets),
    };
  });
  return {
    loadSeries: active.length <= 16
      ? active.map(row => loadPoint(row.day, [row]))
      : Array.from(Map.groupBy(active, row => row.week), ([week, rows]) => loadPoint(week, rows)),
    muscleBalance: { groups, ratios: structure(groups, sets) },
  };
}

function summarizeTraining(sessions, comparisons, tests, start, days, goal) {
  const target = Math.ceil(days * goal / 7);
  const active = sessions.filter(row => row.day >= start);
  const current = period(active, tests.filter(row => row.day >= start));
  const prior = period(sessions.filter(row => row.day < start), tests.filter(row => row.day < start));
  const liftHighlights = liftComparisons(sessions, start);
  const rpeDelta = current.rpe == null || prior.rpe == null ? null : round(current.rpe - prior.rpe);
  return {
    overview: {
      sessionsCompleted: current.sessions,
      priorSessionsCompleted: prior.sessions,
      adherencePct: pct(current.sessions, target),
      completedSets: current.sets,
      totalVolumeKg: current.volume,
      priorVolumeKg: prior.volume,
      volumeDeltaPct: change(current.volume, prior.volume),
      avgRpe: current.rpe,
      priorAvgRpe: prior.rpe,
      rpeDelta,
      activeDays: new Set(active.map(row => row.day)).size,
    },
    ...trainingLoad(sessions, comparisons, start),
    liftHighlights,
    assessments: current.assessments,
    milestones: milestones(current, prior, liftHighlights),
  };
}

function weeklyTotals(start, end, goal, sessions, plannedByWeek) {
  const byWeek = Map.groupBy(sessions, row => row.week);
  const first = getIsoWeekBounds(start).weekStart;
  const weeks = Math.floor((Date.parse(end) - Date.parse(first)) / 604800000) + 1;
  return Array.from({ length: weeks }, (_, index) => {
    const weekStart = shift(first, index * 7);
    const rows = byWeek.get(weekStart) ?? [];
    return {
      weekStart,
      weeklyGoal: goal,
      completedSessions: rows.length,
      completedSets: sum(rows, 'sets'),
      plannedSets: plannedByWeek.get(weekStart) ?? 0,
      avgRpe: average(rows, 'rpe'),
      volumeKg: round(sum(rows, 'volumeKg')),
    };
  });
}

async function cyclePreview(db, student, id) {
  const cycle = await db.one(
    `SELECT c.* FROM training_cycles c JOIN students s ON s.id=c.student
     WHERE s.gym_id=? AND c.student=? AND c.id=?`,
    student.gym_id, student.id, id,
  );
  check(cycle, '无法访问该周期', 403);
  const { report, version, sent } = await cycleReport(db, 'preview-report', cycle, student, {});
  return { id, goal: cycle.goal, start: cycle.start_day, weeks: cycle.weeks, note: report.note, version, sent };
}

export async function computeTrainingSynthesis(db, studentRow, { startDay, endDay, cycleId, gymBrand }) {
  checkDay(startDay);
  checkDay(endDay);
  const days = (Date.parse(endDay) - Date.parse(startDay)) / 86400000 + 1;
  check(days >= 1 && days <= 366, '日期范围须为 1–366 天');
  const priorStartDay = shift(startDay, -days);
  const priorEndDay = shift(startDay, -1);
  checkDay(priorStartDay);
  const { id, gym_id: gymId, weekly_goal: weeklyGoal, name } = studentRow;
  const cycle = cycleId == null ? undefined : await cyclePreview(db, studentRow, cycleId);
  const aliases = await aliasMaps(db, gymId);
  const plans = await db.all(
    `SELECT p.day,p.kind,p.items,f.sets,f.set_logs,f.rpe
     FROM students s JOIN plans p ON p.owner=s.id LEFT JOIN feedback f ON f.plan=p.id
     WHERE s.gym_id=? AND p.owner=? AND p.day BETWEEN ? AND ?
       AND p.rev=(SELECT MAX(q.rev) FROM plans q WHERE q.owner=p.owner AND q.day=p.day)
     ORDER BY p.day`,
    gymId, id, priorStartDay, endDay,
  );
  const tests = await db.all(
    `SELECT a.day,a.metric,a.unit,a.score,a.condition,a.note
     FROM students s JOIN assessments a ON a.student=s.id
     WHERE s.gym_id=? AND a.student=? AND a.day BETWEEN ? AND ?
     ORDER BY a.day,a.metric,a.unit,a.condition`,
    gymId, id, priorStartDay, endDay,
  );
  const sessions = [];
  const muscles = new Map();
  const plannedByWeek = new Map();
  let sessionsPlanned = 0;
  for (const row of plans) {
    const session = decodeSession(row, aliases.exercise);
    const previous = row.day < startDay;
    if (!previous && row.kind === 'scheduled') {
      sessionsPlanned++;
      const week = getIsoWeekBounds(row.day).weekStart;
      const planned = plannedSetsFor(row.kind, session.items);
      plannedByWeek.set(week, (plannedByWeek.get(week) ?? 0) + planned);
    }
    if (row.sets == null) continue;
    const metrics = computeSessionMetrics(session.items, session.logs);
    accumulateMuscles(muscles, session, metrics, previous);
    sessions.push({
      ...trainingSession(session, metrics),
      bests: sessionBests(session.items, session.logs, undefined, { measuredOnly: true }),
    });
  }
  const summary = summarizeTraining(
    sessions, await compareMuscles(db, gymId, muscles), canonicalTests(tests, aliases.assessment),
    startDay, days, weeklyGoal,
  );
  const active = sessions.filter(row => row.day >= startDay);
  const weeklyRhythm = weeklyTotals(startDay, endDay, weeklyGoal, active, plannedByWeek);
  const plannedSets = sum(weeklyRhythm, 'plannedSets');
  let streakWeeks = 0;
  for (const week of weeklyRhythm) {
    if (week.completedSessions >= weeklyGoal) streakWeeks++;
    else if (week !== weeklyRhythm.at(-1) || endDay === shift(week.weekStart, 6)) streakWeeks = 0;
  }
  const profile = decodeJson(studentRow.profile);
  const isMinor = Boolean(profile?.isMinor);
  return {
    student: { id, name, weeklyGoal, isMinor, defaultRecipient: profile?.reportRecipient || (isMinor ? 'guardian' : 'student') },
    gymBrand,
    startDay,
    endDay,
    priorStartDay,
    priorEndDay,
    ...summary,
    overview: {
      ...summary.overview,
      sessionsPlanned,
      plannedSets,
      setCompletionPct: pct(sum(active, 'targets'), plannedSets),
      streakWeeks,
    },
    weeklyRhythm,
    ...(cycle ? { cycle } : {}),
  };
}
