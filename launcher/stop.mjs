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
const dataDir = process.env.DATA_DIR || path.join(rootDir, 'data');
const pidFile = path.join(dataDir, 'server.pid');

if (!fs.existsSync(pidFile)) {
  console.log('No server.pid found; Training Studio does not appear to be running via launcher.');
  process.exit(0);
}

const raw = fs.readFileSync(pidFile, 'utf8').trim();
const pid = Number(raw);
if (Number.isInteger(pid) && pid > 0) {
  try {
    process.kill(pid);
    console.log(`Stopped Training Studio server (PID ${pid}).`);
  } catch (error) {
    if (error && error.code === 'ESRCH') {
      console.log(`Process ${pid} already stopped.`);
    } else {
      throw error;
    }
  }
}

fs.rmSync(pidFile, { force: true });
