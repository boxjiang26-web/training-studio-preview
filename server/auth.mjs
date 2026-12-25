import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';

// Queue async scrypt operations so peak native libcrypto heap stays bounded (~16 MB) under concurrency.
let scryptQueue = Promise.resolve();
function deriveKey(password, salt, keylen) {
  const run = () => new Promise((resolve, reject) =>
    scrypt(password, salt, keylen, (err, key) => (err ? reject(err) : resolve(key))),
  );
  const task = scryptQueue.then(run, run);
  scryptQueue = task.then(() => undefined, () => undefined);
  return task;
}
const failureWindow = 15 * 60 * 1000;
const failures = new Map();

async function limitFailures(req, identity, attempt) {
  const key = tokenHash(JSON.stringify([req.socket?.remoteAddress, identity]));
  const cutoff = Date.now() - failureWindow;
  const recent = (failures.get(key) ?? []).filter(time => time > cutoff);
  check(recent.length < 20, '尝试过于频繁，请稍后再试', 429);
  try {
    const result = await attempt();
    failures.delete(key);
    return result;
  } catch (error) {
    if (error.status >= 400 && error.status < 500) {
      const times = failures.get(key) ?? [];
      failures.delete(key);
      failures.set(key, [...times.filter(time => time > cutoff), Date.now()].slice(-20));
      // Entries are ordered by last failure. Bound memory even for arbitrary identifiers.
      for (const [id, entries] of failures) {
        if (entries.at(-1) > cutoff && failures.size <= 10000) break;
        failures.delete(id);
      }
    }
    throw error;
  }
}

export const SESSION_COOKIE_NAME = 'studio_session';
const WEEK_MS = 7 * 86400000;
const BIND_CODE_GRACE_MS = 5 * 60 * 1000;
const SESSION_MS = 30 * 86400000;

export function check(condition, message, status = 400) {
  if (!condition) throw Object.assign(new Error(message), { status });
}

export async function hashPassword(password) {
  check(typeof password === 'string' && password.trim(), '密码不能为空');
  const salt = randomBytes(16);
  const key = await deriveKey(password, salt, 64);
  return ['scrypt', salt.toString('hex'), key.toString('hex')].join('$');
}

export async function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || typeof storedHash !== 'string') return false;
  const match = /^scrypt\$([a-f0-9]{32})\$([a-f0-9]{128})$/.exec(storedHash);
  if (!match) return false;
  const key = await deriveKey(password, Buffer.from(match[1], 'hex'), 64);
  return timingSafeEqual(key, Buffer.from(match[2], 'hex'));
}

export async function ensureBootstrapSuperadmin(db) {
  const username = process.env.SUPERADMIN_USER?.trim();
  const password = process.env.SUPERADMIN_PASSWORD;
  if (!username || !password?.trim()) return;
  await db.transaction(true, async tx => {
    const existing = await tx.one('SELECT id, is_superadmin FROM users WHERE username = ?', username);
    if (existing?.is_superadmin) return;
    const updated = await tx.one(
      `INSERT INTO users(username, password_hash, display_name, is_superadmin, created_at)
       VALUES(?,?,?,1,?) ON CONFLICT(username) DO UPDATE
       SET is_superadmin = 1, password_hash = excluded.password_hash
       WHERE users.is_superadmin = 0 RETURNING id`,
      username, await hashPassword(password), username, new Date().toISOString()
    );
    if (updated) await revokeUserSessions(tx, updated.id);
  });
}

export function publicUser(row) {
  return {
    id: row.id,
    username: row.username,
    phone: row.phone,
    displayName: row.display_name,
    avatarUrl: row.avatar_url,
    isSuperadmin: row.is_superadmin === 1
  };
}

export function publicGym(row) {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    logoUrl: row.logo_url,
    slogan: row.slogan,
    defaultWeeklyGoal: row.default_weekly_goal,
    status: row.status
  };
}

function tokenHash(token) {
  return createHash('sha256').update(token).digest('hex');
}

