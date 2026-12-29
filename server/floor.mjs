import { randomUUID } from 'node:crypto';
import { check } from './auth.mjs';
import { decodeJson } from './profile-pain.mjs';
import { cleanTagList, normalizeSetLogs, normalizePlanItems, roundTo } from './strength.mjs';
import { trainingHistoryFor } from './analytics.mjs';
import { readWorkout, initialOptions, checkReopen, checkPlanInstance, planInfo } from './workout.mjs';
import { aliasMaps } from './aliases.mjs';
import { createInitialSetLogs, startedExerciseRows, inferLoadUnit, inferExerciseUnit, resolveDefaultBodyweightLoad, cleanupBrokenGroups, moveExerciseBlock, LB_TO_KG } from '../shared/strength-calc.ts';

function floorEntry(entry, prefill) {
  check(entry && typeof entry.name === 'string', '请填写动作名称');
  const name = entry.name.trim();
  check(name && name.length <= 60 && !name.includes('\0'), '动作名称须为 1–60 字');
  const { unit = inferExerciseUnit(name), load = null, reps = null } = entry;
  const loadUnit = entry.loadUnit ?? (load != null ? 'kg' : inferLoadUnit(name));
  const note = entry.note ?? entry.cue ?? '';
  check(entry.muscles !== null, '目标肌群格式无效');
  const muscles = cleanTagList(entry.muscles, '目标肌群');
  check(['次', '秒'].includes(unit) && ['kg', 'lb', '自重'].includes(loadUnit), '动作单位无效');
  check(typeof note === 'string' && note.trim().length <= 120 && !note.includes('\0'), '动作备注最多 120 字');
  check((load === null || Number.isFinite(load)) && (reps === null || Number.isInteger(reps)), '实绩数值无效');
  check(entry.sets === undefined || (Number.isInteger(entry.sets) && entry.sets >= 1 && entry.sets <= 30), '每个动作须为 1–30 组');
  const weight = loadUnit === '自重' ? null : load;
  const explicit = weight !== null || reps !== null;
  const logs = entry.setLogs !== undefined ? entry.setLogs : (prefill && !explicit ? null : Array.from({ length: entry.sets ?? 1 }, (_, index) => ({
    done: explicit && index === 0,
    weight: index === 0 ? weight : null,
    unit: loadUnit === 'lb' ? 'lb' : 'kg',
    reps: index === 0 ? reps : null,
  })));
  if (entry.setLogs !== undefined || logs) check(Array.isArray(logs) && logs.length >= 1 && logs.length <= 30, '每个动作须为 1–30 组');
  const item = {
    id: randomUUID(), name, unit, loadUnit, sets: logs?.length ?? entry.sets ?? 3, qty: 0, adHoc: true, cue: note.trim(),
  };
  if (entry.restSec != null) {
    check(Number.isInteger(entry.restSec) && entry.restSec >= 0 && entry.restSec <= 1800, '组间歇无效');
    item.restSec = entry.restSec;
  }
  if (entry.method && entry.method !== 'normal') {
    check(['superset','compound','progression','drop'].includes(entry.method), '训练组类型无效');
    item.method = entry.method;
    if (['superset','compound'].includes(entry.method)) {
      check(typeof entry.groupId === 'string' && entry.groupId.trim() && entry.groupId.length <= 100, '训练组合无效');
      item.groupId = entry.groupId;
    }
  }
  return { item, muscles, logs, count: entry.sets };
}

function convertWeight(weight, from, to, digits = 1) {
  if (weight == null || from === to) return weight;
  return roundTo(from === 'lb' ? weight * LB_TO_KG : weight / LB_TO_KG, digits);
}

