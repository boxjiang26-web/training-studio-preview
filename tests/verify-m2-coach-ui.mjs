import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { item, password } from './support.mjs';

const gymName = '启航训练馆';
const athlete = '陈晨';
const idle = '林远';
const coachName = 'm2-coach-a';
const squat = '杠铃高杠深蹲';

// Use a Tuesday with both workouts in the same week, month, quarter and year.
const reference = new Date();
reference.setUTCDate(reference.getUTCDate() - ((reference.getUTCDay() + 5) % 7));
if (reference.getUTCDate() === 1) reference.setUTCDate(-6);

function trainingDate(offset) {
  const date = new Date(reference);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

const today = trainingDate(0);
const previous = trainingDate(-1);
const target = trainingDate(1);

async function launchBrowser() {
  const channels = new Set([process.env.STUDIO_BROWSER_CHANNEL, 'chrome', 'msedge'].filter(Boolean));
  const failures = [];
  for (const channel of [...channels, undefined]) {
    try {
      return await chromium.launch({
        channel,
        headless: true,
        args: ['--disable-gpu', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'],
      });
    } catch (error) {
      failures.push(error);
    }
  }
  throw new AggregateError(failures, '未能启动 Chrome、Edge 或 Playwright Chromium');
}

function button(scope, name) {
  return scope.getByRole('button', { name, exact: true });
}

async function login(page, identifier) {
  await page.getByLabel('账号或手机号').fill(identifier);
  await page.getByLabel('教练密码').fill(password);
  await button(page, '登录工作台').click();
  await expect(button(page, '账号与设置')).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('[data-swatch]')).toHaveCount(0);
}

async function logout(page) {
  await button(page, '账号与设置').click();
  await button(page, '退出登录').click();
  await expect(button(page, '登录工作台')).toBeVisible();
}

async function createGym(page) {
  await login(page, 'verify-root');
  await expect(page.getByRole('heading', { name: '平台管理' })).toBeVisible();
  await page.getByLabel('场馆名称').fill(gymName);
  await page.getByLabel('场馆标识 slug').fill('m2-gym');
  await page.getByLabel('馆长姓名').fill('启航馆长');
  await page.getByLabel('馆长账号').fill('m2-admin');
  await page.getByLabel('馆长密码').fill(password);
  await button(page, '创建场馆').click();
  const gym = page.getByRole('article').filter({ hasText: gymName });
  page.once('dialog', (dialog) => dialog.accept());
  await button(gym, '停用场馆').click();
  await expect(button(gym, '进入场馆')).toBeDisabled();
  await button(gym, '启用场馆').click();
  await expect(gym).toContainText('运营中');
  await button(gym, '进入场馆').click();
  await expect(page.locator('header .brand')).toContainText(gymName);
  await expect(button(page, '平台管理')).toBeVisible();
  await expect(button(page, '场馆管理')).toBeVisible();
  await logout(page);
}

async function manageGym(page) {
  await login(page, 'm2-admin');
  await expect(button(page, '别名管理')).toHaveCount(0);
  await expect(button(page, '新建 / 管理教练账号')).toBeVisible();
  await button(page, '新建 / 管理教练账号').click();
  const dialog = page.getByRole('dialog', { name: '场馆管理' });
  await expect(dialog.getByRole('combobox', { name: '角色' })).toHaveCount(0);
  await dialog.getByLabel('场馆口号').fill('一起进步');
  await dialog.getByLabel('默认周目标').fill('4');
  await button(dialog, '保存场馆设置').click();
  await expect(page.locator('header .brand')).toContainText('一起进步');

  for (const suffix of ['A', 'B', 'C']) {
    const name = '教练' + suffix;
    await dialog.getByLabel('教职姓名').fill(name);
    await dialog.getByLabel('登录账号').fill('m2-coach-' + suffix.toLowerCase());
    await dialog.getByLabel('初始密码').fill(password);
    await button(dialog, '创建账号').click();
    await expect(dialog.getByRole('article').filter({ hasText: name })).toContainText('在职');
    await expect(dialog.getByRole('article').filter({ hasText: name })).toContainText('带教 0 人');
  }
  const temp = dialog.getByRole('article').filter({ hasText: '教练C' });
  page.once('dialog', (dialog) => dialog.accept());
  await button(temp, '停用').click();
  await expect(temp).toContainText('已停用');
  await temp.getByLabel('教练C的新密码').fill('Synthetic!newC');
  await button(temp, '重置密码').click();
  await expect(temp.getByLabel('教练C的新密码')).toHaveValue('');
  await expect(dialog.getByText('已保存', { exact: true }).first()).toBeVisible();
  await button(dialog, '生成公开入馆码').click();
  await expect(dialog.locator('.code-box strong')).toHaveText(/^\d{6}$/);
  await button(dialog, '关闭').click();

  await page.getByText('新建学员档案', { exact: true }).click();
  const sidebar = page.locator('.coach-sidebar');
  await sidebar.getByRole('combobox', { name: '负责教练' }).selectOption({ label: '教练A · ' + coachName });
  for (const name of [idle, athlete]) {
    await sidebar.getByLabel('新学员姓名').fill(name);
    await button(sidebar, '建立档案').click();
    await expect(sidebar.locator('.roster option:checked')).toHaveText(name);
    await expect(sidebar.getByText('每周 4 次')).toBeVisible();
  }
  await button(page, '场馆管理').click();
  const row = dialog.getByRole('article').filter({ hasText: athlete });
  await expect(row).toContainText('当前教练 · 教练A');
  for (const suffix of ['B', 'A']) {
    await row.getByLabel(athlete + '的负责教练').selectOption({
      label: '教练' + suffix + ' · m2-coach-' + suffix.toLowerCase(),
    });
    await button(row, '重新分配').click();
    await expect(row).toContainText('当前教练 · 教练' + suffix);
  }
  await button(dialog, '关闭').click();
  await logout(page);
}

async function bindAndTrain(page, api) {
  await login(page, coachName);
  const sidebar = page.locator('.coach-sidebar');
  const select = sidebar.getByLabel('当前学员');
  await select.selectOption({ label: idle });
  const idleId = Number(await select.inputValue());
  await select.selectOption({ label: athlete });
  const student = Number(await select.inputValue());
  await sidebar.getByText('管理学员档案', { exact: true }).click();
  await sidebar.getByLabel('每周训练目标').fill('2');
  await button(sidebar, '保存档案').click();
  await expect(sidebar.getByText('每周 2 次')).toBeVisible();
  await button(sidebar, '生成 6 位绑定码').click();
  const code = sidebar.locator('.code-box strong');
  await expect(code).toHaveText(/^\d{6}$/);
  const mp = await api.mp('m2-e2e-athlete');
  const bound = await mp('mp/auth/bind', { code: await code.innerText() });
  assert.equal(bound.activeMembership.studentId, student);
  assert.equal(bound.activeMembership.weeklyGoal, 2);

  const coach = await api.login(coachName);
  await coach.publish(idleId, trainingDate(-10));
  await coach('coach/profile', { student, profile: { injuryTags: ['右肩'] } });
  const items = [
    { ...item, name: squat, loadUnit: 'kg', load: 70 },
    { ...item, name: '俯卧撑' },
    { ...item, name: '平板支撑', unit: '秒', qty: 30 },
    { ...item, name: '哑铃卧推', loadUnit: 'kg', load: 20 },
  ];
  for (const [day, weight] of [
    [previous, 70],
    [today, 80],
  ]) {
    const plan = await coach.publish(student, day, items);
    const feedback = await mp('mp/feedback', {
      day,
      plan,
      note: '完成训练',
      rpe: day === previous ? 9 : 8,
      setLogs: [
        [{ done: true, weight, reps: 6, unit: 'kg' }],
        [{ done: true, reps: 12 }],
        [{ done: true, reps: 35 }],
        [{ done: true, reps: 6, weight: 20, unit: 'kg' }],
      ],
      painFlags: day === today ? { areas: ['左膝'], level: 4, note: '训练后' } : null,
    });
    if (day === today) {
      assert.deepEqual(
        feedback.newPrs.map(({ kind, delta }) => [kind, delta]),
        [
          ['e1rm', 12],
          ['max_weight', 10],
        ],
      );
    }
  }
  await mp('mp/readiness', { day: today, sleep: 1, fatigue: 2, soreness: 2, mood: 3 });
  await button(page, '录入测评').click();
  await button(page.getByRole('dialog', { name: '录入体能测评' }), '返回').click();
  await expect(button(page, '录入测评')).toBeFocused();
  for (const [day, score] of [[previous, 150], [today, 156]]) {
    await button(page, '录入测评').click();
    const form = page.getByRole('form', { name: '录入测评' });
    await form.getByLabel('测评日期').fill(day);
    await form.getByLabel('测评项目').fill('跳高');
    await form.getByLabel('成绩').fill(String(score));
    await form.getByLabel('单位（选填）').fill('cm');
    await button(form, '保存测评').click();
    await expect(form).toHaveCount(0);
    await expect(page.locator('.assessment-history')).toContainText(String(score));
  }
  await page.reload();
  await select.selectOption({ label: athlete });
  await expect(sidebar.getByText('已绑小程序')).toBeVisible();
  return { student, coach };
}

async function verifyTheme(page, name, theme, background, card) {
  await button(page, '账号与设置').click();
  await button(page, name).click();
  await page.keyboard.press('Escape');
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await expect(page.locator('body')).toHaveCSS('background-color', background);
  await expect(page.locator('.overview-panel').first()).toHaveCSS('background-color', card);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const root = document.documentElement;
        return [root.dataset.theme, getComputedStyle(document.body).backgroundColor];
      }),
    )
    .toEqual([theme, background]);
}

