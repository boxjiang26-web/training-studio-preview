import { isDeepStrictEqual } from 'node:util';
import { check, mobileCoachSession, resolveSession, rethrowConflict, handleAuthRoute } from './auth.mjs';
import { handleGymRoute } from './gyms.mjs';
import { profileRevision, requireStudent, studentInfo, studentScope, visibleStudents } from './scope.mjs';
import {
  computeStudentAnalytics, detectSessionPrs, checkDay, shift,
  trainingHistoryFor, timedSeconds, recentRecords,
} from './analytics.mjs';
import http from 'node:http';
import catalog from './catalog.json' with { type: 'json' };
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { studentReports } from './cycle-reports.mjs';
import { publishedWeeks } from './cycles.mjs';
import { coachTools, gymCoaches, saveProfile } from './coach-tools.mjs';
import {
  buildStudentSynthesis,
  handleStudentBookings,
  recordFeedbackAttributionAndCompleteBooking,
} from './bookings.mjs';
import { extractPrescriptionItems, mutateFloor, recordFloor, replaceFloorExercise, startFrom } from './floor.mjs';
import { plannedSetsForItem } from './training-metrics.mjs';
import { hasFloorOverlay, cleanupBrokenGroups } from '../shared/strength-calc.ts';
import { checkWorkoutRevision, hasStartedWorkout, publishDay, saveWorkout, resolveDayState, planInfo, checkPlanInstance, checkReopen, reopenFeedback, cancelReopen } from './workout.mjs';
import { allowPreview } from './preview-access.mjs';
import { openExerciseMedia, serveExerciseMedia, serveGif } from './exercise-media.mjs';
import {
  computeSessionMetrics,
  handleCustomExercises,
  listCustomExercises,
  normalizePlanItems,
  normalizeSetLogs,
} from './strength.mjs';
import { handleReadiness, isLowReadiness } from './readiness.mjs';
import { decodeJson, isPainAlert, normalizePainFlags } from './profile-pain.mjs';

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_MOVES = ['徒手深蹲', '髋部拉伸', '俯卧撑', '平板支撑', '弹力带划船'];
const STATIC_FILES = {
  '/index.html': { file: 'index.html', contentType: 'text/html; charset=utf-8' },
  '/': { file: 'index.html', contentType: 'text/html; charset=utf-8' },
  '/app.js': { file: 'dist/app.js', contentType: 'text/javascript; charset=utf-8' },
  '/style.css': { file: 'style.css', contentType: 'text/css; charset=utf-8' },
  '/workout.css': { file: 'workout.css', contentType: 'text/css; charset=utf-8' },
  '/theme.css': { file: 'theme.css', contentType: 'text/css; charset=utf-8' },
  '/icon.png': { file: 'icon.png', contentType: 'image/png' },
  '/hero-atmosphere.jpg': { file: 'hero-atmosphere.jpg', contentType: 'image/jpeg' },
  '/muscle-sculpture-dual.jpg': { file: 'muscle-sculpture-dual.jpg', contentType: 'image/jpeg' },
  '/favicon.ico': { file: 'icon.png', contentType: 'image/png' },
};

const catalogById = new Map(catalog.map((row) => [row.id, row]));
const catalogNames = new Set(catalog.map((row) => row.name));
const builtinNames = new Set([...DEFAULT_MOVES, ...catalogNames]);
const MAX_PLAN_BODY_BYTES = 524288;

const staticCache = new Map();

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function isJsonContentType(headerValue) {
  if (typeof headerValue !== 'string') return false;
  const mediaType = headerValue.split(';', 1)[0].trim().toLowerCase();
  return mediaType === 'application/json';
}

function loadStaticAsset(fileName) {
  const fullPath = path.join(ROOT_DIR, '../web-coach', fileName);
  const stat = fs.statSync(fullPath);
  const cached = staticCache.get(fileName);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached;
  }
  const raw = fs.readFileSync(fullPath);
  const gzipped = zlib.gzipSync(raw, { level: zlib.constants.Z_BEST_SPEED });
  const etag = `"${sha256(raw).slice(0, 16)}"`;
  const entry = {
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    raw,
    gzipped,
    etag,
  };
  staticCache.set(fileName, entry);
  return entry;
}

function serveStaticAsset(pathname, req, res) {
  const target = Object.hasOwn(STATIC_FILES, pathname) && STATIC_FILES[pathname];
  check(Boolean(target), '页面不存在', 404);
  const asset = loadStaticAsset(target.file);
  res.setHeader('Content-Type', target.contentType);
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('ETag', asset.etag);
  res.setHeader('Vary', 'Accept-Encoding');

  if (req.headers['if-none-match'] === asset.etag) {
    res.statusCode = 304;
    res.end();
    return;
  }

  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  if (acceptEncoding.includes('gzip')) {
    res.setHeader('Content-Encoding', 'gzip');
    res.end(asset.gzipped);
    return;
  }

  res.end(asset.raw);
}

async function readJsonBody(req, pathname) {
  check(isJsonContentType(req.headers['content-type']), '请求格式无效', 415);
  if (pathname.startsWith('/api/mp/coach/')) {
    const target = mobileRoutes.get(pathname.slice('/api/mp/coach/'.length));
    if (target) pathname = '/api/' + target;
  }
  const training = pathname.endsWith('/feedback') || pathname.endsWith('/workout') ||
    pathname.endsWith('/adhoc/save') || pathname === '/api/draft' ||
    pathname === '/api/coach/floor/append' || pathname === '/api/coach/floor/mutate';
  const maxBytes = pathname.startsWith('/api/coach/cycle/') ? 2097152 : training ? MAX_PLAN_BODY_BYTES : 65536;
  const parts = [];
  let size = 0;

  for await (const chunk of req) {
    size += chunk.length;
    check(size <= maxBytes, '请求过大', 413);
    parts.push(chunk);
  }

  const rawText = Buffer.concat(parts).toString('utf8');
  if (!rawText) return {};
  try {
    return JSON.parse(rawText);
  } catch {
    check(false, '请求 JSON 格式无效', 400);
  }
}

