import {
  check,
  hashPassword,
  publicGym,
  publicUser,
  requireActiveCoach,
  resolveSession,
  rethrowConflict,
  revokeUserSessions,
} from './auth.mjs';
import { requirePrimaryCoach, requireStudent } from './scope.mjs';
import { cancelFutureBookingsForCoach, cancelFutureBookingsForStudent } from './bookings.mjs';

function requiredText(value) {
  check(typeof value === 'string' && value.trim(), '请填写必填字段');
  return value.trim();
}

function settings(body, current = {}) {
  const name = requiredText(body.name ?? current.name);
  const logoUrl = body.logoUrl ?? current.logo_url ?? '';
  const slogan = body.slogan ?? current.slogan ?? '';
  const goal = body.defaultWeeklyGoal ?? current.default_weekly_goal ?? 3;
  check(typeof logoUrl === 'string' && typeof slogan === 'string', '场馆品牌信息无效');
  check(Number.isInteger(goal) && goal >= 1 && goal <= 7, '周目标须为 1 至 7');
  return [name, logoUrl.trim(), slogan.trim(), goal];
}

async function createStaff(tx, gymId, body) {
  const username = requiredText(body.username);
  const rawPhone = typeof body.phone === 'string' ? body.phone.trim() : '';
  const phone = rawPhone || null;
  const displayName = requiredText(body.displayName);
  const role = body.role;
  check(role === 'coach' || role === 'gym_admin', '教职角色无效');
  const conflict = phone
    ? await tx.one(
        'SELECT id FROM users WHERE username IN (?, ?) OR phone IN (?, ?)',
        username, phone, username, phone,
      )
    : await tx.one('SELECT id FROM users WHERE username = ? OR phone = ?', username, username);
  check(!conflict, '账号或手机号已存在', 409);
  const now = new Date().toISOString();
  const user = await tx.one(
    `INSERT INTO users(username, phone, password_hash, display_name, created_at)
     VALUES(?,?,?,?,?) RETURNING *`,
    username,
    phone,
    await hashPassword(body.password),
    displayName,
    now,
  );
  await tx.run(
    'INSERT INTO gym_staff(gym_id, user_id, role, created_at) VALUES(?,?,?,?)',
    gymId,
    user.id,
    role,
    now,
  );
  return { ...publicUser(user), userId: user.id, gymId, role, disabled: false };
}

async function adminRoute(tx, route, body, isPost) {
  if (route === '/api/admin/gyms' && !isPost) {
    const rows = await tx.all(
      `SELECT g.*,
        (SELECT COUNT(*) FROM gym_staff s JOIN users u ON u.id = s.user_id
         WHERE s.gym_id = g.id AND s.disabled = 0 AND u.disabled = 0) AS staff_count,
        (SELECT COUNT(*) FROM students WHERE gym_id = g.id AND archived = 0) AS student_count
       FROM gyms g ORDER BY g.id`,
    );
    return {
      gyms: rows.map((row) => ({
        ...publicGym(row),
        staffCount: Number(row.staff_count),
        studentCount: Number(row.student_count),
      })),
    };
  }
  if (route === '/api/admin/gyms' && isPost) {
    const row = await tx.one(
      `INSERT INTO gyms(slug, name, logo_url, slogan, default_weekly_goal, created_at)
       VALUES(?,?,?,?,?,?) RETURNING *`,
      requiredText(body.slug),
      ...settings(body),
      new Date().toISOString(),
    );
    const admin = await createStaff(tx, row.id, {
      username: body.adminUsername,
      password: body.adminPassword,
      phone: body.adminPhone,
      displayName: body.adminDisplayName,
      role: 'gym_admin',
    });
    return { gym: publicGym(row), admin };
  }
  if (route === '/api/admin/gyms/status' && isPost) {
    check(Number.isSafeInteger(body.gymId), '场馆编号无效');
    check(['active', 'suspended'].includes(body.status), '场馆状态无效');
    const gym = await tx.one('UPDATE gyms SET status = ? WHERE id = ? RETURNING *', body.status, body.gymId);
    check(gym, '场馆不存在', 404);
    if (body.status === 'suspended') {
      await tx.run('UPDATE sessions SET active_gym_id=NULL WHERE active_gym_id=?', body.gymId);
    }
    return { ok: true, gym: publicGym(gym) };
  }
  check(false, '接口不存在', 404);
}

async function updateStaff(tx, session, body, resetPassword) {
  const gymId = session.activeGymId;
  const userId = body.userId;
  check(Number.isSafeInteger(userId), '教职编号无效');
  const target = await tx.one(
    `SELECT s.role, u.is_superadmin FROM gym_staff s JOIN users u ON u.id = s.user_id
     WHERE s.gym_id = ? AND s.user_id = ?`,
    gymId,
    userId,
  );
  check(target && !target.is_superadmin, '无法管理该账号', 403);
  check(session.isSuperadmin || target.role !== 'gym_admin', '无法管理同级馆长账号', 403);
  if (resetPassword) {
    const otherGym = await tx.one(
      'SELECT id FROM gym_staff WHERE user_id = ? AND gym_id <> ?',
      userId,
      gymId,
    );
    check(!otherGym || session.isSuperadmin, '跨馆账号须由平台超管重置密码', 403);
    await tx.run('UPDATE users SET password_hash = ? WHERE id = ?', await hashPassword(body.newPassword), userId);
    await revokeUserSessions(tx, userId);
  } else {
    check(typeof body.disabled === 'boolean', '停用状态无效');
    await tx.run(
      'UPDATE gym_staff SET disabled = ? WHERE gym_id = ? AND user_id = ?',
      Number(body.disabled),
      gymId,
      userId,
    );
    if (body.disabled) {
      await cancelFutureBookingsForCoach(tx, gymId, userId);
      // Preserve access to other gyms, but never revive a last-membership token on reactivation.
      await tx.run(
        `UPDATE sessions SET active_gym_id=NULL,
           expires=CASE WHEN EXISTS (
             SELECT 1 FROM gym_staff s JOIN gyms g ON g.id=s.gym_id
             WHERE s.user_id=? AND s.disabled=0 AND g.status='active'
           ) THEN expires ELSE 0 END
         WHERE user_id=? AND channel='web_coach' AND (active_gym_id=? OR active_gym_id IS NULL)`,
        userId, userId, gymId,
      );
    }
  }
  return { ok: true };
}

