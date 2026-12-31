import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { ensureBootstrapSuperadmin } from '../server/auth.mjs';
import { bindClientOps, postgresInitialization } from '../server/db-postgres.mjs';
import { startServer } from '../server/server-core.mjs';
import { createInitialSetLogs } from '../shared/strength-calc.ts';
import {
  drawActivityRings, drawTrendChart, drawSharePoster, drawSynthesisPoster, computeReportPosterHeight,
} from '../miniprogram/utils/canvas-charts.ts';
import { createClient, item, password, registerMiniProgramImports, withServer } from './support.mjs';
import { recordingContext, workout } from './verify-m4-canvas-poster.mjs';

const root = new URL('../miniprogram/', import.meta.url);
const day = offset => new Date(Date.UTC(2027, 6, 5 + offset)).toISOString().slice(0, 10);

async function verifySynthesis(api) {
  const coach = await api.gym('v211-alpha');
  const outside = await api.gym('v211-other');
  const { id: student } = await coach('students', { name: '甲馆学员' });
  const { id: other } = await outside('students', { name: '乙馆学员' });
  const mp = await api.bind(coach, student, 'v211-student');
  const query = 'mp/synthesis?range=week&day=' + day(6);
  const empty = await mp(query);
  assert.deepEqual(empty.trainedDays, []);
  assert.equal(empty.overview.setCompletionPct, null);
  assert.equal(empty.startDay, day(0));
  assert.equal(empty.endDay, day(6));
  await mp(query + '&student=' + other, undefined, 403);
  await mp('mp/auth/switch-gym', { gymId: outside.gymId }, 403);
  await outside('mp/synthesis', undefined, 403);
  const adhoc = offset => coach('coach/adhoc/save', {
    student, day: day(offset), confirm: true, coachNote: 'PRIVATE_COACH_211',
    entries: [{ name: '杠铃卧推', load: 50, reps: 6 }],
  });
  for (const offset of [7, -1, 0]) {
    const result = await adhoc(offset);
    assert.equal(result.feedback.coachNote, 'PRIVATE_COACH_211');
  }
  const unplanned = await mp(query);
  assert.deepEqual(unplanned.trainedDays, [day(0)]);
  assert.equal(unplanned.overview.plannedSets, 0);
  assert.equal(unplanned.overview.setCompletionPct, null);

  const items = [{ ...item, sets: 3 }];
  const plan = await coach.publish(student, day(6), items);
  const scheduled = await mp(query);
  assert.equal(scheduled.overview.setCompletionPct, 0);
  assert.deepEqual(scheduled.trainedDays, [day(0)]);
  const setLogs = createInitialSetLogs(items);
  setLogs[0][0].done = true;
  setLogs[0][1].done = true;
  await mp('mp/feedback', { plan, day: day(6), setLogs, rpe: 6, note: 'PRIVATE_LOG_211' });
  await coach('coach/assessments/create', {
    student, day: day(3), metric: '立定跳远', score: 201, unit: 'cm', condition: '标准', note: 'PRIVATE_TEST_211',
  });
  const { id: cycle } = await coach('coach/cycle/create', {
    student, start: day(0), goal: '阶段测试', weeks: 2,
  });
  await coach('coach/cycle/confirm-review', { student, cycle, reviewRev: 0, note: 'PRIVATE_CYCLE_211' });
  const mixed = await mp(query + '&cycleId=' + cycle);
  assert.deepEqual(mixed.trainedDays, [day(0), day(6)]);
  assert.equal(mixed.overview.setCompletionPct, 67);
  assert.equal(mixed.assessments.length, 1);
  assert.doesNotMatch(JSON.stringify(mixed), /PRIVATE_|"(coachNote|cycle|note|points)"\s*:/);
  assert.deepEqual(Object.keys(mixed).sort(), [
    'assessments', 'endDay', 'liftHighlights', 'overview', 'range', 'startDay', 'student', 'trainedDays',
  ]);
  const full = await coach('coach/student/synthesis?student=' + student + '&start=' + day(0) + '&end=' + day(6));
  assert.equal(full.overview.setCompletionPct, 66.7);
  assert.deepEqual(full.trainedDays, mixed.trainedDays);

  // Weekly aggregation of loadSeries must never collapse actual training days.
  for (let i = 8; i <= 21; i++) await adhoc(i);
  const month = await mp('mp/synthesis?range=month&day=' + day(21));
  assert.deepEqual(month.trainedDays, [day(-1), day(0), ...Array.from({ length: 16 }, (_, i) => day(6 + i))]);
  return mixed;
}

