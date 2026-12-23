import { createHash } from 'node:crypto';
import { aliasMaps } from './aliases.mjs';
import { checkDay } from './analytics.mjs';
import { check } from './auth.mjs';
import { decodeJson } from './profile-pain.mjs';
import { requireStudent } from './scope.mjs';

function comparison(points, unit) {
  const first = points[0];
  const last = points.at(-1);
  if (points.length === 1) return `${first.day}：${first.display}（仅 1 次记录）`;
  const delta = Number((last.value - first.value).toPrecision(12));
  const difference = `${delta > 0 ? '+' : ''}${delta} ${unit}`.trim();
  return `${first.day} ${first.display} → ${last.day} ${last.display}（${difference}，共 ${points.length} 次同条件记录）`;
}

async function candidatesFor(db, student, start, end) {
  checkDay(start);
  checkDay(end);
  check(start <= end, '日期区间无效');
  const aliases = await aliasMaps(db, student.gym_id);
  const groups = new Map();
  function add(kind, unit, condition, point) {
    const name = aliases[kind].get(point.rawName) ?? point.rawName;
    const key = JSON.stringify([kind, name, unit, condition]);
    if (!groups.has(key)) groups.set(key, { key, kind, name, unit, condition, points: [] });
    const { points } = groups.get(key);
    // A multi-set exercise contributes one daily best per measured unit.
    if (kind === 'exercise' && points.at(-1)?.day === point.day) {
      if (point.value > points.at(-1).value) points[points.length - 1] = point;
    } else {
      points.push(point);
    }
  }
  const sessions = await db.all(
    `SELECT p.day,p.items,f.set_logs FROM plans p JOIN feedback f ON f.plan=p.id
     WHERE p.owner=? AND p.day BETWEEN ? AND ? AND f.set_logs IS NOT NULL ORDER BY p.day,p.id`,
    student.id, start, end,
  );
  for (const row of sessions) {
    const logs = decodeJson(row.set_logs);
    decodeJson(row.items).forEach((item, index) => {
      for (const set of logs[index] ?? []) {
        if (!set.done) continue;
        const weighted = item.unit === '次' && set.weight > 0;
        const value = weighted ? set.weight : set.reps;
        if (!Number.isFinite(value)) continue;
        const unit = weighted ? set.unit : item.unit;
        const suffix = weighted && set.reps != null ? ` × ${set.reps} 次` : '';
        add('exercise', unit, '', {
          day: row.day, value, display: `${value} ${unit}${suffix}`,
          rawName: item.name, note: item.adHoc ? item.cue ?? '' : '',
        });
      }
    });
  }
  const tests = await db.all(
    `SELECT day,metric,unit,score,condition,note FROM assessments
     WHERE student=? AND day BETWEEN ? AND ? ORDER BY day,metric,unit,condition`,
    student.id, start, end,
  );
  for (const row of tests) {
    add('assessment', row.unit, row.condition, {
      day: row.day, value: row.score, display: `${row.score} ${row.unit}`.trim(), rawName: row.metric, note: row.note,
    });
  }
  return [...groups.values()].map(group => ({
    ...group,
    count: group.points.length,
    comparable: group.points.length >= 2,
    comparisonText: comparison(group.points, group.unit),
  }));
}

function summaryInfo(row) {
  return {
    id: row.id, student: row.student_id, gymId: row.gym_id, createdBy: row.created_by,
    startDay: row.start_day, endDay: row.end_day, recipient: row.recipient,
    items: decodeJson(row.items_json), explanation: row.explanation, nextStep: row.next_step,
    summaryText: row.summary_text, createdAt: row.created_at,
  };
}

function cleanText(text = '') {
  check(typeof text === 'string' && !text.includes('\0') && text.trim().length <= 2000,
    '说明和建议须分别为不超过 2000 字的文本');
  return text.trim();
}

async function createSummary(db, student, userId, input) {
  const { startDay, endDay, recipient, selectedKeys = [] } = input;
  check(['guardian', 'student'].includes(recipient), '请确认摘要接收对象');
  const explanation = cleanText(input.explanation);
  const nextStep = cleanText(input.nextStep);
  check(Array.isArray(selectedKeys) && selectedKeys.every(key => typeof key === 'string'), '请选择有效记录');
  const selected = new Set(selectedKeys);
  check(selected.size || explanation, '请至少选择一项记录或填写说明');
  const candidates = await candidatesFor(db, student, startDay, endDay);
  const items = candidates.filter(item => selected.has(item.key));
  check(items.length === selected.size, '候选记录已变化，请刷新后重新选择', 409);
  const lines = [
    `${student.name}的阶段训练摘要`,
    `${startDay} 至 ${endDay}`,
    ...items.map(item => {
      const condition = item.condition ? `（${item.condition}）` : '';
      const label = item.kind === 'exercise' ? '训练' : '测评';
      return `${label} · ${item.name}${condition}  ${item.comparisonText}`;
    }),
  ];
  if (explanation) lines.push('教练说明\n' + explanation);
  if (nextStep) lines.push('下阶段建议\n' + nextStep);
  const summaryText = lines.join('\n');
  const fields = [
    student.gym_id, student.id, userId, startDay, endDay, recipient,
    JSON.stringify(items), explanation, nextStep, summaryText,
  ];
  const id = createHash('sha256').update(JSON.stringify(fields)).digest('hex');
  await db.run(
    `INSERT INTO stage_summaries(id,gym_id,student_id,created_by,start_day,end_day,recipient,
       items_json,explanation,next_step,summary_text,created_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`,
    id, ...fields, new Date().toISOString(),
  );
  return summaryInfo(await db.one(
    'SELECT * FROM stage_summaries WHERE gym_id=? AND student_id=? AND id=?', student.gym_id, student.id, id,
  ));
}

export async function stageSummary(db, action, input, post, session) {
  check(post === ['create', 'delete'].includes(action), '请求方式无效', 405);
  const gymId = session.activeGymId;
  if (action === 'delete') {
    check(typeof input.id === 'string' && input.id.length > 0, '摘要编号无效');
    const row = await db.one('SELECT student_id FROM stage_summaries WHERE gym_id=? AND id=?', gymId, input.id);
    check(row && (input.student === undefined || row.student_id === input.student), '无法访问该摘要', 403);
    await requireStudent(db, session, row.student_id);
    await db.run('DELETE FROM stage_summaries WHERE gym_id=? AND student_id=? AND id=?',
      gymId, row.student_id, input.id);
    return { deleted: input.id };
  }
  const student = await requireStudent(db, session, post ? input.student : Number(input.student));
  if (action === 'create') return createSummary(db, student, session.user.id, input);
  const rows = await db.all(
    'SELECT * FROM stage_summaries WHERE gym_id=? AND student_id=? ORDER BY created_at DESC,id',
    gymId, student.id,
  );
  const summaries = rows.map(summaryInfo);
  if (action === 'list') return { summaries };
  const profile = decodeJson(student.profile);
  const isMinor = Boolean(profile?.isMinor);
  return {
    student: { id: student.id, name: student.name },
    isMinor,
    defaultRecipient: profile?.reportRecipient || (isMinor ? 'guardian' : 'student'),
    candidates: await candidatesFor(db, student, input.start, input.end),
    summaries,
  };
}
