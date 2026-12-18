import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { registerMiniProgramImports } from './support.mjs';
import { computeSessionMetrics, createInitialSetLogs } from '../miniprogram/utils/strength-calc.ts';

const day = '2026-12-17';
const event = dataset => ({ currentTarget: { dataset } });
const input = (key, value) => ({ ...event({ key }), detail: { value } });
const first = { exercise: 0, set: 0 };
const base = { unit: '次', sets: 2, qty: 8, load: 40, loadUnit: 'kg', restSec: 60 };
const items = [
  {
    ...base, name: '深蹲', method: 'progression',
    setTargets: [{ qty: 12, load: 20, warmup: true }, { qty: 6, load: 55, targetRpe: 8 }],
  },
  { ...base, name: '划船', method: 'superset', groupId: 'a' },
  { ...base, name: '推举', method: 'superset', groupId: 'a', sets: 1, restSec: 80 },
  { ...base, name: '屈腿', method: 'compound', groupId: 'b', sets: 1 },
  { ...base, name: '硬拉', method: 'compound', groupId: 'b', restSec: 70 },
  {
    ...base, name: '弯举', method: 'drop',
    setTargets: [{ qty: 6, load: 30 }, { qty: 10, load: 15 }],
  },
];

function mockService() {
  const memberships = [{ studentId: 11, gymId: 1, name: '甲' }, { studentId: 22, gymId: 2, name: '乙' }];
  const me = {
    user: { id: 9 }, memberships, activeMembership: memberships[0],
    profile: null, weeklyGoal: 3, profileRev: 'v0',
  };
  const state = { plan: { id: 100, items }, feedback: null, workout: null };
  const requests = [];
  const app = { jumpDay: '', scanCode: '', completion: null };
  const storage = new Map();
  const notices = [];
  let pending;
  let pause;
  let offline = false;

  function request({ url, data, success, fail }) {
    const target = new URL(url);
    const route = target.pathname.split('/api/mp/')[1] + target.search;
    requests.push({ route, data: structuredClone(data) });
    const reply = (body, statusCode = 200) => success({ data: structuredClone(body), statusCode });
    if (offline) return fail({ errMsg: 'Offline' });
    if (route === pause) {
      pause = null;
      pending = reply;
      return;
    }
    if (route === 'me') return reply(me);
    if (route.startsWith('calendar?')) return reply({ days: [] });
    if (route.startsWith('readiness?')) return reply({ today: null });
    if (route.startsWith('day?')) return reply(state);
    if (route === 'cycle-weeks' || route === 'cycle-reports') return reply([]);
    if (route === 'auth/switch-gym') {
      me.activeMembership = memberships[1];
      me.profile = null;
      me.weeklyGoal = 3;
      me.profileRev = 'other';
      return reply(me);
    }
    if (route === 'profile') {
      if (data.profileRev !== me.profileRev) return reply({ error: '档案已更新' }, 409);
      me.profile = data.profile;
      me.weeklyGoal = data.weeklyGoal;
      me.profileRev += '+';
      return reply(me);
    }
    if (route === 'workout' || route === 'feedback') {
      if (state.feedback || data.plan !== state.plan.id || data.rev !== (state.workout?.rev ?? 0)) {
        return reply({ error: '组次已更新' }, 409);
      }
      if (route === 'workout') {
        state.workout = { plan: data.plan, rev: data.rev + 1, setLogs: data.setLogs, source: 'student' };
        return reply(state.workout);
      }
      state.feedback = { ...data, source: 'student' };
      return reply({ metrics: computeSessionMetrics(state.plan.items, data.setLogs), newPrs: [] });
    }
    throw new Error('未模拟接口 ' + route);
  }

  return {
    wx: {
      request,
      getStorageSync: key => structuredClone(storage.get(key) ?? ''),
      setStorageSync: (key, value) => storage.set(key, structuredClone(value)),
      removeStorageSync: key => storage.delete(key),
      showToast: ({ title }) => notices.push(title),
      showModal: ({ success }) => success({ confirm: true }),
      navigateTo: ({ url }) => { app.url = url; },
      vibrateShort: () => notices.push('vibrate'),
    },
    app, me, state, requests, notices,
    posts: route => requests.filter(item => item.route === route).map(item => item.data),
    hold: route => { pause = route; },
    release: body => pending(body),
    disconnect: value => { offline = value; },
  };
}