function verifyAssets() {
  assert.deepEqual(fs.readFileSync(new URL('utils/types.ts', root)), fs.readFileSync(new URL('../shared/types.ts', root)));
  for (const file of fs.readdirSync(root, { recursive: true }).filter(name => name.endsWith('.wxss'))) {
    const css = fs.readFileSync(new URL(file.replaceAll('\\', '/'), root), 'utf8');
    assert.doesNotMatch(css, /(?:filter|mix-blend-mode|aspect-ratio)\s*:/i, file);
  }
  let total = 0;
  for (const name of ['hero-atmosphere', 'muscle-sculpture-dual']) {
    const jpg = fs.readFileSync(new URL('assets/' + name + '.jpg', root));
    assert.ok(jpg.length > 0 && jpg.length <= 35 * 1024);
    assert.equal(jpg.readUInt16BE(0), 0xffd8);
    const frame = jpg.indexOf(Buffer.from([0xff, 0xc0]));
    assert.ok(frame > 0);
    const width = jpg.readUInt16BE(frame + 7);
    const height = jpg.readUInt16BE(frame + 5);
    if (name === 'hero-atmosphere') assert.ok(width >= 760 && width <= 800);
    else assert.equal(width * 3, height * 4);
    total += jpg.length;
  }
  assert.ok(total <= 70 * 1024);
}

function verifyDrawings(report, theme, accent, color) {
  const base = { theme, accent, dualTicks: true, sessionPct: 60 };
  for (const setPct of [null, 0, 67]) {
    const { ctx, colors, calls, labels } = recordingContext();
    drawActivityRings(ctx, 220, 220, { ...base, setPct, centerValue: '2.5', centerLabel: '负荷 t' });
    assert.ok(colors.includes(color));
    assert.deepEqual(labels, ['2.5', '负荷 t']);
    assert.equal(calls.filter(call => call.method === 'lineTo').length, 60);
    assert.equal(calls.filter(call => call.method === 'arc').length, setPct == null ? 2 : setPct ? 4 : 3);
  }
  const options = { theme, accent, recipient: 'student', coachNote: 'PRIVATE_POSTER_211' };
  const height = computeReportPosterHeight(report, options);
  const points = [{ day: day(0), value: 2 }, { day: day(1), value: 3 }];
  for (const draw of [
    ctx => drawTrendChart(ctx, 320, 150, { theme, accent, points }),
    ctx => drawTrendChart(ctx, 320, 150, { theme, accent, points, kind: 'bar' }),
    ctx => drawSharePoster(ctx, 750, 1240, { ...workout, theme, accent }),
    ctx => drawSynthesisPoster(ctx, 750, height, report, options),
  ]) {
    const { ctx, labels, colors } = recordingContext();
    draw(ctx);
    assert.ok(colors.includes(color), theme + ' ' + accent);
    assert.doesNotMatch(labels.join(' '), /PRIVATE_|主责教练手记/);
  }
}

async function verifyAppearance(report) {
  const hooks = registerMiniProgramImports();
  const css = fs.readFileSync(new URL('app.wxss', root), 'utf8');
  const events = [];
  const native = new Set();
  let storage;
  let route = 'pages/coach/index';
  const capture = method => options => {
    events.push({ method, options });
    options.fail({ errMsg: 'transition' });
  };
  globalThis.getCurrentPages = () => [{ route: 'pages/profile/index' }, { route }];
  globalThis.wx = {
    getStorageSync: () => storage,
    setStorageSync(key, value) {
      assert.equal(key, 'bodywork_appearance_v1');
      storage = value;
    },
    getAppBaseInfo: () => ({ theme: 'dark' }),
    onThemeChange: callback => native.add(callback),
    offThemeChange: callback => native.delete(callback),
    setNavigationBarColor: capture('navigation'),
    setBackgroundColor: capture('background'),
    setTabBarStyle: capture('style'),
    setTabBarItem: capture('icon'),
  };
  try {
    const theme = await import('../miniprogram/utils/theme.ts');
    const defaults = { mode: 'system', accent: 'emerald' };
    for (storage of [null, 'broken', {}, { mode: 'light', accent: 'invalid' }, { mode: 'auto', accent: 'cyan' }]) {
      assert.deepEqual(theme.getAppearancePref(), defaults);
    }
    assert.equal(theme.resolveEffectiveTheme(), 'dark');
    const seen = [];
    const stop = theme.onAppearanceChange((pref, mode) => seen.push([pref.accent, mode]));
    const stopSecond = theme.onAppearanceChange((pref, mode) => seen.push([pref.accent, mode]));
    assert.equal(native.size, 1);
    const system = mode => native.forEach(callback => callback({ theme: mode }));
    system('light');
    assert.deepEqual(seen, [['emerald', 'light'], ['emerald', 'light']]);
    theme.applyPageChrome(defaults, { isTabPage: true });
    assert.deepEqual(events.map(event => event.method), ['navigation', 'background']);
    route = 'pages/progress/index';
    theme.applyPageChrome(defaults, { isTabPage: false });
    assert.equal(events.length, 4);
    for (const mode of ['light', 'dark']) {
      const neutral = css.split('.screen.theme-' + mode + ' {').at(-1).split('}')[0];
      assert.ok(neutral.includes('--alert-danger: ' + (mode === 'dark' ? '#F87171' : '#DC2626') + ';'));
      const colors = new Set();
      for (const accent of ['emerald', 'cyan', 'indigo', 'amber', 'coral']) {
        const pref = theme.setAppearancePref({ mode, accent });
        assert.deepEqual(theme.getAppearancePref(), { mode, accent });
        const count = seen.length;
        system(mode === 'dark' ? 'light' : 'dark');
        assert.equal(seen.length, count);
        assert.equal(theme.themeClassFor(pref), 'theme-' + mode + ' accent-' + accent);
        const palette = theme.accentPaletteFor(pref);
        const selector = '.theme-' + mode + '.accent-' + accent;
        const rule = css.split(selector + ' {')[1].split('}')[0];
        assert.ok(rule.includes('--accent: ' + palette.accent + ';'));
        assert.ok(rule.includes('--accent-tint: ' + palette.tint + ';'));
        assert.doesNotMatch(rule, /--(?:alert|tint)-danger/);
        colors.add(palette.accent);
        verifyDrawings(report, mode, accent, palette.accent);
        events.length = 0;
        theme.applyPageChrome(pref, { isTabPage: true });
        assert.deepEqual(events.map(event => event.method), ['navigation', 'background', 'style', 'icon', 'icon']);
        assert.equal(events[0].options.frontColor, mode === 'dark' ? '#ffffff' : '#000000');
        assert.equal(events[1].options.backgroundColor, mode === 'dark' ? '#0D0F12' : '#F2F2F7');
        assert.equal(events[2].options.selectedColor, palette.text);
        for (const { options } of events.slice(3)) {
          assert.ok(fs.existsSync(new URL(options.selectedIconPath, root)));
          assert.equal(options.selectedIconPath.endsWith('-dark.png'), mode === 'dark');
        }
      }
      assert.equal(colors.size, 5);
      route = 'pages/profile/index';
    }
    wx.setNavigationBarColor = () => { throw Error('page gone'); };
    theme.applyPageChrome(defaults, { isTabPage: true });
    stopSecond();
    assert.equal(native.size, 1);
    theme.setAppearancePref({ mode: 'system' });
    system('dark');
    assert.deepEqual(seen.at(-1), ['coral', 'dark']);
    stop();
    assert.equal(native.size, 0);
    wx.getStorageSync = () => { throw Error('unavailable'); };
    wx.setStorageSync = () => { throw Error('unavailable'); };
    assert.deepEqual(theme.getAppearancePref(), defaults);
    assert.deepEqual(theme.setAppearancePref({ accent: 'amber' }), defaults);
  } finally {
    hooks.deregister();
    delete globalThis.getCurrentPages;
    delete globalThis.wx;
  }
}

