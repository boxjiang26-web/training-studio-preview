import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { migrateV1ToV2 } from '../server/migrate-v1-to-v2.mjs';
import { password, item, withServer } from './support.mjs';

function seed(source) {
  const db = new DatabaseSync(source);
  const items = JSON.stringify([item]);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA wal_autocheckpoint=0;
    CREATE TABLE students(id INTEGER PRIMARY KEY,name TEXT,is_simulated INTEGER,profile TEXT);
    INSERT INTO students VALUES(4,'真实',0,'{"heightCm":182}'),(9,'模拟',1,NULL);
    CREATE TABLE drafts AS SELECT id AS owner,'2026-12-01' AS day,1 AS rev,'${items}' AS items FROM students;
    CREATE TABLE plans AS SELECT owner+10 AS id,* FROM drafts;
    CREATE TABLE feedback AS SELECT 'feedback-'||id AS id,id AS plan,8 AS rpe,'备注' AS note,'[[true]]' AS sets FROM plans;
    CREATE TABLE readiness AS SELECT id AS student,'2026-12-01' AS day,3 AS sleep,4 AS fatigue,4 AS soreness,5 AS mood,4 AS score,'2026-12-01' AS updated FROM students;
    CREATE TABLE assessments AS SELECT id AS student,'2026-12-01' AS day,'跳高' AS metric,'cm' AS unit,140 AS score FROM students;
    CREATE TABLE training_cycles AS SELECT 'cycle-'||id AS id,id AS student,'目标' AS goal,'2026-11-30' AS start_day,2 AS weeks FROM students;
    CREATE TABLE cycle_weeks AS SELECT id AS cycle,0 AS idx,1 AS rev,1 AS published,'[[],[],[],[],[],[],[]]' AS days FROM training_cycles;
    CREATE TABLE cycle_reviews AS SELECT id AS cycle,'复盘' AS note,1 AS rev FROM training_cycles;
    CREATE TABLE cycle_reports AS SELECT id AS cycle,'{}' AS content,'version' AS version FROM training_cycles;
    CREATE TABLE training_teams AS SELECT 'team' AS id,'组' AS name,'[4,9]' AS members;
    CREATE TABLE training_templates AS SELECT 'template' AS id,'模板' AS name,'${items}' AS items;
    CREATE TABLE custom_exercises AS SELECT 'custom' AS id,'动作' AS name,'custom' AS category,'[]' AS muscles,'[]' AS equipment,'' AS notes,'2026' AS created;
    CREATE TABLE messages AS SELECT 1 AS id;
    CREATE TABLE ai_weeks AS SELECT 1 AS id;
    CREATE TABLE training_memory AS SELECT 1 AS id;
  `);
  return db;
}

export default async function verify(api, base, dir) {
  const subdir = path.join(dir, 'migration');
  fs.mkdirSync(subdir);
  const source = path.join(subdir, 'studio.sqlite');
  const db = seed(source);
  const options = { source, target: source, adminUser: 'migrated', adminPass: password, gymName: '迁移馆' };
  let report;
  try {
    assert.ok(fs.statSync(source + '-wal').size > 0);
    report = await migrateV1ToV2(options);
  } finally {
    db.close();
  }
  assert.equal(report.skippedStudents, 1);
  assert.equal(Object.keys(report.counts).length, 13);
  for (const count of Object.values(report.counts)) assert.equal(count, 1);
  assert.match(path.basename(report.backupPath), /^studio-v1-\d+\.sqlite$/);
  const backup = new DatabaseSync(report.backupPath, { readOnly: true });
  try {
    assert.equal(backup.prepare('SELECT COUNT(*) AS n FROM students').get().n, 2);
    assert.equal(backup.prepare('SELECT id FROM messages').get().id, 1);
  } finally {
    backup.close();
  }
  const v2 = new DatabaseSync(source, { readOnly: true });
  try {
    assert.equal(
      v2
        .prepare(
          "SELECT count(*) AS n FROM sqlite_master WHERE name IN ('messages','ai_weeks','training_memory')",
        )
        .get().n,
      0,
    );
    assert.match(v2.prepare('SELECT password_hash FROM users').get().password_hash, /^scrypt\$/);
    assert.equal(v2.prepare('SELECT kind FROM plans').get().kind, 'scheduled');
    const assessment = v2.prepare('SELECT condition,note FROM assessments').get();
    assert.deepEqual([assessment.condition, assessment.note], ['', '']);
  } finally {
    v2.close();
  }
  assert.equal((await migrateV1ToV2(options)).alreadyMigrated, true);
  await withServer(subdir, async (client) => {
    const admin = await client.login('migrated');
    const me = await admin('me');
    assert.equal(me.activeGym.name, '迁移馆');
    assert.equal(me.students[0].profile.heightCm, 182);
    assert.deepEqual((await admin('coach/resources')).teams[0].members, [4]);
    const mp = await client.bind(admin, 4, 'migrated-mp');
    assert.equal((await mp('mp/day?day=2026-12-01')).feedback.note, '备注');
    assert.equal((await mp('mp/cycle-weeks')).length, 1);
    const day = '2026-12-02';
    const plan = await admin.publish(4, day);
    const result = await mp('mp/feedback', { day, plan, note: '迁移后', rpe: 7, sets: [[true]] });
    assert.equal(result.weeklyRing.completedSessions, 2);
  });
  const old = path.join(dir, 'earlier.sqlite');
  const earlier = new DatabaseSync(old);
  earlier.exec(
    "CREATE TABLE students(id INTEGER PRIMARY KEY,name TEXT); INSERT INTO students VALUES(1,'旧版')",
  );
  earlier.close();
  const target = path.join(dir, 'new.sqlite');
  const args = [
    'server/migrate-v1-to-v2.mjs',
    '--source',
    old,
    '--target',
    target,
    '--admin-pass',
    password,
    '--gym-slug',
    'earlier',
  ];
  const cli = JSON.parse(execFileSync(process.execPath, args, { encoding: 'utf8', windowsHide: true }));
  assert.equal(cli.counts.students, 1);
  assert.equal(
    (await migrateV1ToV2({ source: old, target, gymSlug: 'earlier', adminPass: password })).alreadyMigrated,
    true,
  );
  await assert.rejects(migrateV1ToV2({ source: old, target, gymSlug: 'other' }), /拒绝覆盖/);
}
