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
const pages = ['login', 'progress', 'profile', 'today', 'workout-complete', 'exercise-detail', 'coach'];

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
  assert.deepEqual(app.tabBar.list.map(tab => tab.text), ['成果', '我的']);
  assert.deepEqual(app.tabBar.list.map(tab => tab.pagePath), ['pages/progress/index', 'pages/profile/index']);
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
  const webTheme = read('../web-coach/theme.css');
  assert.match(css, /prefers-color-scheme:\s*dark/);
  assert.doesNotMatch(css, /--bg-canvas:\s*#000000\b|#AF52DE|#BF5AF2|--accent-recovery/i);
  assert.doesNotMatch(webTheme, /--bg-canvas:\s*#000000\b|#AF52DE|#BF5AF2|--accent-recovery/i);
  for (const token of [
    '--bg-canvas: #F2F2F7;',
    '--bg-canvas: #0D0F12;',
    '--bg-card: #161A20;',
    '--data-emerald:',
    '--data-cyan:',
    '--data-indigo:',
    '--data-amber:',
    '--alert-danger:',
  ]) {
    assert.ok(css.includes(token), 'miniprogram/app.wxss 缺少 ' + token);
  }
  for (const token of [
    '--bg-canvas: #F5F4F0;',
    '--bg-canvas: #131311;',
    '--bg-card: #FFFFFF;',
    '--bg-card: #1B1B18;',
    '--bg-sidebar: #ECEAE3;',
    '--ink-btn: #1D1C19;',
  ]) {
    assert.ok(webTheme.includes(token), 'web-coach/theme.css 缺少 ' + token);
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
    switchTab({ url }) {
      navigation.push('tab:' + url);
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
  const [login, progress, profilePage, today, complete, library] = pageMap;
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
  // P1-1: today redirect shell lands straight on progress tab; profile openCoach resets preferStudent.
  today.onShow();
  assert.equal(adapter.navigation.at(-1), 'tab:/pages/progress/index');
  app.preferStudent = true;
  profilePage.openCoach();
  assert.equal(app.preferStudent, false);
  assert.equal(adapter.navigation.at(-1), '/pages/coach/index');
  // P1-2: login chooseCoach persists custom dev API base URL.
  login.setData({ dev: true, base: base + '/' });
  login.chooseCoach();
  assert.equal(config.getApiBaseUrl(), base);
  assert.equal(adapter.navigation.at(-1), '/pages/coach/index');

  const saved = {
    plan: plan.id,
    setLogs: [[
      { done: true, weight: 62.5, unit: 'kg', reps: 7, rpe: null },
      { done: false, weight: 60, unit: 'kg', reps: 8, rpe: null },
    ]],
    note: '训练日志',
    rpe: 8,
    painFlags: { areas: ['右膝'], level: 4, note: '组后' },
  };
  storage.saveDraft(owner, day, saved);
  assert.deepEqual(storage.loadDraft(owner, day), saved);
  assert.equal(storage.loadDraft({ ...owner, gymId: other.gymId }, day), null);
  assert.equal(storage.loadDraft({ ...owner, studentId: other.studentId }, day), null);
  assert.equal(storage.loadDraft(owner, format.shiftDay(day, 1)), null);
  storage.clearDraft(owner, day);
  assert.equal(storage.loadDraft(owner, day), null);

  const result = await mp.submitFeedback(student, day, saved);
  app.completion = {
    ...result, day, studentId: student, studentName: '小程', rpe: 8,
    completedSets: 1, plannedSets: 2,
    topExercises: [{ name: exercise.name, completedSets: 1, volumeKg: 437.5, bestE1rmKg: 77.1 }],
  };
  complete.onLoad();
  assert.deepEqual(complete.data.result, app.completion);
  assert.deepEqual(await mp.submitFeedback(student, day, saved), result);
  assert.deepEqual(result.newPrs.map(pr => pr.kind).sort(), ['e1rm', 'max_weight']);
  assert.equal(result.streakWeeks, 1);
  assert.equal(result.weeklyRing.sessionPct, 100);
  assert.equal(result.weeklyRing.setPct, 50);
  assert.equal(result.gymBrand.name, 'm3-alpha');
  assert.equal(result.painAlert, true);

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
  // V2.9 A4: Student-facing cycle-reports and progress stageSummary strictly omit coach notes
  assert.equal((await mp.getCycleReports())[0].report.note, '');
  await profilePage.refresh();
  assert.equal(profilePage.data.form.injuryTags, '左肩、右膝');
  await progress.load('month');
  assert.ok(progress.data.stageSummary && progress.data.stageSummary.sessionsCompleted >= 1);
  assert.equal(JSON.stringify(progress.data.synthesis).includes('阶段小结'), false);

  // Booking availability has its own loading state and ignores obsolete date responses.
  await progress.refreshBookings(day);
  const originalBookingRequest = wx.request;
  let heldBookingRequest;
  wx.request = options => {
    if (!options.url.includes('/api/mp/bookings?')) return originalBookingRequest(options);
    if (!heldBookingRequest) heldBookingRequest = options;
    else options.success({ statusCode: 400, data: { error: '模拟加载失败' } });
  };
  const olderBookingLoad = progress.refreshBookings('2026-12-19');
  await progress.refreshBookings('2026-12-20');
  assert.equal(progress.data.bookingLoadState, 'error');
  heldBookingRequest.success({
    statusCode: 200,
    data: {
      gymId: owner.gymId, studentId: owner.studentId, coach: { name: '教练' },
      bookings: [], busySlots: [{ startTime: '10:00', endTime: '11:00' }],
    },
  });
  await olderBookingLoad;
  assert.equal(progress.data.bookingLoadState, 'error');
  assert.equal(progress.data.busySlotsText, '');
  wx.request = originalBookingRequest;
  await progress.refreshBookings(day);
  assert.equal(progress.data.bookingLoadState, 'ready');

  // Collapsing the form retains the draft, while a different account cannot submit it.
  progress.toggleBookingForm();
  progress.pickBookingTime({ detail: { value: '13:30' } });
  progress.editBookingNote({ detail: { value: '训练安排' } });
  progress.toggleBookingForm();
  assert.equal(progress.data.bookingFormOpen, false);
  progress.toggleBookingForm();
  assert.equal(progress.data.bookingStartTime, '13:30');
  assert.equal(progress.data.bookingNote, '训练安排');
  const studentBookingRequestIds = [];
  wx.request = options => {
    if (!options.url.endsWith('/api/mp/bookings/create')) return originalBookingRequest(options);
    studentBookingRequestIds.push(options.data.clientRequestId);
    options.success({ statusCode: 409, data: { error: '时间冲突，请重新选择' } });
  };
  progress.submitBooking();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(progress.data.bookingError, /时间冲突/);
  assert.equal(progress.data.bookingNote, '训练安排');
  progress.toggleBookingForm();
  progress.toggleBookingForm();
  progress.submitBooking();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(studentBookingRequestIds.length, 2);
  assert.equal(studentBookingRequestIds[0], studentBookingRequestIds[1]);
  wx.request = originalBookingRequest;
  const previousSession = storage.getSession();
  storage.saveSession({
    ...previousSession,
    activeMembership: { ...previousSession.activeMembership, gymId: other.gymId, studentId: other.studentId },
  });
  progress.submitBooking();
  assert.match(progress.data.bookingError, /场馆或账号已切换/);
  storage.saveSession(previousSession);
  wx.showModal = options => options.success({ confirm: true });
  progress.discardBookingDraft();
  assert.equal(progress.data.bookingDraftActive, false);
  delete wx.showModal;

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
  const nextPlan = await a.publish(student, nextDay, items);
  const nextLogs = local.createInitialSetLogs(items);
  for (const index of [0, 1, 2, 3, 4, 6]) nextLogs[index][0].done = true;
  await mp.submitFeedback(student, nextDay, { plan: nextPlan, setLogs: nextLogs, rpe: 7, note: '', painFlags: null });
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