const routes = new Set([
  '/api/me',
  '/api/students',
  '/api/calendar',
  '/api/day',
  '/api/readiness',
  '/api/publish',
  '/api/reschedule',
  '/api/replace-exercise',
]);
const routeGroups = {
  draft: ['', 'delete', 'copy', 'import-template'],
  mp: [
    'me',
    'profile',
    'calendar',
    'day',
    'readiness',
    'feedback',
    'workout',
    'analytics',
    'synthesis',
    'bookings',
    'bookings/create',
    'bookings/update',
    'bookings/cancel',
    'session-summary',
    'cycle-weeks',
    'cycle-reports',
    'exercises',
  ],
  'mp/auth': ['wechat-login', 'bind', 'switch-gym', 'logout'],
  'auth/coach': ['me', 'login', 'switch-gym', 'change-password', 'logout'],
  admin: ['gyms', 'gyms/status'],
  gym: ['settings', 'staff', 'staff/create', 'staff/attach', 'staff/status', 'staff/reset-password', 'students/reassign'],
  coach: [
    'feedback',
    'workout',
    'gym-join-code',
    'gym-coaches',
    'overview',
    'exercises',
    'exercises/delete',
    'resources',
    'distribute',
    'report',
    'personal-report',
    'profile',
  ],
  'coach/student': ['update', 'archive', 'analytics', 'synthesis', 'bind-code', 'unbind', 'coaches'],
  'coach/teams': ['', 'create', 'list', 'update', 'delete'],
  'coach/templates': ['', 'create', 'list', 'update', 'delete'],
  'coach/cycle': [
    'templates',
    'save-template',
    'create',
    'list',
    'load',
    'save',
    'copy',
    'delete',
    'publish',
    'review',
    'confirm-review',
    'preview-report',
    'send-report',
  ],
};
for (const [prefix, actions] of Object.entries(routeGroups)) {
  for (const action of actions) routes.add('/api/' + prefix + (action ? '/' + action : ''));
}

const mobileRoutes = new Map([
  ['me', 'me'], ['day', 'day'], ['workout', 'coach/workout'], ['feedback', 'coach/feedback'],
  ['replace-exercise', 'replace-exercise'], ['reschedule', 'reschedule'],
  ['bind-code', 'coach/student/bind-code'], ['readiness', 'readiness'],
  ['logout', 'auth/coach/logout'], ['switch-gym', 'auth/coach/switch-gym'],
  ['analytics', 'coach/student/analytics'],
  ['synthesis', 'coach/student/synthesis'],
  ['calendar', 'calendar'],
  ['students', 'students'],
  ['publish', 'publish'],
]);
for (const action of routeGroups.draft) {
  const path = action ? 'draft/' + action : 'draft';
  mobileRoutes.set(path, path);
}
for (const action of routeGroups.gym) {
  mobileRoutes.set('gym/' + action, 'gym/' + action);
}
const readOnlyMobile = new Set([
  'me', 'overview', 'analytics', 'synthesis', 'calendar', 'gym-coaches', 'resources', 'gym/staff', 'catalog',
  'bookings', 'session-stats',
]);
const postOnlyMobile = new Set([
  'floor/mutate', 'floor/start-from', 'feedback/reopen', 'feedback/reopen-cancel',
  'bookings/create', 'bookings/update', 'bookings/cancel',
  'readiness', 'bind-code', 'students', 'student/update', 'student/archive', 'student/unbind',
  'student/coaches', 'gym-join-code', 'publish', 'draft', 'draft/delete', 'draft/copy',
  'draft/import-template', 'exercises/delete', 'distribute',
  'templates/create', 'templates/update', 'templates/delete', 'teams/create', 'teams/update', 'teams/delete',
  'gym/staff/create', 'gym/staff/attach', 'gym/staff/status', 'gym/staff/reset-password', 'gym/students/reassign',
]);
const sharedCoachRoutes = [
  'overview', 'student/update', 'student/archive', 'student/unbind', 'student/coaches',
  'profile', 'gym-join-code', 'gym-coaches', 'exercises', 'exercises/delete', 'resources',
  'bookings', 'bookings/create', 'bookings/update', 'bookings/cancel', 'session-stats',
  'templates/create', 'templates/update', 'templates/delete',
  'teams/create', 'teams/update', 'teams/delete', 'distribute',
  'cycle/list', 'cycle/create', 'cycle/load', 'cycle/save', 'cycle/publish',
  'cycle/preview-report', 'cycle/send-report', 'cycle/confirm-review',
  'adhoc/save', 'floor/append', 'floor/mutate', 'floor/start-from', 'feedback/reopen', 'feedback/reopen-cancel', 'catalog',
  'assessments/history', 'assessments/create', 'assessments/update', 'assessments/delete',
  'aliases', 'aliases/preview', 'aliases/set', 'aliases/delete',
  'stage-summary/candidates', 'stage-summary/create', 'stage-summary/list', 'stage-summary/delete',
];
for (const action of sharedCoachRoutes) {
  routes.add('/api/coach/' + action);
  mobileRoutes.set(action, 'coach/' + action);
}
routes.add('/api/mp/coach/login');
for (const key of mobileRoutes.keys()) routes.add('/api/mp/coach/' + key);

async function calendarFor(db, sid, day, mp, includeHistory) {
  const end = shift(day, 6);
  const days = new Map();
  const published = await db.all(
    `SELECT p.day, p.rev, p.items, f.rpe, f.id AS feedback_id
     FROM plans p
     LEFT JOIN feedback f ON f.plan = p.id
     WHERE p.owner = ? AND p.day BETWEEN ? AND ?
       AND p.rev = (SELECT MAX(rev) FROM plans WHERE owner = p.owner AND day = p.day)`,
    sid,
    day,
    end,
  );
  const extractNames = (row) => decodeJson(row.items).map((item) => item.name);

  for (const row of published) {
    days.set(row.day, {
      day: row.day,
      names: extractNames(row),
      published: true,
      completed: row.feedback_id != null,
      revision: row.rev,
      rpe: row.rpe,
    });
  }

  if (!mp) {
    const drafts = await db.all(
      'SELECT day, rev, items FROM drafts WHERE owner = ? AND day BETWEEN ? AND ?',
      sid,
      day,
      end,
    );
    for (const draftRow of drafts) {
      const entry = days.get(draftRow.day) || { day: draftRow.day, published: false };
      if (!entry.completed && (entry.revision ?? 0) < draftRow.rev) {
        days.set(draftRow.day, { ...entry, dirty: true, names: extractNames(draftRow) });
      }
    }
  }

  const history = !mp || !includeHistory
    ? []
    : (
        await db.all(
          'SELECT p.day, p.items, f.rpe FROM feedback f JOIN plans p ON p.id = f.plan WHERE p.owner = ? ORDER BY p.day DESC',
          sid,
        )
      ).map((row) => ({ day: row.day, names: extractNames(row), rpe: row.rpe }));

  return { days: [...days.values()], history };
}

