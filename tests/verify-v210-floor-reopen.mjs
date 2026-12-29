import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { DatabaseSync } from 'node:sqlite';
import { createSqliteAdapter } from '../server/db-sqlite.mjs';
import { bindClientOps, postgresInitialization } from '../server/db-postgres.mjs';
import { schema } from '../server/schema.mjs';
import { ensureBootstrapSuperadmin } from '../server/auth.mjs';
import { startServer } from '../server/server-core.mjs';
import { inferExerciseUnit, inferLoadUnit, cleanupBrokenGroups } from '../shared/strength-calc.ts';
import { createClient, item, password } from './support.mjs';

const empty = { done: false, weight: null, reps: null, unit: 'kg' };
const lift = { ...item, name: '杠铃平板卧推', loadUnit: 'kg', load: 40, sets: 2 };
const anchor = Math.max(Date.parse('2027-08-01'), Date.now() + 10 * 86400000);
const dateAt = offset => new Date(anchor + offset * 86400000).toISOString().slice(0, 10);
const day = dateAt(0);

function revision(state) {
  return {
    plan: state.plan.id, rev: state.plan.rev, planInstanceId: state.plan.instanceId,
    workoutRev: state.workout?.rev ?? 0, reopenToken: state.workout?.reopenToken,
  };
}

