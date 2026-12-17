import { isDeepStrictEqual } from 'node:util';
import { check, resolveSession, rethrowConflict, handleAuthRoute } from './auth.mjs';
import { handleGymRoute } from './gyms.mjs';
import { profileRevision, requireStudent, studentInfo, visibleStudents } from './scope.mjs';
import { computeStudentAnalytics, detectSessionPrs, checkDay, shift } from './analytics.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { studentReports } from './cycle-reports.mjs';
import { publishedWeeks } from './cycles.mjs';
import { coachTools, saveProfile } from './coach-tools.mjs';
import { checkWorkoutRevision, publishDay, readWorkout, saveWorkout } from './workout.mjs';
import { allowPreview } from './preview-access.mjs';
import { serveGif } from './exercise-media.mjs';
import {
  computeSessionMetrics,
  handleCustomExercises,
  listCustomExercises,
  normalizePlanItems,
  normalizeSetLogs,
} from './strength.mjs';
import { handleReadiness } from './readiness.mjs';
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
  '/favicon.ico': { file: 'icon.png', contentType: 'image/png' },
};

const catalog = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'catalog.json'), 'utf8'));
const catalogById = new Map(catalog.map((row) => [row.id, row]));
const catalogNames = new Set(catalog.map((row) => row.name));
const builtinNames = new Set([...DEFAULT_MOVES, ...catalogNames]);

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
  const training = pathname.endsWith('/feedback') || pathname.endsWith('/workout') || pathname === '/api/draft';
  const maxBytes = pathname.startsWith('/api/coach/cycle/') ? 2097152 : training ? 524288 : 65536;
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
    'cycle-weeks',
    'cycle-reports',
    'exercises',
  ],
  'mp/auth': ['wechat-login', 'bind', 'switch-gym', 'logout'],
  'auth/coach': ['me', 'login', 'switch-gym', 'change-password', 'logout'],
  admin: ['gyms', 'gyms/status'],
  gym: ['settings', 'staff', 'staff/create', 'staff/status', 'staff/reset-password', 'students/reassign'],
  coach: [
    'feedback',
    'workout',
    'gym-join-code',
    'overview',
    'exercises',
    'exercises/delete',
    'resources',
    'distribute',
    'report',
    'personal-report',
    'profile',
  ],
  'coach/student': ['update', 'archive', 'analytics', 'bind-code', 'unbind'],
  'coach/teams': ['', 'create', 'list', 'update', 'delete'],
  'coach/templates': ['', 'create', 'list', 'update', 'delete'],
  'coach/assessments': ['create', 'history', 'update', 'delete'],
  'coach/cycle': [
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

async function handleApi(db, url, body, isPost, req, res) {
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
      return businessRoute(tx, url, body, isPost, session, mp);
    });
  } catch (error) {
    rethrowConflict(error, '记录已存在，请刷新');
  }
}

