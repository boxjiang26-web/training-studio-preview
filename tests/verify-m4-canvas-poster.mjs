import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerMiniProgramImports } from './support.mjs';
import {
  computeChartGeometry, computeReportPosterHeight, drawActivityRings, drawBarChart, drawLineChart,
  drawSynthesisReportPoster, drawWorkoutPoster, getThemePalette, hitTestChartIndex, PR_PER_PAGE,
  REPORT_POSTER_HEIGHT, REPORT_POSTER_WIDTH, resolveSystemTheme,
} from '../miniprogram/utils/canvas-charts.ts';

const root = fileURLToPath(new URL('../miniprogram/', import.meta.url));
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const components = ['activity-ring', 'trend-chart', 'share-poster', 'synthesis-poster'];
const pages = JSON.parse(read('app.json')).pages;
const series = values => values.map((value, i) => ({ day: '2026-12-' + (10 + i), value }));

export function recordingContext() {
  const calls = [];
  const labels = [];
  const colors = [];
  const ctx = {};
  function record(method, args) {
    for (const arg of args) {
      if (typeof arg === 'number') assert.ok(Number.isFinite(arg), method + ' ' + arg);
      if (typeof arg === 'string') assert.doesNotMatch(arg, /NaN|Infinity|undefined/);
      assert.notEqual(arg, undefined);
    }
    calls.push({ method, args });
    if (method === 'fillText') labels.push(args[0]);
  }
  for (const method of [
    'save', 'restore', 'beginPath', 'moveTo', 'lineTo', 'arc', 'closePath', 'stroke', 'fill',
    'bezierCurveTo', 'quadraticCurveTo', 'scale', 'translate', 'fillRect', 'clearRect', 'drawImage',
    'clip', 'fillText',
  ]) {
    ctx[method] = (...args) => record(method, args);
  }
  ctx.createLinearGradient = (...args) => {
    record('createLinearGradient', args);
    return { addColorStop: (...stop) => record('addColorStop', stop) };
  };
  ctx.measureText = text => ({ width: Array.from(text).length * 12 });
  for (const key of ['fillStyle', 'strokeStyle', 'lineWidth', 'globalAlpha', 'font']) {
    Object.defineProperty(ctx, key, {
      set(value) {
        record(key, [value]);
        if (key.endsWith('Style')) colors.push(value);
      },
    });
  }
  return { ctx, calls, labels, colors };
}

export const workout = {
  gymBrand: { name: '青峰训练馆', slogan: '一起变强', logoUrl: '' },
  studentName: '小青',
  day: '2026-12-15',
  completedSets: 9,
  plannedSets: 10,
  metrics: { totalVolumeKg: 4567.5 },
  weeklyRing: {
    sessionPct: 100, setPct: 75, weeklyGoal: 3, completedSessions: 3, completedSets: 30, plannedSets: 40,
  },
  rpe: 7,
  streakWeeks: 12,
  topExercises: [{ name: '硬拉', completedSets: 4, volumeKg: 1210, bestE1rmKg: 141.2 }],
  newPrs: [
    { exercise: '深蹲', kind: 'max_weight', value: 95, unit: 'kg', delta: 5 },
    { exercise: '引体向上', kind: 'max_reps', value: 11, unit: '次', delta: null },
  ],
};

