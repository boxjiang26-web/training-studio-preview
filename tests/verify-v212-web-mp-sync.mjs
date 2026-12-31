import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';
import { item } from './support.mjs';

const day = '2026-12-30';
const empty = { done: false, weight: null, reps: null, unit: 'kg' };
const button = (scope, name) => scope.getByRole('button', { name, exact: true });

async function launch() {
  const failures = [];
  for (const channel of new Set([process.env.STUDIO_BROWSER_CHANNEL || 'chrome', 'msedge', undefined])) {
    try {
      return await chromium.launch({ channel, headless: true, args: ['--disable-gpu'] });
    } catch (error) {
      failures.push(error);
    }
  }
  throw new AggregateError(failures, '无法启动浏览器');
}

async function openSettings(page, signedIn = true) {
  const trigger = button(page, signedIn ? '账号与设置' : '外观设置');
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(trigger).toHaveAttribute('aria-controls', 'account-tools');
  await expect(page.locator('#account-tools, [data-swatch]')).toHaveCount(0);
  await expect(button(page, '深色')).toHaveCount(0);
  await trigger.press('Enter');
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  const menu = page.locator('#account-tools');
  await expect(menu.locator('[data-swatch]')).toHaveCount(5);
  await expect(menu.locator('.segments button')).toHaveCount(3);
  for (const name of ['修改密码', '退出登录']) {
    await expect(button(menu, name)).toHaveCount(signedIn ? 1 : 0);
  }
  return trigger;
}

