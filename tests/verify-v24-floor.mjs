import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createSqliteAdapter } from '../server/db-sqlite.mjs';
import { schema } from '../server/schema.mjs';
import { createClient, item, password } from './support.mjs';

const start = '2026-12-14';
const second = '2026-12-15';
const end = '2026-12-16';
const firstName = '直记深蹲';
const canonical = '徒手深蹲';

async function verifyUpgrade(dir) {
  const folder = path.join(dir, 'v23-upgrade');
  fs.mkdirSync(folder);
  const old = new DatabaseSync(path.join(folder, 'studio.sqlite'));
  const legacy = schema()
    .replace(/  instance_id TEXT,\n/, '')
    .replace(/,\n  reopen_meta TEXT/, '')
    .replace(/  coach_note TEXT NOT NULL DEFAULT '',\n  submit_id TEXT,\n/, '')
    .replace(/  kind TEXT NOT NULL DEFAULT 'scheduled'.*\n/, '')
    .replace(/  condition TEXT NOT NULL DEFAULT ''[\s\S]*?PRIMARY KEY\(student, metric, unit, condition, day\)/,
      '  PRIMARY KEY(student, metric, unit, day)')
    .replace(/CREATE TABLE IF NOT EXISTS exercise_aliases[\s\S]*?idx_stage_summaries_student[^;]+;/, '');
  assert.equal(legacy.match(/CREATE TABLE IF NOT EXISTS/g).length, 23);
  old.exec(legacy);
  old.exec(`
    INSERT INTO gyms(id,slug,name,created_at) VALUES(1,'v23','测试馆','2026-12-01');
    INSERT INTO users(id,display_name,created_at) VALUES(1,'教练','2026-12-01');
    INSERT INTO students(id,gym_id,coach_user_id,name,created_at) VALUES(1,1,1,'学员','2026-12-01');
    INSERT INTO plans VALUES(1,1,'2026-12-01',1,'[]');
    INSERT INTO assessments VALUES(1,'2026-12-01','摸高','cm',42);
  `);
  old.close();
  for (let pass = 0; pass < 2; pass++) {
    const db = createSqliteAdapter(folder);
    try {
      assert.equal((await db.one("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table'")).n, 25);
      assert.equal((await db.one('SELECT kind FROM plans')).kind, 'scheduled');
      const test = await db.one("SELECT * FROM assessments WHERE condition=''");
      assert.deepEqual([test.score, test.note], [42, '']);
      assert.equal(await db.one('PRAGMA foreign_key_check'), undefined);
      assert.ok(await db.one("SELECT name FROM sqlite_master WHERE name='assessments_student_day'"));
      if (!pass) {
        await db.run(`INSERT INTO assessments(student,day,metric,unit,score,condition)
          VALUES(1,'2026-12-01','摸高','cm',44,'助跑')`);
      }
      assert.equal((await db.all('SELECT * FROM assessments')).length, 2);
    } finally {
      db.close();
    }
  }
  const backups = path.join(folder, 'backups');
  const files = fs.readdirSync(backups);
  assert.equal(files.length, 1);
  const copy = new DatabaseSync(path.join(backups, files[0]), { readOnly: true });
  try {
    assert.equal(copy.prepare('SELECT score FROM assessments').get().score, 42);
    assert.equal(copy.prepare('PRAGMA table_info(assessments)').all().length, 5);
    assert.equal(copy.prepare('PRAGMA table_info(plans)').all().length, 5);
  } finally {
    copy.close();
  }
}

