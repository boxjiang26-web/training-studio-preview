import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { item, registerMiniProgramImports } from './support.mjs';
import * as shared from '../shared/strength-calc.ts';
import * as local from '../miniprogram/utils/strength-calc.ts';
import { GENDER_OPTIONS, PAIN_AREAS, TRAINING_LEVELS } from '../server/profile-pain.mjs';

const root = new URL('../miniprogram/', import.meta.url);
const read = file => fs.readFileSync(new URL(file, root), 'utf8').replaceAll('\r\n', '\n');
const json = file => JSON.parse(read(file));
const pages = ['login', 'today', 'progress', 'profile', 'workout-complete', 'exercise-detail', 'coach'];

function auditProject() {
  const project = json('project.config.json');
  assert.equal(project.miniprogramRoot, './');
  assert.equal(project.compileType, 'miniprogram');
  assert.equal(project.appid, 'touristappid');
  assert.deepEqual(project.setting.useCompilerPlugins, ['typescript']);
  assert.equal(project.setting.urlCheck, false);
  for (const key of ['es6', 'enhance', 'postcss']) assert.equal(project.setting[key], true);
  assert.equal(json('tsconfig.json').compilerOptions.strict, true);
  const app = json('app.json');
  assert.equal(app.darkmode, true);
  assert.equal(app.style, 'v2');
  assert.equal(app.themeLocation, 'theme.json');
  assert.deepEqual(app.pages, pages.map(page => 'pages/' + page + '/index'));
  assert.deepEqual(app.tabBar.list.map(tab => tab.text), ['今日', '成果', '我的']);
  assert.deepEqual(app.tabBar.list.map(tab => tab.pagePath), ['pages/today/index', 'pages/progress/index', 'pages/profile/index']);
  for (const tab of app.tabBar.list) {
    for (const key of ['iconPath', 'selectedIconPath']) {
      assert.ok(tab[key], tab.text + ' ' + key);
      const stat = fs.statSync(new URL(tab[key], root));
      assert.ok(stat.size > 64 && stat.size < 40 * 1024, tab[key] + ' size ' + stat.size);
    }
  }
  const themes = json(app.themeLocation);
  const keys = [...JSON.stringify(app).matchAll(/"@(\w+)"/g)].map(match => match[1]);
  assert.equal(new Set(keys).size, 8);
  for (const theme of ['light', 'dark']) {
    for (const key of keys) assert.ok(themes[theme][key], theme + ' ' + key);
  }
  const css = read('app.wxss');
  assert.match(css, /prefers-color-scheme:\s*dark/);
  for (const [declaration] of read('../web-coach/theme.css').matchAll(/--[\w-]+:[^;]+;/g)) {
    assert.ok(css.includes(declaration), declaration);
  }
  for (const file of ['app.ts', 'typings/wx.d.ts', 'utils/types.ts', 'utils/strength-calc.ts']) {
    assert.ok(read(file).trim());
  }
  for (const page of app.pages) {
    for (const ext of ['ts', 'wxml', 'wxss', 'json']) assert.ok(read(page + '.' + ext).trim());
    assert.ok(json(page + '.json').navigationBarTitleText);
    const source = read(page + '.ts');
    for (const [, handler] of read(page + '.wxml').matchAll(/bind\w+="(\w+)"/g)) {
      assert.match(source, new RegExp('\\b' + handler + '\\b'), page + ' ' + handler);
    }
  }
  for (const file of fs.readdirSync(root, { recursive: true })) {
    if (!/\.(ts|json|wxml|wxss|md)$/.test(file)) continue;
    assert.doesNotMatch(read(file.split(path.sep).join('/')),
      /\bai\b|deepseek|ai_weeks|training_memory|messages|私信|聊天|副驾驶/i, file);
  }
  for (const file of ['types.ts', 'strength-calc.ts', 'record-groups.ts', 'muscle-groups.ts']) {
    assert.deepEqual(
      fs.readFileSync(new URL('utils/' + file, root)),
      fs.readFileSync(new URL('../shared/' + file, root)),
      file + ' 与共享模块不一致',
    );
  }
}