const tap = dataset => ({ currentTarget: { dataset } });

async function verifyPages(api, base, report) {
  const hooks = registerMiniProgramImports();
  const storage = new Map([['studio.apiBase', base]]);
  const events = [];
  const native = new Set();
  const pages = {};
  let route;
  let page;
  const app = { scanCode: '' };
  globalThis.getApp = () => app;
  let top;
  globalThis.getCurrentPages = () => [top];
  globalThis.Page = definition => {
    page = {
      ...definition,
      route,
      setData(patch, callback) {
        Object.assign(this.data, patch);
        callback?.();
      },
    };
  };
  globalThis.wx = {
    getStorageSync: key => structuredClone(storage.get(key)),
    setStorageSync: (key, value) => storage.set(key, structuredClone(value)),
    removeStorageSync: key => storage.delete(key),
    getAppBaseInfo: () => ({ theme: 'light' }),
    onThemeChange: handler => native.add(handler),
    offThemeChange: handler => native.delete(handler),
    setNavigationBarColor: () => events.push('nav'),
    setBackgroundColor: () => events.push('background'),
    setTabBarStyle: () => events.push('tab'),
    showModal: options => options.success({ confirm: true }),
    showToast: () => undefined,
    switchTab: () => undefined,
    reLaunch: () => undefined,
  };
  try {
    const theme = await import('../miniprogram/utils/theme.ts');
    const read = file => fs.readFileSync(new URL(file, root), 'utf8');
    const routes = JSON.parse(read('app.json')).pages;
    assert.equal(routes.length, 7);
    for (route of routes) {
      const name = route.split('/')[1];
      const tab = ['progress', 'profile'].includes(name);
      const src = read(route + '.ts');
      assert.ok(read(route + '.wxml').startsWith('<view class="screen {{themeClass}}'));
      assert.ok(src.includes('themeClass: themeClassFor(getAppearancePref())'));
      assert.ok(src.includes('applyPageChrome(pref, { isTabPage: ' + tab + ' })'));
      assert.match(src, /onHide\(\) \{[^}]*stopAppearance/);
      assert.match(src, /onUnload\(\) \{[^}]*(stopAppearance|this\.onHide)/);
      theme.setAppearancePref({ mode: 'dark', accent: 'amber' });
      await import(new URL(route + '.ts?v211-pages', root));
      pages[name] = page;
      top = page;
      assert.equal(page.data.themeClass, 'theme-dark accent-amber');
      if (name === 'profile') page.setData({ busy: true });
      const expected = tab ? ['nav', 'background', 'tab'] : ['nav', 'background'];
      page.onShow();
      page.onShow();
      assert.equal(native.size, 1);
      events.length = 0;
      theme.setAppearancePref({ mode: 'light' });
      assert.deepEqual(events, expected);
      assert.equal(page.data.themeClass, 'theme-light accent-amber');
      if (name === 'coach' || name === 'profile') {
        assert.equal(page.data.appearanceOpen, false);
        assert.ok(read(route + '.wxml').includes('wx:if="{{appearanceOpen}}"'));
        page.toggleAppearance();
        assert.equal(page.data.appearanceOpen, true);
        assert.deepEqual(page.data.modes.map(row => row.key), ['system', 'light', 'dark']);
        assert.deepEqual(page.data.accents.map(row => row.key), ['emerald', 'cyan', 'indigo', 'amber', 'coral']);
        page.chooseAccent(tap({ accent: 'coral' }));
        page.chooseMode(tap({ mode: 'system' }));
        assert.equal(page.data.themeClass, 'theme-light accent-coral');
        assert.equal(page.data.appearanceLabel, '跟随系统 · 活力玫红');
        assert.equal(page.switchLight, undefined);
        page.chooseMode(tap({ mode: 'dark' }));
        assert.equal(page.data.darkMode, true);
        page.chooseMode(tap({ mode: 'light' }));
        assert.equal(page.data.darkMode, false);
        page.toggleAppearance();
        assert.equal(page.data.appearanceOpen, false);
      }
      // A replacement page can have the exact same route and still own the native window.
      top = { route };
      events.length = 0;
      theme.setAppearancePref({ mode: 'dark' });
      assert.deepEqual(events, []);
      assert.equal(native.size, 0);
      top = { route: name === 'today' ? 'pages/progress/index' : 'pages/today/index' };
      page.onShow();
      assert.deepEqual(events, []);
      assert.equal(native.size, 0);
      top = page;
      page.onShow();
      assert.equal(native.size, 1);
      page.onHide();
      events.length = 0;
      theme.setAppearancePref({ mode: 'dark', accent: 'cyan' });
      assert.deepEqual(events, []);
      assert.equal(native.size, 0);
      page.onShow();
      assert.equal(page.data.themeClass, 'theme-dark accent-cyan');
      page.onUnload();
      assert.equal(native.size, 0);
    }
    top = pages.today;
    events.length = 0;
    wx.reLaunch = () => { top = pages.login; };
    pages.today.onShow();
    assert.equal(top, pages.login);
    assert.equal(native.size, 0);
    assert.deepEqual(events, []);
    const progress = read('pages/progress/index.wxml');
    const styles = read('pages/progress/index.wxss');
    const components = JSON.parse(read('pages/progress/index.json')).usingComponents;
    assert.equal(components['synthesis-poster'], '/components/synthesis-poster/index');
    assert.doesNotMatch(progress, /<svg|coach-note|全部/);
    assert.match(progress, /report="{{posterReport}}" owner-key="{{ownerKey}}"/);
    assert.match(progress, /setCompletionPct === null/);
    assert.match(progress, /本{{ranges\[range\]}} vs 上/);
    assert.match(progress, /阶段小结 · {{rollingPeriods\[range\]}}/);
    assert.match(progress, /{{rollingPeriods\[range\]}} · 已练/);
    assert.match(progress, /{{calendar\[0\]\.day}} 至 {{synthesis.endDay}}/);
    assert.match(progress, /本{{ranges\[range\]}}力量趋势/);
    assert.match(styles, /padding-top: 75%/);
    for (const zone of ['chest', 'abs', 'back', 'glutes']) {
      const rule = styles.split('.' + zone + ' {')[1].split('}')[0];
      assert.equal(rule.match(/(?:left|top|width|height): [\d.]+%;/g).length, 4);
    }
    for (const token of ['.sb-row.is-booked', '.sb-row.is-completed', 'tabular-nums']) assert.ok(styles.includes(token));
    const coachMarkup = read('pages/coach/index.wxml');
    assert.equal(progress.split('<activity-ring ').length - 1, 1);
    assert.match(progress, /<block wx:if="{{summary}}">\s*<view class="card wrap weekly-progress">/);
    for (const key of ['completedSessions', 'weeklyGoal', 'completedSets', 'plannedSets']) {
      assert.ok(progress.includes('summary.ring.' + key));
    }
    assert.ok(progress.includes('summary.streak > 0'));
    assert.doesNotMatch(coachMarkup, /lesson-card|light-toggle|switchLight|cyl-|mini-ring/);
    assert.equal(coachMarkup.split('class="card booking-card"').length, 2);
    for (const text of ['今日日程', 'lessonFocus.shortcuts', 'lessonFocus.pending', 'lessonFocus.completed',
      'data-quick="{{true}}"', 'bindtap="startBookedLesson"', 'bindtap="enterLesson"', 'bindtap="retryDayBookings"',
      'data-tab="floor" bindtap="switchTab">预约课程', 'coachVolumeBars', 'item.widthPct', '最高']) {
      assert.ok(coachMarkup.includes(text), text);
    }
    assert.ok(coachMarkup.indexOf('公开入馆码') < coachMarkup.indexOf('调整学员归属'));
    assert.ok(coachMarkup.indexOf('场馆信息编辑') < coachMarkup.indexOf('外观与主题色'));
    const { buildCoachVolumeBars } = await import('../miniprogram/pages/coach/helpers.ts');
    const bars = (...counts) => buildCoachVolumeBars(counts.map((completed, coachId) => ({ coachId, completed })));
    assert.deepEqual(bars(), []);
    assert.ok(bars(0, 0).every(row => row.widthPct === 0 && !row.isTop));
    assert.equal(bars(7)[0].widthPct, 100);
    assert.deepEqual(bars(100, 100, 1, 0).map(row => [row.widthPct, row.isTop]),
      [[100, true], [100, true], [1, false], [0, false]]);
    const disabled = buildCoachVolumeBars([{ completed: 200, disabled: true }, { completed: 1 }]);
    assert.equal(disabled[0].widthPct, 100);
    assert.equal(disabled[1].widthPct, 0.5);
    assert.ok(coachMarkup.includes("item.disabled ? 'is-disabled' : item.isTop ? 'is-top'"));
    assert.ok(coachMarkup.includes('wx:if="{{item.completed > 0}}" class="volume-fill"'));
    assert.match(coachMarkup, /本次打开期间的操作记录/);
    const gestures = coachMarkup.match(/<[^>]*bindtouch\w+="\w+Swipe"[^>]*>/g);
    assert.equal(gestures.length, 1);
    assert.match(gestures[0], /^<view class="wrap grow focus-heading"/);
    assert.ok(gestures[0].includes('bindtouchcancel="cancelSwipe"'));
    const coachStyles = read('pages/coach/index.wxss');
    assert.doesNotMatch(coachStyles, /cyl-|light-toggle|lesson-card|mini-ring/);
    assert.match(coachStyles, /\.focus-arrow \{/);
    assert.match(coachStyles, /\.volume-fill \{[^}]*min-width: 6rpx/);
    assert.match(coachStyles, /\.month-bar\.active \{[^}]*background: var\(--accent\)/);
    assert.match(coachStyles, /\.stepper \{[^}]*flex-wrap: nowrap;[^}]*gap: 4px;/);
    assert.match(coachStyles, /@media \(max-width: 320px\)\s*\{\s*\.stepper \{[^}]*gap: 3px;/);
    assert.match(coachStyles, /\.stepper \.step-btn,\s*\.stepper \.quick-btn \{[^}]*flex: 0 0 88rpx;[^}]*min-width: 44px;[^}]*min-height: 44px;/);
    assert.match(coachStyles, /\.stepper \.step-input \{[^}]*flex: 1 1 0;[^}]*width: 0;[^}]*min-width: 80px;[^}]*min-height: 44px;[^}]*padding: 4px;[^}]*font-size: 20px;/);
    assert.match(coachStyles, /@media \(max-width: 360px\)\s*\{\s*\.stepper \.step-input \{[^}]*padding: 2px;[^}]*font-size: 16px;/);
    assert.doesNotMatch(coachStyles, /\.stepper[^{]*\{[^}]*(?:flex-wrap: wrap|order: -1|flex: 0 0 100%)/);
    assert.match(coachStyles, /\.in-session \{[^}]*padding: 0 18rpx/);
    assert.match(coachStyles, /\.focus-card \{[^}]*padding: 12rpx 16rpx/);
    for (const width of [320, 321, 360, 375, 390]) {
      const scale = width / 750;
      const available = width - 2 * (18 * scale + 16 * scale + 1);
      const inputWidth = available - 4 * (Math.max(44, 88 * scale) + (width === 320 ? 3 : 4));
      assert.ok(inputWidth >= 80, '单行步进器溢出 ' + width);
    }
    assert.equal(coachMarkup.match(/bindtap="applyToRemaining"/g).length, 2);
    assert.ok(coachMarkup.includes('wx:if="{{!focusShowWeight && focus.set + 1 < focusMove.sets}}"'));
    assert.match(styles, /\.stage-delta\.good \{[^}]*var\(--data-emerald-text\)/);
    await verifyProgress(pages.progress, report);
    await verifyCoach(pages.coach, api, base);
  } finally {
    pages.coach?.onUnload();
    hooks.deregister();
    delete globalThis.wx;
    delete globalThis.getApp;
    delete globalThis.getCurrentPages;
    delete globalThis.Page;
  }
}

