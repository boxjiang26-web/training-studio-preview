import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { schema, databaseOps, backfillFeedbackAttributionsSql } from './schema.mjs';

function initializeSchema(db, dataDir) {
  const missing = (table, field) => {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all();
    return columns.length > 0 && !columns.some(column => column.name === field);
  };
  const assessments = db.prepare('PRAGMA table_info(assessments)').all();
  const rebuildTests = assessments.length > 0 && (
    !assessments.some(column => column.name === 'condition' && column.pk === 4) ||
    !assessments.some(column => column.name === 'note')
  );
  const rebuildFeedback = missing('feedback', 'source');
  const addKind = missing('plans', 'kind');
  const additions = [
    ['plans', 'instance_id', 'TEXT'],
    ['workout_progress', 'reopen_meta', 'TEXT'],
    ['feedback', 'coach_note', "TEXT NOT NULL DEFAULT ''"],
    ['feedback', 'submit_id', 'TEXT'],
  ].filter(([table, field]) => missing(table, field) && !(table === 'feedback' && rebuildFeedback));
  if (rebuildFeedback || rebuildTests || addKind || additions.length) {
    // VACUUM INTO includes committed WAL data and never overwrites a backup.
    const backups = path.join(dataDir, 'backups');
    fs.mkdirSync(backups, { recursive: true });
    db.prepare('VACUUM INTO ?').run(path.join(backups, `studio-v2-${randomUUID()}.sqlite`));
  }
  if (rebuildFeedback || rebuildTests) {
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec('PRAGMA legacy_alter_table = ON');
  }
  try {
    db.exec('BEGIN IMMEDIATE');
    if (rebuildFeedback) db.exec('ALTER TABLE feedback RENAME TO feedback_v20');
    if (addKind) {
      db.exec(`ALTER TABLE plans ADD COLUMN kind TEXT NOT NULL DEFAULT 'scheduled'
        CHECK(kind IN ('scheduled','adhoc'))`);
    }
    if (rebuildTests) {
      db.exec('ALTER TABLE assessments RENAME TO assessments_v23');
      db.exec('DROP INDEX IF EXISTS assessments_student_day');
    }
    db.exec(schema(false));
    for (const [table, field, type] of additions) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${field} ${type}`);
    }
    if (rebuildTests) {
      const fields = assessments.map(column => column.name)
        .filter(name => ['student', 'day', 'metric', 'unit', 'score', 'condition', 'note'].includes(name))
        .join(',');
      db.exec(`INSERT INTO assessments(${fields}) SELECT ${fields} FROM assessments_v23`);
      db.exec('DROP TABLE assessments_v23');
    }
    if (rebuildFeedback) {
      const fields = 'id, plan, rpe, note, sets, set_logs, pain_flags, submitted_at';
      db.exec(`INSERT INTO feedback(${fields}) SELECT ${fields} FROM feedback_v20`);
      db.exec('DROP TABLE feedback_v20');
    }
    db.exec(backfillFeedbackAttributionsSql());
    if ((rebuildTests || rebuildFeedback || addKind || additions.length) && db.prepare('PRAGMA foreign_key_check').get()) {
      throw new Error('升级后数据关联检查失败');
    }
    db.exec('COMMIT');
  } finally {
    if (rebuildFeedback || rebuildTests) {
      db.exec('PRAGMA legacy_alter_table = OFF');
      db.exec('PRAGMA foreign_keys = ON');
    }
  }
}

export function createSqliteAdapter(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'studio.sqlite'));
  try {
    const columns = db.prepare('PRAGMA table_info(students)').all();
    if (columns.length && !columns.some(column => column.name === 'gym_id')) {
      throw new Error('请先备份并迁移 V1 数据库');
    }
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;
    `);
    initializeSchema(db, dataDir);
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    db.close();
    throw error;
  }

  const planOps = {
    insertPlan(owner, day, rev, items, kind, instanceId) {
      const { user_version: highWater } = db.prepare('PRAGMA user_version').get();
      const { maxId } = db.prepare('SELECT COALESCE(MAX(id),0) AS maxId FROM plans').get();
      const id = Math.max(highWater, maxId) + 1;
      db.prepare('INSERT INTO plans(id,owner,day,rev,items,kind,instance_id) VALUES(?,?,?,?,?,?,?)')
        .run(id, owner, day, rev, items, kind, instanceId);
      return id;
    },
    recordDeletedPlanHighWater(maxId) {
      const { user_version: highWater } = db.prepare('PRAGMA user_version').get();
      db.exec(`PRAGMA user_version = ${Math.max(highWater, maxId)}`);
    },
  };
  const ops = databaseOps(
    (sql, ...args) => db.prepare(sql).get(...args),
    (sql, ...args) => db.prepare(sql).all(...args),
    (sql, ...args) => db.prepare(sql).run(...args),
    planOps,
  );

  // Queue standalone queries too, so they cannot join another request's transaction.
  let tail = Promise.resolve();
  function enqueue(work) {
    const task = tail.then(work);
    tail = task.then(() => undefined, () => undefined);
    return task;
  }

  function transaction(isWrite, callback) {
    return enqueue(async () => {
      db.exec(isWrite ? 'BEGIN IMMEDIATE' : 'BEGIN');
      try {
        const result = await callback(ops);
        db.exec('COMMIT');
        return result;
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK');
        throw error;
      }
    });
  }

  const queued = Object.fromEntries(
    Object.entries(ops).map(([name, operation]) => [
      name, (...args) => enqueue(() => operation(...args))
    ])
  );
  return { ...queued, transaction, close: () => db.close() };
}
