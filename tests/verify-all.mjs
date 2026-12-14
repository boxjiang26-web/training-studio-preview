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
  'm2-coach-ui',
  'm3-miniprogram',
  'm4-canvas-poster',
];
const dir = fs.mkdtempSync(path.resolve('.tmp-verify-all-'));
try {
  await withServer(dir, async (api, base) => {
    for (const name of suites) {
      const suite = /^m\d+-/.test(name) ? name : 'm1-' + name;
      const { default: verify } = await import('./verify-' + suite + '.mjs');
      await verify(api, base, dir);
      console.log('PASS', name);
    }
  });
} finally {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