async function training(page, service, storage) {
  const { state, me, posts } = service;
  await page.load(day);
  assert.equal(page.data.error, '');
  assert.equal(page.data.view, 'home');
  assert.equal(page.data.planned, 10);
  page.resume();
  assert.equal(page.data.view, 'focus');
  assert.equal(page.data.directory[0].sets[0].warmup, true);
  assert.match(page.data.directory[0].sets[1].target, /55 kg · 6 次 · 目标 RPE 8/);
  assert.equal(page.data.focus.entry.weight, 20);
  assert.equal(page.data.focus.entry.reps, 12);
  page.demo(event({ name: items[0].name }));
  assert.match(service.app.url, /exercise-detail/);
  page.toggleUnit(event(first));
  assert.equal(page.data.focus.entry.unit, 'lb');
  page.toggleUnit(event(first));
  page.step(event({ ...first, field: 'weight', delta: 2.5 }));
  page.step(event({ ...first, field: 'reps', delta: -1 }));
  assert.equal(page.data.focus.entry.weight, 22.5);
  assert.equal(page.data.focus.entry.reps, 11);
  page.toggleSet(event(first));
  assert.equal(page.data.focus.entry.weight, 55);
  assert.equal(page.data.remaining, 60);
  page.pauseTimer();
  page.adjustTimer(event({ delta: 15 }));
  assert.equal(page.data.remaining, 75);
  page.skip();
  page.directory();
  assert.equal(page.data.view, 'directory');
  page.jump(event(first));
  assert.equal(page.data.focus.entry.done, true);
  page.inputSet({ ...event({ ...first, field: 'weight' }), detail: { value: '25' } });
  page.resume();
  for (const [exercise, set, rest] of [
    [0, 1, 60], [1, 0, 0], [2, 0, 80], [1, 1, 60],
    [3, 0, 0], [4, 0, 70], [4, 1, 70], [5, 0, 0], [5, 1, 60],
  ]) {
    assert.equal(page.data.focus.exercise, exercise);
    assert.equal(page.data.focus.set, set);
    page.toggleSet(event({ exercise, set }));
    assert.equal(page.data.remaining, rest);
  }
  page.skip();
  assert.equal(page.data.view, 'review');
  assert.equal(page.data.percent, 100);
  page.selectRpe(event({ value: 7 }));
  page.note(input('note', '本机日志'));
  page.toggleArea(event({ name: '右膝' }));
  page.painLevel(event({ value: 4 }));
  page.painNote(input('pain', '本机说明'));
  assert.equal(storage.loadDraft(me.activeMembership, day).note, '本机日志');
  assert.equal(posts('workout').length, 0);
  await delay(560);
  assert.equal(posts('workout').length, 1);
  assert.equal(posts('feedback').length, 0);
  const [saved] = posts('workout');
  assert.deepEqual(Object.keys(saved).sort(), ['day', 'plan', 'rev', 'setLogs', 'student']);
  assert.doesNotMatch(JSON.stringify(saved), /rpe|note|pain|本机/i);
  assert.equal(saved.setLogs[0][0].weight, 25);
  assert.equal(saved.rev, 0);

  // A slow write must not acknowledge the next edit or roll the visible fields back.
  service.hold('workout');
  page.jump(event(first));
  page.step(event({ ...first, field: 'weight', delta: 2.5 }));
  const drain = page.flush();
  page.step(event({ ...first, field: 'weight', delta: 2.5 }));
  page.note(input('note', '编辑中'));
  assert.equal(posts('workout').length, 2);
  state.workout = { ...posts('workout').at(-1), rev: 2, source: 'student' };
  service.release(state.workout);
  await drain;
  assert.deepEqual(posts('workout').map(body => body.rev), [0, 1, 2]);
  assert.equal(state.workout.setLogs[0][0].weight, 30);
  assert.equal(page.data.workout.note, '编辑中');

  service.hold('day?day=' + day);
  const old = structuredClone(state);
  const reading = page.syncDay();
  page.step(event({ ...first, field: 'weight', delta: 2.5 }));
  await page.flush();
  service.release(old);
  await reading;
  assert.equal(page.data.focus.entry.weight, 32.5);
  assert.equal(page.revision, 4);

  service.disconnect(true);
  page.step(event({ ...first, field: 'weight', delta: 2.5 }));
  await page.flush();
  assert.match(page.data.syncError, /无法连接/);
  assert.equal(storage.loadDraft(me.activeMembership, day).setLogs[0][0].weight, 35);
  service.disconnect(false);
  await page.load(day);
  assert.equal(page.data.workout.setLogs[0][0].weight, 35);
  await page.flush();
  assert.equal(state.workout.setLogs[0][0].weight, 35);

  state.workout.rev++;
  state.workout.source = 'coach';
  state.workout.setLogs[0][0].weight = 40;
  page.step(event({ ...first, field: 'weight', delta: 2.5 }));
  await page.flush();
  assert.match(page.data.conflicts[0], /本机.*37.5kg.*云端.*40kg/);
  const writes = posts('workout').length;
  await page.load(day);
  assert.equal(page.data.conflicts.length, 1);
  await page.flush();
  assert.equal(posts('workout').length, writes);
  page.resolveConflict(event({ choice: 'cloud' }));
  assert.equal(page.data.workout.setLogs[0][0].weight, 40);
  assert.equal(page.data.workout.note, '编辑中');
  assert.equal(page.data.workout.rpe, 7);
  assert.equal(page.data.workout.painFlags.note, '本机说明');

  state.workout.rev++;
  state.workout.setLogs[0][0].weight = 50;
  await page.syncDay();
  assert.equal(page.data.workout.setLogs[0][0].weight, 50);
  assert.equal(page.data.status, '已同步教练记录');
  state.plan = { id: 101, items: [{ ...base, name: '新动作', sets: 1 }] };
  state.workout = { plan: 101, source: 'coach', rev: 1, setLogs: createInitialSetLogs(state.plan.items) };
  state.workout.setLogs[0][0].weight = 12;
  await page.syncDay();
  assert.equal(page.data.plan.id, 101);
  assert.equal(page.data.workout.setLogs[0][0].weight, 12);
  assert.equal(page.data.workout.note, '编辑中');
  assert.equal(page.data.completed, 0);
  page.resume();
  page.toggleSet(event(first));
  await page.submit();
  assert.equal(posts('feedback').length, 1);
  assert.equal(posts('feedback')[0].rev, 2);
  assert.equal(posts('feedback')[0].note, '编辑中');
  assert.equal(posts('feedback')[0].painFlags.note, '本机说明');
  assert.equal(storage.loadDraft(me.activeMembership, day), null);
  assert.match(service.app.url, /workout-complete/);

  state.feedback = null;
  state.workout = null;
  await page.load(day);
  page.resume();
  page.note(input('note', '未提交'));
  state.feedback = { source: 'coach', rpe: null, setLogs: createInitialSetLogs(state.plan.items, null, [[true]]) };
  await page.syncDay();
  assert.equal(page.data.byCoach, true);
  assert.equal(page.data.submitted, true);
  assert.equal(page.data.week.find(entry => entry.day === day).completed, true);
  page.toggleSet(event(first));
  assert.equal(page.data.completed, 1);
  assert.equal(posts('feedback').length, 1);
}

