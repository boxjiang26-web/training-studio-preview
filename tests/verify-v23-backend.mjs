import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { createClient, item, password } from './support.mjs';
import { hashPassword, verifyPassword } from '../server/auth.mjs';
import catalog from '../server/catalog.json' with { type: 'json' };
import { MACRO_MUSCLE_GROUPS, muscleGroupFor } from '../shared/muscle-groups.ts';
import {
  createInitialSetLogs, isFullBodyweightExercise, resolveDefaultBodyweightLoad, startedExerciseRows,
} from '../shared/strength-calc.ts';

function verifyDefaults() {
  for (const name of [
    '正握引体向上', '反握引体向上', '窄握引体向上', '宽握引体向上', '对握引体向上',
    '负重引体向上', '双杠宽距臂屈伸', '双杠窄距臂屈伸', '双力臂', '单手双力臂', '慢速双杠臂屈伸',
  ]) {
    assert.ok(isFullBodyweightExercise(name), name);
    assert.equal(resolveDefaultBodyweightLoad(name, 72.36), 72.4);
    assert.equal(resolveDefaultBodyweightLoad(name, 0), null);
  }
  for (const prefix of ['辅助', '器械', '坐姿', '绳索', '龙门架', '弹力带', '肩胛']) {
    assert.equal(isFullBodyweightExercise(prefix + '引体向上'), false);
  }
  assert.equal(resolveDefaultBodyweightLoad('俯卧撑', 70), null);
  const items = [
    { ...item, name: '正握引体向上' },
    { ...item, loadUnit: '%1RM', load: 75, sets: 2, setTargets: [{ qty: 8 }, { qty: 6, load: 81 }] },
    { ...item, name: '双力臂', loadUnit: 'lb', load: 100 },
  ];
  const options = { bodyWeightKg: 72, latestE1rms: { [item.name]: 100 } };
  const logs = createInitialSetLogs(items, null, null, options);
  assert.deepEqual(logs.flat().map(entry => entry.weight), [72, 75, 80, 100]);
  assert.deepEqual(startedExerciseRows(items, logs, options), [false, false, false]);
  logs[0][0].weight = 71;
  assert.equal(startedExerciseRows(items, logs, options)[0], true);
  assert.deepEqual(createInitialSetLogs(items, logs, null, options), logs);
  assert.equal(createInitialSetLogs(items, null, [[true]], options)[0][0].weight, null);
  const muscles = new Set(catalog.flatMap(row => row.muscles));
  assert.equal(muscles.size, 21);
  for (const muscle of muscles) assert.notEqual(muscleGroupFor('', [muscle]), '其他', muscle);
  assert.equal(muscleGroupFor('卧推', ['三头', '肩前束']), '胸');
  assert.equal(muscleGroupFor('划船', '二头,背阔'), '背');
  assert.equal(muscleGroupFor('硬拉', ['核心稳定']), '臀腿');
  assert.equal(muscleGroupFor('未知'), '其他');
}