async function businessRoute(db, url, body, isPost, session, mp) {
  const route = url.pathname;
  const { user, activeGym, activeGymId, memberships, activeMembership, gymRole, isSuperadmin } = session;
  if (route === '/api/me' && !isPost) {
    const coachFilter = url.searchParams.get('coachUserId');
    const rows = (await visibleStudents(db, session, true)).filter(
      (row) => !coachFilter || row.coach_user_id === Number(coachFilter),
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
  const coachRecording = route === '/api/coach/workout' || route === '/api/coach/feedback';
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
    if (route === '/api/mp/me' && !isPost)
      return {
        user,
        memberships,
        activeMembership,
        gymBrand,
        coachName: activeMembership.coachName,
        profile: decodeJson(student.profile),
        weeklyGoal: student.weekly_goal,
        profileRev: profileRevision(student),
        moves: DEFAULT_MOVES,
        customExercises: await listCustomExercises(db.all, activeGymId),
      };
    if (route === '/api/mp/profile' && isPost) return saveProfile(db, student, body);
    if (route === '/api/mp/exercises' && !isPost)
      return {
        catalog,
        moves: DEFAULT_MOVES,
        customExercises: await listCustomExercises(db.all, activeGymId),
      };
    if (route === '/api/mp/cycle-reports' && !isPost) return studentReports(db.all, student);
    if (route === '/api/mp/cycle-weeks' && !isPost) return publishedWeeks(db.all, student);
    if (route === '/api/mp/analytics' && !isPost)
      return computeStudentAnalytics(db, student, url.searchParams.get('range') ?? 'month', day);
  }
  const pathName = mp ? route.replace('/api/mp/', '/api/') : route;
  if (pathName === '/api/readiness') {
    check(mp || !isPost, '仅学员可提交晨起状态', 403);
    return handleReadiness(db, url, body, student, isPost);
  }
  checkDay(day);
  if (pathName === '/api/calendar' && !isPost) {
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
        if (!entry.completed && entry.revision !== draftRow.rev) {
          days.set(draftRow.day, { ...entry, dirty: true, names: extractNames(draftRow) });
        }
      }
    }

    const history = !mp
      ? []
      : (
          await db.all(
            'SELECT p.day, p.items, f.rpe FROM feedback f JOIN plans p ON p.id = f.plan WHERE p.owner = ? ORDER BY p.day DESC',
            sid,
          )
        ).map((row) => ({ day: row.day, names: extractNames(row), rpe: row.rpe }));

    return { days: [...days.values()], history };
  }

  if (pathName === '/api/day' && !isPost) {
    const draft = mp ? null : await db.one('SELECT * FROM drafts WHERE owner = ? AND day = ?', sid, day);
    const plan = await db.one(
      'SELECT * FROM plans WHERE owner = ? AND day = ? ORDER BY rev DESC LIMIT 1',
      sid,
      day,
    );
    const fb = plan ? await db.one('SELECT * FROM feedback WHERE plan = ?', plan.id) : null;
    const planItems = plan ? decodeJson(plan.items) : null;
    const setLogs = fb?.set_logs ? decodeJson(fb.set_logs) : null;
    const painFlags = fb?.pain_flags ? decodeJson(fb.pain_flags) : null;
    return {
      draft: !mp && draft ? { rev: draft.rev, items: decodeJson(draft.items) } : null,
      plan: plan ? { id: plan.id, rev: plan.rev, items: planItems } : null,
      workout: plan && !fb ? await readWorkout(db, plan) : null,
      feedback: fb
        ? {
            id: fb.id,
            source: fb.source,
            submittedAt: fb.submitted_at,
            plan: fb.plan,
            rpe: fb.rpe,
            note: fb.note,
            sets: decodeJson(fb.sets),
            setLogs,
            painFlags,
            metrics: setLogs ? computeSessionMetrics(planItems, setLogs) : null,
          }
        : null,
    };
  }

  check(isPost, '接口不存在', 404);
  const plan = await db.one(
    'SELECT * FROM plans WHERE owner=? AND day=? ORDER BY rev DESC LIMIT 1',
    sid,
    day,
  );
  const source = mp ? 'student' : 'coach';
  if (route === '/api/mp/workout' || route === '/api/coach/workout') {
    return saveWorkout(db, plan, body, source);
  }
  if (route === '/api/mp/feedback' || route === '/api/coach/feedback') {
    return submitFeedback(db, body, student, day, gymBrand, source, plan);
  }
  check(!mp, '接口不存在', 404);
  const draft = await db.one('SELECT rev,items FROM drafts WHERE owner=? AND day=?', sid, day);
  const completed = await db.one(
    'SELECT p.rev FROM plans p JOIN feedback f ON f.plan=p.id WHERE p.owner=? AND p.day=?',
    sid,
    day,
  );
  if (route === '/api/publish') {
    check(draft && draft.rev === body.rev, '请先保存并刷新草稿', 409);
    check(!completed || completed.rev === draft.rev, '学员已完成本次训练，不能覆盖记录', 409);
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
        'SELECT items FROM plans WHERE owner=? AND day=? ORDER BY rev DESC LIMIT 1',
        sid,
        body.sourceDay,
      )) ?? (await db.one('SELECT items FROM drafts WHERE owner=? AND day=?', sid, body.sourceDay));
    check(source, '来源计划不存在', 404);
    raw = decodeJson(source.items);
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