function compareCalculations() {
  const items = [
    { ...item, sets: 2, load: 80, loadUnit: 'kg', restSec: 60, targetRpe: 7, tempo: '3010' },
    { ...item, load: 100, loadUnit: 'lb' },
    { ...item, load: 75, loadUnit: '%1RM' },
    { ...item, unit: '秒', loadUnit: '自重' },
  ];
  function run(calc) {
    const logs = calc.createInitialSetLogs(items, null, [[true, false], [true], [true], [true]]);
    assert.equal(logs[0][0].done, true);
    assert.equal(logs[0][0].reps, null);
    assert.equal(calc.computeSessionMetrics(items, logs).totalVolumeKg, 0);
    return {
      epley: [0, 1, 5, 12, 13].map(n => calc.calculateEpley1RM(72.5, n)),
      logs,
      restored: calc.createInitialSetLogs(items, logs),
      tags: items.map(calc.formatPrescriptionTags),
      metrics: calc.computeSessionMetrics(items, logs),
      loads: [0, 65, 82.5, 100].map(pct => calc.calculateSuggestedLoadFrom1RM(115, pct)),
      week: calc.getIsoWeekBounds('2027-01-03'),
      rings: [calc.computeWeeklyRing(4, 3, 9, 12), calc.computeWeeklyRing(0, 0, 0, 0)],
    };
  }
  assert.deepEqual(run(local), run(shared));
}

function wxAdapter(base) {
  const storage = new Map();
  const navigation = [];
  const notices = [];
  const vibrations = [];
  const wx = {
    setStorageSync(key, value) {
      storage.set(key, structuredClone(value));
    },
    getStorageSync(key) {
      return structuredClone(storage.get(key) ?? '');
    },
    removeStorageSync(key) {
      storage.delete(key);
    },
    reLaunch({ url }) {
      navigation.push(url);
    },
    navigateTo({ url }) {
      navigation.push(url);
    },
    showToast({ title }) {
      notices.push(title);
    },
    vibrateShort({ type }) {
      vibrations.push(type);
    },
    request({ url, header, method, data, success, fail }) {
      assert.equal(new URL(url).origin, base);
      assert.equal(new URL(url).pathname.startsWith('/api/mp/'), true);
      if (!url.endsWith('/wechat-login')) assert.match(header.Authorization, /^Bearer [a-f0-9]{64}$/);
      fetch(url, {
        headers: header,
        method,
        body: JSON.stringify(data),
        signal: AbortSignal.timeout(10000),
      }).then(async response => ({
        statusCode: response.status,
        data: await response.json(),
      })).then(success, fail);
    },
  };
  return { wx, navigation, notices, vibrations };
}

async function verifyNetworkFailures(mp, storage) {
  const original = wx.request;
  let calls = 0;
  try {
    wx.request = options => {
      calls++;
      if (calls === 1) options.fail({ errMsg: 'request:fail timeout' });
      else options.success({ statusCode: 200, data: { ok: true } });
    };
    assert.deepEqual(await mp.request('me'), { ok: true });
    assert.equal(calls, 2);
    for (const [message, expected, attempts] of [
      ['url not in domain list', /合法域名/, 1],
      ['SSL handshake', /安全连接/, 1],
      ['ERR_NAME_NOT_RESOLVED', /解析/, 2],
    ]) {
      calls = 0;
      wx.request = options => {
        calls++;
        options.fail({ errMsg: message });
      };
      await assert.rejects(mp.request('me'), expected);
      assert.equal(calls, attempts);
    }
    calls = 0;
    wx.request = options => {
      calls++;
      options.fail({ errMsg: 'timeout', errno: 123 });
    };
    await assert.rejects(mp.request('feedback', {}), /超时.*123/);
    assert.equal(calls, 1);
    const pending = mp.request('me');
    storage.saveSession({ token: 'synthetic' });
    await assert.rejects(pending, /已切换/);
    assert.equal(calls, 2);
  } finally {
    storage.clearSession();
    wx.request = original;
  }
}