function credentials(req) {
  if (req.mobileToken) return { token: req.mobileToken, channel: 'web_coach' };
  const headers = req.headers;
  if (headers.authorization !== undefined && !headers.authorization.startsWith('Basic ')) {
    const token = /^Bearer ([a-f0-9]{64})$/i.exec(headers.authorization)?.[1];
    return { token, channel: 'mp_student' };
  }
  const cookie = /(?:^|;\s*)studio_session=([^;]+)/.exec(headers.cookie || '');
  const token = headers['x-studio-session'] || cookie?.[1];
  return { token, channel: 'web_coach' };
}

function sessionCookie(req, res, token) {
  const secure = req.socket?.encrypted || req.headers['x-forwarded-proto'] === 'https';
  const age = token ? SESSION_MS / 1000 : 0;
  res.setHeader('Set-Cookie',
    `${SESSION_COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure ? '; Secure' : ''}`
  );
}

export function mobileCoachSession(token) {
  return 'mobile:' + token;
}

async function newSession(tx, userId, channel, gymId, mobile = false) {
  const token = randomBytes(32).toString('hex');
  await tx.run(
    `INSERT INTO sessions(token, user_id, channel, active_gym_id, expires, created_at)
     VALUES(?,?,?,?,?,?)`,
    tokenHash(mobile ? mobileCoachSession(token) : token), userId, channel, gymId, Date.now() + SESSION_MS, new Date().toISOString()
  );
  return token;
}

export async function revokeUserSessions(tx, userId, channel = null, gymId = null) {
  const params = [userId];
  let sql = 'DELETE FROM sessions WHERE user_id = ?';
  if (channel) {
    sql += ' AND channel = ?';
    params.push(channel);
  }
  if (gymId != null) {
    sql += ' AND active_gym_id = ?';
    params.push(gymId);
  }
  await tx.run(sql, ...params);
}

async function memberships(db, userId, channel) {
  if (channel === 'web_coach') {
    const rows = await db.all(
      `SELECT g.*, s.role FROM gym_staff s JOIN gyms g ON g.id = s.gym_id
       WHERE s.user_id = ? AND s.disabled = 0 AND g.status = 'active' ORDER BY g.id`, userId
    );
    return rows.map(row => ({ gymId: row.id, gym: publicGym(row), role: row.role }));
  }
  const rows = await db.all(
    `SELECT g.*, s.id AS student_id, s.name AS student_name, s.weekly_goal,
            s.coach_user_id, u.display_name AS coach_name
     FROM students s JOIN gyms g ON g.id = s.gym_id JOIN users u ON u.id = s.coach_user_id
     WHERE s.user_id = ? AND s.archived = 0 AND g.status = 'active' ORDER BY g.id`, userId
  );
  return rows.map(row => ({
    gymId: row.id,
    gym: publicGym(row),
    studentId: row.student_id,
    name: row.student_name,
    weeklyGoal: row.weekly_goal,
    coachUserId: row.coach_user_id,
    coachName: row.coach_name
  }));
}

export async function resolveSession(db, req) {
  const { token, channel } = credentials(req);
  if (!token || (!req.mobileToken && !/^[a-f0-9]{64}$/.test(token))) return null;
  const row = await db.one(
    `SELECT u.*, s.active_gym_id FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token = ? AND s.channel = ? AND s.expires > ?`, tokenHash(token), channel, Date.now()
  );
  if (!row) return null;
  check(!row.disabled, '账号已停用', 403);
  const user = publicUser(row);
  const isSuperadmin = !req.mobileToken && channel === 'web_coach' && user.isSuperadmin;
  if (req.mobileToken) user.isSuperadmin = false;
  const list = await memberships(db, user.id, channel);
  const member = list.find(item => item.gymId === row.active_gym_id) ?? (isSuperadmin ? null : list[0]);
  const activeGymId = member?.gymId ?? row.active_gym_id;
  let activeGym = member?.gym ?? null;
  if (activeGymId != null && !member) {
    check(isSuperadmin, '场馆已停用或无权访问', 403);
    activeGym = publicGym(await db.one('SELECT * FROM gyms WHERE id = ?', activeGymId));
  }
  check(channel === 'mp_student' || isSuperadmin || member, '没有有效场馆', 403);
  return {
    token, user, channel, activeGymId, activeGym, isSuperadmin,
    mobileCoach: Boolean(req.mobileToken),
    gymRole: member?.role ?? null,
    memberships: list,
    activeMembership: member ?? null
  };
}

