import fs from 'node:fs';
import path from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { schema } from './schema.mjs';
import { hashPassword, check } from './auth.mjs';

const relations = {
  drafts: ['owner', 'students'],
  plans: ['owner', 'students'],
  feedback: ['plan', 'plans'],
  readiness: ['student', 'students'],
  assessments: ['student', 'students'],
  training_cycles: ['student', 'students'],
  cycle_weeks: ['cycle', 'training_cycles'],
  cycle_reviews: ['cycle', 'training_cycles'],
  cycle_reports: ['cycle', 'training_cycles'],
};
const tables = [
  'students',
  ...Object.keys(relations),
  'training_teams',
  'training_templates',
  'custom_exercises',
];

function columns(db, table, alias = 'main') {
  return db
    .prepare(`PRAGMA ${alias}.table_info(${table})`)
    .all()
    .map((row) => row.name);
}

function verify(db, expected) {
  check(db.prepare('PRAGMA integrity_check').get().integrity_check === 'ok', '数据库完整性检查失败');
  check(!db.prepare('PRAGMA foreign_key_check').get(), '数据关联检查失败');
  const counts = {};
  for (const table of tables) {
    counts[table] = db.prepare(`SELECT COUNT(*) AS n FROM main.${table}`).get().n;
    if (expected) check(counts[table] === expected[table], table + ' 行数不一致');
  }
  return counts;
}

async function populate(db, snapshot, options) {
  const now = new Date().toISOString();
  db.exec('PRAGMA foreign_keys=ON');
  db.exec(schema());
  db.prepare('ATTACH DATABASE ? AS legacy').run(snapshot);
  db.prepare('INSERT INTO gyms(slug,name,created_at) VALUES(?,?,?)').run(
    options.gymSlug,
    options.gymName,
    now,
  );
  db.prepare('INSERT INTO users(username,password_hash,display_name,created_at) VALUES(?,?,?,?)').run(
    options.adminUser,
    options.adminPass === undefined ? null : await hashPassword(options.adminPass),
    options.adminUser,
    now,
  );
  db.prepare("INSERT INTO gym_staff(gym_id,user_id,role,created_at) VALUES(1,1,'gym_admin',?)").run(now);
  const expected = {};
  for (const table of tables) {
    const fields = columns(db, table, 'legacy');
    expected[table] = 0;
    if (!fields.length) continue;
    const filters = [];
    if (fields.includes('is_simulated')) filters.push('src.is_simulated=0');
    if (relations[table]) {
      const [key, parent] = relations[table];
      filters.push(`src.${key} IN (SELECT id FROM main.${parent})`);
    }
    const where = filters.length ? ' WHERE ' + filters.join(' AND ') : '';
    const source = ` FROM legacy.${table} AS src${where}`;
    expected[table] = db.prepare('SELECT COUNT(*) AS n' + source).get().n;
    const values = new Map();
    for (const key of columns(db, table)) {
      if (['gym_id', 'coach_user_id', 'created_by'].includes(key)) values.set(key, '1');
      else if (key === 'members') {
        values.set(
          key,
          `(SELECT json_group_array(member.value) FROM json_each(src.members) member
          JOIN main.students s ON s.id=member.value)`,
        );
      } else if (key === 'user_id') continue;
      else if (fields.includes(key)) values.set(key, 'src.' + key);
    }
    if (table === 'plans') values.set('kind', "'scheduled'");
    if (table === 'assessments') {
      for (const key of ['condition', 'note']) {
        values.set(key, fields.includes(key) ? `COALESCE(src.${key}, '')` : "''");
      }
    }
    if (table === 'students' && !fields.includes('created_at')) values.set('created_at', "datetime('now')");
    const sql = `INSERT INTO main.${table}(${[...values.keys()].join(',')})
      SELECT ${[...values.values()].join(',')}${source}`;
    db.exec(sql);
  }
  const skippedStudents = db.prepare('SELECT COUNT(*) AS n FROM legacy.students').get().n - expected.students;
  db.exec('DETACH DATABASE legacy');
  return { counts: verify(db, expected), skippedStudents };
}