async function verifyAccess(api, base, db) {
  const a = await api.gym('floor-a');
  const b = await api.gym('floor-b');
  const primary = await api.staff(a, 'floor-primary');
  let sub = await api.staff(a, 'floor-sub', '13100000023');
  const { id: student } = await primary('students', { name: '现场学员' });
  const { id: hidden } = await a('students', { name: '同馆未授权' });
  const { id: outside } = await b('students', { name: '外馆学员' });
  const coaches = (await primary('coach/gym-coaches')).coaches;
  assert.deepEqual(coaches.map(row => row.id), [a.id, primary.id, sub.id]);
  assert.deepEqual((await a('coach/gym-coaches')).coaches, coaches);
  const route = 'coach/student/coaches';
  await sub(route, { student, coachUserIds: [sub.id] }, 403);
  await b(route, { student, coachUserIds: [b.id] }, 403);
  await primary(route, { student, coachUserIds: [primary.id, sub.id, sub.id] });
  await primary(route, { student, coachUserIds: [a.id, b.id] }, 403);
  const own = (await primary('me')).students[0];
  assert.equal(own.isSubstitute, false);
  assert.deepEqual(own.substituteCoaches, [{ id: sub.id, displayName: 'floor-sub' }]);
  assert.equal((await sub('me')).students[0].isSubstitute, true);
  for (const archived of [true, false]) await sub('coach/student/archive', { student, archived }, 403);
  await sub('coach/student/unbind', { student }, 403);
  await sub('gym/students/reassign', { studentId: student, coachUserId: sub.id }, 403);
  await sub(route, { student, coachUserIds: [] }, 403);
  await a(route, { student, coachUserIds: [] });
  assert.equal((await sub('me')).students.length, 0);
  await a('gym/staff/status', { userId: sub.id, disabled: true });
  await primary(route, { student, coachUserIds: [sub.id] }, 403);
  assert.ok(!(await a('coach/gym-coaches')).coaches.some(row => row.id === sub.id));
  await a('gym/staff/status', { userId: sub.id, disabled: false });
  await sub('me', undefined, 401);
  sub = await api.login('floor-sub');
  await a(route, { student, coachUserIds: [sub.id] });
  const { token } = await api('mp/coach/login', { identifier: 'floor-sub', password });
  const mobile = createClient(base, { Authorization: 'Bearer ' + token });
  const day = '2026-12-16';
  for (const id of [hidden, outside]) {
    await mobile('mp/coach/bind-code', { student: id }, 403);
    await mobile('mp/coach/readiness', { student: id, day, level: 'good' }, 403);
  }
  const code = await mobile('mp/coach/bind-code', { student });
  assert.match(code.code, /^\d{6}$/);
  const mp = await api.mp('floor-learner');
  await mp('mp/auth/bind', { code: code.code });
  await mp('mp/coach/bind-code', { student }, 401);
  await mp('mp/coach/readiness', { student, day, level: 'good' }, 401);
  await verifyTraining(primary, sub, mobile, mp, student, outside);
  await primary('gym/students/reassign', { studentId: student, coachUserId: sub.id });
  assert.equal((await primary('me')).students.length, 0);
  const assigned = (await sub('me')).students[0];
  assert.equal(assigned.isSubstitute, false);
  assert.deepEqual(assigned.substituteCoaches, []);
  await verifyMemberships(api, a, b, sub, mp, student, db);
}

async function verifyMemberships(api, a, b, sub, mp, student, db) {
  const attach = 'gym/staff/attach';
  const input = { identifier: '13100000023', role: 'coach' };
  await sub(attach, input, 403);
  await b(attach, { ...input, identifier: 'verify-root' }, 404);
  await b(attach, { ...input, role: 'superadmin' }, 400);
  assert.equal((await b(attach, input)).staff.id, sub.id);
  await b(attach, { ...input, identifier: 'floor-sub' }, 409);
  const second = await api.login('floor-sub');
  assert.equal((await second('me')).memberships.length, 2);
  await b('gym/staff/reset-password', { userId: sub.id, newPassword: 'invalid' }, 403);
  await a('gym/staff/status', { userId: sub.id, disabled: true });
  assert.equal((await second('me')).activeGym.id, b.gymId);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id=? AND active_gym_id IS NOT NULL').get(sub.id).n, 0);
  await second('auth/coach/switch-gym', { gymId: a.gymId }, 403);
  await a('gym/staff/status', { userId: sub.id, disabled: false });
  await second('auth/coach/switch-gym', { gymId: a.gymId });
  await mp('mp/auth/bind', { code: (await b('coach/gym-join-code', {})).code });
  await mp('mp/auth/switch-gym', { gymId: a.gymId });
  const root = await api.login('verify-root');
  await root('admin/gyms/status', { gymId: a.gymId, status: 'suspended' });
  assert.equal((await second('me')).activeGym.id, b.gymId);
  assert.equal((await mp('mp/me')).activeMembership.gymId, b.gymId);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE active_gym_id=?').get(a.gymId).n, 0);
  await root('admin/gyms/status', { gymId: a.gymId, status: 'active' });
  await mp('mp/auth/switch-gym', { gymId: a.gymId });
  await a('coach/student/archive', { student, archived: true });
  assert.equal((await mp('mp/me')).activeMembership.gymId, b.gymId);
  const { id: another } = await a('students', { name: '已重新绑定' });
  await mp('mp/auth/bind', { code: (await a('coach/student/bind-code', { student: another })).code });
  const restored = await a('coach/student/archive', { student, archived: false });
  assert.equal(restored.unboundDueToConflict, true);
  assert.equal((await a('me')).students.find(row => row.id === student).bound, false);
  assert.equal((await mp('mp/me')).activeMembership.studentId, another);
  assert.ok((await a('day?student=' + student + '&day=2026-12-16')).feedback);
}