async function handleApi(db, url, body, isPost, req, res, exercises) {
  if (url.pathname.startsWith('/api/mp/coach/')) {
    check(body && typeof body === 'object' && !Array.isArray(body), '请求格式无效');
    if (url.pathname === '/api/mp/coach/login') {
      return handleAuthRoute(db, url.pathname, body, isPost, req, res);
    }
    const token = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization || '')?.[1];
    check(token, '请先登录教练账号', 401);
    const action = url.pathname.slice('/api/mp/coach/'.length);
    const target = mobileRoutes.get(action);
    check(target, '接口不存在', 404);
    if (postOnlyMobile.has(action)) check(isPost, '仅支持提交', 405);
    if (readOnlyMobile.has(action)) check(!isPost, '仅支持读取', 405);
    url.pathname = '/api/' + target;
    req = { headers: {}, mobileToken: mobileCoachSession(token) };
  }
  const route = url.pathname;
  check(body && typeof body === 'object' && !Array.isArray(body), '请求格式无效');
  if (route.startsWith('/api/auth/coach/') || route.startsWith('/api/mp/auth/'))
    return handleAuthRoute(db, route, body, isPost, req, res);
  if (route.startsWith('/api/admin/') || route.startsWith('/api/gym/'))
    return handleGymRoute(db, route, body, isPost, req);
  try {
    return await db.transaction(isPost, async (tx) => {
      const session = await resolveSession(tx, req);
      check(session, '请先登录', 401);
      const mp = route.startsWith('/api/mp/');
      check(session.channel === (mp ? 'mp_student' : 'web_coach'), '登录渠道无效', 403);
      check(session.activeGymId && session.activeGym?.status === 'active', '请选择有效场馆', 403);
      if (req.mobileToken && route === '/api/me') {
        const day = url.searchParams.get('day');
        checkDay(day);
        const roster = await mobileRoster(tx, session, day);
        const custom = await listCustomExercises(tx.all, session.activeGymId);
        return {
          user: session.user,
          gymRole: session.gymRole,
          customExercises: custom,
          coaches: await gymCoaches(tx, session.activeGymId),
          activeGym: session.activeGym,
          memberships: session.memberships,
          moves: [...new Set([...builtinNames, ...custom.map(item => item.name)])],
          ...roster,
        };
      }
      return businessRoute(tx, url, body, isPost, session, mp, exercises);
    });
  } catch (error) {
    rethrowConflict(error, '记录已存在，请刷新');
  }
}

async function mobileRoster(db, session, day) {
  const { where, params } = studentScope(session);
  const roster = await visibleStudents(db, session, true);
  const statuses = await db.all(
    `SELECT s.id,r.score,r.sleep,r.soreness,r.fatigue,
       p.id AS plan_id,f.id AS completed,w.set_logs,CASE WHEN w.rev IS NOT NULL THEN p.items END AS items
     FROM students s LEFT JOIN readiness r ON r.student=s.id AND r.day=?
     LEFT JOIN plans p ON p.owner=s.id AND p.day=?
       AND p.rev=(SELECT MAX(rev) FROM plans WHERE owner=s.id AND day=p.day)
     LEFT JOIN feedback f ON f.plan=p.id LEFT JOIN workout_progress w ON w.plan=p.id
     WHERE ${where} ORDER BY s.id DESC`,
    day, day, ...params,
  );
  const recent = await recentRecords(db, session, day);
  const byId = new Map(statuses.map(row => [row.id, row]));
  const summary = row => ({
    id: row.id,
    name: row.name,
    weeklyGoal: row.weekly_goal,
    coachUserId: row.coach_user_id,
    coachName: row.coach_name,
    profileRev: profileRevision(row),
    isMinor: Boolean(decodeJson(row.profile)?.isMinor),
    substituteCoaches: row.substituteCoaches,
    isSubstitute: row.isSubstitute,
    bound: row.user_id != null,
    activeBindCode: studentInfo(row).activeBindCode,
  });
  const archivedStudents = roster.filter(row => row.archived).map(summary);
  const students = await Promise.all(roster.filter(row => !row.archived).map(async student => {
    const row = byId.get(student.id);
    const profile = decodeJson(student.profile);
    const inProgress = Boolean(row.set_logs && !row.completed &&
      await hasStartedWorkout(db, student, day, row.items, row.set_logs));
    return {
      ...summary(student),
      status: !row.plan_id ? '未排课' : row.completed ? '已完成' : inProgress ? '训练中' : '待训练',
      inProgress,
      injuryTags: profile?.injuryTags ?? [],
      goalTags: profile?.goalTags ?? [],
      primaryGoal: profile?.primaryGoal ?? '',
      lowReadiness: row.score != null && isLowReadiness(row),
      readinessScore: row.score,
      ...recent(row.id),
    };
  }));
  return { students, archivedStudents };
}

