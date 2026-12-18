import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { cycleReport } from './cycle-reports.mjs';
import { reviewWeeks } from './cycle-review.mjs';
import { normalizePlanItems } from './strength.mjs';

const BUILTIN_NAMES = new Set([
  '徒手深蹲',
  '髋部拉伸',
  '俯卧撑',
  '平板支撑',
  '弹力带划船',
  ...JSON.parse(fs.readFileSync(new URL('./catalog.json', import.meta.url), 'utf8')).map((x) => x.name),
]);

function check(ok, message, status = 400) {
  if (!ok) {
    throw Object.assign(new Error(message), { status });
  }
}

export function shift(day, offsetDays) {
  const date = new Date(day);
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date.toISOString().slice(0, 10);
}

export async function publishedWeeks(all, student) {
  const rows = await all(
    `SELECT c.goal, c.start_day, w.idx
     FROM training_cycles c
     JOIN cycle_weeks w ON w.cycle = c.id
     JOIN students s ON s.id = c.student
     WHERE s.gym_id = ? AND c.student = ? AND w.published = 1
     ORDER BY c.start_day, w.idx`,
    student.gym_id,
    student.id,
  );
  return rows.map((row) => ({
    goal: row.goal,
    week: shift(row.start_day, 7 * row.idx),
    number: row.idx + 1,
  }));
}

function unpack(raw) {
  const value = typeof raw === 'string' ? JSON.parse(raw) : raw;
  return Array.isArray(value) ? { days: value } : value;
}

function roundHalf(value) {
  return Math.round(value * 2) / 2;
}

function scaleExerciseItem(item, percent, scaleTarget) {
  function scale(target) {
    if (scaleTarget === 'qty') {
      const qty = Math.max(1, Math.min(3600, Math.round((target.qty * percent) / 100)));
      return { ...target, qty };
    }
    if (!(target.load > 0) || !item.loadUnit || item.loadUnit === '自重') return target;
    const scaled = roundHalf((target.load * percent) / 100);
    const relative = item.loadUnit === '%1RM';
    const load = Math.max(relative ? 1 : 0.5, Math.min(relative ? 200 : 2000, scaled));
    return { ...target, load };
  }
  const result = scale(item);
  return item.setTargets ? { ...result, setTargets: item.setTargets.map(scale) } : result;
}

function stripId(item) {
  const { id: _ignored, ...rest } = item;
  return rest;
}