async function verifyAccountMenu(page, api, base, coach) {
  await page.goto(base);
  const input = page.getByLabel('账号或手机号');
  await expect(input).toBeVisible();
  const appearance = await openSettings(page, false);
  await button(page, '深色').click();
  await input.click();
  await expect(input).toBeFocused();
  await expect(appearance).toHaveAttribute('aria-expanded', 'false');
  const root = await api.login('verify-root');
  await page.context().addCookies([{ name: 'studio_session', value: root.token, url: base }]);
  await page.reload();
  await expect(page.getByRole('heading', { name: '平台管理' })).toBeVisible();
  const platform = await openSettings(page);
  await expect(page.locator('#account-tools .role-badge')).toHaveText('超管');
  await button(page, '修改密码').click();
  const dialog = page.getByRole('dialog', { name: '修改密码' });
  await expect(dialog).toBeVisible();
  await expect(page.locator('#account-tools')).toHaveCount(0);
  await button(dialog, '关闭').click();
  await expect(platform).toBeFocused();

  await page.context().addCookies([{ name: 'studio_session', value: coach.token, url: base }]);
  await page.route('**/api/me', async route => {
    const response = await route.fetch();
    const me = await response.json();
    me.user.displayName = '特别长的教练姓名'.repeat(8);
    me.activeGym.name = '运动表现训练中心'.repeat(8);
    me.memberships = [me.activeGym.id, me.activeGym.id + 1000].map(gymId => ({
      gymId, gym: { ...me.activeGym, id: gymId },
    }));
    await route.fulfill({ response, json: me });
  }, { times: 1 });
  await page.reload();
  await expect(page.getByLabel('切换场馆', { exact: true })).toBeVisible();
  for (const width of [320, 375, 1140, 1440]) {
    await page.setViewportSize({ width, height: 568 });
    const trigger = await openSettings(page);
    const menu = page.locator('#account-tools');
    assert.ok(await menu.evaluate(element => {
      const box = element.getBoundingClientRect();
      return box.left >= 0 && box.right <= innerWidth && box.height <= innerHeight * 0.71 &&
        element.scrollWidth <= element.clientWidth && getComputedStyle(element).overflowY === 'auto' &&
        document.querySelector('header').scrollWidth <= innerWidth;
    }), '长姓名和多馆菜单溢出 ' + width);
    await button(page, '青蓝').press('Space');
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    await expect(menu).toHaveCount(0);
    await page.keyboard.press('Tab');
    await expect(menu).toHaveCount(0);
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
}

async function verifyThemes(page) {
  const trigger = await openSettings(page);
  for (const label of ['浅色', '深色']) {
    await button(page, label).click();
    const accents = new Set();
    const fixed = new Set();
    for (const name of ['翠绿', '青蓝', '靛紫', '琥珀橙', '活力玫红']) {
      const swatch = button(page, name);
      await swatch.press('Space');
      await expect(trigger).toHaveAttribute('aria-expanded', 'true');
      await expect(swatch).toHaveAttribute('aria-pressed', 'true');
      const [accent, ring, action, text, ...semantic] = await page.evaluate(() => {
        const css = getComputedStyle(document.documentElement);
        return [
          'accent', 'accent-ring', 'action', 'accent-text', 'success', 'success-bg',
          'danger', 'danger-bg', 'warning', 'accent-volume',
        ].map((token) => css.getPropertyValue('--' + token).trim());
      });
      assert.equal(accent, ring);
      assert.equal(action, text);
      assert.ok(semantic.every(Boolean));
      assert.notEqual(semantic[0], accent);
      assert.notEqual(semantic[2], accent);
      assert.notEqual(semantic[2], semantic[5]);
      accents.add(accent);
      fixed.add(semantic.join(','));
    }
    assert.equal(accents.size, 5);
    assert.equal(fixed.size, 1);
  }
  await button(page, '浅色').click();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
}

// Hold only the response. The real isolated server has already processed the request.
async function delayNext(page, pattern) {
  const started = Promise.withResolvers();
  const released = Promise.withResolvers();
  const finished = Promise.withResolvers();
  await page.route(pattern, async (route) => {
    try {
      const response = await route.fetch();
      started.resolve();
      await released.promise;
      await route.fulfill({ response });
      finished.resolve();
    } catch (error) {
      started.resolve();
      finished.resolve(error);
    }
  }, { times: 1 });
  async function waitFor(promise) {
    const timeout = Promise.withResolvers();
    const timer = setTimeout(() => timeout.reject(new Error('等待请求超时 ' + pattern)), 10000);
    try {
      return await Promise.race([promise, timeout.promise]);
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    get started() {
      return waitFor(started.promise);
    },
    release: async () => {
      released.resolve();
      const error = await waitFor(finished.promise);
      if (error) throw new Error(pattern + ' 响应失败', { cause: error });
    },
  };
}

async function verifyRecorder(page, coach, a, b) {
  const recorder = page.locator('.workout-recorder');
  const history = recorder.locator('.recorder-history li');
  const student = page.locator('.coach-sidebar').getByLabel('当前学员');
  const date = page.getByLabel('训练日期', { exact: true });
  const card = page.locator('.today-progress');
  const workoutPath = '**/api/coach/workout';
  const detail = () => coach('day?student=' + a + '&day=' + day);
  const row = recorder.locator('.record-exercise').first();
  const apply = row.getByRole('button', { name: /第1组套用后续/ });
  const weight = row.getByLabel(/第1组实际重量/);
  const writes = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/api/coach/workout')) writes.push(request.postDataJSON());
  });
  await date.fill('2026-12-29');
  await expect(recorder).toContainText('现场临场记录');
  await expect(card).toContainText('已完成 1 人 · 待练 1 人 · 草稿 1 人');
  await expect(card.locator('line')).toHaveCount(60);
  await expect(card.locator('text')).toHaveText('50%');
  await expect(card.getByRole('button').first()).toContainText('甲同学');
  await button(card, '甲同学 · 进入代记').click();
  await expect(date).toHaveValue(day);
  await expect(recorder).toBeFocused();
  await expect(apply).toBeVisible();
  await expect(history).toHaveCount(0);

  const held = await delayNext(page, workoutPath);
  await apply.click();
  await expect(recorder).toContainText('跳过已完成 1 组、手填 1 组');
  await held.started;
  await expect(history).toHaveCount(0);
  await held.release();
  await expect(history).toHaveCount(1);
  await expect(history.first()).toContainText('套用到后续 2 组');
  const saved = (await detail()).workout.setLogs;
  assert.deepEqual(saved[0][1], { ...empty, weight: 0, reps: 0, unit: 'lb', prefilled: true });
  assert.equal(saved[0][2].weight, 22);
  assert.equal(saved[0][2].userEdited, true);
  assert.equal(saved[0][3].done, true);
  assert.equal(saved[0][3].reps, 15);
  assert.equal(saved[1][1].reps, null);
  await apply.click();
  await expect(recorder).toContainText('套用 0 组');
  await page.waitForTimeout(450);
  assert.equal(writes.length, 1);
  await expect(row.locator('.is-reference')).toHaveCount(3);

  const timed = recorder.locator('.record-exercise').nth(1);
  await timed.getByRole('button', { name: /第1组套用后续/ }).click();
  await expect(history).toHaveCount(2);
  assert.deepEqual((await detail()).workout.setLogs[1][1], { ...empty, weight: 12, reps: 60, prefilled: true });
  await row.getByLabel(/第4组完成/).uncheck();
  await expect(history.last()).toContainText('撤销勾选');
  for (let count = 1; count <= 3; count++) {
    await button(row, '+ 加组').click();
    await expect(history.filter({ hasText: '加组' })).toHaveCount(count);
    await expect(row.locator('.record-set')).toHaveCount(5 + count);
  }
  await expect(history).toHaveCount(6);
  await row.getByRole('button', { name: /第8组删除/ }).click();
  await expect(history.last()).toContainText('删组');

  await page.route(workoutPath, (route) => route.fulfill({ status: 409, json: { error: '模拟冲突' } }), { times: 1 });
  await weight.fill('25');
  await apply.click();
  await expect(recorder).toContainText('模拟冲突');
  await expect(history).toHaveCount(0);
  await recorder.getByRole('button', { name: /重试保存/ }).click();
  await expect(recorder).toContainText('已同步');
  await expect(history).toHaveCount(0);
  assert.equal((await detail()).workout.setLogs[0][1].weight, 25);

  // Same-content replies must not confirm a locally staged operation.
  const unchanged = (await detail()).workout;
  await page.route(workoutPath, (route) => route.fulfill({ json: unchanged }), { times: 1 });
  await weight.fill('27');
  await apply.click();
  await expect(weight).toHaveValue('25');
  await expect(history).toHaveCount(0);

  // This target was edited while the copy was in flight. Only the later manual result survives.
  const inFlight = await delayNext(page, workoutPath);
  await timed.getByLabel(/第1组实际数量/).fill('45');
  await timed.getByRole('button', { name: /第1组套用后续/ }).click();
  await inFlight.started;
  await timed.getByLabel(/第2组实际数量/).fill('55');
  await inFlight.release();
  await expect(recorder).toContainText('已同步');
  await expect(history).toHaveCount(0);
  assert.equal((await detail()).workout.setLogs[1][1].reps, 55);

  const late = await delayNext(page, workoutPath);
  await weight.fill('26');
  await apply.click();
  await late.started;
  await student.selectOption(String(b));
  await expect(recorder).toContainText('已结课');
  await student.selectOption(String(a));
  await expect(weight).toHaveValue('26');
  await late.release();
  await expect(history).toHaveCount(0);
  await button(row, '+ 加组').click();
  await expect(history).toHaveCount(1);

  const remote = await detail();
  remote.plan.instanceId = 'another-instance';
  remote.workout.setLogs[0][0].weight = 39;
  // A background poll can overlap the focus event after a structural change.
  const remoteDay = route => route.fulfill({ json: remote });
  await page.route('**/api/day?*', remoteDay);
  try {
    await expect.poll(async () => {
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      return weight.inputValue();
    }).toBe('39');
  } finally {
    await page.unroute('**/api/day?*', remoteDay);
  }
  await expect(history).toHaveCount(0);

  await student.selectOption(String(b));
  await button(recorder, '重新打开修改').click();
  await expect(history).toHaveText([/重开修改/]);
  await button(recorder, '放弃修改恢复原记录').click();
  await expect(recorder).toContainText('已结课');
  await expect(history).toHaveCount(0);
  await button(recorder, '重新打开修改').click();
  await expect(history).toHaveText([/重开修改/]);
  await button(recorder, '放弃修改恢复原记录').click();
  await expect(history).toHaveCount(0);
  await student.selectOption(String(a));
  await expect(weight).toHaveValue('26');
}

