import { check } from './auth.mjs';
import { decodeJson } from './profile-pain.mjs';
import { requireStudent, studentScope } from './scope.mjs';

export async function aliasMaps(db, gymId) {
  const rows = await db.all(
    'SELECT scope,alias_name,canonical_name FROM exercise_aliases WHERE gym_id=?', gymId,
  );
  const maps = { exercise: new Map(), assessment: new Map() };
  for (const row of rows) maps[row.scope].set(row.alias_name, row.canonical_name);
  return maps;
}

export function canonicalItems(items, aliases) {
  return items.map(item => aliases.has(item.name)
    ? { ...item, rawName: item.name, name: aliases.get(item.name) }
    : item);
}

export function canonicalTests(rows, aliases) {
  return rows.map(row => aliases.has(row.metric)
    ? { ...row, rawName: row.metric, metric: aliases.get(row.metric) }
    : row);
}

export function summarizeSets(sets, unit) {
  const first = sets[0];
  const reps = sets.map(entry => entry.reps).join('/');
  if (sets.every(entry => !entry.weight)) return reps + unit;
  if (sets.every(entry => entry.reps != null && entry.weight === first.weight && entry.unit === first.unit)) {
    return first.weight + first.unit + ' × ' + reps + (unit === '秒' ? unit : '');
  }
  return sets.map(entry => {
    const weight = entry.weight ? entry.weight + entry.unit : '';
    return [weight, entry.reps == null ? '' : entry.reps + unit].filter(Boolean).join(' × ');
  }).join(' / ');
}

function cleanName(value, scope) {
  check(typeof value === 'string' && !value.includes('\0'), '名称无效');
  const name = value.trim();
  check(name && name.length <= (scope === 'exercise' ? 60 : 80), '名称为空或过长');
  return name;
}

function aliasInfo(row) {
  return {
    scope: row.scope, aliasName: row.alias_name, canonicalName: row.canonical_name,
    createdAt: row.created_at, createdBy: row.created_by,
  };
}

async function preview(db, session, scope, aliasName, canonicalName, student) {
  const bindings = (await aliasMaps(db, session.activeGymId))[scope];
  const names = new Set([aliasName, canonicalName]);
  for (const [alias, canonical] of bindings) {
    if (canonical === canonicalName) names.add(alias);
  }
  const side = name => ({ name, units: [], latest: null, gymLatest: null });
  const alias = side(aliasName);
  const canonical = side(canonicalName);
  const units = new Set();
  const { where, params } = studentScope(session);
  // Compatibility is gym-wide. Actual scores and logs are visible only within the coach's scope.
  function collect(row, name, unit, result) {
    if (!names.has(name)) return;
    units.add(unit);
    const target = name === aliasName ? alias : canonical;
    if (!target.units.includes(unit)) target.units.push(unit);
    if (!result) return;
    const point = { rawName: name, day: row.day, unit, ...result };
    target.gymLatest ??= point;
    if (student == null || row.student === student) target.latest ??= point;
  }
  if (scope === 'assessment') {
    const placeholders = [...names].map(() => '?').join(',');
    const rows = await db.all(
      `SELECT a.student,a.day,a.metric,a.unit,a.condition,CASE WHEN ${where} THEN a.score END AS score
       FROM assessments a JOIN students s ON s.id=a.student
       WHERE s.gym_id=? AND a.metric IN (${placeholders}) ORDER BY a.day DESC,a.metric,a.condition`,
      ...params, session.activeGymId, ...names,
    );
    for (const row of rows) {
      collect(row, row.metric, row.unit, row.score == null ? null : {
        score: row.score, condition: row.condition, display: [row.score, row.unit].join(' ').trim(),
      });
    }
  } else {
    const rows = await db.all(
      `SELECT p.owner AS student,p.day,p.items,CASE WHEN ${where} THEN f.set_logs END AS set_logs
       FROM plans p JOIN students s ON s.id=p.owner LEFT JOIN feedback f ON f.plan=p.id
       WHERE s.gym_id=? AND (f.plan IS NOT NULL OR
         p.rev=(SELECT MAX(rev) FROM plans WHERE owner=p.owner AND day=p.day))
       ORDER BY p.day DESC,p.id DESC`,
      ...params, session.activeGymId,
    );
    for (const row of rows) {
      const logs = decodeJson(row.set_logs);
      decodeJson(row.items).forEach(({ name, unit }, index) => {
        if (!names.has(name)) return;
        const sets = (logs?.[index] ?? []).filter(set => set.done && (set.reps != null || set.weight > 0));
        collect(row, name, unit, sets.length ? { display: summarizeSets(sets, unit) } : null);
      });
    }
  }
  let reason = '';
  if (aliasName === canonicalName) reason = '别名不能指向自身';
  else if (bindings.has(canonicalName) || [...bindings.values()].includes(aliasName)) reason = '不允许链式别名';
  else if (bindings.has(aliasName) && bindings.get(aliasName) !== canonicalName) reason = '请先解除已有别名';
  else if (units.size > 1) reason = '历史单位不一致，无法绑定';
  return { scope, alias, canonical, compatible: !reason, reason };
}

export async function handleAliases(db, action, input, post, session) {
  const gymId = session.activeGymId;
  check(post === ['set', 'delete'].includes(action), '请求方式无效', 405);
  const student = input.student === undefined ? undefined : Number(input.student);
  if (student !== undefined) await requireStudent(db, session, student);
  if (!action) {
    const rows = await db.all(
      'SELECT * FROM exercise_aliases WHERE gym_id=? ORDER BY scope,canonical_name,alias_name', gymId,
    );
    return { aliases: rows.map(aliasInfo) };
  }
  const { scope } = input;
  check(['exercise', 'assessment'].includes(scope), '别名范围无效');
  const aliasName = cleanName(input.aliasName, scope);
  if (action === 'delete') {
    const deleted = await db.run(
      'DELETE FROM exercise_aliases WHERE gym_id=? AND scope=? AND alias_name=?', gymId, scope, aliasName,
    );
    return { deleted: Boolean(deleted.changes) };
  }
  const canonicalName = cleanName(input.canonicalName, scope);
  const result = await preview(db, session, scope, aliasName, canonicalName, student);
  if (action === 'preview') return result;
  check(result.compatible, result.reason, 409);
  await db.run(
    `INSERT INTO exercise_aliases(gym_id,scope,alias_name,canonical_name,created_by,created_at)
     VALUES(?,?,?,?,?,?) ON CONFLICT(gym_id,scope,alias_name) DO NOTHING`,
    gymId, scope, aliasName, canonicalName, session.user.id, new Date().toISOString(),
  );
  const saved = await db.one(
    'SELECT * FROM exercise_aliases WHERE gym_id=? AND scope=? AND alias_name=?', gymId, scope, aliasName,
  );
  check(saved?.canonical_name === canonicalName, '别名已变更，请刷新', 409);
  return { alias: aliasInfo(saved) };
}