async function verifyTraining(primary, sub, mobile, mp, student, outside) {
  const day = '2026-12-16';
  const route = 'mp/coach/me?day=' + day;
  const roster = async () => (await mobile(route)).students[0];
  assert.equal((await roster()).status, '未排课');
  const profile = { weightKg: 72.5, injuryTags: ['左肩'], injuryNotes: '观察' };
  await primary('coach/profile', { student, profile });
  await mp('mp/readiness', { day, level: 'invalid' }, 400);
  await mp('mp/readiness', { day, level: 'tired', reasons: ['other'] }, 400);
  assert.equal((await mp('mp/readiness', { day, level: 'normal' })).score, 4);
  const fatigue = await mp('mp/readiness', { day, level: 'tired', reasons: ['sleep', 'mood'] });
  assert.deepEqual([fatigue.sleep, fatigue.fatigue, fatigue.soreness, fatigue.mood], [2, 3, 3, 2]);
  const tired = await mobile('mp/coach/readiness', { student, day, level: 'tired', note: '热身' });
  assert.deepEqual([tired.sleep, tired.fatigue, tired.soreness, tired.mood], [2, 2, 2, 3]);
  assert.equal(tired.lowAlert, true);
  const custom = (await sub('coach/exercises', { name: '场馆计时', muscles: ['腹'] })).exercise;
  const timed = { ...item, name: custom.name, unit: '秒', qty: 30, restSec: 120 };
  const priorDay = '2026-12-12';
  const prev = await sub.publish(student, priorDay, [item, timed, { ...item, name: '俯卧撑' }]);
  const entry = (reps, weight = null) => ({ done: true, reps, weight, unit: 'kg' });
  const result = await mp('mp/feedback', {
    day: priorDay, plan: prev, rpe: 8, note: '',
    setLogs: [[entry(10, 60)], [entry(30, 10)], [entry(12)]],
  });
  assert.ok(result.newPrs.some(row => row.kind === 'max_duration' && row.value === 30));
  const previous = await mp('mp/session-summary?day=' + priorDay);
  assert.deepEqual(previous.newPrs, result.newPrs);
  assert.equal(previous.totalDurationSec, 30);
  const nextDay = '2026-12-15';
  const nextPlan = await sub.publish(student, nextDay);
  await mp('mp/readiness', { day: '2026-12-14', level: 'good' });
  await mp('mp/feedback', { day: nextDay, plan: nextPlan, rpe: 7, note: '', setLogs: [[entry(8, 60)]] });
  const previousOnly = await mp('mp/analytics?range=week&day=' + nextDay);
  assert.equal(previousOnly.hasTimedWork, true);
  const items = [{ ...item, load: 75, loadUnit: '%1RM' }, timed, { ...item, name: '正握引体向上' }];
  const plan = await sub.publish(student, day, items);
  const pending = await roster();
  assert.equal(pending.status, '待训练');
  assert.equal(pending.isSubstitute, true);
  assert.equal(pending.bound, true);
  assert.equal(pending.lowReadiness, true);
  assert.equal(pending.readinessScore, tired.score);
  assert.deepEqual(pending.injuryTags, profile.injuryTags);
  const web = await sub('day?student=' + student + '&day=' + day);
  assert.equal(web.studentBodyWeightKg, profile.weightKg);
  assert.equal(web.previousPerformances['俯卧撑'].summary, '12次');
  assert.equal(web.previousPerformances[item.name].day, nextDay);
  assert.equal(web.previousPerformances[item.name].summary, '60kg × 8');
  const coachDay = await mobile('mp/coach/day?student=' + student + '&day=' + day);
  assert.equal(coachDay.studentProfile.injuryNotes, '观察');
  assert.equal(coachDay.isSubstitute, true);
  assert.equal(coachDay.readiness.note, '热身');
  const learnerDay = await mp('mp/day?day=' + day);
  for (const data of [learnerDay, coachDay]) {
    assert.equal(data.studentBodyWeightKg, 72.5);
    assert.equal(data.latestE1rms[item.name], 76);
    assert.equal(data.previousPerformances['俯卧撑'], undefined);
    assert.equal(data.previousPerformances[timed.name].day, priorDay);
  }
  const logs = createInitialSetLogs(items, null, null, {
    bodyWeightKg: learnerDay.studentBodyWeightKg, latestE1rms: learnerDay.latestE1rms,
  });
  const workout = { student, day, plan, rev: 0, setLogs: logs };
  await mobile('mp/coach/workout', workout);
  assert.equal((await roster()).status, '待训练');
  await sub('reschedule', { student, day, following: false, offset: 1 });
  logs[0][0].weight = 60;
  await mobile('mp/coach/workout', { ...workout, rev: 1 });
  assert.equal((await roster()).inProgress, true);
  assert.equal((await roster()).status, '训练中');
  await sub('reschedule', { student, day, following: false, offset: 1 }, 409);
  await mp('mp/session-summary?day=' + day, undefined, 404);
  await mp('mp/session-summary?day=' + day + '&student=' + outside, undefined, 403);
  const saved = await mobile('mp/coach/feedback', {
    ...workout, rev: 2, rpe: 8, setLogs: [[entry(8, 60)], [entry(45, 10)], [entry(10)]],
  });
  assert.equal((await roster()).status, '已完成');
  const summary = await mp('mp/session-summary?day=' + day);
  assert.equal(summary.id, saved.id);
  assert.equal(summary.day, day);
  assert.equal(summary.studentId, student);
  assert.equal(summary.studentName, '现场学员');
  assert.equal(summary.gymBrand.name, 'floor-a');
  assert.equal(summary.totalVolumeKg, 480);
  assert.equal(summary.totalDurationSec, 45);
  assert.equal(summary.completedSets, 3);
  assert.equal(summary.plannedSets, 3);
  assert.equal(summary.exercises[1].durationSec, 45);
  assert.equal(summary.isBodyweightOnly, false);
  assert.equal(summary.rpe, 8);
  assert.deepEqual(summary.newPrs, saved.newPrs);
  assert.deepEqual(summary.weeklyRing, saved.weeklyRing);
  assert.equal(summary.streakWeeks, saved.streakWeeks);
  const analytics = await mp('mp/analytics?range=week&day=' + day);
  assert.deepEqual(analytics.muscleComparison.map(row => row.group), MACRO_MUSCLE_GROUPS);
  const legs = analytics.muscleComparison.find(row => row.group === '臀腿');
  assert.deepEqual([legs.sets, legs.prevSets, legs.setsDelta], [2, 1, 1]);
  assert.deepEqual([legs.volumeKg, legs.prevVolumeKg, legs.volumeDeltaPct], [960, 600, 60]);
  const core = analytics.muscleComparison.find(row => row.group === '核心');
  assert.deepEqual([core.durationSec, core.prevDurationSec, core.durationDeltaSec], [45, 30, 15]);
  assert.equal(core.exercises[0].name, timed.name);
  assert.equal(core.volumeKg, 0);
  assert.equal(analytics.hasTimedWork, true);
  assert.deepEqual(analytics.divergenceAlerts.map(row => row.kind), ['overreporting', 'underreporting']);
  assert.equal(analytics.divergenceAlerts[0].performanceDrop, true);
  assert.equal(analytics.divergenceAlerts[1].newPr, true);
  const overview = await sub('coach/overview?day=' + day);
  assert.deepEqual(overview.divergenceAlerts, analytics.divergenceAlerts.toReversed());
  const later = '2026-12-17';
  const laterPlan = await sub.publish(student, later, [{ ...item, name: '俯卧撑' }]);
  await mp('mp/readiness', { day: later, level: 'good' });
  await mp('mp/feedback', { day: later, plan: laterPlan, rpe: 9, note: '', setLogs: [[entry(12)]] });
  assert.equal((await mp('mp/session-summary?day=' + later)).isBodyweightOnly, true);
  assert.equal((await mp('mp/analytics?range=week&day=' + later)).divergenceAlerts.at(-1).rpe, 9);
  assert.deepEqual((await mp('mp/analytics?range=month&day=2026-12-25')).divergenceAlerts, []);
}

