import assert from 'node:assert/strict';
import { password } from './support.mjs';

export default async function verify(api, base) {
  assert.equal((await api('auth/coach/me')).authenticated, false);
  await api('me', undefined, 401);
  await api('auth/coach/login', { identifier: 'verify-root', password: 'wrong' }, 401);
  const root = await api.login('verify-root');
  const a = await api.gym('auth-a');
  const b = await api.gym('auth-b');
  await root('auth/coach/switch-gym', { gymId: a.gymId });
  assert.equal((await root('me')).activeGym.id, a.gymId);
  await a('admin/gyms', undefined, 403);
  await a('auth/coach/switch-gym', { gymId: b.gymId }, 403);
  await a('gym/settings', { defaultWeeklyGoal: 4, slogan: '坚持' });
  const deputy = { username: 'auth-deputy', displayName: '副馆长', password, role: 'gym_admin' };
  await a('gym/staff/create', deputy, 403);
  await a('gym/staff/attach', { identifier: 'auth-b', role: 'gym_admin' }, 403);
  const { staff: { userId } } = await root('gym/staff/create', deputy);
  const disable = { userId, disabled: true };
  const reset = { userId, newPassword: 'reset-deputy' };
  await a('gym/staff/status', disable, 403);
  await a('gym/staff/reset-password', reset, 403);
  await root('gym/staff/status', disable);
  await root('gym/staff/reset-password', reset);
  await root('gym/staff/status', { userId, disabled: false });
  await root('gym/staff/attach', { identifier: 'auth-b', role: 'gym_admin' });
  const staff = await api.staff(a, 'coach-a', '13000000000');
  for (const [username, phone] of [
    ['coach-a', null],
    ['different', '13000000000'],
    ['13000000000', null],
    ['other', 'coach-a'],
  ]) {
    await a('gym/staff/create', { username, phone, displayName: '重复账号', password, role: 'coach' }, 409);
  }
  const second = await api.login('13000000000');
  await staff('gym/staff', undefined, 403);
  await staff('auth/coach/change-password', { currentPassword: password, newPassword: 'changed' });
  await second('me', undefined, 401);
  await a('gym/staff/reset-password', { userId: staff.id, newPassword: password });
  await staff('me', undefined, 401);
  const coach = await api.login('coach-a');
  await a('gym/staff/status', { userId: coach.id, disabled: true });
  await coach('me', undefined, 401);
  await api('auth/coach/login', { identifier: 'coach-a', password }, 401);
  await a('gym/staff/status', { userId: coach.id, disabled: false });
  const { id: student } = await a('students', { name: '待绑定' });
  async function studentCount(id) {
    const { staff } = await a('gym/staff');
    return staff.find(row => row.userId === id).studentCount;
  }
  assert.equal(await studentCount(a.id), 1);
  assert.equal(await studentCount(coach.id), 0);
  const mp = await api.mp('auth-mp');
  await mp('mp/me', undefined, 403);
  const { code: firstCode } = await a('coach/student/bind-code', { student });
  assert.match(firstCode, /^\d{6}$/);
  const meWithCode = await a('me');
  assert.equal(meWithCode.students.find((s) => s.id === student)?.activeBindCode?.code, firstCode);
  // Re-issuing a bind code keeps a 5-minute grace window on the previous code so students can still verify it.
  const { code: secondCode } = await a('coach/student/bind-code', { student });
  assert.match(secondCode, /^\d{6}$/);
  assert.notEqual(secondCode, firstCode);
  const bound = await mp('mp/auth/bind', { code: firstCode });
  assert.equal(bound.activeMembership.weeklyGoal, 4);
  // Once bound, neither the used code nor the remaining unused code can be reused.
  await mp('mp/auth/bind', { code: firstCode }, 400);
  await mp('mp/auth/bind', { code: secondCode }, 400);
  const meAfterBind = await a('me');
  assert.equal(meAfterBind.students.find((s) => s.id === student)?.activeBindCode, null);
  await mp('mp/auth/switch-gym', { gymId: b.gymId }, 403);
  const join = await b('coach/gym-join-code', {});
  const other = await mp('mp/auth/bind', { code: join.code });
  assert.equal(other.memberships.length, 2);
  assert.equal(
    (await mp('mp/auth/bind', { code: join.code })).activeMembership.studentId,
    other.activeMembership.studentId,
  );
  await mp('mp/auth/switch-gym', { gymId: a.gymId });
  assert.equal((await mp('mp/me')).gymBrand.slogan, '坚持');
  await mp('me', undefined, 403);
  await a('mp/me', undefined, 403);
  for (const [header, token] of [
    ['Authorization', 'Bearer ' + a.token],
    ['x-studio-session', mp.token],
    ['x-studio-session', a.token],
  ]) {
    const response = await fetch(base + '/api/me', { headers: { [header]: token } });
    assert.equal(response.status, token === a.token ? 200 : 401);
  }
  await a('coach/student/unbind', { student });
  await mp('mp/me', undefined, 401);
  const unused = await a('coach/student/bind-code', { student });
  await a('coach/student/archive', { student, archived: true });
  await a('coach/student/archive', { student, archived: false });
  const next = await api.mp('archived');
  await next('mp/auth/bind', { code: unused.code }, 400);
  const active = await api.bind(a, student, 'archived');
  await a('coach/student/archive', { student, archived: true });
  await active('mp/me', undefined, 401);
  assert.equal(await studentCount(a.id), 0);
  assert.equal((await a('me')).archivedStudents[0].id, student);
  const { id: claim } = await a('students', { name: '并发认领' });
  const fresh = await a('coach/student/bind-code', { student: claim });
  const competing = await api.mp('competing');
  const results = await Promise.all(
    [competing, next].map((client) => client.requestStatus('mp/auth/bind', { code: fresh.code })),
  );
  assert.deepEqual(results.sort(), [200, 400]);
  await a('auth/coach/logout', {});
  await a('me', undefined, 401);
  await next('mp/auth/logout', {});
  await next('mp/me', undefined, 401);
}
