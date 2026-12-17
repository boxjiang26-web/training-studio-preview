import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { schema, databaseOps } from './schema.mjs';

function initializeSchema(db, dataDir) {
  const columns = db.prepare('PRAGMA table_info(feedback)').all();
  const upgrade = columns.length > 0 && !columns.some((field) => field.name === 'source');
  if (upgrade) {
    // VACUUM INTO includes committed WAL data and never overwrites a backup.
    const backups = path.join(dataDir, 'backups');
    fs.mkdirSync(backups, { recursive: true });
    db.prepare('VACUUM INTO ?').run(path.join(backups, `studio-v2-${randomUUID()}.sqlite`));
  }
  db.exec('BEGIN IMMEDIATE');
  if (upgrade) db.exec('ALTER TABLE feedback RENAME TO feedback_v20');
  db.exec(schema(false));
  if (upgrade) {
    const fields = 'id, plan, rpe, note, sets, set_logs, pain_flags, submitted_at';
    db.exec(`INSERT INTO feedback(${fields}) SELECT ${fields} FROM feedback_v20`);
    if (db.prepare('PRAGMA foreign_key_check').get()) throw new Error('升级反馈表时数据关联检查失败');
    db.exec('DROP TABLE feedback_v20');
  }
  db.exec('COMMIT');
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

  const ops = databaseOps(
    (sql, ...args) => db.prepare(sql).get(...args),
    (sql, ...args) => db.prepare(sql).all(...args),
    (sql, ...args) => db.prepare(sql).run(...args)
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
