import assert from 'node:assert/strict';
import { launchTestBrowser } from './test-browser.mjs';
import {
  isPainAlert,
  normalizePainFlags,
  normalizeStudentProfile,
  sanitizeProfileForAi,
} from './profile-pain.mjs';

const base = process.env.STUDIO_URL || 'http://127.0.0.1:4186';

// 1. Unit checks for profile/pain normalization & AI anonymization.
{
  const prof = normalizeStudentProfile({
    gender: '女',
    birthYear: 2002,
    heightCm: 170.5,
    weightKg: 60.2,
    trainingLevel: '进阶',
    primaryGoal: '张小雪目标提升纵跳',
    injuryTags: ['右膝', '右膝', '踝/足'],
    injuryNotes: '张小雪右膝髌腱敏感',
  });
  assert.deepEqual(prof.injuryTags, ['右膝', '踝/足']);
  const scrubbed = sanitizeProfileForAi(prof, '张小雪');
  assert.equal(JSON.stringify(scrubbed).includes('张小雪'), false, 'Student name must be scrubbed for AI');
  assert.equal(scrubbed.primaryGoal, '学员目标提升纵跳');

  const mild = normalizePainFlags({ areas: ['左肩'], level: 3, note: '轻微发紧' });
  const severe = normalizePainFlags({ areas: ['右膝'], level: 6, note: '深蹲底端刺痛' });
  assert.equal(isPainAlert(mild), false);
  assert.equal(isPainAlert(severe), true);
  assert.equal(normalizePainFlags({ areas: [], note: '' }), null);
  console.log('PASS profile-pain unit checks (validation, dedupe, alert threshold >=4, AI anonymization)');
}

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
const s1Name = `伤病档案甲-${tag}`;
const s2Name = `归档隔离乙-${tag}`;
const s1 = (await req('students', coachToken, { name: s1Name })).data.id;
const s2 = (await req('students', coachToken, { name: s2Name })).data.id;
const s1Token = (await req('trial', '', { student: s1 })).data.token;
const s2Token = (await req('trial', '', { student: s2 })).data.token;

// 2. Permission isolation & archive session/unread blocking (TASK-011 + TASK-012).
assert.equal(
  (await req('coach/student/profile', s1Token, { student: s1, profile: { primaryGoal: '越权修改' } })).status,
  403
);
await req('messages/send', s2Token, { student: s2, requestId: `arch-msg-${tag}`, body: '归档前未读测试' });
assert.equal((await req('coach/student/archive', coachToken, { student: s2, archived: true })).status, 200);
assert.equal((await req('me', s2Token)).status, 403, 'Archived student session must be blocked with 403');
assert.equal((await req(`day?day=${today}`, s2Token)).status, 403, 'Archived student cannot read day');
const unreadAfterArchive = (await req('messages/unread', coachToken)).data.counts;
assert.equal(
  unreadAfterArchive.some((row) => row.student === s2),
  false,
  'Unread counts must exclude archived students'
);
assert.equal((await req('coach/student/archive', coachToken, { student: s2, archived: false })).status, 200);
assert.equal((await req('me', s2Token)).status, 200, 'Restored student session works again');

// Publish today's plan for s1.
await req('draft', coachToken, {
  student: s1,
  day: today,
  rev: 0,
  items: [{ name: '徒手深蹲', sets: 2, qty: 8, unit: '次', load: 60, loadUnit: 'kg' }],
});
await req('publish', coachToken, { student: s1, day: today, rev: 1 });

const browser = await launchTestBrowser();
try {
  // 3. Coach sets structured profile + injury tag via UI.
  const coachPage = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await coachPage.goto(base);
  await coachPage.getByLabel('当前学员', { exact: true }).selectOption(String(s1));
  await coachPage.getByRole('button', { name: '体征与伤病档案' }).click();

  const dlg = coachPage.getByRole('dialog', { name: '学员体征与伤病档案' });
  await dlg.getByLabel('性别').selectOption('女');
  await dlg.getByLabel('出生年份').fill('2001');
  await dlg.getByLabel('身高').fill('169');
  await dlg.getByLabel('体重').fill('58.5');
  await dlg.getByLabel('训练水平').selectOption('进阶');
  await dlg.getByLabel('核心训练目标').fill('提升深蹲并保护右膝');
  await dlg.getByRole('button', { name: '右膝', exact: true }).click();
  await dlg.getByLabel('伤病史与编排注意事项').fill('连续跳跃易诱发右膝髌腱不适');
  await dlg.getByRole('button', { name: '保存体征档案' }).click();
  await dlg.getByText('学员体征与伤病档案已保存').waitFor();
  await dlg.getByRole('button', { name: '关闭' }).click();

  // Sidebar displays structured summary & red injury chip.
  const summaryBox = coachPage.getByLabel('学员档案摘要');
  await summaryBox.getByText('右膝', { exact: true }).waitFor();
  await summaryBox.getByText(/169cm/).waitFor();

  // 4. Student mobile logs post-workout pain flag (level 6), reloads to verify localStorage restore, then submits.
  const mobile = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  await mobile.goto(`${base}/?student=${s1}`);
  await mobile.getByLabel('第1组', { exact: true }).check();
  await mobile.getByText(/身体疼痛 \/ 不适标记/).click();
  await mobile.getByRole('button', { name: '右膝', exact: true }).click();
  await mobile.getByLabel('疼痛程度').selectOption('6');
  await mobile.getByLabel('疼痛说明').fill('深蹲底端右膝前侧刺痛');
  await mobile.getByLabel('训练备注').fill('最后一组感觉膝盖不舒服');

  await mobile.reload();
  await mobile.getByText('已自动恢复本地暂存进度').waitFor();
  assert.equal(await mobile.getByLabel('疼痛程度').inputValue(), '6');
  assert.equal(await mobile.getByLabel('疼痛说明').inputValue(), '深蹲底端右膝前侧刺痛');
  assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

  await mobile.getByRole('button', { name: '提交反馈' }).click();
  await mobile.locator('output').getByText(/疼痛\/不适标记：右膝（6\/10）/).waitFor();

  // 5. Coach overview immediately surfaces pain alert (>=4) & memory/copilot integrate injury/pain safely.
  await coachPage.reload();
  const overview = coachPage.getByRole('region', { name: '今日总览看板' });
  await overview.getByText(new RegExp(`${s1Name}.*右膝（疼痛 6/10）`)).waitFor();

  const memRes = await req('coach/memory/generate', coachToken, { student: s1 });
  assert.equal(memRes.status, 200);
  assert.ok(
    memRes.data.rows.some((r) => r.category === '伤病注意' && r.evidence.includes('右膝')),
    'Memory generator must surface injury/pain candidates'
  );

  const copilotRes = await req('coach/copilot', coachToken, {
    student: s1,
    day: today,
    message: '总结近期状态与伤痛风险',
    localOnly: true,
  });
  assert.equal(copilotRes.status, 200);
  assert.equal(copilotRes.data.modelMode, 'local');
  assert.ok(copilotRes.data.fallbackReason);
  assert.ok(copilotRes.data.reply.includes('右膝'));
  assert.equal(copilotRes.data.reply.includes(s1Name), false, 'Copilot reply must stay anonymized');

  console.log('PASS TASK-011/012 Profile, Pain & Security: archive 403/unread filter, structured profile, mobile pain flags + localStorage restore, overview pain alert (>=4), memory & copilot integration');
} finally {
  await browser.close();
}