async function verifyFloor({ coach, mobile, student, mp, other, outsider }) {
  const direct = 'coach/adhoc/save';
  const query = `?student=${student}&day=${start}`;
  const entries = [
    { name: firstName, load: 50, reps: 6, note: '  稳定  ' },
    { name: '侧向支撑', unit: '秒', setLogs: [{ done: true, reps: 30 }, { done: true, reps: 40 }] },
    { name: '空白实绩', note: '仅观察' },
  ];
  const request = { student, day: start, entries, confirm: false };
  await outsider(direct, request, 403);
  await mobile('mp/' + direct, { ...request, student: other }, 403);
  await coach(direct, { ...request, entries: [] }, 400);
  await coach(direct, { ...request, entries: Array(31).fill(entries[0]) }, 400);
  await coach(direct, { ...request, day: '2026-02-29' }, 400);
  await coach(direct, { ...request, entries: [{ name: '失败回滚', reps: 3 }], confirm: true, rpe: 11 }, 400);
  assert.equal((await coach('day' + query)).plan, null);
  const saved = await mobile('mp/' + direct, request);
  assert.equal(saved.plan.kind, 'adhoc');
  assert.equal(saved.workout.source, 'coach');
  assert.equal(saved.plan.items[0].cue, '稳定');
  assert.equal(saved.plan.items[0].load, undefined);
  assert.ok(saved.plan.items.every(row => row.adHoc));
  assert.equal(saved.feedback, null);
  assert.equal(saved.workout.setLogs[0][0].done, true);
  assert.equal(saved.workout.setLogs[1].length, 2);
  const pending = await coach('day' + query);
  assert.equal(pending.draft, null);
  assert.deepEqual(pending.workout, saved.workout);
  assert.equal((await mp('mp/day?day=' + start)).plan.kind, 'adhoc');
  assert.equal((await mobile('mp/coach/day' + query)).plan.kind, 'adhoc');
  const trend = 'mp/analytics?range=week&day=' + start;
  assert.equal((await mp(trend)).weeklyRing.completedSessions, 0);
  await coach(direct, { ...request, rev: 0 }, 409);
  const result = await coach(direct, {
    ...request, plan: saved.plan.id, rev: saved.plan.rev, workoutRev: saved.workout.rev,
    confirm: true, note: '现场记录', rpe: 7,
  });
  assert.equal(result.feedback.source, 'coach');
  assert.equal(result.feedback.note, '现场记录');
  assert.equal(result.weeklyRing.plannedSets, 0);
  assert.equal(result.weeklyRing.completedSessions, 1);
  assert.equal(result.streakWeeks, 1);
  assert.ok(result.newPrs.some(pr => pr.kind === 'e1rm' && pr.value === 60));
  assert.ok(!result.newPrs.some(pr => pr.exercise === '空白实绩'));
  const day = await mp('mp/day?day=' + start);
  assert.equal(day.feedback.id, result.feedback.id);
  assert.equal(day.workout, null);
  assert.equal((await coach('day' + query)).draft, null);
  const { exercises } = await coach('coach/exercises');
  assert.equal(exercises.filter(row => row.name === firstName && row.category === 'custom').length, 1);
  assert.ok(!exercises.some(row => row.name === '失败回滚'));
  assert.equal((await outsider('coach/exercises')).exercises.length, 0);
  const summary = await mp('mp/session-summary?day=' + start);
  assert.equal(summary.isMinor, true);
  assert.equal(summary.plannedSets, 0);
  assert.equal(summary.totalVolumeKg, 300);
  const stats = await mp(trend);
  assert.equal(stats.volumeSeries[0].value, 300);
  assert.equal(stats.e1rmSeries[0].value, 60);
  assert.ok(stats.personalRecords.some(pr => pr.value === 40 && pr.kind === 'max_duration'));
  assert.equal((await coach('coach/overview?day=' + start)).completedToday, 1);
  await coach(direct, request, 409);
  await coach('coach/floor/append', { student, day: start, entry: entries[0] }, 409);
  const previous = await coach(`day?student=${student}&day=${second}`);
  assert.equal(previous.previousPerformances[firstName].summary, '50kg × 6');
  await mobile('mp/' + direct, {
    student, day: second, entries: [{ name: canonical, load: 55, reps: 6 }], confirm: true,
  });
}