async function prefillEntries(db, student, day, additions) {
  if (additions.every(row => row.logs)) return;
  const { exercise: aliases } = await aliasMaps(db, student.gym_id);
  const key = item => JSON.stringify([aliases.get(item.name) ?? item.name, item.unit, (item.loadUnit ?? (item.load != null ? 'kg' : '自重')) === '自重' ? 'bodyweight' : 'weighted']);
  const rows = await db.all(
    `SELECT p.items,f.set_logs FROM plans p JOIN feedback f ON f.plan=p.id
     WHERE p.owner=? AND p.day<? AND f.set_logs IS NOT NULL ORDER BY p.day DESC,p.id DESC`,
    student.id, day,
  );
  const history = new Map();
  for (const row of rows) {
    const items = decodeJson(row.items);
    const logs = decodeJson(row.set_logs);
    for (let index = items.length - 1; index >= 0; index--) {
      const group = key(items[index]);
      if (history.has(group)) continue;
      const measured = logs[index]?.filter(entry => entry.done && (entry.reps > 0 || entry.weight > 0));
      if (measured?.length) history.set(group, measured.slice(0, 30));
    }
  }
  for (const addition of additions) {
    if (addition.logs) continue;
    const { item, count } = addition;
    const previous = history.get(key(item)) ?? [];
    const bodyWeight = resolveDefaultBodyweightLoad(item.name, decodeJson(student.profile)?.weightKg);
    const unit = item.loadUnit === 'lb' ? 'lb' : 'kg';
    item.sets = count ?? (previous.length || 3);
    addition.logs = Array.from({ length: item.sets }, (_, index) => {
      const entry = previous[index] ?? previous.at(-1);
      return {
        done: false, unit,
        weight: entry ? convertWeight(entry.weight, entry.unit, unit) : convertWeight(bodyWeight, 'kg', unit),
        reps: entry?.reps ?? null, prefilled: true,
      };
    });
  }
}

async function registerCustom(db, student, actor, additions, builtinNames) {
  for (const { item: { name }, muscles } of additions) {
    if (builtinNames.has(name)) continue;
    await db.run(
      `INSERT INTO custom_exercises(gym_id, created_by, id, name, category, muscles, equipment, notes, created)
       VALUES(?,?,?,?,'custom',?,'[]','',?) ON CONFLICT(gym_id,name) DO NOTHING`,
      student.gym_id, actor, 'custom-' + randomUUID(), name, JSON.stringify(muscles), new Date().toISOString(),
    );
  }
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
  if (current) return structuredClone(current.setLogs);
  const options = await initialOptions(db, student, day, items);
  return createInitialSetLogs(items, null, null, options);
}

export async function startFrom(db, session, student, day, body, state, builtinNames) {
  check(state.phase === 'empty', '当天已有训练计划', 409);
  check(['last_session','template'].includes(body.mode), '开练来源无效');
  const source = body.mode === 'template'
    ? await db.one('SELECT items FROM training_templates WHERE gym_id=? AND id=?', student.gym_id, body.templateId ?? '')
    : await db.one(
      `SELECT p.items FROM plans p JOIN feedback f ON f.plan=p.id
       WHERE p.owner=? AND p.day<? ORDER BY p.day DESC,p.id DESC LIMIT 1`,
      student.id, day,
    );
  check(source, '来源计划不存在', 404);
  const entries = decodeJson(source.items).map(item => ({
    ...item, load: null, reps: null, setLogs: undefined,
    loadUnit: item.loadUnit === '%1RM' ? 'kg' : item.loadUnit ?? '自重',
  }));
  return recordFloor(db, session, student, day, { ...body, entries, prefill: true }, state, false, builtinNames, 50);
}

export async function recordFloor(db, session, student, day, body, state, append, builtinNames, maxEntries = 30) {
  const { latestPlan: plan, draft, workout: current, reopenMeta } = state;
  if (append) check(plan, '当天没有可加记的计划', 409);
  else check(!plan || plan.kind === 'adhoc', '已有预发计划，请使用临场加记或原计划记录', 409);
  check(body.confirm === undefined || typeof body.confirm === 'boolean', '确认标记无效');
  check(body.prefill === undefined || typeof body.prefill === 'boolean', '预填标记无效');
  checkPlanInstance(plan, body);
  checkReopen(state, body);
  if (reopenMeta) check(body.plan === plan.id && body.rev === plan.rev, '计划已更新，请刷新', 409);
  check(body.plan === undefined || body.plan === (plan?.id ?? null), '计划已更新，请刷新', 409);
  check(body.rev === undefined || body.rev === (plan?.rev ?? 0), '计划版本已变化，请刷新', 409);
  check(body.workoutRev === undefined || body.workoutRev === (current?.rev ?? 0), '进度已变化，请刷新', 409);
  const entries = append && !Array.isArray(body.entries) ? [body.entry ?? body] : body.entries;
  check(Array.isArray(entries) && entries.length >= 1 && entries.length <= maxEntries, '动作数量无效');
  const additions = entries.map(entry => floorEntry(entry, body.prefill === true));
  await prefillEntries(db, student, day, additions);
  const previous = append ? reopenMeta?.items ?? decodeJson(plan.items) : [];
  const assignedGroups = new Map();
  for (const { item } of additions) {
    if (!item.groupId) continue;
    if (!assignedGroups.has(item.groupId)) assignedGroups.set(item.groupId, randomUUID());
    item.groupId = assignedGroups.get(item.groupId);
  }
  const items = [...previous, ...additions.map(row => row.item)];
  check(items.length <= 50, '单日最多 50 个动作');
  const setLogs = append ? await floorLogs(db, student, day, previous, current) : [];
  setLogs.push(...additions.map(row => row.logs));
  await registerCustom(db, student, session.user.id, additions, builtinNames);
  return saveFloorProgress(db, student, day, {
    plan, draft, current, reopenMeta, items: cleanupBrokenGroups(items), setLogs, confirm: !append && body.confirm,
  });
}