async function gymRoute(tx, session, route, body, isPost) {
  const gymId = session.activeGymId;
  const reassign = !session.mobileCoach && route === '/api/gym/students/reassign' && isPost;
  check(gymId && session.activeGym?.status === 'active' &&
    (session.gymRole === 'gym_admin' || session.isSuperadmin || reassign), '需要馆长权限', 403);
  if (route === '/api/gym/settings') {
    if (!isPost) return { gym: session.activeGym };
    const current = await tx.one('SELECT * FROM gyms WHERE id = ?', gymId);
    const gym = await tx.one(
      `UPDATE gyms SET name = ?, logo_url = ?, slogan = ?, default_weekly_goal = ?
       WHERE id = ? RETURNING *`,
      ...settings(body, current),
      gymId,
    );
    return { gym: publicGym(gym) };
  }
  if (route === '/api/gym/staff' && !isPost) {
    const rows = await tx.all(
      `SELECT u.*, s.disabled AS staff_disabled, s.role,
         (SELECT COUNT(*) FROM students st
          WHERE st.gym_id = s.gym_id AND st.coach_user_id = u.id AND st.archived = 0) AS student_count
       FROM gym_staff s
       JOIN users u ON u.id = s.user_id WHERE s.gym_id = ? ORDER BY s.id`,
      gymId,
    );
    return {
      staff: rows.map((row) => ({
        ...publicUser(row),
        gymId,
        userId: row.id,
        role: row.role,
        studentCount: Number(row.student_count),
        disabled: Boolean(row.disabled || row.staff_disabled),
      })),
    };
  }
  check(isPost, '接口不存在', 404);
  if (route === '/api/gym/staff/create' || route === '/api/gym/staff/attach') {
    const role = route === '/api/gym/staff/create' ? (body.role ?? 'coach') : body.role;
    check(role === 'coach' || role === 'gym_admin', '教职角色无效');
    check(session.isSuperadmin || role !== 'gym_admin', '仅平台管理员可设置馆长', 403);
  }
  switch (route) {
    case '/api/gym/staff/attach': {
      const identifier = requiredText(body.identifier);
      const { role } = body;
      check(role === 'coach' || role === 'gym_admin', '教职角色无效');
      const matches = await tx.all('SELECT * FROM users WHERE username=? OR phone=?', identifier, identifier);
      const user = matches[0];
      check(matches.length === 1 && !user.disabled && !user.is_superadmin, '未找到可关联的账号', 404);
      await tx.run(
        'INSERT INTO gym_staff(gym_id,user_id,role,created_at) VALUES(?,?,?,?)',
        gymId, user.id, role, new Date().toISOString(),
      );
      return { staff: { ...publicUser(user), userId: user.id, gymId, role, disabled: false } };
    }
    case '/api/gym/staff/create':
      return { staff: await createStaff(tx, gymId, body) };
    case '/api/gym/staff/status':
    case '/api/gym/staff/reset-password':
      return updateStaff(tx, session, body, route.endsWith('/reset-password'));
    case '/api/gym/students/reassign': {
      check(Number.isSafeInteger(body.studentId), '学员编号无效');
      if (session.mobileCoach || (!session.isSuperadmin && session.gymRole !== 'gym_admin')) {
        requirePrimaryCoach(session, await requireStudent(tx, session, body.studentId, true));
      }
      await requireActiveCoach(tx, gymId, body.coachUserId);
      const student = await tx.one(
        'UPDATE students SET coach_user_id = ? WHERE gym_id = ? AND id = ? RETURNING id',
        body.coachUserId,
        gymId,
        body.studentId,
      );
      check(student, '本馆学员不存在', 404);
      await cancelFutureBookingsForStudent(tx, gymId, body.studentId);
      await tx.run(
        'DELETE FROM student_coaches WHERE gym_id=? AND student_id=? AND coach_user_id=?',
        gymId, body.studentId, body.coachUserId,
      );
      await tx.run(
        'DELETE FROM bind_codes WHERE gym_id = ? AND student_id = ? AND used_at IS NULL',
        gymId,
        body.studentId,
      );
      return { ok: true };
    }
    default:
      check(false, '接口不存在', 404);
  }
}

export async function handleGymRoute(db, route, body, isPost, req) {
  try {
    return await db.transaction(isPost, async (tx) => {
      const session = await resolveSession(tx, req);
      if (req.mobileToken) check(session, '请先登录教练账号', 401);
      check(session?.channel === 'web_coach', '需要教职账号', 403);
      if (route.startsWith('/api/admin/')) {
        check(session.isSuperadmin, '需要平台超管权限', 403);
        return adminRoute(tx, route, body, isPost);
      }
      return gymRoute(tx, session, route, body, isPost);
    });
  } catch (error) {
    rethrowConflict(error, '场馆标识、账号或手机号已存在');
  }
}
