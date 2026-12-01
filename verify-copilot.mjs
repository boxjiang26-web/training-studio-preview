import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchTestBrowser } from './test-browser.mjs';
import { createSqliteAdapter } from './db-sqlite.mjs';
import { executeCopilotTool, runCoachCopilot } from './coach-copilot.mjs';
import { checkExerciseContraindication, collectInjuryRiskAreas } from './profile-pain.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const base = process.env.STUDIO_URL || 'http://127.0.0.1:4186';

// 1. Direct unit tests on all 4 controlled copilot tools (anonymization, draft-only guardrail, memory candidate).
{
  const tmpDir = fs.mkdtempSync(path.join(root, '.tmp-verify-copilot-'));
  const db = createSqliteAdapter(tmpDir);
  try {
    const sid = db.createStudent('李明真名');
    db.upsertDraft(sid, '2026-11-20', 1, JSON.stringify([{ id: 'x1', name: '徒手深蹲', sets: 3, qty: 5, unit: '次', load: 100, loadUnit: 'kg' }]));
    db.insertPlanIfAbsent(sid, '2026-11-20', 1, JSON.stringify([{ id: 'x1', name: '徒手深蹲', sets: 3, qty: 5, unit: '次', load: 100, loadUnit: 'kg' }]));
    const plan = db.one('SELECT id FROM plans WHERE owner = ? AND day = ?', sid, '2026-11-20');
    db.run(
      'INSERT INTO feedback(id, plan, rpe, note, sets, set_logs) VALUES(?,?,?,?,?,?)',
      'fb-1',
      plan.id,
      8,
      '李明真名感觉右膝微酸',
      JSON.stringify([[true, true, true]]),
      JSON.stringify([[
        { done: true, weight: 100, unit: 'kg', reps: 5 },
        { done: true, weight: 100, unit: 'kg', reps: 5 },
        { done: true, weight: 100, unit: 'kg', reps: 5 },
      ]])
    );

    const ctx = { studentId: sid, studentName: '李明真名', defaultDay: '2026-11-26' };

    const summary = await executeCopilotTool(db, 'get_student_summary', { limitSessions: 5 }, ctx);
    assert.equal(summary.data.feedback[0].volumeKg, 1500);
    assert.equal(summary.data.feedback[0].e1rms[0].e1rmKg, 116.7);
    assert.equal(JSON.stringify(summary.data).includes('李明真名'), false, 'Real student name must be anonymized');

    const searched = await executeCopilotTool(db, 'search_exercises', { query: '深蹲', limit: 5 }, ctx);
    assert.ok(searched.data.exercises.length > 0);

    // Guardrail: save_day_draft must NOT overwrite a day that already has student feedback!
    const blocked = await executeCopilotTool(
      db,
      'save_day_draft',
      { day: '2026-11-20', items: [{ name: '平板支撑', sets: 2, qty: 45, unit: '秒' }] },
      ctx
    );
    assert.equal(blocked.data.ok, false);

    // Guardrail: save_day_draft writes ONLY to drafts and NEVER publishes to plans!
    const saved = await executeCopilotTool(
      db,
      'save_day_draft',
      { day: '2026-11-26', items: [{ name: '徒手深蹲', sets: 3, qty: 8, unit: '次', load: 60, loadUnit: 'kg', targetRpe: 7, restSec: 90 }] },
      ctx
    );
    assert.equal(saved.data.ok, true);
    assert.equal(saved.data.published, false);
    assert.ok(db.one('SELECT rev FROM drafts WHERE owner = ? AND day = ?', sid, '2026-11-26'));
    assert.equal(db.one('SELECT id FROM plans WHERE owner = ? AND day = ?', sid, '2026-11-26'), undefined);

    const mem = await executeCopilotTool(
      db,
      'add_memory_candidate',
      { category: '伤病注意', evidence: '2026-11-20 备注右膝微酸', note: '下肢安排控制膝关节负荷' },
      ctx
    );
    assert.equal(mem.data.ok, true);
    assert.equal(mem.data.status, '待审核');

    // Injury-avoidance safety guardrail: profile + painAlerts >= 4 must trigger safetyWarnings on save_day_draft
    // and be strictly avoided in deterministic fallback!
    const kneeSid = db.createStudent('右膝伤病测试员');
    db.run(
      'UPDATE students SET profile = ? WHERE id = ?',
      JSON.stringify({
        gender: '女',
        injuryTags: ['右膝'],
        injuryNotes: '既往右膝髌腱炎，连续跳跃或大负荷深蹲易诱发膝前刺痛',
      }),
      kneeSid
    );
    db.upsertDraft(kneeSid, '2026-11-25', 1, JSON.stringify([{ id: 'k1', name: '徒手深蹲', sets: 3, qty: 10, unit: '次' }]));
    db.insertPlanIfAbsent(kneeSid, '2026-11-25', 1, JSON.stringify([{ id: 'k1', name: '徒手深蹲', sets: 3, qty: 10, unit: '次' }]));
    const kneePlan = db.one('SELECT id FROM plans WHERE owner = ? AND day = ?', kneeSid, '2026-11-25');
    db.run(
      'INSERT INTO feedback(id, plan, rpe, note, sets, pain_flags) VALUES(?,?,?,?,?,?)',
      'fb-knee-1',
      kneePlan.id,
      8,
      '分腿蹲右膝酸痛',
      JSON.stringify([[true, true, true]]),
      JSON.stringify({ areas: ['右膝'], level: 5, note: '落地和屈膝发力时明显刺痛' })
    );

    const kneeCtx = { studentId: kneeSid, studentName: '右膝伤病测试员', defaultDay: '2026-12-01' };
    const riskySave = await executeCopilotTool(
      db,
      'save_day_draft',
      { day: '2026-12-01', items: [{ name: '徒手深蹲', sets: 3, qty: 10, unit: '次' }] },
      kneeCtx
    );
    assert.equal(riskySave.data.ok, true);
    assert.ok(riskySave.data.safetyWarnings.length > 0, 'save_day_draft must flag contraindicated squat for knee injury');

    const fallbackRes = await runCoachCopilot(
      db,
      {
        student: kneeSid,
        day: '2026-12-02',
        message: '查看该学员近期状态与右膝伤痛风险，为明天生成一套避开膝盖高冲击的恢复课草稿',
        localOnly: true,
      },
      0
    );
    assert.equal(fallbackRes.modelMode, 'local');
    assert.ok(fallbackRes.toolTrace.some((t) => t.tool === 'get_student_summary'));
    assert.ok(fallbackRes.toolTrace.some((t) => t.tool === 'search_exercises'));
    assert.ok(fallbackRes.toolTrace.some((t) => t.tool === 'save_day_draft'));
    const fallbackDraft = JSON.parse(db.one('SELECT items FROM drafts WHERE owner = ? AND day = ?', kneeSid, '2026-12-02').items);
    const kneeRisk = collectInjuryRiskAreas({
      profile: { injuryTags: ['右膝'], injuryNotes: '既往右膝髌腱炎' },
      painAlerts: [{ areas: ['右膝'], level: 5 }],
    });
    assert.ok(fallbackDraft.length >= 3, 'Fallback recovery draft should contain exercises');
    for (const item of fallbackDraft) {
      const verdict = checkExerciseContraindication(item, kneeRisk);
      assert.equal(verdict.blocked, false, `Fallback draft must NOT contain contraindicated exercise: ${item.name}`);
    }

    // Live tool-loop resilience: duplicate search_exercises calls hit cache, >4 rounds stays live, never overwritten by fallback!
    const fakeAiConfig = {
      configured: true,
      apiKey: 'mock-key',
      model: 'deepseek-chat',
      chatCompletionsUrl: 'http://mock.deepseek.local/chat/completions',
      disableThinking: false,
    };
    let liveCallIdx = 0;
    let sawDuplicateNotice = false;
    const mockFetch = async (_url, init) => {
      const reqBody = JSON.parse(init.body);
      const allToolMsgs = (reqBody.messages || []).filter((m) => m.role === 'tool');
      if (allToolMsgs.some((m) => String(m.content || '').includes('请勿重复调用'))) {
        sawDuplicateNotice = true;
      }
      const step = liveCallIdx;
      liveCallIdx += 1;
      const makeResp = (message) => ({
        ok: true,
        status: 200,
        json: async () => ({ choices: [{ message }] }),
      });
      if (step === 0) {
        return makeResp({
          role: 'assistant',
          content: '',
          tool_calls: [
            { id: 'c0', type: 'function', function: { name: 'get_student_summary', arguments: '{}' } },
            { id: 'c1', type: 'function', function: { name: 'search_exercises', arguments: JSON.stringify({ query: '拉伸', limit: 6 }) } },
          ],
        });
      }
      if (step === 1) {
        // Simulate DeepSeek repeating identical search_exercises queries in batch.
        return makeResp({
          role: 'assistant',
          content: '',
          tool_calls: [
            { id: 'c2', type: 'function', function: { name: 'search_exercises', arguments: JSON.stringify({ limit: 6, query: '拉伸' }) } },
            { id: 'c3', type: 'function', function: { name: 'search_exercises', arguments: JSON.stringify({ query: '核心', limit: 6 }) } },
          ],
        });
      }
      if (step === 2) {
        return makeResp({
          role: 'assistant',
          content: '',
          tool_calls: [
            { id: 'c4', type: 'function', function: { name: 'search_exercises', arguments: JSON.stringify({ query: '上肢', limit: 6 }) } },
          ],
        });
      }
      if (step === 3) {
        return makeResp({
          role: 'assistant',
          content: '',
          tool_calls: [
            { id: 'c5', type: 'function', function: { name: 'search_exercises', arguments: JSON.stringify({ query: '核心', limit: 6 }) } },
          ],
        });
      }
      if (step === 4) {
        // Round 4 (used to fail at old round<4 cap!): now saves safe live draft.
        return makeResp({
          role: 'assistant',
          content: '',
          tool_calls: [
            {
              id: 'c6',
              type: 'function',
              function: {
                name: 'save_day_draft',
                arguments: JSON.stringify({
                  day: '2026-12-03',
                  items: [
                    { name: '髋部拉伸', sets: 2, qty: 30, unit: '秒', loadUnit: '自重', targetRpe: 6, restSec: 60 },
                    { name: '平板支撑', sets: 2, qty: 30, unit: '秒', loadUnit: '自重', targetRpe: 6, restSec: 60 },
                    { name: '弹力带划船', sets: 3, qty: 12, unit: '次', loadUnit: '自重', targetRpe: 6, restSec: 60 },
                  ],
                }),
              },
            },
          ],
        });
      }
      return makeResp({
        role: 'assistant',
        content: '已结合右膝伤病史生成低冲击恢复课草稿（未发布），请教练审核后手动发布。',
      });
    };

    const liveRes = await runCoachCopilot(
      db,
      {
        student: kneeSid,
        day: '2026-12-03',
        message: '为明天生成一套避开右膝高冲击的恢复课草稿',
        localOnly: false,
      },
      0,
      { fetchImpl: mockFetch, aiConfig: fakeAiConfig }
    );
    assert.equal(liveRes.modelMode, 'live', '5-round live copilot with repeated search calls must stay live');
    assert.equal(sawDuplicateNotice, true, 'Duplicate read-only tool call must receive dedup notice');
    assert.equal(liveRes.draftUpdated?.day, '2026-12-03');
    const searchTraceCount = liveRes.toolTrace.filter((t) => t.tool === 'search_exercises').length;
    assert.equal(searchTraceCount, 3, 'Duplicate search_exercises calls must not bloat toolTrace');
    const liveSavedItems = JSON.parse(db.one('SELECT items FROM drafts WHERE owner = ? AND day = ?', kneeSid, '2026-12-03').items);
    assert.deepEqual(
      liveSavedItems.map((i) => i.name),
      ['髋部拉伸', '平板支撑', '弹力带划船']
    );

    // Final tool-free synthesis turn when all 8 rounds emit tool calls.
    let synthStep = 0;
    let sawToolChoiceNone = false;
    const mockMaxRoundFetch = async (_url, init) => {
      const reqBody = JSON.parse(init.body);
      if (reqBody.tool_choice === 'none') {
        sawToolChoiceNone = true;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{ message: { role: 'assistant', content: '最终无工具收尾回复成功。' } }],
          }),
        };
      }
      const cur = synthStep++;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [
            {
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: `m-${cur}`,
                    type: 'function',
                    function: { name: 'search_exercises', arguments: JSON.stringify({ query: '拉伸', limit: cur + 1 }) },
                  },
                ],
              },
            },
          ],
        }),
      };
    };
    const synthRes = await runCoachCopilot(
      db,
      { student: kneeSid, day: '2026-12-04', message: '检索恢复动作', localOnly: false },
      0,
      { fetchImpl: mockMaxRoundFetch, aiConfig: fakeAiConfig }
    );
    assert.equal(sawToolChoiceNone, true, 'Exhausting tool rounds must issue a final tool_choice=none synthesis call');
    assert.equal(synthRes.modelMode, 'live');
    assert.ok(synthRes.reply.includes('最终无工具收尾回复成功'));

    console.log('PASS copilot unit tests (anonymization, tonnage/1RM, draft-only, injury-safe fallback, dedup/8-round live loop, tool-free synthesis)');
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