async function verifyReferencesAndCycle(api) {
  const coach = await api.gym('ref-23');
  const other = await api.gym('ref-23-other');
  const { id: student } = await coach('students', { name: '周期学员' });
  const { id: outside } = await other('students', { name: '另一场馆' });
  const create = async name => (await coach('coach/exercises', { name })).exercise;
  const remove = 'coach/exercises/delete';
  const day = '2026-11-02';
  const draftMove = await create('草稿动作');
  const templateMove = await create('模板动作');
  const cycleMove = await create('周期动作');
  const draft = { student, rev: 0, day, items: [{ ...item, name: draftMove.name }] };
  await coach('draft', draft);
  const external = (await other('coach/exercises', { name: draftMove.name })).exercise;
  await other(remove, { id: external.id });
  await other(remove, { id: draftMove.id, force: true }, 404);
  assert.match((await coach(remove, { id: draftMove.id }, 409)).error, /草稿/);
  await coach(remove, { id: draftMove.id, force: true });
  await coach('draft', { ...draft, rev: 1, items: [{ ...item, name: templateMove.name }] });
  const template = await coach('coach/templates', { student, day, name: '场馆模板' });
  await coach('draft/delete', { student, day, rev: 2 });
  assert.match((await coach(remove, { id: templateMove.id }, 409)).error, /场馆模板/);
  await coach('coach/templates/delete', { template: template.id });
  await coach(remove, { id: templateMove.id });
  const { id: cycle } = await coach('coach/cycle/create', { student, start: day, weeks: 2, goal: '复盘' });
  const week = { student, cycle, idx: 0, rev: 0, days: [[{ ...item, name: cycleMove.name }], [], [], [], [], [], []] };
  await coach('coach/cycle/save', week);
  assert.match((await coach(remove, { id: cycleMove.id }, 409)).error, /周期/);
  await coach('coach/cycle/publish', { ...week, rev: 1 });
  const move = { student, day, offset: 6, following: false };
  const preview = await coach('reschedule', move);
  await coach('reschedule', { ...move, version: preview.version });
  const movedDay = '2026-11-08';
  const { plan } = await coach('day?student=' + student + '&day=' + movedDay);
  await coach('coach/feedback', {
    student, day: movedDay, plan: plan.id, rpe: 8, setLogs: [[{ done: true, reps: 10, weight: 60 }]],
  });
  await coach.publish(student, '2026-11-06');
  await coach.publish(student, '2026-11-09');
  await other.publish(outside, day);
  const { weeks } = await coach('coach/cycle/review?student=' + student + '&cycle=' + cycle);
  const result = weeks[0];
  assert.deepEqual([result.sessions, result.reported, result.planned, result.completed], [2, 1, 2, 1]);
  assert.deepEqual([result.volumeKg, result.rpe, result.topE1rms[0].e1rmKg], [600, 8, 80]);
  assert.equal(weeks[1].sessions, 0);
  const analytics = await coach('coach/student/analytics?student=' + student + '&range=week&day=' + movedDay);
  assert.equal(analytics.hasTimedWork, false);
  assert.equal(analytics.muscleComparison.at(-1).group, '其他');
  await coach('coach/student/archive', { student, archived: true });
  await coach(remove, { id: cycleMove.id });
}

