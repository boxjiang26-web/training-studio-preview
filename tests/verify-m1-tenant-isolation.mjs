import assert from 'node:assert/strict';
import { item } from './support.mjs';

export default async function verify(api) {
  const a = await api.gym('tenant-a');
  const b = await api.gym('tenant-b');
  const first = await api.staff(a, 'tenant-first');
  const second = await api.staff(a, 'tenant-second');
  const { id: student } = await first('students', { name: '独立档案', coachUserId: second.id });
  const { id: other } = await b('students', { name: '外馆' });
  assert.equal((await first('me')).students[0].coachUserId, first.id);
  assert.equal((await a('me?coachUserId=' + second.id)).students.length, 0);
  const day = '2026-12-14';
  const plan = await first.publish(student, day);
  const mp = await api.bind(first, student, 'tenant-student');
  await mp('mp/feedback', { day, plan, rpe: 9, note: '私有', sets: [[true]] });
  await mp('mp/profile', { student: other, weeklyGoal: 4 }, 403);
  await mp('mp/day?student=' + other + '&day=' + day, undefined, 403);
  await a('coach/student/update', { student: other, name: '越权' }, 403);
  const { id: team } = await first('coach/teams', { name: '小组', members: [student] });
  const assessment = { student, day, metric: '跳高', unit: 'cm', score: 123 };
  const history = 'coach/assessments/history?student=' + student;
  await api('coach/assessments/create', assessment, 401);
  await mp('coach/assessments/create', assessment, 403);
  await first('coach/assessments/create', assessment);
  assert.equal((await a(history)).rows[0].score, assessment.score);
  for (const c of [b, second]) {
    const query = '?student=' + student + '&day=' + day;
    for (const route of [
      'day',
      'calendar',
      'readiness',
      'coach/student/analytics',
      'coach/profile',
      'coach/cycle/list',
      'coach/assessments/history',
    ]) {
      await c(route + query, undefined, 403);
    }
    await c('draft', { student, day, rev: 1, items: [item] }, 403);
    await c('coach/student/bind-code', { student }, 403);
    await c('coach/profile', { student, profile: null }, 403);
    await c('coach/teams', { name: '越权', members: [student] }, 403);
    await c('coach/teams/delete', { team }, 404);
    await c('coach/assessments/create', assessment, 403);
    await c('coach/assessments/update', { ...assessment, expectedScore: 123, score: 456 }, 403);
    await c('coach/assessments/delete', { ...assessment, expectedScore: 123 }, 403);
    assert.equal((await c('coach/overview?day=' + day)).highRpeAlerts.length, 0);
  }
  await a('gym/students/reassign', { studentId: other, coachUserId: first.id }, 404);
  await a('gym/students/reassign', { studentId: student, coachUserId: b.id }, 403);
  await a('gym/students/reassign', { studentId: student, coachUserId: second.id });
  await first(history, undefined, 403);
  await first('coach/assessments/create', assessment, 403);
  assert.equal((await second(history)).rows[0].score, assessment.score);
  await second('coach/assessments/update', { ...assessment, expectedScore: 123, score: 125 });
  assert.equal((await a(history)).rows[0].score, 125);
  assert.deepEqual((await first('coach/teams')).teams[0].members, []);
  assert.equal((await first('coach/report?team=' + team + '&day=' + day)).rows.length, 0);
  const route = 'day?student=' + student + '&day=' + day;
  await first(route, undefined, 403);
  assert.equal((await second(route)).feedback.note, '私有');
  assert.equal((await mp('mp/me')).coachName, 'tenant-second');
  const root = await api.login('verify-root');
  await root('admin/gyms/status', { gymId: a.gymId, status: 'suspended' });
  await a('me', undefined, 403);
  await second(route, undefined, 403);
  await mp('mp/me', undefined, 403);
  await b('me');
}