async function wechatIdentity(code) {
  check(typeof code === 'string' && code.trim(), '缺少微信登录凭证');
  if (code.startsWith('dev:')) {
    check(process.env.ALLOW_DEV_MP_LOGIN === '1' && code.slice(4).trim(), '开发登录不可用');
    return { openid: 'dev_openid_' + code.slice(4) };
  }
  const { WECHAT_APPID: appid, WECHAT_SECRET: secret } = process.env;
  check(appid && secret, '尚未配置微信登录', 503);
  const query = new URLSearchParams({ appid, secret, js_code: code, grant_type: 'authorization_code' });
  let data;
  try {
    const response = await fetch('https://api.weixin.qq.com/sns/jscode2session?' + query, {
      signal: AbortSignal.timeout(8000)
    });
    if (response.ok) data = await response.json();
  } catch {
    check(false, '微信服务暂不可用', 503);
  }
  check(data && data.errcode !== -1, '微信服务暂不可用', 503);
  check(data.openid && !data.errcode, '微信登录凭证无效');
  return data;
}

async function wechatLogin(tx, body, identity) {
  const name = typeof body.displayName === 'string' ? body.displayName.trim() : '';
  const avatar = typeof body.avatarUrl === 'string' ? body.avatarUrl.trim() : '';
  const row = await tx.one(
    `INSERT INTO users(wechat_openid, wechat_unionid, display_name, avatar_url, created_at)
     VALUES(?,?,?,?,?) ON CONFLICT(wechat_openid) DO UPDATE
     SET wechat_unionid = COALESCE(excluded.wechat_unionid, users.wechat_unionid)
     RETURNING *`,
    identity.openid, identity.unionid ?? null, name || '学员', avatar, new Date().toISOString()
  );
  check(!row.disabled, '账号已停用', 403);
  const list = await memberships(tx, row.id, 'mp_student');
  const activeMembership = list[0] ?? null;
  const token = await newSession(tx, row.id, 'mp_student', activeMembership?.gymId ?? null);
  return { token, user: publicUser(row), memberships: list, activeMembership };
}

async function coachLogin(tx, body, mobile = false) {
  const identifier = typeof body.identifier === 'string' ? body.identifier.trim() : '';
  const rows = await tx.all('SELECT * FROM users WHERE username = ? OR phone = ?', identifier, identifier);
  const row = rows[0];
  check(rows.length === 1 && !row.disabled && await verifyPassword(body.password, row.password_hash),
    '账号或密码错误', 401);
  const list = await memberships(tx, row.id, 'web_coach');
  check(list.length || row.is_superadmin, '没有有效场馆', 401);
  const activeGym = list[0]?.gym ?? null;
  check(!mobile || activeGym, '请使用有场馆权限的教练账号', 403);
  const token = await newSession(tx, row.id, 'web_coach', activeGym?.id ?? null, mobile);
  return {
    token,
    result: {
      ok: true,
      user: { ...publicUser(row), isSuperadmin: !mobile && Boolean(row.is_superadmin) },
      memberships: list,
      activeGym,
      isSuperadmin: !mobile && Boolean(row.is_superadmin),
    }
  };
}

export async function requireActiveCoach(tx, gymId, userId) {
  check(Number.isSafeInteger(userId), '教练编号无效');
  const staff = await tx.one(
    `SELECT s.id FROM gym_staff s JOIN users u ON u.id = s.user_id
     JOIN gyms g ON g.id = s.gym_id WHERE s.gym_id = ? AND s.user_id = ?
     AND s.disabled = 0 AND u.disabled = 0 AND g.status = 'active'`, gymId, userId
  );
  check(staff, '教练不属于本馆或已停用', 403);
}

function checkStaff(session) {
  check(session?.channel === 'web_coach' && session.activeGymId &&
    (session.gymRole || session.isSuperadmin), '需要本馆教职权限', 403);
}