async function profile(page, service) {
  const { me, posts } = service;
  await page.refresh();
  page.chooseGoal(event({ goal: 4 }));
  page.edit(input('primaryGoal', '进步'));
  page.edit(input('weightKg', '55'));
  assert.equal(posts('profile').length, 0);
  await delay(710);
  assert.equal(posts('profile').length, 1);
  assert.equal(me.profile.weightKg, 55);
  assert.equal(me.weeklyGoal, 4);

  service.hold('profile');
  page.edit(input('weightKg', '56'));
  const saving = page.flush();
  page.edit(input('weightKg', '57'));
  page.chooseGoal(event({ goal: 6 }));
  assert.equal(posts('profile').length, 2);
  me.profile = posts('profile').at(-1).profile;
  me.profileRev = 'v2';
  service.release(me);
  await saving;
  assert.deepEqual(posts('profile').map(body => body.profileRev), ['v0', 'v0+', 'v2']);
  assert.equal(me.profile.weightKg, 57);
  assert.equal(me.weeklyGoal, 6);

  service.disconnect(true);
  page.edit(input('weightKg', '58'));
  assert.equal(await page.flush(), false);
  assert.match(page.data.saveError, /无法连接/);
  await page.changeGym(event({ gym: 2 }));
  assert.equal(posts('auth/switch-gym').length, 0);
  assert.equal(page.data.form.weightKg, '58');
  service.disconnect(false);
  assert.equal(await page.flush(), true);

  me.profileRev = 'remote';
  me.profile.heightCm = 168;
  page.edit(input('weightKg', '59'));
  assert.equal(await page.flush(), false);
  assert.equal(page.data.conflict, true);
  await page.restore(true);
  assert.equal(me.profile.weightKg, 59);
  assert.equal(me.profile.heightCm, 168);
  page.chooseGoal(event({ goal: 7 }));
  await page.changeGym(event({ gym: 2 }));
  assert.equal(posts('profile').at(-1).student, 11);
  assert.equal(posts('profile').at(-1).weeklyGoal, 7);
  assert.equal(page.data.goal, 3);
  assert.equal(page.data.form.weightKg, '');
  page.edit(input('weightKg', '62'));
  await page.flush();
  assert.equal(posts('profile').at(-1).student, 22);
  assert.equal(posts('profile').at(-1).profileRev, 'other');
}

