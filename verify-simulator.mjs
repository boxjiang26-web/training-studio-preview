import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchTestBrowser } from './test-browser.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const base = process.env.STUDIO_URL || 'http://127.0.0.1:4186';

async function req(route, token, body) {
  const res = await fetch(base + '/api/' + route, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', 'x-studio-session': token },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json() };
}

function localToday() {
  const d = new Date();
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
}

const coachToken = (await req('trial', '', {})).data.token;
const today = localToday();
const tag = Date.now().toString(36);

// 1. Create a REAL student with plan & message to verify simulator clear NEVER touches real data.
const realName = `真实保留学员-${tag}`;
const realId = (await req('students', coachToken, { name: realName })).data.id;
const realToken = (await req('trial', '', { student: realId })).data.token;
await req('draft', coachToken, {
  student: realId,
  day: today,
  rev: 0,
  items: [{ name: '徒手深蹲', sets: 3, qty: 10, unit: '次' }],
});
await req('publish', coachToken, { student: realId, day: today, rev: 1 });
await req('messages/send', coachToken, {
  student: realId,
  requestId: `real-keep-${tag}`,
  body: '真实学员保留消息',
});

// 2. Permission isolation: student cannot touch any simulator route (403).
for (const [route, payload] of [
  ['coach/sim/status?day=' + today, undefined],
  ['coach/sim/seed', { weeks: 1 }],
  ['coach/sim/step', { day: today, useAi: false }],
  ['coach/sim/clear', {}],
]) {
  assert.equal((await req(route, realToken, payload)).status, 403, `${route} must return 403 for student`);
}

// 3. End-to-end UI flow in Coach Workbench.
const browser = await launchTestBrowser();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(base);

  await page.getByRole('button', { name: '虚拟学员沙盒' }).click();
  const dlg = page.getByRole('dialog', { name: 'DeepSeek 虚拟学员沙盒' });
  await dlg.getByLabel('模拟历史周数').selectOption('2');
  await dlg.getByRole('button', { name: '一键初始化 7 名虚拟学员' }).click();
  await dlg.getByText(/初始化完成：当前虚拟学员 7 人/).waitFor();
  await dlg.getByText('当前模拟学员团（7 人）').waitFor();

  // Send a coach message to simulated athlete 苏晴 so step will generate an in-character reply.
  const statusAfterSeed = (await req('coach/sim/status?day=' + today, coachToken)).data;
  assert.equal(statusAfterSeed.count, 7);
  assert.equal(statusAfterSeed.todayPending, 7);
  const su = statusAfterSeed.students.find((s) => s.name === '苏晴');
  assert.ok(su, 'Expected simulated persona 苏晴');
  await req('messages/send', coachToken, {
    student: su.id,
    requestId: `coach-to-su-${tag}`,
    body: '右膝如果发紧今天就降低跳跃高度，注意热身。',
  });

  // Uncheck DeepSeek (force deterministic local mode so offline tests never hit network) and trigger today's step.
  await dlg.getByLabel('优先使用 DeepSeek 驱动（无 Key 自动降级本地）').uncheck();
  await dlg.getByRole('button', { name: '触发虚拟学员今日打卡并回复消息' }).click();
  await dlg.getByText(/本地仿真引擎.*晨起打卡 7 人、提交训练 7 场/).waitFor();

  // Verify 苏晴 replied to coach.
  const suThread = (await req(`messages/thread?student=${su.id}`, coachToken)).data.rows;
  const lastSuMsg = suThread[suThread.length - 1];
  assert.equal(lastSuMsg.sender, 'student', 'Simulated athlete should reply to coach message');

  // Re-running step on the same day must be idempotent (0 new workouts / 0 duplicate replies).
  const secondStep = (await req('coach/sim/step', coachToken, { day: today, useAi: false })).data;
  assert.equal(secondStep.workoutsLogged, 0);
  assert.equal(secondStep.readinessLogged, 0);
  assert.equal(secondStep.repliesSent, 0);

  // Close dialog and verify [模拟] tag appears in Roster.
  await dlg.getByRole('button', { name: '关闭' }).click();
  const hasSimOption = await page.evaluate(() =>
    Array.from(document.querySelectorAll('select[aria-label="当前学员"] option')).some((o) =>
      o.textContent?.includes('[模拟]')
    )
  );
  assert.equal(hasSimOption, true, 'Simulated athletes should carry [模拟] marker in roster');

  // Re-open sandbox and clear ALL simulated athletes.
  await page.getByRole('button', { name: '虚拟学员沙盒' }).click();
  await dlg.getByRole('button', { name: '一键清空全部虚拟学员' }).click();
  await dlg.getByText(/已清空全部虚拟学员（共清理 7 人/).waitFor();
  await dlg.getByRole('button', { name: '关闭' }).click();

  // Verify real student and all real student records survived 100% untouched!
  const meAfterClear = (await req('me', coachToken)).data;
  assert.equal(meAfterClear.students.some((s) => s.id === realId), true, 'Real student must survive clear');
  assert.equal(meAfterClear.students.some((s) => s.isSimulated), false, 'All simulated students must be removed');
  const realDay = (await req(`day?day=${today}`, realToken)).data;
  assert.equal(realDay.plan?.items?.[0]?.name, '徒手深蹲', 'Real student plan must survive clear');
  const realThread = (await req(`messages/thread?student=${realId}`, coachToken)).data.rows;
  assert.equal(realThread.some((m) => m.body === '真实学员保留消息'), true, 'Real student messages must survive clear');

  console.log('PASS TASK-013 Simulator UI/API: 403 guard, 7-persona seed, deterministic step + coach reply, idempotency, zero-impact clear on real student');
} finally {
  await browser.close();
}

