function check(ok, message, status = 400) {
  if (!ok) {
    throw Object.assign(new Error(message), { status });
  }
}

function isValidDate(day) {
  return (
    typeof day === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(day) &&
    new Date(`${day}T00:00:00Z`).toJSON()?.startsWith(day) === true
  );
}

function isScaleScore(value) {
  return Number.isInteger(value) && value >= 1 && value <= 5;
}

export function isLowReadiness(row) {
  if (!row) return false;
  return row.score <= 2.5 || row.sleep <= 1 || row.fatigue <= 1 || row.soreness <= 1;
}

function quickScores(level, reasons = []) {
  const fields = ['sleep', 'fatigue', 'soreness', 'mood'];
  check(['good', 'normal', 'tired'].includes(level), '状态档位无效');
  check(Array.isArray(reasons) && reasons.every(reason => fields.includes(reason)), '状态原因无效');
  const tired = reasons.length ? reasons : ['sleep', 'fatigue', 'soreness'];
  return Object.fromEntries(fields.map(field => {
    const score = level === 'good' ? 5 : level === 'normal' ? 4 : tired.includes(field) ? 2 : 3;
    return [field, score];
  }));
}

export async function handleReadiness({ one, all, run }, url, body, student, isPost, includeHistory = true) {
  const sid = student.id;
  if (!isPost) {
    const day = String(url.searchParams.get('day') || '');
    if (day) check(isValidDate(day), '日期无效');
    const today = day ? await one('SELECT * FROM readiness WHERE student = ? AND day = ?', sid, day) : null;
    if (!includeHistory) return { today: today || null, history: [] };
    const history = await all(
      'SELECT day, sleep, fatigue, soreness, mood, note, score, updated FROM readiness WHERE student = ? ORDER BY day DESC LIMIT 14',
      sid,
    );
    return { today: today || null, history };
  }

  if (body.level !== undefined) {
    body = { ...body, ...quickScores(body.level, body.reasons) };
  }
  const day = String(body.day || '');
  check(isValidDate(day), '日期无效');
  check(
    isScaleScore(body.sleep) &&
      isScaleScore(body.fatigue) &&
      isScaleScore(body.soreness) &&
      isScaleScore(body.mood),
    '各项状态评分须为 1–5 整数',
  );
  const note = body.note == null ? '' : String(body.note).trim();
  check(note.length <= 300, '状态备注最多 300 字');

  const score = Math.round(((body.sleep + body.fatigue + body.soreness + body.mood) / 4) * 10) / 10;
  const updated = new Date().toISOString();

  await run(
    `INSERT INTO readiness(student, day, sleep, fatigue, soreness, mood, note, score, updated)
     VALUES(?,?,?,?,?,?,?,?,?)
     ON CONFLICT(student, day) DO UPDATE SET
       sleep = EXCLUDED.sleep,
       fatigue = EXCLUDED.fatigue,
       soreness = EXCLUDED.soreness,
       mood = EXCLUDED.mood,
       note = EXCLUDED.note,
       score = EXCLUDED.score,
       updated = EXCLUDED.updated`,
    sid,
    day,
    body.sleep,
    body.fatigue,
    body.soreness,
    body.mood,
    note,
    score,
    updated,
  );

  return {
    day,
    sleep: body.sleep,
    fatigue: body.fatigue,
    soreness: body.soreness,
    mood: body.mood,
    note,
    score,
    updated,
    lowAlert: isLowReadiness({ score, sleep: body.sleep, fatigue: body.fatigue, soreness: body.soreness }),
  };
}