async function verifyMuscles(page) {
  await page.route('**/api/coach/student/analytics?*', async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    for (const row of data.muscleComparison) {
      if (!['胸', '肩', '手臂'].includes(row.group)) continue;
      row.sets = 2;
      row.prevSets = 1;
      row.exercises = [{ ...row, name: row.group + '专项' }];
    }
    await route.fulfill({ json: data });
  });
  await button(page, '表现趋势').click();
  const panel = page.locator('.muscle-card');
  await expect(panel.locator('.muscle-row')).toHaveCount(6);
  await expect(panel.locator('.muscle-sculpture svg')).toHaveCount(0);
  const box = await panel.locator('.muscle-sculpture').boundingBox();
  assert.ok(Math.abs(box.height / box.width - 0.75) < 0.01);
  await button(panel, '胸肩热区').click();
  await expect(panel.locator('.muscle-map')).toContainText('胸肩 · 4 组');
  await expect(panel.locator('.muscle-map')).toContainText('肩专项');
  await button(panel, '核心').click();
  await expect(panel).toContainText('本期暂无训练记录');
  await expect(panel.locator('.lit')).toHaveCount(0);
  await panel.locator('.muscle-toggle').filter({ hasText: '手臂' }).click();
  await expect(panel.locator('.muscle-detail')).toContainText('手臂专项');
  await button(page, '日计划编排').click();
  await page.unroute('**/api/coach/student/analytics?*');
}

