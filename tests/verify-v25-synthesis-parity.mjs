import assert from 'node:assert/strict';
import { createClient, item, password } from './support.mjs';

const day = '2026-12-14';
const end = '2026-12-20';
const roster = 'me?day=' + day;
const range = (student, start = day, last = end) => `?student=${student}&start=${start}&end=${last}`;

async function login(api, base, identifier, pass = password) {
  const result = await api('mp/coach/login', { identifier, password: pass });
  assert.equal(result.isSuperadmin, false);
  assert.equal(result.user.isSuperadmin, false);
  const bearer = createClient(base, { Authorization: 'Bearer ' + result.token });
  await bearer('admin/gyms', undefined, 403);
  return (action, body, status) => bearer('mp/coach/' + action, body, status);
}

async function verifyStaff(api, base, web, other, admin) {
  const staff = { role: 'coach', displayName: '带课教练', username: 'v25-coach', password };
  const { staff: coach } = await admin('gym/staff/create', { ...staff, phone: '   ' });
  assert.equal(coach.phone, null);
  await admin('gym/staff/create', staff, 409);
  const deputy = { ...staff, username: 'v25-deputy', role: 'gym_admin', phone: '' };
  await admin('gym/staff/create', deputy, 403);
  const { staff: second } = await web('gym/staff/create', { ...deputy, role: 'coach' });
  assert.equal(second.phone, null);
  await web('gym/staff/create', { ...staff, username: 'v25-num', phone: staff.username }, 409);
  const withPhone = { ...staff, username: 'v25-num', phone: ' 13800000025 ' };
  await admin('gym/staff/create', withPhone);
  await admin('gym/staff/create', { ...staff, username: '13800000025' }, 409);
  await admin('gym/staff/create', { ...withPhone, username: 'v25-other-num' }, 409);
  assert.equal((await admin('gym/staff')).staff.length, 4);
  const original = await login(api, base, staff.username);
  const userId = coach.userId;
  await admin('gym/staff/status', { userId, disabled: true });
  await original(roster, undefined, 401);
  assert.ok(!(await admin(roster)).coaches.some(row => row.id === userId));
  await admin('gym/staff/status', { userId, disabled: false });
  await original(roster, undefined, 401);
  const beforeReset = await login(api, base, staff.username);
  const newPassword = 'Reset!only2026';
  await admin('gym/staff/reset-password', { userId, newPassword });
  await beforeReset('gym/staff', undefined, 401);
  const mobile = await login(api, base, staff.username, newPassword);
  await admin('gym/staff/status', { userId: other.id, disabled: true }, 403);
  await admin('gym/staff/reset-password', { userId: other.id, newPassword }, 403);
  await api.staff(other, 'v25-attached');
  const { staff: attached } = await admin('gym/staff/attach', { identifier: 'v25-attached', role: 'coach' });
  await admin('gym/staff/reset-password', { userId: attached.userId, newPassword }, 403);
  await admin('gym/settings', { slogan: '训练与习惯', defaultWeeklyGoal: 2 });
  assert.deepEqual(await admin('gym/settings'), await web('gym/settings'));
  assert.equal((await other('gym/settings')).gym.slogan, '');
  for (const path of ['gym/staff', 'gym/settings']) await mobile(path, undefined, 403);
  for (const path of ['settings', 'staff/create', 'staff/attach', 'staff/status', 'staff/reset-password', 'students/reassign']) {
    await mobile('gym/' + path, {}, 403);
  }
  await mobile('admin/gyms', undefined, 404);
  return { mobile, userId, deputyId: second.userId };
}