async function businessRoute(db, url, body, isPost, session, mp, exercises) {
  const route = url.pathname;
  const { user, activeGym, activeGymId, memberships, activeMembership, gymRole, isSuperadmin } = session;
  if (route === '/api/me' && !isPost) {
    const coachFilter = url.searchParams.get('coachUserId');
    const rows = (await visibleStudents(db, session, true)).filter(
      (row) => !coachFilter || row.coach_user_id === Number(coachFilter) || row.substituteCoaches.some(coach => coach.id === Number(coachFilter)),
    );
    return {
      user,
      activeGym,
      memberships,
      gymRole,
      isSuperadmin,
      moves: DEFAULT_MOVES,
      customExercises: await listCustomExercises(db.all, activeGymId),
      students: rows.filter((s) => !s.archived).map(studentInfo),
      archivedStudents: rows.filter((s) => s.archived).map(studentInfo),
    };
  }
  if (route === '/api/coach/exercises' || route === '/api/coach/exercises/delete') {
    return handleCustomExercises(db, route, body, isPost, builtinNames, session);
  }
  if (route === '/api/coach/catalog') {
    check(!isPost, '仅支持读取', 405);
    const { coachCatalog, coachCatalogVersion } = exercises;
    return {
      catalogVersion: coachCatalogVersion,
      catalog: url.searchParams.get('version') === coachCatalogVersion ? null : coachCatalog,
      customExercises: await listCustomExercises(db.all, activeGymId),
    };
  }
  const floor = route === '/api/coach/adhoc/save' || route === '/api/coach/floor/append' ||
    route === '/api/coach/floor/mutate' || route === '/api/coach/floor/start-from';
  if (floor || route.startsWith('/api/coach/feedback/')) check(isPost, '临场记录仅支持 POST', 405);
  const coachRecording = floor || route === '/api/coach/workout' || route === '/api/coach/feedback' ||
    route.startsWith('/api/coach/feedback/');
  if ((route.startsWith('/api/coach/') && !coachRecording) || route === '/api/students')
    return coachTools(db, route, body, url, isPost, session);

  const requested = isPost ? body.student : url.searchParams.get('student');
  const sid = mp ? activeMembership.studentId : Number(requested);
  check(!mp || requested == null || Number(requested) === sid, '只能访问自己的档案', 403);
  const student = await requireStudent(db, session, sid);
  const gymBrand = { name: activeGym.name, logoUrl: activeGym.logoUrl, slogan: activeGym.slogan };
  const day = isPost
    ? route === '/api/draft/copy'
      ? body.targetDay
      : body.day
    : url.searchParams.get('day');
  if (mp) {
    if (route === '/api/mp/me' && !isPost) {
      const profile = decodeJson(student.profile);
      return {
        user,
        memberships,
        activeMembership,
        gymBrand,
        coachName: activeMembership.coachName,
        profile,
        isMinor: Boolean(profile?.isMinor),
        weeklyGoal: student.weekly_goal,
        profileRev: profileRevision(student),
        moves: DEFAULT_MOVES,
        customExercises: await listCustomExercises(db.all, activeGymId),
      };
    }
    if (route === '/api/mp/profile' && isPost) return saveProfile(db, student, body, { allowGoalEdit: false });
    if (route === '/api/mp/bookings' || route.startsWith('/api/mp/bookings/')) {
      return handleStudentBookings(db, route, body, url, isPost, session, student);
    }
    if (route === '/api/mp/synthesis' && !isPost) {
      return buildStudentSynthesis(db, student, url.searchParams.get('range') ?? 'month', day, gymBrand);
    }
    if (route === '/api/mp/exercises' && !isPost) {
      const { catalog, catalogVersion } = exercises;
      const name = url.searchParams.get('name');
      const customExercises = await listCustomExercises(db.all, activeGymId);
      if (name) {
        return {
          catalog: catalog.filter(row => row.name === name),
          customExercises: customExercises.filter(row => row.name === name),
          moves: DEFAULT_MOVES.filter(move => move === name),
        };
      }
      return {
        catalogVersion,
        catalog: url.searchParams.get('version') === catalogVersion ? null : catalog,
        moves: DEFAULT_MOVES,
        customExercises,
      };
    }
    if (route === '/api/mp/cycle-reports' && !isPost) return studentReports(db.all, student);
    if (route === '/api/mp/cycle-weeks' && !isPost) return publishedWeeks(db.all, student);
    if (route === '/api/mp/analytics' && !isPost)
      return computeStudentAnalytics(db, student, url.searchParams.get('range') ?? 'month', day);
  }
  const pathName = mp ? route.replace('/api/mp/', '/api/') : route;
  if (pathName === '/api/readiness') {
    check(mp || session.mobileCoach || !isPost, '仅学员或现场教练可提交晨起状态', 403);
    return handleReadiness(db, url, body, student, isPost);
  }
  checkDay(day);
  if (route === '/api/mp/session-summary' && !isPost) {
    return sessionSummary(db, student, day, gymBrand);
  }
  if (pathName === '/api/calendar' && !isPost) {
    return calendarFor(db, sid, day, mp, true);
  }

  if (pathName === '/api/day' && !isPost) {
    let overview;
    if (mp && url.searchParams.has('weekStart')) {
      const weekStart = url.searchParams.get('weekStart');
      checkDay(weekStart);
      const [calendar, readiness] = await Promise.all([
        calendarFor(db, sid, weekStart, true, false),
        handleReadiness(db, url, body, student, false, false),
      ]);
      overview = {
        me: {
          user,
          memberships,
          activeMembership,
          gymBrand,
          coachName: activeMembership.coachName,
          isMinor: Boolean(decodeJson(student.profile)?.isMinor),
        },
        days: calendar.days,
        today: readiness.today,
      };
    }
    const state = await resolveDayState(db, sid, day);
    const { draft, latestPlan: plan } = state;
    const reopened = !mp && state.phase === 'reopened';
    const fb = reopened ? null : state.feedback;
    const planItems = plan ? (reopened ? state.reopenMeta.items : decodeJson(plan.items)) : null;
    const setLogs = fb?.set_logs ? decodeJson(fb.set_logs) : null;
    const painFlags = fb?.pain_flags ? decodeJson(fb.pain_flags) : null;
    const studentProfile = decodeJson(student.profile);
    const history = await trainingHistoryFor(db, student, day, mp || session.mobileCoach ? planItems ?? [] : undefined, planItems ?? []);
    return {
      ...history,
      studentBodyWeightKg: studentProfile?.weightKg ?? null,
      ...(session.mobileCoach ? {
        ...(await recentRecords(db, session, day, sid))(sid),
        studentProfile,
        readiness: (await handleReadiness(db, url, body, student, false, false)).today,
        isSubstitute: gymRole === 'coach' && user.id !== student.coach_user_id,
      } : {}),
      ...(mp ? {
        overview,
        dayPlanIds: plan
          ? (await db.all('SELECT id FROM plans WHERE owner=? AND day=?', sid, day)).map(row => row.id)
          : [],
      } : {}),
      draft: !mp && draft ? { rev: draft.rev, items: decodeJson(draft.items) } : null,
      plan: plan ? planInfo(plan, planItems) : null,
      workout: plan && !fb ? state.workout : null,
      feedback: fb
        ? {
            id: fb.id,
            source: fb.source,
            submittedAt: fb.submitted_at,
            plan: fb.plan,
            rpe: fb.rpe,
            note: fb.note,
            ...(!mp ? { coachNote: fb.coach_note } : {}),
            sets: decodeJson(fb.sets),
            setLogs,
            painFlags,
            metrics: setLogs ? computeSessionMetrics(planItems, setLogs) : null,
          }
        : null,
    };
  }

  check(isPost, '接口不存在', 404);
  const state = await resolveDayState(db, sid, day);
  const { latestPlan: plan, draft, feedback: completed, reopenMeta } = state;
  const source = mp ? 'student' : 'coach';
  if (route === '/api/mp/workout' || route === '/api/coach/workout') {
    return saveWorkout(db, plan, body, source, state);
  }
  if (route === '/api/mp/feedback' || route === '/api/coach/feedback') {
    return submitFeedback(db, body, student, day, gymBrand, source, plan, session.user.id, state);
  }
  check(!mp, '接口不存在', 404);
  if (route === '/api/coach/feedback/reopen') return reopenFeedback(db, state, body, user.id);
  if (route === '/api/coach/feedback/reopen-cancel') return cancelReopen(db, state, body);
  if (state.phase === 'reopened') {
    check(['/api/coach/floor/mutate','/api/coach/floor/append','/api/replace-exercise'].includes(route),
      '该训练已重新打开，请刷新核对最新记录', 409);
    checkReopen(state, body);
  }
  if (floor) {
    check(!completed || reopenMeta, '本次训练已提交，不能覆盖记录', 409);
    if (route === '/api/coach/floor/mutate') {
      return mutateFloor(db, student, day, body, state, session, builtinNames);
    }
    if (route === '/api/coach/floor/start-from') return startFrom(db, session, student, day, body, state, builtinNames);
    const append = route === '/api/coach/floor/append';
    const result = await recordFloor(db, session, student, day, body, state, append, builtinNames);
    if (!result.setLogs) return result;
    const input = {
      plan: result.plan.id, setLogs: result.setLogs, rpe: body.rpe, note: body.note, coachNote: body.coachNote, bookingId: body.bookingId,
    };
    const saved = await submitFeedback(db, input, student, day, gymBrand, 'coach', result.plan, session.user.id);
    const feedback = await db.one('SELECT * FROM feedback WHERE plan=?', result.plan.id);
    return {
      ...saved,
      plan: result.plan,
      workout: null,
      feedback: {
        id: saved.id, plan: result.plan.id, source: 'coach', note: feedback.note, coachNote: feedback.coach_note,
        rpe: feedback.rpe, submittedAt: feedback.submitted_at, sets: decodeJson(feedback.sets),
        setLogs: result.setLogs, metrics: saved.metrics,
      },
    };
  }
  if (route === '/api/reschedule') {
    return reschedule(db, student, day, body);
  }
  if (route === '/api/replace-exercise') {
    check((reopenMeta || (!completed && plan?.kind === 'scheduled' && (!draft || draft.rev <= plan.rev))) && plan?.id === body.plan,
      '请先处理草稿或刷新计划', 409);
    checkPlanInstance(plan, body);
    check(body.workoutRev === undefined || body.workoutRev === (state.workout?.rev ?? 0), '进度已变化，请刷新', 409);
    const items = structuredClone(reopenMeta?.items ?? decodeJson(plan.items));
    check(Number.isInteger(body.index) && items[body.index], '动作位置无效');
    const custom = await db.all('SELECT name FROM custom_exercises WHERE gym_id=?', activeGymId);
    const allowed = new Set([...builtinNames, ...custom.map(row => row.name)]);
    check(allowed.has(body.name), '动作不存在');
    // Removing the last extra set clears the marker but still leaves an older draft.
    if (reopenMeta || hasFloorOverlay(items) || draft?.rev < plan.rev) {
      return replaceFloorExercise(db, student, day, body, plan, draft, items, reopenMeta);
    }
    const next = items.map((item, i) => i === body.index
      ? { ...item, id: randomUUID(), name: body.name }
      : item);
    const clean = normalizePlanItems(next, allowed, items);
    const updated = { rev: plan.rev + 1, items: JSON.stringify(clean) };
    await db.upsertDraft(sid, day, updated.rev, updated.items);
    await publishDay(db, student, day, updated, plan);
    return { rev: updated.rev };
  }
  if (route === '/api/publish') {
    check(draft && draft.rev === body.rev, '请先保存并刷新草稿', 409);
    check(!completed || plan.rev === draft.rev, '学员已完成本次训练，不能覆盖记录', 409);
    await publishDay(db, student, day, draft, plan);
    return { rev: draft.rev };
  }
  if (route === '/api/draft/delete') {
    check(body.rev === undefined || body.rev === (draft?.rev ?? 0), '草稿已更新，请刷新', 409);
    if (draft && draft.rev !== plan?.rev)
      await db.run('DELETE FROM drafts WHERE owner=? AND day=? AND rev=?', sid, day, draft.rev);
    return { deleted: Boolean(draft && draft.rev !== plan?.rev) };
  }
  check(!completed, '本次训练已提交，不能修改历史计划', 409);
  check(body.rev === (draft?.rev ?? 0), '草稿已更新，请刷新', 409);
  let raw = body.items;
  if (route === '/api/draft/copy') {
    checkDay(body.sourceDay);
    const source =
      (await db.one(
        `SELECT p.items, COALESCE(f.set_logs, w.set_logs) AS set_logs
         FROM plans p LEFT JOIN feedback f ON f.plan=p.id LEFT JOIN workout_progress w ON w.plan=p.id
         WHERE p.owner=? AND p.day=? ORDER BY p.rev DESC LIMIT 1`,
        sid,
        body.sourceDay,
      )) ?? (await db.one('SELECT items FROM drafts WHERE owner=? AND day=?', sid, body.sourceDay));
    check(source, '来源计划不存在', 404);
    raw = extractPrescriptionItems(decodeJson(source.items), decodeJson(source.set_logs));
  } else if (route === '/api/draft/import-template') {
    const template = await db.one(
      'SELECT items FROM training_templates WHERE gym_id=? AND id=?',
      activeGymId,
      body.templateId ?? '',
    );
    check(template, '模板不存在', 404);
    raw = decodeJson(template.items);
  } else check(route === '/api/draft', '接口不存在', 404);
  check(Array.isArray(raw) && raw.length > 0 && raw.length <= 50, '请检查动作、组数和训练量');
  const custom = await db.all('SELECT name FROM custom_exercises WHERE gym_id=?', activeGymId);
  const allowed = new Set([...builtinNames, ...custom.map((row) => row.name)]);
  const previous = route === '/api/draft' ? decodeJson(draft?.items ?? plan?.items) : null;
  const items = normalizePlanItems(raw, allowed, previous ?? []);
  const rev = Math.max(body.rev, plan?.rev ?? 0) + 1;
  await db.upsertDraft(sid, day, rev, JSON.stringify(items));
  return { rev, items };
}

