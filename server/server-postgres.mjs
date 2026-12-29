import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPostgresAdapter } from './db-postgres.mjs';
import { ensureBootstrapSuperadmin } from './auth.mjs';
import { startServer } from './server-core.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
try {
  process.loadEnvFile(path.join(root, '.env'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
const dataDir = process.env.DATA_DIR || path.join(root, 'data');
const db = await createPostgresAdapter(process.env.DATABASE_URL);

await ensureBootstrapSuperadmin(db);
startServer(db, { dataDir });
