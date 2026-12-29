import { planToTemplateItems } from './floor.mjs';
import { resolveDayState, checkPlanInstance, checkReopen } from './workout.mjs';
import { randomUUID } from 'node:crypto';
import { cycles } from './cycles.mjs';
import { assessments } from './assessments.mjs';
import { computeSessionMetrics } from './strength.mjs';
import {
  check as requireValue,
  requireActiveCoach,
  issueStudentBindCode,
  issueGymJoinCode,
  unbindStudentAccount,
  revokeUserSessions,
} from './auth.mjs';
import { normalizeStudentProfile, decodeJson as decode } from './profile-pain.mjs';
import { profileRevision, requirePrimaryCoach, requireStudent, visibleStudents } from './scope.mjs';
import { checkDay, computeStudentAnalytics, computeCoachOverview, plannedSetsFor } from './analytics.mjs';
import { completedTargetSetsFor } from './training-metrics.mjs';
import { aliasMaps, canonicalItems, canonicalTests, handleAliases } from './aliases.mjs';
import { stageSummary } from './stage-summary.mjs';
import { computeTrainingSynthesis } from './synthesis.mjs';
import { cancelFutureBookingsForStudent, handleCoachBookings } from './bookings.mjs';

export async function gymCoaches(db, gymId) {
  const rows = await db.all(
    `SELECT u.id, u.display_name, g.role FROM gym_staff g JOIN users u ON u.id=g.user_id
     WHERE g.gym_id=? AND g.disabled=0 AND u.disabled=0 ORDER BY u.id`,
    gymId,
  );
  return rows.map(row => ({ id: row.id, displayName: row.display_name, role: row.role }));
}

function cleanName(value) {
  requireValue(
    typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 60,
    '名称须为 1–60 个字',
  );
  return value.trim();
}

function readCoachQuery(url) {
  const query = {};
  if (url.searchParams.has('student')) query.student = Number(url.searchParams.get('student'));
  if (url.searchParams.has('cycle')) query.cycle = url.searchParams.get('cycle') || '';
  if (url.searchParams.has('idx')) query.idx = Number(url.searchParams.get('idx'));
  return query;
}

const CYCLE_GET_ACTIONS = new Set(['list', 'load', 'review', 'preview-report']);

function weeklyGoal(goal) {
  requireValue(Number.isInteger(goal) && goal >= 1 && goal <= 7, '周目标须为 1 至 7');
  return goal;
}

export async function saveProfile(db, student, body, options = {}) {
  const allowGoalEdit = options.allowGoalEdit !== false;
  const goal = weeklyGoal(body.weeklyGoal === undefined ? student.weekly_goal : body.weeklyGoal);
  const current = decode(student.profile);
  let profile = current;
  if (body.profile !== undefined) {
    requireValue(
      body.profile === null || (typeof body.profile === 'object' && !Array.isArray(body.profile)),
      '档案格式错误',
    );
    if (body.profile === null) {
      if (!allowGoalEdit && (current?.primaryGoal || current?.goalTags?.length)) {
        profile = normalizeStudentProfile({
          primaryGoal: current.primaryGoal ?? '',
          goalTags: current.goalTags ?? [],
        });
      } else {
        profile = null;
      }
    } else {
      const incoming = { ...body.profile };
      if (!allowGoalEdit) {
        delete incoming.goalTags;
        delete incoming.primaryGoal;
      }
      profile = normalizeStudentProfile({ ...current, ...incoming });
    }
  }
  const profileRev = profileRevision({ id: student.id, weekly_goal: goal, profile });
  if (body.profileRev !== undefined) {
    requireValue(
      body.profileRev === profileRevision(student) || profileRev === profileRevision(student),
      '档案已在另一端修改，请刷新后继续',
      409,
    );
  }
  await db.run(
    'UPDATE students SET profile=?,weekly_goal=? WHERE gym_id=? AND id=?',
    profile ? JSON.stringify(profile) : null,
    goal,
    student.gym_id,
    student.id,
  );
  return { id: student.id, profile, weeklyGoal: goal, profileRev };
}