async function reschedule(db, person, day, body) {
  const student = person.id;
  const { offset, following, version } = body;
  check(
    Number.isInteger(offset) && offset !== 0 && offset >= -365 && offset <= 365 && typeof following === 'boolean',
    '顺延或回退范围为 1–365 天',
  );
  const backward = offset < 0;
  const actionLabel = backward ? '回退' : '顺延';
  const rows = backward
    ? await db.all(
        `SELECT dates.day, d.rev, d.items, p.id AS plan, p.rev AS published,
          EXISTS(SELECT 1 FROM plans p2 JOIN feedback f ON f.plan=p2.id WHERE p2.owner=? AND p2.day=dates.day) AS completed,
          w.rev AS progress_rev, w.set_logs, CASE WHEN w.rev IS NOT NULL THEN p.items END AS targets
         FROM (SELECT day FROM drafts WHERE owner=?
               UNION SELECT day FROM plans WHERE owner=?) dates
         LEFT JOIN drafts d ON d.owner=? AND d.day=dates.day
         LEFT JOIN plans p ON p.owner=? AND p.day=dates.day
           AND p.rev=(SELECT MAX(rev) FROM plans WHERE owner=p.owner AND day=dates.day)
         LEFT JOIN workout_progress w ON w.plan=p.id
         ORDER BY dates.day ASC`,
        student, student, student, student, student,
      )
    : await db.all(
        `SELECT dates.day, d.rev, d.items, p.id AS plan, p.rev AS published,
          EXISTS(SELECT 1 FROM plans p2 JOIN feedback f ON f.plan=p2.id WHERE p2.owner=? AND p2.day=dates.day) AS completed,
          w.rev AS progress_rev, w.set_logs, CASE WHEN w.rev IS NOT NULL THEN p.items END AS targets
         FROM (SELECT day FROM drafts WHERE owner=? AND day>=?
               UNION SELECT day FROM plans WHERE owner=? AND day>=?) dates
         LEFT JOIN drafts d ON d.owner=? AND d.day=dates.day
         LEFT JOIN plans p ON p.owner=? AND p.day=dates.day
           AND p.rev=(SELECT MAX(rev) FROM plans WHERE owner=p.owner AND day=dates.day)
         LEFT JOIN workout_progress w ON w.plan=p.id
         ORDER BY dates.day DESC`,
        student, student, day, student, day, student, student,
      );
  for (const row of rows) {
    row.started = Boolean(
      row.progress_rev &&
        await hasStartedWorkout(db, person, row.day, row.targets, row.set_logs),
    );
  }
  const afterOnly = body.afterOnly === true;
  check(body.afterOnly === undefined || typeof body.afterOnly === 'boolean', '调整范围无效');
  check(!afterOnly || following, `仅${actionLabel}后续时请选择后续计划`);
  const cascade = body.cascade === true;
  check(body.cascade === undefined || typeof body.cascade === 'boolean', '调整选项无效');
  check(!cascade || !following, '请只选择一种调整方式');
  const step = backward ? -1 : 1;
  const destinations = new Map();
  if (cascade) {
    // Displace only consecutive occupied days along the shift direction. The first gap ends the chain.
    const byDay = new Map(rows.map((row) => [row.day, row]));
    const source = byDay.get(day);
    check(source && !source.completed, '当天没有可移动的计划或已完成训练', 409);
    let target = shift(day, offset);
    checkDay(target);
    destinations.set(day, target);
    while (byDay.has(target)) {
      check(!byDay.get(target).completed, target + ' 已完成训练，不能挪动。请选择其他目标日期。', 409);
      const next = shift(target, step);
      checkDay(next);
      destinations.set(target, next);
      target = next;
    }
  }
  const moving = rows.filter((row) => {
    if (cascade) return destinations.has(row.day);
    if (row.day < day) return false;
    if (row.completed || row.started) return false;
    return row.day === day ? !afterOnly : following;
  });
  if (afterOnly) {
    check(moving.length > 0, `所选日期之后没有未开始的计划可${actionLabel}`, 409);
  } else {
    const dayRow = moving.find((row) => row.day === day);
    check(dayRow, `当天没有可${actionLabel}的计划或训练已开始，请刷新`, 409);
    if (body.plan != null) check(dayRow.plan === body.plan, '计划已更新，请刷新', 409);
  }
  const dates = new Set(moving.map((row) => row.day));
  const occupied = new Set(rows.map((row) => row.day));
  const moves = moving.map((row) => {
    const to = destinations.get(row.day) ?? shift(row.day, offset);
    checkDay(to);
    check(!occupied.has(to) || dates.has(to), to + ' 已有安排，未移动任何计划', 409);
    return cascade ? { from: row.day, to, hasProgress: Boolean(row.started) } : { from: row.day, to };
  });
  const previewMoves = backward ? moves : [...moves].reverse();
  const digest = createHash('sha256')
    .update(JSON.stringify([student, day, offset, following, afterOnly, cascade, moving]))
    .digest('hex');
  if (!version) return { version: digest, moves: previewMoves };
  check(version === digest, '计划已变更，请重新预览', 409);
  // Forward shifts move later dates first (DESC); backward shifts move earlier dates first (ASC)
  // so overlapping ranges never overwrite one another.
  // Use the student's global max rev across all dates so moved days never reuse an old rev.
  const maxRevRow = await db.one(
    `SELECT MAX(rev) AS max_rev FROM (
       SELECT rev FROM drafts WHERE owner=?
       UNION ALL SELECT rev FROM plans WHERE owner=?
     ) r`,
    student, student,
  );
  const next = Number(maxRevRow?.max_rev ?? 0) + 1;
  for (const [index, { from, to }] of moves.entries()) {
    const { published, rev } = moving[index];
    const planRev = rev != null && rev < published ? next + 1 : next;
    const draftRev = published != null && rev > published ? next + 1 : next;
    await db.run('UPDATE plans SET day=? WHERE owner=? AND day=?', to, student, from);
    if (published) {
      await db.run(
        'UPDATE plans SET rev=? WHERE owner=? AND day=? AND rev=?',
        planRev, student, to, published,
      );
    }
    await db.run(
      'UPDATE drafts SET day=?, rev=? WHERE owner=? AND day=?',
      to, draftRev, student, from,
    );
  }
  return { count: moves.length };
}

