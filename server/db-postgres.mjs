import pg from 'pg';
import { schema, databaseOps, backfillFeedbackAttributionsSql } from './schema.mjs';

const { Pool } = pg;

export function convertPlaceholders(sqlText) {
  let index = 0;
  return sqlText.replace(/\?/g, () => `$${++index}`);
}

function resolveSslOption(connectionString) {
  if (process.env.PGSSLMODE === 'disable') return false;
  if (connectionString && /(?:@|\/\/)(?:localhost|127\.0\.0\.1)(?::|\/)/i.test(connectionString)) {
    return process.env.PGSSLMODE === 'require' ? { rejectUnauthorized: false } : false;
  }
  return { rejectUnauthorized: false };
}

export function bindClientOps(queryable) {
  const execute = (sqlText, values = []) => queryable.query(convertPlaceholders(sqlText), values);
  const one = async (sqlText, ...values) => (await execute(sqlText, values)).rows[0];
  const all = async (sqlText, ...values) => (await execute(sqlText, values)).rows;
  const run = async (sqlText, ...values) => {
    const result = await execute(sqlText, values);
    return { changes: result.rowCount };
  };
  return databaseOps(one, all, run);
}

// Keep the original application rows in a private schema before changing table constraints.
// The snapshot and DDL commit together, so a failed copy aborts startup.
export function postgresInitialization() {
  return `
    BEGIN ISOLATION LEVEL REPEATABLE READ;
    SET LOCAL lock_timeout = '10s';
    DO $upgrade$
    DECLARE
      original_schema text := current_schema();
      relation_name text;
    BEGIN
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = original_schema AND table_name = 'feedback'
          AND column_name = 'rpe' AND is_nullable = 'NO'
      ) THEN
        CREATE SCHEMA bodywork_backup_v20;
        REVOKE ALL ON SCHEMA bodywork_backup_v20 FROM PUBLIC;
        FOREACH relation_name IN ARRAY ARRAY[
          'gyms', 'users', 'gym_staff', 'students', 'bind_codes', 'sessions',
          'drafts', 'plans', 'feedback', 'readiness', 'assessments',
          'training_teams', 'training_templates', 'custom_exercises',
          'training_cycles', 'cycle_weeks', 'cycle_reports', 'cycle_reviews'
        ] LOOP
          EXECUTE format(
            'CREATE TABLE bodywork_backup_v20.%I AS TABLE %I.%I',
            relation_name, original_schema, relation_name
          );
        END LOOP;
      ELSIF to_regclass('assessments') IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM information_schema.columns WHERE table_schema = original_schema
          AND table_name = 'assessments' AND column_name = 'condition'
      ) THEN
        CREATE SCHEMA bodywork_backup_v23;
        REVOKE ALL ON SCHEMA bodywork_backup_v23 FROM PUBLIC;
        FOR relation_name IN
          SELECT tablename FROM pg_tables WHERE schemaname = original_schema
            AND tablename IN (
              'gyms', 'users', 'gym_staff', 'students', 'student_coaches', 'bind_codes', 'sessions',
              'drafts', 'plans', 'workout_progress', 'feedback', 'readiness', 'assessments',
              'training_teams', 'training_templates', 'custom_exercises', 'cycle_templates',
              'training_cycles', 'cycle_weeks', 'cycle_reports', 'cycle_reviews'
            )
        LOOP
          EXECUTE format(
            'CREATE TABLE bodywork_backup_v23.%I AS TABLE %I.%I',
            relation_name, original_schema, relation_name
          );
        END LOOP;
      END IF;
    END
    $upgrade$;
    ${schema(true)}
    ALTER TABLE feedback ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'student'
      CHECK(source IN ('student','coach'));
    ALTER TABLE feedback ALTER COLUMN rpe DROP NOT NULL;
    ALTER TABLE plans ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'scheduled'
      CHECK(kind IN ('scheduled','adhoc'));
    ALTER TABLE plans ADD COLUMN IF NOT EXISTS instance_id TEXT;
    ALTER TABLE workout_progress ADD COLUMN IF NOT EXISTS reopen_meta JSONB;
    ALTER TABLE feedback ADD COLUMN IF NOT EXISTS coach_note TEXT NOT NULL DEFAULT '';
    ALTER TABLE feedback ADD COLUMN IF NOT EXISTS submit_id TEXT;
    ALTER TABLE assessments ADD COLUMN IF NOT EXISTS condition TEXT NOT NULL DEFAULT '';
    ALTER TABLE assessments ADD COLUMN IF NOT EXISTS note TEXT NOT NULL DEFAULT '';
    DO $$
    DECLARE
      old_key text;
    BEGIN
      SELECT conname INTO old_key FROM pg_constraint
        WHERE conrelid = 'assessments'::regclass AND contype = 'p'
          AND NOT EXISTS (
            SELECT 1 FROM pg_attribute
            WHERE attrelid = conrelid AND attnum = ANY(conkey) AND attname = 'condition'
          );
      IF old_key IS NOT NULL THEN
        EXECUTE format('ALTER TABLE assessments DROP CONSTRAINT %I', old_key);
        ALTER TABLE assessments ADD PRIMARY KEY (student, metric, unit, condition, day);
      END IF;
    END
    $$;
    ${backfillFeedbackAttributionsSql()}
    COMMIT;
  `;
}

export async function createPostgresAdapter(connectionString = process.env.DATABASE_URL) {
  const pool = new Pool({
    connectionString,
    ssl: resolveSslOption(connectionString),
  });

  try {
    await pool.query(postgresInitialization());
  } catch (error) {
    await pool.end();
    throw error;
  }

  const poolOps = bindClientOps(pool);

  async function transaction(isWrite, callback) {
    const client = await pool.connect();
    const txOps = bindClientOps(client);
    try {
      await client.query(
        isWrite ? 'BEGIN ISOLATION LEVEL SERIALIZABLE' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY',
      );
      const result = await callback(txOps);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      if (['40001', '40P01'].includes(error.code)) {
        throw Object.assign(new Error('数据已变化，请刷新重试'), { status: 409 });
      }
      throw error;
    } finally {
      client.release();
    }
  }

  return {
    ...poolOps,
    transaction,
    close: () => pool.end(),
  };
}
