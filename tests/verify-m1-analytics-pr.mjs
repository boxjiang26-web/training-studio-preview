import assert from 'node:assert/strict';
import { item } from './support.mjs';

export default async function verify(api) {
  const coach = await api.gym('analytics');
  const { id: student } = await coach('students', { name: '记录者', weeklyGoal: 1 });
  const mp = await api.bind(coach, student, 'analytics-mp');
  const items = [
    { ...item, sets: 2 },
    { ...item, name: '俯卧撑' },
    { ...item, name: '平板支撑', unit: '秒', qty: 30 },
  ];
  async function train(day, weight, reps, duration) {
    const plan = await coach.publish(student, day, items);
    return mp('mp/feedback', {
      day,
      plan,
      rpe: 9,
      note: '训练',
      setLogs: [
        [
          { done: true, reps: 6, weight },
          { done: false, reps: 1, weight: 500 },
        ],
        [{ done: true, reps }],
        [{ done: true, reps: duration }],
      ],
      painFlags: { level: 4, areas: ['左膝'], note: '记录' },
    });
  }
  await train('2026-11-30', 60, 10, null);
  const next = await train('2026-12-13', 70, 11, 31);
  assert.equal(next.streakWeeks, 2);
  assert.equal((await mp('mp/analytics?range=week&day=2026-12-14')).streakWeeks, 2);
  const day = '2026-12-15';
  const result = await train(day, 80, 12, 32);
  assert.equal(result.streakWeeks, 3);
  assert.equal(result.metrics.totalVolumeKg, 480);
  assert.equal(result.weeklyRing.weekStart, '2026-12-14');
  assert.equal(result.weeklyRing.weekEnd, '2026-12-20');
  assert.equal(result.weeklyRing.sessionPct, 100);
  assert.equal(result.weeklyRing.plannedSets, 4);
  assert.equal(result.weeklyRing.completedSets, 3);
  assert.equal(result.weeklyRing.setPct, 75);
  assert.deepEqual(Object.fromEntries(result.newPrs.map((p) => [p.kind, [p.previous, p.value, p.delta]])), {
    e1rm: [84, 96, 12],
    max_weight: [70, 80, 10],
    max_reps: [11, 12, 1],
    max_duration: [31, 32, 1],
  });
  assert.equal(next.newPrs.find((p) => p.kind === 'max_duration').previous, 30);
  assert.equal(result.painAlert, true);
  await mp('mp/readiness', { day, sleep: 1, fatigue: 2, soreness: 2, mood: 3 });
  assert.equal((await coach('readiness?student=' + student + '&day=' + day)).today.score, 2);
  for (const [range, length] of [
    ['week', 1],
    ['month', 2],
    ['quarter', 3],
    ['year', 3],
  ]) {
    const params = '?range=' + range + '&day=' + day;
    const data = await mp('mp/analytics' + params);
    assert.deepEqual(await coach('coach/student/analytics' + params + '&student=' + student), data);
    for (const key of ['volumeSeries', 'rpeSeries', 'e1rmSeries', 'painHistory'])
      assert.equal(data[key].length, length);
    assert.equal(data.latestE1rms[item.name], 96);
    assert.equal(data.personalRecords.length, 4);
    assert.equal(data.readinessSeries[0].value, 2);
    assert.ok(data.highlights.some((text) => text.includes('1RM')));
  }
  const overview = await coach('coach/overview?day=' + day);
  assert.equal(overview.weeklyCompletionRate, 100);
  assert.equal(overview.completedToday, 1);
  assert.equal(overview.lowReadinessAlerts.length, 1);
  assert.equal(overview.highRpeAlerts.length, 2);
  assert.equal(overview.painAlerts.length, 2);
  assert.equal(overview.recentPrs.length, 3);
  assert.ok(overview.recentPrs.every(row => row.day === day && row.id === student));
  assert.equal(overview.recentPrs[0].kind, 'max_weight');
  assert.deepEqual(overview.recentPrs.map(row => row.kind).sort(), ['max_duration', 'max_reps', 'max_weight']);
  assert.deepEqual((await train('2026-12-16', 80, 12, 32)).newPrs, []);
  assert.deepEqual((await train('2026-12-17', 60, 9, 29)).newPrs, []);
  const later = await mp('mp/analytics?day=2026-12-17&range=week');
  assert.equal(later.latestE1rms[item.name], 72);
  assert.equal(later.personalRecords.find((p) => p.kind === 'e1rm').value, 96);
  const { id: idle } = await coach('students', { name: '未完成' });
  await coach.publish(idle, '2026-11-01');
  const exactSeven = await coach('coach/overview?day=2026-12-24&churnDays=7');
  assert.ok(exactSeven.churnAlerts.some((s) => s.id === student && s.lastDay === '2026-12-17'));
  const sixDays = await coach('coach/overview?day=2026-12-23&churnDays=7');
  assert.ok(!sixDays.churnAlerts.some((s) => s.id === student));
  for (const [days, count] of [
    [7, 2],
    [14, 1],
    [30, 1],
  ]) {
    const data = await coach('coach/overview?day=2026-12-28&churnDays=' + days);
    assert.equal(data.churnAlerts.length, count);
    assert.ok(data.churnAlerts.some((s) => s.id === idle && s.lastDay === null));
  }
  await mp('mp/profile', { weeklyGoal: 8 }, 400);
  await mp('mp/profile', { weeklyGoal: 2 });
  assert.equal((await mp('mp/analytics?day=2026-12-28&range=week')).streakWeeks, 0);

  async function lift(day, weight, reps, unit = 'kg') {
    const plan = await coach.publish(student, day);
    const feedback = { day, plan, note: '', rpe: 6, setLogs: [[{ done: true, weight, reps, unit }]] };
    const response = await mp('mp/feedback', feedback);
    assert.deepEqual(await mp('mp/feedback', feedback), response);
    return response;
  }
  // A later performance must not suppress a record entered retroactively.
  await lift('2027-01-05', 130, 5);
  const weightOnly = await lift('2027-01-01', 200, 1, 'lb');
  assert.deepEqual(
    weightOnly.newPrs.map((pr) => pr.kind),
    ['max_weight'],
  );
  assert.equal(weightOnly.newPrs[0].value, 90.72);
  const estimateOnly = await lift('2027-01-02', 85, 6);
  assert.deepEqual(
    estimateOnly.newPrs.map((pr) => pr.kind),
    ['e1rm'],
  );
  assert.equal(estimateOnly.newPrs[0].value, 102);
  assert.equal(estimateOnly.weeklyRing.weekStart, '2026-12-28');
  assert.equal(estimateOnly.weeklyRing.weekEnd, '2027-01-03');
  await lift('2027-01-06', 130, 6);
  const latest = await coach('coach/overview?day=2027-01-06');
  assert.deepEqual(latest.recentPrs.map(row => [row.day, row.kind]), [['2027-01-06', 'e1rm']]);
  await mp('mp/analytics?range=invalid&day=2027-01-02', undefined, 400);
  await mp('mp/analytics?range=week&day=2027-02-29', undefined, 400);
}
