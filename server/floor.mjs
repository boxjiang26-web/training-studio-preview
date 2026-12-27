import { randomUUID } from 'node:crypto';
import { check } from './auth.mjs';
import { decodeJson } from './profile-pain.mjs';
import { cleanTagList, normalizeSetLogs } from './strength.mjs';
import { trainingHistoryFor } from './analytics.mjs';
import { readWorkout, initialOptions } from './workout.mjs';
import { createInitialSetLogs, startedExerciseRows } from '../shared/strength-calc.ts';

function floorEntry(entry, append) {
  check(entry && typeof entry.name === 'string', '请填写动作名称');
  const name = entry.name.trim();
  check(name && name.length <= 60 && !name.includes('\0'), '动作名称须为 1–60 字');
  const { unit = '次', loadUnit = 'kg', load = null, reps = null, note = '' } = entry;
  check(entry.muscles !== null, '目标肌群格式无效');
  const muscles = cleanTagList(entry.muscles, '目标肌群');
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
    id: randomUUID(), name, unit, loadUnit, sets: logs.length, qty: 0, adHoc: true, cue: note.trim(),
  };
  return { item, muscles, logs };
}

export function extractPrescriptionItems(items, fallbackLogs) {
  const scheduled = items.filter(item => !item.adHoc);
  if (scheduled.length) {
    return scheduled.map(({ plannedSets, ...item }) => ({
      ...item,
      sets: plannedSets ?? item.sets,
    }));
  }
  return items.map(({ name, unit, sets, loadUnit, cue }, index) => {
    const measured = fallbackLogs?.[index]?.find(entry =>
      entry.done && Number.isInteger(entry.reps) && entry.reps > 0 && entry.reps <= 3600
    );
    return { name, unit, sets, loadUnit, cue, qty: measured?.reps ?? 10 };
  });
}

async function floorLogs(db, student, day, items, current) {
  if (current) return current.setLogs;
  const options = await initialOptions(db, student, day, items);
  return createInitialSetLogs(items, null, null, options);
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
  const entries = append && !Array.isArray(body.entries) ? [body.entry ?? body] : body.entries;
  check(Array.isArray(entries) && entries.length >= 1 && entries.length <= 30, '请记录 1–30 个动作');
  const additions = entries.map(entry => floorEntry(entry, append));
  const previous = append ? decodeJson(plan.items) : [];
  const items = [...previous, ...additions.map(row => row.item)];
  check(items.length <= 50, '单日最多 50 个动作');
  const setLogs = append ? await floorLogs(db, student, day, previous, current) : [];
  setLogs.push(...additions.map(row => row.logs));
  const inserted = new Set();
  for (const { item: { name }, muscles } of additions) {
    if (builtinNames.has(name) || inserted.has(name)) continue;
    inserted.add(name);
    await db.run(
      `INSERT INTO custom_exercises(gym_id, created_by, id, name, category, muscles, equipment, notes, created)
       VALUES(?,?,?,?,'custom',?,'[]','',?) ON CONFLICT(gym_id,name) DO NOTHING`,
      student.gym_id, session.user.id, 'custom-' + randomUUID(), name, JSON.stringify(muscles), new Date().toISOString(),
    );
  }
  return saveFloorProgress(db, student, day, {
    plan, draft, current, items, setLogs, confirm: !append && body.confirm,
  });
}