async function verifyCoachWorkspace(page) {
  const search = page.getByLabel('搜索学员姓名或编号');
  const results = page.getByRole('group', { name: '匹配的学员' });
  const student = page.getByLabel('当前学员', { exact: true });
  const initial = await student.inputValue();
  await search.fill('不存在的学员');
  await expect(results.getByRole('button')).toHaveCount(0);
  await expect(student).toHaveValue(initial);
  await expect(student.locator('option')).toHaveCount(2);
  await search.fill(idle);
  await results.getByRole('button').click();
  await expect(page.locator('.workspace-head h2')).toHaveText(idle);
  await expect(results.getByRole('button')).toHaveAttribute('aria-pressed', 'true');
  await button(page, '清空学员搜索').click();
  await results.getByRole('button').filter({ hasText: athlete }).click();
  await expect(page.locator('.workspace-head h2')).toHaveText(athlete);

  const overview = page.getByRole('region', { name: '今日总览看板' });
  const date = await page.getByLabel('训练日期', { exact: true }).elementHandle();
  await button(page, '收起总览，专注上课').focus();
  await page.keyboard.press('Enter');
  await expect(overview).toBeHidden();
  await expect(button(page, '展开今日总览')).toBeFocused();
  assert.ok(await date.evaluate((node) => node.isConnected), '切换专注视图应保留编辑工作区');
  await page.keyboard.press('Space');
  await expect(overview).toBeVisible();

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await button(overview, '收起今日明细').click();
  await button(overview, '展开今日明细').click();
  await expect(overview.locator('.scrolltable')).toHaveCSS('transform', 'none');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  for (const width of [320, 390, 768, 1024]) {
    await page.setViewportSize({ width, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), '工作台溢出 ' + width);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await button(page, '账号与设置').click();
  await expect(button(page, '退出登录')).toBeVisible();
  await button(page, '账号与设置').click();
  await expect(button(page, '退出登录')).toBeHidden();
  await button(page, '搜索与管理').click();
  await expect(search).toBeVisible();
  await button(page, '收起工具').click();
  await expect(search).toBeHidden();
  const tiles = await page.locator('.calendar .tile').evaluateAll((days) =>
    days.map((day) => day.getBoundingClientRect().top),
  );
  assert.equal(tiles.length, 7);
  assert.equal(new Set(tiles).size, 1, '窄屏周计划应在一行内显示七天');
  await page.setViewportSize({ width: 1440, height: 1000 });
}

async function verifyOverview(page) {
  const overview = page.getByRole('region', { name: '今日总览看板' });
  const alerts = overview.getByRole('region', { name: '断练与状态预警' });
  const wall = overview.getByRole('region', { name: '近期破 PR 学员喜报墙' });
  await expect(overview.locator('.reconcile-metric')).toHaveCount(5);
  await expect(overview.getByRole('img', { name: '本周闭环率 50%' })).toBeVisible();
  await expect(overview.locator('.metric-shown')).toHaveText('2 / 2 人');
  await expect(overview.locator('.metric-rate')).toHaveText('100%');
  await expect(overview.locator('.metric-volume')).toHaveText('600 kg');
  await expect(overview.locator('.kpi-risk')).toHaveText('3 条');
  await expect(wall.locator('.record-wall button')).toHaveCount(4);
  await expect(wall.getByRole('button', { name: /查看全部/ })).toHaveCount(0);
  await expect(wall).not.toContainText('预估 1RM · 96 kg');
  await expect(wall).toContainText('+10 kg');
  await expect(wall).toContainText('最大重量 · 80 kg');

  const table = overview.getByRole('table', { name: '今日训练明细' });
  await expect(table).toBeVisible();
  await expect(table.locator('tbody .pill')).toHaveCount(0);
  const row = table.getByRole('row').filter({ hasText: athlete });
  for (const value of ['已完成', '600 kg', '左膝 4/10']) {
    await expect(row).toContainText(value);
  }
  await overview.getByRole('button', { name: /^排除未排课/ }).click();
  await expect(overview.locator('.exclusion-bar')).toContainText('已排除 1 人（未排课）');
  await expect(overview.locator('.metric-shown')).toHaveText('1 / 2 人');
  await button(overview, '恢复全部').click();
  await expect(overview.locator('.metric-shown')).toHaveText('2 / 2 人');
  await button(overview, '草稿未发').click();
  await expect(overview.locator('.metric-rate')).toHaveText('—');
  await expect(overview.locator('.queue-empty')).toBeVisible();
  await button(overview, '重置筛选').click();
  await expect(overview.locator('.metric-shown')).toHaveText('2 / 2 人');

  const firstQueueBtn = table.locator('tbody button.queue-row-btn').first();
  await firstQueueBtn.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('region', { name: '日计划详情检查器' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(table.locator('tbody tr[aria-current="true"] button.queue-row-btn')).toBeFocused();

  const idleChip = button(alerts, idle + ' · 尚未打卡');
  await expect(idleChip).toBeVisible();
  for (const days of [14, 30, 7]) {
    const response = page.waitForResponse((res) =>
      res.url().endsWith(`/api/coach/overview?day=${today}&churnDays=${days}`),
    );
    await button(alerts, days + '天').click();
    assert.equal((await response).status(), 200);
    if (days === 7) {
      await expect(idleChip).toBeVisible();
    } else {
      await expect(alerts).toContainText('暂无断练满 ' + days + ' 天的学员');
      await expect(idleChip).toHaveCount(0);
      await expect(overview.locator('.kpi-risk')).toHaveText('2 条');
    }
  }
  const search = page.getByLabel('搜索学员姓名或编号');
  await search.fill(athlete);
  await idleChip.click();
  await expect(search).toHaveValue('');
  await expect(page.locator('.workspace-head h2')).toHaveText(idle);
  await button(page, '表现趋势').click();
  await expect(page.locator('.chart-empty')).toHaveCount(3);
  const day = page.getByLabel('训练日期', { exact: true });
  for (const [title, value, expectedDay] of [
    ['高 RPE', 'RPE 9', previous],
    ['疼痛 ≥4/10', '左膝 4/10', today],
  ]) {
    const strip = alerts.locator('.alert-strip').filter({ hasText: title });
    await strip.getByRole('button').filter({ hasText: value }).click();
    await expect(page.locator('.workspace-head h2')).toHaveText(athlete);
    await expect(day).toHaveValue(expectedDay);
  }
  await wall.getByRole('button').filter({ hasText: '+10 kg' }).click();
  await expect(day).toHaveValue(today);
}

async function verifyAnalytics(page, student) {
  const panel = page.getByRole('region', { name: '学员表现趋势' });
  await expect(button(page, '体征与伤病档案')).toHaveCount(0);
  await expect(button(page, '别名管理')).toHaveCount(0);
  for (const [period, range] of [
    ['周', 'week'],
    ['月', 'month'],
    ['季', 'quarter'],
    ['年', 'year'],
    ['周', 'week'],
  ]) {
    await page.emulateMedia({ reducedMotion: range === 'quarter' ? 'reduce' : 'no-preference' });
    const response = page.waitForResponse((res) =>
      res.url().endsWith(`/api/coach/student/analytics?student=${student}&range=${range}&day=${today}`),
    );
    if (await panel.isVisible()) await button(panel, period).click();
    else await button(page, '表现趋势').click();
    assert.equal((await response).status(), 200);
    await expect(button(panel, period)).toHaveAttribute('aria-pressed', 'true');
    await expect(panel.locator('.health-card')).toHaveCount(4);
    await expect(panel.locator('.highlights')).toHaveCount(0);
    await expect(panel.getByText('晨起恢复、伤痛与体能测评')).toHaveCount(0);
    await expect(panel.getByRole('region', { name: '体能状态速览' })).toHaveCount(0);
    await expect(panel.getByRole('region', { name: '多维体能自比雷达' })).toHaveCount(0);
    await expect(panel.getByRole('region', { name: '肌群横向对比' })).toBeVisible();
    await expect(panel.locator('svg[role="slider"]')).toHaveCount(3);
    await expect(panel.getByRole('img', { name: '课次 100%，组数 100%' })).toBeVisible();
    if (range === 'month') {
      const muscleCard = panel.getByRole('region', { name: '肌群横向对比' });
      await button(muscleCard, '总容量 (kg)').click();
      await expect(muscleCard).toContainText('kg');
      await muscleCard.locator('.muscle-toggle').first().click();
      await expect(muscleCard.locator('.muscle-detail')).toBeVisible();
      await button(muscleCard, '有效组数').click();
      // Compare two progress values in the same browser task, independent of machine speed.
      const samples = await panel.evaluate(root => {
        const ring = root.querySelector('.activity-ring circle[pathLength]');
        const bar = root.querySelector('.chart-bar');
        const trace = root.querySelector('.chart-trace');
        const charts = [ring, bar, trace].map(node => node.ownerSVGElement);
        const original = charts.map(chart => chart.style.getPropertyValue('--chart-progress'));
        const values = [0.25, 0.75].map(progress => {
          for (const chart of charts) chart.style.setProperty('--chart-progress', String(progress));
          return {
            offset: parseFloat(getComputedStyle(ring).strokeDashoffset),
            scale: new DOMMatrix(getComputedStyle(bar).transform).d,
            clip: getComputedStyle(trace).clipPath,
          };
        });
        charts.forEach((chart, index) => chart.style.setProperty('--chart-progress', original[index]));
        return values;
      });
      assert.deepEqual(samples.map(sample => sample.offset), [75, 25]);
      assert.deepEqual(samples.map(sample => sample.scale), [0.25, 0.75]);
      assert.notEqual(samples[0].clip, samples[1].clip);
      const ring = panel.locator('.activity-ring');
      await ring.scrollIntoViewIfNeeded();
      await expect(ring.locator('text')).toHaveText('100%');
      await expect(ring.locator('circle[pathLength]').first()).toHaveCSS('stroke-dashoffset', '0px');
      const bars = panel.getByRole('slider', { name: '场次总吨位' });
      await bars.focus();
      assert.equal(await bars.evaluate(svg => svg.style.getPropertyValue('--chart-progress')), '');
    }
    if (range === 'quarter') {
      await expect(panel.locator('svg[style*="--chart-progress"]')).toHaveCount(0);
      await expect(panel.locator('.activity-ring text')).toHaveText('100%');
    }
    await expect(panel).toContainText('连续达标 1 周');
    await expect(panel).toContainText('完成 8 / 8 组');
    const records = panel.locator('.record-list');
    for (const text of ['预估 1RM · 96 kg', '最大重量 · 80 kg', '最多次数 · 12 次', '最长时间 · 35 秒']) {
      await expect(records).toContainText(text);
    }
  }

  const volume = panel.getByRole('slider', { name: '场次总吨位' });
  await volume.hover({ position: { x: 12, y: 20 } });
  await expect(volume).toHaveAttribute('aria-valuetext', previous + ' · 540 kg');
  await volume.press('End');
  await expect(volume).toHaveAttribute('aria-valuetext', today + ' · 600 kg');
  const strength = panel.getByRole('slider', { name: 'Epley 预估 1RM' });
  await strength.click({ position: { x: 12, y: 20 } });
  await expect(strength).toHaveAttribute('aria-valuetext', previous + ' · 84 kg');
  await strength.press('ArrowRight');
  await expect(strength).toHaveAttribute('aria-valuetext', today + ' · 96 kg');
  const exercise = panel.getByRole('combobox', { name: '负重动作' });
  await exercise.selectOption('哑铃卧推');
  await expect(strength).toHaveAttribute('aria-valuetext', today + ' · 24 kg');
  await exercise.selectOption(squat);
  await expect(strength).toHaveAttribute('aria-valuetext', today + ' · 96 kg');
  const axes = panel.locator('.chart-axis span');
  await expect(axes).toHaveCount(6);
  assert.ok(
    await axes.evaluateAll((labels) =>
      labels.every(
        (label) => label.clientHeight <= Math.ceil(parseFloat(getComputedStyle(label).lineHeight)),
      ),
    ),
  );
  await expect(panel.getByRole('slider', { name: '负荷效率指数（单位 RPE 产出）' })).toHaveCount(0);
  await button(page, '历次测评').click();
  const measurement = page.locator('.assessment-history tr').filter({ hasText: today });
  await button(measurement, '修正').click();
  await measurement.getByLabel('修改成绩 ' + today).fill('157');
  await button(measurement, '保存成绩').click();
  await expect(page.locator('.assessment-history')).toContainText('+7');

  // V2.6 WYSIWYG Editorial Training Report Modal (zero radar / zero AI boilerplate)
  await button(page, '阶段训练报告').click();
  const reportDialog = page.getByRole('dialog', { name: '阶段训练报告' });
  const sheet = reportDialog.locator('.editorial-sheet');
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText(athlete + ' · 阶段小结');
  await expect(sheet).toContainText('+7 cm');
  await expect(sheet).toContainText(squat);
  await expect(sheet).not.toContainText('负荷效率');
  await expect(sheet).not.toContainText('多维体能');
  await expect(sheet.locator('.editorial-voice')).toHaveCount(0);
  await expect(sheet).not.toContainText('训练部位分布');
  await reportDialog.getByLabel('附带训练部位分布条').check();
  await expect(sheet).toContainText('训练部位分布');
  await reportDialog.getByLabel('主责教练手记（置顶展示）').fill('下肢发力更稳，下阶段加 2.5kg。');
  await expect(sheet.locator('.editorial-voice')).toContainText('下肢发力更稳');
  await expect(button(reportDialog, '导出微信长图 (PNG)')).toBeVisible();
  await button(reportDialog, '导出微信长图 (PNG)').click();
  await expect(reportDialog).toContainText('已导出长图');
  await expect(button(reportDialog, '导出 PDF 报告')).toBeVisible();
  await button(reportDialog, '导出 PDF 报告').click();
  await expect(reportDialog).toContainText('已导出 PDF 报告');
  await button(reportDialog, '关闭').click();
}

async function verifyProgramming(page, coach, student) {
  await button(page, '日计划编排').click();
  await page.getByLabel('训练日期', { exact: true }).fill(target);
  await page.getByLabel('复制历史日课表').fill(today);
  await button(page, '复制该日课表').click();
  await expect(page.getByText('已复制到草稿')).toBeVisible();
  const rows = page.locator('.plan-editor-item');
  const first = rows.first();
  const move = first.locator('.rx-name');
  await expect(rows).toHaveCount(4);
  await expect(move).toHaveText(squat);  await button(page, '团队工作台').click();
  const desk = page.getByRole('dialog', { name: '团队工作台' });
  await button(desk, '模板与分发').click();
  await desk.getByLabel('模板名称').fill('基础力量');
  await button(desk, '保存为模板').click();
  await expect(desk.getByText('模板已保存')).toBeVisible();
  await button(desk, '关闭').click();
  page.once('dialog', (dialog) => dialog.accept());
  await button(page, '清空未发布草稿').click();
  await expect(page.getByText('已清空未发布草稿')).toBeVisible();
  await expect(rows).toHaveCount(0);
  await page.getByLabel('导入本馆训练模板').selectOption({ label: '基础力量' });
  await button(page, '导入模板').click();
  await expect(page.getByText('模板已导入草稿')).toBeVisible();
  await expect(rows).toHaveCount(4);
  await button(first, '下移').click();
  await expect(move).toHaveText('俯卧撑');
  await button(rows.nth(1), '上移').click();
  await expect(move).toHaveText(squat);

  const unit = first.getByLabel('负荷类型');
  const load = first.getByLabel('负荷', { exact: true });
  await unit.selectOption('%1RM');
  await load.fill('80');
  await expect(first).toContainText('最新 1RM 96 kg → 建议 77.5 kg');
  await button(first, '套用为 kg').click();
  await expect(unit).toHaveValue('kg');
  await expect(load).toHaveValue('77.5');
  await button(page, '表现趋势').click();
  await button(page, '日计划编排').click();
  await expect(load).toHaveValue('77.5');
  await expect(page.getByText('草稿已自动保存', { exact: true })).toBeVisible();
  const state = await coach(`day?student=${student}&day=${target}`);
  assert.equal(state.draft.items[0].load, 77.5);
  assert.equal(state.draft.items[0].loadUnit, 'kg');
  page.once('dialog', (dialog) => dialog.accept());
  await button(page, '清空未发布草稿').click();
  await expect(rows).toHaveCount(0);
  assert.equal((await coach(`day?student=${student}&day=${target}`)).draft, null);
}

async function verifySharedTraining(page, coach, student) {
  const rows = page.locator('.plan-editor-item');
  const first = rows.first();
  const search = page.getByPlaceholder('动作、器械或肌群');
  await button(page, '添加动作').click();
  const lib = page.getByRole('dialog', { name: '动作资料库' });
  // V2.10 Q2：封面立即渲染（不等待本地演示索引），且全部 img 走 no-referrer。
  await expect(lib.locator('.move-thumb').first()).toBeVisible();
  const thumbs = await lib.locator('.move-thumb').evaluateAll((nodes) =>
    nodes.map((node) => ({ tag: node.tagName, referrer: node.getAttribute('referrerpolicy') })));
  assert.ok(thumbs.length > 0);
  assert.ok(thumbs.every((thumb) => thumb.tag !== 'IMG' || thumb.referrer === 'no-referrer'));
  const cover = lib.locator('img.move-thumb').first();
  if (await cover.count()) {
    await cover.evaluate((node) => node.dispatchEvent(new Event('error')));
    await expect(lib.locator('.move-thumb.is-placeholder').first()).toBeVisible();
  }
  await search.fill('哑铃卧推');
  await button(page, '收藏哑铃卧推').click();
  await button(page, '选择哑铃卧推').click();
  await search.fill('俯卧撑');
  await button(page, '选择俯卧撑').click();
  await button(page, '加入计划（2）').click();
  await expect(rows).toHaveCount(2);
  await expect(first.getByLabel('负荷类型')).toHaveValue('kg');
  await expect(rows.last().getByLabel('负荷类型')).toHaveValue('自重');
  await expect(rows.last().getByLabel('负荷', { exact: true })).toHaveCount(0);
  await first.getByLabel('组数', { exact: true }).selectOption('2');
  await button(first, '逐组设置').click();
  await first.getByLabel('第 1 组负荷').fill('20');
  await first.getByLabel('第 2 组负荷').fill('25');
  await first.getByLabel('第 1 组热身').check();
  await first.getByLabel('训练方式').selectOption('superset');
  await button(page, '发布计划').click();
  const shiftDialog = page.getByRole('dialog', { name: '计划顺延或回退' });
  await button(page, '计划顺延/回退').click();
  await expect(shiftDialog.getByLabel('顺延范围')).toBeVisible();
  await button(shiftDialog, '向前回退').click();
  await expect(shiftDialog.getByLabel('回退范围')).toBeVisible();
  await expect(shiftDialog).toContainText('前移一天');
  await expect(shiftDialog).toContainText('当天将移至');
  await expect(button(shiftDialog, '预览回退')).toBeVisible();
  await button(shiftDialog, '向后顺延').click();
  await expect(shiftDialog.getByLabel('顺延范围')).toBeVisible();
  await button(shiftDialog, '预览顺延').click();
  await expect(shiftDialog.getByRole('table', { name: '释放与占用日期对照' })).toBeVisible();
  await expect(shiftDialog.getByRole('button', { name: /^确认顺延/ })).toBeVisible();
  await button(shiftDialog, '取消').click();
  await button(page, '教练代记').click();
  const recorder = page.locator('.workout-recorder');
  const weight = recorder.getByLabel('哑铃卧推 第1组实际重量');
  await expect(weight).toHaveValue('20');
  await recorder.getByLabel('哑铃卧推 第1组完成').check();
  await expect(first).toContainText('已开始');
  await button(page, '顺延/回退').click();
  await expect(shiftDialog.getByLabel('顺延范围')).toHaveValue('cascade');
  await expect(shiftDialog).toContainText('组次随计划移动');
  await shiftDialog.getByLabel('顺延范围').selectOption('later');
  await expect(shiftDialog).toContainText('保留当天');
  await expect(button(first, '换动作')).toHaveCount(0);
  page.once('dialog', dialog => dialog.accept());
  await button(shiftDialog, '撤销误勾的 1 组').click();
  await expect(shiftDialog).toContainText('未开始');
  await button(shiftDialog, '取消').click();
  await expect(recorder.getByLabel('哑铃卧推 第1组完成')).not.toBeChecked();
  await expect(recorder).toContainText('已同步');
  await expect(button(first, '换动作')).toBeVisible();
  await recorder.getByLabel('哑铃卧推 第1组完成').check();
  await expect(first).toContainText('已开始');
  await button(rows.last(), '换动作').click();
  await search.fill('平板支撑');
  page.once('dialog', (dialog) => dialog.accept());
  await button(page, '替换为平板支撑').click();
  await expect(recorder).toContainText('平板支撑');
  await expect(recorder.getByLabel('哑铃卧推 第1组完成')).toBeChecked();
  await weight.fill('20.5');
  await expect(weight).toHaveValue('20.5');
  await weight.fill('21');
  await expect(recorder).toContainText('已同步');
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.setViewportSize({ width: 1440, height: 1000 });
  page.once('dialog', (dialog) => dialog.accept());
  await button(recorder, '确认代为结课').click();
  await expect(recorder).toContainText('教练代记 · 已结课');
  await expect(recorder).toContainText('未报告全课 RPE');
  const { feedback } = await coach(`day?student=${student}&day=${target}`);
  assert.equal(feedback.setLogs[0][0].weight, 21);
  assert.equal(feedback.rpe, null);

  await button(page, '多周训练周期').click();
  const desk = page.getByRole('dialog', { name: '多周训练周期' });
  await desk.getByLabel('周期目标').fill('基础力量');
  await button(desk, '建立周期').click();
  const day = desk.locator('.cycle-day').first();
  await button(day, '添加动作').click();
  await button(page, '常用收藏').click();
  await button(page, '选择哑铃卧推').click();
  await button(page, '加入计划（1）').click();
  const week = desk.getByLabel('编排周次');
  await week.selectOption('1');
  await expect(day.locator('.plan-editor-item')).toHaveCount(0);
  await week.selectOption('0');
  await expect(day.locator('.rx-name')).toHaveText('哑铃卧推');
  await button(desk, '关闭').click();
}

async function verifyFloorSession(page, coach, student) {
  const sidebar = page.locator('.coach-sidebar');
  const recorder = page.locator('.workout-recorder');
  const dateInput = page.getByLabel('训练日期', { exact: true });
  const overlayDay = trainingDate(2);
  const floorDay = trainingDate(3);
  const cancelDay = trainingDate(4);
  const autoAccept = (dialog) => dialog.accept();
  page.on('dialog', autoAccept);
  try {
    // V2.10 Q14：学员体重 20–300 kg、0.1 精度（65.3 kg 必须可保存）。
    await sidebar.getByText('管理学员档案', { exact: true }).click();
    const weightInput = sidebar.getByLabel('体重 kg（选填，用于自重动作换算）');
    await expect(weightInput).toHaveAttribute('step', '0.1');
    await expect(weightInput).toHaveAttribute('min', '20');
    await expect(weightInput).toHaveAttribute('max', '300');
    await weightInput.fill('65.3');
    await button(sidebar, '保存档案').click();
    await expect
      .poll(async () => (await coach(`day?student=${student}&day=${today}`)).studentBodyWeightKg)
      .toBe(65.3);

    // --- 计划已开始 + 现场加记覆盖层：原位换动作走 /api/replace-exercise，不再 409 ---
    await coach.publish(student, overlayDay, [
      { ...item, name: squat, loadUnit: 'kg', load: 70 },
      { ...item, name: '俯卧撑' },
    ]);
    await button(page, '日计划编排').click();
    await dateInput.fill(overlayDay);
    await button(page, '教练代记').click();
    await button(recorder, '+ 临场加记动作').click();
    await button(recorder, '从动作库多选').click();
    const floorLib = page.getByRole('dialog', { name: '动作资料库' });
    await floorLib.getByPlaceholder('动作、器械或肌群').fill('哑铃卧推');
    await button(floorLib, '选择哑铃卧推').click();
    await button(floorLib, '加入本次记录（1）').click();
    await expect(recorder).toContainText('哑铃卧推');
    await expect(button(page, '更新发布')).toHaveCount(0);
    await expect(page.locator('.inspector-summary')).toContainText('3 项');

    // kg 最多 1 位小数 + ±0.5 快捷微调
    await recorder.getByLabel(squat + ' 第1组实际重量').fill('42.35');
    await expect
      .poll(async () => (await coach(`day?student=${student}&day=${overlayDay}`)).workout.setLogs[0][0].weight)
      .toBe(42.4);
    await recorder.getByRole('button', { name: squat + ' 第1组重量加 0.5' }).click();
    await expect
      .poll(async () => (await coach(`day?student=${student}&day=${overlayDay}`)).workout.setLogs[0][0].weight)
      .toBe(42.9);

    await button(page.locator('.plan-editor-item').nth(1), '换动作').click();
    const replaceLib = page.getByRole('dialog', { name: '动作资料库' });
    await replaceLib.getByPlaceholder('动作、器械或肌群').fill('平板支撑');
    await button(replaceLib, '替换为平板支撑').click();
    await expect(recorder).toContainText('平板支撑');
    const overlayState = await coach(`day?student=${student}&day=${overlayDay}`);
    assert.equal(overlayState.plan.items[1].name, '平板支撑');
    assert.ok(overlayState.plan.items.some((entry) => entry.adHoc));

    // --- 空日临场速记：沿用上次课开练 + 全部 floor/mutate + 结课防呆 ---
    await dateInput.fill(floorDay);
    await expect(recorder).toContainText('现场临场记录');
    await button(recorder, '+ 无计划直接记录').click();
    await button(recorder, '沿用上次课开练').click();
    await expect(recorder.locator('.record-exercise').first()).toBeVisible();
    const started = await coach(`day?student=${student}&day=${floorDay}`);
    assert.equal(started.plan.kind, 'adhoc');
    assert.ok(started.workout.setLogs.some((row) => row.some((entry) => entry.prefilled)));

    const firstExercise = recorder.locator('.record-exercise').first();
    const setsBefore = await firstExercise.locator('.record-set').count();
    await button(firstExercise, '+ 加组').click();
    await expect(firstExercise.locator('.record-set')).toHaveCount(setsBefore + 1);
    await firstExercise.locator('.record-set').last().getByRole('button', { name: /删除/ }).click();
    await expect(firstExercise.locator('.record-set')).toHaveCount(setsBefore);

    await button(firstExercise, '属性与备注').click();
    await page.getByLabel('临场动作备注').fill('离心更稳');
    await page.getByLabel('临场动作间歇').fill('90');
    await button(recorder, '保存属性').click();
    await expect(firstExercise).toContainText('离心更稳');

    await button(firstExercise, '改名/换动作').click();
    const renameLib = page.getByRole('dialog', { name: '动作资料库' });
    await renameLib.getByPlaceholder('动作、器械或肌群').fill('平板支撑');
    await button(renameLib, '替换为平板支撑').click();
    await expect(recorder.locator('.record-exercise').first()).toContainText('平板支撑');

    await button(recorder.locator('.record-exercise').first(), '下移').click();
    await button(recorder.locator('.record-exercise').first(), '与下一项绑超级组').click();
    await expect(recorder.locator('.record-exercise[data-grouped="true"]')).toHaveCount(2);

    await button(recorder, '另存为本馆模板').click();
    await page.getByLabel('模板名称').fill('临场速记模板');
    await button(recorder, '保存模板').click();
    await expect
      .poll(async () => (await coach('coach/templates/list')).templates.some((t) => t.name === '临场速记模板'))
      .toBe(true);

    await recorder.locator('.record-exercise').first().getByRole('checkbox').first().check();
    await recorder.getByLabel('全课 RPE（选填）').selectOption('7');
    await recorder.getByLabel('教练课后备注（不会覆盖学员日志）').fill('临场速记结课备注');
    await button(recorder, '确认代为结课').click();
    await expect(recorder).toContainText('已结课');
    const finished = await coach(`day?student=${student}&day=${floorDay}`);
    assert.equal(finished.feedback.rpe, 7);
    assert.equal(finished.feedback.coachNote, '临场速记结课备注');

    await button(recorder, '另存为本馆模板').click();
    await page.getByLabel('模板名称').fill('结课模板');
    await button(recorder, '保存模板').click();
    await expect
      .poll(async () => (await coach('coach/templates/list')).templates.some((t) => t.name === '结课模板'))
      .toBe(true);

    await button(recorder, '重新打开修改').click();
    await expect(recorder).toContainText('正在修改已结课记录');
    await expect(button(recorder, '保存修改并重新结课')).toBeVisible();
    await button(recorder, '放弃修改恢复原记录').click();
    await expect(recorder).toContainText('已结课');
    const restored = await coach(`day?student=${student}&day=${floorDay}`);
    assert.equal(restored.feedback.id, finished.feedback.id);
    assert.equal(restored.feedback.rpe, 7);

    // --- 临场撤销（无主键复用） ---
    await dateInput.fill(cancelDay);
    await expect(recorder).toContainText('现场临场记录');
    await button(recorder, '+ 无计划直接记录').click();
    await recorder.getByLabel('临场动作名称').fill('壶铃摆荡');
    await recorder.getByLabel('临场目标肌群').fill('臀、腘绳');
    await recorder.getByLabel('临场负重方式').selectOption('kg');
    await button(recorder, '暂存开练').click();
    await expect(recorder.locator('.record-exercise').first()).toContainText('壶铃摆荡');
    await button(recorder, '撤销本次速记').click();
    await expect(recorder).toContainText('现场临场记录');
    assert.equal((await coach(`day?student=${student}&day=${cancelDay}`)).plan, null);
  } finally {
    page.off('dialog', autoAccept);
  }
}

async function verifyManagerFilter(page) {
  await login(page, 'm2-admin');
  const sidebar = page.locator('.coach-sidebar');
  await sidebar.getByLabel('当前学员').selectOption({ label: athlete });
  await sidebar.getByText('管理学员档案', { exact: true }).click();
  await sidebar.getByLabel('协管教练 教练B').click();
  await expect(sidebar).toContainText('协管：教练B');
  await sidebar.getByLabel('按教练筛选').selectOption({ label: '教练B' });
  await expect(sidebar.getByRole('heading', { name: /学员名单/ })).toContainText('1 人');
  await expect(sidebar.locator('.roster-matches')).toContainText(athlete);
  await logout(page);
}

export default async function verify(api, base) {
  const browser = await launchBrowser();
  const errors = [];
  try {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 1000 },
      timezoneId: 'Asia/Shanghai',
    });
    page.setDefaultTimeout(8000);
    await page.clock.setFixedTime(new Date(today + 'T12:00:00+08:00'));
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('response', (response) => {
      if (response.status() >= 400) errors.push(response.status() + ' ' + response.url());
    });
    await page.goto(base);
    await createGym(page);
    await manageGym(page);
    const { student, coach } = await bindAndTrain(page, api);
    await verifyTheme(page, '深色', 'dark', 'rgb(19, 19, 17)', 'rgb(27, 27, 24)');
    await verifyCoachWorkspace(page);
    await verifyOverview(page);
    await verifyAnalytics(page, student);
    await verifyTheme(page, '浅色', 'light', 'rgb(245, 244, 240)', 'rgb(255, 255, 255)');
    await verifyProgramming(page, coach, student);
    await verifySharedTraining(page, coach, student);
    await verifyFloorSession(page, coach, student);
    page.once('dialog', (dialog) => dialog.accept());
    await button(page, '解绑小程序').click();
    await expect(page.getByText('待扫码认领', { exact: true })).toBeVisible();
    await logout(page);
    await verifyManagerFilter(page);
    assert.deepEqual(errors, []);
  } catch (error) {
    if (errors.length) console.error('浏览器异常', errors);
    throw error;
  } finally {
    await browser.close();
  }
}