async function verifyProgress(page, report) {
  const { saveSession, clearSession } = await import('../miniprogram/utils/storage.ts');
  const own = (user, gymId, studentId) => saveSession({
    token: 'synthetic-' + user,
    user: { id: user },
    activeMembership: { studentId, gymId, gym: { id: gymId, name: '训练馆' + gymId } },
  });
  const oldNow = Date.now;
  const requests = [];
  const comparisons = ['胸', '肩', '背', '臀腿', '核心', '手臂'].map((group, i) => {
    const row = { sets: i + 1, volumeKg: i * 10, durationSec: i, prevSets: 0, prevDurationSec: 0 };
    return { ...row, group, exercises: [{ ...row, name: group + '动作' }] };
  });
  wx.request = options => {
    const url = new URL(options.url);
    if (url.pathname.endsWith('/bookings')) {
      options.success({ statusCode: 200, data: { bookings: [], busySlots: [] } });
      return;
    }
    requests.push({ ...options, url });
  };
  function begin(range, student = 4) {
    const load = page.load(range);
    const pending = requests.splice(0);
    assert.equal(pending.length, 2);
    const [stats, stage] = ['analytics', 'synthesis'].map(name =>
      pending.find(row => row.url.pathname.endsWith('/' + name)));
    const endDay = stats.url.searchParams.get('day');
    assert.equal(stage.url.searchParams.get('day'), endDay);
    assert.equal(stage.url.searchParams.get('range'), range);
    const start = new Date(endDay + 'T00:00:00Z');
    start.setUTCDate(start.getUTCDate() - { week: 6, month: 29, quarter: 89, year: 364 }[range]);
    const startDay = start.toISOString().slice(0, 10);
    const respond = (request, data) => request.success({
      statusCode: data ? 200 : 400, data: data || { error: '模拟失败' },
    });
    return {
      endDay,
      load,
      complete({ failStage, failStats, patch } = {}) {
        respond(stage, !failStage && {
          ...report, range, startDay, endDay, trainedDays: [startDay, endDay],
          student: { ...report.student, id: student, note: 'PRIVATE_1' },
          coachNote: 'PRIVATE_2', cycle: { note: 'PRIVATE_3' },
          assessments: report.assessments.map(row => ({ ...row, note: 'PRIVATE_4', points: ['PRIVATE_5'] })),
          liftHighlights: report.liftHighlights.map(row => ({ ...row, note: 'PRIVATE_6' })),
          ...patch,
        });
        respond(stats, !failStats && {
          range, weeklyRing: {}, e1rmSeries: [], volumeSeries: [], rpeSeries: [], hasTimedWork: true,
          painHistory: [], assessments: [], muscleComparison: comparisons,
          personalRecords: [{ exercise: '深蹲', kind: 'max_weight', value: 20, unit: 'kg', day: endDay }],
        });
        return load;
      },
    };
  }
  try {
    page.onLoad();
    Date.now = () => Date.parse('2024-02-28T16:10:00Z');
    own(1, 2, 4);
    const first = begin('week');
    assert.equal(first.endDay, '2024-02-29');
    await first.complete({ patch: { overview: { ...report.overview, totalVolumeKg: 1500, setCompletionPct: 0 } } });
    const data = page.data;
    assert.equal(data.stageSummary.setCompletionPct, 0);
    assert.equal(data.calendar.length, 7);
    assert.equal(data.calendar.at(-1).date, 29);
    assert.equal(data.calendar.at(-1).weekday, '四');
    assert.deepEqual(data.calendar.filter(cell => cell.trained).map(cell => cell.day), data.trainedDays);
    assert.deepEqual(Object.values(data.rollingPeriods), ['近 7 天', '近 30 天', '近 90 天', '近 365 天']);
    assert.deepEqual(data.posterReport.gymBrand, { name: '训练馆2' });
    assert.doesNotMatch(JSON.stringify(data.posterReport), /PRIVATE_|coachNote|cycle|points|"note"/);
    page.toggleRingMetric();
    assert.deepEqual([data.ringCenterLabel, data.ringCenterValue], ['累计负荷 t', '1.5']);
    page.toggleRingMetric();
    assert.match(data.ringCenterValue, /%$/);
    page.selectRegion(tap({ region: '胸肩' }));
    assert.equal(data.muscle.facts, '3 组 · 10 kg · 1 秒');
    assert.equal(data.muscle.exercises.length, 2);
    page.selectMuscleMetric(tap({ metric: 'duration' }));
    assert.equal(data.muscleRows.length, 6);
    assert.equal(data.muscleRows.at(-1).group, '手臂');
    assert.ok(page.records.length);
    await begin('week').complete({ failStage: true });
    assert.ok(data.stageSummary && data.stageError);
    page.togglePoster();
    assert.ok(data.posterOpen);
    const stale = begin('week');
    own(1, 3, 5);
    for (const key of ['stageSummary', 'summary', 'synthesis', 'posterReport']) assert.equal(data[key], null);
    for (const list of [page.records, data.visibleRecords, data.trainedDays, data.calendar, data.muscleRows]) {
      assert.deepEqual(list, []);
    }
    assert.ok(!data.posterOpen && !data.muscle.exercises.length);
    const switched = begin('week', 5);
    await switched.complete({ failStage: true });
    await stale.complete();
    assert.equal(data.ownerKey, '1:3:5');
    assert.ok(data.stageError && data.summary && !data.synthesis);
    await begin('month', 5).complete({ failStats: true, patch: {
      overview: { ...report.overview, setCompletionPct: null },
    } });
    assert.ok(data.error && !data.summary);
    assert.equal(data.stageSummary.setCompletionPct, null);
    assert.equal(data.calendar.length, 28);
    own(2, 3, 5);
    await begin('month', 5).complete({ failStage: true });
    assert.equal(data.synthesis, null);
    await begin('month', 5).complete();
    Date.now = () => Date.parse('2024-03-01T16:10:00Z');
    await begin('month', 5).complete({ failStage: true });
    assert.equal(data.synthesis, null);
    await begin('month', 5).complete();
    assert.equal(data.calendar[0].day, '2024-02-04');
    assert.equal(data.calendar.at(-1).day, '2024-03-02');
    assert.equal(data.calendar.at(-3).day, '2024-02-29');
    const obsolete = begin('quarter', 5);
    await begin('year', 5).complete({ failStage: true });
    await obsolete.complete();
    assert.equal(data.synthesis, null);
    await begin('year', 4).complete();
    assert.equal(data.posterReport, null);
    for (const patch of [{ range: 'month' }, { endDay: '2024-01-01' }]) {
      await begin('year', 5).complete({ patch });
      assert.ok(data.stageError && !data.posterReport);
    }
    await begin('year', 5).complete();
    page.togglePoster();
    page.onHide();
    clearSession();
    assert.equal(data.ownerKey, '');
    assert.ok(!data.posterReport && !data.posterOpen && !data.summary && !page.records.length);
    page.onUnload();
    own(1, 2, 4);
    assert.equal(data.ownerKey, '');
  } finally {
    page.onUnload();
    Date.now = oldNow;
  }
}

