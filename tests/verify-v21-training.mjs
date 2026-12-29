import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createSqliteAdapter } from '../server/db-sqlite.mjs';
import { schema } from '../server/schema.mjs';
import { createInitialSetLogs } from '../shared/strength-calc.ts';
import { item } from './support.mjs';

async function verifyUpgrade(dir) {
  const folder = path.join(dir, 'sqlite-upgrade');
  fs.mkdirSync(folder);
  const before = new DatabaseSync(path.join(folder, 'studio.sqlite'));
  const legacy = schema()
    .replace(/  instance_id TEXT,\n/, '')
    .replace(/,\n  reopen_meta TEXT/, '')
    .replace(/  coach_note TEXT NOT NULL DEFAULT '',\n  submit_id TEXT,\n/, '')
    .replace(/CREATE TABLE IF NOT EXISTS workout_progress\([\s\S]*?\n\);/, '')
    .replace(/rpe INTEGER,\s+source TEXT NOT NULL DEFAULT 'student'[^\n]+/, 'rpe INTEGER NOT NULL,');
  before.exec(legacy);
  before.exec(`
    INSERT INTO gyms(id, slug, name, created_at) VALUES(1,'v20','旧馆','2026-12-01');
    INSERT INTO users(id, display_name, created_at) VALUES(1,'教练','2026-12-01');
    INSERT INTO students(id, gym_id, coach_user_id, name, created_at) VALUES(1,1,1,'学员','2026-12-02');
    INSERT INTO plans(id,owner,day,rev,items) VALUES(1,1,'2026-12-03',1,'[]');
    INSERT INTO feedback VALUES('old',1,7,'旧反馈','[]',NULL,NULL,'2026-12-03');
  `);
  before.close();
  const backups = path.join(folder, 'backups');
  for (let attempt = 0; attempt < 2; attempt++) {
    const db = createSqliteAdapter(folder);
    try {
      const row = await db.one("SELECT * FROM feedback WHERE id='old'");
      assert.equal(row.source, 'student');
      assert.equal(row.note, '旧反馈');
      assert.equal(row.rpe, 7);
      assert.equal(fs.readdirSync(backups).length, 1);
      assert.equal((await db.all('PRAGMA table_info(feedback)')).find((field) => field.name === 'rpe').notnull, 0);
    } finally {
      db.close();
    }
  }
  const backup = new DatabaseSync(path.join(backups, fs.readdirSync(backups)[0]), { readOnly: true });
  try {
    assert.equal(backup.prepare('SELECT note FROM feedback').get().note, '旧反馈');
    assert.equal(backup.prepare('PRAGMA table_info(feedback)').all().some((f) => f.name === 'source'), false);
  } finally {
    backup.close();
  }
}