async function cancelAdhoc(db, student, day, state) {
  check(state.phase === 'in_progress' && state.latestPlan.kind === 'adhoc', '当前训练不可撤销', 409);
  const feedback = await db.one('SELECT f.id FROM feedback f JOIN plans p ON p.id=f.plan WHERE p.owner=? AND p.day=?', student.id, day);
  check(!feedback, '已完成训练不可撤销', 409);
  const { max_id } = await db.one("SELECT MAX(id) AS max_id FROM plans WHERE owner=? AND day=? AND kind='adhoc'", student.id, day);
  await db.recordDeletedPlanHighWater(max_id);
  await db.run("DELETE FROM workout_progress WHERE plan IN (SELECT id FROM plans WHERE owner=? AND day=? AND kind='adhoc')", student.id, day);
  await db.run("DELETE FROM plans WHERE owner=? AND day=? AND kind='adhoc'", student.id, day);
  return { cancelled: true, plan: null, workout: null, feedback: null };
}

function updateExercise(target, row, body) {
  const unit = body.unit ?? target.unit;
  const loadUnit = body.loadUnit ?? target.loadUnit;
  check(['次','秒'].includes(unit) && ['kg','lb','自重'].includes(loadUnit), '动作单位无效');
  const changedType = unit !== target.unit || (loadUnit === '自重') !== (target.loadUnit === '自重');
  if (changedType) {
    check(typeof body.resetLogs === 'boolean', '请确认是否清空实际记录');
    check(body.resetLogs || !row.some(entry => entry.done || entry.weight != null || entry.reps != null), '请确认清空实际记录', 409);
    if (body.resetLogs) row.splice(0, row.length, ...Array.from({ length: target.sets }, () => ({
      done: false, weight: null, unit: loadUnit === 'lb' ? 'lb' : 'kg', reps: null,
    })));
  } else if (loadUnit !== target.loadUnit) {
    for (const entry of row) {
      entry.weight = convertWeight(entry.weight, entry.unit, loadUnit, loadUnit === 'lb' ? 2 : 1);
      entry.unit = loadUnit;
    }
  }
  target.unit = unit;
  target.loadUnit = loadUnit;
  if (body.cue !== undefined) {
    check(typeof body.cue === 'string' && body.cue.length <= 120, '动作备注最多 120 字');
    target.cue = body.cue;
  }
  if (body.restSec !== undefined) {
    check(body.restSec === null || (Number.isInteger(body.restSec) && body.restSec >= 0 && body.restSec <= 1800), '组间歇无效');
    target.restSec = body.restSec;
  }
}

