import assert from 'node:assert/strict';
import { item } from './support.mjs';

export default async function verify(api) {
  const admin = await api.gym('training');
  const other = await api.gym('training-other');
  const coach = await api.staff(admin, 'training-staff');
  const { id: student } = await coach('students', { name: '训练者' });
  const mp = await api.bind(coach, student, 'training-mp');
  const day = '2026-12-16';
  const base = { student, day };
  const view = (date) => 'day?student=' + student + '&day=' + date;
  const edit = { ...base, rev: 0, items: [item] };
  await coach('draft', edit);
  await coach('draft', edit, 409);
  assert.equal((await mp('mp/day?day=' + day)).draft, null);
  assert.deepEqual((await mp('mp/calendar?day=2026-12-14')).days, []);
  await coach('publish', { ...base, rev: 1 });
  const { plan } = await mp('mp/day?day=' + day);
  await coach('draft', { ...edit, rev: 1, items: [{ ...item, qty: 20 }] });
  assert.equal((await mp('mp/day?day=' + day)).plan.items[0].qty, item.qty);
  const feedback = {
    day,
    plan: plan.id,
    note: '训练备注',
    painFlags: { level: 5, areas: ['右肩'], note: '单向记录' },
    rpe: 8,
    sets: [[true]],
  };
  const saved = await mp('mp/feedback', feedback);
  assert.deepEqual(await mp('mp/feedback', feedback), saved);
  await mp('mp/feedback', { ...feedback, note: '覆盖' }, 409);
  await coach('publish', { ...base, rev: 2 }, 409);
  const result = await coach(view(day));
  assert.equal(result.feedback.note, feedback.note);
  assert.equal(result.feedback.painFlags.note, '单向记录');
  assert.ok(result.feedback.submittedAt);
  const { id: templateId } = await coach('coach/templates', { ...base, name: '馆内共享' });
  assert.equal((await admin('coach/templates')).templates[0].id, templateId);
  assert.deepEqual((await other('coach/templates')).templates, []);
  await other('coach/templates/delete', { template: templateId }, 404);
  const targetDay = '2026-12-20';
  const target = { student, day: targetDay };
  const copied = await coach('draft/copy', { student, sourceDay: day, targetDay, rev: 0 });
  assert.equal(copied.items[0].qty, item.qty);
  await coach('draft/delete', { ...target, rev: 0 }, 409);
  await coach('draft/delete', { ...target, rev: copied.rev });
  assert.equal((await coach(view(targetDay))).draft, null);
  const imported = await coach('draft/import-template', { ...target, templateId, rev: 0 });
  assert.equal(imported.items[0].qty, 20);
  const { id: outsider } = await other('students', { name: '跨馆' });
  await other('draft/import-template', { ...target, student: outsider, templateId, rev: 0 }, 404);
  const { exercise } = await admin('coach/exercises', { name: '馆内动作' });
  assert.equal((await coach('coach/exercises')).exercises[0].id, exercise.id);
  assert.equal((await mp('mp/exercises')).customExercises[0].id, exercise.id);
  await other('coach/exercises/delete', { id: exercise.id }, 404);
  await other('draft', { ...edit, student: outsider, items: [{ ...item, name: exercise.name }] }, 400);
  await other('coach/exercises', { name: exercise.name });
  await coach('coach/exercises/delete', { id: exercise.id });
  const start = '2026-12-14';
  const { id: cycle } = await coach('coach/cycle/create', { student, start, goal: '基础', weeks: 2 });
  const week = { student, cycle, idx: 0, rev: 0, days: [[item], [], [item], [], [], [], []] };
  await coach('coach/cycle/publish', week, 409);
  assert.equal((await coach(view(start))).plan, null);
  assert.equal((await coach(view(start))).draft, null);
  assert.equal((await coach('coach/cycle/load', week)).rev, 0);
  await coach('coach/cycle/publish', { ...week, days: [[item], [], [], [], [], [], []] });
  assert.equal((await mp('mp/cycle-weeks'))[0].week, start);
  await coach('coach/cycle/confirm-review', { student, cycle, note: '完成阶段', reviewRev: 0 });
  const { version } = await coach('coach/cycle/preview-report', { student, cycle });
  await coach('coach/cycle/send-report', { student, cycle, version });
  // V2.9 A4: Student-facing endpoints must NEVER expose coach notes (note stripped to '')
  assert.equal((await mp('mp/cycle-reports'))[0].report.note, '');
  await coach('coach/assessments/preview', {}, 404);
  await coach('coach/assessments/confirm', {}, 404);
  const create = 'coach/assessments/create';
  const history = 'coach/assessments/history?student=' + student;
  const assessment = { ...base, metric: '跳高', unit: 'cm', score: 155.5 };
  await coach(create, undefined, 405);
  for (const invalid of [
    { day: '2026-02-29' },
    { metric: ' ' },
    { metric: 'a'.repeat(81) },
    { unit: 'a'.repeat(25) },
    { unit: 1 },
    { score: null },
    { score: '' },
    { score: false },
    { score: 1e12 + 1 },
  ]) {
    await coach(create, { ...assessment, ...invalid }, 400);
  }
  const added = await coach(create, { ...assessment, metric: ' 跳高 ', unit: ' cm ' });
  assert.equal(added.created, true);
  assert.equal((await coach(create, assessment)).created, false);
  await coach(create, { ...assessment, score: 160 }, 409);
  const original = [{ day, metric: '跳高', unit: 'cm', score: 155.5, condition: '', note: '' }];
  assert.deepEqual((await coach(history)).rows, original);
  const analytics = 'mp/analytics?range=week&day=' + day;
  assert.deepEqual((await mp(analytics)).assessments, original);

  const correction = { ...assessment, expectedScore: assessment.score, score: 160 };
  await coach('coach/assessments/update', correction);
  await coach('coach/assessments/update', { ...correction, score: 162 }, 409);
  await coach('coach/assessments/delete', correction, 409);
  assert.equal((await coach(history)).rows[0].score, 160);
  assert.equal((await mp(analytics)).assessments[0].score, 160);
  await coach('coach/assessments/delete', { ...assessment, expectedScore: 160 });
  assert.deepEqual((await mp(analytics)).assessments, []);

  const unitless = { ...base, metric: '坐位体前屈', score: 0 };
  const attempts = await Promise.all([
    coach.requestStatus(create, unitless),
    coach.requestStatus(create, { ...unitless, score: -1.5 }),
  ]);
  assert.deepEqual(attempts.toSorted(), [200, 409]);
  const { rows } = await coach(history);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].unit, '');
  assert.equal(rows[0].score, attempts[0] === 200 ? 0 : -1.5);
  await coach('coach/assessments/delete', { ...unitless, expectedScore: rows[0].score });
  assert.deepEqual((await coach(history)).rows, []);
  await coach('coach/profile', { student, profile: { weightKg: 65 } });
  await mp('mp/profile', { profile: { heightCm: 175 } });
  assert.equal((await coach('coach/profile?student=' + student)).profile.weightKg, 65);
  assert.equal(
    (await coach('coach/personal-report?student=' + student + '&start=' + start + '&end=' + day)).sessions
      .length,
    2,
  );

  const { id: team } = await coach('coach/teams/create', { name: '训练组', members: [student] });
  const distribution = { team, template: templateId, day: '2026-12-21' };
  assert.deepEqual((await coach('coach/distribute', distribution)).published, [student]);
  assert.deepEqual((await coach('coach/distribute', distribution)).skipped, [student]);
  assert.equal((await coach('coach/report?team=' + team + '&day=' + distribution.day)).planned, 1);
  await coach('coach/teams/update', { team, name: '新组名', members: [student] });
  await coach('coach/teams/delete', { team });
  await admin('coach/templates/update', { template: templateId, name: '重命名' });
  await admin('coach/templates/delete', { template: templateId });
  const concurrent = { ...edit, day: '2026-12-23' };
  const results = await Promise.all([
    coach.requestStatus('draft', concurrent),
    coach.requestStatus('draft', concurrent),
  ]);
  assert.deepEqual(results.sort(), [200, 409]);
}