async function sessionSummary(db, student, day, gymBrand) {
  const row = await db.one(
    `SELECT p.items,p.kind,f.* FROM plans p JOIN feedback f ON f.plan=p.id
     WHERE p.owner=? AND p.day=? ORDER BY p.rev DESC LIMIT 1`,
    student.id, day,
  );
  check(row, '该日尚未完成训练', 404);
  const items = decodeJson(row.items);
  const logs = decodeJson(row.set_logs) ?? [];
  const sets = decodeJson(row.sets);
  const metrics = computeSessionMetrics(items, logs);
  const exercises = items.map((item, index) => ({
    name: item.name,
    unit: item.unit,
    plannedSets: plannedSetsForItem(row.kind, item),
    completedSets: sets[index].filter(Boolean).length,
    durationSec: timedSeconds(item, logs[index] ?? []),
    ...metrics.exercises[index],
  }));
  const newPrs = await detectSessionPrs(db, student, row.plan, day, items, logs, sets);
  const { weeklyRing, streakWeeks } = await computeStudentAnalytics(db, student, 'week', day);
  return {
    id: row.id,
    day,
    studentId: student.id,
    studentName: student.name,
    isMinor: Boolean(decodeJson(student.profile)?.isMinor),
    gymBrand,
    metrics,
    totalVolumeKg: metrics.totalVolumeKg,
    completedSets: exercises.reduce((sum, exercise) => sum + exercise.completedSets, 0),
    plannedSets: exercises.reduce((sum, exercise) => sum + exercise.plannedSets, 0),
    totalDurationSec: exercises.reduce((sum, exercise) => sum + exercise.durationSec, 0),
    isBodyweightOnly: !logs.some(entries => entries.some(entry => entry.done && entry.weight > 0)),
    rpe: row.rpe,
    exercises,
    newPrs,
    weeklyRing,
    streakWeeks,
    painAlert: isPainAlert(decodeJson(row.pain_flags)),
  };
}