function testDrawing(theme) {
  const palette = getThemePalette(theme);
  const expected = theme === 'light'
    ? ['#F2F2F7', '#FFFFFF', '#141619', '#636872', '#059669', '#4F46E5', '#D97706', '#007A99']
    : ['#0D0F12', '#161A20', '#F2F4F8', '#8E95A2', '#22D37A', '#818CF8', '#FBBF24', '#22D3EE'];
  assert.deepEqual(Object.values(palette), expected);
  assert.ok(!Object.values(palette).some(hex => /#000000|#AF52DE|#BF5AF2/i.test(hex)));
  for (const pct of [0, 60, 100, 160]) {
    const { ctx, labels, calls, colors } = recordingContext();
    drawActivityRings(ctx, 180, 180, { theme, sessionPct: pct, setPct: pct });
    assert.deepEqual(labels, [Math.min(pct, 100) + '%']);
    assert.ok(colors.includes(palette.ring) && colors.includes(palette.strength));
    assert.equal(calls.filter(call => call.method === 'arc').length, pct === 0 ? 2 : pct < 100 ? 4 : 6);
    for (const { args } of calls.filter(call => call.method === 'arc')) {
      assert.ok(args[4] - args[3] <= 2 * Math.PI);
    }
  }
  for (const values of [
    [], [8], [0, 0], [7, 7, 7], [2, 8, 3, 10], [NaN, Infinity, -Infinity], [Number.MAX_VALUE],
  ]) {
    const points = series(values);
    for (const draw of [drawLineChart, drawBarChart]) {
      const { ctx, calls, colors } = recordingContext();
      const geometry = draw(ctx, 320, 150, { theme, points, accent: 'volume', activeIndex: 0 });
      const { top, bottom, left, right } = geometry;
      assert.ok(Number.isFinite(geometry.min) && Number.isFinite(geometry.max));
      assert.equal(geometry.points.length, points.length);
      for (const { x, y } of geometry.points) {
        assert.ok(x >= left && x <= right && y >= top && y <= bottom);
      }
      assert.equal(hitTestChartIndex(left, geometry), points.length ? 0 : -1);
      assert.equal(hitTestChartIndex(right, geometry), points.length - 1);
      if (!points.length) continue;
      assert.ok(colors.includes(palette.volume));
      if (draw === drawBarChart) {
        assert.ok(calls.some(call => call.method === 'quadraticCurveTo'));
      } else if (points.length > 1) {
        assert.equal(calls.filter(call => call.method === 'addColorStop').length, 2);
        const curves = calls.filter(call => call.method === 'bezierCurveTo');
        assert.equal(curves.length, points.length - 1);
        curves.forEach(({ args }, index) => {
          assert.equal(args[1], geometry.points[index].y);
          assert.equal(args[3], geometry.points[index + 1].y);
        });
      }
    }
  }
  const geometry = computeChartGeometry(series([1, 3, 5]), 320, 150, { domainMin: 1, domainMax: 5 });
  assert.equal(geometry.points[0].y, geometry.bottom);
  assert.equal(geometry.points[2].y, geometry.top);
  for (const [x, index] of [
    [-50, 0], [geometry.left, 0], [geometry.points[1].x, 1], [geometry.right, 2], [999, 2],
  ]) assert.equal(hitTestChartIndex(x, geometry), index);

  for (const newPrs of [[], workout.newPrs]) {
    const { ctx, labels, colors, calls } = recordingContext();
    const logo = newPrs.length ? { width: 128, height: 128 } : undefined;
    drawWorkoutPoster(ctx, 750, 1240, { ...workout, theme, newPrs, logo });
    assert.ok(colors.includes(palette.background) && colors.includes(palette.card));
    assert.equal(calls.some(call => call.method === 'drawImage'), Boolean(logo));
    for (const text of ['Bodywork · 青峰训练馆', '一起变强', '小青', workout.day, '4567.5', '连续 12 周达标',
      '9 / 10', '7', '硬拉', '1210', '141.2']) assert.ok(labels.includes(text), text);
    for (const text of ['PR  ·  刷新个人纪录', '深蹲', '最大重量', '95 kg', '+5 kg', '引体向上', '首次']) {
      assert.equal(labels.includes(text), Boolean(newPrs.length), text);
    }
  }
  const bw = recordingContext();
  drawWorkoutPoster(bw.ctx, 750, 1240, {
    ...workout, theme, rpe: null, streakWeeks: 0,
    metrics: { totalVolumeKg: 0 }, newPrs: [], topExercises: [{ name: '正握引体向上', completedSets: 4, volumeKg: 0, bestE1rmKg: null }],
  });
  assert.ok(!bw.labels.some(t => t.includes('连续 0 周')));
  assert.ok(bw.labels.includes('9 / 10') && bw.labels.includes('—'));
  const { ctx, labels } = recordingContext();
  const newPrs = [...Array(PR_PER_PAGE).fill(workout.newPrs[0]), workout.newPrs[1]];
  drawWorkoutPoster(ctx, 750, 1240, { ...workout, theme, newPrs, page: 1 });
  assert.ok(labels.includes('引体向上') && !labels.includes('深蹲'));

  // V2.6: Editorial factual synthesis poster drawing validation (WYSIWYG parity, zero radar / zero AI copy)
  const sampleReport = {
    student: { id: 1, name: '小青', weeklyGoal: 3, isMinor: false, defaultRecipient: 'student' },
    gymBrand: workout.gymBrand,
    startDay: '2026-12-01',
    endDay: '2026-12-25',
    priorStartDay: '2026-11-06',
    priorEndDay: '2026-11-30',
    overview: {
      sessionsPlanned: 10, sessionsCompleted: 9, priorSessionsCompleted: 7, adherencePct: 90,
      completedSets: 72, plannedSets: 75, setCompletionPct: 96, totalVolumeKg: 12000, priorVolumeKg: 11200,
      volumeDeltaPct: 7.1, avgRpe: 7.2, priorAvgRpe: 8.3, rpeDelta: -1.1,
      streakWeeks: 3, activeDays: 9,
    },
    liftHighlights: [
      {
        name: '杠铃高杠深蹲', kind: 'max_weight', unit: 'kg',
        priorValue: 72.5, priorDay: '2026-11-28', currentValue: 80, currentDay: '2026-12-22',
        delta: 7.5, reps: 5,
      },
    ],
    loadSeries: [],
    muscleBalance: {
      groups: ['腿部', '背部', '胸部', '肩部', '手臂', '核心'].map(group => ({
        group, sets: 12, prevSets: 10, setsDelta: 2, sharePct: 17, prevSharePct: 16,
        volumeKg: 2000, prevVolumeKg: 1800, volumeDeltaPct: 11, durationSec: 0, prevDurationSec: 0, durationDeltaSec: 0,
        exercises: [],
      })),
      ratios: {
        pushSets: 24, pullSets: 12, pushPullRatio: 2, pushPullStatus: '推偏多',
        upperSets: 48, lowerSets: 12, upperLowerRatio: 4, upperLowerStatus: '上肢偏多', coreSharePct: 17,
      },
    },
    weeklyRhythm: [],
    assessments: [
      {
        metric: '30米冲刺', unit: '秒', condition: '站立起跑', count: 2,
        firstDay: '2026-12-02', firstScore: 4.52, latestDay: '2026-12-24', latestScore: 4.48,
        delta: -0.04, deltaPct: -0.9, points: [],
      },
    ],
    milestones: [],
  };

  // Blank coach note + default includeMuscles=false must omit both note box and muscle bar (zero AI filler)
  const cleanRec = recordingContext();
  const cleanH = computeReportPosterHeight(sampleReport, { coachNote: '', includeMuscles: false });
  assert.ok(cleanH >= 640);
  drawSynthesisReportPoster(cleanRec.ctx, REPORT_POSTER_WIDTH, cleanH, sampleReport, {
    theme, coachNote: '', recipient: 'student', includeMuscles: false,
  });
  assert.ok(cleanRec.labels.includes('小青 · 阶段小结'));
  assert.ok(cleanRec.labels.includes('9 练'));
  assert.ok(cleanRec.labels.includes('专项实测对照'));
  assert.ok(cleanRec.labels.includes('快 0.04 秒'));
  assert.ok(cleanRec.labels.includes('主要动作进步'));
  assert.ok(cleanRec.labels.includes('+7.5 kg'));
  assert.ok(!cleanRec.labels.includes('主责教练手记'));
  assert.ok(!cleanRec.labels.includes('本期训练部位分布'));
  assert.ok(!cleanRec.labels.some(t => /高效适应|负荷效率|五维/.test(t)));

  // With coach note + includeMuscles=true
  const fullRec = recordingContext();
  drawSynthesisReportPoster(fullRec.ctx, REPORT_POSTER_WIDTH, REPORT_POSTER_HEIGHT, sampleReport, {
    theme, coachNote: '动作节奏稳健', recipient: 'guardian', includeMuscles: true,
  });
  assert.ok(fullRec.labels.includes('主责教练手记'));
  assert.ok(fullRec.labels.some(t => t.includes('动作节奏稳健')));
  assert.ok(fullRec.labels.includes('本期训练部位分布'));
  assert.ok(fullRec.labels.some(t => t.includes('家长阅读版')));
}

function auditTemplates() {
  assert.equal(pages.length, 7);
  const paths = components.map(name => 'components/' + name + '/index');
  for (const file of paths) {
    for (const ext of ['ts', 'wxml', 'wxss', 'json']) assert.ok(read(file + '.' + ext).trim());
    assert.equal(JSON.parse(read(file + '.json')).component, true);
    assert.match(read(file + '.wxml'), /<canvas[^>]+id="drawing"[^>]+type="2d"/);
  }
  for (const [page, extra] of [['progress', 'trend-chart'], ['workout-complete', 'share-poster']]) {
    const file = 'pages/' + page + '/index';
    const { usingComponents } = JSON.parse(read(file + '.json'));
    for (const name of ['activity-ring', extra]) {
      assert.equal(usingComponents[name], '/components/' + name + '/index');
      assert.ok(read(file + '.wxml').includes('<' + name));
    }
  }

  const candidates = [
    process.env.WECHAT_COMPILER_DIR,
    'D:/software/Weixin/微信web开发者工具',
    ...[process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean)
      .map(dir => path.join(dir, 'Tencent', '微信web开发者工具')),
  ].filter(Boolean).flatMap(dir => [dir, path.join(dir, 'resources/app.asar.unpacked/node_modules/wcc-exec')]);
  const dirs = candidates.concat((process.env.PATH || '').split(path.delimiter));
  const files = [...pages, ...paths].map(file => './' + file);
  for (const [exe, ext] of [['wcc.exe', 'wxml'], ['wcsc.exe', 'wxss']]) {
    const dir = dirs.find(dir => fs.existsSync(path.join(dir, exe)));
    if (!dir && !process.env.WECHAT_COMPILER_DIR) {
      console.log('SKIP', exe, '未安装，可通过 WECHAT_COMPILER_DIR 指定');
      continue;
    }
    assert.ok(dir, exe);
    const args = files.map(file => file + '.' + ext);
    if (ext === 'wxss') args.unshift('./app.wxss');
    const result = spawnSync(path.resolve(dir, exe), args, {
      cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, exe + ' ' + result.stderr);
    assert.ok(result.stdout.length, exe + ' empty output');
    console.log(exe, `${pages.length} pages + ${components.length} components, exit`, result.status);
  }
}

async function testComponents() {
  const hooks = registerMiniProgramImports();
  const listeners = new Set();
  const definitions = [];
  const actions = [];
  const { ctx, colors, labels, calls } = recordingContext();
  const node = { getContext: () => ctx };
  const storage = new Map();
  globalThis.Component = options => definitions.push(options);
  globalThis.wx = {
    getAppBaseInfo: () => ({ theme: 'dark' }),
    getStorageSync: key => storage.get(key),
    setStorageSync: (key, value) => storage.set(key, value),
    getWindowInfo: () => ({ pixelRatio: 3 }),
    onThemeChange: handler => listeners.add(handler),
    offThemeChange: handler => listeners.delete(handler),
    canvasToTempFilePath(options) {
      assert.equal(options.canvas, node);
      assert.equal(options.fileType, 'png');
      assert.deepEqual([options.destWidth, options.destHeight], [750, 1240]);
      options.success({ tempFilePath: 'temp.png' });
    },
    saveImageToPhotosAlbum({ filePath, fail, success }) {
      assert.equal(filePath, 'temp.png');
      actions.push('save');
      if (actions.includes('open')) success();
      else fail({ errMsg: 'auth deny' });
    },
    showToast: () => actions.push('toast'),
    getSetting: ({ success }) => success({ authSetting: { 'scope.writePhotosAlbum': false } }),
    showModal: ({ success }) => success({ confirm: true }),
    openSetting({ success }) {
      actions.push('open');
      success({ authSetting: { 'scope.writePhotosAlbum': true } });
    },
    previewImage: ({ urls }) => actions.push(urls[0]),
    showShareImageMenu: ({ path }) => actions.push('share ' + path),
  };
  function mount(definition, props, missing = 0, observer) {
    const host = {
      ...definition.methods,
      createIntersectionObserver: observer,
      data: { ...definition.data, ...props },
      setData(patch, done) {
        Object.assign(this.data, patch);
        done?.();
      },
      createSelectorQuery() {
        return {
          select(selector) {
            assert.equal(selector, '#drawing');
            return {
              fields: (_, callback) => ({ exec: () => callback(missing-- > 0 ? null : { node, width: 320, height: 150 }) }),
            };
          },
        };
      },
    };
    definition.lifetimes.ready.call(host);
    return host;
  }
  try {
    for (const name of components) await import('../miniprogram/components/' + name + '/index.ts');
    const { setAppearancePref } = await import('../miniprogram/utils/theme.ts');
    const [rings, trends, poster, synthesis] = definitions;
    const ring = mount(rings, { sessionPct: 90, setPct: 60 });
    const chart = mount(trends, { points: series([1, 4, 3]), accent: 'volume', kind: 'bar', unit: 'kg' });
    assert.deepEqual([node.width, node.height], [960, 450]);
    assert.equal(chart.data.activeReadout, '3 kg');
    chart.scrub({ touches: [{ x: 0 }] });
    assert.equal(chart.data.activeDay, '2026-12-10');
    chart.scrub({ touches: [{ x: 140 }] });
    assert.equal(chart.data.activeReadout, '4 kg');
    assert.equal(listeners.size, 1, 'two visible canvases share one native subscription');
    colors.length = 0;
    for (const listener of listeners) listener({ theme: 'light' });
    assert.ok(colors.includes('#059669') && colors.includes('#4F46E5'));
    assert.equal(chart.data.activeReadout, '4 kg');
    rings.pageLifetimes.hide.call(ring);
    trends.pageLifetimes.hide.call(chart);
    const hiddenCalls = calls.length;
    setAppearancePref({ mode: 'dark', accent: 'coral' });
    assert.equal(calls.length, hiddenCalls);
    colors.length = 0;
    rings.pageLifetimes.show.call(ring);
    assert.ok(colors.includes('#FF4D8D'));
    colors.length = 0;
    trends.pageLifetimes.show.call(chart);
    assert.ok(colors.includes('#FF4D8D'));
    assert.equal(chart.data.activeReadout, '4 kg');
    rings.pageLifetimes.resize.call(ring);
    ring.retryCanvas();
    trends.pageLifetimes.resize.call(chart);
    assert.equal(listeners.size, 1);
    const previousDraws = calls.length;
    for (const listener of listeners) listener({ theme: 'light' });
    assert.equal(calls.length, previousDraws, 'manual mode ignores system changes');
    const clearCount = () => calls.filter(call => call.method === 'clearRect').length;
    const before = clearCount();
    setAppearancePref({ mode: 'system', accent: 'emerald' });
    assert.equal(clearCount() - before, 2, 'only the two current bindings redraw');
    chart.endScrub();
    assert.equal(chart.data.activeReadout, '3 kg');
    chart.data.points = [];
    Object.values(trends.observers)[0].call(chart);
    assert.equal(chart.data.activeDay, '');
    const taps = [];
    ring.triggerEvent = name => taps.push(name);
    ring.onCenterTap();
    ring.data.dualTicks = true;
    ring.onCenterTap();
    assert.deepEqual(taps, ['centertap']);
    let finishRetry;
    ring.setData = (patch, done) => {
      Object.assign(ring.data, patch);
      finishRetry = done;
    };
    ring.retryCanvas();
    rings.lifetimes.detached.call(ring);
    finishRetry();
    assert.equal(listeners.size, 1);
    trends.lifetimes.detached.call(chart);
    assert.equal(listeners.size, 0);

    const delayed = mount(trends, { points: series([5]), accent: 'volume', kind: 'bar', unit: 'kg' }, 1);
    const frames = new Map();
    let nextFrame = 0;
    node.requestAnimationFrame = callback => {
      frames.set(++nextFrame, callback);
      return nextFrame;
    };
    node.cancelAnimationFrame = id => frames.delete(id);
    let visibility;
    const animated = mount(rings, { sessionPct: 82, setPct: 60 }, 0, () => ({
      relativeToViewport() {
        return this;
      },
      observe(selector, callback) {
        assert.equal(selector, '#drawing');
        visibility = callback;
      },
      disconnect() {
        visibility = undefined;
      },
    }));
    visibility({ intersectionRatio: 0 });
    assert.equal(frames.size, 0);
    visibility({ intersectionRatio: 0.5 });
    assert.equal(visibility, undefined);
    assert.equal(frames.size, 1);
    rings.pageLifetimes.hide.call(animated);
    assert.equal(labels.at(-1), '82%');
    assert.equal(frames.size, 0);
    rings.lifetimes.detached.call(animated);

    const line = mount(trends, { points: series([4, 8]), accent: 'strength', kind: 'line', unit: 'kg' });
    assert.ok(calls.some(call => call.method === 'clip'));
    const staleFrame = frames.get(nextFrame);
    line.scrub({ touches: [{ x: 0 }] });
    assert.equal(line.data.activeReadout, '4 kg');
    assert.equal(frames.size, 0);
    const count = calls.length;
    staleFrame();
    assert.equal(calls.length, count);
    trends.lifetimes.detached.call(line);
    delete node.requestAnimationFrame;
    delete node.cancelAnimationFrame;

    const card = mount(poster, { payload: workout }, 4);
    await new Promise(resolve => setTimeout(resolve, 650));
    assert.equal(delayed.data.canvasError, false);
    assert.equal(delayed.data.activeReadout, '5 kg');
    trends.lifetimes.detached.call(delayed);
    assert.equal(card.data.canvasError, true);
    assert.equal(card.data.ready, false);
    card.retryCanvas();
    assert.equal(card.data.ready, true);
    const event = dataset => ({ currentTarget: { dataset } });
    assert.equal(card.data.theme, 'dark');
    assert.deepEqual([node.width, node.height], [750, 1240]);
    card.selectTheme(event({ theme: 'light' }));
    assert.equal(card.data.theme, 'light');
    card.exportPoster(event({ action: 'save' }));
    card.exportPoster(event({ action: 'share' }));
    delete wx.showShareImageMenu;
    card.exportPoster(event({ action: 'share' }));
    assert.deepEqual(actions, ['save', 'open', 'save', 'toast', 'share temp.png', 'temp.png']);
    assert.equal(listeners.size, 1);
    colors.length = 0;
    setAppearancePref({ mode: 'dark', accent: 'indigo' });
    assert.equal(card.data.theme, 'light');
    assert.ok(colors.includes('#4F46E5'));
    poster.lifetimes.detached.call(card);
    assert.equal(listeners.size, 0);

    const session = {
      user: { id: 9 },
      activeMembership: { gymId: 2, studentId: 4, gym: workout.gymBrand },
    };
    storage.set('studio.session:http://127.0.0.1:4186', session);
    const report = {
      student: { id: 4, name: '小青' }, gymBrand: workout.gymBrand,
      startDay: '2026-12-01', endDay: '2026-12-07', range: 'week',
      overview: { sessionsCompleted: 1, completedSets: 3, adherencePct: 50 },
      assessments: [], liftHighlights: [],
    };
    const pending = [];
    wx.canvasToTempFilePath = options => pending.push(options);
    const shareEvent = event({ action: 'share' });
    const finish = () => pending.shift().success({ tempFilePath: 'report.png' });
    const actionsBefore = actions.length;
    const coachPoster = mount(synthesis, { report: { ...report, range: undefined }, coachNote: '教练版' });
    coachPoster.selectTheme(event({ theme: 'light' }));
    coachPoster.exportReport(shareEvent);
    colors.length = 0;
    setAppearancePref({ accent: 'amber' });
    assert.equal(coachPoster.data.theme, 'light');
    assert.ok(colors.includes('#B45309'));
    assert.ok(labels.includes('教练版'));
    finish();
    assert.equal(actions.length, actionsBefore);
    synthesis.lifetimes.detached.call(coachPoster);
    const studentPoster = mount(synthesis, { report, ownerKey: '9:2:4', coachNote: '禁止注入' });
    assert.equal(studentPoster.data.ready, true);
    assert.ok(!labels.includes('禁止注入'));
    studentPoster.exportReport(shareEvent);
    session.activeMembership.gymId = 3;
    finish();
    studentPoster.render();
    assert.equal(studentPoster.data.ready, false);
    session.activeMembership.gymId = 2;
    studentPoster.render();
    studentPoster.exportReport(shareEvent);
    studentPoster.data.report = { ...report, range: 'month' };
    Object.values(synthesis.observers)[0].call(studentPoster);
    studentPoster.exportReport(shareEvent);
    finish();
    assert.equal(studentPoster.data.exporting, true);
    assert.equal(actions.length, actionsBefore);
    finish();
    assert.equal(actions.at(-1), 'report.png');
    let resolvePermission;
    wx.saveImageToPhotosAlbum = ({ fail }) => fail({ errMsg: 'auth deny' });
    wx.getSetting = ({ success }) => {
      resolvePermission = success;
    };
    wx.showModal = () => assert.fail('permission prompt outlived the report');
    studentPoster.exportReport(event({ action: 'save' }));
    finish();
    studentPoster.exportReport(shareEvent);
    synthesis.lifetimes.detached.call(studentPoster);
    resolvePermission({ authSetting: { 'scope.writePhotosAlbum': false } });
    finish();
    assert.equal(actions.length, actionsBefore + 1);
    assert.equal(listeners.size, 0);
  } finally {
    hooks.deregister();
    delete globalThis.wx;
    delete globalThis.Component;
  }
}

export default async function verify() {
  assert.equal(resolveSystemTheme(), 'light');
  for (const theme of ['light', 'dark']) testDrawing(theme);
  auditTemplates();
  await testComponents();
}

if (import.meta.main) await verify();
