import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { registerHooks } from 'node:module';

// WeChat resolves extensionless local TypeScript imports at compile time.
export function registerMiniProgramImports() {
  const root = new URL('../miniprogram/', import.meta.url);
  return registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL?.startsWith(root.href) && specifier.startsWith('.') && !path.extname(specifier)) {
        return nextResolve(specifier + '.ts', context);
      }
      return nextResolve(specifier, context);
    },
  });
}

export const password = 'Synthetic!only14';
export const item = { name: '徒手深蹲', sets: 1, qty: 8, unit: '次' };

export async function withServer(dir, work) {
  assert.match(
    path.basename(path.resolve(dir)).startsWith('.tmp-verify-')
      ? path.basename(dir)
      : path.basename(path.dirname(dir)),
    /^\.tmp-verify-/,
  );
  const child = spawn(process.execPath, ['server/server.mjs'], {
    env: {
      ...process.env,
      DATA_DIR: dir,
      HOST: '127.0.0.1',
      PORT: '0',
      SUPERADMIN_USER: 'verify-root',
      SUPERADMIN_PASSWORD: password,
      ALLOW_DEV_MP_LOGIN: '1',
      PREVIEW_PRIVATE: '0',
      RENDER: 'false',
      CORS_ORIGIN: 'https://coach.example',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
    windowsHide: true,
  });
  const exit = once(child, 'exit');
  const lines = createInterface({ input: child.stdout });
  try {
    const [line] = await Promise.race([
      once(lines, 'line', { signal: AbortSignal.timeout(15000) }),
      exit.then(() => {
        throw Error('测试服务启动失败');
      }),
    ]);
    const port = Number(line.split(' ').at(-1));
    assert(port > 0);
    const base = 'http://127.0.0.1:' + port;
    await work(createClient(base), base);
  } finally {
    lines.close();
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exit;
  }
}

export function createClient(base, headers = {}) {
  async function request(route, body, status = 200) {
    const response = await fetch(base + '/api/' + route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    const result = await response.json();
    if (status === null) return response.status;
    assert.equal(response.status, status, route + ' ' + JSON.stringify(result).slice(0, 240));
    return { result, cookie: response.headers.get('set-cookie') };
  }
  const client = async (route, body, status) => (await request(route, body, status)).result;
  client.requestStatus = (route, body) => request(route, body, null);
  client.login = async (identifier, pass = password) => {
    const { cookie, result } = await request('auth/coach/login', { identifier, password: pass });
    assert.match(cookie, /HttpOnly; SameSite=Lax/);
    const coach = createClient(base, { Cookie: cookie.split(';')[0] });
    coach.id = result.user.id;
    coach.token = cookie.split(';')[0].split('=')[1];
    return coach;
  };
  client.mp = async (name) => {
    const { token } = await client('mp/auth/wechat-login', { code: 'dev:' + name, displayName: name });
    const mp = createClient(base, { Authorization: 'Bearer ' + token });
    mp.token = token;
    return mp;
  };
  client.gym = async (slug) => {
    const root = await client.login('verify-root');
    const { gym } = await root('admin/gyms', {
      name: slug,
      slug,
      adminUsername: slug,
      adminDisplayName: slug,
      adminPassword: password,
    });
    const admin = await client.login(slug);
    admin.gymId = gym.id;
    return admin;
  };
  client.staff = async (admin, username, phone) => {
    await admin('gym/staff/create', { username, phone, displayName: username, role: 'coach', password });
    return client.login(username);
  };
  client.bind = async (coach, student, name) => {
    const mp = await client.mp(name);
    const { code } = await coach('coach/student/bind-code', { student });
    await mp('mp/auth/bind', { code });
    return mp;
  };
  client.publish = async (student, day, items = [item]) => {
    const { rev } = await client('draft', { student, day, rev: 0, items });
    await client('publish', { student, day, rev });
    return (await client('day?student=' + student + '&day=' + day)).plan.id;
  };
  return client;
}