function trimAdhocItems(items, logs) {
  const nextItems = [];
  const nextLogs = [];
  for (const [index, item] of items.entries()) {
    const row = logs[index];
    if (item.adHoc && !row.some(entry => entry.done)) continue;
    const kept = item.adHoc ? row.filter(entry => entry.done || (!entry.prefilled && (entry.weight != null || entry.reps != null))) : row;
    nextItems.push(kept.length === item.sets ? item : { ...item, sets: kept.length });
    nextLogs.push(kept);
  }
  const cleaned = cleanupBrokenGroups(nextItems).map((item, index) => nextItems[index].adHoc ? item : nextItems[index]);
  return { items: cleaned, logs: nextLogs };
}

async function feedbackResult(tx, student, day, gymBrand, plan, fb) {
  const items = decodeJson(plan.items);
  const logs = decodeJson(fb.set_logs);
  const sets = decodeJson(fb.sets);
  const newPrs = await detectSessionPrs(tx, student, plan.id, day, items, logs, sets);
  const { weeklyRing, streakWeeks } = await computeStudentAnalytics(tx, student, 'week', day);
  return {
    id: fb.id, painAlert: isPainAlert(decodeJson(fb.pain_flags)),
    metrics: computeSessionMetrics(items, logs ?? []),
    newPrs, weeklyRing, streakWeeks, gymBrand,
  };
}