async function verifyDatabase(api, db, base) {
  const admin = await api.gym('v210-alpha');
  const coach = await api.staff(admin, 'v210-coach');
  const sub = await api.staff(admin, 'v210-sub');
  const outsider = await api.gym('v210-other');
  const { id: student } = await coach('students', { name: '重开测试' });
  const { token } = await api('mp/coach/login', { identifier: 'v210-coach', password });
  const mobile = createClient(base, { Authorization: 'Bearer ' + token });
  const code = await coach('coach/student/bind-code', { student });
  const roster = await mobile('mp/coach/me?day=' + day);
  assert.equal(roster.students.find(row => row.id === student).activeBindCode.code, code.code);
  const mp = await api.mp('v210-student');
  await mp('mp/auth/bind', { code: code.code });
  await coach('coach/student/coaches', { student, coachUserIds: [sub.id] });
  assert.equal((await admin('me?coachUserId=' + sub.id)).students[0].id, student);
  await coach('coach/profile', { student, profile: { weightKg: 65.37 } });
  const detail = date => coach('day?student=' + student + '&day=' + date);
  await coach('coach/bookings/create', {
    studentId: student, day, startTime: '09:00', durationMin: 60, note: '测试',
  });
  const planId = await coach.publish(student, day, [lift, { ...item, name: '俯卧撑' }]);
  const originalLogs = [[{ ...empty, done: true, weight: 40.23, reps: 6, rpe: 8 }, { ...empty, done: true, weight: 40, reps: 5 }], [{ ...empty, done: true, reps: 10 }]];
  const saved = await mp('mp/feedback', {
    day, plan: planId, rpe: 7, note: '学员原日志', painFlags: { areas: ['膝'], level: 2, note: '原说明' }, setLogs: originalLogs,
  });
  // Seed a legitimate older two-decimal reading to exercise lossless reopen and retry.
  await db.run('UPDATE feedback SET set_logs=? WHERE id=?', JSON.stringify(originalLogs), saved.id);
  const original = await detail(day);
  const before = await db.one('SELECT * FROM feedback WHERE id=?', saved.id);
  const attribution = await db.one('SELECT * FROM feedback_attributions WHERE feedback_id=?', saved.id);
  const linkedBooking = await db.one('SELECT * FROM bookings WHERE feedback_id=?', saved.id);
  assert.ok(linkedBooking);
  const analytics = await mp('mp/analytics?range=month&day=' + day);
  await outsider('coach/feedback/reopen', { student, day, plan: planId }, 403);
  const open = () => mobile('mp/coach/feedback/reopen', { student, day, plan: planId, feedbackId: saved.id });
  let state = await open();
  assert.equal(state.plan.id, planId);
  assert.equal(state.feedback, null);
  assert.equal(state.workout.setLogs[0][0].weight, 40.23);
  assert.equal(state.workout.reopened, true);
  const firstToken = state.workout.reopenToken;
  const pupil = await mp('mp/day?day=' + day);
  assert.equal(pupil.feedback.id, saved.id);
  assert.equal(pupil.workout, null);
  assert.deepEqual(await mp('mp/analytics?range=month&day=' + day), analytics);
  assert.deepEqual(await db.one('SELECT * FROM feedback WHERE id=?', saved.id), before);
  const request = { student, day, ...revision(state) };
  await coach.publish(student, dateAt(-1));
  await coach('reschedule', { student, day: dateAt(-1), offset: 1, following: false, cascade: true }, 409);
  for (const [route, data] of [
    ['draft', { items: [lift] }], ['draft/delete', {}], ['publish', {}],
    ['reschedule', { offset: 1, following: false, cascade: true }],
    ['coach/adhoc/save', { entries: [{ name: '临场' }] }],
    ['coach/floor/mutate', { op: 'cancel_adhoc' }],
    ['coach/floor/append', { entry: { name: '临场' }, reopenToken: undefined }],
    ['coach/workout', { setLogs: state.workout.setLogs, reopenToken: undefined }],
    ['coach/feedback', { setLogs: state.workout.setLogs, reopenToken: undefined }],
  ]) await coach(route, { ...request, ...data }, 409);
  await mp('mp/workout', { day, plan: planId, rev: 1, setLogs: state.workout.setLogs }, 409);
  await mp('mp/feedback', { day, plan: planId, rpe: 7, note: '', setLogs: state.workout.setLogs }, 409);
  await coach('coach/feedback/reopen-cancel', { ...request, reopenToken: 'stale' }, 409);
  await coach('coach/feedback/reopen-cancel', request);
  assert.deepEqual(await detail(day), original);
  state = await open();
  assert.notEqual(state.workout.reopenToken, firstToken);
  state = await coach('coach/floor/append', {
    student, day, ...revision(state), prefill: true, entry: { name: '测试临场', sets: 3 },
  });
  state = await coach('coach/floor/mutate', {
    student, day, ...revision(state), op: 'rename_exercise', exerciseIndex: 2,
    exerciseId: state.plan.items[2].id, name: '临场更名',
  });
  const reopenWrite = {
    student, day, plan: state.plan.id, planInstanceId: state.plan.instanceId,
    reopenToken: state.workout.reopenToken, rev: state.workout.rev,
    setLogs: state.workout.setLogs,
  };
  const workout = await coach('coach/workout', reopenWrite);
  assert.deepEqual(workout, state.workout);
  await coach('coach/workout', { ...reopenWrite, rev: reopenWrite.rev - 1 }, 409);
  state = await coach('replace-exercise', {
    student, day, ...revision(state), index: 1, name: '徒手深蹲',
  });
  const rows = state.workout.setLogs;
  rows[1][0] = { ...empty, done: true, reps: 12 };
  rows[2][0] = { ...empty, done: true, weight: 12.34, reps: 8 };
  const submit = {
    student, day, ...revision(state), rev: state.workout.rev, setLogs: rows, rpe: 8,
    coachNote: '教练更正', trimAdhoc: true, clientRequestId: 'reclose-1',
  };
  await coach('coach/feedback', { ...submit, note: '禁止修改学员日志' }, 400);
  const closed = await coach('coach/feedback', submit);
  assert.equal(closed.id, saved.id);
  assert.deepEqual(await coach('coach/feedback', submit), closed);
  const after = await detail(day);
  assert.equal(after.feedback.note, before.note);
  assert.equal(after.feedback.coachNote, '教练更正');
  assert.equal(after.feedback.setLogs[0][0].weight, 40.23);
  assert.equal(after.feedback.setLogs[0][0].rpe, 8);
  assert.equal(after.feedback.setLogs[2][0].weight, 12.3);
  assert.equal(after.plan.items[2].sets, 1);
  assert.notEqual(after.plan.id, planId);
  assert.deepEqual(await db.one('SELECT * FROM feedback_attributions WHERE feedback_id=?', saved.id), attribution);
  assert.deepEqual(await db.one('SELECT * FROM bookings WHERE feedback_id=?', saved.id), linkedBooking);
  const changed = await db.one('SELECT * FROM feedback WHERE id=?', saved.id);
  for (const key of ['id', 'source', 'submitted_at', 'pain_flags']) assert.deepEqual(changed[key], before[key]);
  const reopened = await coach('coach/feedback/reopen', { student, day, plan: after.plan.id });
  await coach('coach/feedback/reopen-cancel', { student, day, ...revision(reopened) });

  const legacyDay = dateAt(1);
  const legacyPlan = await coach.publish(student, legacyDay);
  await mp('mp/feedback', { day: legacyDay, plan: legacyPlan, rpe: 5, note: '旧日志', sets: [[false]] });
  const legacy = await detail(legacyDay);
  const legacyOpen = await coach('coach/feedback/reopen', { student, day: legacyDay, plan: legacyPlan });
  assert.deepEqual(legacyOpen.workout.setLogs[0][0], empty);
  await coach('coach/feedback/reopen-cancel', { student, day: legacyDay, ...revision(legacyOpen) });
  assert.deepEqual(await detail(legacyDay), legacy);

  const floorDay = dateAt(2);
  const floor = (route, data, status) => coach('coach/' + route, { student, day: floorDay, ...data }, status);
  state = await floor('adhoc/save', { prefill: true, entries: [{ name: lift.name, loadUnit: 'lb' }] });
  assert.equal(state.plan.items[0].sets, 2);
  assert.ok((await detail(floorDay)).latestE1rms[lift.name] > 0);
  assert.equal(state.workout.setLogs[0][0].weight, 88.7);
  assert.ok(state.workout.setLogs[0].every(entry => !entry.done && entry.prefilled));
  const mutation = (op, data = {}, status) => floor('floor/mutate', {
    ...revision(state), exerciseIndex: 0, exerciseId: state.plan.items[0].id, op, ...data,
  }, status);
  const removedPlan = state.plan.id;
  await mutation('remove_exercise', {}, 409);
  await mutation('remove_exercise', { confirmCancel: true });
  state = await floor('adhoc/save', { prefill: true, entries: [{ name: lift.name, unit: '秒', sets: 4 }, { name: '正握引体向上' }, { name: '自由动作' }] });
  assert.ok(state.plan.id > removedPlan);
  assert.equal(state.plan.items[0].sets, 4);
  assert.equal(state.workout.setLogs[0][0].weight, null);
  assert.equal(state.workout.setLogs[1][0].weight, 65.4);
  await mutation('update_exercise', { planInstanceId: 'wrong' }, 409);
  state = await mutation('rename_exercise', { name: '自由动作改名' });
  state = await mutation('update_exercise', { cue: '控制节奏', restSec: 45 });
  const pair = state.plan.items.slice(0, 2).map(entry => entry.id);
  state = await mutation('set_group', { method: 'superset', exerciseIds: pair });
  state = await mutation('move_exercise', { delta: 1 });
  assert.deepEqual(state.plan.items.slice(1).map(entry => entry.id), pair);
  assert.equal(state.plan.items[1].groupId, state.plan.items[2].groupId);
  const withLogs = state.workout.setLogs;
  withLogs[2][0] = { ...empty, done: true, reps: 5, weight: 65.4 };
  const trim = { ...revision(state), rev: state.workout.rev, setLogs: withLogs, trimAdhoc: true, clientRequestId: 'trim-1' };
  const trimmed = await floor('feedback', trim);
  assert.deepEqual(await floor('feedback', trim), trimmed);
  const final = await detail(floorDay);
  assert.equal(final.plan.items.length, 1);
  assert.equal(final.plan.items[0].groupId, undefined);
  assert.equal(final.plan.items[0].sets, 1);
  const templateRequest = { student, day: floorDay, source: 'plan', plan: final.plan.id, feedbackId: trimmed.id };
  const template = await coach('coach/templates/create', { ...templateRequest, name: '新模板' });
  assert.ok(template.items.every(entry => entry.qty > 0 && !entry.adHoc && entry.setTargets.every(target => target.load === null)));
  const weighted = await coach('coach/templates/create', { ...templateRequest, name: '真实重量', includeLoad: true });
  assert.ok(weighted.items.every(entry => entry.loadUnit !== '%1RM'));
  await outsider('coach/templates/create', { ...templateRequest, name: '越权' }, 403);
  const fromTemplate = await coach('coach/floor/start-from', { student, day: dateAt(3), mode: 'template', templateId: template.id });
  assert.equal(fromTemplate.plan.kind, 'adhoc');
  assert.ok(fromTemplate.workout.setLogs.every(row => row.every(entry => !entry.done)));
  const fromLast = await coach('coach/floor/start-from', { student, day: dateAt(4), mode: 'last_session' });
  assert.equal(fromLast.plan.items[0].name, final.plan.items[0].name);
  const bigDay = dateAt(5);
  await coach.publish(student, bigDay, Array.from({ length: 31 }, () => lift));
  const bigPlan = (await detail(bigDay)).plan;
  await mp('mp/feedback', { day: bigDay, plan: bigPlan.id, rpe: 7, note: '', sets: bigPlan.items.map(() => [true, false]) });
  const big = await coach('coach/floor/start-from', { student, day: dateAt(6), mode: 'last_session' });
  assert.equal(big.plan.items.length, 31);
  assert.ok(big.workout.setLogs.every(row => row.every(entry => !entry.done)));
  const percentDay = dateAt(7);
  const percentPlan = await coach.publish(student, percentDay, [{ ...lift, loadUnit: '%1RM', load: 80 }]);
  await coach('coach/feedback', {
    student, day: percentDay, plan: percentPlan,
    setLogs: [[{ ...empty, done: true, weight: 42.34, reps: 8 }, empty]],
  });
  const percent = await coach('coach/templates/create', {
    student, day: percentDay, name: '相对负重实绩', source: 'plan', plan: percentPlan, includeLoad: true,
  });
  assert.equal(percent.items[0].loadUnit, 'kg');
  assert.equal(percent.items[0].setTargets[0].load, 42.3);
  assert.equal(percent.items[0].setTargets[1].load, null);
  const catalog = await mobile('mp/coach/catalog');
  assert.ok(catalog.catalog.some(row => row.id && row.poster && row.video));
  assert.equal(catalog.catalog.find(row => row.id === 'ready-ex-215').preview, '/exercise-media/ready-ex-215.0123456789abcdef');
  const gzip = await fetch(base + '/api/mp/coach/catalog', { headers: { Authorization: 'Bearer ' + token, 'Accept-Encoding': 'gzip' } });
  assert.equal(gzip.headers.get('content-encoding'), 'gzip');
  assert.equal((await mobile('mp/coach/catalog?version=' + catalog.catalogVersion)).catalog, null);
}