function verifySwipe(page) {
  const point = (clientX, clientY, identifier = 1) => ({ clientX, clientY, identifier });
  const start = () => page.startSwipe({ touches: [point(100, 50)] });
  const end = (x = 60, y = 50, id = 1) => page.endSwipe({ touches: [], changedTouches: [point(x, y, id)] });
  const bucket = page.currentBucket();
  const plan = structuredClone(bucket.state.plan);
  start();
  end(61);
  start();
  end(55, 80);
  start();
  end(50, 50, 2);
  start();
  page.cancelSwipe();
  end();
  start();
  page.moveSwipe({ touches: [point(90, 50), point(110, 50, 2)] });
  end();
  start();
  bucket.structuralSeq++;
  end();
  start();
  bucket.structuralPending = true;
  end();
  start();
  bucket.structuralPending = false;
  end();
  start();
  bucket.focus.set++;
  end();
  bucket.focus.set--;
  assert.equal(bucket.focus.exercise, 0);
  start();
  end();
  assert.equal(bucket.focus.exercise, 1);
  start();
  end();
  assert.equal(bucket.focus.exercise, 1);
  page.stepFocus(tap({ delta: -1 }));
  page.stepFocus(tap({ delta: -1 }));
  assert.equal(bucket.focus.exercise, 0);
  page.stepFocus(tap({ delta: 1 }));
  start();
  end(145);
  assert.equal(bucket.focus.exercise, 0);
  assert.deepEqual(bucket.state.plan, plan);
  assert.deepEqual(bucket.operations, []);
}