async function verifyReport(page, a, b) {
  const dialog = page.locator('.report-desk');
  const paper = dialog.locator('.editorial-sheet');
  const note = dialog.locator('textarea');
  const png = button(dialog, '导出微信长图 (PNG)');
  const pdf = button(dialog, '导出 PDF 报告');
  const reportPath = '**/api/coach/student/synthesis?*';
  const heroPath = '**/hero-atmosphere.jpg';
  await page.route(heroPath, (route) => route.abort());
  const late = await delayNext(page, reportPath);
  const lateList = await delayNext(page, '**/api/coach/cycle/list');
  await button(page, '阶段训练报告').click();
  await Promise.all([late.started, lateList.started]);
  await dialog.locator('select').first().selectOption(String(b));
  await expect(paper).toContainText('乙同学');
  await note.fill('保留本次手记');
  await late.release();
  await lateList.release();
  await expect(paper).toContainText('乙同学');
  await expect(note).toHaveValue('保留本次手记');
  await expect(dialog).toContainText('按周期 (0)');
  await expect(paper.locator('.report-checkins span')).toHaveCount(28);
  await expect(paper).toContainText('最近 28 天打卡');
  await expect(paper.locator('.report-checkins span').first()).toHaveAttribute('title', '2026-12-03');
  await expect(paper.locator('.trained')).toHaveAttribute('title', day);
  await expect(paper.locator('.activity-ring line')).toHaveCount(120);
  await button(dialog, '深色纸面').click();
  await expect(paper).toHaveCSS('background-color', 'rgb(27, 27, 24)');
  await expect(paper).toHaveAttribute('data-accent', 'coral');
  await expect(paper.locator('.editorial-pct')).toHaveCSS('color', 'rgb(255, 77, 141)');

  async function download(control, format) {
    const [result] = await Promise.all([page.waitForEvent('download'), control.click()]);
    assert.ok(result.suggestedFilename().endsWith('.' + format));
    const bytes = await fs.readFile(await result.path());
    if (format === 'png') {
      assert.equal(bytes.toString('ascii', 1, 4), 'PNG');
      assert.equal(bytes.readUInt32BE(16), 1500);
      return bytes.readUInt32BE(20);
    }
    assert.equal(bytes.toString('ascii', 0, 4), '%PDF');
  }
  const shortHeight = await download(png, 'png');
  await download(pdf, 'pdf');
  await dialog.getByLabel('开始', { exact: true }).fill('2026-12-28');
  await expect(png).toBeDisabled();
  await expect(pdf).toBeDisabled();
  await expect(paper).toHaveCount(0);
  await button(dialog, '按所选日期刷新').click();
  await expect(paper.locator('.report-checkins span')).toHaveCount(3);
  await dialog.locator('select').first().selectOption(String(a));
  await expect(paper).toContainText('甲同学');
  const cycle = await delayNext(page, reportPath);
  await button(dialog, '按周期 (1)').click();
  await cycle.started;
  await note.fill('周期请求期间编辑');
  await expect(png).toBeDisabled();
  await cycle.release();
  await expect(paper.locator('.report-checkins span')).toHaveCount(14);
  await expect(note).toHaveValue('周期请求期间编辑');
  await page.unroute(heroPath);
  await page.route(reportPath, async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    data.overview.plannedSets = 0;
    data.assessments = Array.from({ length: 4 }, (_, index) => ({
      metric: '测评' + index, unit: 'cm', count: 2, firstScore: 20, latestScore: 30, delta: 10,
      firstDay: data.startDay, latestDay: day,
    }));
    data.liftHighlights = Array.from({ length: 4 }, (_, index) => ({
      name: '主项' + index, unit: 'kg', currentDay: day, priorValue: 80, currentValue: 95, delta: 15,
    }));
    data.muscleBalance.groups = [{ group: '胸', sets: 2, sharePct: 100 }];
    await route.fulfill({ json: data });
  });
  const closing = await delayNext(page, reportPath);
  await dialog.locator('select').first().selectOption(String(b));
  await closing.started;
  await button(dialog, '关闭').click();
  await button(page, '阶段训练报告').click();
  await expect(paper.locator('.editorial-split-card')).toHaveCount(8);
  await expect(paper.locator('.activity-ring line')).toHaveCount(60);
  await expect(note).toHaveValue('');
  await note.fill('训练'.repeat(250));
  await dialog.getByLabel('附带训练部位分布条').check();
  await closing.release();
  await expect(paper.locator('.editorial-split-card')).toHaveCount(8);
  await expect(note).toHaveValue('训练'.repeat(250));
  await page.evaluate(async () => {
    const image = new Image();
    image.src = '/hero-atmosphere.jpg';
    await image.decode();
    const contaminated = new WeakSet();
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    const encode = HTMLCanvasElement.prototype.toDataURL;
    window.tainted = 0;
    CanvasRenderingContext2D.prototype.drawImage = function (...args) {
      if (args[0].src?.endsWith('/hero-atmosphere.jpg')) contaminated.add(this.canvas);
      return draw.apply(this, args);
    };
    HTMLCanvasElement.prototype.toDataURL = function (...args) {
      if (contaminated.has(this)) {
        window.tainted++;
        throw new DOMException('tainted', 'SecurityError');
      }
      return encode.apply(this, args);
    };
  });
  assert.ok(await download(png, 'png') > shortHeight + 2000);
  await download(pdf, 'pdf');
  assert.equal(await page.evaluate(() => window.tainted), 2);
  await button(dialog, '关闭').click();
}