function verifyExisting(db, target, counts) {
  db.prepare('ATTACH DATABASE ? AS existing').run(target);
  try {
    for (const table of ['gyms', 'users', 'gym_staff', ...tables]) {
      const names = columns(db, table)
        .filter((name) => !['created_at', 'password_hash'].includes(name))
        .join(',');
      for (const [left, right] of [
        ['main', 'existing'],
        ['existing', 'main'],
      ]) {
        const difference = db
          .prepare(
            `SELECT ${names} FROM ${left}.${table} EXCEPT SELECT ${names} FROM ${right}.${table} LIMIT 1`,
          )
          .get();
        check(!difference, '目标已包含其他数据，拒绝覆盖');
      }
    }
  } finally {
    db.exec('DETACH DATABASE existing');
  }
  const current = new DatabaseSync(target, { readOnly: true });
  try {
    verify(current, counts);
  } finally {
    current.close();
  }
}

export async function migrateV1ToV2(options) {
  check(options.source && options.target, '请指定 --source 和 --target');
  const source = fs.realpathSync(options.source);
  const target = path.resolve(options.target);
  const inPlace = fs.existsSync(target) && fs.realpathSync(target) === source;
  const config = {
    gymSlug: options.gymSlug ?? 'default',
    gymName: options.gymName ?? '默认场馆',
    adminUser: options.adminUser ?? 'admin',
    adminPass: options.adminPass ?? process.env.MIGRATION_ADMIN_PASSWORD,
  };
  for (const key of ['gymSlug', 'gymName', 'adminUser']) {
    check(typeof config[key] === 'string' && config[key].trim(), '请填写场馆名称、标识和馆长账号');
    config[key] = config[key].trim();
  }
  const original = new DatabaseSync(source, { readOnly: true });
  const stage = new DatabaseSync(':memory:');
  try {
    const fields = columns(original, 'students');
    check(fields.includes('id') && fields.includes('name'), '源库缺少学员表');
    if (fields.includes('gym_id')) {
      check(inPlace, '源库已经是 V2');
      return { source, target, alreadyMigrated: true, counts: verify(original) };
    }
    const version = original.prepare('PRAGMA data_version').get().data_version;
    const backupDir = path.join(path.dirname(source), 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const backupPath = path.join(backupDir, `studio-v1-${Date.now()}.sqlite`);
    check(!fs.existsSync(backupPath), '备份文件已存在，请重试');
    await backup(original, backupPath);
    const report = await populate(stage, backupPath, config);
    const alreadyMigrated = !inPlace && fs.existsSync(target) && fs.statSync(target).size > 0;
    if (alreadyMigrated) {
      verifyExisting(stage, target, report.counts);
    } else {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (inPlace) {
        check(
          original.prepare('PRAGMA data_version').get().data_version === version,
          '备份后源库有更新，请停服重试',
        );
      }
      // SQLite replaces the destination in one transaction, including WAL-mode databases.
      await backup(stage, target);
      const result = new DatabaseSync(target, { readOnly: true });
      try {
        verify(result, report.counts);
      } finally {
        result.close();
      }
    }
    return {
      source,
      target,
      backupPath,
      alreadyMigrated,
      ...report,
      adminUser: config.adminUser,
      passwordResetRequired: config.adminPass === undefined,
    };
  } finally {
    stage.close();
    original.close();
  }
}

if (import.meta.main) {
  try {
    const names = ['source', 'target', 'gym-name', 'gym-slug', 'admin-user', 'admin-pass'];
    const { values } = parseArgs({
      options: Object.fromEntries(names.map((name) => [name, { type: 'string' }])),
    });
    const report = await migrateV1ToV2({
      source: values.source,
      target: values.target,
      gymName: values['gym-name'],
      gymSlug: values['gym-slug'],
      adminUser: values['admin-user'],
      adminPass: values['admin-pass'],
    });
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    console.error(JSON.stringify({ error: error.message }));
    process.exitCode = 1;
  }
}