export async function cycles({ one, all, run }, action, body, person) {
  const student = person.id;

  if (action === 'templates') {
    const templates = await all(
      'SELECT id, name, goal, weeks FROM cycle_templates WHERE gym_id=? ORDER BY name', person.gym_id,
    );
    return { templates };
  }

  if (action === 'create') {
    const template = body.templateId && await one(
      'SELECT * FROM cycle_templates WHERE gym_id=? AND id=?', person.gym_id, body.templateId,
    );
    check(!body.templateId || template, '周期模板不存在', 404);
    if (template) check(body.weeks === template.weeks, '模板周数不匹配');
    check(typeof body.goal === 'string' && body.goal.trim() && body.goal.length <= 300, '请输入周期目标');
    check(
      /^\d{4}-\d{2}-\d{2}$/.test(body.start) &&
        new Date(body.start).toJSON()?.slice(0, 10) === body.start &&
        new Date(body.start).getUTCDay() === 1,
      '开始日期须为周一',
    );
    check(Number.isInteger(body.weeks) && body.weeks >= 2 && body.weeks <= 52, '周期长度为 2–52 周');
    const id = randomUUID();
    await run(
      'INSERT INTO training_cycles VALUES(?,?,?,?,?)',
      id,
      student,
      body.goal.trim(),
      body.start,
      body.weeks,
    );
    if (template) {
      for (const { idx, days } of JSON.parse(template.content)) {
        await run('INSERT INTO cycle_weeks VALUES(?,?,1,0,?)', id, idx, JSON.stringify({ days }));
      }
    }
    return { id };
  }

  if (action === 'list') {
    return {
      cycles: await all(
        'SELECT * FROM training_cycles WHERE student = ? ORDER BY start_day DESC, id',
        student,
      ),
    };
  }

  const cycle = await one(
    'SELECT * FROM training_cycles WHERE student = ? AND id = ?',
    student,
    body.cycle || '',
  );
  check(Boolean(cycle), '周期不存在', 404);

  if (action === 'save-template') {
    const name = typeof body.name === 'string' && body.name.trim();
    check(name && name.length <= 60, '请输入 1–60 字模板名称');
    const rows = await all('SELECT idx, days FROM cycle_weeks WHERE cycle=? ORDER BY idx', cycle.id);
    const weeks = rows.map(row => ({ idx: row.idx, days: unpack(row.days).days }));
    check(weeks.some(week => week.days.some(day => day.length)), '请先编排至少一个训练日');
    const id = randomUUID();
    await run(
      'INSERT INTO cycle_templates(id,gym_id,name,goal,weeks,content) VALUES(?,?,?,?,?,?)',
      id, person.gym_id, name, cycle.goal, cycle.weeks, JSON.stringify(weeks),
    );
    return { id };
  }

  if (action === 'delete') {
    await run('DELETE FROM cycle_reports WHERE cycle = ?', cycle.id);
    await run('DELETE FROM cycle_reviews WHERE cycle = ?', cycle.id);
    await run('DELETE FROM cycle_weeks WHERE cycle = ?', cycle.id);
    await run('DELETE FROM training_cycles WHERE id = ?', cycle.id);
    return { deleted: cycle.id };
  }

  if (['preview-report', 'send-report'].includes(action)) {
    return cycleReport({ one, all, run }, action, cycle, person, body);
  }

  if (action === 'review') {
    const row = await one('SELECT note, rev FROM cycle_reviews WHERE cycle = ?', cycle.id);
    return {
      weeks: await reviewWeeks(all, cycle, person),
      note: row?.note || '',
      rev: row?.rev || 0,
    };
  }

  if (action === 'confirm-review') {
    check(
      typeof body.note === 'string' && body.note.length <= 1200 && Number.isInteger(body.reviewRev),
      '请检查复盘内容',
    );
    const note = body.note.trim();
    const saved = body.reviewRev
      ? await one(
          'UPDATE cycle_reviews SET note = ?, rev = rev + 1 WHERE cycle = ? AND rev = ? RETURNING note, rev',
          note,
          cycle.id,
          body.reviewRev,
        )
      : await one(
          'INSERT INTO cycle_reviews(cycle, note, rev) VALUES(?,?,1) ON CONFLICT(cycle) DO NOTHING RETURNING note, rev',
          cycle.id,
          note,
        );
    check(Boolean(saved), '结论已更新，请重新打开周期', 409);
    return saved;
  }

  check(Number.isInteger(body.idx) && body.idx >= 0 && body.idx < cycle.weeks, '周次无效');
  const getWeek = (idx) =>
    one('SELECT rev, published, days FROM cycle_weeks WHERE cycle = ? AND idx = ?', cycle.id, idx);
  const row = await getWeek(body.idx);

  if (action === 'load') {
    return row
      ? { ...row, ...unpack(row.days) }
      : { rev: 0, published: 0, days: Array.from({ length: 7 }, () => []) };
  }

  check(!row?.published && body.rev === (row?.rev || 0), '本周已发布或版本已更新，请重新打开', 409);

  if (action === 'copy') {
    const prev = body.idx > 0 && (await getWeek(body.idx - 1));
    check(Boolean(prev), '上一周尚未保存安排');
    check(
      Number.isInteger(body.percent) && body.percent >= 25 && body.percent <= 200,
      '训练量比例为 25–200%',
    );
    const scaleTarget = body.scaleTarget === undefined ? 'qty' : body.scaleTarget;
    check(['qty', 'load'].includes(scaleTarget), '调整目标无效');

    return {
      days: unpack(prev.days).days.map((dayItems) =>
        dayItems.map((item) => scaleExerciseItem(item, body.percent, scaleTarget)),
      ),
    };
  }

  check(['save', 'publish'].includes(action), '操作无效');
  const days = body.days;
  check(
    Array.isArray(days) &&
      days.length === 7 &&
      days.every((items) => Array.isArray(items) && items.length <= 50),
    '请检查每日动作和训练量',
  );

  const customRows = await all('SELECT name FROM custom_exercises WHERE gym_id = ?', person.gym_id);
  const allowedNames = new Set([...BUILTIN_NAMES, ...customRows.map((item) => item.name)]);
  const clean = days.map((dayItems) => normalizePlanItems(dayItems, allowedNames).map(stripId));

  const published = action === 'publish' ? 1 : 0;
  if (published) {
    check(
      clean.some((items) => items.length > 0),
      '请至少编排一个训练日',
    );
  }

  const data = JSON.stringify({ days: clean });
  const saved = row
    ? await one(
        'UPDATE cycle_weeks SET days = ?, rev = rev + 1, published = ? WHERE cycle = ? AND idx = ? AND rev = ? AND published = 0 RETURNING rev',
        data,
        published,
        cycle.id,
        body.idx,
        body.rev,
      )
    : await one(
        'INSERT INTO cycle_weeks VALUES(?,?,1,?,?) ON CONFLICT(cycle, idx) DO NOTHING RETURNING rev',
        cycle.id,
        body.idx,
        published,
        data,
      );
  check(Boolean(saved), '周草稿已变化，请重新打开', 409);

  if (published) {
    for (const [dayOffset, dayItems] of clean.entries()) {
      if (!dayItems.length) continue;
      const date = shift(cycle.start_day, 7 * body.idx + dayOffset);
      const itemsJson = JSON.stringify(dayItems.map((item) => ({ ...item, id: randomUUID() })));
      const draft = await one(
        'INSERT INTO drafts VALUES(?,?,1,?) ON CONFLICT(owner, day) DO NOTHING RETURNING owner',
        student,
        date,
        itemsJson,
      );
      check(
        Boolean(draft) &&
          !(await one('SELECT id FROM plans WHERE owner = ? AND day = ? LIMIT 1', student, date)),
        `${date} 已有计划或草稿，本周未发布`,
        409,
      );
      await run('INSERT INTO plans(owner, day, rev, items) VALUES(?,?,1,?)', student, date, itemsJson);
    }
  }

  return { days: clean, rev: saved.rev, published };
}
