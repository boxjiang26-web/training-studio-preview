import fs from 'node:fs';
import path from 'node:path';
import { withServer } from './support.mjs';

const suites = [
  'saas-auth',
  'tenant-isolation',
  'training-invariants',
  'analytics-pr',
  'migration',
  'pg-dockerfile',
];
const dir = fs.mkdtempSync(path.resolve('.tmp-verify-m1-'));
try {
  await withServer(dir, async (api, base) => {
    for (const name of suites) {
      const { default: verify } = await import('./verify-m1-' + name + '.mjs');
      await verify(api, base, dir);
      console.log('PASS', name);
    }
  });
} finally {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
