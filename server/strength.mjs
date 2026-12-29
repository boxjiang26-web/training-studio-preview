import { randomUUID } from 'node:crypto';

export { computeSessionMetrics } from '../shared/strength-calc.ts';
export const LOAD_UNITS = ['kg', 'lb', '%1RM', '自重'];
export const SET_LOG_UNITS = ['kg', 'lb'];
export const EXERCISE_CATEGORIES = [
  'lower_strength',
  'upper_strength',
  'power_conditioning',
  'prep_recovery',
  'core',
  'neck_specialty',
  'full_body_strength',
  'custom',
];

function check(ok, message, status = 400) {
  if (!ok) {
    throw Object.assign(new Error(message), { status });
  }
}

function parseJson(value) {
  return typeof value === 'string' ? JSON.parse(value) : value;
}

export function roundTo(value, digits = 1) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function parseOptionalNumber(value) {
  if (value === undefined || value === null || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : NaN;
}

export function cleanTagList(value, label) {
  if (value === undefined || value === null) return [];
  const rawList = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[，,、/]+/) : null;
  check(rawList !== null, `${label}格式无效`);
  check(rawList.every(item => typeof item === 'string' && !item.includes('\0')), `${label}格式无效`);
  const tags = rawList.map(item => item.trim());
  if (Array.isArray(value)) check(tags.every(Boolean), `${label}不能为空`);
  const names = tags.filter(Boolean);
  check(names.length <= 10 && names.every(tag => tag.length <= 24), `${label}最多 10 项，每项不超过 24 字`);
  return [...new Set(names)];
}

function normalizeTarget(raw, unit, previousLoad) {
  check(raw && Number.isInteger(raw.qty) && raw.qty >= 1 && raw.qty <= 3600, '每组次数或秒数须为 1–3600');
  const load = parseOptionalNumber(raw.load);
  const targetRpe = parseOptionalNumber(raw.targetRpe);
  if (load !== null && unit !== '自重') {
    if (unit === '%1RM') check(load >= 1 && load <= 200, '%1RM 负荷须在 1–200 之间');
    else check(load >= 0 && load <= 2000, '负重须在 0–2000 之间');
  }
  check(
    targetRpe === null || (targetRpe >= 1 && targetRpe <= 10 && Number.isInteger(targetRpe * 2)),
    '目标 RPE 须为 1–10 且支持 0.5 步长',
  );
  return {
    qty: raw.qty,
    load: load === null || unit === '自重' ? null : load === previousLoad ? load : roundTo(load, unit === 'kg' ? 1 : 2),
    targetRpe,
  };
}

function normalizeExerciseItem(raw, allowedNames, previous) {
  check(raw && typeof raw === 'object', '请检查动作、组数和训练量');
  check(
    allowedNames.has(raw.name) &&
      Number.isInteger(raw.sets) &&
      raw.sets >= 1 &&
      raw.sets <= 30 &&
      ['次', '秒'].includes(raw.unit),
    '请检查动作、组数和训练量',
  );

  const rawLoad = parseOptionalNumber(raw.load);
  check(!Number.isNaN(rawLoad), '负重数值无效');

  let loadUnit = raw.loadUnit;
  if (loadUnit === undefined || loadUnit === null || loadUnit === '') {
    loadUnit = rawLoad !== null ? 'kg' : '自重';
  }
  check(LOAD_UNITS.includes(loadUnit), '负重单位无效');

  const old = previous?.loadUnit === loadUnit ? previous : null;
  const { load, targetRpe } = normalizeTarget(raw, loadUnit, old?.load);

  const restSec = parseOptionalNumber(raw.restSec);
  check(
    restSec === null || (Number.isInteger(restSec) && restSec >= 0 && restSec <= 1800),
    '组间歇须为 0–1800 秒整数',
  );

  const tempo = raw.tempo == null ? '' : String(raw.tempo).trim();
  check(tempo.length <= 16, '节奏 Tempo 最多 16 字');

  const cue = raw.cue == null ? '' : String(raw.cue).trim();
  check(cue.length <= 120, '动作提示最多 120 字');

  const item = {
    id: randomUUID(),
    name: raw.name,
    sets: raw.sets,
    qty: raw.qty,
    unit: raw.unit,
  };

  if (load !== null || loadUnit !== '自重') {
    item.load = load;
    item.loadUnit = loadUnit;
  }
  if (targetRpe !== null) item.targetRpe = targetRpe;
  if (restSec !== null) item.restSec = restSec;
  if (tempo) item.tempo = tempo;
  if (cue) item.cue = cue;

  if (raw.method != null && raw.method !== 'normal') {
    check(['superset', 'compound', 'progression', 'drop'].includes(raw.method), '训练组类型无效');
    item.method = raw.method;
    if (raw.method === 'superset' || raw.method === 'compound') {
      check(typeof raw.groupId === 'string' && raw.groupId.trim() && raw.groupId.length <= 100, '训练组合无效');
      item.groupId = raw.groupId;
    }
  }
  if (raw.setTargets != null) {
    check(Array.isArray(raw.setTargets) && raw.setTargets.length === item.sets, '逐组目标数量须与组数一致');
    item.setTargets = raw.setTargets.map((target, index) => {
      const normalized = normalizeTarget(target, loadUnit, old?.setTargets?.[index]?.load);
      if (target.load === undefined) normalized.load = load;
      if (target.targetRpe === undefined) normalized.targetRpe = targetRpe;
      check(target.warmup === undefined || typeof target.warmup === 'boolean', '热身组标记无效');
      if (target.warmup) normalized.warmup = true;
      return normalized;
    });
  }
  return item;
}

