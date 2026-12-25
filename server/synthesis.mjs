import { computeSessionMetrics, getIsoWeekBounds } from '../shared/strength-calc.ts';
import { aliasMaps, canonicalTests } from './aliases.mjs';
import { check } from './auth.mjs';
import { cycleReport } from './cycle-reports.mjs';
import { decodeJson } from './profile-pain.mjs';
import {
  accumulateMuscles, checkDay, compareMuscles, decodeSession, plannedSetsFor, sessionBests, shift,
} from './training-metrics.mjs';

const round = (value, digits = 1) => Number(value.toFixed(digits));
const sum = (rows, key) => rows.reduce((total, row) => total + row[key], 0);
const pct = (value, total) => total ? Math.min(100, round(100 * value / total)) : 0;

function average(rows, key, digits = 1) {
  const valid = rows.filter(row => row[key] != null);
  return valid.length ? round(sum(valid, key) / valid.length, digits) : null;
}

function change(value, previous) {
  if (value == null || !previous) return null;
  return round(100 * (value - previous) / Math.abs(previous), 3);
}

// A unit of output is one completed set, plus actual work in 500 kg, 10 rep
// or 30 second increments. These are fixed scaling factors for self-comparison.
// Check-only history contributes sets, never inferred reps, time or weight.
export function trainingSession(session, metrics, legacyBests) {
  const { day, items, sets, logs, rpe } = session;
  let completed = 0;
  let targets = 0;
  let output = metrics.totalVolumeKg / 500;
  let missingActuals = false;
  items.forEach((item, index) => {
    const count = sets[index].filter(Boolean).length;
    completed += count;
    if (session.kind === 'scheduled' && !item.adHoc) targets += count;
    if (count && !logs[index]) missingActuals = true;
    for (const entry of logs[index] ?? []) {
      if (entry.done && entry.reps == null) missingActuals = true;
      if (!entry.done || !entry.reps) continue;
      if (item.unit === '秒') output += entry.reps / 30;
      else if (!entry.weight) output += entry.reps / 10;
    }
  });
  output += completed;
  return {
    day,
    week: getIsoWeekBounds(day).weekStart,
    sets: completed,
    targets,
    volumeKg: metrics.totalVolumeKg,
    rpe,
    output,
    efficiency: rpe > 0 && completed ? output / rpe : null,
    bests: legacyBests && !missingActuals
      ? legacyBests
      : sessionBests(items, logs, undefined, { measuredOnly: true }),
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
    efficiency: average(sessions, 'efficiency', 6),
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

function structure(groups, key, total) {
  const counts = Object.fromEntries(groups.map(row => [row.group, row[key]]));
  const lowerSets = counts['腿部'];
  const upperSets = counts['胸部'] + counts['背部'] + counts['肩部'] + counts['手臂'];
  let pushSets = counts['胸部'];
  let pullSets = counts['背部'];
  for (const group of groups) {
    if (!['肩部', '手臂'].includes(group.group)) continue;
    for (const exercise of group.exercises) {
      if (/推|臂屈伸|三头|下压/.test(exercise.name)) pushSets += exercise[key];
      else if (/拉|划船|弯举|二头|反向飞鸟/.test(exercise.name)) pullSets += exercise[key];
    }
  }
  const symmetry = (a, b) => a && b ? Math.min(a, b) / Math.max(a, b) : 0;
  const coverage = groups.filter(group => group[key] > 0).length / groups.length;
  return {
    score: round(40 * coverage + 30 * symmetry(pushSets, pullSets) + 30 * symmetry(upperSets, lowerSets)),
    ratios: {
      pushSets,
      pullSets,
      pushPullRatio: pullSets ? round(pushSets / pullSets, 2) : null,
      pushPullStatus: ratioStatus(pushSets, pullSets, '推偏多', '拉偏多'),
      upperSets,
      lowerSets,
      upperLowerRatio: lowerSets ? round(upperSets / lowerSets, 2) : null,
      upperLowerStatus: ratioStatus(upperSets, lowerSets, '上肢偏多', '下肢偏多'),
      coreSharePct: pct(counts['核心'], total),
    },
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
      delta: round(latest.score - first.score, 6),
      deltaPct: change(latest.score, first.score),
      points: tests.map(({ day, score, note }) => ({ day, score, note })),
    };
  });
}

function period(sessions, tests, targetSessions) {
  const records = new Map();
  for (const session of sessions) {
    for (const [key, best] of session.bests) {
      if (best.value > (records.get(key)?.value ?? 0)) {
        records.set(key, { ...best, day: session.day });
      }
    }
  }
  return {
    records,
    assessments: groupAssessments(tests),
    sessions: sessions.length,
    adherence: pct(sessions.length, targetSessions),
    sets: sum(sessions, 'sets'),
    volume: round(sum(sessions, 'volumeKg')),
    output: sum(sessions, 'output'),
    ratedOutput: average(sessions.filter(row => row.efficiency != null), 'output', 6),
    rpe: average(sessions, 'rpe'),
    efficiency: average(sessions, 'efficiency', 6),
  };
}

