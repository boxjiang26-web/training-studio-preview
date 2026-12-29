import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { ensureBootstrapSuperadmin, SESSION_COOKIE_NAME } from '../server/auth.mjs';
import { bindClientOps, postgresInitialization } from '../server/db-postgres.mjs';
import { startServer } from '../server/server-core.mjs';
import { createInitialSetLogs, hasFloorOverlay, startedExerciseRows } from '../shared/strength-calc.ts';
import { createClient, item, password, withServer } from './support.mjs';

const mutate = 'coach/floor/mutate';
const append = 'coach/floor/append';
const empty = { done: false, weight: null, unit: 'kg', reps: null };
const custom = '现场划船';
const historyDay = '2027-03-01';

async function withPostgres(dir, verify) {
  const pg = new PGlite();
  const env = { SUPERADMIN_USER: 'verify-root', SUPERADMIN_PASSWORD: password, ALLOW_DEV_MP_LOGIN: '1' };
  const original = new Map(Object.keys(env).map(key => [key, process.env[key]]));
  let server;
  try {
    Object.assign(process.env, env);
    await pg.exec(postgresInitialization());
    const db = {
      ...bindClientOps(pg),
      transaction(write, work) {
        return pg.transaction(async tx => {
          await tx.exec(write
            ? 'SET TRANSACTION ISOLATION LEVEL SERIALIZABLE'
            : 'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
          return work(bindClientOps(tx));
        });
      },
    };
    await ensureBootstrapSuperadmin(db);
    const dataDir = fs.mkdtempSync(path.join(dir, 'v27-pg-'));
    server = startServer(db, { host: '127.0.0.1', port: 0, dataDir });
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port;
    await verify(createClient(base), base);
  } finally {
    for (const [key, value] of original) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    if (server) await new Promise(resolve => server.close(resolve));
    await pg.close();
  }
}

function verifyStartedRows() {
  const items = [{ ...item, sets: 2, plannedSets: 1 }, { ...item, adHoc: true, qty: 0 }];
  assert.equal(hasFloorOverlay([item]), false);
  assert.equal(hasFloorOverlay([items[0]]), true);
  assert.equal(hasFloorOverlay([items[1]]), true);
  const logs = createInitialSetLogs(items);
  logs[0][1] = { ...empty, weight: 50, reps: 6 };
  logs[1][0] = { ...empty };
  assert.deepEqual(startedExerciseRows(items, logs), [false, false]);
  for (const trace of [{ done: true }, { rpe: 7 }, { weight: 0 }, { reps: 0 }]) {
    logs[1][0] = { ...empty, ...trace };
    assert.equal(startedExerciseRows(items, logs)[1], true);
  }
  logs[0][1].rpe = 5;
  assert.equal(startedExerciseRows(items, logs)[0], true);
  logs[0][1] = { ...empty, done: true };
  assert.equal(startedExerciseRows(items, logs)[0], true);
  logs[0][1] = empty;
  logs[0][0].reps++;
  assert.equal(startedExerciseRows(items, logs)[0], true);
}

function revision({ plan, workout }) {
  return { plan: plan.id, rev: plan.rev, workoutRev: workout?.rev ?? 0 };
}

function mutation(student, day, state, exerciseIndex = 0, op = 'add_set', setIndex) {
  return {
    student, day, ...revision(state), exerciseIndex,
    exerciseId: state.plan.items[exerciseIndex].id, op, setIndex,
  };
}

async function verifyCatalog({ api, coach, mobile, token, mp, outsider, base, student }) {
  await api('coach/catalog', undefined, 401);
  await mp('mp/coach/catalog', undefined, 401);
  await mp('coach/catalog', undefined, 403);
  await coach('coach/catalog', {}, 405);
  await mobile('mp/coach/catalog', {}, 405);
  const catalog = JSON.parse(fs.readFileSync('server/catalog.json', 'utf8'))
    .map(({ id, name, en, muscles, equipment, category, poster, video }) => ({ id, name, en, muscles, equipment, category, poster, video }));
  const version = createHash('sha256').update(JSON.stringify(catalog)).digest('hex');
  for (const [route, auth] of [
    ['coach/catalog', { Cookie: SESSION_COOKIE_NAME + '=' + coach.token }],
    ['mp/coach/catalog', { Authorization: 'Bearer ' + token }],
  ]) {
    const response = await fetch(base + '/api/' + route + '?version=old', {
      headers: { ...auth, 'Accept-Encoding': 'gzip' },
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-encoding'), 'gzip');
    assert.equal(response.headers.get('vary'), 'Accept-Encoding');
    assert.deepEqual(await response.json(), { catalog, catalogVersion: version, customExercises: [] });
  }
  const saved = await coach('coach/adhoc/save', {
    student, day: historyDay, confirm: true,
    entries: [
      { name: custom, muscles: ['背阔肌'], load: 50, reps: 6 },
      { name: '空白计时', unit: '秒', loadUnit: '自重' },
    ],
  });
  assert.equal(saved.workout, null);
  const copied = await coach('draft/copy', { student, sourceDay: historyDay, targetDay: '2027-03-02', rev: 0 });
  assert.deepEqual(copied.items.map(entry => entry.qty), [6, 10]);
  assert.equal(hasFloorOverlay(copied.items), false);
  const route = 'coach/catalog?version=' + version;
  const cached = await mobile('mp/' + route);
  assert.equal(cached.catalog, null);
  assert.equal(cached.catalogVersion, version);
  assert.equal(cached.customExercises.length, 2);
  assert.deepEqual(await coach(route), cached);
  assert.deepEqual((await outsider(route)).customExercises, []);
}

async function verifyStructuralWrites({ coach, mobile, sub, outsider, mp, student, detail }) {
  const day = '2027-04-05';
  await coach('coach/profile', { student, profile: { weightKg: 65 } });
  const group = { ...item, sets: 3, method: 'superset', groupId: 'pair' };
  const targets = [{ qty: 10, load: 20, warmup: true }, { qty: 8, load: 30 }, { qty: 6, load: 40 }];
  await coach.publish(student, day, [
    { ...group, loadUnit: 'kg', setTargets: targets },
    { ...group, name: '俯卧撑' },
  ]);
  const original = await detail(day);
  const request = mutation(student, day, original);
  await coach(mutate, undefined, 405);
  await mobile('mp/' + mutate, undefined, 405);
  await outsider(mutate, request, 403);
  await sub(mutate, request, 403);
  await mp('mp/' + mutate, request, 401);
  await coach(mutate, { ...request, day: '2027-04-06' }, 409);
  for (const key of ['plan', 'rev', 'workoutRev']) {
    for (const value of [undefined, String(request[key]), request[key] + 1]) {
      await coach(mutate, { ...request, [key]: value }, 409);
    }
  }
  for (const exerciseIndex of [undefined, -1, 0.5, '0', 2]) {
    await coach(mutate, { ...request, exerciseIndex }, 400);
  }
  await coach(mutate, { ...request, exerciseId: original.plan.items[1].id }, 409);
  await coach(mutate, { ...request, op: 'unknown' }, 400);
  await coach(mutate, { ...request, op: 'remove_exercise' }, 409);
  await coach(mutate, { ...request, op: 'remove_set', setIndex: 0 }, 409);
  await coach(mutate, { ...request, padding: 'x'.repeat(524288) }, 413);
  assert.deepEqual(await detail(day), original);
  await coach('coach/student/coaches', { student, coachUserIds: [sub.id] });
  const added = await sub(mutate, { ...request, padding: 'x'.repeat(70000) });
  assert.equal(added.workout.source, 'coach');
  assert.equal(added.workout.rev, 1);
  assert.equal(added.feedback, null);
  assert.deepEqual(added.plan.items.map(row => row.sets), [4, 3]);
  assert.deepEqual(added.plan.items[0], { ...original.plan.items[0], sets: 4, plannedSets: 3 });
  assert.deepEqual(added.workout.setLogs[0][3], { ...empty, weight: 40, reps: 6 });
  await coach(mutate, request, 409);
  const remove = mutation(student, day, added, 0, 'remove_set', 3);
  for (const setIndex of [undefined, -1, 1.5, '3', 4]) {
    await mobile('mp/' + mutate, { ...remove, setIndex }, 400);
  }
  await coach(mutate, { ...remove, setIndex: 2 }, 409);
  await coach('reschedule', { student, day, offset: 1, following: false }, 409);
  const roster = await mobile('mp/coach/me?day=' + day);
  assert.equal(roster.students.find(row => row.id === student).inProgress, true);
  const replace = { student, day, plan: added.plan.id, name: '正握引体向上', index: 1 };
  await coach('replace-exercise', { ...replace, index: 0 }, 409);
  const published = await coach('publish', { student, day, rev: original.draft.rev }, 409);
  assert.match(published.error, /现场加记或加练组/);
  const batch = { student, day, ...revision(added) };
  for (const muscles of [null, 7, [1], [' '], ['错\0误'], ['长'.repeat(25)], Array(11).fill('背')]) {
    await coach(append, { ...batch, entries: [{ name: '无效', muscles }] }, 400);
  }
  await coach(append, { ...batch, entries: [] }, 400);
  await coach(append, { ...batch, entries: [{ name: '回滚', reps: -1 }] }, 400);
  await mobile('mp/' + append, { ...batch, padding: 'x'.repeat(524288) }, 413);
  const appended = await mobile('mp/' + append, {
    ...batch, padding: 'x'.repeat(70000),
    entries: [
      { name: custom, muscles: ['胸'], loadUnit: 'lb', load: 75, reps: 7 },
      { name: '新建支撑', muscles: ' 腹直肌、核心/核心 ', unit: '秒', loadUnit: '自重', setLogs: [empty] },
    ],
  });
  assert.deepEqual(appended.plan.items.slice(2).map(row => row.loadUnit), ['lb', '自重']);
  assert.equal(appended.plan.items[2].load, undefined);
  assert.deepEqual(appended.workout.setLogs[3], [empty]);
  assert.equal(appended.previousPerformances[custom].day, historyDay);
  assert.equal(appended.latestE1rms[custom], 60);
  const { customExercises } = await coach('coach/catalog');
  assert.equal(customExercises.length, 3);
  assert.deepEqual(customExercises.find(row => row.name === custom).muscles, ['背阔肌']);
  assert.deepEqual(customExercises.find(row => row.name === '新建支撑').muscles, ['腹直肌', '核心']);
  assert.deepEqual((await outsider('coach/catalog')).customExercises, []);
  const current = { ...replace, plan: appended.plan.id };
  await coach('replace-exercise', { ...current, index: 3 }, 409);
  await coach('replace-exercise', { ...current, workoutRev: 0 }, 409);
  const replaced = await mobile('mp/coach/replace-exercise', current);
  const after = await detail(day);
  assert.equal(after.plan.rev, replaced.rev);
  assert.notEqual(after.plan.id, current.plan);
  assert.equal(after.workout.rev, appended.workout.rev + 1);
  assert.equal(after.plan.items[1].name, current.name);
  assert.notEqual(after.plan.items[1].id, original.plan.items[1].id);
  assert.equal(after.plan.items[1].groupId, 'pair');
  assert.equal(after.workout.setLogs[1][0].weight, 65);
  assert.equal(appended.workout.setLogs[1][0].weight, null);
  for (const i of [0, 2, 3]) {
    assert.deepEqual(after.plan.items[i], appended.plan.items[i]);
    assert.deepEqual(after.workout.setLogs[i], appended.workout.setLogs[i]);
  }
  assert.deepEqual(after.draft, original.draft);
  const copy = await coach('draft/copy', { student, sourceDay: day, targetDay: '2027-04-06', rev: 0 });
  assert.equal(hasFloorOverlay(copy.items), false);
  assert.deepEqual(copy.items.map(entry => entry.sets), [3, 3]);
  assert.deepEqual(copy.items[0].setTargets, original.plan.items[0].setTargets);
  assert.equal(copy.items[1].name, current.name);
  const draft = await coach('draft', { student, day, rev: after.draft.rev, items: [item] });
  assert.ok(draft.rev > after.plan.rev);
  const change = { ...replace, plan: after.plan.id, name: '俯卧撑' };
  await coach('replace-exercise', change, 409);
  await coach('publish', { student, day, rev: draft.rev }, 409);
  const setLogs = structuredClone(after.workout.setLogs);
  setLogs[1][0].weight = 3;
  const workout = await coach('coach/workout', {
    student, day, plan: after.plan.id, rev: after.workout.rev, setLogs,
  });
  await coach(mutate, mutation(student, day, after), 409);
  const trimmed = await coach(mutate, mutation(student, day, { ...after, workout }, 0, 'remove_set', 3));
  assert.equal(trimmed.plan.rev, draft.rev + 1);
  assert.deepEqual(trimmed.plan.items[0], original.plan.items[0]);
  assert.equal(trimmed.workout.setLogs[0].length, 3);
  assert.equal(trimmed.latestE1rms[custom], 60);
  assert.deepEqual(trimmed.previousPerformances, appended.previousPerformances);
  await coach('replace-exercise', { ...change, plan: trimmed.plan.id }, 409);
  const removed = await coach(mutate, mutation(student, day, trimmed, 2, 'remove_exercise'));
  assert.deepEqual(removed.plan.items[2], appended.plan.items[3]);
  assert.deepEqual(removed.workout.setLogs[2], [empty]);
  assert.equal(removed.previousPerformances[custom], undefined);
  const final = await coach(mutate, mutation(student, day, removed, 2, 'remove_exercise'));
  assert.equal(hasFloorOverlay(final.plan.items), false);
  assert.deepEqual((await detail(day)).draft, draft);
  await coach('replace-exercise', { ...change, plan: final.plan.id, index: 0 });
  const resumed = await detail(day);
  assert.deepEqual(resumed.draft, draft);
  assert.equal(resumed.plan.items[0].name, change.name);
  assert.deepEqual(resumed.workout.setLogs[1], final.workout.setLogs[1]);
}

async function verifyAdHoc({ student, coach, mobile, detail, mp }) {
  const day = '2027-05-03';
  const saved = await mobile('mp/coach/adhoc/save', {
    student, day,
    entries: [
      { name: '自由动作', loadUnit: 'lb', setLogs: [{ done: true, reps: 9, weight: 45, unit: 'lb', rpe: 8 }] },
      { name: '空白临场', setLogs: [empty] },
    ],
  });
  assert.deepEqual(saved.previousPerformances, {});
  assert.deepEqual(saved.latestE1rms, {});
  const copy = await coach('draft/copy', { student, sourceDay: day, targetDay: '2027-05-04', rev: 0 });
  assert.deepEqual(copy.items.map(row => row.qty), [9, 10]);
  const added = await mobile('mp/' + mutate, mutation(student, day, saved));
  assert.equal(added.plan.items[0].plannedSets, undefined);
  assert.deepEqual(added.workout.setLogs[0][1], { done: false, weight: 45, unit: 'lb', reps: 9, prefilled: true });
  const trimmed = await coach(mutate, mutation(student, day, added, 0, 'remove_set', 0));
  assert.deepEqual(trimmed.workout.setLogs[0], [added.workout.setLogs[0][1]]);
  await coach(mutate, mutation(student, day, trimmed, 0, 'remove_set', 0), 400);
  const single = await coach(mutate, mutation(student, day, trimmed, 0, 'remove_exercise'));
  const last = mutation(student, day, single, 0, 'remove_exercise');
  assert.match((await coach(mutate, last, 409)).error, /至少保留 1 个临场动作/);
  assert.deepEqual((await detail(day)).plan, single.plan);
  const learner = await mp('mp/day?day=' + day);
  assert.deepEqual(learner.dayPlanIds.sort((a, b) => a - b), [saved, added, trimmed, single].map(row => row.plan.id));
  const limit = '2027-05-10';
  await coach.publish(student, limit, [{ ...item, sets: 29 }]);
  const request = mutation(student, limit, await detail(limit));
  const statuses = await Promise.all([
    coach.requestStatus(mutate, request),
    mobile.requestStatus('mp/' + mutate, request),
  ]);
  assert.deepEqual(statuses.sort(), [200, 409]);
  const full = await detail(limit);
  assert.equal(full.plan.items[0].sets, 30);
  assert.equal(full.plan.items[0].plannedSets, 29);
  await coach(mutate, mutation(student, limit, full), 400);
  assert.deepEqual(await detail(limit), full);
}

async function verifyShifts({ student, coach, detail }) {
  for (const [day, targetDay, order] of [
    ['2027-06-01', '2027-06-02', -1],
    ['2027-06-04', '2027-06-03', 0],
    ['2027-06-05', '2027-06-06', 1],
  ]) {
    await coach.publish(student, day);
    const state = await detail(day);
    if (order < 0) {
      await coach(mutate, mutation(student, day, state));
    } else if (order > 0) {
      await coach('draft', { student, day, rev: state.draft.rev, items: [item] });
    }
    const before = await detail(day);
    const input = { student, day, offset: order === 0 ? -1 : 1, following: false, cascade: order < 0 };
    const preview = await coach('reschedule', input);
    await coach('reschedule', { ...input, version: preview.version });
    const after = await detail(targetDay);
    assert.equal(Math.sign(after.draft.rev - after.plan.rev), order);
    assert.equal(after.plan.id, before.plan.id);
    assert.deepEqual(after.workout, before.workout);
    assert.ok(after.draft.rev > before.draft.rev && after.plan.rev > before.plan.rev);
    assert.equal((await detail(day)).plan, null);
  }
}

async function verifyMetrics({ student, coach, mobile, mp, detail }) {
  const firstDay = '2027-04-12';
  const secondDay = '2027-04-19';
  const { id: cycle } = await coach('coach/cycle/create', { student, goal: '原处方复盘', start: firstDay, weeks: 2 });
  const { id: team } = await coach('coach/teams/create', { name: '复盘', members: [student] });
  for (const [idx, day] of [firstDay, secondDay].entries()) {
    const prescription = { ...item, sets: 3, load: 10, loadUnit: 'kg', qty: 5 };
    await coach('coach/cycle/publish', {
      student, cycle, idx, rev: 0, days: [[prescription], [], [], [], [], [], []],
    });
    const state = await detail(day);
    const input = mutation(student, day, state);
    delete input.exerciseId;
    const added = await coach(mutate, input);
    const { setLogs } = added.workout;
    const expectedTargets = idx === 0 ? 2 : 0;
    const volume = idx === 0 ? 400 : 360;
    const percent = idx === 0 ? 67 : 0;
    for (let index = 0; index < expectedTargets; index++) setLogs[0][index].done = true;
    setLogs[0][3] = { done: true, weight: 50 + 10 * idx, reps: 6, unit: 'kg' };
    await mobile('mp/coach/readiness', { student, day, level: 'good' });
    const result = await coach('coach/feedback', {
      student, day, plan: added.plan.id, rev: added.workout.rev, setLogs, rpe: 9,
    });
    assert.equal(result.metrics.totalVolumeKg, volume);
    assert.ok(result.newPrs.some(row => row.kind === 'e1rm' && row.value === 60 + 12 * idx));
    assert.ok(result.newPrs.some(row => row.kind === 'max_weight' && row.value === 50 + 10 * idx));
    const ring = result.weeklyRing;
    assert.equal(ring.plannedSets, 3);
    assert.equal(ring.completedTargets, expectedTargets);
    assert.equal(ring.completedSets, expectedTargets + 1);
    assert.equal(ring.setPct, percent);
    const summary = await mp('mp/session-summary?day=' + day);
    assert.equal(summary.plannedSets, 3);
    assert.equal(summary.completedSets, expectedTargets + 1);
    assert.equal(summary.exercises[0].plannedSets, 3);
    assert.deepEqual(summary.weeklyRing, ring);
    const analytics = await mp('mp/analytics?range=week&day=' + day);
    assert.equal(analytics.divergenceAlerts[0].completion, expectedTargets / 3);
    const exercise = analytics.muscleComparison.flatMap(group => group.exercises).find(row => row.name === item.name);
    assert.equal(exercise.sets, expectedTargets + 1);
    assert.equal(exercise.volumeKg, volume);
    const query = `?student=${student}&start=${day}&end=${day}`;
    const synthesis = await mobile('mp/coach/synthesis' + query);
    assert.equal(synthesis.overview.plannedSets, 3);
    assert.equal(synthesis.overview.completedSets, expectedTargets + 1);
    assert.equal(synthesis.overview.setCompletionPct, idx === 0 ? 66.7 : 0);
    const personal = await coach('coach/personal-report' + query);
    assert.deepEqual([personal.sessions[0].total, personal.sessions[0].done], [3, expectedTargets]);
    const report = await coach(`coach/report?team=${team}&day=${day}`);
    assert.deepEqual([report.rows[0].planned, report.rows[0].done], [3, expectedTargets]);
    const review = await coach(`coach/cycle/review?student=${student}&cycle=${cycle}`);
    const week = review.weeks[idx];
    assert.deepEqual([week.planned, week.completed, week.volumeKg], [3, expectedTargets, volume]);
    await coach(mutate, { ...mutation(student, day, added), workoutRev: 0 }, 409);
    await coach(append, { student, day, entry: { name: custom } }, 409);
  }

  const day = '2027-04-26';
  await coach.publish(student, day, [
    { ...item, name: '平板支撑', unit: '秒', qty: 120 },
    { ...item, name: '俯卧撑', qty: 50 },
    { ...item, name: '髋部拉伸', unit: '秒', qty: 30 },
  ]);
  let state = await detail(day);
  for (let index = 0; index < 3; index++) {
    state = await coach(mutate, mutation(student, day, state, index));
  }
  const rows = state.workout.setLogs;
  rows[0][1] = { ...empty, done: true };
  rows[1][1] = { ...empty, done: true };
  rows[2][1] = { ...empty, done: true, reps: 42 };
  const saved = await coach('coach/feedback', {
    student, day, plan: state.plan.id, rev: state.workout.rev, setLogs: rows,
  });
  assert.deepEqual(saved.newPrs.map(row => [row.exercise, row.kind, row.value]), [['髋部拉伸', 'max_duration', 42]]);
  assert.equal(saved.weeklyRing.setPct, 0);
  assert.equal((await mp('mp/session-summary?day=' + day)).totalDurationSec, 42);
}

async function verifyDatabase(api, base) {
  const admin = await api.gym('v27-floor');
  const coach = await api.staff(admin, 'v27-main');
  const sub = await api.staff(admin, 'v27-sub');
  const outsider = await api.gym('v27-other');
  const { id: student } = await coach('students', { name: '现场测试' });
  const { token } = await api('mp/coach/login', { identifier: 'v27-main', password });
  const mobile = createClient(base, { Authorization: 'Bearer ' + token });
  const mp = await api.bind(coach, student, 'v27-student');
  const detail = day => coach(`day?student=${student}&day=${day}`);
  const context = { api, base, coach, mobile, token, sub, outsider, student, mp, detail };
  await verifyCatalog(context);
  await verifyStructuralWrites(context);
  await verifyMetrics(context);
  await verifyAdHoc(context);
  await verifyShifts(context);
}

export default async function verify(api, base, dir) {
  assert.match(path.basename(dir), /^\.tmp-verify-/);
  for (const file of ['types.ts', 'strength-calc.ts']) {
    assert.deepEqual(fs.readFileSync('shared/' + file), fs.readFileSync('miniprogram/utils/' + file));
  }
  verifyStartedRows();
  await verifyDatabase(api, base);
  await withPostgres(dir, verifyDatabase);
}

if (import.meta.main) {
  const dir = fs.mkdtempSync(path.resolve('.tmp-verify-v27-'));
  try {
    await withServer(dir, (api, base) => verify(api, base, dir));
    console.log('PASS v27-floor (SQLite + PGlite)');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