export function normalizePlanItems(rawItems, allowedNames, previous = []) {
  const ids = new Set(previous.map((item) => item.id).filter(Boolean));
  const items = rawItems.map((raw) => {
    const item = normalizeExerciseItem(raw, allowedNames, ids.has(raw?.id) ? previous.find(old => old.id === raw.id) : undefined);
    if (raw.id && ids.delete(raw.id)) item.id = raw.id;
    return item;
  });
  const groups = new Set();
  for (let index = 0; index < items.length; index++) {
    const { groupId, method } = items[index];
    if (!groupId) continue;
    check(!groups.has(groupId), '同一组合的动作须相邻');
    groups.add(groupId);
    const start = index;
    while (items[index + 1]?.groupId === groupId) {
      index++;
      check(items[index].method === method, '同一组合的训练方式须一致');
    }
    check(index > start, '超级组或复合组至少需要两个动作');
  }
  return items;
}

export function normalizeSetLogs(rawSetLogs, planItems, previous = null) {
  check(Array.isArray(rawSetLogs) && rawSetLogs.length === planItems.length, '逐组执行记录维度无效');

  return rawSetLogs.map((row, itemIndex) => {
    const planItem = planItems[itemIndex];
    check(Array.isArray(row) && row.length === planItem.sets, '逐组执行记录组数无效');

    return row.map((entry, setIndex) => {
      check(entry && typeof entry === 'object' && typeof entry.done === 'boolean', '逐组执行记录格式无效');
      const weight = parseOptionalNumber(entry.weight);
      check(
        weight === null || (!Number.isNaN(weight) && weight >= 0 && weight <= 2000),
        '实际重量须在 0–2000 之间',
      );

      const unit = entry.unit === undefined || entry.unit === null || entry.unit === '' ? 'kg' : entry.unit;
      check(SET_LOG_UNITS.includes(unit), '实际重量单位无效');

      const reps = parseOptionalNumber(entry.reps);
      check(
        reps === null || (Number.isInteger(reps) && reps >= 0 && reps <= 3600),
        '实际次数/时长须为 0–3600 整数',
      );

      const rpe = parseOptionalNumber(entry.rpe);
      check(
        rpe === null || (!Number.isNaN(rpe) && rpe >= 1 && rpe <= 10 && Math.round(rpe * 2) === rpe * 2),
        '单组 RPE 须为 1–10 且支持 0.5 步长',
      );

      const old = previous?.[itemIndex]?.[setIndex];
      const sameWeight = old?.weight === weight && old?.unit === unit;
      check(entry.prefilled === undefined || typeof entry.prefilled === 'boolean', '预填标记无效');
      check(entry.userEdited === undefined || typeof entry.userEdited === 'boolean', '手填标记无效');
      const normalized = {
        done: entry.done,
        weight: weight === null || sameWeight ? weight : roundTo(weight, unit === 'kg' ? 1 : 2),
        unit,
        reps,
      };
      if (rpe !== null) normalized.rpe = rpe;
      if (!entry.userEdited && (entry.prefilled || (old?.prefilled && sameWeight && old.reps === reps))) {
        normalized.prefilled = true;
      }
      if (entry.userEdited) normalized.userEdited = true;
      return normalized;
    });
  });
}

