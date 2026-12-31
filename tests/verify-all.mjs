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
  'v21-training',
  'm2-coach-ui',
  'm3-miniprogram',
  'v21-focus',
  'm4-canvas-poster',
  'v22-mobile',
  'v23-backend',
  'v24-floor',
  'v25-synthesis-parity',
  'v27-floor',
  'v27-coach-sync',
  'v29-bookings-stats',
  'v210-floor-reopen',
  'v211-mp-theme-focus',
  'v212-web-mp-sync',
];
const dir = fs.mkdtempSync(path.resolve('.tmp-verify-all-'));
try {
  await withServer(dir, async (api, base) => {
    for (const name of suites) {
      const suite = /^[mv]\d+-/.test(name) ? name : 'm1-' + name;
      const { default: verify } = await import('./verify-' + suite + '.mjs');
      await verify(api, base, dir);
      console.log('PASS', name);
    }
  });
} finally {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
