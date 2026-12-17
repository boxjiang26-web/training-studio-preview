import { createHash } from 'node:crypto';
import { check } from './auth.mjs';
import { decodeJson } from './profile-pain.mjs';

export function studentScope(session, includeArchived = false) {
  const params = [session.activeGymId];
  const conditions = ['s.gym_id = ?'];
  check(session.activeGymId, '请先选择场馆', 403);
  if (session.channel === 'mp_student') {
    conditions.push('s.user_id = ?', 's.id = ?');
    params.push(session.user.id, session.activeMembership.studentId);
  } else if (!session.isSuperadmin && session.gymRole !== 'gym_admin') {
    check(session.gymRole === 'coach', '需要教练权限', 403);
    conditions.push('s.coach_user_id = ?');
    params.push(session.user.id);
  }
  if (!includeArchived) conditions.push('s.archived = 0');
  return { where: conditions.join(' AND '), params };
}

export function visibleStudents(db, session, includeArchived = false) {
  const { where, params } = studentScope(session, includeArchived);
  const now = Date.now();
  return db.all(
    `SELECT s.*, u.display_name AS coach_name,
       (SELECT b.code FROM bind_codes b
        WHERE b.gym_id = s.gym_id AND b.student_id = s.id AND b.used_at IS NULL AND b.expires_at > ?
        ORDER BY b.expires_at DESC LIMIT 1) AS active_bind_code,
       (SELECT b.expires_at FROM bind_codes b
        WHERE b.gym_id = s.gym_id AND b.student_id = s.id AND b.used_at IS NULL AND b.expires_at > ?
        ORDER BY b.expires_at DESC LIMIT 1) AS active_bind_expires_at
     FROM students s JOIN users u ON u.id = s.coach_user_id
     WHERE ${where} ORDER BY s.id DESC`,
    now,
    now,
    ...params,
  );
}

export async function requireStudent(db, session, id, includeArchived = false) {
  check(Number.isSafeInteger(id) && id > 0, '请选择学员');
  const { where, params } = studentScope(session, includeArchived);
  const student = await db.one(`SELECT s.* FROM students s WHERE ${where} AND s.id = ?`, ...params, id);
  check(student, '无法访问该学员', 403);
  return student;
}

export function profileRevision(student) {
  const profile = decodeJson(student.profile);
  // PostgreSQL JSONB does not retain key order.
  const fields = Object.entries(profile ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const content = JSON.stringify([student.id, student.weekly_goal, fields]);
  return createHash('sha256').update(content).digest('hex');
}

export function studentInfo(row) {
  return {
    id: row.id,
    name: row.name,
    gymId: row.gym_id,
    coachUserId: row.coach_user_id,
    coachName: row.coach_name,
    bound: row.user_id != null,
    weeklyGoal: row.weekly_goal,
    profile: decodeJson(row.profile),
    profileRev: profileRevision(row),
    archived: Boolean(row.archived),
    activeBindCode:
      row.user_id == null && row.active_bind_code && row.active_bind_expires_at != null
        ? { code: row.active_bind_code, expiresAt: Number(row.active_bind_expires_at) }
        : null,
  };
}
