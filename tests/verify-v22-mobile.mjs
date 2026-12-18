import assert from 'node:assert/strict';
import { item, password, registerMiniProgramImports } from './support.mjs';
import { createInitialSetLogs } from '../shared/strength-calc.ts';

export default async function verify(api, base) {
  const admin = await api.gym('mobile-22');
  const coach = await api.staff(admin, 'mobile-22-coach');
  const other = await api.gym('mobile-22-other');
  const { id: student } = await coach('students', { name: '甲' });
  const { id: hidden } = await admin('students', { name: '乙' });
  const { id: outside } = await other('students', { name: '丙' });
  const day = '2026-12-21';
  const next = '2026-12-22';
  const last = '2026-12-23';
  const login = { identifier: 'mobile-22-coach', password };
  const { token } = await api('mp/coach/login', login);
  const learner = await api.bind(coach, student, 'mobile-22-student');
  const roster = 'mp/coach/me?day=' + day;
  await learner(roster, undefined, 401);
  await coach(roster, undefined, 401);
  async function mobile(path, data, status = 200, bearer = token) {
    const response = await fetch(base + '/api/' + path, {
      method: data ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    const result = await response.json();
    assert.equal(response.status, status, path + ' ' + result.error);
    return result;
  }

  await mobile('mp/me', undefined, 401);
  await mobile(roster, undefined, 401, coach.token);
  for (const id of [hidden, outside]) {
    await mobile('mp/coach/day?student=' + id + '&day=' + day, undefined, 403);
  }
  const plan = await coach.publish(student, day);
  await coach.publish(student, next);
  assert.deepEqual((await mobile(roster)).students, [{ id: student, name: '甲', status: '待训练' }]);
  const change = { student, day, offset: 1, following: false };
  await mobile('mp/coach/reschedule', change, 409);
  change.following = true;
  const stale = await mobile('mp/coach/reschedule', change);
  await coach('draft', { student, day: next, items: [item], rev: 1 });
  await mobile('mp/coach/reschedule', { ...change, version: stale.version }, 409);
  await coach('draft/delete', { student, day: next, rev: 2 });
  const preview = await mobile('mp/coach/reschedule', change);
  assert.deepEqual(preview.moves, [{ from: day, to: next }, { from: next, to: last }]);
  await mobile('mp/coach/reschedule', { ...change, version: preview.version });
  await coach('reschedule', { ...change, version: preview.version }, 409);
  assert.equal((await learner('mp/day?day=' + day)).plan, null);
  assert.equal((await learner('mp/day?day=' + next)).plan.id, plan);
  await mobile('mp/coach/replace-exercise', { student, day: next, index: 0, plan, name: '俯卧撑' });
  const updated = (await learner('mp/day?day=' + next)).plan;
  assert.equal(updated.items[0].name, '俯卧撑');
  const setLogs = createInitialSetLogs(updated.items);
  setLogs[0][0].done = true;
  const record = { student, day: next, plan: updated.id, rev: 0, setLogs };
  await mobile('mp/coach/workout', record);
  await coach('reschedule', { ...change, day: next }, 409);
  const later = { ...change, day: next, afterOnly: true, plan: updated.id };
  const trainingPreview = await mobile('mp/coach/reschedule', later);
  assert.deepEqual(trainingPreview.moves, [{ from: last, to: '2026-12-24' }]);
  await mobile('mp/coach/reschedule', { ...later, version: trainingPreview.version });
  assert.equal((await learner('mp/day?day=' + next)).workout.setLogs[0][0].done, true);
  assert.equal((await learner('mp/day?day=' + last)).plan, null);
  await learner('mp/workout', { ...record, setLogs: createInitialSetLogs(updated.items) }, 409);
  await mobile('mp/coach/feedback', { ...record, rev: 1 });
  assert.equal((await learner('mp/day?day=' + next)).feedback.source, 'coach');
  await coach('reschedule', { ...change, day: next }, 409);

  const finishedPreview = await coach('reschedule', later);
  assert.deepEqual(finishedPreview.moves, [{ from: '2026-12-24', to: '2026-12-25' }]);
  await coach('reschedule', { ...later, version: finishedPreview.version });
  assert.equal((await learner('mp/day?day=' + next)).feedback.source, 'coach');
  await coach('reschedule', { ...later, day: '2026-12-25' }, 409);
  const emptyPreview = await coach('reschedule', { ...later, day: last, plan: null });
  assert.deepEqual(emptyPreview.moves, [{ from: '2026-12-25', to: '2026-12-26' }]);
  await coach.publish(student, last);
  const source = '2026-12-27';
  const occupied = '2026-12-28';
  const spare = '2026-12-29';
  const missed = await coach.publish(student, source);
  const active = await coach.publish(student, occupied);
  const ongoing = { student, day: occupied, plan: active, rev: 0, setLogs };
  await mobile('mp/coach/workout', ongoing);
  const moveOne = { student, day: occupied, plan: active, following: false, offset: 1, cascade: true };
  const single = await coach('reschedule', moveOne);
  assert.deepEqual(single.moves, [{ from: occupied, to: spare, hasProgress: true }]);
  const insert = { ...moveOne, day: source, plan: missed };
  const chain = await mobile('mp/coach/reschedule', insert);
  assert.deepEqual(chain.moves, [{ from: source, to: occupied, hasProgress: false }, ...single.moves]);
  const changed = [[{ ...setLogs[0][0], weight: 18.5 }]];
  await mobile('mp/coach/workout', { ...ongoing, rev: 1, setLogs: changed });
  await coach('reschedule', { ...insert, version: chain.version }, 409);
  assert.equal((await learner('mp/day?day=' + source)).plan.id, missed);
  const fresh = await coach('reschedule', insert);
  await mobile('mp/coach/reschedule', { ...insert, version: fresh.version });
  const incoming = await learner('mp/day?day=' + occupied);
  assert.equal(incoming.plan.id, missed);
  assert.deepEqual(incoming.dayPlanIds, [missed]);
  const preserved = await learner('mp/day?day=' + spare);
  assert.equal(preserved.plan.id, active);
  assert.equal(preserved.workout.setLogs[0][0].weight, 18.5);
  assert.equal(preserved.workout.setLogs[0][0].done, true);
  const standalone = { ...moveOne, day: spare };
  const standalonePreview = await coach('reschedule', standalone);
  await coach('reschedule', { ...standalone, version: standalonePreview.version });
  assert.equal((await learner('mp/day?day=2026-12-30')).workout.setLogs[0][0].weight, 18.5);
  await coach('reschedule', { ...moveOne, day: next, plan: updated.id }, 409);
  const earlier = await coach.publish(student, day);
  await coach('reschedule', { ...moveOne, day, plan: earlier }, 409);
  assert.equal((await learner('mp/day?day=' + day)).plan.id, earlier);
  const accidental = '2027-01-02';
  const original = await coach.publish(student, accidental);
  const baseline = createInitialSetLogs((await learner('mp/day?day=' + accidental)).plan.items);
  const tapped = structuredClone(baseline);
  tapped[0][0].done = true;
  const tap = { student, day: accidental, plan: original, rev: 0, setLogs: tapped };
  await mobile('mp/coach/workout', tap);
  await mobile('mp/coach/workout', { ...tap, rev: 1, setLogs: baseline });
  const retry = { ...moveOne, day: accidental, plan: original };
  const cancelled = await coach('reschedule', retry);
  assert.equal(cancelled.moves[0].hasProgress, false);
  await coach('reschedule', { ...retry, cascade: false });
  const cycleInput = { student, goal: '训练', weeks: 2, start: day };
  const cycle = (await coach('coach/cycle/create', cycleInput)).id;
  const days = [[item], [], [], [], [], [], []];
  await coach('coach/cycle/save', { student, cycle, days, idx: 0, rev: 0 });
  const { id: templateId } = await coach('coach/cycle/save-template', { student, cycle, name: '两周' });
  await other('coach/cycle/create', { ...cycleInput, student: outside, templateId }, 404);
  const copy = await admin('coach/cycle/create', { ...cycleInput, student: hidden, templateId });
  const cloned = await admin('coach/cycle/load', { student: hidden, cycle: copy.id, idx: 0 });
  assert.equal(cloned.published, 0);
  assert.equal(cloned.days[0][0].name, item.name);
  await admin('coach/cycle/save', { student: hidden, cycle: copy.id, idx: 0, days: days.reverse(), rev: 1 });
  assert.equal((await coach('coach/cycle/load', { student, cycle, idx: 0 })).days[0].length, 1);
  await mobile('mp/coach/logout', {});
  await mobile(roster, undefined, 401);

  const hooks = registerMiniProgramImports();
  const storage = new Map();
  let page;
  globalThis.Page = options => {
    page = { ...options, setData(patch) { Object.assign(this.data, patch); } };
  };
  globalThis.wx = {
    showModal(options) {
      assert.match(options.content, /保留当天/);
      options.success({ confirm: true });
    },
    showToast() {},
    getStorageSync: key => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, value),
    removeStorageSync: key => storage.delete(key),
    request({ url, data, header, success, fail }) {
      fetch(url, {
        headers: header, method: data ? 'POST' : 'GET', body: JSON.stringify(data),
      }).then(async response => success({ statusCode: response.status, data: await response.json() }), fail);
    },
  };
  try {
    const config = await import('../miniprogram/utils/config.ts');
    config.setApiBaseUrl(base);
    await import('../miniprogram/pages/coach/index.ts?v22');
    page.setData({ ...login, day: last });
    page.login();
    for (let n = 0; n < 100 && page.data.busy; n++) await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(page.data.password, '');
    assert.equal(page.data.roster?.students.length, 1, page.data.error);
    await page.loadDay(page.data.roster.students[0]);
    page.step({ currentTarget: { dataset: { exercise: 0, set: 0, delta: 0.5 } } });
    await page.save();
    assert.equal((await learner('mp/day?day=' + last)).workout.setLogs[0][0].weight, 0.5);
    page.toggleShift();
    page.scope({ detail: { value: '1' } });
    page.postpone();
    for (let n = 0; n < 100 && page.data.busy; n++) await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(page.data.error, '');
    assert.equal(page.data.shiftOpen, false);
    assert.equal(page.data.rows[0][0].weight, 0.5);
    assert.ok((await learner('mp/day?day=2026-12-26')).plan);
  } finally {
    hooks.deregister();
    delete globalThis.Page;
    delete globalThis.wx;
  }
}