async function verifyRoster({ api, web, mobile, admin, userId, deputyId, outside, other }) {
  const { id: student } = await mobile('students', { name: '新学员' });
  const { id: hidden } = await admin('students', { name: '其他教练学员' });
  const me = await mobile(roster);
  assert.equal(me.gymRole, 'coach');
  assert.equal(me.user.id, userId);
  assert.equal(me.activeGym.id, web.gymId);
  assert.equal(me.memberships.length, 1);
  assert.deepEqual(me.coaches, (await mobile('gym-coaches')).coaches);
  assert.deepEqual(me.students.map(row => row.id), [student]);
  assert.equal(me.students[0].weeklyGoal, 2);
  const profileRev = me.students[0].profileRev;
  await mobile('student/update', { student, name: '学员甲', weeklyGoal: 1, profileRev });
  await mobile('student/update', { student, weeklyGoal: 3, profileRev }, 409);
  const profile = await mobile('profile?student=' + student);
  await mobile('profile', { student, profileRev: profile.profileRev, profile: { isMinor: true } });
  await mobile('student/coaches', { student, coachUserIds: [other.id] }, 403);
  await mobile('student/coaches', { student, coachUserIds: [deputyId] });
  const [learner] = (await mobile(roster)).students;
  assert.equal(learner.isMinor, true);
  assert.equal(learner.coachUserId, userId);
  assert.equal(learner.coachName, '带课教练');
  assert.equal(learner.substituteCoaches[0].id, deputyId);
  assert.match((await mobile('gym-join-code', {})).code, /^\d{6}$/);
  await mobile('gym-join-code', { coachUserId: deputyId }, 403);
  await api.bind(web, student, 'v25-bind');
  await mobile('student/unbind', { student });
  assert.equal((await mobile(roster)).students[0].bound, false);
  await mobile('student/archive', { student, archived: true });
  const archived = await mobile(roster);
  assert.equal(archived.students.length, 0);
  assert.equal(archived.archivedStudents[0].id, student);
  await mobile('student/archive', { student, archived: false });
  await mobile('gym/students/reassign', { studentId: student, coachUserId: deputyId }, 403);
  await admin('gym/students/reassign', { studentId: outside, coachUserId: userId }, 403);
  await admin('gym/students/reassign', { studentId: student, coachUserId: other.id }, 403);
  await admin('gym/students/reassign', { studentId: student, coachUserId: deputyId });
  assert.equal((await mobile(roster)).students.length, 0);
  await admin('gym/students/reassign', { studentId: student, coachUserId: userId });
  for (const id of [outside, hidden]) {
    await mobile('synthesis' + range(id), undefined, 403);
    await mobile('analytics?student=' + id + '&day=' + day, undefined, 403);
    await mobile('calendar?student=' + id + '&day=' + day, undefined, 403);
    await mobile('cycle/list?student=' + id, undefined, 403);
    await mobile('draft', { student: id, day, rev: 0, items: [item] }, 403);
    await mobile('publish', { student: id, day, rev: 0 }, 403);
    await mobile('student/update', { student: id, name: '越权' }, 403);
    await mobile('student/archive', { student: id, archived: true }, 403);
    await mobile('teams/create', { name: '越权', members: [id] }, 403);
  }
  await web('coach/student/synthesis' + range(outside), undefined, 403);
  for (const action of ['students', 'draft', 'publish', 'cycle/save', 'gym/staff/create']) {
    await mobile(action, undefined, 405);
  }
  for (const action of ['synthesis', 'analytics', 'calendar', 'overview', 'gym/staff']) {
    await mobile(action, {}, 405);
  }
  return { student, hidden };
}