export async function mutateFloor(db, student, day, body, state, session, builtinNames) {
  const { latestPlan: plan, draft, workout: current, reopenMeta } = state;
  check(plan && Number.isInteger(body.plan) && body.plan === plan.id, '计划已更新，请刷新', 409);
  check(Number.isInteger(body.rev) && body.rev === plan.rev, '计划版本已变化，请刷新', 409);
  checkPlanInstance(plan, body);
  checkReopen(state, body);
  check(Number.isInteger(body.workoutRev) && body.workoutRev === (current?.rev ?? 0), '进度已变化，请刷新', 409);
  const { exerciseIndex, exerciseId, setIndex, op } = body;
  check(['add_set','remove_set','remove_exercise','cancel_adhoc','rename_exercise','update_exercise','move_exercise','set_group'].includes(op), '现场操作无效');
  if (op === 'cancel_adhoc') return cancelAdhoc(db, student, day, state);
  let items = structuredClone(reopenMeta?.items ?? decodeJson(plan.items));
  check(Number.isInteger(exerciseIndex) && items[exerciseIndex], '动作位置无效');
  const target = items[exerciseIndex];
  const requiresId = ['rename_exercise','update_exercise','move_exercise','set_group'].includes(op);
  check((!requiresId && exerciseId === undefined) || exerciseId === target.id, '动作已变化，请刷新', 409);
  let setLogs = await floorLogs(db, student, day, items, current);
  const previousLogs = current ? structuredClone(current.setLogs) : null;
  const row = setLogs[exerciseIndex];
  const originalIndexes = reopenMeta && (reopenMeta.setOrigins[target.id] ??= Array(target.sets).fill(null));
  if (op === 'add_set') {
    check(target.sets < 30, '每个动作最多 30 组');
    if (!target.adHoc && target.plannedSets === undefined) target.plannedSets = target.sets;
    const { weight, unit, reps } = row.at(-1) ?? {
      weight: null, unit: target.loadUnit === 'lb' ? 'lb' : 'kg', reps: target.qty > 0 ? target.qty : null,
    };
    row.push({ done: false, weight, unit, reps, ...(target.adHoc ? { prefilled: true } : {}) });
    if (originalIndexes) originalIndexes.push(null);
    target.sets++;
  } else if (op === 'remove_set') {
    check(Number.isInteger(setIndex) && setIndex >= 0 && setIndex < target.sets, '组位置无效');
    if (target.adHoc) check(target.sets > 1, '动作至少保留 1 组，如需移除请删除该动作');
    else check(target.plannedSets != null && setIndex >= target.plannedSets, '原始处方组不可删除', 409);
    row.splice(setIndex, 1);
    if (previousLogs) previousLogs[exerciseIndex].splice(setIndex, 1);
    if (originalIndexes) originalIndexes.splice(setIndex, 1);
    target.sets--;
    if (!target.adHoc && target.sets === target.plannedSets) delete target.plannedSets;
  } else {
    check(target.adHoc === true, '原始处方动作不可修改', 409);
    if (op === 'remove_exercise') {
      if (plan.kind === 'adhoc' && items.length === 1) {
        check(body.confirmCancel === true, '至少保留 1 个临场动作，请先加记新动作后再删除，或清空当前实绩', 409);
        return cancelAdhoc(db, student, day, state);
      }
      items.splice(exerciseIndex, 1);
      setLogs.splice(exerciseIndex, 1);
    } else if (op === 'rename_exercise' || op === 'update_exercise') {
      if (op === 'rename_exercise') {
        check(typeof body.name === 'string' && body.name.trim().length >= 1 && body.name.trim().length <= 60 && !body.name.includes('\0'), '动作名称须为 1–60 字');
        target.name = body.name.trim();
        await registerCustom(db, student, session.user.id, [{ item: target, muscles: cleanTagList(body.muscles, '目标肌群') }], builtinNames);
      }
      updateExercise(target, row, body);
      if (originalIndexes && body.resetLogs === true) originalIndexes.fill(null);
    } else if (op === 'move_exercise') {
      check(body.delta === 1 || body.delta === -1, '移动方向无效');
      const tailStart = items.findLastIndex(item => !item.adHoc) + 1;
      check(exerciseIndex >= tailStart, '只能调整尾部临场动作', 409);
      const next = moveExerciseBlock(items, exerciseIndex, body.delta);
      check(next.slice(0, tailStart).every((item, i) => item === items[i]), '原始处方动作不可移动', 409);
      setLogs = next.map(item => setLogs[items.indexOf(item)]);
      items = next;
    } else if (op === 'set_group') {
      check(['normal','superset','compound'].includes(body.method), '训练组类型无效');
      const ids = body.exerciseIds ?? [target.id];
      check(Array.isArray(ids) && ids.length && ids.includes(target.id) && new Set(ids).size === ids.length, '动作组合无效');
      const indexes = ids.map(id => items.findIndex(item => item.id === id)).sort((a, b) => a - b);
      check(indexes.every(i => items[i]?.adHoc) && indexes.at(-1) - indexes[0] === indexes.length - 1, '仅可组合相邻临场动作', 409);
      check(body.method === 'normal' || indexes.length >= 2, '组合至少两个动作');
      const groupId = randomUUID();
      for (const i of indexes) {
        items[i].method = body.method;
        if (body.method === 'normal') delete items[i].groupId;
        else items[i].groupId = groupId;
      }
    } else check(false, '现场操作无效');
  }
  items = cleanupBrokenGroups(items).map((item, index) => items[index].adHoc ? item : items[index]);
  return saveFloorProgress(db, student, day, { plan, draft, current, reopenMeta, items, setLogs, previousLogs });
}

