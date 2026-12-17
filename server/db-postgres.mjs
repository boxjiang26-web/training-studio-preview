import pg from 'pg';
import { schema, databaseOps } from './schema.mjs';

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

function bindClientOps(queryable) {
  const execute = (sqlText, values = []) => queryable.query(convertPlaceholders(sqlText), values);
  const one = async (sqlText, ...values) => (await execute(sqlText, values)).rows[0];
  const all = async (sqlText, ...values) => (await execute(sqlText, values)).rows;
  const run = async (sqlText, ...values) => {
    const result = await execute(sqlText, values);
    return { changes: result.rowCount };
  };
  return databaseOps(one, all, run);
}

// Keep the original V2 rows in a private schema before changing feedback.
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
      END IF;
    END
    $upgrade$;
    ${schema(true)}
    ALTER TABLE feedback ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'student'
      CHECK(source IN ('student','coach'));
    ALTER TABLE feedback ALTER COLUMN rpe DROP NOT NULL;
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
