import { computeSessionMetrics } from './strength.mjs';
import { completedTargetSetsFor, plannedSetsFor } from './training-metrics.mjs';
import { aliasMaps, canonicalItems, canonicalTests } from './aliases.mjs';

function parseJson(value) {
  return typeof value === 'string' ? JSON.parse(value) : value;
}

function dayAt(start, offsetDays) {
  const date = new Date(start);
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

export async function reviewWeeks(all, cycle, person) {
  if (cycle.student !== person.id) throw new Error('周期归属错误');
  const end = dayAt(cycle.start_day, cycle.weeks * 7);
  const aliases = await aliasMaps({ all }, person.gym_id);
  const published = await all(
    'SELECT idx FROM cycle_weeks WHERE cycle = ? AND published = 1',
    cycle.id,
  );
  const plans = await all(
    `SELECT p.day, p.kind, p.items, f.sets, f.set_logs, f.rpe
     FROM plans p JOIN students s ON s.id = p.owner
     LEFT JOIN feedback f ON f.plan = p.id
     WHERE s.gym_id = ? AND p.owner = ? AND p.day >= ? AND p.day < ?
       AND p.rev = (
         SELECT MAX(q.rev) FROM plans q WHERE q.owner = p.owner AND q.day = p.day
       )
     ORDER BY p.day`,
    person.gym_id,
    cycle.student,
    cycle.start_day,
    end,
  );
  const byDate = new Map(plans.map((plan) => [plan.day, plan]));
  const tests = await all(
    `SELECT day, metric, unit, score, condition, note FROM assessments
     WHERE student = ? AND day < ? ORDER BY day, metric, unit, condition`,
    cycle.student,
    end,
  );

  const weeks = Array.from({ length: cycle.weeks }, (_, index) => ({
    start: dayAt(cycle.start_day, index * 7),
    published: false,
    sessions: 0,
    reported: 0,
    planned: 0,
    completed: 0,
    rpe: null,
    volumeKg: null,
    volumeDeltaPct: null,
    topE1rms: [],
    tests: [],
  }));

  for (const row of published) {
    const week = weeks[row.idx];
    const ratings = [];
    const e1rmByExercise = new Map();
    let weekVolumeRaw = 0;
    week.published = true;

    for (let offset = 0; offset < 7; offset++) {
      const plan = byDate.get(dayAt(week.start, offset));
      if (!plan) continue;
      week.sessions += 1;
      const effectiveItems = canonicalItems(parseJson(plan.items), aliases.exercise);
      week.planned += plannedSetsFor(plan.kind, effectiveItems);
      if (plan.sets != null) {
        week.reported += 1;
        week.completed += completedTargetSetsFor(plan.kind, effectiveItems, parseJson(plan.sets));
        if (plan.rpe != null) ratings.push(plan.rpe);
        if (plan.set_logs != null) {
          const metrics = computeSessionMetrics(effectiveItems, parseJson(plan.set_logs));
          if (metrics.totalVolumeKg > 0) {
            weekVolumeRaw += metrics.totalVolumeKg;
          }
          effectiveItems.forEach((item, idx) => {
            const best = metrics.exercises[idx]?.bestE1rmKg;
            if (best == null) return;
            const prev = e1rmByExercise.get(item.name);
            if (prev == null || best > prev) {
              e1rmByExercise.set(item.name, best);
            }
          });
        }
      }
    }

    if (ratings.length) {
      week.rpe = Math.round((10 * ratings.reduce((a, b) => a + b, 0)) / ratings.length) / 10;
    }
    if (weekVolumeRaw > 0) {
      week.volumeKg = Math.round(weekVolumeRaw * 10) / 10;
    }
    week.topE1rms = Array.from(e1rmByExercise, ([exercise, e1rmKg]) => ({ exercise, e1rmKg }))
      .sort((a, b) => b.e1rmKg - a.e1rmKg)
      .slice(0, 5);
  }

  let prevVolume = null;
  for (const week of weeks) {
    if (week.volumeKg != null && week.volumeKg > 0) {
      if (prevVolume != null && prevVolume > 0) {
        week.volumeDeltaPct = Math.round(((week.volumeKg - prevVolume) / prevVolume) * 1000) / 10;
      }
      prevVolume = week.volumeKg;
    }
  }

  const priorByMetric = new Map();
  for (const test of canonicalTests(tests, aliases.assessment)) {
    const key = JSON.stringify([test.metric, test.unit, test.condition]);
    const previous = priorByMetric.get(key);
    priorByMetric.set(key, test);
    if (test.day < cycle.start_day) continue;
    const weekIndex = Math.floor((Date.parse(test.day) - Date.parse(cycle.start_day)) / 604800000);
    weeks[weekIndex].tests.push({
      ...test,
      delta: previous ? Number((test.score - previous.score).toFixed(6)) : null,
    });
  }

  return weeks;
}
