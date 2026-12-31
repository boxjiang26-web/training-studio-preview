import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const launcherDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.dirname(launcherDir);
try {
  process.loadEnvFile(path.join(rootDir, '.env'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
const port = Number(process.env.PORT || 4186);
const host = process.env.HOST || '127.0.0.1';
const healthUrl = `http://127.0.0.1:${port}/healthz`;
const dataDir = process.env.DATA_DIR || path.join(rootDir, 'data');
const pidFile = path.join(dataDir, 'server.pid');

async function isHealthy() {
  try {
    const res = await fetch(healthUrl, { signal: AbortSignal.timeout(1200) });
    if (res.ok && res.headers.get('x-bodywork-api') !== '2.5') {
      console.error('此端口仍在运行旧服务。请先停止旧版 Bodywork，再重新启动工作台。');
      process.exit(1);
    }
    return res.ok;
  } catch (error) {
    if (error.name !== 'TimeoutError' && error.cause?.code !== 'ECONNREFUSED') throw error;
    return false;
  }
}

if (await isHealthy()) {
  console.log(`Bodywork is already running at http://127.0.0.1:${port}/`);
  process.exit(0);
}

for (const file of [
  'server/floor.mjs',
  'server/bookings.mjs',
  'server/catalog.json',
  'shared/strength-calc.ts',
  'web-coach/hero-atmosphere.jpg',
  'web-coach/muscle-sculpture-dual.jpg',
]) {
  fs.accessSync(path.join(rootDir, file), fs.constants.R_OK);
}

const appJs = path.join(rootDir, 'web-coach', 'dist', 'app.js');
function needsFrontendBuild() {
  if (!fs.existsSync(appJs)) return true;
  const appMtime = fs.statSync(appJs).mtimeMs;
  function hasNewerSource(directory) {
    return fs.readdirSync(directory, { withFileTypes: true }).some((entry) => {
      const source = path.join(directory, entry.name);
      if (entry.isDirectory()) return entry.name !== 'dist' && hasNewerSource(source);
      return entry.isFile() && /\.(tsx?|css|html|json)$/.test(entry.name)
        && fs.statSync(source).mtimeMs > appMtime;
    });
  }
  return ['web-coach', 'shared', 'server'].some((folder) => hasNewerSource(path.join(rootDir, folder)));
}

if (needsFrontendBuild()) {
  const npmBin = path.join(path.dirname(process.execPath), process.platform === 'win32' ? 'npm.cmd' : 'npm');
  const npmCmd = process.platform === 'win32' ? `"${npmBin}"` : npmBin;
  console.log('Frontend bundle missing or outdated, rebuilding app.js...');
  execFileSync(npmCmd, ['run', 'build'], {
    cwd: rootDir,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
}

fs.mkdirSync(dataDir, { recursive: true });
const outFd = fs.openSync(path.join(rootDir, 'server.log'), 'a');
const errFd = fs.openSync(path.join(rootDir, 'server.err'), 'a');

const child = spawn(process.execPath, [path.join(rootDir, 'server', 'server.mjs')], {
  cwd: rootDir,
  env: { ...process.env, DATA_DIR: dataDir, HOST: host, PORT: String(port) },
  detached: true,
  windowsHide: true,
  stdio: ['ignore', outFd, errFd],
});
child.unref();
fs.closeSync(outFd);
fs.closeSync(errFd);

fs.writeFileSync(pidFile, String(child.pid), 'utf8');

const deadline = Date.now() + 15000;
while (Date.now() < deadline) {
  if (await isHealthy()) {
    console.log(`Bodywork started (PID ${child.pid}) -> http://127.0.0.1:${port}/`);
    process.exit(0);
  }
  await new Promise((resolve) => setTimeout(resolve, 250));
}

console.error('Server started but did not become healthy within 15s. Check server.err.');
process.exit(1);
