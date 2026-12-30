import { randomUUID } from 'node:crypto';
import { check, requireActiveCoach } from './auth.mjs';
import { decodeJson } from './profile-pain.mjs';
import { requireStudent } from './scope.mjs';
import { computeTrainingSynthesis } from './synthesis.mjs';
import { checkDay, shift } from './training-metrics.mjs';

export const BOOKING_DURATIONS = [30, 45, 60, 90, 120];
const ALLOWED_DURATIONS = new Set(BOOKING_DURATIONS);
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;

export function shanghaiNow(nowMs = Date.now()) {
  const shifted = new Date(nowMs + SHANGHAI_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const date = String(shifted.getUTCDate()).padStart(2, '0');
  const minutes = shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
  return {
    day: `${year}-${month}-${date}`,
    month: `${year}-${month}`,
    minutes,
  };
}

export function parseTimeToMinutes(value) {
  check(typeof value === 'string' && /^\d{2}:\d{2}$/.test(value), '请选择有效时间（HH:MM）');
  const [hourText, minuteText] = value.split(':');
  const hour = Number(hourText);
  const minute = Number(minuteText);
  check(
    Number.isInteger(hour) && hour >= 0 && hour <= 23 && Number.isInteger(minute) && minute >= 0 && minute <= 59,
    '时间格式无效（需在 00:00 至 23:59 之间）',
  );
  return hour * 60 + minute;
}

export function formatMinutesToTime(minutes) {
  const safe = Math.max(0, Math.min(1440, Number(minutes) || 0));
  const hour = Math.floor(safe / 60);
  const minute = safe % 60;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

function parseDuration(value) {
  const duration = value === undefined || value === null ? 60 : Number(value);
  check(Number.isInteger(duration) && ALLOWED_DURATIONS.has(duration), '课程时长仅支持 30 / 45 / 60 / 90 / 120 分钟');
  return duration;
}

function parseNote(value) {
  if (value === undefined || value === null) return '';
  check(typeof value === 'string' && value.trim().length <= 120, '约课备注不超过 120 字');
  return value.trim();
}

function parseMonth(value) {
  const month = value || shanghaiNow().month;
  check(typeof month === 'string' && /^\d{4}-\d{2}$/.test(month), '月份格式无效（应为 YYYY-MM）');
  const [year, mon] = month.split('-').map(Number);
  check(mon >= 1 && mon <= 12 && year >= 2020 && year <= 2100, '月份超出范围');
  return month;
}

export function monthBounds(month) {
  const [year, mon] = month.split('-').map(Number);
  const start = `${year}-${String(mon).padStart(2, '0')}-01`;
  const nextYear = mon === 12 ? year + 1 : year;
  const nextMon = mon === 12 ? 1 : mon + 1;
  const nextStart = `${nextYear}-${String(nextMon).padStart(2, '0')}-01`;
  return { start, nextStart };
}

export function recentMonths(anchorMonth, count = 6) {
  const [year, mon] = anchorMonth.split('-').map(Number);
  const list = [];
  for (let offset = count - 1; offset >= 0; offset--) {
    const total = year * 12 + (mon - 1) - offset;
    const y = Math.floor(total / 12);
    const m = (total % 12) + 1;
    list.push({
      month: `${y}-${String(m).padStart(2, '0')}`,
      label: `${m}月`,
    });
  }
  return list;
}

function validateBookingSlot(day, startMin, durationMin) {
  checkDay(day);
  check(startMin + durationMin <= 1440, '预约课程不可跨午夜，请调整开始时间或时长');
  const now = shanghaiNow();
  check(day >= now.day, '不能预约过去的日期');
  if (day === now.day) {
    check(startMin + durationMin > now.minutes, '不能预约已结束的时段');
  }
}

function formatBookingRow(row) {
  const profile = decodeJson(row.student_profile);
  return {
    id: row.id,
    gymId: row.gym_id,
    coachUserId: row.coach_user_id,
    coachName: row.coach_name || '',
    studentId: row.student_id,
    studentName: row.student_name || '',
    goalTags: Array.isArray(profile?.goalTags) ? profile.goalTags : [],
    primaryGoal: profile?.primaryGoal || '',
    day: row.day,
    startMin: Number(row.start_min),
    durationMin: Number(row.duration_min),
    startTime: formatMinutesToTime(row.start_min),
    endTime: formatMinutesToTime(Number(row.start_min) + Number(row.duration_min)),
    status: row.status,
    note: row.note || '',
    createdByRole: row.created_by_role,
    feedbackId: row.feedback_id || null,
    rev: Number(row.rev),
  };
}

function formatStudentBookingRow(row) {
  return {
    id: row.id,
    coachUserId: row.coach_user_id,
    coachName: row.coach_name || '',
    day: row.day,
    startMin: Number(row.start_min),
    durationMin: Number(row.duration_min),
    startTime: formatMinutesToTime(row.start_min),
    endTime: formatMinutesToTime(Number(row.start_min) + Number(row.duration_min)),
    status: row.status,
    note: row.note || '',
    createdByRole: row.created_by_role,
    rev: Number(row.rev),
  };
}

async function assertNoSlotConflict(tx, {
  gymId,
  coachUserId,
  studentId,
  day,
  startMin,
  durationMin,
  excludeId = '',
  viewer = 'student',
  canSeeStudentName = null,
}) {
  const endMin = startMin + durationMin;

  const coachConflicts = await tx.all(
    `SELECT b.id, b.student_id, b.start_min, b.duration_min, s.name AS student_name
     FROM bookings b
     JOIN students s ON s.id = b.student_id
     WHERE b.gym_id = ? AND b.coach_user_id = ? AND b.day = ?
       AND b.status IN ('booked', 'completed') AND b.id <> ?
       AND b.start_min < ? AND (b.start_min + b.duration_min) > ?
     ORDER BY b.start_min LIMIT 1`,
    gymId,
    coachUserId,
    day,
    excludeId,
    endMin,
    startMin,
  );
  if (coachConflicts.length) {
    const conflict = coachConflicts[0];
    const span = `${formatMinutesToTime(conflict.start_min)}–${formatMinutesToTime(Number(conflict.start_min) + Number(conflict.duration_min))}`;
    if (viewer === 'coach' && canSeeStudentName && (await canSeeStudentName(conflict.student_id))) {
      check(false, `教练该时段已有预约（${span} · ${conflict.student_name}），请更换时间`, 409);
    }
    check(false, `教练该时段已被预约（${span}），请更换其他时间`, 409);
  }

  const studentConflicts = await tx.all(
    `SELECT b.id, b.start_min, b.duration_min
     FROM bookings b
     WHERE b.gym_id = ? AND b.student_id = ? AND b.day = ?
       AND b.status IN ('booked', 'completed') AND b.id <> ?
       AND b.start_min < ? AND (b.start_min + b.duration_min) > ?
     ORDER BY b.start_min LIMIT 1`,
    gymId,
    studentId,
    day,
    excludeId,
    endMin,
    startMin,
  );
  if (studentConflicts.length) {
    const conflict = studentConflicts[0];
    const span = `${formatMinutesToTime(conflict.start_min)}–${formatMinutesToTime(Number(conflict.start_min) + Number(conflict.duration_min))}`;
    check(false, `学员该时段已有其他课程安排（${span}），不能重复预约`, 409);
  }
}

export async function cancelFutureBookingsForStudent(tx, gymId, studentId) {
  const { day } = shanghaiNow();
  const now = new Date().toISOString();
  await tx.run(
    `UPDATE bookings
     SET status = 'cancelled', rev = rev + 1, updated_at = ?
     WHERE gym_id = ? AND student_id = ? AND status = 'booked' AND day >= ?`,
    now,
    gymId,
    studentId,
    day,
  );
}

export async function cancelFutureBookingsForCoach(tx, gymId, coachUserId) {
  const { day } = shanghaiNow();
  const now = new Date().toISOString();
  await tx.run(
    `UPDATE bookings
     SET status = 'cancelled', rev = rev + 1, updated_at = ?
     WHERE gym_id = ? AND coach_user_id = ? AND status = 'booked' AND day >= ?`,
    now,
    gymId,
    coachUserId,
    day,
  );
}

export async function recordFeedbackAttributionAndCompleteBooking(
  tx,
  { feedbackId, gymId, student, day, source, actorUserId, bookingId },
) {
  let matchedBooking = null;
  if (bookingId) {
    check(typeof bookingId === 'string' && bookingId.length <= 64, '预约编号无效');
    const candidate = await tx.one(
      `SELECT * FROM bookings WHERE id = ? AND gym_id = ? AND student_id = ? AND day = ? AND status = 'booked'`,
      bookingId,
      gymId,
      student.id,
      day,
    );
    check(candidate, '关联的预约不存在或已完成，请刷新重试', 409);
    matchedBooking = candidate;
  } else {
    const candidates = await tx.all(
      `SELECT * FROM bookings WHERE gym_id = ? AND student_id = ? AND day = ? AND status = 'booked' ORDER BY start_min`,
      gymId,
      student.id,
      day,
    );
    if (candidates.length === 1) {
      matchedBooking = candidates[0];
    }
  }

  let attributedCoach = student.coach_user_id;
  let attrSource = 'primary_frozen';

  if (matchedBooking) {
    const now = new Date().toISOString();
    const updated = await tx.run(
      `UPDATE bookings
       SET status = 'completed', feedback_id = ?, rev = rev + 1, updated_at = ?
       WHERE id = ? AND gym_id = ? AND status = 'booked' AND rev = ?`,
      feedbackId,
      now,
      matchedBooking.id,
      gymId,
      matchedBooking.rev,
    );
    check(updated.changes === 1, '预约状态已变更，请刷新重试', 409);
    attributedCoach = matchedBooking.coach_user_id;
    attrSource = 'booking';
  } else if (source === 'coach' && actorUserId) {
    const staffRow = await tx.one(
      'SELECT user_id FROM gym_staff WHERE gym_id = ? AND user_id = ? AND disabled = 0',
      gymId,
      actorUserId,
    );
    if (staffRow) {
      attributedCoach = actorUserId;
      attrSource = 'coach_action';
    }
  }

  await tx.run(
    `INSERT INTO feedback_attributions(feedback_id, gym_id, student_id, coach_user_id, day, source)
     VALUES(?,?,?,?,?,?)
     ON CONFLICT(feedback_id) DO NOTHING`,
    feedbackId,
    gymId,
    student.id,
    attributedCoach,
    day,
    attrSource,
  );
}

async function computeSessionStats(tx, session, monthInput) {
  const gymId = session.activeGymId;
  const admin = session.isSuperadmin || session.gymRole === 'gym_admin';
  const selfId = session.user.id;
  const anchorMonth = parseMonth(monthInput);
  const months = recentMonths(anchorMonth, 6);
  const { start: firstStart } = monthBounds(months[0].month);
  const { nextStart: lastEnd } = monthBounds(anchorMonth);
  const { start: curStart, nextStart: curEnd } = monthBounds(anchorMonth);

  const bookingRows = admin
    ? await tx.all(
        `SELECT coach_user_id, day, status
         FROM bookings
         WHERE gym_id = ? AND day >= ? AND day < ? AND status IN ('booked', 'completed')`,
        gymId,
        firstStart,
        lastEnd,
      )
    : await tx.all(
        `SELECT coach_user_id, day, status
         FROM bookings
         WHERE gym_id = ? AND coach_user_id = ? AND day >= ? AND day < ? AND status IN ('booked', 'completed')`,
        gymId,
        selfId,
        firstStart,
        lastEnd,
      );

  // Deduplicate against linked completed bookings at GYM level BEFORE filtering by coach.
  const unlinkedFeedbackRows = admin
    ? await tx.all(
        `SELECT fa.coach_user_id, fa.day
         FROM feedback_attributions fa
         WHERE fa.gym_id = ? AND fa.day >= ? AND fa.day < ?
           AND NOT EXISTS (
             SELECT 1 FROM bookings b
             WHERE b.gym_id = fa.gym_id AND b.feedback_id = fa.feedback_id AND b.status = 'completed'
           )`,
        gymId,
        firstStart,
        lastEnd,
      )
    : await tx.all(
        `SELECT fa.coach_user_id, fa.day
         FROM feedback_attributions fa
         WHERE fa.gym_id = ? AND fa.coach_user_id = ? AND fa.day >= ? AND fa.day < ?
           AND NOT EXISTS (
             SELECT 1 FROM bookings b
             WHERE b.gym_id = fa.gym_id AND b.feedback_id = fa.feedback_id AND b.status = 'completed'
           )`,
        gymId,
        selfId,
        firstStart,
        lastEnd,
      );

  const monthMap = new Map(months.map((item) => [item.month, { ...item, completed: 0, booked: 0 }]));
  const coachMonthTotals = new Map();

  function touchCoach(coachId) {
    if (!coachMonthTotals.has(coachId)) {
      coachMonthTotals.set(coachId, { completed: 0, booked: 0 });
    }
    return coachMonthTotals.get(coachId);
  }

  for (const row of bookingRows) {
    const key = row.day.slice(0, 7);
    const bucket = monthMap.get(key);
    if (bucket) {
      if (row.status === 'completed') bucket.completed += 1;
      else if (row.status === 'booked') bucket.booked += 1;
    }
    if (row.day >= curStart && row.day < curEnd) {
      const target = touchCoach(Number(row.coach_user_id));
      if (row.status === 'completed') target.completed += 1;
      else if (row.status === 'booked') target.booked += 1;
    }
  }

  for (const row of unlinkedFeedbackRows) {
    const key = row.day.slice(0, 7);
    const bucket = monthMap.get(key);
    if (bucket) bucket.completed += 1;
    if (row.day >= curStart && row.day < curEnd) {
      touchCoach(Number(row.coach_user_id)).completed += 1;
    }
  }

  const monthly = months.map((item) => monthMap.get(item.month));
  const curSummary = monthMap.get(anchorMonth) || { completed: 0, booked: 0 };

  if (!admin) {
    return {
      role: 'coach',
      month: anchorMonth,
      summary: { completed: curSummary.completed, booked: curSummary.booked },
      coaches: [],
      monthly,
    };
  }

  const staffRows = await tx.all(
    `SELECT u.id AS coach_id, u.display_name, g.role, g.disabled AS staff_disabled, u.disabled AS user_disabled
     FROM gym_staff g
     JOIN users u ON u.id = g.user_id
     WHERE g.gym_id = ?
     ORDER BY u.id`,
    gymId,
  );
  const staffById = new Map(staffRows.map((row) => [Number(row.coach_id), row]));
  const coaches = [];
  for (const row of staffRows) {
    const cid = Number(row.coach_id);
    const counts = coachMonthTotals.get(cid) || { completed: 0, booked: 0 };
    const disabled = Boolean(row.staff_disabled || row.user_disabled);
    if (disabled && counts.completed === 0 && counts.booked === 0) continue;
    coaches.push({
      coachId: cid,
      displayName: row.display_name,
      role: row.role,
      disabled,
      completed: counts.completed,
      booked: counts.booked,
    });
  }
  // Include historical coach attribution if user left gym_staff table but still has rows
  for (const [cid, counts] of coachMonthTotals.entries()) {
    if (staffById.has(cid)) continue;
    const u = await tx.one('SELECT display_name FROM users WHERE id = ?', cid);
    coaches.push({
      coachId: cid,
      displayName: u?.display_name || `教练 #${cid}`,
      role: 'coach',
      disabled: true,
      completed: counts.completed,
      booked: counts.booked,
    });
  }
  coaches.sort((a, b) => b.completed - a.completed || b.booked - a.booked || a.coachId - b.coachId);

  return {
    role: 'admin',
    month: anchorMonth,
    summary: { completed: curSummary.completed, booked: curSummary.booked },
    coaches,
    monthly,
  };
}

export async function handleCoachBookings(tx, route, body, url, isPost, session) {
  const gymId = session.activeGymId;
  const admin = session.isSuperadmin || session.gymRole === 'gym_admin';
  const selfId = session.user.id;

  if (route === '/api/coach/session-stats') {
    check(!isPost, '仅支持 GET', 405);
    return computeSessionStats(tx, session, url.searchParams.get('month') || '');
  }

  if (route === '/api/coach/bookings') {
    check(!isPost, '仅支持 GET', 405);
    const dayParam = url.searchParams.get('day') || '';
    const monthParam = url.searchParams.get('month') || '';
    const coachParam = url.searchParams.get('coach');
    const studentParam = url.searchParams.get('student');
    const clauses = ['b.gym_id = ?', "b.status <> 'cancelled'"];
    const params = [gymId];
    if (dayParam) {
      checkDay(dayParam);
      clauses.push('b.day = ?');
      params.push(dayParam);
    } else if (monthParam) {
      const m = parseMonth(monthParam);
      const { start, nextStart } = monthBounds(m);
      clauses.push('b.day >= ? AND b.day < ?');
      params.push(start, nextStart);
    } else {
      const today = shanghaiNow().day;
      clauses.push('b.day >= ? AND b.day <= ?');
      params.push(shift(today, -7), shift(today, 30));
    }
    if (admin) {
      if (coachParam && Number(coachParam) > 0) {
        clauses.push('b.coach_user_id = ?');
        params.push(Number(coachParam));
      }
    } else {
      clauses.push('b.coach_user_id = ?');
      params.push(selfId);
    }
    if (studentParam && Number(studentParam) > 0) {
      clauses.push('b.student_id = ?');
      params.push(Number(studentParam));
    }
    const rows = await tx.all(
      `SELECT b.*, u.display_name AS coach_name, s.name AS student_name, s.profile AS student_profile
       FROM bookings b
       JOIN users u ON u.id = b.coach_user_id
       JOIN students s ON s.id = b.student_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY b.day ASC, b.start_min ASC, b.id ASC`,
      ...params,
    );
    return { bookings: rows.map(formatBookingRow) };
  }

  check(isPost, '仅支持 POST', 405);

  const canSeeStudentName = async (studentId) => {
    if (admin) return true;
    try {
      await requireStudent(tx, session, studentId, true);
      return true;
    } catch {
      return false;
    }
  };

  if (route === '/api/coach/bookings/create') {
    const clientRequestId =
      typeof body.clientRequestId === 'string' && body.clientRequestId.trim()
        ? body.clientRequestId.trim().slice(0, 64)
        : null;
    if (clientRequestId) {
      const existing = await tx.one(
        `SELECT b.*, u.display_name AS coach_name, s.name AS student_name, s.profile AS student_profile
         FROM bookings b
         JOIN users u ON u.id = b.coach_user_id
         JOIN students s ON s.id = b.student_id
         WHERE b.gym_id = ? AND b.client_request_id = ?`,
        gymId,
        clientRequestId,
      );
      if (existing) return { booking: formatBookingRow(existing) };
    }

    const student = await requireStudent(tx, session, body.student ?? body.studentId);
    const coachUserId = admin
      ? Number(body.coachUserId || student.coach_user_id)
      : selfId;
    await requireActiveCoach(tx, gymId, coachUserId);
    const day = body.day;
    const startMin = parseTimeToMinutes(body.startTime);
    const durationMin = parseDuration(body.durationMin);
    const note = parseNote(body.note);
    validateBookingSlot(day, startMin, durationMin);

    await assertNoSlotConflict(tx, {
      gymId,
      coachUserId,
      studentId: student.id,
      day,
      startMin,
      durationMin,
      viewer: 'coach',
      canSeeStudentName,
    });

    const id = randomUUID();
    const now = new Date().toISOString();
    await tx.run(
      `INSERT INTO bookings(
         id, gym_id, coach_user_id, student_id, day, start_min, duration_min,
         status, note, created_by, created_by_role, client_request_id, rev, created_at, updated_at
       ) VALUES(?,?,?,?,?,?,?,'booked',?,?,'coach',?,1,?,?)`,
      id,
      gymId,
      coachUserId,
      student.id,
      day,
      startMin,
      durationMin,
      note,
      selfId,
      clientRequestId,
      now,
      now,
    );
    const created = await tx.one(
      `SELECT b.*, u.display_name AS coach_name, s.name AS student_name, s.profile AS student_profile
       FROM bookings b
       JOIN users u ON u.id = b.coach_user_id
       JOIN students s ON s.id = b.student_id
       WHERE b.id = ?`,
      id,
    );
    return { booking: formatBookingRow(created) };
  }

  if (route === '/api/coach/bookings/update') {
    check(typeof body.id === 'string' && body.id.length > 0, '预约编号无效');
    check(Number.isInteger(body.rev) && body.rev > 0, '缺少预约版本号');
    const current = await tx.one(
      'SELECT * FROM bookings WHERE id = ? AND gym_id = ?',
      body.id,
      gymId,
    );
    check(current, '预约记录不存在', 404);
    check(admin || current.coach_user_id === selfId, '只能操作本人负责的预约课程', 403);
    check(current.rev === body.rev, '预约已在另一端更新，请刷新后重试', 409);
    check(current.status === 'booked', '仅未完成的预约可修改或标记完成', 409);

    const nextStatus = body.status === undefined ? current.status : body.status;
    check(nextStatus === 'booked' || nextStatus === 'completed', '预约状态无效');

    const nextDay = body.day === undefined ? current.day : body.day;
    const nextStartMin = body.startTime === undefined ? Number(current.start_min) : parseTimeToMinutes(body.startTime);
    const nextDurationMin = body.durationMin === undefined ? Number(current.duration_min) : parseDuration(body.durationMin);
    const nextNote = body.note === undefined ? current.note : parseNote(body.note);

    const scheduleChanged =
      nextDay !== current.day ||
      nextStartMin !== Number(current.start_min) ||
      nextDurationMin !== Number(current.duration_min);

    if (scheduleChanged) {
      check(nextStatus === 'booked', '不能在标记完成时同时改期');
      validateBookingSlot(nextDay, nextStartMin, nextDurationMin);
      await assertNoSlotConflict(tx, {
        gymId,
        coachUserId: current.coach_user_id,
        studentId: current.student_id,
        day: nextDay,
        startMin: nextStartMin,
        durationMin: nextDurationMin,
        excludeId: current.id,
        viewer: 'coach',
        canSeeStudentName,
      });
    }

    const now = new Date().toISOString();
    const updated = await tx.run(
      `UPDATE bookings
       SET day = ?, start_min = ?, duration_min = ?, status = ?, note = ?, rev = rev + 1, updated_at = ?
       WHERE id = ? AND gym_id = ? AND rev = ? AND status = 'booked'`,
      nextDay,
      nextStartMin,
      nextDurationMin,
      nextStatus,
      nextNote,
      now,
      current.id,
      gymId,
      current.rev,
    );
    check(updated.changes === 1, '预约已在另一端更新，请刷新后重试', 409);
    const fresh = await tx.one(
      `SELECT b.*, u.display_name AS coach_name, s.name AS student_name, s.profile AS student_profile
       FROM bookings b
       JOIN users u ON u.id = b.coach_user_id
       JOIN students s ON s.id = b.student_id
       WHERE b.id = ?`,
      current.id,
    );
    return { booking: formatBookingRow(fresh) };
  }

  if (route === '/api/coach/bookings/cancel') {
    check(typeof body.id === 'string' && body.id.length > 0, '预约编号无效');
    check(Number.isInteger(body.rev) && body.rev > 0, '缺少预约版本号');
    const current = await tx.one(
      'SELECT * FROM bookings WHERE id = ? AND gym_id = ?',
      body.id,
      gymId,
    );
    check(current, '预约记录不存在', 404);
    check(admin || current.coach_user_id === selfId, '只能取消本人负责的预约课程', 403);
    check(current.rev === body.rev, '预约已在另一端更新，请刷新后重试', 409);
    check(current.status === 'booked', '已完成的课程不可取消', 409);
    const now = new Date().toISOString();
    const res = await tx.run(
      `UPDATE bookings SET status = 'cancelled', rev = rev + 1, updated_at = ?
       WHERE id = ? AND gym_id = ? AND rev = ? AND status = 'booked'`,
      now,
      current.id,
      gymId,
      current.rev,
    );
    check(res.changes === 1, '预约状态已变化，请刷新', 409);
    return { ok: true, id: current.id };
  }

  check(false, '接口不存在', 404);
}

export async function handleStudentBookings(tx, route, body, url, isPost, session, student) {
  const gymId = session.activeGymId;
  check(student.gym_id === gymId && !student.archived, '当前场馆学员档案无效', 403);

  if (route === '/api/mp/bookings') {
    check(!isPost, '仅支持 GET', 405);
    const day = url.searchParams.get('day') || shanghaiNow().day;
    checkDay(day);
    const today = shanghaiNow().day;
    const rows = await tx.all(
      `SELECT b.*, u.display_name AS coach_name
       FROM bookings b
       JOIN users u ON u.id = b.coach_user_id
       WHERE b.gym_id = ? AND b.student_id = ? AND b.status <> 'cancelled'
         AND b.day >= ? AND b.day <= ?
       ORDER BY b.day ASC, b.start_min ASC`,
      gymId,
      student.id,
      shift(today, -7),
      shift(today, 60),
    );
    const busyRows = await tx.all(
      `SELECT start_min, duration_min
       FROM bookings
       WHERE gym_id = ? AND coach_user_id = ? AND day = ? AND status IN ('booked', 'completed')
       ORDER BY start_min ASC`,
      gymId,
      student.coach_user_id,
      day,
    );
    const coachRow = await tx.one('SELECT id, display_name FROM users WHERE id = ?', student.coach_user_id);
    return {
      day,
      gymId,
      studentId: student.id,
      coach: { id: student.coach_user_id, name: coachRow?.display_name || '' },
      bookings: rows.map(formatStudentBookingRow),
      busySlots: busyRows.map((row) => ({
        startMin: Number(row.start_min),
        endMin: Number(row.start_min) + Number(row.duration_min),
        startTime: formatMinutesToTime(row.start_min),
        endTime: formatMinutesToTime(Number(row.start_min) + Number(row.duration_min)),
      })),
    };
  }

  check(isPost, '仅支持 POST', 405);
  check(
    body.gymId === undefined || Number(body.gymId) === gymId,
    '当前场馆已切换，请刷新页面后重试',
    409,
  );
  check(
    body.studentId === undefined || Number(body.studentId) === student.id,
    '当前学员档案已变更，请刷新后重试',
    409,
  );

  if (route === '/api/mp/bookings/create') {
    const clientRequestId =
      typeof body.clientRequestId === 'string' && body.clientRequestId.trim()
        ? body.clientRequestId.trim().slice(0, 64)
        : null;
    if (clientRequestId) {
      const existing = await tx.one(
        `SELECT b.*, u.display_name AS coach_name
         FROM bookings b JOIN users u ON u.id = b.coach_user_id
         WHERE b.gym_id = ? AND b.student_id = ? AND b.client_request_id = ?`,
        gymId,
        student.id,
        clientRequestId,
      );
      if (existing) return { booking: formatStudentBookingRow(existing) };
    }

    await requireActiveCoach(tx, gymId, student.coach_user_id);
    const day = body.day;
    const startMin = parseTimeToMinutes(body.startTime);
    const durationMin = parseDuration(body.durationMin);
    const note = parseNote(body.note);
    validateBookingSlot(day, startMin, durationMin);

    await assertNoSlotConflict(tx, {
      gymId,
      coachUserId: student.coach_user_id,
      studentId: student.id,
      day,
      startMin,
      durationMin,
      viewer: 'student',
    });

    const id = randomUUID();
    const now = new Date().toISOString();
    await tx.run(
      `INSERT INTO bookings(
         id, gym_id, coach_user_id, student_id, day, start_min, duration_min,
         status, note, created_by, created_by_role, client_request_id, rev, created_at, updated_at
       ) VALUES(?,?,?,?,?,?,?,'booked',?,?,'student',?,1,?,?)`,
      id,
      gymId,
      student.coach_user_id,
      student.id,
      day,
      startMin,
      durationMin,
      note,
      session.user.id,
      clientRequestId,
      now,
      now,
    );
    const created = await tx.one(
      `SELECT b.*, u.display_name AS coach_name
       FROM bookings b JOIN users u ON u.id = b.coach_user_id
       WHERE b.id = ?`,
      id,
    );
    return { booking: formatStudentBookingRow(created) };
  }

  if (route === '/api/mp/bookings/update') {
    check(typeof body.id === 'string' && body.id.length > 0, '预约编号无效');
    check(Number.isInteger(body.rev) && body.rev > 0, '缺少预约版本号');
    const current = await tx.one(
      'SELECT * FROM bookings WHERE id = ? AND gym_id = ? AND student_id = ?',
      body.id,
      gymId,
      student.id,
    );
    check(current, '预约记录不存在', 404);
    check(current.rev === body.rev, '预约已在另一端更新，请刷新后重试', 409);
    check(current.status === 'booked', '已完成的课程不可改期', 409);

    const nextDay = body.day === undefined ? current.day : body.day;
    const nextStartMin = body.startTime === undefined ? Number(current.start_min) : parseTimeToMinutes(body.startTime);
    const nextDurationMin = body.durationMin === undefined ? Number(current.duration_min) : parseDuration(body.durationMin);
    const nextNote = body.note === undefined ? current.note : parseNote(body.note);

    validateBookingSlot(nextDay, nextStartMin, nextDurationMin);
    await requireActiveCoach(tx, gymId, current.coach_user_id);
    await assertNoSlotConflict(tx, {
      gymId,
      coachUserId: current.coach_user_id,
      studentId: student.id,
      day: nextDay,
      startMin: nextStartMin,
      durationMin: nextDurationMin,
      excludeId: current.id,
      viewer: 'student',
    });

    const now = new Date().toISOString();
    const updated = await tx.run(
      `UPDATE bookings
       SET day = ?, start_min = ?, duration_min = ?, note = ?, rev = rev + 1, updated_at = ?
       WHERE id = ? AND gym_id = ? AND student_id = ? AND rev = ? AND status = 'booked'`,
      nextDay,
      nextStartMin,
      nextDurationMin,
      nextNote,
      now,
      current.id,
      gymId,
      student.id,
      current.rev,
    );
    check(updated.changes === 1, '预约状态已变更，请刷新', 409);
    const fresh = await tx.one(
      `SELECT b.*, u.display_name AS coach_name
       FROM bookings b JOIN users u ON u.id = b.coach_user_id
       WHERE b.id = ?`,
      current.id,
    );
    return { booking: formatStudentBookingRow(fresh) };
  }

  if (route === '/api/mp/bookings/cancel') {
    check(typeof body.id === 'string' && body.id.length > 0, '预约编号无效');
    check(Number.isInteger(body.rev) && body.rev > 0, '缺少预约版本号');
    const current = await tx.one(
      'SELECT * FROM bookings WHERE id = ? AND gym_id = ? AND student_id = ?',
      body.id,
      gymId,
      student.id,
    );
    check(current, '预约记录不存在', 404);
    check(current.rev === body.rev, '预约已在另一端更新，请刷新后重试', 409);
    check(current.status === 'booked', '已完成的课程不可取消', 409);

    const now = new Date().toISOString();
    const updated = await tx.run(
      `UPDATE bookings SET status = 'cancelled', rev = rev + 1, updated_at = ?
       WHERE id = ? AND gym_id = ? AND student_id = ? AND rev = ? AND status = 'booked'`,
      now,
      current.id,
      gymId,
      student.id,
      current.rev,
    );
    check(updated.changes === 1, '预约状态已变更，请刷新', 409);
    return { ok: true, id: current.id };
  }

  check(false, '接口不存在', 404);
}

const RANGE_DAYS = {
  week: 6,
  month: 29,
  quarter: 89,
  year: 364,
};

export async function buildStudentSynthesis(db, student, rangeInput, dayInput, gymBrand) {
  const range = Object.hasOwn(RANGE_DAYS, rangeInput) ? rangeInput : 'month';
  const endDay = dayInput || shanghaiNow().day;
  checkDay(endDay);
  const startDay = shift(endDay, -RANGE_DAYS[range]);

  // Strict server-side whitelist: NEVER pass cycleId, NEVER return coachNote/cycle.note/assessment notes!
  const raw = await computeTrainingSynthesis(db, student, { startDay, endDay }, gymBrand);
  return {
    range,
    startDay: raw.startDay,
    endDay: raw.endDay,
    trainedDays: raw.trainedDays ?? [],
    student: {
      id: raw.student.id,
      name: raw.student.name,
      weeklyGoal: raw.student.weeklyGoal,
    },
    overview: {
      sessionsPlanned: raw.overview.sessionsPlanned,
      sessionsCompleted: raw.overview.sessionsCompleted,
      adherencePct: raw.overview.adherencePct,
      completedSets: raw.overview.completedSets,
      plannedSets: raw.overview.plannedSets,
      setCompletionPct: raw.overview.plannedSets > 0 ? Math.round(raw.overview.setCompletionPct) : null,
      totalVolumeKg: raw.overview.totalVolumeKg,
      avgRpe: raw.overview.avgRpe,
      streakWeeks: raw.overview.streakWeeks,
      activeDays: raw.overview.activeDays,
    },
    liftHighlights: (raw.liftHighlights ?? []).slice(0, 4).map((lift) => ({
      name: lift.name,
      kind: lift.kind,
      unit: lift.unit,
      priorValue: lift.priorValue,
      priorDay: lift.priorDay,
      currentValue: lift.currentValue,
      currentDay: lift.currentDay,
      delta: lift.delta,
      reps: lift.reps ?? null,
    })),
    assessments: (raw.assessments ?? []).slice(0, 4).map((item) => ({
      metric: item.metric,
      unit: item.unit,
      condition: item.condition,
      count: item.count,
      firstDay: item.firstDay,
      firstScore: item.firstScore,
      latestDay: item.latestDay,
      latestScore: item.latestScore,
      delta: item.delta,
      deltaPct: item.deltaPct,
    })),
  };
}