export default async function verify(api, base, dir) {
  await verifyUpgrade(dir);
  const gym = await api.gym('release21');
  const coach = await api.staff(gym, 'release21-a');
  const outsider = await api.gym('release21-other');
  const teammate = await api.staff(gym, 'release21-b');
  const { id: student } = await coach('students', { name: '逐组学员' });
  const mp = await api.bind(coach, student, 'release21-self');
  const { id: other } = await teammate('students', { name: '另一学员' });
  const peer = await api.bind(teammate, other, 'release21-peer');
  const day = '2026-12-14';
  const key = { student, day };
  const coachDay = () => coach(`day?student=${student}&day=${day}`);
  const mpDay = () => mp('mp/day?day=' + day);
  const squat = {
    ...item, sets: 2, loadUnit: 'kg', method: 'progression',
    setTargets: [
      { qty: 12, load: 40, warmup: true },
      { qty: 8, load: 60, targetRpe: 8.5 },
    ],
  };
  const pair = ['俯卧撑', '弹力带划船'].map((name) => ({
    ...item, name, method: 'superset', groupId: 'pair-a',
  }));
  for (const invalid of [
    [{ ...squat, sets: 1 }],
    [{ ...squat, setTargets: [{ qty: 1 }, { qty: 1, load: -5 }] }],
    [{ ...squat, method: 'bad' }],
    [pair[0]], [pair[0], { ...pair[1], method: 'compound' }],
  ]) {
    await coach('draft', { ...key, rev: 0, items: invalid }, 400);
  }
  const plan = await coach.publish(student, day, [squat, ...pair]);
  const state = await mpDay();
  const setLogs = createInitialSetLogs(state.plan.items);
  assert.deepEqual(setLogs[0].map(({ weight, reps }) => [weight, reps]), [[40, 12], [60, 8]]);
  assert.equal(state.plan.items[0].setTargets[0].warmup, true);
  assert.equal(state.plan.items[0].setTargets[1].targetRpe, 8.5);
  setLogs[0][0].done = true;
  const first = { ...key, plan, rev: 0, setLogs };
  for (const actor of [outsider, teammate]) {
    await actor('coach/workout', first, 403);
    await actor('coach/feedback', first, 403);
  }
  await peer('mp/workout', first, 403);
  await mp('coach/workout', first, 403);
  await coach('mp/workout', first, 403);
  const saved = await coach('coach/workout', first);
  assert.equal(saved.source, 'coach');
  assert.equal(saved.rev, 1);
  assert.deepEqual(await coach('coach/workout', first), saved);
  assert.deepEqual((await mpDay()).workout, saved);
  setLogs[0][1].done = true;
  await mp('mp/workout', first, 409);
  await coach('coach/feedback', first, 409);
  setLogs[0][1].rpe = 8;
  const next = await mp('mp/workout', { ...first, rev: 1 });
  assert.equal(next.setLogs[0][1].rpe, undefined);
  assert.equal(next.source, 'student');
  assert.equal(next.rev, 2);
  assert.deepEqual((await coachDay()).workout, next);
  const items = state.plan.items;
  const invalid = await coach('draft', {
    ...key, rev: 1, items: [{ ...items[0], name: '平板支撑' }, ...items.slice(1)],
  });
  await coach('publish', { ...key, rev: invalid.rev }, 409);
  assert.equal((await mpDay()).plan.id, plan);
  const changed = await coach('draft', {
    ...key, rev: invalid.rev,
    items: [items[0], { ...items[1], name: '哑铃卧推', load: 20, loadUnit: 'kg' }, items[2]],
  });
  await coach('publish', { ...key, rev: changed.rev });
  const refreshed = await mpDay();
  assert.notEqual(refreshed.plan.id, plan);
  assert.equal(refreshed.plan.items[1].name, '哑铃卧推');
  assert.deepEqual(refreshed.workout.setLogs[0], saved.setLogs[0].map((set) => ({ ...set, done: true })));
  assert.equal(refreshed.workout.setLogs[1][0].weight, 20);
  await mp('mp/workout', { ...key, ...next }, 409);
  await mp('mp/feedback', { ...first, rev: 2, rpe: 7, note: '' }, 409);
  const actual = refreshed.workout.setLogs;
  actual[1][0].done = true;
  const finish = { ...key, plan: refreshed.plan.id, rev: refreshed.workout.rev, setLogs: actual };
  await coach('coach/feedback', { ...finish, note: '不能代填学员感受' }, 400);
  const result = await coach('coach/feedback', finish);
  assert.equal(result.metrics.totalVolumeKg, 1120);
  assert.equal(result.weeklyRing.completedSessions, 1);
  assert.equal(result.weeklyRing.completedSets, 3);
  assert.ok(result.newPrs.some((pr) => pr.exercise === '哑铃卧推'));
  assert.equal((await coach('coach/feedback', finish)).id, result.id);
  const final = await mpDay();
  assert.equal(final.feedback.source, 'coach');
  assert.equal(final.feedback.rpe, null);
  assert.equal(final.workout, null);
  assert.equal((await mp('mp/calendar?day=' + day)).days[0].completed, true);
  await mp('mp/feedback', { ...finish, rpe: 7, note: '' }, 409);
  await mp('mp/workout', finish, 409);
  await coach('draft', { ...key, items, rev: changed.rev }, 409);
  const data = await mp('mp/analytics?range=week&day=' + day);
  assert.deepEqual(data.rpeSeries, []);
  assert.deepEqual(data.volumeSeries, [{ day, value: 1120 }]);
  const { profileRev } = await mp('mp/me');
  const profile = await mp('mp/profile', { student, profileRev, weeklyGoal: 4 });
  assert.notEqual(profile.profileRev, profileRev);
  await mp('mp/profile', { student, profileRev, weeklyGoal: 6 }, 409);
  await coach('coach/student/update', { student, profileRev, weeklyGoal: 3 }, 409);
  await coach('coach/profile', { student, profileRev, profile: { heightCm: 180 } }, 409);
  await mp('mp/profile', { student, profileRev: profile.profileRev, weeklyGoal: 6 });

  const { id: unbound } = await coach('students', { name: '未绑定' });
  const unboundPlan = await coach.publish(unbound, day);
  const input = { day, student: unbound, plan: unboundPlan, rev: 0, setLogs: [actual[1]] };
  const race = await Promise.all([8, 9].map((reps) => coach.requestStatus('coach/workout', {
    ...input, setLogs: [[{ ...actual[1][0], reps }]],
  })));
  assert.deepEqual(race.sort(), [200, 409]);
  const recorded = await coach('coach/feedback', { ...input, rev: 1 });
  assert.equal(recorded.weeklyRing.completedSessions, 1);

  const { id: cycle } = await coach('coach/cycle/create', {
    student, start: '2026-12-21', weeks: 2, goal: '逐组递进',
  });
  const week = { student, cycle, idx: 0, rev: 0, days: [[squat, ...pair], [], [], [], [], [], []] };
  await coach('coach/cycle/save', week);
  const copy = await coach('coach/cycle/copy', {
    student, cycle, idx: 1, rev: 0, percent: 110, scaleTarget: 'load',
  });
  assert.deepEqual(copy.days[0][0].setTargets.map((set) => set.load), [44, 66]);
  assert.equal(copy.days[0][1].groupId, copy.days[0][2].groupId);
}