// 4. Overnight harness CLI verification (direct isolated SQLite, local-only, JSON report).
const cliDir = fs.mkdtempSync(path.join(root, '.tmp-verify-sim-cli-'));
const reportFile = path.join(cliDir, 'sim-report.json');
try {
  const outRaw = execFileSync(
    process.execPath,
    [
      path.join(root, 'simulate-athletes.mjs'),
      '--seed',
      '--step',
      '--weeks',
      '1',
      '--days',
      '2',
      '--local-only',
      '--direct',
      '--data-dir',
      cliDir,
      '--json',
      '--report',
      reportFile,
    ],
    { cwd: root, encoding: 'utf8' }
  );
  const parsed = JSON.parse(outRaw);
  assert.equal(parsed.results.seed.totalSimulated, 7);
  assert.equal(parsed.results.steps.length, 2);
  assert.equal(parsed.results.steps[0].engineMode, 'local');
  assert.equal(parsed.results.steps[0].workoutsLogged, 7);
  assert.ok(fs.existsSync(reportFile), 'CLI must write structured JSON report');

  const clearRaw = execFileSync(
    process.execPath,
    [
      path.join(root, 'simulate-athletes.mjs'),
      '--clear',
      '--direct',
      '--data-dir',
      cliDir,
      '--json',
    ],
    { cwd: root, encoding: 'utf8' }
  );
  const cleared = JSON.parse(clearRaw);
  assert.equal(cleared.results.clear.clearedStudents, 7);

  // Verify --backfill-days and --dry-run (no future dates, zero DB mutation).
  const dryRaw = execFileSync(
    process.execPath,
    [
      path.join(root, 'simulate-athletes.mjs'),
      '--step',
      '--backfill-days',
      '3',
      '--day',
      '2026-11-30',
      '--dry-run',
      '--json',
    ],
    { cwd: root, encoding: 'utf8' }
  );
  const dryParsed = JSON.parse(dryRaw);
  assert.equal(dryParsed.dryRun, true);
  assert.deepEqual(dryParsed.stepDays, ['2026-11-28', '2026-11-29', '2026-11-30']);

  console.log('PASS TASK-013 Simulator CLI: --seed --step --days 2 --local-only --json --report + --clear + --backfill-days --dry-run');
} finally {
  fs.rmSync(cliDir, { recursive: true, force: true });
}