async function verifyProgramming({ mobile, web, other, outside, student, hidden }) {
  const { exercise } = await mobile('exercises', { name: '前臂控制练习', muscles: ['前臂'] });
  assert.equal((await mobile('exercises')).exercises[0].id, exercise.id);
  const me = await mobile(roster);
  assert.ok(me.moves.includes(exercise.name));
  assert.deepEqual(me.customExercises, [exercise]);
  await mobile('exercises/delete', { id: exercise.id });
  const base = { student, day, rev: 0, items: [item] };
  const { rev } = await mobile('draft', base);
  await mobile('draft', base, 409);
  const calendar = 'calendar?student=' + student + '&day=' + day;
  assert.equal((await mobile(calendar)).days[0].dirty, true);
  const { id: template } = await mobile('templates/create', { student, day, name: '基础' });
  await mobile('templates/update', { template, name: '基础更新' });
  await mobile('publish', { student, day, rev });
  assert.deepEqual(await mobile(calendar), await web(calendar));
  const targetDay = '2026-12-15';
  const copied = await mobile('draft/copy', { student, sourceDay: day, targetDay, rev: 0 });
  await mobile('draft/delete', { student, day: targetDay, rev: copied.rev });
  await mobile('draft/import-template', { student, day: targetDay, templateId: template, rev: 0 });
  await other('draft/import-template', { student: outside, day, templateId: template, rev: 0 }, 404);
  const { id: team } = await mobile('teams/create', { name: '团队', members: [student] });
  await mobile('teams/update', { team, name: '小组', members: [student] });
  const resources = await mobile('resources');
  assert.equal(resources.teams[0].name, '小组');
  assert.equal(resources.templates[0].name, '基础更新');
  const distribution = { team, template, day: '2026-12-16' };
  assert.deepEqual((await mobile('distribute', distribution)).published, [student]);
  assert.deepEqual((await mobile('distribute', distribution)).skipped, [student]);
  await other('coach/distribute', distribution, 404);
  const once = { template, day: '2026-12-28' };
  for (const members of [undefined, [], [student, student], ['1'], [1.5], Array.from({ length: 201 }, (_, i) => i + 1)]) {
    await mobile('distribute', { ...once, members }, 400);
  }
  await mobile('distribute', { ...once, members: [student], team }, 400);
  for (const id of [outside, hidden]) {
    await mobile('distribute', { ...once, members: [student, id] }, 403);
  }
  assert.deepEqual((await mobile('distribute', { ...once, members: [student] })).published, [student]);
  const webBatch = { template, day: '2026-12-29', members: [student, hidden] };
  assert.deepEqual((await web('coach/distribute', webBatch)).published, webBatch.members);
  assert.deepEqual((await web('coach/resources')).teams, resources.teams);
  await mobile('teams/delete', { team });
  await mobile('templates/delete', { template });
  assert.deepEqual(await mobile('resources'), { teams: [], templates: [] });
  const overview = await mobile('overview?day=' + day);
  assert.equal(overview.totalStudents, 1);
  assert.equal(overview.pendingToday, 1);
  const { plan } = await mobile('day?student=' + student + '&day=' + day);
  await mobile('feedback', {
    student, day, plan: plan.id, rev: 0,
    setLogs: [[{ done: true, weight: null, unit: 'kg', reps: null }]],
  });
  const report = await mobile('synthesis' + range(student));
  assert.equal(report.student.defaultRecipient, 'guardian');
  assert.equal(report.gymBrand.slogan, '训练与习惯');
  assert.equal(report.overview.sessionsPlanned, 2);
  assert.equal(report.overview.plannedSets, 2);
  assert.equal(report.overview.setCompletionPct, 50);
  assert.equal(report.overview.adherencePct, 100);
  assert.equal(report.overview.streakWeeks, 1);
  assert.deepEqual(report.liftHighlights, []);
  assert.equal(report.loadSeries[0].rpe, null);
  assert.deepEqual(report.milestones, []);
  const trend = await mobile(`analytics?student=${student}&range=week&day=${end}`);
  assert.equal(trend.personalRecords[0].value, item.qty);
  assert.deepEqual(trend.loadSeries, report.loadSeries);
}