async function verifyCoach(page, api, base) {
  const admin = await api.gym('v211-focus');
  const { token } = await api('mp/coach/login', { identifier: 'v211-focus', password });
  wx.setStorageSync('studio.coach:' + base, token);
  const ids = [];
  for (const name of ['带练甲', '带练乙', '带练丙']) {
    const { id } = await admin('students', { name });
    ids.push(id);
  }
  const [a, b, c] = ids;
  const { formatLocalDate } = await import('../miniprogram/utils/format.ts');
  const today = formatLocalDate();
  await admin.publish(a, today, [{ ...item, sets: 2 }, { ...item, name: '俯卧撑' }]);
  await admin.publish(b, today);
  const network = options => fetch(options.url, {
    method: options.method, headers: options.header, body: JSON.stringify(options.data),
  }).then(async res => options.success({ statusCode: res.status, data: await res.json() }), options.fail);
  wx.request = network;
  page.setData({ day: today, todayDate: today });
  await page.loadRoster();
  ids.forEach(id => page.togglePin(tap({ id })));
  const data = page.data;
  const learners = data.roster.students;
  assert.equal(data.lessonFocus.shortcuts.length, 3);
  assert.ok(data.lessonFocus.shortcuts.every(entry => entry.action === '快捷进入'));
  const bookings = [{ day: today, studentId: b, status: 'booked' }, { day: today, studentId: c, status: 'completed' }];
  const students = learners.map(row => ({ ...row, status: row.id === a ? '训练中' : '已完成', inProgress: true }));
  page.setData({ dayBookings: bookings, filteredStudents: students });
  page.updateLessonFocus();
  assert.equal(data.lessonFocus.completed, 1);
  assert.equal(data.lessonFocus.pending, 1);
  const action = id => data.lessonFocus.shortcuts.find(row => row.id === id)?.action;
  assert.equal(action(a), '继续在练');
  assert.equal(action(b), '上课');
  assert.equal(action(c), '快捷进入');
  page.setData({ todayDate: '1999-01-01' });
  page.updateLessonFocus();
  assert.equal(action(a), '快捷进入');
  for (const bookingLoadState of ['loading', 'error']) {
    page.setData({ bookingLoadState });
    page.toggleQuickRoster();
    page.enterLesson(tap({ id: a, day: today }));
    assert.equal(data.quickRosterOpen, false);
    assert.equal(data.learner, null);
  }
  page.setData({ bookingLoadState: 'ready', todayDate: today, filteredStudents: [students.find(row => row.id === a)] });
  page.updateLessonFocus();
  assert.equal(action(b), undefined);
  assert.equal(data.lessonFocus.completed, 1);
  assert.equal(data.lessonFocus.pending, 1);
  page.enterLesson(tap({ id: b, day: today }));
  assert.equal(data.learner, null);
  page.toggleBookingForm();
  page.field({ ...tap({ key: 'bookingNote' }), detail: { value: '保留预约' } });
  page.toggleQuickRoster();
  assert.ok(data.quickRosterOpen && !data.bookingFormOpen && data.bookingDraftActive);
  assert.equal(data.bookingNote, '保留预约');
  assert.equal(data.learner, null);
  page.toggleNewStudent();
  assert.ok(data.newStudentOpen && !data.quickRosterOpen && !data.bookingFormOpen);
  page.field({ ...tap({ key: 'newStudentName' }), detail: { value: '保留学员' } });
  page.toggleBookingForm();
  assert.ok(!data.newStudentOpen && !data.quickRosterOpen && data.bookingFormOpen);
  assert.equal(data.newStudentName, '保留学员');
  assert.equal(data.bookingNote, '保留预约');
  page.toggleBookingForm();
  await page.loadRoster();
  const learner = id => data.roster.students.find(row => row.id === id);
  await page.loadDay(learner(a));
  verifySwipe(page);
  const store = page.ensureSyncStore();
  const first = page.currentBucket();
  const logs = () => data.operations.map(row => row.description);
  page.pickerTarget = page.freezeTarget(first, 1);
  await page.replaceScheduled(1, { name: '平板支撑', muscles: [] });
  assert.match(logs()[0], /替换动作/);
  await page.mutateExercise(0, { op: 'add_set' });
  assert.match(logs().at(-1), /加组/);
  await page.mutateExercise(0, { op: 'remove_set', setIndex: 2 });
  assert.match(logs().at(-1), /删组/);
  const beforeFailure = logs();
  wx.request = options => options.success({ statusCode: 400, data: { error: '模拟拒绝' } });
  await page.mutateExercise(0, { op: 'add_set' });
  assert.deepEqual(logs(), beforeFailure);
  wx.request = network;
  page.toggleOperations();
  page.startSwipe({ touches: [{ clientX: 90, clientY: 20, identifier: 1 }] });
  await page.loadDay(learner(b));
  page.endSwipe({ touches: [], changedTouches: [{ clientX: 10, clientY: 20, identifier: 1 }] });
  assert.equal(page.currentBucket().focus.exercise, 0);
  assert.deepEqual(logs(), []);
  assert.equal(data.operationsOpen, false);
  let release;
  const held = Promise.withResolvers();
  wx.request = options => {
    release = () => network(options);
    held.resolve();
  };
  const pending = page.mutateExercise(0, { op: 'add_set' });
  await held.promise;
  wx.request = network;
  await page.loadDay(learner(c));
  await release();
  await pending;
  assert.deepEqual(logs(), []);
  await page.submitFloorSelections([{ name: '俯卧撑', loadUnit: '自重', unit: '次', muscles: [] }]);
  assert.match(logs()[0], /临场新增/);
  await page.loadDay(learner(b));
  assert.equal(logs().length, 1);
  assert.match(logs()[0], /加组/);
  await page.loadDay(learner(a));
  assert.deepEqual(logs(), beforeFailure);
  const entry = tap({ exercise: 0, set: 0 });
  page.toggle(entry);
  await store.flush(page.currentBucket());
  await page.undoCheck();
  assert.match(logs().at(-1), /撤销/);
  page.toggle(entry);
  await store.flush(page.currentBucket());
  page.finish();
  await page.submitFinish();
  assert.ok(data.state.feedback);
  await page.reopenFeedback();
  assert.deepEqual(logs(), ['重开修改']);
  assert.match(data.operations[0].time, /^\d\d:\d\d:\d\d$/);
  await page.mutateExercise(0, { op: 'add_set' });
  assert.equal(logs().length, 2);
  await page.cancelReopen();
  assert.ok(data.state.feedback);
  assert.deepEqual(logs(), []);
  await page.loadDay(learner(c));
  const third = page.currentBucket();
  const waiting = Promise.withResolvers();
  wx.request = options => {
    release = () => network(options);
    waiting.resolve();
  };
  const outdated = page.mutateExercise(0, { op: 'add_set' });
  await waiting.promise;
  wx.request = network;
  const otherInstance = structuredClone(third.state);
  otherInstance.plan.instanceId = 'new-instance';
  store.applyDay(third, otherInstance);
  await release();
  await outdated;
  assert.equal(third.planInstanceId, 'new-instance');
  assert.deepEqual(logs(), []);
  await page.loadDay(learner(b));
  const second = page.currentBucket();
  assert.ok(second.operations.length);
  page.reset();
  assert.deepEqual(second.operations, []);
  assert.ok(!store.valid(second));
  assert.deepEqual(logs(), []);
}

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
    const dataDir = fs.mkdtempSync(path.join(dir, 'v211-pg-'));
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

export default async function verify(_api, _base, dir) {
  assert.match(path.basename(dir), /^\.tmp-verify-/);
  verifyAssets();
  const sqliteDir = fs.mkdtempSync(path.join(dir, 'v211-sqlite-'));
  await withServer(sqliteDir, async (api, base) => {
    const report = await verifySynthesis(api);
    await verifyAppearance({ ...report, gymBrand: { name: '甲馆' } });
    await verifyPages(api, base, report);
  });
  await withPostgres(dir, verifySynthesis);
  console.log('V2.11 SQLite + PGlite, 7 page lifecycles, student reports, coach focus, sync logs, Canvas and assets verified');
}

if (import.meta.main) {
  const dir = fs.mkdtempSync(path.resolve('.tmp-verify-v211-'));
  try {
    await verify(null, null, dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