export function recordPriority(record) {
  return Number(record.delta > 0) * 2 + Number(record.kind === 'max_weight');
}

// Compare like with like. An elapsed race time has the opposite direction
// from endurance holds. Signed raw deltas stay unchanged in assessments.
function performance(current, prior) {
  const exercises = [];
  const tests = [];
  const changes = [];
  const representatives = new Map();
  for (const [key, best] of current.records) {
    const previous = prior.records.get(key)?.value;
    const delta = previous ? round(best.value - previous, 2) : null;
    const candidate = { ...best, previous, delta };
    const selected = representatives.get(best.exercise);
    if (!selected || recordPriority(candidate) > recordPriority(selected)) {
      representatives.set(best.exercise, candidate);
    }
  }
  for (const best of representatives.values()) {
    if (best.previous) changes.push(change(best.value, best.previous));
    exercises.push({
      kind: 'exercise', day: best.day, name: best.exercise, metric: best.kind,
      value: best.value, unit: best.unit, delta: best.delta,
    });
  }
  const previousTests = new Map(prior.assessments.map(row => [assessmentKey(row), row]));
  for (const test of current.assessments) {
    const previous = test.count > 1 ? test.firstScore : previousTests.get(assessmentKey(test))?.latestScore;
    if (previous == null) continue;
    const timedRace = /^(秒|s|ms|毫秒|分|min)$/i.test(test.unit) &&
      /跑|冲刺|折返|游泳|用时|耗时|反应|\d+\s*(米|m)/i.test(test.metric);
    const direction = timedRace ? -1 : 1;
    const delta = round(test.latestScore - previous, 6);
    const improvement = change(test.latestScore, previous);
    if (improvement != null) changes.push(direction * improvement);
    if (direction * delta <= 0) continue;
    tests.push({
      kind: 'assessment', day: test.latestDay, name: test.metric, condition: test.condition,
      value: test.latestScore, unit: test.unit, delta,
    });
  }
  const recentFirst = (a, b) => b.day.localeCompare(a.day);
  exercises.sort((a, b) => Number(b.delta > 0) - Number(a.delta > 0) || recentFirst(a, b));
  tests.sort(recentFirst);
  const milestones = [...tests, ...exercises].slice(0, 4);
  const baseline = data => data.records.size || data.assessments.length ? 50 : 0;
  const gains = changes.map(value => Math.max(-50, Math.min(50, value)));
  return {
    milestones,
    assessmentWins: tests.length,
    prior: baseline(prior),
    current: gains.length ? round(50 + gains.reduce((a, b) => a + b, 0) / gains.length) : baseline(current),
  };
}

function radarAxes(current, prior, balance, previousBalance, results) {
  function axis(key, label, now, before, detail) {
    return { key, label, current: round(now, 1), prior: round(before, 1), detail };
  }
  function relative(key, label, now, before, detail) {
    const peak = Math.max(now ?? 0, before ?? 0);
    const score = value => peak ? 100 * (value ?? 0) / peak : 0;
    return axis(key, label, score(now), score(before), detail);
  }
  return [
    axis('consistency', '出勤节律', current.adherence, prior.adherence, '按区间周目标折算出勤率'),
    relative('workCapacity', '有效负荷', current.output, prior.output, '完成组数与实测容量、自重次数、计时产出'),
    relative('loadEfficiency', '负荷效率', current.efficiency, prior.efficiency,
      current.efficiency == null || prior.efficiency == null ? '缺少可比的课次 RPE' : '单场有效产出除以 RPE 后取均值'),
    axis('structuralBalance', '肌群均衡', balance.score, previousBalance.score, '六大肌群覆盖、推拉与上下肢比例'),
    axis('performance', '专项与表现', results.current, results.prior, '以可比动作最佳与同条件测评变化计分，50 分为基线'),
  ];
}

const phases = {
  rebuilding: ['节律重启期', 'neutral', '先建立规律出勤与负荷记录', '固定下次训练时间，课后记录实际完成量和 RPE。'],
  efficient_adaptation: ['高效适应期', 'good', '单位用力产出提高，训练耐受改善', '保持动作质量，复测相同负荷下的 RPE。'],
  progressive_overload: ['良性超负荷期', 'good', '有效负荷提升，主观用力保持稳定', '维持当前节奏，每次只调整一项训练变量。'],
  fatigue_accumulation: ['疲劳累积信号', 'warn', '用力感上升而产出未增，留意疲劳累积', '下次先减少高强度组，观察恢复和 RPE。'],
  steady_maintenance: ['稳态巩固期', 'info', '继续巩固训练节律，观察同条件变化', '延续现有计划，安排一次同条件复测。'],
};