async function submitFeedback(tx, body, student, day, gymBrand, source, plan) {
  const sid = student.id;
  check(plan && plan.id === body.plan, '计划已更新，请刷新', 409);
  const fb = await tx.one('SELECT * FROM feedback WHERE plan = ?', plan.id);
  const coach = source === 'coach';
  const rpe = body.rpe ?? null;
  const note = coach ? '' : body.note;
  check(
    ((coach && rpe === null) || (Number.isInteger(rpe) && rpe >= 1 && rpe <= 10)) &&
      typeof note === 'string' && note.length <= 1000,
    '反馈格式无效',
  );
  if (coach) {
    check(!body.note && !body.painFlags, '教练不能代填学员日志或疼痛说明');
    check(Array.isArray(body.setLogs), '请填写逐组执行记录');
  }
  const items = decodeJson(plan.items);

  let normalizedSetLogs = null;
  let effectiveSets = body.sets;
  if (body.setLogs !== undefined && body.setLogs !== null) {
    normalizedSetLogs = normalizeSetLogs(body.setLogs, items);
    const derivedSets = normalizedSetLogs.map((row) => row.map((entry) => entry.done));
    if (effectiveSets === undefined) {
      effectiveSets = derivedSets;
    } else {
      check(JSON.stringify(effectiveSets) === JSON.stringify(derivedSets), '逐组勾选与执行记录不一致');
    }
  }

  const normalizedPainFlags =
    body.painFlags !== undefined && body.painFlags !== null ? normalizePainFlags(body.painFlags) : null;

  if (effectiveSets === undefined) effectiveSets = items.map((item) => Array(item.sets).fill(false));
  check(
    Array.isArray(effectiveSets) &&
      effectiveSets.length === items.length &&
      effectiveSets.every(
        (row, index) =>
          Array.isArray(row) &&
          row.length === items[index].sets &&
          row.every((checked) => typeof checked === 'boolean'),
      ),
    '组数无效',
  );

  const setsJson = JSON.stringify(effectiveSets);
  const setLogsJson = normalizedSetLogs ? JSON.stringify(normalizedSetLogs) : null;
  const painFlagsJson = normalizedPainFlags ? JSON.stringify(normalizedPainFlags) : null;

  let id = fb?.id;
  if (fb) {
    check(
      fb.source === source &&
        fb.note === note &&
        fb.rpe === rpe &&
        isDeepStrictEqual(decodeJson(fb.sets), effectiveSets) &&
        (body.setLogs === undefined || isDeepStrictEqual(decodeJson(fb.set_logs), normalizedSetLogs)) &&
        (body.painFlags === undefined || isDeepStrictEqual(decodeJson(fb.pain_flags), normalizedPainFlags)),
      '已提交过另一条反馈',
      409,
    );
    normalizedSetLogs = decodeJson(fb.set_logs);
  } else {
    const progress = await readWorkout(tx, plan);
    checkWorkoutRevision(progress, body.rev ?? 0);
    if (progress) check(normalizedSetLogs, '请保留已记录的逐组成绩');
    if (coach) check(effectiveSets.some((row) => row.some(Boolean)), '请至少记录一个已完成的组');
    id = randomUUID();
    await tx.run(
      'INSERT INTO feedback(id,plan,rpe,note,sets,set_logs,pain_flags,submitted_at,source) VALUES(?,?,?,?,?,?,?,?,?)',
      id,
      plan.id,
      rpe,
      note,
      setsJson,
      setLogsJson,
      painFlagsJson,
      new Date().toISOString(),
      source,
    );
    if (progress) await tx.run('DELETE FROM workout_progress WHERE plan=?', plan.id);
  }
  const newPrs = await detectSessionPrs(tx, sid, plan.id, day, items, normalizedSetLogs, effectiveSets);
  const { weeklyRing, streakWeeks } = await computeStudentAnalytics(tx, student, 'week', day);
  return {
    id,
    painAlert: isPainAlert(fb ? decodeJson(fb.pain_flags) : normalizedPainFlags),
    metrics: computeSessionMetrics(items, normalizedSetLogs ?? []),
    newPrs,
    weeklyRing,
    streakWeeks,
    gymBrand,
  };
}

export function startServer(db, options = {}) {
  const dataDir = options.dataDir || process.env.DATA_DIR || path.join(ROOT_DIR, '..', 'data');
  const port = Number(options.port ?? process.env.PORT ?? 4186);
  const host = options.host || process.env.HOST || '127.0.0.1';

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');

      if (url.pathname === '/healthz') {
        res.setHeader('X-Bodywork-API', '2.1');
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
      const result = await handleApi(db, url, body, isPost, req, res);
      res.end(JSON.stringify(result));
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