// 2. End-to-end UI + API verification on running server.
async function req(route, token, body) {
  const res = await fetch(base + '/api/' + route, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', 'x-studio-session': token },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json() };
}

const coachToken = (await req('trial', '', {})).data.token;
const tag = Date.now().toString(36);
const sid = (await req('students', coachToken, { name: `副驾驶学员-${tag}` })).data.id;
const sToken = (await req('trial', '', { student: sid })).data.token;

// Student cannot call coach copilot (403).
assert.equal((await req('coach/copilot', sToken, { student: sid, day: '2026-12-28', message: '总结', localOnly: true })).status, 403);

const browser = await launchTestBrowser();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(base);
  await page.getByLabel('当前学员', { exact: true }).selectOption(String(sid));
  await page.getByLabel('训练日期').fill('2026-12-28');

  await page.getByRole('button', { name: 'AI 教练副驾驶' }).click();
  const dlg = page.getByRole('dialog', { name: 'AI 教练副驾驶' });
  await dlg.getByLabel('本地工具直出（免外部模型）').check();
  await dlg.getByRole('button', { name: '为当日生成一套低负荷恢复课草稿' }).click();
  await dlg.getByText(/save_day_draft/).waitFor();
  await dlg.getByRole('button', { name: '关闭' }).click();

  // Draft should now be loaded on coach daily editor (un-published!), while student sees no published plan!
  await page.getByRole('heading', { name: '日计划 · 草稿' }).waitFor();
  const studentDay = (await req('day?day=2026-12-28', sToken)).data;
  assert.equal(studentDay.plan, null, 'Copilot draft must remain invisible to student until coach publishes');

  console.log('PASS TASK-010 Copilot: 403 isolation, UI tool trace, draft saved & refreshed in coach desk without auto-publishing');
} finally {
  await browser.close();
}
