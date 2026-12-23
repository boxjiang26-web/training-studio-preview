import { randomUUID } from 'node:crypto';
import { check } from './auth.mjs';
import { decodeJson } from './profile-pain.mjs';
import { normalizeSetLogs } from './strength.mjs';
import { readWorkout, initialOptions } from './workout.mjs';
import { createInitialSetLogs } from '../shared/strength-calc.ts';

function floorEntry(entry, append) {
  check(entry && typeof entry.name === 'string', '请填写动作名称');
  const name = entry.name.trim();
  check(name && name.length <= 60 && !name.includes('\0'), '动作名称须为 1–60 字');
  const { unit = '次', loadUnit = 'kg', load = null, reps = null, note = '' } = entry;
  check(['次', '秒'].includes(unit) && ['kg', 'lb', '自重'].includes(loadUnit), '动作单位无效');
  check(typeof note === 'string' && note.trim().length <= 120 && !note.includes('\0'), '动作备注最多 120 字');
  check((load === null || Number.isFinite(load)) && (reps === null || Number.isInteger(reps)), '实绩数值无效');
  const logs = entry.setLogs === undefined ? [{
    done: !append || load !== null || reps !== null,
    weight: load,
    unit: loadUnit === 'lb' ? 'lb' : 'kg',
    reps,
  }] : entry.setLogs;
  check(Array.isArray(logs) && logs.length >= 1 && logs.length <= 30, '每个动作须为 1–30 组');
  // Zero denotes no prescription. Only setLogs carry measured values.
  const item = {
    id: randomUUID(), name, unit, sets: logs.length, qty: 0, adHoc: true, cue: note.trim(),
  };
  return { item, logs: normalizeSetLogs([logs], [item])[0] };
}

export async function recordFloor(db, session, student, day, body, plan, draft, append, builtinNames) {
  if (append) {
    check(plan, '当天没有可加记的计划', 409);
  } else {
    check(!plan || plan.kind === 'adhoc', '已有预发计划，请使用临场加记或原计划记录', 409);
  }
  check(body.confirm === undefined || typeof body.confirm === 'boolean', '确认标记无效');
  check(body.plan === undefined || body.plan === (plan?.id ?? null), '计划已更新，请刷新', 409);
  check(body.rev === undefined || body.rev === (plan?.rev ?? 0), '计划版本已变化，请刷新', 409);
  const current = plan && await readWorkout(db, plan);
  check(body.workoutRev === undefined || body.workoutRev === (current?.rev ?? 0), '进度已变化，请刷新', 409);
  const entries = append ? [body.entry ?? body] : body.entries;
  check(Array.isArray(entries) && entries.length >= 1 && entries.length <= 30, '请记录 1–30 个动作');
  const additions = entries.map(entry => floorEntry(entry, append));
  const previous = append ? decodeJson(plan.items) : [];
  const items = [...previous, ...additions.map(row => row.item)];
  check(items.length <= 50, '单日最多 50 个动作');
  let setLogs = [];
  if (append) {
    if (current) {
      setLogs = current.setLogs;
    } else {
      const options = await initialOptions(db, student, day, previous);
      setLogs = normalizeSetLogs(createInitialSetLogs(previous, null, null, options), previous);
    }
  }
  setLogs.push(...additions.map(row => row.logs));
  for (const name of new Set(additions.map(row => row.item.name))) {
    if (builtinNames.has(name)) continue;
    await db.run(
      `INSERT INTO custom_exercises(gym_id, created_by, id, name, category, muscles, equipment, notes, created)
       VALUES(?,?,?,?,'custom','[]','[]','',?) ON CONFLICT(gym_id,name) DO NOTHING`,
      student.gym_id, session.user.id, 'custom-' + randomUUID(), name, new Date().toISOString(),
    );
  }
  const rev = Math.max(plan?.rev ?? 0, draft?.rev ?? 0) + 1;
  const kind = plan?.kind ?? 'adhoc';
  const id = await db.insertReturningId(
    'INSERT INTO plans(owner,day,rev,items,kind) VALUES(?,?,?,?,?)',
    student.id, day, rev, JSON.stringify(items), kind,
  );
  if (current) await db.run('DELETE FROM workout_progress WHERE plan=?', plan.id);
  const next = { id, rev, kind, items };
  if (!append && body.confirm) return { plan: next, setLogs };
  const workout = { plan: id, rev: (current?.rev ?? 0) + 1, setLogs, source: 'coach' };
  await db.run(
    'INSERT INTO workout_progress(plan,rev,set_logs,source) VALUES(?,?,?,?)',
    id, workout.rev, JSON.stringify(setLogs), workout.source,
  );
  return { plan: next, workout, feedback: null };
}