export default async function verify() {
  const markup = name => readFileSync(new URL('../miniprogram/pages/' + name + '/index.wxml', import.meta.url), 'utf8');
  const today = markup('today');
  for (const [field, steps] of [['weight', [-0.5, 0.5]], ['reps', [-1, 1]]]) {
    for (const delta of steps) assert.ok(today.includes('data-field="' + field + '" data-delta="' + delta + '"'));
  }
  for (const handler of ['resume', 'directory', 'jump', 'demo', 'toggleSet', 'toggleUnit', 'adjustTimer']) {
    assert.ok(today.includes('bindtap="' + handler + '"'));
  }
  assert.doesNotMatch(markup('profile'), /bindtap="save"/);
  const hooks = registerMiniProgramImports();
  const service = mockService();
  const pages = [];
  globalThis.wx = service.wx;
  globalThis.getApp = () => service.app;
  globalThis.Page = definition => pages.push({
    ...definition,
    setData(patch) {
      Object.assign(this.data, structuredClone(patch));
    },
  });
  try {
    const storage = await import('../miniprogram/utils/storage.ts');
    const { buildWeekDays } = await import('../miniprogram/utils/format.ts');
    assert.equal(buildWeekDays(day, [{ day, completed: true, rpe: null }])[3].completed, true);
    storage.saveSession({ ...service.me, token: 'synthetic' });
    // The M3 suite may already have imported these pages in this process.
    await import('../miniprogram/pages/today/index.ts?v21-focus');
    await import('../miniprogram/pages/profile/index.ts?v21-focus');
    await training(pages[0], service, storage);
    await profile(pages[1], service);
  } finally {
    for (const page of pages) {
      clearTimeout(page.debounce);
      clearInterval(page.timer);
      clearInterval(page.polling);
    }
    hooks.deregister();
    delete globalThis.Page;
    delete globalThis.wx;
    delete globalThis.getApp;
  }
}

if (import.meta.main) {
  await verify();
  console.log('PASS v21-focus');
}