export async function mutateFloor(db, student, day, body, plan, draft) {
  check(plan && Number.isInteger(body.plan) && body.plan === plan.id, '计划已更新，请刷新', 409);
  check(Number.isInteger(body.rev) && body.rev === plan.rev, '计划版本已变化，请刷新', 409);
  const current = await readWorkout(db, plan);
  check(Number.isInteger(body.workoutRev) && body.workoutRev === (current?.rev ?? 0), '进度已变化，请刷新', 409);
  const { exerciseIndex, exerciseId, setIndex, op } = body;
  const items = decodeJson(plan.items);
  check(Number.isInteger(exerciseIndex) && items[exerciseIndex], '动作位置无效');
  const target = items[exerciseIndex];
  check(exerciseId === undefined || exerciseId === target.id, '动作已变化，请刷新', 409);
  const setLogs = await floorLogs(db, student, day, items, current);
  const row = setLogs[exerciseIndex];
  if (op === 'add_set') {
    check(target.sets < 30, '每个动作最多 30 组');
    if (!target.adHoc && target.plannedSets === undefined) target.plannedSets = target.sets;
    const { weight, unit, reps } = row.at(-1) ?? {
      weight: null,
      unit: target.loadUnit === 'lb' ? 'lb' : 'kg',
      reps: target.qty > 0 ? target.qty : null,
    };
    row.push({ done: false, weight, unit, reps });
    target.sets++;
  } else if (op === 'remove_set') {
    check(Number.isInteger(setIndex) && setIndex >= 0 && setIndex < target.sets, '组位置无效');
    if (target.adHoc) {
      check(target.sets > 1, '动作至少保留 1 组，如需移除请删除该动作');
    } else {
      check(target.plannedSets != null && setIndex >= target.plannedSets, '原始处方组不可删除', 409);
    }
    row.splice(setIndex, 1);
    target.sets--;
    if (!target.adHoc && target.sets === target.plannedSets) delete target.plannedSets;
  } else if (op === 'remove_exercise') {
    check(target.adHoc === true, '原始处方动作不可删除', 409);
    check(plan.kind !== 'adhoc' || items.length > 1,
      '至少保留 1 个临场动作，请先加记新动作后再删除，或清空当前实绩', 409);
    items.splice(exerciseIndex, 1);
    setLogs.splice(exerciseIndex, 1);
  } else {
    check(false, '现场操作无效');
  }
  return saveFloorProgress(db, student, day, { plan, draft, current, items, setLogs });
}

export async function replaceFloorExercise(db, student, day, body, plan, draft, items) {
  const { index, name } = body;
  const target = items[index];
  check(!target.adHoc, '临场动作请先删除后重新加记', 409);
  check(target.plannedSets == null, '请先移除该动作的加练组', 409);
  const current = await readWorkout(db, plan);
  check(body.workoutRev === undefined || body.workoutRev === (current?.rev ?? 0), '进度已变化，请刷新', 409);
  const replacement = { ...target, id: randomUUID(), name };
  const options = await initialOptions(db, student, day, [target, replacement]);
  const setLogs = await floorLogs(db, student, day, items, current);
  const [started] = startedExerciseRows([target], [setLogs[index]], options);
  check(!started, '已记录的动作不能替换或更改，请保留原处方', 409);
  items[index] = replacement;
  setLogs[index] = createInitialSetLogs([replacement], null, null, options)[0];
  const result = await saveFloorSnapshot(db, student, day, { plan, draft, current, items, setLogs });
  return { rev: result.plan.rev };
}

async function saveFloorSnapshot(db, student, day, { plan, draft, current, items, setLogs: rows, confirm }) {
  const setLogs = normalizeSetLogs(rows, items);
  const rev = Math.max(plan?.rev ?? 0, draft?.rev ?? 0) + 1;
  const kind = plan?.kind ?? 'adhoc';
  const id = await db.insertReturningId(
    'INSERT INTO plans(owner,day,rev,items,kind) VALUES(?,?,?,?,?)',
    student.id, day, rev, JSON.stringify(items), kind,
  );
  if (current) await db.run('DELETE FROM workout_progress WHERE plan=?', plan.id);
  const next = { id, rev, kind, items };
  if (confirm) return { plan: next, setLogs };
  const workout = { plan: id, rev: (current?.rev ?? 0) + 1, setLogs, source: 'coach' };
  await db.run(
    'INSERT INTO workout_progress(plan,rev,set_logs,source) VALUES(?,?,?,?)',
    id, workout.rev, JSON.stringify(setLogs), workout.source,
  );
  return { plan: next, workout, feedback: null };
}

async function saveFloorProgress(db, student, day, changes) {
  const result = await saveFloorSnapshot(db, student, day, changes);
  if (changes.confirm) return result;
  const history = await trainingHistoryFor(db, student, day, changes.items);
  return { ...result, ...history };
}
