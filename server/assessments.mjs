import { checkDay } from './analytics.mjs';
import { check } from './auth.mjs';
import { requireStudent } from './scope.mjs';

function cleanText(input, limit, label) {
  check(typeof input === 'string' && !input.includes('\0') && input.trim().length <= limit,
    `${label}须为不超过 ${limit} 字的文本`);
  return input.trim();
}

function assessmentKey(student, { day, metric, unit = '', condition = '' }) {
  checkDay(day);
  check(typeof metric === 'string' && typeof unit === 'string', '项目和单位须为文本');
  const name = metric.trim();
  const suffix = unit.trim();
  check(name.length > 0 && name.length <= 80 && !name.includes('\0'), '请填写 1–80 个字的测评项目');
  check(suffix.length <= 24 && !suffix.includes('\0'), '测评单位无效或超过 24 个字');
  return [student, name, suffix, cleanText(condition, 40, '测试条件'), day];
}

function checkScore(score) {
  check(Number.isFinite(score) && Math.abs(score) <= 1e12, '请填写有效成绩，绝对值不能超过 10¹²');
}

export async function assessments(db, route, body, url, post, session) {
  if (route === '/api/coach/assessments/history') {
    check(!post, '请使用 GET 查询测评历史', 405);
    const student = Number(url.searchParams.get('student'));
    await requireStudent(db, session, student);
    const rows = await db.all(
      `SELECT day, metric, unit, score, condition, note FROM assessments
       WHERE student = ? ORDER BY metric, unit, condition, day`,
      student,
    );
    return { rows };
  }

  check(post, '该操作仅支持 POST', 405);
  await requireStudent(db, session, body.student);
  const key = assessmentKey(body.student, body);
  const { score, expectedScore, expectedNote } = body;
  const note = body.note === undefined ? undefined : cleanText(body.note, 120, '测评备注');
  const create = route === '/api/coach/assessments/create';
  const update = route === '/api/coach/assessments/update';
  if (create || update) {
    checkScore(score);
  }

  if (create) {
    const inserted = await db.one(
      `INSERT INTO assessments(student, metric, unit, condition, day, score, note)
       VALUES(?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(student, metric, unit, condition, day) DO NOTHING
       RETURNING student`,
      ...key,
      score,
      note ?? '',
    );
    if (inserted) {
      return { created: true, score };
    }
  }

  const where = 'student = ? AND metric = ? AND unit = ? AND condition = ? AND day = ?';
  const current = await db.one('SELECT score, note FROM assessments WHERE ' + where, ...key);
  if (create) {
    check(current?.score === score && current.note === (note ?? ''), '当天已有不同记录，请在历次测评中修正', 409);
    return { created: false, score };
  }

  check(current, '测评记录不存在', 404);
  if (expectedNote !== undefined) {
    check(current.note === cleanText(expectedNote, 120, '原备注'), '备注已更改，请刷新', 409);
  }
  if (expectedScore !== undefined) {
    checkScore(expectedScore);
    check(current.score === expectedScore, '成绩已更改，请重新打开历次测评', 409);
  }
  if (update) {
    await db.run(
      'UPDATE assessments SET score = ?, note = ? WHERE ' + where,
      score,
      note ?? current.note,
      ...key,
    );
    return { updated: true, score };
  }

  check(route === '/api/coach/assessments/delete', '接口不存在', 404);
  await db.run('DELETE FROM assessments WHERE ' + where, ...key);
  return { deleted: true };
}