async function verifyAppend({ coach, mobile, student, mp, other, admin }) {
  const query = `day?student=${student}&day=${end}`;
  const plan = await coach.publish(student, end, [{ ...item, sets: 2, load: 55, loadUnit: 'kg' }]);
  await admin.publish(other, end);
  const peer = `day?student=${other}&day=${end}`;
  const beforePeer = await admin(peer);
  const base = { student, day: end, plan };
  const setLogs = [[{ done: true, weight: 52, reps: 7 }, { done: false, weight: 54, reps: 8 }]];
  await mp('mp/workout', { day: end, plan, rev: 0, setLogs });
  const before = await coach(query);
  const entry = { name: '加记动作', reps: 9, load: 10 };
  await coach('coach/adhoc/save', { ...base, entries: [entry] }, 409);
  const added = await mobile('mp/coach/floor/append', { ...base, entry });
  assert.equal(added.plan.kind, 'scheduled');
  assert.ok(added.plan.rev > before.plan.rev);
  assert.deepEqual(added.plan.items[0], before.plan.items[0]);
  assert.equal(added.plan.items[1].adHoc, true);
  assert.deepEqual(added.workout.setLogs[0], before.workout.setLogs[0]);
  assert.equal(added.workout.setLogs[1][0].done, true);
  assert.deepEqual(await admin(peer), beforePeer);
  assert.deepEqual((await coach(query)).draft, before.draft);
  await coach('coach/floor/append', { ...base, entry }, 409);
  await coach('publish', { student, day: end, rev: before.draft.rev }, 409);
  await coach('coach/feedback', {
    student, day: end, plan: added.plan.id, rev: added.workout.rev, setLogs: added.workout.setLogs,
  });
  const summary = await mp('mp/session-summary?day=' + end);
  assert.equal(summary.plannedSets, 2);
  assert.equal(summary.exercises[1].plannedSets, 0);
  assert.equal(summary.weeklyRing.plannedSets, 2);
  assert.equal(summary.weeklyRing.completedTargets, 1);
  assert.equal(summary.weeklyRing.setPct, 50);
  assert.equal(summary.weeklyRing.completedSessions, 3);
  assert.equal(summary.totalVolumeKg, 454);
  const extraDay = '2026-12-18';
  const extra = await coach('coach/adhoc/save', { student, day: extraDay, entries: [entry] });
  const appended = await coach('coach/floor/append', {
    student, day: extraDay, plan: extra.plan.id, entry: { name: '未开始' },
  });
  assert.equal(appended.plan.kind, 'adhoc');
  assert.equal(appended.workout.setLogs[1][0].done, false);
  assert.deepEqual(appended.workout.setLogs[0], extra.workout.setLogs[0]);
}

async function verifyAssessments({ coach, mobile, student, mp, outsider }) {
  const test = { student, day: start, metric: '纵跳', unit: 'cm', condition: '原地', score: 42, note: '赤足' };
  const route = 'mp/coach/assessments/';
  const history = route + 'history?student=' + student;
  await mobile(route + 'create', { ...test, condition: ' 原地 ', note: ' 赤足 ' });
  await mobile(route + 'create', { ...test, note: '穿鞋' }, 409);
  await mobile(route + 'create', { ...test, condition: '长'.repeat(41) }, 400);
  await mobile(route + 'create', { ...test, note: '长'.repeat(121) }, 400);
  const running = { ...test, condition: '助跑', score: 48 };
  await coach('coach/assessments/create', running);
  await mobile(route + 'update', { ...running, expectedScore: 48, score: 49, note: '更新' });
  const { rows } = await mobile(history);
  assert.equal(rows.length, 2);
  assert.equal(rows.find(row => row.condition === '助跑').score, 49);
  assert.equal(rows.find(row => row.condition === '原地').note, '赤足');
  await mobile(route + 'delete', { ...running, expectedScore: 49, expectedNote: '赤足' }, 409);
  await mobile(route + 'delete', { ...running, expectedScore: 49, expectedNote: '更新' });
  assert.equal((await mobile(history)).rows.length, 1);
  await mobile(route + 'create', running);
  await mobile(route + 'create', { ...test, metric: '垂直跳', day: second, score: 45 });
  await mobile(route + 'create', { ...test, metric: '跳远', unit: 'm', score: 2 });
  await outsider('coach/assessments/create', test, 403);
  const report = await coach(`coach/personal-report?student=${student}&start=${start}&end=${end}`);
  assert.deepEqual(report.sessions.map(row => row.total), [0, 0, 2]);
  assert.equal(report.scores.find(row => row.condition === '助跑').note, '赤足');
  const stats = await mp('mp/analytics?range=week&day=' + end);
  assert.equal(stats.assessments.filter(row => row.metric === '纵跳').length, 2);
  const roster = (await mobile('mp/coach/me?day=' + end)).students.find(row => row.id === student);
  const detail = await mobile(`mp/coach/day?student=${student}&day=${end}`);
  for (const data of [roster, detail]) {
    assert.equal(data.recentHighlights.day, end);
    assert.equal(data.recentHighlights.exercises[1].name, '加记动作');
    assert.equal(data.recentHighlights.assessments.length, 3);
    assert.equal(data.recentAssessmentMetrics[0].lastScore, 45);
    assert.equal(data.recentAssessmentMetrics[0].condition, '原地');
    assert.equal(data.recentExerciseNames[0], canonical);
    assert.ok(data.recentExerciseNames.includes(firstName));
  }
}

