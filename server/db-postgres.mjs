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

export async function createPostgresAdapter(connectionString = process.env.DATABASE_URL) {
  const pool = new Pool({
    connectionString,
    ssl: resolveSslOption(connectionString),
  });

  try {
    await pool.query(schema(true));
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