function mapCustomRow(row) {
  return {
    id: row.id,
    gymId: row.gym_id,
    createdBy: row.created_by,
    name: row.name,
    category: row.category,
    muscles: parseJson(row.muscles),
    equipment: parseJson(row.equipment),
    notes: row.notes || '',
    created: row.created,
    custom: true,
  };
}

export async function listCustomExercises(all, gymId) {
  const rows = await all('SELECT * FROM custom_exercises WHERE gym_id = ? ORDER BY created DESC, id', gymId);
  return rows.map(mapCustomRow);
}

async function exerciseReference(all, gymId, name) {
  const matches = items => items.some(item => item.name === name);
  const drafts = await all(
    `SELECT d.items FROM drafts d JOIN students s ON s.id=d.owner
     WHERE s.gym_id=? AND s.archived=0`, gymId,
  );
  if (drafts.some(row => matches(parseJson(row.items)))) return '学员训练草稿';
  const templates = await all('SELECT name,items FROM training_templates WHERE gym_id=?', gymId);
  const template = templates.find(row => matches(parseJson(row.items)));
  if (template) return '训练模板「' + template.name + '」';
  const weeks = await all(
    `SELECT w.days FROM cycle_weeks w JOIN training_cycles c ON c.id=w.cycle
     JOIN students s ON s.id=c.student WHERE s.gym_id=? AND s.archived=0 AND w.published=0`, gymId,
  );
  for (const week of weeks) {
    const content = parseJson(week.days);
    if ((content.days ?? content).some(matches)) return '未发布周期周';
  }
  return null;
}

export async function handleCustomExercises({ one, all, run }, route, body, isPost, builtinNames, session) {
  const gymId = session.activeGymId;
  if (route === '/api/coach/exercises' && !isPost) {
    return { exercises: await listCustomExercises(all, gymId) };
  }

  if (route === '/api/coach/exercises' && isPost) {
    const name = String(body.name || '').trim();
    check(name.length > 0 && name.length <= 60, '动作名称须为 1–60 个字');
    check(!builtinNames.has(name), '动作名称已存在于系统动作库中', 409);

    const existing = await one('SELECT id FROM custom_exercises WHERE gym_id = ? AND name = ?', gymId, name);
    check(!existing, '自定义动作名称已存在', 409);

    const category = body.category || 'custom';
    check(EXERCISE_CATEGORIES.includes(category), '训练类别无效');

    const muscles = cleanTagList(body.muscles, '目标肌群');
    const equipment = cleanTagList(body.equipment, '器械');
    const notes = body.notes == null ? '' : String(body.notes).trim();
    check(notes.length <= 300, '动作说明最多 300 字');

    const id = 'custom-' + randomUUID().slice(0, 12);
    const created = new Date().toISOString();
    await run(
      'INSERT INTO custom_exercises(gym_id, created_by, id, name, category, muscles, equipment, notes, created) VALUES(?,?,?,?,?,?,?,?,?)',
      gymId,
      session.user.id,
      id,
      name,
      category,
      JSON.stringify(muscles),
      JSON.stringify(equipment),
      notes,
      created,
    );

    return {
      exercise: {
        gymId,
        createdBy: session.user.id,
        id,
        name,
        category,
        muscles,
        equipment,
        notes,
        created,
        custom: true,
      },
    };
  }

  if (route === '/api/coach/exercises/delete' && isPost) {
    const id = String(body.id || '').trim();
    check(Boolean(id), '请选择要删除的自定义动作');
    if (body.force !== true) {
      const exercise = await one('SELECT name FROM custom_exercises WHERE gym_id=? AND id=?', gymId, id);
      check(exercise, '自定义动作不存在', 404);
      const reference = await exerciseReference(all, gymId, exercise.name);
      check(!reference, reference + '仍在使用该动作，请先移除引用或确认强制删除', 409);
    }
    const deleted = await one(
      'DELETE FROM custom_exercises WHERE gym_id = ? AND id = ? RETURNING id',
      gymId,
      id,
    );
    check(Boolean(deleted), '自定义动作不存在', 404);
    return { deleted: deleted.id };
  }

  check(false, '页面不存在', 404);
}