async function lifecycle(api, base, adapter, app, pageMap) {
  const mp = await import('../miniprogram/utils/api.ts');
  const storage = await import('../miniprogram/utils/storage.ts');
  const config = await import('../miniprogram/utils/config.ts');
  const format = await import('../miniprogram/utils/format.ts');
  const { readCode } = await import('../miniprogram/utils/navigation.ts');
  for (const name of pages) await import('../miniprogram/pages/' + name + '/index.ts');
  assert.equal(pageMap.length, pages.length);
  const [login, today, progress, profilePage, complete, library] = pageMap;
  assert.deepEqual(format.PAIN_AREAS, PAIN_AREAS);
  assert.deepEqual(format.GENDER_OPTIONS, GENDER_OPTIONS);
  assert.deepEqual(format.TRAINING_LEVELS, TRAINING_LEVELS);
  assert.equal(readCode({ scene: 'code%3D012345' }), '012345');
  assert.equal(readCode({ scene: '%XX' }), '');
  assert.equal(readCode({ code: '001234' }), '001234');
  assert.equal(config.getApiBaseUrl(), 'http://127.0.0.1:4186');
  config.setApiBaseUrl(base + '/');
  assert.equal(config.getApiBaseUrl(), base);
  await verifyNetworkFailures(mp, storage);

  const a = await api.gym('m3-alpha');
  const b = await api.gym('m3-beta');
  const { id: student } = await a('students', { name: '小程' });
  const claim = await a('coach/student/bind-code', { student });
  const join = await b('coach/gym-join-code', {});
  const { exercise } = await a('coach/exercises', { name: '本馆深蹲', notes: '动作提示' });
  const session = await mp.wechatLogin('dev:m3-runner');
  assert.equal(session.activeMembership, null);
  assert.equal(storage.getSession().token, session.token);
  login.onLoad({ scene: claim.mpScene });
  assert.equal(login.data.code, claim.code);
  assert.equal(login.data.signedIn, true);
  const owner = (await mp.bindCode(claim.mpScene)).activeMembership;
  assert.equal(owner.studentId, student);
  const localNote = { plan: 501, note: '仅属于原训练', setLogs: [], painFlags: null, rpe: 6 };
  storage.saveDraft(owner, '2026-12-18', localNote, 3, false);
  const cached = storage.loadDraftState(owner, '2026-12-18');
  assert.equal(storage.alignDraft(owner, '2026-12-18', cached, 500, [500]), null);
  assert.equal(storage.loadDraft(owner, '2026-12-18'), null);
  const moved = storage.alignDraft(owner, '2026-12-19', null, 501, [501]);
  assert.deepEqual(moved.draft, localNote);
  assert.equal(moved.rev, 3);
  storage.clearDraft(owner, '2026-12-19');
  const other = (await mp.bindCode(join.code, '入馆学员')).activeMembership;
  assert.equal(other.name, '入馆学员');
  assert.equal(other.gymId, b.gymId);
  assert.equal((await mp.switchGym(a.gymId)).memberships.length, 2);
  const [, switched] = await Promise.all([mp.switchGym(b.gymId), mp.getMe()]);
  assert.equal(switched.activeMembership.studentId, other.studentId);
  assert.deepEqual((await mp.getExercises()).customExercises, []);
  await mp.switchGym(a.gymId);
  assert.equal((await mp.getMe()).activeMembership.studentId, student);
  const profile = { injuryTags: ['左肩', '右膝'], weightKg: 63.5 };
  await mp.saveProfile(student, 1, profile);
  const me = await mp.getMe();
  assert.equal(me.weeklyGoal, 1);
  assert.deepEqual(me.profile.injuryTags, profile.injuryTags);
  assert.equal(me.profile.weightKg, profile.weightKg);

  const day = '2026-12-14';
  const { id: cycle } = await a('coach/cycle/create', { student, start: day, goal: '基础力量', weeks: 2 });
  const move = { ...item, name: exercise.name, sets: 2, load: 60, loadUnit: 'kg', restSec: 90 };
  await a('coach/cycle/publish', {
    student, cycle, idx: 0, rev: 0, days: [[move], [], [], [], [], [], []],
  });
  const calendar = await mp.getCalendar(day);
  const overview = await mp.getToday(day, day);
  assert.deepEqual(overview.days, calendar.days);
  assert.equal(overview.state.overview.me.activeMembership.studentId, student);
  assert.ok(!('history' in overview.state.overview));
  assert.ok(!('customExercises' in overview.me));
  const week = format.buildWeekDays('2026-12-20', calendar.days);
  assert.equal(week[0].day, day);
  assert.equal(week[6].day, '2026-12-20');
  assert.equal(week[0].published, true);
  assert.equal(week[0].completed, false);
  const { plan, draft } = await mp.getDay(day);
  assert.equal(draft, null);
  assert.equal(plan.items[0].name, exercise.name);
  const ready = { sleep: 1, fatigue: 2, soreness: 3, mood: 2, note: '晨起' };
  assert.equal((await mp.saveReadiness(student, day, ready)).lowAlert, true);
  assert.equal((await mp.getReadiness(day)).today.score, 2);

  const event = dataset => ({ currentTarget: { dataset } });
  const position = { exercise: 0, set: 0 };
  storage.saveDraft(owner, day, { plan: plan.id + 1, note: '过期草稿' });
  await today.load(day);
  assert.equal(today.data.workout.note, '');
  assert.match(adapter.notices.pop(), /计划已更新/);
  assert.equal(today.data.low, true);
  try {
    today.toggleUnit(event(position));
    assert.equal(today.data.workout.setLogs[0][0].unit, 'lb');
    today.toggleUnit(event(position));
    const weightInput = event({ ...position, field: 'weight' });
    assert.equal(today.inputSet({ ...weightInput, detail: { value: '2001' } }), '60');
    today.inputSet({ ...weightInput, detail: { value: '60.' } });
    assert.equal(today.data.weightText, '60.');
    today.inputSet({ ...weightInput, detail: { value: '60' } });
    today.step(event({ ...position, field: 'weight', delta: 2.5 }));
    today.step(event({ ...position, field: 'reps', delta: -1 }));
    today.toggleSet(event(position));
    assert.equal(today.data.remaining, 90);
    today.pauseTimer();
    today.adjustTimer(event({ delta: 15 }));
    assert.equal(today.data.remaining, 105);
    assert.equal(today.data.paused, true);
    today.pauseTimer();
    today.onHide();
    today.deadline = Date.now() - 1;
    today.watchTimer();
    assert.equal(today.data.remaining, 0);
    assert.deepEqual(adapter.vibrations, ['medium']);
  } finally {
    today.skip();
  }
  today.selectRpe(event({ value: 8 }));
  today.note({ detail: { value: '训练日志' } });
  today.toggleArea(event({ name: '右膝' }));
  today.painLevel(event({ value: 4 }));
  today.painNote({ detail: { value: '组后' } });
  const saved = storage.loadDraft(owner, day);
  assert.deepEqual(saved, {
    plan: plan.id,
    setLogs: [[
      { done: true, weight: 62.5, unit: 'kg', reps: 7, rpe: null },
      { done: false, weight: 60, unit: 'kg', reps: 8, rpe: null },
    ]],
    note: '训练日志', rpe: 8, painFlags: { areas: ['右膝'], level: 4, note: '组后' },
  });
  assert.equal(storage.loadDraft({ ...owner, gymId: other.gymId }, day), null);
  assert.equal(storage.loadDraft({ ...owner, studentId: other.studentId }, day), null);
  assert.equal(storage.loadDraft(owner, format.shiftDay(day, 1)), null);
  storage.clearDraft(owner, day);
  assert.equal(storage.loadDraft(owner, day), null);
  storage.saveDraft(owner, day, saved);
  await today.load(day);
  assert.deepEqual(today.data.workout, saved);
  assert.equal(today.data.metrics.totalVolumeKg, 437.5);
  await today.submit();
  assert.deepEqual(adapter.notices, []);
  assert.equal(storage.loadDraft(owner, day), null);
  assert.equal(adapter.navigation.at(-1), '/pages/workout-complete/index');
  complete.onLoad();
  const result = await mp.submitFeedback(student, day, saved);
  assert.deepEqual(app.completion, {
    ...result, day, studentId: student, studentName: '小程', rpe: 8,
    completedSets: 1, plannedSets: 2,
    topExercises: [{ name: exercise.name, completedSets: 1, volumeKg: 437.5, bestE1rmKg: 77.1 }],
  });
  assert.deepEqual(complete.data.result, app.completion);
  assert.deepEqual(await mp.submitFeedback(student, day, saved), result);
  assert.deepEqual(result.newPrs.map(pr => pr.kind).sort(), ['e1rm', 'max_weight']);
  assert.equal(result.streakWeeks, 1);
  assert.equal(result.weeklyRing.sessionPct, 100);
  assert.equal(result.weeklyRing.setPct, 50);
  assert.equal(result.gymBrand.name, 'm3-alpha');
  assert.equal(result.painAlert, true);
  await today.load(day);
  assert.equal(today.data.submitted, true);
  assert.equal(today.data.week[0].completed, true);
  assert.ok(storage.loadPlanCache(owner, day)?.plan?.id === plan.id);
  await today.openPoster();
  assert.equal(adapter.navigation.at(-1), '/pages/workout-complete/index');
  assert.equal(app.completion.day, day);
  assert.equal(app.completion.completedSets, 1);
  today.selectRpe(event({ value: 1 }));
  assert.equal(today.data.workout.rpe, 8);

  for (const range of ['week', 'month', 'quarter', 'year']) {
    const data = await mp.getAnalytics(range, day);
    assert.equal(data.range, range);
    assert.deepEqual(data.volumeSeries, [{ day, value: 437.5 }]);
    assert.equal(data.rpeSeries[0].value, 8);
    assert.equal(data.readinessSeries[0].value, 2);
    assert.equal(data.painHistory[0].note, '组后');
    assert.equal(data.personalRecords.length, 2);
    await progress.load(range);
    assert.equal(progress.data.error, '');
    assert.ok(progress.data.summary);
  }
  assert.deepEqual(await mp.getCycleWeeks(), [{ week: day, number: 1, goal: '基础力量' }]);
  await a('coach/cycle/confirm-review', { student, cycle, note: '阶段小结', reviewRev: 0 });
  const { version } = await a('coach/cycle/preview-report', { student, cycle });
  await a('coach/cycle/send-report', { student, cycle, version });
  assert.equal((await mp.getCycleReports())[0].report.note, '阶段小结');
  await profilePage.refresh();
  assert.equal(profilePage.data.weeks[0].week, day);
  assert.equal(profilePage.data.form.injuryTags, '左肩、右膝');
  assert.equal(profilePage.data.reports[0].report.note, '阶段小结');
  const exercises = await mp.getExercises();
  assert.ok(exercises.catalog.some(row => row.video));
  assert.deepEqual(exercises.customExercises, [exercise]);
  const repeated = await mp.getExercises();
  assert.equal(repeated.catalog, exercises.catalog);
  assert.deepEqual(repeated.customExercises, [exercise]);
  const single = await mp.getExercises(exercise.name);
  assert.deepEqual(single.catalog, []);
  assert.deepEqual(single.customExercises, [exercise]);
  library.initialName = encodeURIComponent(exercise.name);
  await library.load();
  assert.equal(library.data.detail.notes, '动作提示');
  library.search({ detail: { value: exercise.name } });
  assert.equal(library.data.count, 1);

  const nextDay = format.shiftDay(day, 1);
  const names = [...new Set(exercises.catalog.map(entry => entry.name))].slice(0, 6);
  assert.equal(names.length, 6);
  const items = [...names, names[0]].map((name, index) => ({
    ...item, name, qty: 1, load: (index + 1) * 10, loadUnit: 'kg',
  }));
  await a.publish(student, nextDay, items);
  await today.load(nextDay);
  await today.quickReady(event({ level: 'good' }));
  assert.equal(today.data.readyLevel, 'good');
  assert.equal(today.data.score, 5);
  for (const index of [0, 1, 2, 3, 4, 6]) today.toggleSet(event({ exercise: index, set: 0 }));
  today.selectRpe(event({ value: 7 }));
  await today.submit();
  assert.equal(app.completion.day, nextDay);
  assert.equal(app.completion.completedSets, 6);
  assert.equal(app.completion.plannedSets, 7);
  assert.deepEqual(app.completion.topExercises.map(entry => entry.name), [names[0], names[4], names[3], names[2]]);
  assert.deepEqual(app.completion.topExercises[0], {
    name: names[0], completedSets: 2, volumeKg: 80, bestE1rmKg: 70,
  });
  const analytics = await mp.getAnalytics('week', nextDay);
  await progress.load('week');
  assert.equal(progress.data.recordTotal, new Set(analytics.personalRecords.map(row => row.exercise)).size);
  assert.equal(progress.data.visibleRecords.length, 3);
  progress.turnRecords(event({ delta: 1 }));
  assert.equal(progress.data.recordPage, 1);
  assert.equal(progress.data.visibleRecords.length, 3);
  progress.data.summary = {
    exercises: names, e1rmSeries: analytics.e1rmSeries,
  };
  progress.selectExercise({ detail: { value: '3' } });
  assert.deepEqual(progress.data.strength, [{ exercise: names[3], day: nextDay, value: 40 }]);
  complete.onLoad();
  complete.onUnload();
  assert.equal(app.completion, null);

  const stale = storage.getSession();
  await mp.logout();
  assert.equal(storage.getSession(), null);
  storage.saveSession(stale);
  await assert.rejects(mp.getMe(), /请先登录/);
  assert.equal(storage.getSession(), null);
  assert.equal(adapter.navigation.at(-1), '/pages/login/index');
}

export default async function verify(api, base) {
  auditProject();
  compareCalculations();
  const adapter = wxAdapter(base);
  const pageMap = [];
  const app = { scanCode: '', jumpDay: '', completion: null };
  const hooks = registerMiniProgramImports();
  globalThis.wx = adapter.wx;
  globalThis.getApp = () => app;
  globalThis.Page = options => {
    pageMap.push({
      ...options,
      setData(patch) {
        Object.assign(this.data, patch);
      },
    });
  };
  try {
    await lifecycle(api, base, adapter, app, pageMap);
  } finally {
    hooks.deregister();
    delete globalThis.Page;
    delete globalThis.getApp;
    delete globalThis.wx;
  }
}