export default async function verify(api, base) {
  const coach = await api.gym('v212-web');
  const { id: a } = await coach('students', { name: '甲同学' });
  const { id: b } = await coach('students', { name: '乙同学' });
  const { id: c } = await coach('students', { name: '丙同学' });
  await coach('draft', { student: c, day, rev: 0, items: [item] });
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, timezoneId: 'America/Los_Angeles' });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('dialog', (dialog) => dialog.accept());
    await verifyAccountMenu(page, api, base, coach);
    await page.clock.setFixedTime(new Date(day + 'T18:00:00Z'));
    await page.goto(base);
    const card = page.locator('.today-progress');
    await expect(card).toContainText('当日暂无待执行计划');
    await expect(card.locator('text')).toHaveText('—');
    await verifyThemes(page);
    const plan = await coach.publish(a, day, [
      { ...item, name: '哑铃卧推', sets: 5, loadUnit: 'kg', load: 20 },
      { ...item, name: '平板支撑', sets: 2, qty: 30, unit: '秒' },
    ]);
    await coach('coach/workout', {
      student: a, day, plan, rev: 0,
      setLogs: [
        [
          { ...empty, weight: 0, reps: 0, unit: 'lb', prefilled: true },
          empty,
          { ...empty, weight: 22, reps: 6, userEdited: true },
          { ...empty, done: true, reps: 15 },
          empty,
        ],
        [{ ...empty, reps: 60 }, { ...empty, weight: 12 }],
      ],
    });
    const completed = await coach.publish(b, day);
    await coach('coach/feedback', { student: b, day, plan: completed, rev: 0, setLogs: [[{ ...empty, done: true, reps: 8 }]] });
    await coach('coach/cycle/create', { student: a, start: '2026-12-28', weeks: 2, goal: '专项体能' });
    await page.reload();
    await verifyRecorder(page, coach, a, b);
    await verifyMuscles(page);
    await verifyReport(page, a, b);

    const save = await delayNext(page, '**/api/coach/workout');
    let loggedOut = false;
    page.on('request', (request) => {
      if (request.url().endsWith('/auth/coach/logout')) loggedOut = true;
    });
    await page.getByLabel('哑铃卧推 第1组实际重量').fill('31');
    await button(page, '账号与设置').click();
    await button(page, '退出登录').click();
    await save.started;
    assert.equal(loggedOut, false);
    await save.release();
    await expect(button(page, '登录工作台')).toBeVisible();
    assert.equal(loggedOut, true);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
