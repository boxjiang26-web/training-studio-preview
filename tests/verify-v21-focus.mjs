import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { registerMiniProgramImports } from './support.mjs';
import { computeSessionMetrics, createInitialSetLogs } from '../miniprogram/utils/strength-calc.ts';

const day = '2026-12-17';
const event = dataset => ({ currentTarget: { dataset } });
const input = (key, value) => ({ ...event({ key }), detail: { value } });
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
  const requests = [];
  const app = { jumpDay: '', scanCode: '', completion: null, preferStudent: false };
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
    if (route === 'cycle-weeks' || route === 'cycle-reports') return reply([]);
    if (route === 'auth/bind') {
      if (data.code !== '123456') return reply({ error: '绑定码无效' }, 400);
      me.activeMembership = memberships[0];
      me.profile = null;
      me.profileRev = 'bound';
      return reply(me);
    }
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
      reLaunch: ({ url }) => { app.url = url; },
      switchTab: ({ url }) => { app.url = url; },
      vibrateShort: () => notices.push('vibrate'),
    },
    app, me, requests, notices,
    posts: route => requests.filter(item => item.route === route).map(item => item.data),
    hold: route => { pause = route; },
    release: (body, status) => pending(body, status),
    disconnect: value => { offline = value; },
  };
}

function verifyWorkoutFlowDomain(flow) {
  const { differences, focusDetails, nextTurn, restAfter, workoutSummary } = flow;
  const logs = createInitialSetLogs(items);
  assert.equal(logs[0][0].weight, 20);
  assert.equal(logs[0][0].reps, 12);
  assert.equal(logs[0][1].weight, 55);
  assert.equal(logs[0][1].reps, 6);
  const initialSummary = workoutSummary(items, logs);
  assert.equal(initialSummary.directory[0].sets[0].warmup, true);
  assert.match(initialSummary.directory[0].sets[1].target, /55 kg · 6 次 · 目标 RPE 8/);
  assert.equal(focusDetails(items, logs, { exercise: 0, set: 1 }).entry.weight, 55);
  assert.equal(restAfter(items, logs, { exercise: 1, set: 0 }), 0);
  logs[1][0].done = true;
  logs[2][0].done = true;
  assert.equal(restAfter(items, logs, { exercise: 2, set: 0 }), 80);
  assert.equal(restAfter(items, logs, { exercise: 5, set: 0 }), 0);
  logs[0][0].done = true;
  assert.deepEqual(nextTurn(items, logs, { exercise: 0, set: 0 }), { exercise: 0, set: 1 });
  const cloud = structuredClone(logs);
  cloud[0][0].weight = 40;
  assert.match(differences(items, logs, cloud)[0], /本机.*20kg.*云端.*40kg/);
  const summary = workoutSummary(items, logs);
  assert.equal(summary.planned, 10);
  assert.equal(summary.completed, 3);
  assert.ok(computeSessionMetrics(items, logs).totalVolumeKg > 0);
}