async function verifyCycle({ mobile, admin, student, hidden }) {
  const start = '2027-01-04';
  const { id: cycle } = await mobile('cycle/create', { student, start, goal: '力量基础', weeks: 2 });
  assert.equal((await mobile('cycle/list?student=' + student)).cycles[0].id, cycle);
  const week = { student, cycle, idx: 0, rev: 0, days: [[item], [], [], [], [], [], []] };
  const { rev } = await mobile('cycle/save', week);
  const query = `?student=${student}&cycle=${cycle}`;
  assert.equal((await mobile('cycle/load' + query + '&idx=0')).rev, rev);
  await mobile('cycle/publish', week, 409);
  await mobile('cycle/publish', { ...week, rev });
  const note = '继续巩固';
  await mobile('cycle/confirm-review', { student, cycle, note, reviewRev: 0 });
  const { version } = await mobile('cycle/preview-report' + query);
  const path = 'synthesis' + range(student, start, '2027-01-17') + '&cycle=' + cycle;
  const preview = await mobile(path);
  assert.deepEqual(preview.cycle, { id: cycle, start, goal: '力量基础', weeks: 2, note, version, sent: false });
  assert.equal(preview.weeklyRhythm.length, 2);
  assert.equal(preview.weeklyRhythm[1].completedSessions, 0);
  await admin('synthesis' + range(hidden) + '&cycle=' + cycle, undefined, 403);
  await mobile('cycle/send-report', { student, cycle, version: 'stale' }, 409);
  await mobile('cycle/send-report', { student, cycle, version: preview.cycle.version });
  assert.equal((await mobile(path)).cycle.sent, true);
}