async function verifyRateLimits(api) {
  const pending = hashPassword(password);
  assert.ok(pending instanceof Promise);
  const hash = await pending;
  assert.ok(await verifyPassword(password, hash));
  assert.equal(await verifyPassword('wrong', hash), false);
  const gym = await api.gym('limit-23');
  const mp = await api.mp('limit-learner');
  const code = (await gym('coach/gym-join-code', {})).code;
  const wrong = { identifier: 'limit-23', password: '' };
  const bind = 'mp/auth/bind';
  const login = 'auth/coach/login';
  const mobile = 'mp/coach/login';
  for (let index = 0; index < 2; index++) {
    await api(login, wrong, 401);
    await mp(bind, { code: 'FAILED' }, 400);
  }
  await api(mobile, { identifier: 'limit-23', password });
  await mp(bind, { code });
  for (let index = 0; index < 20; index++) {
    await api(index % 2 ? login : mobile, wrong, 401);
    await mp(bind, { code: 'BAD00' + (index % 10) }, 400);
  }
  await api(login, wrong, 429);
  await api(mobile, wrong, 429);
  await mp(bind, { code }, 429);
  const other = await api.mp('limit-independent');
  await other(bind, { code });
  await api.login('floor-primary');
}

export default async function verify(api, base, dir) {
  verifyDefaults();
  assert.match(path.basename(dir), /^\.tmp-verify-/);
  const db = new DatabaseSync(path.join(dir, 'studio.sqlite'), { readOnly: true });
  try {
    await verifyAccess(api, base, db);
    await verifyReferencesAndCycle(api);
    await verifyRateLimits(api);
  } finally {
    db.close();
  }
}