async function submitFeedback(tx, body, student, day, gymBrand, source, plan, actorUserId = null, state = null) {
  const coach = source === 'coach';
  state ??= await resolveDayState(tx, student.id, day);
  const { feedback: fb, workout: progress, reopenMeta } = state;
  check(coach || !reopenMeta, '本次训练已提交，请刷新', 409);
  const requestId = body.clientRequestId ?? null;
  check(requestId === null || (coach && typeof requestId === 'string' && requestId.length >= 1 && requestId.length <= 128),
    '提交标识无效');
  if (!reopenMeta && fb && requestId && fb.submit_id === requestId) {
    return feedbackResult(tx, student, day, gymBrand, state.latestPlan, fb);
  }
  check(plan && plan.id === body.plan, '计划已更新，请刷新', 409);
  checkPlanInstance(plan, body);
  checkReopen(state, body, body.rev);
  const rpe = body.rpe ?? null;
  const note = coach ? (plan.kind === 'scheduled' ? (fb?.note ?? '') : (body.note ?? fb?.note ?? '')) : body.note;
  const coachNote = coach ? body.coachNote ?? fb?.coach_note ?? '' : '';
  check(
    ((coach && rpe === null) || (Number.isInteger(rpe) && rpe >= 1 && rpe <= 10)) &&
      typeof note === 'string' && note.length <= 1000 && typeof coachNote === 'string' && coachNote.length <= 1000,
    '反馈格式无效',
  );
  if (coach) {
    check((plan.kind === 'adhoc' || !body.note) && !body.painFlags, '教练不能代填学员日志或疼痛说明');
    check(Array.isArray(body.setLogs), '请填写逐组执行记录');
  }
  let items = reopenMeta?.items ?? decodeJson(plan.items);
  let normalizedSetLogs = null;
  let effectiveSets = body.sets;
  if (body.setLogs !== undefined && body.setLogs !== null) {
    normalizedSetLogs = normalizeSetLogs(body.setLogs, items, progress?.setLogs ?? decodeJson(fb?.set_logs));
    const derivedSets = normalizedSetLogs.map(row => row.map(entry => entry.done));
    if (effectiveSets === undefined) effectiveSets = derivedSets;
    else check(isDeepStrictEqual(effectiveSets, derivedSets), '逐组勾选与执行记录不一致');
  }
  const normalizedPainFlags = body.painFlags != null ? normalizePainFlags(body.painFlags) : null;
  if (effectiveSets === undefined) effectiveSets = items.map(item => Array(item.sets).fill(false));
  check(Array.isArray(effectiveSets) && effectiveSets.length === items.length &&
    effectiveSets.every((row, index) => Array.isArray(row) && row.length === items[index].sets &&
      row.every(checked => typeof checked === 'boolean')), '组数无效');
  if (fb && !reopenMeta) {
    check(fb.source === source && fb.note === note && fb.coach_note === coachNote && fb.rpe === rpe &&
      isDeepStrictEqual(decodeJson(fb.sets), effectiveSets) &&
      (body.setLogs === undefined || isDeepStrictEqual(decodeJson(fb.set_logs), normalizedSetLogs)) &&
      (body.painFlags === undefined || isDeepStrictEqual(decodeJson(fb.pain_flags), normalizedPainFlags)),
      '已提交过另一条反馈', 409);
    return feedbackResult(tx, student, day, gymBrand, plan, fb);
  }
  checkWorkoutRevision(progress, body.rev ?? 0);
  if (progress) check(normalizedSetLogs, '请保留已记录的逐组成绩');
  if (coach) check(effectiveSets.some(row => row.some(Boolean)), '请至少记录一个已完成的组');
  if (reopenMeta) {
    check(reopenMeta.origFeedbackId === fb.id && reopenMeta.origPlanId === plan.id, '训练状态已变化，请刷新', 409);
    for (const [index, item] of items.entries()) {
      const originals = reopenMeta.origSetRpes[item.id] ?? [];
      normalizedSetLogs[index].forEach((entry, setIndex) => {
        const orig = originals[reopenMeta.setOrigins[item.id]?.[setIndex]];
        if (orig?.rpe != null && orig.done === entry.done && orig.weight === entry.weight &&
          orig.unit === entry.unit && orig.reps === entry.reps) entry.rpe = orig.rpe;
      });
    }
  }
  if (coach && (body.trimAdhoc === true || reopenMeta)) {
    const trimmed = trimAdhocItems(items, normalizedSetLogs);
    items = trimmed.items;
    normalizedSetLogs = trimmed.logs;
    effectiveSets = normalizedSetLogs.map(row => row.map(entry => entry.done));
  }
  const oldPlan = plan;
  if (!isDeepStrictEqual(items, decodeJson(plan.items))) {
    const rev = Math.max(plan.rev, state.draft?.rev ?? 0) + 1;
    const id = await tx.insertPlan(student.id, day, rev, JSON.stringify(items), plan.kind);
    plan = await tx.one('SELECT * FROM plans WHERE id=?', id);
  }
  const setsJson = JSON.stringify(effectiveSets);
  const setLogsJson = normalizedSetLogs ? JSON.stringify(normalizedSetLogs) : null;
  let id = fb?.id;
  if (reopenMeta) {
    await tx.run('UPDATE feedback SET plan=?,rpe=?,note=?,coach_note=?,sets=?,set_logs=?,submit_id=? WHERE id=?',
      plan.id, rpe, note, coachNote, setsJson, setLogsJson, requestId, id);
  } else {
    id = randomUUID();
    await tx.run(
      `INSERT INTO feedback(id,plan,rpe,note,coach_note,sets,set_logs,pain_flags,submitted_at,source,submit_id)
       VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      id, plan.id, rpe, note, coachNote, setsJson, setLogsJson,
      normalizedPainFlags ? JSON.stringify(normalizedPainFlags) : null, new Date().toISOString(), source, requestId,
    );
    await recordFeedbackAttributionAndCompleteBooking(tx, {
      feedbackId: id, gymId: student.gym_id, student, day, source, actorUserId, bookingId: body.bookingId,
    });
  }
  if (progress) await tx.run('DELETE FROM workout_progress WHERE plan=?', oldPlan.id);
  return feedbackResult(tx, student, day, gymBrand, plan, await tx.one('SELECT * FROM feedback WHERE id=?', id));
}

export function startServer(db, options = {}) {
  const dataDir = options.dataDir || process.env.DATA_DIR || path.join(ROOT_DIR, '..', 'data');
  const media = openExerciseMedia(dataDir, catalog);
  const rows = catalog.map(row => media.index[row.id]
    ? { ...row, preview: media.index[row.id] }
    : row);
  const coachCatalog = rows.map(({ id, name, en, muscles, equipment, category, poster, video, preview }) => ({
    id, name, en, muscles, equipment, category, poster, video, preview,
  }));
  const exercises = {
    catalog: rows, catalogVersion: sha256(JSON.stringify(rows)),
    coachCatalog, coachCatalogVersion: sha256(JSON.stringify(coachCatalog)),
  };
  const port = Number(options.port ?? process.env.PORT ?? 4186);
  const host = options.host || process.env.HOST || '127.0.0.1';

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');

      if (url.pathname === '/healthz') {
        res.setHeader('X-Bodywork-API', '2.5');
        const commit = process.env.RENDER_GIT_COMMIT;
        if (/^[0-9a-f]{40}$/i.test(commit ?? '')) {
          res.setHeader('X-Bodywork-Revision', commit.slice(0, 12));
        }
        res.setHeader('Cache-Control', 'no-store');
        res.end('ok');
        return;
      }

      const cors = process.env.CORS_ORIGIN;
      if (cors && url.pathname.startsWith('/api/')) {
        res.setHeader('Access-Control-Allow-Origin', cors);
        if (cors !== '*') res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Studio-Session');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        if (req.method === 'OPTIONS') {
          res.writeHead(204);
          res.end();
          return;
        }
      }
      if (!url.pathname.startsWith('/api/') && !allowPreview(req, res)) return;
      if (url.pathname.startsWith('/exercise-media/') && ['GET', 'HEAD'].includes(req.method)) {
        await serveExerciseMedia(media, url.pathname, req, res);
        return;
      }

      const previewMatch = /^\/exercise-preview\/(ready-ex-[0-9]+)\.gif$/.exec(url.pathname);
      if (previewMatch && req.method === 'GET') {
        await serveGif(catalogById.get(previewMatch[1]), dataDir, res);
        return;
      }

      if (!url.pathname.startsWith('/api/')) {
        serveStaticAsset(url.pathname, req, res);
        return;
      }

      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      check(routes.has(url.pathname), '接口不存在', 404);
      const isPost = req.method === 'POST';
      check(isPost || req.method === 'GET', '请求方式无效', 405);

      const body = isPost ? await readJsonBody(req, url.pathname) : {};
      const result = await handleApi(db, url, body, isPost, req, res, exercises);
      const json = JSON.stringify(result);
      if ((url.pathname === '/api/mp/exercises' || url.pathname === '/api/coach/catalog') && json.length > 4096) {
        res.setHeader('Vary', 'Accept-Encoding');
        const encodings = (req.headers['accept-encoding'] || '').split(',');
        if (encodings.some(value => value.trim() === 'gzip')) {
          res.setHeader('Content-Encoding', 'gzip');
          res.end(zlib.gzipSync(json, { level: zlib.constants.Z_BEST_SPEED }));
          return;
        }
      }
      res.end(json);
    } catch (error) {
      if (!error.status) console.error(error);
      res.statusCode = error.status || 500;
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: error.status ? error.message : '请求处理失败' }));
    }
  });

  server.listen(port, host, () => {
    console.log('训练工作台已启动', server.address().port);
  });

  return server;
}