async function invalidateCodes(tx, gymId, studentId, graceMs = 0) {
  if (graceMs > 0) {
    const now = Date.now();
    const graceUntil = now + graceMs;
    await tx.run(
      'DELETE FROM bind_codes WHERE gym_id = ? AND student_id = ? AND used_at IS NULL AND expires_at <= ?',
      gymId, studentId, now
    );
    await tx.run(
      `UPDATE bind_codes SET expires_at = CASE WHEN expires_at > ? THEN ? ELSE expires_at END
       WHERE gym_id = ? AND student_id = ? AND used_at IS NULL AND expires_at > ?`,
      graceUntil, graceUntil, gymId, studentId, now
    );
    return;
  }
  await tx.run(
    'DELETE FROM bind_codes WHERE gym_id = ? AND student_id = ? AND used_at IS NULL',
    gymId, studentId
  );
}

async function lockStudent(tx, session, studentId, graceMs = 0) {
  checkStaff(session);
  check(Number.isSafeInteger(studentId), '学员编号无效');
  const student = await tx.one(
    `UPDATE students SET name = name WHERE gym_id = ? AND id = ? AND archived = 0
     RETURNING id, user_id, coach_user_id`, session.activeGymId, studentId
  );
  check(student, '无法访问该学员', 403);
  await invalidateCodes(tx, session.activeGymId, studentId, graceMs);
  return student;
}

async function issueCode(tx, session, student, coachId) {
  const gymId = session.activeGymId;
  await requireActiveCoach(tx, gymId, coachId);
  const expiresAt = Date.now() + WEEK_MS;
  for (let attempt = 0; attempt < 10; attempt++) {
    const code = String(randomInt(1000000)).padStart(6, '0');
    const inserted = await tx.one(
      `INSERT INTO bind_codes(code, gym_id, student_id, coach_user_id, created_by, expires_at)
       VALUES(?,?,?,?,?,?) ON CONFLICT(code) DO NOTHING RETURNING code`,
      code, gymId, student, coachId, session.user.id, expiresAt
    );
    if (inserted) return { code, student, gymId, expiresAt, mpScene: code };
  }
  check(false, '暂时无法生成绑定码', 503);
}

// These helpers run inside the caller's write transaction.
export async function issueStudentBindCode(tx, session, studentId) {
  const student = await lockStudent(tx, session, studentId, BIND_CODE_GRACE_MS);
  check(student.user_id == null, '学员已绑定', 409);
  return issueCode(tx, session, studentId, student.coach_user_id);
}

export async function issueGymJoinCode(tx, session, coachId = session.user.id) {
  checkStaff(session);
  check(session.isSuperadmin || session.gymRole === 'gym_admin' || coachId === session.user.id,
    '只能为自己生成入馆码', 403);
  return issueCode(tx, session, null, coachId);
}

export async function unbindStudentAccount(tx, session, studentId) {
  const student = await lockStudent(tx, session, studentId);
  if (student.user_id != null) {
    await tx.run('UPDATE students SET user_id = NULL WHERE id = ? AND gym_id = ?',
      studentId, session.activeGymId);
    await revokeUserSessions(tx, student.user_id, 'mp_student', session.activeGymId);
  }
  return { ok: true };
}

async function bind(tx, session, body) {
  check(typeof body.code === 'string' && /^[a-z0-9]{6}$/i.test(body.code), '绑定码格式错误');
  const code = body.code.toUpperCase();
  const userId = session.user.id;
  const row = await tx.one(
    `SELECT b.*, g.default_weekly_goal FROM bind_codes b JOIN gyms g ON g.id = b.gym_id
     WHERE b.code = ? AND b.used_at IS NULL AND b.expires_at > ? AND g.status = 'active'`,
    code, Date.now()
  );
  check(row, '绑定码无效或已过期');
  const gymId = row.gym_id;
  if (row.student_id != null) {
    const claimed = await tx.one(
      `UPDATE students SET user_id = ? WHERE id = ? AND gym_id = ? AND archived = 0
       AND user_id IS NULL RETURNING id`, userId, row.student_id, gymId
    );
    check(claimed, '档案不可认领', 409);
    const now = Date.now();
    const used = await tx.one(
      `UPDATE bind_codes SET used_at = ?, used_by_user_id = ?
       WHERE code = ? AND gym_id = ? AND student_id = ? AND used_at IS NULL
       AND expires_at > ? RETURNING code`, now, userId, code, gymId, row.student_id, now
    );
    check(used, '绑定码失效', 409);
    await invalidateCodes(tx, gymId, row.student_id, 0);
  } else {
    await requireActiveCoach(tx, gymId, row.coach_user_id);
    const name = typeof body.displayName === 'string' ? body.displayName.trim() : '';
    await tx.run(
      `INSERT INTO students(gym_id, coach_user_id, user_id, name, weekly_goal, created_at)
       VALUES(?,?,?,?,?,?) ON CONFLICT DO NOTHING`,
      gymId, row.coach_user_id, userId, name || session.user.displayName,
      row.default_weekly_goal, new Date().toISOString()
    );
  }
  return switchGym(tx, session, gymId);
}