async function verifyAliasesAndSummary({ coach, mobile, student, mp, outsider, admin, other }) {
  const exercise = { scope: 'exercise', aliasName: firstName, canonicalName: canonical, student };
  const assessment = { scope: 'assessment', aliasName: '纵跳', canonicalName: '垂直跳', student };
  const set = 'coach/aliases/set';
  const preview = binding => 'coach/aliases/preview?' + new URLSearchParams(binding);
  const candidateRoute = `coach/stage-summary/candidates?student=${student}&start=${start}&end=${end}`;
  const before = await coach(candidateRoute);
  assert.equal(before.defaultRecipient, 'guardian');
  assert.equal(before.isMinor, true);
  const timed = { ...exercise, canonicalName: '侧向支撑' };
  assert.equal((await coach(preview(timed))).compatible, false);
  await mobile('mp/' + set, timed, 409);
  await coach(set, { ...assessment, canonicalName: '跳远' }, 409);
  await coach(set, { ...exercise, canonicalName: firstName }, 409);
  await outsider(preview(assessment), undefined, 403);
  await outsider(set, exercise, 403);
  await admin('coach/assessments/create', {
    student: other, day: start, metric: '不同单位', unit: 'm', score: 20,
  });
  const hidden = { ...assessment, canonicalName: '不同单位' };
  assert.equal((await coach(preview(hidden))).canonical.gymLatest, null);
  await coach(set, hidden, 409);
  const sides = await mobile('mp/' + preview(exercise));
  assert.equal(sides.compatible, true);
  assert.equal(sides.alias.latest.day, start);
  assert.equal(sides.canonical.latest.day, end);
  assert.deepEqual(sides.alias.units, ['次']);
  await coach(set, exercise);
  await mobile('mp/' + set, assessment);
  await coach(set, { ...exercise, aliasName: canonical, canonicalName: '链末' }, 409);
  await coach(set, { ...exercise, aliasName: '链首', canonicalName: firstName }, 409);
  assert.equal((await mobile('mp/coach/aliases')).aliases.length, 2);
  assert.deepEqual((await outsider('coach/aliases')).aliases, []);
  const analytics = await mp('mp/analytics?day=' + end + '&range=week');
  assert.equal(analytics.e1rmSeries[0].rawName, firstName);
  assert.ok(analytics.e1rmSeries.every(row => row.exercise !== firstName));
  assert.equal(analytics.personalRecords.filter(row => row.exercise === canonical && row.kind === 'e1rm').length, 1);
  assert.equal(analytics.assessments.find(row => row.rawName === '纵跳').metric, '垂直跳');
  const muscle = analytics.muscleComparison.flatMap(group => group.exercises).find(row => row.name === canonical);
  assert.equal(muscle.sets, 3);
  const { id: cycle } = await coach('coach/cycle/create', { student, start, weeks: 2, goal: '实绩复盘' });
  await coach('coach/cycle/publish', {
    student, cycle, idx: 0, rev: 0, days: [[], [], [], [item], [], [], []],
  });
  const review = await coach(`coach/cycle/review?student=${student}&cycle=${cycle}`);
  const week = review.weeks[0];
  assert.equal(week.planned, 3);
  assert.equal(week.reported, 3);
  assert.equal(week.volumeKg, 1084);
  assert.equal(week.tests.find(row => row.day === second).delta, 3);
  assert.equal(week.tests.find(row => row.condition === '助跑').delta, null);
  const past = await coach(`day?student=${student}&day=${second}`);
  assert.equal(past.previousPerformances[canonical].rawName, firstName);
  assert.equal((await mp('mp/day?day=' + start)).plan.items[0].name, firstName);
  const { candidates } = await mobile('mp/' + candidateRoute);
  const jump = candidates.find(row => row.name === '垂直跳' && row.condition === '原地');
  assert.equal(jump.count, 2);
  assert.equal(jump.comparable, true);
  assert.deepEqual(jump.points.map(row => row.rawName), ['纵跳', '垂直跳']);
  assert.equal(jump.comparisonText, '2026-12-14 42 cm → 2026-12-15 45 cm（+3 cm，共 2 次同条件记录）');
  const single = candidates.find(row => row.condition === '助跑');
  assert.equal(single.comparable, false);
  assert.equal(single.comparisonText, '2026-12-14：48 cm（仅 1 次记录）');
  assert.ok(!candidates.some(row => row.name === '空白实绩'));
  assert.equal(candidates.find(row => row.name === '侧向支撑').count, 1);
  const squat = candidates.find(row => row.name === canonical);
  assert.deepEqual(squat.points.map(row => row.value), [50, 55, 52]);
  const create = 'coach/stage-summary/create';
  const request = {
    student, startDay: start, endDay: end, recipient: 'guardian', selectedKeys: [jump.key, squat.key],
    explanation: '本次采用相同起跳条件。', nextStep: '下次复测。',
  };
  await coach(create, { ...request, recipient: undefined }, 400);
  await coach(create, { ...request, selectedKeys: [], explanation: '  ' }, 400);
  await coach(create, { ...request, selectedKeys: ['无效'] }, 409);
  await outsider(create, request, 403);
  await outsider(candidateRoute, undefined, 403);
  const saved = await mobile('mp/' + create, request);
  assert.equal(saved.items.length, 2);
  assert.ok(saved.summaryText.includes(jump.comparisonText));
  assert.ok(saved.summaryText.includes(request.nextStep));
  assert.ok(!saved.summaryText.includes('助跑'));
  assert.equal((await mobile('mp/' + create, request)).id, saved.id);
  const list = 'coach/stage-summary/list?student=' + student;
  assert.deepEqual((await coach(list)).summaries, [saved]);
  const remove = 'coach/stage-summary/delete';
  await outsider(list, undefined, 403);
  await outsider(remove, { id: saved.id }, 403);
  await mobile('mp/coach/aliases/delete', exercise);
  await coach('coach/aliases/delete', assessment);
  assert.deepEqual((await coach(candidateRoute)).candidates, before.candidates);
  assert.deepEqual((await mobile('mp/' + list)).summaries, [saved]);
  await mobile('mp/' + remove, { id: saved.id, student });
  assert.deepEqual((await coach(list)).summaries, []);
  await coach('coach/profile', { student, profile: { reportRecipient: 'student' } });
  assert.equal((await coach(candidateRoute)).defaultRecipient, 'student');
}