export async function coachTools(db, route, body, url, post, session) {
  const { one, all, run } = db;
  const gymId = session.activeGymId;
  const coachId = session.user.id;
  const admin = session.isSuperadmin || session.gymRole === 'gym_admin';
  const query = readCoachQuery(url);
  const input = post ? body : query;
  if (
    route === '/api/coach/session-stats' ||
    route === '/api/coach/bookings' ||
    route.startsWith('/api/coach/bookings/')
  ) {
    return handleCoachBookings(db, route, body, url, post, session);
  }
  if (route === '/api/students' && post) {
    const coach = admin ? (body.coachUserId ?? coachId) : coachId;
    await requireActiveCoach(db, gymId, coach);
    const goal = weeklyGoal(body.weeklyGoal ?? session.activeGym.defaultWeeklyGoal);
    const id = await db.insertReturningId(
      'INSERT INTO students(gym_id,coach_user_id,name,weekly_goal,created_at) VALUES(?,?,?,?,?)',
      gymId,
      coach,
      cleanName(body.name),
      goal,
      new Date().toISOString(),
    );
    return { id };
  }
  if (route === '/api/coach/gym-join-code' && post) return issueGymJoinCode(db, session, body.coachUserId);
  if (route === '/api/coach/gym-coaches' && !post) {
    return { coaches: await gymCoaches(db, gymId) };
  }
  if (route === '/api/coach/student/coaches' && post) {
    const student = await requireStudent(db, session, body.student);
    requirePrimaryCoach(session, student);
    requireValue(Array.isArray(body.coachUserIds) && body.coachUserIds.every(Number.isSafeInteger),
      '教练列表无效');
    const ids = [...new Set(body.coachUserIds)].filter(id => id !== student.coach_user_id);
    for (const id of ids) await requireActiveCoach(db, gymId, id);
    await run('DELETE FROM student_coaches WHERE gym_id=? AND student_id=?', gymId, student.id);
    const created = new Date().toISOString();
    for (const id of ids) {
      await run(
        'INSERT INTO student_coaches(student_id,coach_user_id,gym_id,created_at) VALUES(?,?,?,?)',
        student.id, id, gymId, created,
      );
    }
    return { student: student.id, coachUserIds: ids };
  }
  if (route === '/api/coach/student/bind-code' && post) {
    await requireStudent(db, session, body.student);
    return issueStudentBindCode(db, session, body.student);
  }
  if (route === '/api/coach/student/unbind' && post) {
    requirePrimaryCoach(session, await requireStudent(db, session, body.student));
    return unbindStudentAccount(db, session, body.student);
  }
  if (route === '/api/coach/student/archive' && post) {
    requireValue(typeof body.archived === 'boolean', '归档状态无效');
    const student = await requireStudent(db, session, body.student, true);
    requirePrimaryCoach(session, student);
    const conflict = !body.archived && student.archived && student.user_id != null && await one(
      'SELECT id FROM students WHERE gym_id=? AND user_id=? AND archived=0 AND id<>?',
      gymId, student.user_id, student.id,
    );
    await run(
      'UPDATE students SET archived=?,user_id=? WHERE gym_id=? AND id=?',
      Number(body.archived),
      conflict ? null : student.user_id,
      gymId,
      student.id,
    );
    if (body.archived) {
      await cancelFutureBookingsForStudent(db, gymId, student.id);
      await run(
        'DELETE FROM bind_codes WHERE gym_id=? AND student_id=? AND used_at IS NULL',
        gymId,
        student.id,
      );
      if (student.user_id != null) {
        const other = await one(
          `SELECT s.id FROM students s JOIN gyms g ON s.gym_id=g.id
           WHERE s.user_id=? AND s.archived=0 AND g.status='active' LIMIT 1`,
          student.user_id,
        );
        if (!other) await revokeUserSessions(db, student.user_id, 'mp_student', gymId);
      }
    }
    return { id: student.id, archived: body.archived, unboundDueToConflict: Boolean(conflict) };
  }
  if (route === '/api/coach/student/update' && post) {
    const student = await requireStudent(db, session, body.student);
    const name = body.name === undefined ? student.name : cleanName(body.name);
    const goal = weeklyGoal(body.weeklyGoal === undefined ? student.weekly_goal : body.weeklyGoal);
    requireValue(
      body.profileRev === undefined || body.profileRev === profileRevision(student) || goal === student.weekly_goal,
      '档案已在另一端修改，请刷新后继续',
      409,
    );
    await run(
      'UPDATE students SET name=?,weekly_goal=? WHERE gym_id=? AND id=?',
      name,
      goal,
      gymId,
      student.id,
    );
    const nextRev = profileRevision({ id: student.id, weekly_goal: goal, profile: decode(student.profile) });
    return { id: student.id, name, weeklyGoal: goal, profileRev: nextRev };
  }
  if (route === '/api/coach/profile') {
    const person = await requireStudent(db, session, input.student);
    return post
      ? saveProfile(db, person, body)
      : { id: person.id, profile: decode(person.profile), weeklyGoal: person.weekly_goal, profileRev: profileRevision(person) };
  }
  if (route.startsWith('/api/coach/assessments/')) return assessments(db, route, body, url, post, session);
  if (route.startsWith('/api/coach/aliases')) {
    const action = route.slice('/api/coach/aliases/'.length);
    return handleAliases(db, action, post ? body : Object.fromEntries(url.searchParams), post, session);
  }
  if (route.startsWith('/api/coach/stage-summary/')) {
    const action = route.slice('/api/coach/stage-summary/'.length);
    return stageSummary(db, action, post ? body : Object.fromEntries(url.searchParams), post, session);
  }
  if (route.startsWith('/api/coach/cycle/')) {
    const action = route.slice('/api/coach/cycle/'.length);
    requireValue(post || CYCLE_GET_ACTIONS.has(action), '该操作仅支持 POST', 405);
    return cycles(db, action, input, await requireStudent(db, session, input.student));
  }
  const day = url.searchParams.get('day');
  if (route === '/api/coach/overview' && !post) {
    return computeCoachOverview(db, session, day, Number(url.searchParams.get('churnDays') ?? 7));
  }
  if (route === '/api/coach/student/analytics' && !post) {
    return computeStudentAnalytics(
      db,
      await requireStudent(db, session, query.student),
      url.searchParams.get('range') ?? 'month',
      day,
    );
  }
  if (route === '/api/coach/student/synthesis') {
    requireValue(!post, '仅支持读取', 405);
    const student = await requireStudent(db, session, query.student);
    const { name, logoUrl, slogan } = session.activeGym;
    return computeTrainingSynthesis(db, student, {
      startDay: url.searchParams.get('start'),
      endDay: url.searchParams.get('end'),
      cycleId: query.cycle,
      gymBrand: { name, logoUrl, slogan },
    });
  }
  if (route === '/api/coach/personal-report' && !post) {
    const id = query.student,
      start = url.searchParams.get('start'),
      end = url.searchParams.get('end');
    checkDay(start);
    checkDay(end);
    requireValue(start <= end, '结束日期应在开始日期之后');
    const student = await requireStudent(db, session, id);
    const aliases = await aliasMaps(db, gymId);
    const plans = await all(
      `SELECT p.day,p.kind,p.items,f.sets,f.set_logs,f.rpe FROM plans p LEFT JOIN feedback f ON f.plan=p.id
       WHERE p.owner=? AND p.day BETWEEN ? AND ?
         AND p.rev=(SELECT MAX(q.rev) FROM plans q WHERE q.owner=p.owner AND q.day=p.day) ORDER BY p.day`,
      id,
      start,
      end,
    );
    const e1rmByKey = new Map();
    let totalVolumeRaw = 0;
    const sessions = plans.map((p) => {
      const items = canonicalItems(decode(p.items), aliases.exercise);
      const setLogs = p.set_logs ? decode(p.set_logs) : null;
      const metrics = setLogs ? computeSessionMetrics(items, setLogs) : null;
      const volumeKg = metrics && metrics.totalVolumeKg > 0 ? metrics.totalVolumeKg : null;
      if (volumeKg != null) totalVolumeRaw += volumeKg;
      if (metrics) {
        items.forEach((item, idx) => {
          const ex = metrics.exercises[idx];
          if (ex?.bestE1rmKg == null) return;
          const key = p.day + '\0' + item.name;
          const prev = e1rmByKey.get(key);
          if (!prev || ex.bestE1rmKg > prev.e1rmKg) {
            e1rmByKey.set(key, {
              day: p.day,
              exercise: item.name,
              rawName: item.rawName ?? item.name,
              e1rmKg: ex.bestE1rmKg,
              volumeKg: ex.volumeKg,
            });
          }
        });
      }
      return {
        day: p.day,
        kind: p.kind,
        total: plannedSetsFor(p.kind, items),
        done: completedTargetSetsFor(p.kind, items, decode(p.sets)),
        completed: p.sets != null,
        rpe: p.rpe,
        volumeKg,
      };
    });
    const e1rmSeries = Array.from(e1rmByKey.values()).sort(
      (a, b) => a.exercise.localeCompare(b.exercise, 'zh-CN') || a.day.localeCompare(b.day),
    );
    const totalVolumeKg = totalVolumeRaw > 0 ? Math.round(totalVolumeRaw * 10) / 10 : null;
    const scores = await all(
      `SELECT day,metric,unit,score,condition,note FROM assessments
       WHERE student=? AND day BETWEEN ? AND ? ORDER BY metric,unit,condition,day`,
      id,
      start,
      end,
    );
    return {
      student: { id, name: student.name }, start, end, sessions,
      scores: canonicalTests(scores, aliases.assessment), totalVolumeKg, e1rmSeries,
    };
  }

  const teamScope = admin ? 'gym_id=?' : 'gym_id=? AND coach_user_id=?';
  const params = admin ? [gymId] : [gymId, coachId];
  const memberIds = async () => new Set((await visibleStudents(db, session)).map((s) => s.id));
  const resource = route.match(/^\/api\/coach\/(teams|templates)(?:\/(list|create|update|delete))?$/);
  if ((resource || route === '/api/coach/resources') && !post) {
    requireValue(!resource?.[2] || resource[2] === 'list', '接口不存在', 404);
    const result = {};
    if (resource?.[1] !== 'templates') {
      const known = await memberIds();
      const rows = await all(
        'SELECT * FROM training_teams WHERE ' + teamScope + ' ORDER BY name,id',
        ...params,
      );
      result.teams = rows.map((t) => ({
        id: t.id,
        name: t.name,
        gymId,
        coachUserId: t.coach_user_id,
        members: decode(t.members).filter((id) => known.has(id)),
      }));
    }
    if (resource?.[1] !== 'teams') {
      const rows = await all('SELECT * FROM training_templates WHERE gym_id=? ORDER BY name,id', gymId);
      result.templates = rows.map((t) => ({
        id: t.id,
        name: t.name,
        gymId,
        createdBy: t.created_by,
        shared: Boolean(t.shared),
        items: decode(t.items),
      }));
    }
    return result;
  }
  if (resource && post) {
    const [, type, action = 'create'] = resource;
    requireValue(action !== 'list', '接口不存在', 404);
    const creating = action === 'create';
    if (type === 'teams') {
      const id = creating ? randomUUID() : (body.team ?? body.id ?? '');
      if (action === 'delete') {
        const deleted = await one(
          'DELETE FROM training_teams WHERE ' + teamScope + ' AND id=? RETURNING id',
          ...params,
          id,
        );
        requireValue(deleted, '团队不存在', 404);
        return { deleted: id };
      }
      const name = cleanName(body.name);
      requireValue(
        Array.isArray(body.members) && body.members.length > 0 && body.members.length <= 200,
        '请选择 1–200 名学员',
      );
      const members = [...new Set(body.members)];
      const known = await memberIds();
      requireValue(
        members.every((id) => known.has(id)),
        '无权访问该学员',
        403,
      );
      if (creating)
        await run(
          'INSERT INTO training_teams(id,gym_id,coach_user_id,name,members) VALUES(?,?,?,?,?)',
          id,
          gymId,
          coachId,
          name,
          JSON.stringify(members),
        );
      else {
        const saved = await one(
          'UPDATE training_teams SET name=?,members=? WHERE ' + teamScope + ' AND id=? RETURNING id',
          name,
          JSON.stringify(members),
          ...params,
          id,
        );
        requireValue(saved, '团队不存在', 404);
      }
      return { id, name, members };
    }
    const id = creating ? randomUUID() : (body.template ?? body.id ?? '');
    const existing = creating
      ? null
      : await one('SELECT * FROM training_templates WHERE id=? AND gym_id=?', id, gymId);
    requireValue(creating || existing, '模板不存在', 404);
    if (action === 'delete') {
      await run('DELETE FROM training_templates WHERE id=? AND gym_id=?', id, gymId);
      return { deleted: id };
    }
    const name = cleanName(body.name ?? existing?.name);
    let items = decode(existing?.items);
    if (creating || body.student !== undefined || body.day !== undefined) {
      const student = await requireStudent(db, session, body.student);
      checkDay(body.day);
      const source = body.source ?? 'draft';
      requireValue(['draft', 'plan'].includes(source), '模板来源无效');
      requireValue(body.includeLoad === undefined || typeof body.includeLoad === 'boolean', '重量保留标记无效');
      if (source === 'plan') {
        const state = await resolveDayState(db, student.id, body.day);
        const { latestPlan: plan, feedback, workout, reopenMeta } = state;
        requireValue(plan && body.plan === plan.id &&
          (body.feedbackId === undefined || body.feedbackId === feedback?.id), '训练计划已更新，请刷新', 409);
        checkPlanInstance(plan, body);
        checkReopen(state, body);
        items = planToTemplateItems(reopenMeta?.items ?? decode(plan.items),
          reopenMeta ? workout.setLogs : decode(feedback?.set_logs) ?? workout?.setLogs, body.includeLoad);
        requireValue(items.length > 0, '没有可保存的动作');
      } else {
        const draft = await one('SELECT items FROM drafts WHERE owner=? AND day=?', student.id, body.day);
        requireValue(draft, '请先保存草稿');
        items = decode(draft.items);
      }
    }
    if (creating)
      await run(
        'INSERT INTO training_templates(id,gym_id,created_by,name,items) VALUES(?,?,?,?,?)',
        id,
        gymId,
        coachId,
        name,
        JSON.stringify(items),
      );
    else
      await run(
        'UPDATE training_templates SET name=?,items=? WHERE id=? AND gym_id=?',
        name,
        JSON.stringify(items),
        id,
        gymId,
      );
    return { id, name, items };
  }
  if ((route === '/api/coach/distribute' && post) || (route === '/api/coach/report' && !post)) {
    let members;
    if (post && body.members !== undefined) {
      members = body.members;
      requireValue(body.team === undefined, '请选择分组或临时名单之一');
      requireValue(
        Array.isArray(members) && members.length >= 1 && members.length <= 200 &&
          members.every(Number.isSafeInteger) && new Set(members).size === members.length,
        '临时名单须包含 1–200 个不重复的学员编号',
      );
      const known = await memberIds();
      requireValue(members.every(id => known.has(id)), '无法访问名单中的学员', 403);
    } else {
      const teamId = post ? body.team : url.searchParams.get('team');
      if (post) requireValue(typeof teamId === 'string' && teamId.trim(), '请选择分组或临时名单');
      const team = await one(
        'SELECT members FROM training_teams WHERE ' + teamScope + ' AND id=?',
        ...params,
        teamId || '',
      );
      requireValue(team, '团队不存在', 404);
      const known = await memberIds();
      members = decode(team.members).filter(id => known.has(id));
    }
    if (post) {
      checkDay(body.day);
      const template = await one(
        'SELECT items FROM training_templates WHERE gym_id=? AND id=?',
        gymId,
        body.template || '',
      );
      requireValue(template, '请选择训练模板');
      const published = [];
      const skipped = [];
      for (const id of members) {
        const items = JSON.stringify(decode(template.items).map((x) => ({ ...x, id: randomUUID() })));
        const occupied = await one('SELECT id FROM plans WHERE owner=? AND day=? LIMIT 1', id, body.day);
        if (occupied) {
          skipped.push(id);
          continue;
        }
        const inserted = await one(
          'INSERT INTO drafts(owner,day,rev,items) VALUES(?,?,1,?) ON CONFLICT(owner,day) DO NOTHING RETURNING owner',
          id,
          body.day,
          items,
        );
        if (!inserted) {
          skipped.push(id);
          continue;
        }
        await db.insertPlan(id, body.day, 1, items);
        published.push(id);
      }
      return { published, skipped };
    }

    const day = url.searchParams.get('day');
    checkDay(day);
    const start = new Date(day);
    start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
    const end = new Date(start);
    end.setUTCDate(end.getUTCDate() + 6);
    const first = start.toISOString().slice(0, 10);
    const last = end.toISOString().slice(0, 10);
    if (!members.length) return { first, last, rows: [], planned: 0, submitted: 0, mean: null };
    const placeholders = members.map(() => '?').join(',');
    const records = await all(
      `SELECT s.name,p.owner,p.day,p.kind,p.items,f.rpe,f.sets,f.note FROM plans p JOIN students s ON s.id=p.owner
       LEFT JOIN feedback f ON f.plan=p.id WHERE s.gym_id=? AND p.owner IN (${placeholders}) AND p.day BETWEEN ? AND ?
       AND p.rev=(SELECT MAX(q.rev) FROM plans q WHERE q.owner=p.owner AND q.day=p.day) ORDER BY p.day,s.name,p.owner`,
      gymId,
      ...members,
      first,
      last,
    );
    const rows = records.map((r) => {
      const items = decode(r.items);
      return {
        name: r.name,
        student: r.owner,
        day: r.day,
        exercises: items.map(item => item.name).join('、'),
        planned: plannedSetsFor(r.kind, items),
        done: completedTargetSetsFor(r.kind, items, decode(r.sets)),
        completed: r.sets != null,
        rpe: r.rpe,
        note: r.note,
      };
    });
    const ratings = rows.filter((r) => r.rpe != null);
    return {
      first,
      last,
      rows,
      planned: rows.length,
      submitted: rows.filter((r) => r.completed).length,
      mean: ratings.length
        ? Math.round((ratings.reduce((s, r) => s + r.rpe, 0) * 10) / ratings.length) / 10
        : null,
    };
  }

  requireValue(false, '接口不存在', 404);
}
