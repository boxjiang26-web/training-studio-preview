import { isDeepStrictEqual } from 'node:util';
import { check } from './auth.mjs';
import { decodeJson } from './profile-pain.mjs';
import { normalizeSetLogs } from './strength.mjs';
import { trainingHistoryFor } from './analytics.mjs';
import { createInitialSetLogs, hasFloorOverlay, startedExerciseRows } from '../shared/strength-calc.ts';

// All callers resolve the current plan through the authorized student and day.
export async function readWorkout(db, plan) {
  const row = await db.one('SELECT * FROM workout_progress WHERE plan=?', plan.id);
  if (!row) return null;
  return {
    plan: row.plan,
    rev: row.rev,
    source: row.source,
    setLogs: decodeJson(row.set_logs),
  };
}

export function checkWorkoutRevision(current, rev) {
  check(rev === (current?.rev ?? 0), '另一端已更新训练记录，请刷新后继续', 409);
}

export async function saveWorkout(db, plan, body, source) {
  check(plan && body.plan === plan.id, '计划已更新，请刷新', 409);
  const submitted = await db.one('SELECT id FROM feedback WHERE plan=?', plan.id);
  check(!submitted, '本次训练已提交，请刷新', 409);
  const setLogs = normalizeSetLogs(body.setLogs, decodeJson(plan.items));
  // Subjective ratings stay on the device until the student submits feedback.
  for (const row of setLogs) {
    for (const entry of row) delete entry.rpe;
  }
  const current = await readWorkout(db, plan);
  if (current && isDeepStrictEqual(setLogs, current.setLogs)) return current;
  checkWorkoutRevision(current, body.rev);
  const rev = body.rev + 1;
  const saved = await db.one(
    `INSERT INTO workout_progress(plan, rev, set_logs, source) VALUES(?,?,?,?)
     ON CONFLICT(plan) DO UPDATE SET rev=excluded.rev, set_logs=excluded.set_logs, source=excluded.source
     WHERE workout_progress.rev=? RETURNING rev`,
    plan.id,
    rev,
    JSON.stringify(setLogs),
    source,
    body.rev,
  );
  check(saved, '进度已变化，请刷新', 409);
  return { plan: plan.id, rev, setLogs, source };
}

export async function initialOptions(db, student, day, items) {
  const relativeLoads = items.filter(item => item.loadUnit === '%1RM');
  const { latestE1rms } = await trainingHistoryFor(db, student, day, relativeLoads);
  return { bodyWeightKg: decodeJson(student.profile)?.weightKg, latestE1rms };
}

export async function hasStartedWorkout(db, student, day, targets, setLogs) {
  const items = decodeJson(targets);
  if (hasFloorOverlay(items)) return true;
  const logs = decodeJson(setLogs);
  if (logs.some(row => row.some(entry => entry.done))) return true;
  const options = await initialOptions(db, student, day, items);
  return startedExerciseRows(items, logs, options).some(Boolean);
}

// A new publication must never attach a completed set to another exercise,
// including when the same name appears twice in a session.
export function rebaseWorkout(plan, progress, nextItems, options) {
  const previous = decodeJson(plan.items);
  const rows = normalizeSetLogs(createInitialSetLogs(nextItems, null, null, options), nextItems);
  const started = startedExerciseRows(previous, progress.setLogs, options);
  if (!started.some(Boolean)) return null;
  check(nextItems.length === previous.length, '训练中只能原位替换未开始的动作', 409);
  previous.forEach((item, index) => {
    const next = nextItems[index];
    if (started[index]) {
      const original = item.id ? item : { ...item, id: next.id };
      check(isDeepStrictEqual(original, next), '已记录的动作不能替换或更改，请保留原处方', 409);
      rows[index] = progress.setLogs[index];
    } else {
      check(!previous.some((old, i) => old.id && old.id === next.id && i !== index), '训练中不能调整动作顺序', 409);
    }
  });
  return rows;
}

export async function publishDay(db, student, day, draft, plan) {
  check(!plan || !hasFloorOverlay(decodeJson(plan.items)), '当前训练已包含现场加记或加练组，无法用草稿覆盖发布', 409);
  const items = decodeJson(draft.items);
  check(!plan || (plan.kind === 'scheduled' && draft.rev >= plan.rev), '临场记录已更新，请刷新', 409);
  if (plan?.rev === draft.rev) return;
  const current = plan && await readWorkout(db, plan);
  const options = current && await initialOptions(db, student, day, [...decodeJson(plan.items), ...items]);
  const rows = current && rebaseWorkout(plan, current, items, options);
  await db.insertPlanIfAbsent(student.id, day, draft.rev, JSON.stringify(items));
  if (current) {
    if (rows) {
      const next = await db.one(
        'SELECT id FROM plans WHERE owner=? AND day=? AND rev=?',
        student.id,
        day,
        draft.rev,
      );
      await db.run(
        'INSERT INTO workout_progress(plan, rev, set_logs, source) VALUES(?,1,?,?)',
        next.id,
        JSON.stringify(rows),
        current.source,
      );
    }
    await db.run('DELETE FROM workout_progress WHERE plan=?', plan.id);
  }
}