async function verifyUpgrade(dir) {
  const folder = path.join(dir, 'v210-upgrade');
  fs.mkdirSync(folder);
  const raw = new DatabaseSync(path.join(folder, 'studio.sqlite'));
  raw.exec(schema().replace(/  instance_id TEXT,\n/, '').replace(/,\n  reopen_meta TEXT/, '')
    .replace(/  coach_note TEXT NOT NULL DEFAULT '',\n  submit_id TEXT,\n/, ''));
  raw.close();
  for (let i = 0; i < 2; i++) {
    const db = createSqliteAdapter(folder);
    assert.ok((await db.all('PRAGMA table_info(plans)')).some(row => row.name === 'instance_id'));
    assert.equal(fs.readdirSync(path.join(folder, 'backups')).length, 1);
    assert.equal(await db.one('PRAGMA foreign_key_check'), undefined);
    db.close();
  }
}

export default async function verify(_api, _base, dir) {
  assert.match(path.basename(dir), /^\.tmp-verify-/);
  assert.equal(inferLoadUnit('倒蹬机单腿腿举', ['自重']), 'kg');
  assert.equal(inferLoadUnit('坐姿臂屈伸机', ['自重']), 'kg');
  assert.equal(inferExerciseUnit('跑步机'), '秒');
  const split = cleanupBrokenGroups(Array.from({ length: 5 }, (_, i) =>
    i === 2 ? item : { ...item, method: 'superset', groupId: 'group' }));
  assert.equal(split[0].groupId, split[1].groupId);
  assert.equal(split[3].groupId, split[4].groupId);
  assert.notEqual(split[0].groupId, split[3].groupId);
  await verifyUpgrade(dir);
  const env = { SUPERADMIN_USER: 'verify-root', SUPERADMIN_PASSWORD: password, ALLOW_DEV_MP_LOGIN: '1' };
  const saved = new Map(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  try {
    for (const kind of ['sqlite', 'pg']) {
      const dataDir = path.join(dir, 'v210-' + kind);
      fs.mkdirSync(dataDir);
      const mediaDir = path.join(dataDir, 'exercise-media');
      fs.mkdirSync(mediaDir);
      for (const extension of ['mp4', 'webp']) {
        fs.writeFileSync(path.join(mediaDir, 'ready-ex-215.0123456789abcdef.' + extension), 'synthetic catalog fixture');
      }
      const pg = kind === 'pg' ? new PGlite() : null;
      if (pg) {
        await pg.exec(schema(true).replace(/  instance_id TEXT,\n/, '').replace(/,\n  reopen_meta JSONB/, '')
          .replace(/  coach_note TEXT NOT NULL DEFAULT '',\n  submit_id TEXT,\n/, ''));
        await pg.exec(postgresInitialization());
        await pg.exec(postgresInitialization());
      }
      const db = pg ? {
        ...bindClientOps(pg),
        transaction(write, work) {
          return pg.transaction(async tx => {
            await tx.exec(write ? 'SET TRANSACTION ISOLATION LEVEL SERIALIZABLE' : 'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
            return work(bindClientOps(tx));
          });
        },
        close: () => pg.close(),
      } : createSqliteAdapter(dataDir);
      let server;
      try {
        await ensureBootstrapSuperadmin(db);
        server = startServer(db, { host: '127.0.0.1', port: 0, dataDir });
        await once(server, 'listening');
        const base = 'http://127.0.0.1:' + server.address().port;
        await verifyDatabase(createClient(base), db, base);
        console.log('PASS v210-floor-reopen ' + kind);
      } finally {
        if (server) await new Promise(resolve => server.close(resolve));
        await db.close();
      }
    }
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

if (import.meta.main) {
  const dir = fs.mkdtempSync(path.resolve('.tmp-verify-v210-'));
  try {
    await verify(null, null, dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