async function profile(page, service) {
  const { me, posts } = service;
  assert.equal(await page.refresh(), true);
  assert.equal(page.data.profileOpen, false);
  assert.equal(page.data.bindingOpen, false);
  const assertProtected = () => {
    page.toggleProfile();
    assert.equal(page.data.profileOpen, true);
    assert.equal(page.data.profileDirty, true);
  };
  page.chooseGoal(event({ goal: 4 }));
  page.edit(input('injuryNotes', '右肩热身'));
  page.edit(input('weightKg', '55'));
  assertProtected();
  assert.equal(await page.refresh(), false);
  assert.equal(posts('profile').length, 0);
  await delay(710);
  assert.equal(posts('profile').length, 1);
  assert.equal(me.profile.weightKg, 55);
  assert.equal(me.weeklyGoal, 4);
  assert.equal(page.data.profileDirty, false);
  assert.equal(page.data.profileOpen, true);
  page.toggleProfile();
  assert.equal(page.data.profileOpen, false);

  service.hold('profile');
  page.edit(input('weightKg', '56'));
  const saving = page.flush();
  assert.equal(page.data.profileSaving, true);
  assertProtected();
  page.edit(input('weightKg', '57'));
  page.chooseGoal(event({ goal: 6 }));
  assert.equal(posts('profile').length, 2);
  me.profile = posts('profile').at(-1).profile;
  me.profileRev = 'v2';
  service.release(me);
  await saving;
  assert.equal(page.data.profileSaving, false);
  assert.equal(page.data.profileDirty, false);
  assert.deepEqual(posts('profile').map(body => body.profileRev), ['v0', 'v0+', 'v2']);
  assert.equal(me.profile.weightKg, 57);
  assert.equal(me.weeklyGoal, 6);

  service.disconnect(true);
  page.edit(input('weightKg', '58'));
  assert.equal(await page.flush(), false);
  assert.match(page.data.saveError, /无法连接/);
  assertProtected();
  page.toggleBinding();
  page.editCode(input('code', '123456'));
  await page.changeGym(event({}));
  assert.equal(posts('auth/bind').length, 0);
  assert.equal(page.data.bindingOpen, true);
  assert.equal(page.data.code, '123456');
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
  assertProtected();
  await page.changeGym(event({ gym: 2 }));
  assert.equal(posts('auth/switch-gym').length, 0);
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
  page.editCode(input('code', '999999'));
  await page.changeGym(event({}));
  assert.equal(page.data.bindingOpen, true);
  assert.equal(page.data.code, '999999');
  assert.equal(page.data.me.activeMembership.studentId, 22);
  page.editCode(input('code', '123456'));
  service.hold('me');
  const binding = page.changeGym(event({}));
  await delay(10);
  service.release({ error: '读取失败' }, 400);
  await binding;
  assert.ok(page.data.error);
  assert.equal(page.data.bindingOpen, true);
  assert.equal(page.data.code, '123456');
  await page.changeGym(event({}));
  assert.equal(posts('auth/bind').length, 2);
  assert.equal(await page.refresh(), true);
  assert.equal(page.data.me.activeMembership.studentId, 11);
  assert.equal(page.data.bindingOpen, false);
  assert.equal(page.data.code, '');
  assert.equal(page.data.error, '');
  page.edit(input('weightKg', '301'));
  assert.equal(await page.flush(), false);
  assertProtected();
  await page.restore(false);
  assert.equal(page.data.profileDirty, false);
  assert.equal(page.data.profileOpen, true);
  page.toggleProfile();
  assert.equal(page.data.profileOpen, false);
}

export default async function verify() {
  const markup = name => readFileSync(new URL('../miniprogram/pages/' + name + '/index.wxml', import.meta.url), 'utf8');
  const today = markup('today');
  const profileMarkup = markup('profile');
  // V2.6: Student today page is stripped to a clean redirect shell; profile switches via openCoach.
  assert.doesNotMatch(today, /focused-set|plan\.items|bindtap="resume"|bindtap="directory"/);
  assert.ok(today.includes('bindtap="openProgress"'));
  assert.ok(today.includes('bindtap="openCoach"'));
  assert.doesNotMatch(profileMarkup, /已发布训练周|bindtap="week"|bindtap="save"|<navigator/);
  assert.ok(profileMarkup.includes('bindtap="openCoach"'));
  assert.ok(profileMarkup.indexOf('动作示范库') < profileMarkup.indexOf('本馆个人档案'));
  for (const action of ['保留本机修改', '读取云端', '重试']) {
    assert.ok(profileMarkup.includes(action) && profileMarkup.indexOf(action) < profileMarkup.indexOf('wx:if="{{profileOpen}}"'));
  }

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
    const flow = await import('../miniprogram/utils/workout-flow.ts');
    verifyWorkoutFlowDomain(flow);
    const storage = await import('../miniprogram/utils/storage.ts');
    const { buildWeekDays } = await import('../miniprogram/utils/format.ts');
    assert.equal(buildWeekDays(day, [{ day, completed: true, rpe: null }])[3].completed, true);
    storage.saveSession({ ...service.me, token: 'synthetic' });
    await import('../miniprogram/pages/today/index.ts?v21-focus');
    await import('../miniprogram/pages/profile/index.ts?v21-focus');
    pages[0].onShow();
    assert.equal(service.app.url, '/pages/progress/index');
    await profile(pages[1], service);
  } finally {
    for (const page of pages) {
      clearTimeout(page.debounce);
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