export default async function verify(api, base, dir) {
  assert.match(path.basename(dir), /^\.tmp-verify-/);
  assert.deepEqual(fs.readFileSync('shared/types.ts'), fs.readFileSync('miniprogram/utils/types.ts'));
  await verifyUpgrade(dir);
  const admin = await api.gym('floor-24');
  const coach = await api.staff(admin, 'floor-24-main');
  const sub = await api.staff(admin, 'floor-24-sub');
  const outsider = await api.gym('floor-24-out');
  const { id: student } = await coach('students', { name: '甲', weeklyGoal: 1 });
  const { id: other } = await admin('students', { name: '乙' });
  await coach('coach/student/coaches', { student, coachUserIds: [sub.id] });
  const { token } = await api('mp/coach/login', { identifier: 'floor-24-sub', password });
  const mobile = createClient(base, { Authorization: 'Bearer ' + token });
  const mp = await api.bind(coach, student, 'floor-24-mp');
  await coach('coach/profile', { student, profile: { isMinor: 1 } }, 400);
  await coach('coach/profile', { student, profile: { reportRecipient: 'other' } }, 400);
  await coach('coach/profile', { student, profile: { isMinor: true } });
  assert.equal((await mp('mp/me')).isMinor, true);
  const context = { admin, coach, mobile, student, other, outsider, mp };
  await verifyFloor(context);
  await verifyAppend(context);
  await verifyAssessments(context);
  await verifyAliasesAndSummary(context);
}