async function verifySynthesis({ mobile, web }) {
  const { id: student } = await mobile('students', { name: '体能测试' });
  const report = 'synthesis' + range(student);
  const empty = await mobile(report);
  assert.deepEqual(empty.liftHighlights, []);
  assert.equal(empty.overview.volumeDeltaPct, null);
  assert.equal(empty.weeklyRhythm[0].avgRpe, null);
  for (const [start, last] of [
    ['2026-02-29', end], [day, '2026-13-01'], [end, day], ['2024-01-01', '2025-01-01'], ['', end],
  ]) {
    await mobile('synthesis' + range(student, start, last), undefined, 400);
  }
  const leap = await mobile('synthesis' + range(student, '2024-01-01', '2024-12-31'));
  assert.equal(leap.priorStartDay, '2022-12-31');
  const entries = [
    { name: '杠铃卧推', load: 50, reps: 8 },
    { name: '俯卧撑', setLogs: Array(5).fill({ done: true, reps: 12 }) },
    { name: '推肩', reps: 10 },
    { name: '平板支撑', unit: '秒', reps: 30 },
  ];
  const log = (date, rpe, exercises = entries) => mobile('adhoc/save', {
    student, day: date, entries: exercises, rpe, confirm: true,
  });
  await log('2026-12-07', 9);
  await log(day, 7);
  const test = { student, metric: '纵跳', unit: 'cm', condition: '原地', day, score: 25, note: '基线' };
  await mobile('assessments/create', test);
  await mobile('assessments/create', { ...test, metric: '垂直跳', day: end, score: 30, note: '复测' });
  await mobile('assessments/create', { ...test, condition: '助跑', score: 40 });
  await mobile('aliases/set', { scope: 'assessment', student, aliasName: '纵跳', canonicalName: '垂直跳' });
  await mobile('assessments/create', { ...test, unit: 'm', score: 0.25 });
  const sprint = { ...test, metric: '30米跑', condition: '站立', unit: '秒', score: 6 };
  await mobile('assessments/create', sprint);
  await mobile('assessments/create', { ...sprint, day: end, score: 5.96 });
  const result = await mobile(report);
  assert.deepEqual(result, await web('coach/student/synthesis' + range(student)));
  assert.deepEqual(result, await mobile(report));
  assert.equal(result.priorStartDay, '2026-12-07');
  assert.equal(result.priorEndDay, '2026-12-13');
  const { overview, liftHighlights, muscleBalance, milestones, assessments } = result;
  assert.equal(overview.totalVolumeKg, 400);
  assert.equal(overview.priorVolumeKg, 400);
  assert.equal(overview.volumeDeltaPct, 0);
  assert.equal(overview.rpeDelta, -2);
  assert.equal(overview.sessionsPlanned, 0);
  assert.equal(overview.completedSets, 8);
  assert.equal(overview.plannedSets, 0);
  assert.equal(overview.activeDays, 1);
  assert.equal(overview.adherencePct, 50);
  assert.equal(liftHighlights.length, 4);
  assert.equal(new Set(liftHighlights.map(row => row.name)).size, 4);
  assert.deepEqual(liftHighlights.find(row => row.name === '杠铃卧推'), {
    name: '杠铃卧推', kind: 'max_weight', unit: 'kg', reps: 8,
    priorValue: 50, priorDay: '2026-12-07', currentValue: 50, currentDay: day, delta: 0,
  });
  assert.equal(liftHighlights.find(row => row.name === '俯卧撑').kind, 'max_reps');
  assert.equal(muscleBalance.ratios.pushSets, 7);
  assert.equal(muscleBalance.ratios.pushPullRatio, null);
  assert.equal(muscleBalance.ratios.pushPullStatus, '推偏多');
  assert.equal(muscleBalance.ratios.upperLowerStatus, '上肢偏多');
  assert.deepEqual(muscleBalance.groups.map(row => row.group), ['腿部', '背部', '胸部', '肩部', '手臂', '核心']);
  const core = muscleBalance.groups[5];
  assert.deepEqual([core.prevDurationSec, core.durationSec, core.sharePct], [30, 30, 12.5]);
  assert.equal(assessments.length, 4);
  const jump = assessments.find(row => row.metric === '垂直跳' && row.unit === 'cm' && row.condition === '原地');
  assert.deepEqual([jump.count, jump.delta, jump.deltaPct], [2, 5, 20]);
  assert.deepEqual(jump.points.map(row => row.note), ['基线', '复测']);
  assert.ok(milestones.some(row => row.name === '垂直跳' && row.delta === 5));
  assert.deepEqual(milestones.map(row => row.kind), ['assessment', 'assessment']);
  assert.ok(milestones.some(row => row.name === '30米跑' && row.delta === -0.04));
  const race = assessments.find(row => row.metric === sprint.metric);
  assert.deepEqual([race.firstScore, race.latestScore, race.delta, race.deltaPct], [6, 5.96, -0.04, -0.7]);
  const trend = await mobile(`analytics?student=${student}&range=week&day=${end}`);
  for (const response of [trend, result]) {
    assert.doesNotMatch(JSON.stringify(response), /"(radar|deduction|ratedOutput|priorEfficiencyIndex|efficiency\w*)":/);
    assert.deepEqual(Object.keys(response.loadSeries[0]).sort(), ['day', 'label', 'rpe', 'sessions', 'sets', 'volumeKg']);
  }
  assert.deepEqual(trend.loadSeries, result.loadSeries);
  assert.deepEqual(trend.muscleRatios, muscleBalance.ratios);

  const close = { ...sprint, metric: '400米跑', score: 65 };
  await mobile('assessments/create', close);
  await mobile('assessments/create', { ...close, day: end, score: 64.999 });
  const tiny = (await mobile(report)).assessments.find(row => row.metric === close.metric);
  assert.equal(tiny.delta, 0);
  assert.equal(tiny.deltaPct, 0);

  await log('2026-12-21', 9);
  const tired = await mobile('synthesis' + range(student, '2026-12-21', '2026-12-27'));
  assert.equal(tired.overview.rpeDelta, 2);
  const oneDay = date => mobile('synthesis' + range(student, date, date));
  const bodyweight = [{ name: '俯卧撑', reps: 12 }, { name: '平板支撑', unit: '秒', reps: 45 }];
  await log('2026-12-22', 8, bodyweight);
  await log('2026-12-23', 8, bodyweight);
  assert.ok((await oneDay('2026-12-23')).liftHighlights.every(row => row.delta === 0));
  await log('2026-12-24', 8, [...bodyweight, { name: '弹力带划船', reps: 8 }]);
  const progressive = await oneDay('2026-12-24');
  assert.equal(progressive.overview.totalVolumeKg, 0);
  assert.equal(progressive.liftHighlights.at(-1).priorValue, null);
  assert.equal(progressive.muscleBalance.ratios.pushPullStatus, '均衡');
  await log('2026-12-25', 7, [{ name: '硬拉', load: 60, reps: 5 }]);
  await log('2026-12-26', 7, [{ name: '硬拉', load: 65, reps: 5 }]);
  const heavier = await oneDay('2026-12-26');
  assert.equal(heavier.overview.rpeDelta, 0);
  assert.equal(heavier.overview.volumeDeltaPct, 8.3);
  assert.deepEqual(heavier.milestones.map(row => [row.metric, row.delta]), [['max_weight', 5]]);
  await log('2026-12-27', 7, [{ name: '硬拉', load: 65, reps: 8 }]);
  const moreReps = await oneDay('2026-12-27');
  assert.deepEqual(moreReps.milestones.map(row => row.metric), ['e1rm']);
  assert.ok(moreReps.milestones[0].delta > 0);
  assert.equal(moreReps.liftHighlights[0].kind, 'e1rm');
  const recent = await mobile('overview?day=2026-12-27');
  assert.deepEqual(recent.recentPrs.filter(row => row.id === student && row.exercise === '硬拉')
    .map(row => row.kind), ['e1rm']);
  for (let index = 1; index <= 17; index++) {
    await log('2027-02-' + String(index).padStart(2, '0'), 7, [
      { name: '平板支撑', unit: '秒', reps: 30 + index },
    ]);
  }
  const first = '2027-02-01';
  const short = await mobile('synthesis' + range(student, first, '2027-02-16'));
  assert.equal(short.loadSeries.length, 16);
  assert.equal(short.loadSeries[1].sets, 1);
  const long = await mobile('synthesis' + range(student, first, '2027-02-17'));
  assert.deepEqual(long.loadSeries.map(row => row.sessions), [7, 7, 3]);
  assert.equal(long.overview.streakWeeks, 3);
  assert.ok(long.milestones.some(row => row.kind === 'exercise' && row.value === 47));
  assert.ok(long.milestones.length <= 4);
  const month = await mobile('synthesis' + range(student, first, '2027-02-28'));
  assert.deepEqual(month.liftHighlights, [{
    name: '平板支撑', kind: 'max_duration', unit: '秒', reps: null,
    priorDay: first, priorValue: 31, currentDay: '2027-02-17', currentValue: 47, delta: 16,
  }]);

  await log('2027-03-01', 7, [{ name: '硬拉', load: 70, reps: 5 }]);
  await log('2027-03-21', 7, [{
    name: '硬拉',
    setLogs: [3, 6, 4].map(reps => ({ done: true, weight: 75, unit: 'kg', reps })),
  }]);
  const march = await mobile('synthesis' + range(student, '2027-03-01', '2027-03-31'));
  assert.deepEqual(march.liftHighlights, [{
    name: '硬拉', kind: 'max_weight', unit: 'kg', reps: 6,
    priorDay: '2027-03-01', priorValue: 70, currentDay: '2027-03-21', currentValue: 75, delta: 5,
  }]);
}

export default async function verify(api, base) {
  const web = await api.gym('v25-gym');
  const other = await api.gym('v25-outside');
  const { id: outside } = await other('students', { name: '外馆' });
  const admin = await login(api, base, 'v25-gym');
  await api('mp/coach/login', { identifier: 'verify-root', password }, 403);
  assert.equal((await admin(roster)).gymRole, 'gym_admin');
  await api('mp/coach/gym/staff', undefined, 401);
  await web('mp/coach/synthesis' + range(outside), undefined, 401);
  const learner = await api.mp('v25-learner');
  await learner('mp/coach/gym/staff', undefined, 401);
  await learner('mp/coach/synthesis' + range(outside), undefined, 401);
  const staff = await verifyStaff(api, base, web, other, admin);
  const context = { api, web, other, outside, admin, ...staff };
  const students = await verifyRoster(context);
  await verifyProgramming({ ...context, ...students });
  await verifyCycle({ ...context, ...students });
  await verifySynthesis(context);
}