export async function replaceFloorExercise(db, student, day, body, plan, draft, items, reopenMeta = null) {
  const { index, name } = body;
  const target = items[index];
  checkPlanInstance(plan, body);
  check(!target.adHoc || reopenMeta, '临场动作请先删除后重新加记', 409);
  check(target.plannedSets == null || reopenMeta, '请先移除该动作的加练组', 409);
  const current = await readWorkout(db, plan);
  check(body.workoutRev === undefined || body.workoutRev === (current?.rev ?? 0), '进度已变化，请刷新', 409);
  const replacement = { ...target, id: randomUUID(), name };
  const options = await initialOptions(db, student, day, [target, replacement]);
  const setLogs = await floorLogs(db, student, day, items, current);
  const [started] = startedExerciseRows([target], [setLogs[index]], options);
  check(reopenMeta || !started, '已记录的动作不能替换或更改，请保留原处方', 409);
  items[index] = replacement;
  setLogs[index] = createInitialSetLogs([replacement], null, null, options)[0];
  const result = await saveFloorProgress(db, student, day, { plan, draft, current, reopenMeta, items, setLogs });
  return { rev: result.plan.rev, ...result };
}

async function saveFloorSnapshot(db, student, day, { plan, draft, current, reopenMeta, items, setLogs: rows, confirm, previousLogs = current?.setLogs }) {
  const previousItems = reopenMeta?.items ?? (plan ? decodeJson(plan.items) : []);
  const previous = previousLogs && items.map(item => previousLogs[previousItems.findIndex(old => old.id === item.id)]);
  const setLogs = normalizeSetLogs(rows, items, previous);
  if (!confirm) for (const row of setLogs) for (const entry of row) delete entry.rpe;
  if (reopenMeta) {
    const nextMeta = { ...reopenMeta, items };
    await db.run('UPDATE workout_progress SET rev=?,set_logs=?,reopen_meta=? WHERE plan=?',
      current.rev + 1, JSON.stringify(setLogs), JSON.stringify(nextMeta), plan.id);
    return { plan: planInfo(plan, items), workout: await readWorkout(db, plan), feedback: null };
  }
  const rev = Math.max(plan?.rev ?? 0, draft?.rev ?? 0) + 1;
  const kind = plan?.kind ?? 'adhoc';
  const id = await db.insertPlan(student.id, day, rev, JSON.stringify(items), kind);
  if (current) await db.run('DELETE FROM workout_progress WHERE plan=?', plan.id);
  const next = planInfo(await db.one('SELECT * FROM plans WHERE id=?', id), items);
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

export function planToTemplateItems(items, logs, includeLoad = false) {
  const hasCompleted = logs?.some(row => row.some(entry => entry.done));
  const converted = [];
  for (const [index, item] of items.entries()) {
    const row = logs?.[index] ?? [];
    if (item.adHoc && hasCompleted && !row.some(entry => entry.done || (!entry.prefilled && (entry.weight != null || entry.reps != null)))) continue;
    const planned = item.adHoc ? item.sets : item.plannedSets ?? item.sets;
    const indexes = Array.from({ length: item.sets }, (_, i) => i)
      .filter(i => {
        const entry = row[i];
        if (item.adHoc && hasCompleted) {
          return entry?.done || (entry && !entry.prefilled && (entry.weight != null || entry.reps != null));
        }
        return i < planned || entry?.done;
      });
    const loadUnit = item.loadUnit === '%1RM' && includeLoad ? 'kg' : item.loadUnit ?? '自重';
    const targets = indexes.map(i => {
      const actual = row[i];
      const prescribed = item.setTargets?.[i];
      const qty = actual?.done && actual.reps > 0 ? actual.reps : prescribed?.qty || item.qty || (item.unit === '秒' ? 30 : 10);
      const load = includeLoad && actual?.done && loadUnit !== '自重'
        ? convertWeight(actual.weight, actual.unit, loadUnit, loadUnit === 'lb' ? 2 : 1) : null;
      return { qty, load, targetRpe: prescribed?.targetRpe ?? item.targetRpe ?? null, ...(prescribed?.warmup ? { warmup: true } : {}) };
    });
    if (!targets.length) continue;
    const { id, adHoc, plannedSets, setTargets, ...base } = item;
    converted.push({
      ...base, loadUnit, sets: targets.length, qty: targets[0].qty, load: null, setTargets: targets,
    });
  }
  const clean = cleanupBrokenGroups(converted);
  return normalizePlanItems(clean, new Set(clean.map(item => item.name)));
}