function deduce(current, prior, balance, previousBalance, results, efficiencyDeltaPct, rpeDelta) {
  const ratios = balance.ratios;
  let phase = 'steady_maintenance';
  const comparable = current.ratedOutput != null && prior.ratedOutput != null;
  if (!current.sessions || !prior.sessions) phase = 'rebuilding';
  else if (comparable && rpeDelta >= 1 && current.ratedOutput <= prior.ratedOutput) phase = 'fatigue_accumulation';
  else if (comparable && current.ratedOutput > prior.ratedOutput && rpeDelta >= 0 && rpeDelta <= 0.5) {
    phase = 'progressive_overload';
  } else if (efficiencyDeltaPct > 0 && rpeDelta <= 0) phase = 'efficient_adaptation';

  const [phaseLabel, phaseTone, headline, next] = phases[phase];
  const evidenceTags = [`完成 ${current.sessions} 课`, `${current.sets} 组`];
  if (current.rpe != null) evidenceTags.push(`RPE ${current.rpe}`);
  const displayedDelta = efficiencyDeltaPct == null ? null : round(efficiencyDeltaPct, 1);
  const efficiencyText = `${displayedDelta > 0 ? '+' : ''}${displayedDelta}%`;
  if (displayedDelta != null) evidenceTags.push(`效率 ${efficiencyText}`);
  const nonStrengthWins = [];
  if (prior.sessions && current.adherence > prior.adherence) nonStrengthWins.push('出勤更稳定');
  if (efficiencyDeltaPct > 0) nonStrengthWins.push('负荷效率提高');
  if (phase === 'efficient_adaptation') nonStrengthWins.push('训练耐受改善');
  if (prior.sets && balance.score > previousBalance.score) nonStrengthWins.push('肌群结构更均衡');
  if (results.assessmentWins) nonStrengthWins.push('同条件专项测评进步');

  const actions = [];
  if (ratios.pushPullStatus === '推偏多') actions.push('补强背部拉类动作，如划船');
  if (ratios.pushPullStatus === '拉偏多') actions.push('补充胸肩推类动作');
  if (ratios.upperLowerStatus === '上肢偏多') actions.push('增加下肢与后链训练');
  if (ratios.upperLowerStatus === '下肢偏多') actions.push('补充上肢推拉训练');
  const cards = [
    {
      kind: 'adaptation',
      title: phaseLabel,
      summary: efficiencyDeltaPct == null ? '两期效率数据不足，暂不判断耐受变化。' : `单位用力产出较上期变化 ${efficiencyText}。`,
      action: '用相同动作和测试条件跟踪实际完成量与用力感。',
    },
    {
      kind: 'balance',
      title: '肌群结构',
      summary: `推拉${ratios.pushSets}∶${ratios.pullSets}，上下肢${ratios.upperSets}∶${ratios.lowerSets}。`,
      action: actions.length ? actions.join('，') + '。' : '按训练目标检查推拉、上下肢与核心覆盖。',
    },
    {
      kind: 'next_phase',
      title: '下阶段安排',
      summary: `区间出勤达标率 ${current.adherence}%。`,
      action: next,
    },
  ];
  return { phase, phaseLabel, phaseTone, headline, evidenceTags, cards, nonStrengthWins };
}

export function summarizeTraining(sessions, comparisons, tests, start, days, goal) {
  const target = Math.ceil(days * goal / 7);
  const active = sessions.filter(row => row.day >= start);
  const current = period(active, tests.filter(row => row.day >= start), target);
  const prior = period(sessions.filter(row => row.day < start), tests.filter(row => row.day < start), target);
  const groups = Array.from(muscleLabels, ([key, group]) => {
    const row = comparisons.find(entry => entry.group === key);
    return {
      ...row,
      group,
      sharePct: pct(row.sets, current.sets),
      prevSharePct: pct(row.prevSets, prior.sets),
    };
  });
  const balance = structure(groups, 'sets', current.sets);
  const previousBalance = structure(groups, 'prevSets', prior.sets);
  const results = performance(current, prior);
  const rpeDelta = current.rpe == null || prior.rpe == null ? null : round(current.rpe - prior.rpe);
  const efficiencyDeltaPct = change(current.efficiency, prior.efficiency);
  return {
    overview: {
      sessionsCompleted: current.sessions,
      priorSessionsCompleted: prior.sessions,
      adherencePct: current.adherence,
      completedSets: current.sets,
      totalVolumeKg: current.volume,
      priorVolumeKg: prior.volume,
      volumeDeltaPct: change(current.volume, prior.volume),
      avgRpe: current.rpe,
      priorAvgRpe: prior.rpe,
      rpeDelta,
      efficiencyIndex: current.efficiency,
      priorEfficiencyIndex: prior.efficiency,
      efficiencyDeltaPct,
      activeDays: new Set(active.map(row => row.day)).size,
    },
    radar: radarAxes(current, prior, balance, previousBalance, results),
    loadSeries: active.length <= 16
      ? active.map(row => loadPoint(row.day, [row]))
      : Array.from(Map.groupBy(active, row => row.week), ([week, rows]) => loadPoint(week, rows)),
    muscleBalance: { groups, ratios: balance.ratios },
    assessments: current.assessments,
    milestones: results.milestones,
    deduction: deduce(current, prior, balance, previousBalance, results, efficiencyDeltaPct, rpeDelta),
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
    sessions.push(trainingSession(session, metrics));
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