async function switchGym(tx, session, gymId) {
  check(Number.isSafeInteger(gymId), '场馆编号无效');
  const list = await memberships(tx, session.user.id, session.channel);
  const activeMembership = list.find(item => item.gymId === gymId);
  let activeGym = activeMembership?.gym;
  if (!activeGym && session.isSuperadmin) {
    const gym = await tx.one("SELECT * FROM gyms WHERE id = ? AND status = 'active'", gymId);
    if (gym) activeGym = publicGym(gym);
  }
  check(activeGym, '无法切换至该场馆', 403);
  await tx.run('UPDATE sessions SET active_gym_id = ? WHERE token = ?', gymId, tokenHash(session.token));
  return { ok: true, activeGym, memberships: list, activeMembership };
}

async function changePassword(tx, session, body) {
  const userId = session.user.id;
  const row = await tx.one('SELECT password_hash FROM users WHERE id = ?', userId);
  check(await verifyPassword(body.currentPassword, row.password_hash), '当前密码错误', 401);
  const updated = await tx.one(
    'UPDATE users SET password_hash = ? WHERE id = ? AND password_hash = ? RETURNING id',
    await hashPassword(body.newPassword), userId, row.password_hash
  );
  check(updated, '密码已更改，请重新登录', 409);
  await tx.run("DELETE FROM sessions WHERE user_id = ? AND channel = 'web_coach' AND token <> ?",
    userId, tokenHash(session.token));
  return { ok: true };
}

export function rethrowConflict(error, message) {
  if (error.code === '23505' || error.errcode === 2067) check(false, message, 409);
  throw error;
}

export async function handleAuthRoute(db, route, body, isPost, req, res) {
  const web = route.startsWith('/api/auth/coach/');
  const channel = web ? 'web_coach' : 'mp_student';
  if (route === '/api/auth/coach/me' && !isPost) {
    const session = await resolveSession(db, req);
    if (session?.channel !== channel) return { authenticated: false };
    const { user, memberships, activeGym, isSuperadmin } = session;
    return { authenticated: true, user, memberships, activeGym, isSuperadmin };
  }
  check(isPost, '接口不存在', 404);
  if (route === '/api/mp/coach/login' || route === '/api/auth/coach/login') {
    const identifier = typeof body.identifier === 'string' ? body.identifier.trim() : '';
    const { token, result } = await db.transaction(true, tx =>
      limitFailures(req, 'login:' + identifier, () => coachLogin(tx, body, !web))
    );
    if (!web) return { token, ...result };
    sessionCookie(req, res, token);
    return result;
  }
  if (route === '/api/mp/auth/wechat-login') {
    const identity = await wechatIdentity(body.code);
    return db.transaction(true, tx => wechatLogin(tx, body, identity));
  }
  if (route === '/api/auth/coach/logout' || route === '/api/mp/auth/logout') {
    const current = credentials(req);
    if (current.token && current.channel === channel) {
      await db.run('DELETE FROM sessions WHERE token = ? AND channel = ?', tokenHash(current.token), channel);
    }
    if (web) sessionCookie(req, res, '');
    return { ok: true };
  }
  try {
    return await db.transaction(true, async tx => {
      const session = await resolveSession(tx, req);
      check(session?.channel === channel, '请先登录', 401);
      switch (route) {
        case '/api/auth/coach/change-password':
          return changePassword(tx, session, body);
        case '/api/auth/coach/switch-gym':
        case '/api/mp/auth/switch-gym':
          return switchGym(tx, session, body.gymId);
        case '/api/mp/auth/bind':
          return limitFailures(req, 'bind:' + session.user.id, () => bind(tx, session, body));
        default:
          check(false, '接口不存在', 404);
      }
    });
  } catch (error) {
    rethrowConflict(error, '本馆已有绑定档案');
  }
}
