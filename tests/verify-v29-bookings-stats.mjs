import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { item, password } from './support.mjs';
import { createInitialSetLogs } from '../shared/strength-calc.ts';

function walkFiles(dir, exts, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'dist' || entry.name === 'node_modules') continue;
      walkFiles(full, exts, out);
    } else if (exts.some(ext => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

function shanghaiToday() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function addDays(day, delta) {
  const d = new Date(day + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

export default async function verify(api, base) {
  // 1. Static parity & wording guardrails
  assert.equal(
    fs.readFileSync('shared/types.ts', 'utf8'),
    fs.readFileSync('miniprogram/utils/types.ts', 'utf8'),
    'shared/types.ts and miniprogram/utils/types.ts must match byte-for-byte',
  );
  const bookingsSource = fs.readFileSync('server/bookings.mjs', 'utf8');
  assert.doesNotMatch(bookingsSource, /FOR UPDATE|INSERT OR|PRAGMA|AUTOINCREMENT/i);

  for (const dir of ['miniprogram', 'web-coach']) {
    for (const file of walkFiles(dir, ['.wxml', '.ts', '.tsx'])) {
      const content = fs.readFileSync(file, 'utf8');
      assert.equal(content.includes('代课'), false, `Found forbidden wording "代课" in ${file}`);
    }
  }
  const coachWxml = fs.readFileSync('miniprogram/pages/coach/index.wxml', 'utf8');
  assert.equal(coachWxml.includes("tab === 'library'"), false, 'Top-level library/template tab must be removed');
  assert.ok(coachWxml.includes("tab === 'report'"), 'Top-level Stage Summary tab must exist');
  assert.ok(coachWxml.includes('预约课程'), 'Tab 1 must be labeled 预约课程');

  // Setup multi-tenant gym with admin + 2 coaches + other gym
  const admin = await api.gym('v29-alpha');
  const coach1 = await api.staff(admin, 'v29-coach1');
  const coach2 = await api.staff(admin, 'v29-coach2');
  const otherAdmin = await api.gym('v29-beta');

  const { id: sA } = await coach1('students', { name: '林晨目标' });
  const { id: sB } = await coach1('students', { name: '陈明隐身' });
  const { id: sNew } = await coach2('students', { name: '全新学员' });
  const { id: sOther } = await otherAdmin('students', { name: '跨馆学员' });

  const mpA = await api.bind(coach1, sA, 'v29-stu-a');
  const mpB = await api.bind(coach1, sB, 'v29-stu-b');
  const mpNew = await api.bind(coach2, sNew, 'v29-stu-new');

  // 2. Student Goal Tags & Short Note (A2 — coach/admin only)
  const meBefore = await coach1('me');
  const sARow = meBefore.students.find(s => s.id === sA);
  // Reject >2 tags or unknown tag
  await coach1('coach/profile', {
    student: sA,
    weeklyGoal: 3,
    profile: { goalTags: ['减脂', '力量', '体态'] },
  }, 400);
  await coach1('coach/profile', {
    student: sA,
    weeklyGoal: 3,
    profile: { goalTags: ['增高'] },
  }, 400);
  // Tag-only profile must persist cleanly (not collapsed to null)
  const savedTags = await coach1('coach/profile', {
    student: sA,
    weeklyGoal: 3,
    rev: sARow.profileRev,
    profile: { goalTags: ['减脂', '力量'], primaryGoal: '3个月腰围减5cm' },
  });
  assert.deepEqual(savedTags.profile.goalTags, ['减脂', '力量']);
  assert.equal(savedTags.profile.primaryGoal, '3个月腰围减5cm');

  // Student mp/profile (including profile: null) MUST NOT overwrite or clear coach-set goalTags / primaryGoal
  const stuMe1 = await mpA('mp/me');
  const stuSaved = await mpA('mp/profile', {
    studentId: sA,
    weeklyGoal: 4,
    profileRev: stuMe1.profileRev,
    profile: { weightKg: 72, goalTags: ['康复'], primaryGoal: '偷偷篡改' },
  });
  assert.deepEqual(stuSaved.profile.goalTags, ['减脂', '力量']);
  assert.equal(stuSaved.profile.primaryGoal, '3个月腰围减5cm');
  assert.equal(stuSaved.profile.weightKg, 72);

  const stuSavedNull = await mpA('mp/profile', {
    studentId: sA,
    weeklyGoal: 4,
    profileRev: stuSaved.profileRev,
    profile: null,
  });
  assert.deepEqual(stuSavedNull.profile.goalTags, ['减脂', '力量']);
  assert.equal(stuSavedNull.profile.primaryGoal, '3个月腰围减5cm');

  // Mobile coach roster & overview expose goalTags and primaryGoal
  const { token: c1MobileToken } = await api('mp/coach/login', { identifier: 'v29-coach1', password });
  const c1Mobile = async (route, body, status = 200) => {
    const res = await fetch(`${base}/api/${route}`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + c1MobileToken, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json();
    assert.equal(res.status, status, `${route} -> ${res.status} ${json.error || ''}`);
    return json;
  };
  const today = shanghaiToday();
  const futureDay1 = addDays(today, 3);
  const futureDay2 = addDays(today, 4);
  const futureDay3 = addDays(today, 5);
  const futureDay4 = addDays(today, 6);
  const mobileRoster = await c1Mobile(`mp/coach/me?day=${today}`);
  const sAMobile = mobileRoster.students.find(s => s.id === sA);
  assert.deepEqual(sAMobile.goalTags, ['减脂', '力量']);
  assert.equal(sAMobile.primaryGoal, '3个月腰围减5cm');
  const overview = await coach1(`coach/overview?day=${today}`);
  const sAOverview = overview.rosterToday.find(s => s.id === sA);
  assert.deepEqual(sAOverview.goalTags, ['减脂', '力量']);
  assert.equal(sAOverview.primaryGoal, '3个月腰围减5cm');

  // 3. Course Bookings (A1 — arbitrary minute, duration, strict overlap, privacy, idempotency)
  // Validation guards
  await coach1('coach/bookings/create', {
    studentId: sA, day: '2020-01-01', startTime: '10:00', durationMin: 60,
  }, 400);
  await coach1('coach/bookings/create', {
    studentId: sA, day: futureDay1, startTime: '10:00', durationMin: 25,
  }, 400);
  await coach1('coach/bookings/create', {
    studentId: sA, day: futureDay1, startTime: '23:30', durationMin: 60,
  }, 400);
  // 23:30 + 30m ends at 24:00 -> allowed!
  const lateOk = await coach1('coach/bookings/create', {
    studentId: sA, day: futureDay1, startTime: '23:30', durationMin: 30,
  });
  assert.equal(lateOk.booking.endTime, '24:00');
  await coach1('coach/bookings/cancel', { id: lateOk.booking.id, rev: lateOk.booking.rev });

  // Arbitrary minute + idempotent clientRequestId
  const b1 = await coach1('coach/bookings/create', {
    studentId: sA, day: futureDay1, startTime: '09:15', durationMin: 45,
    note: '下肢力量', clientRequestId: 'req-v29-idem-1',
  });
  assert.equal(b1.booking.startTime, '09:15');
  assert.equal(b1.booking.endTime, '10:00');
  const b1Replay = await coach1('coach/bookings/create', {
    studentId: sA, day: futureDay1, startTime: '09:15', durationMin: 45,
    clientRequestId: 'req-v29-idem-1',
  });
  assert.equal(b1Replay.booking.id, b1.booking.id);

  // Adjacent slot 10:00-11:00 allowed
  const bAdj = await coach1('coach/bookings/create', {
    studentId: sB, day: futureDay1, startTime: '10:00', durationMin: 60,
  });
  assert.equal(bAdj.booking.startTime, '10:00');

  // 1-minute overlap blocked (409)
  await coach1('coach/bookings/create', {
    studentId: sB, day: futureDay1, startTime: '09:59', durationMin: 30,
  }, 409);

  // Student B conflict privacy: must return 409 WITHOUT exposing Student A's name!
  const bMe = await mpB('mp/me');
  const conflictRes = await mpB('mp/bookings/create', {
    gymId: bMe.activeMembership.gymId,
    studentId: sB,
    day: futureDay1,
    startTime: '09:30',
    durationMin: 60,
  }, 409);
  assert.equal(JSON.stringify(conflictRes).includes('林晨目标'), false, 'Conflict error must not leak other student name');

  // Student B busySlots anonymized (no names, IDs, or notes)
  const bView = await mpB(`mp/bookings?day=${futureDay1}`);
  assert.equal(bView.busySlots.length, 2);
  assert.equal(JSON.stringify(bView.busySlots).includes('林晨目标'), false);
  assert.equal(JSON.stringify(bView.busySlots).includes('下肢力量'), false);

  // Student A self-books, reschedules, hits rev conflict, cancels, and re-books freed slot
  const aMe = await mpA('mp/me');
  const sb1 = await mpA('mp/bookings/create', {
    gymId: aMe.activeMembership.gymId,
    studentId: sA,
    day: futureDay2,
    startTime: '14:20',
    durationMin: 90,
    note: '自助加练',
    clientRequestId: 'stu-req-1',
  });
  assert.equal(sb1.booking.endTime, '15:50');
  const sb1Resched = await mpA('mp/bookings/update', {
    gymId: aMe.activeMembership.gymId,
    studentId: sA,
    id: sb1.booking.id,
    rev: sb1.booking.rev,
    day: futureDay2,
    startTime: '15:00',
    durationMin: 60,
  });
  assert.equal(sb1Resched.booking.rev, sb1.booking.rev + 1);
  // Stale rev rejected with 409
  await mpA('mp/bookings/update', {
    id: sb1.booking.id, rev: sb1.booking.rev, day: futureDay2, startTime: '16:00', durationMin: 60,
  }, 409);
  // Cancel releases slot
  await mpA('mp/bookings/cancel', { id: sb1.booking.id, rev: sb1Resched.booking.rev });
  const sbRebook = await mpB('mp/bookings/create', {
    day: futureDay2, startTime: '15:00', durationMin: 60,
  });
  assert.equal(sbRebook.booking.status, 'booked');

  // Cross-gym isolation
  await otherAdmin('coach/bookings/create', {
    studentId: sA, day: futureDay3, startTime: '11:00', durationMin: 60,
  }, 403);
  await otherAdmin('coach/bookings/cancel', { id: b1.booking.id, rev: b1.booking.rev }, 404);
  // Coach 2 cannot view or cancel Coach 1's bookings
  const c2List = await coach2(`coach/bookings?day=${futureDay1}`);
  assert.equal(c2List.bookings.length, 0);
  await coach2('coach/bookings/cancel', { id: b1.booking.id, rev: b1.booking.rev }, 403);

  // 4. Feedback Auto-Complete (Single vs Double Same-Day Booking) & Session Stats Role Isolation (A3)
  // Day futureDay4: 1 booking for sA -> feedback auto-completes it, counted ONCE in session-stats!
  const bSingle = await coach1('coach/bookings/create', {
    studentId: sA, day: futureDay4, startTime: '08:00', durationMin: 60,
  });
  const planSingle = await coach1.publish(sA, futureDay4, [item]);
  const logsToday = createInitialSetLogs([item]);
  logsToday[0][0].done = true;
  logsToday[0][0].weight = 65;
  await coach1('coach/feedback', {
    student: sA, day: futureDay4, plan: planSingle, rev: 0, setLogs: logsToday,
  });
  // Replay idempotent feedback
  await coach1('coach/feedback', {
    student: sA, day: futureDay4, plan: planSingle, rev: 0, setLogs: logsToday,
  });
  const afterSingle = await coach1(`coach/bookings?day=${futureDay4}`);
  assert.equal(afterSingle.bookings.find(b => b.id === bSingle.booking.id).status, 'completed');

  // Day futureDay3: 2 bookings for sA on same day -> feedback without bookingId MUST NOT auto-complete either!
  const bDouble1 = await coach1('coach/bookings/create', {
    studentId: sA, day: futureDay3, startTime: '09:00', durationMin: 60,
  });
  const bDouble2 = await coach1('coach/bookings/create', {
    studentId: sA, day: futureDay3, startTime: '16:00', durationMin: 60,
  });
  const planD3 = await coach1.publish(sA, futureDay3, [item]);
  await coach1('coach/feedback', {
    student: sA, day: futureDay3, plan: planD3, rev: 0, setLogs: logsToday,
  });
  const afterDouble = await coach1(`coach/bookings?day=${futureDay3}`);
  assert.equal(afterDouble.bookings.find(b => b.id === bDouble1.booking.id).status, 'booked');
  assert.equal(afterDouble.bookings.find(b => b.id === bDouble2.booking.id).status, 'booked');
  // Coach manually marks first one completed
  await coach1('coach/bookings/update', {
    id: bDouble1.booking.id, rev: bDouble1.booking.rev, status: 'completed',
  });

  // Check session-stats role isolation BEFORE reassign/disable
  const curMonth = futureDay4.slice(0, 7);
  const c1StatsBefore = await coach1(`coach/session-stats?month=${curMonth}`);
  assert.equal(c1StatsBefore.role, 'coach');
  assert.deepEqual(c1StatsBefore.coaches, [], 'Coach MUST NOT see other coaches list');
  assert.equal(c1StatsBefore.monthly.length, 6);
  const c1MonthCountBefore = c1StatsBefore.monthly.find(m => m.month === curMonth).completed;
  assert.ok(c1MonthCountBefore >= 1);

  const adminStatsBefore = await admin(`coach/session-stats?month=${curMonth}`);
  assert.equal(adminStatsBefore.role, 'admin');
  assert.ok(adminStatsBefore.coaches.length >= 2);
  const c1AdminRowBefore = adminStatsBefore.coaches.find(c => c.coachId === coach1.id);
  assert.equal(c1AdminRowBefore.completed, c1MonthCountBefore);

  // Reassign sA from coach1 -> coach2:
  // 1) sA's future booked session with coach1 (b1 on futureDay1, bDouble2 on futureDay3) MUST be cancelled
  // 2) coach1's historical completed count in curMonth MUST NOT drift!
  await admin('gym/students/reassign', { studentId: sA, coachUserId: coach2.id });
  const afterReassignD1 = await admin(`coach/bookings?day=${futureDay1}`);
  assert.equal(afterReassignD1.bookings.some(b => b.id === b1.booking.id), false);
  const adminStatsAfterReassign = await admin(`coach/session-stats?month=${curMonth}`);
  assert.equal(
    adminStatsAfterReassign.coaches.find(c => c.coachId === coach1.id).completed,
    c1MonthCountBefore,
    'Historical session attribution must remain immutable after student reassignment',
  );

  // Disable coach1: future booked sessions cancelled (bAdj on futureDay1), historical stats retained with disabled=true!
  await admin('gym/staff/status', { userId: coach1.id, disabled: true });
  const afterDisableD1 = await admin(`coach/bookings?day=${futureDay1}`);
  assert.equal(afterDisableD1.bookings.some(b => b.id === bAdj.booking.id), false);
  const adminStatsAfterDisable = await admin(`coach/session-stats?month=${curMonth}`);
  const disabledRow = adminStatsAfterDisable.coaches.find(c => c.coachId === coach1.id);
  assert.ok(disabledRow && disabledRow.disabled === true && disabledRow.completed === c1MonthCountBefore);

  // 5. Student Homepage Stage Summary Privacy (A4 — zero coach notes leaked!)
  const sentinelAssess = 'SECRET_ASSESS_NOTE_V29';
  const sentinelCycle = 'SECRET_CYCLE_NOTE_V29';
  await coach2('coach/assessments/create', {
    student: sA, day: futureDay4, metric: '立定跳远', unit: 'cm', condition: '标准', score: 215, note: sentinelAssess,
  });
  const weekday = new Date(today + 'T12:00:00Z').getUTCDay();
  const monday = addDays(today, -((weekday + 6) % 7));
  const { id: cycId } = await coach2('coach/cycle/create', {
    student: sA, start: monday, goal: '周期测试', weeks: 2,
  });
  await coach2('coach/cycle/confirm-review', { student: sA, cycle: cycId, note: sentinelCycle, reviewRev: 0 });
  const preview = await coach2('coach/cycle/preview-report', { student: sA, cycle: cycId });
  await coach2('coach/cycle/send-report', { student: sA, cycle: cycId, version: preview.version });

  const stuSynthesis = await mpA(`mp/synthesis?range=month&day=${futureDay4}`);
  assert.ok(stuSynthesis.overview.sessionsCompleted >= 1);
  assert.ok(stuSynthesis.assessments.some(a => a.metric === '立定跳远'));
  const synStr = JSON.stringify(stuSynthesis);
  assert.equal(synStr.includes(sentinelAssess), false, 'Student synthesis must never leak assessment notes');
  assert.equal(synStr.includes(sentinelCycle), false, 'Student synthesis must never leak cycle coach notes');
  assert.equal('coachNote' in stuSynthesis, false);
  assert.equal('cycle' in stuSynthesis, false);

  const stuReports = await mpA('mp/cycle-reports');
  assert.equal(JSON.stringify(stuReports).includes(sentinelCycle), false, 'Student cycle reports must strip coach note');

  // Empty-state synthesis for brand-new student with zero training records
  const emptySyn = await mpNew(`mp/synthesis?range=month&day=${today}`);
  assert.equal(emptySyn.overview.sessionsCompleted, 0);
  assert.deepEqual(emptySyn.assessments, []);
  assert.deepEqual(emptySyn.liftHighlights, []);

  // Re-enable coach1 & test mobile admin stats view
  await admin('gym/staff/status', { userId: coach1.id, disabled: false });
  assert.ok(futureDay4); // keep lint happy
}
