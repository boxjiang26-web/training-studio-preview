import { randomUUID } from 'node:crypto';

export function schema(isPostgres = false) {
  const id = isPostgres ? 'SERIAL' : 'INTEGER';
  const timestamp = isPostgres ? 'BIGINT' : 'INTEGER';
  const json = isPostgres ? 'JSONB' : 'TEXT';

  return `
CREATE TABLE IF NOT EXISTS gyms(
  id ${id} PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  logo_url TEXT NOT NULL DEFAULT '',
  slogan TEXT NOT NULL DEFAULT '',
  default_weekly_goal INTEGER NOT NULL DEFAULT 3,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','suspended')),
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS users(
  id ${id} PRIMARY KEY,
  username TEXT UNIQUE,
  phone TEXT UNIQUE,
  password_hash TEXT,
  wechat_openid TEXT UNIQUE,
  wechat_unionid TEXT,
  display_name TEXT NOT NULL,
  avatar_url TEXT NOT NULL DEFAULT '',
  is_superadmin INTEGER NOT NULL DEFAULT 0,
  disabled INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS gym_staff(
  id ${id} PRIMARY KEY,
  gym_id INTEGER NOT NULL REFERENCES gyms(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  role TEXT NOT NULL CHECK(role IN ('gym_admin','coach')),
  disabled INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE(gym_id, user_id)
);
CREATE TABLE IF NOT EXISTS students(
  id ${id} PRIMARY KEY,
  gym_id INTEGER NOT NULL REFERENCES gyms(id),
  coach_user_id INTEGER NOT NULL REFERENCES users(id),
  user_id INTEGER REFERENCES users(id),
  name TEXT NOT NULL,
  weekly_goal INTEGER NOT NULL DEFAULT 3,
  profile ${json},
  archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS students_active_user ON students(gym_id, user_id)
  WHERE user_id IS NOT NULL AND archived = 0;
CREATE TABLE IF NOT EXISTS student_coaches(
  student_id INTEGER NOT NULL REFERENCES students(id),
  coach_user_id INTEGER NOT NULL REFERENCES users(id),
  gym_id INTEGER NOT NULL REFERENCES gyms(id),
  created_at TEXT NOT NULL,
  PRIMARY KEY(student_id, coach_user_id)
);
CREATE INDEX IF NOT EXISTS idx_student_coaches_gym_coach ON student_coaches(gym_id, coach_user_id);
CREATE TABLE IF NOT EXISTS bind_codes(
  code TEXT PRIMARY KEY NOT NULL,
  gym_id INTEGER NOT NULL REFERENCES gyms(id),
  student_id INTEGER REFERENCES students(id),
  coach_user_id INTEGER NOT NULL REFERENCES users(id),
  created_by INTEGER NOT NULL REFERENCES users(id),
  expires_at ${timestamp} NOT NULL,
  used_at ${timestamp},
  used_by_user_id INTEGER REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS sessions(
  token TEXT PRIMARY KEY NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id),
  channel TEXT NOT NULL CHECK(channel IN ('web_coach','mp_student')),
  active_gym_id INTEGER REFERENCES gyms(id),
  expires ${timestamp} NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS drafts(
  owner INTEGER NOT NULL REFERENCES students(id),
  day TEXT NOT NULL,
  rev INTEGER NOT NULL,
  items ${json} NOT NULL,
  PRIMARY KEY(owner, day)
);
CREATE TABLE IF NOT EXISTS plans(
  id ${id} PRIMARY KEY,
  owner INTEGER NOT NULL REFERENCES students(id),
  day TEXT NOT NULL,
  rev INTEGER NOT NULL,
  items ${json} NOT NULL,
  kind TEXT NOT NULL DEFAULT 'scheduled' CHECK(kind IN ('scheduled','adhoc')),
  instance_id TEXT,
  UNIQUE(owner, day, rev)
);
CREATE TABLE IF NOT EXISTS workout_progress(
  plan INTEGER PRIMARY KEY NOT NULL REFERENCES plans(id),
  rev INTEGER NOT NULL CHECK(rev > 0),
  set_logs ${json} NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('student','coach')),
  reopen_meta ${json}
);
CREATE TABLE IF NOT EXISTS feedback(
  id TEXT PRIMARY KEY NOT NULL,
  plan INTEGER UNIQUE NOT NULL REFERENCES plans(id),
  rpe INTEGER,
  source TEXT NOT NULL DEFAULT 'student' CHECK(source IN ('student','coach')),
  note TEXT NOT NULL,
  coach_note TEXT NOT NULL DEFAULT '',
  submit_id TEXT,
  sets ${json} NOT NULL,
  set_logs ${json},
  pain_flags ${json},
  submitted_at TEXT
);
CREATE TABLE IF NOT EXISTS readiness(
  student INTEGER NOT NULL REFERENCES students(id),
  day TEXT NOT NULL,
  sleep INTEGER NOT NULL,
  fatigue INTEGER NOT NULL,
  soreness INTEGER NOT NULL,
  mood INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  score DOUBLE PRECISION NOT NULL,
  updated TEXT NOT NULL,
  PRIMARY KEY(student, day)
);
CREATE INDEX IF NOT EXISTS readiness_day ON readiness(day, score);
CREATE TABLE IF NOT EXISTS assessments(
  student INTEGER NOT NULL REFERENCES students(id),
  day TEXT NOT NULL,
  metric TEXT NOT NULL,
  unit TEXT NOT NULL,
  score DOUBLE PRECISION NOT NULL,
  condition TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  PRIMARY KEY(student, metric, unit, condition, day)
);
CREATE TABLE IF NOT EXISTS exercise_aliases(
  gym_id INTEGER NOT NULL REFERENCES gyms(id),
  scope TEXT NOT NULL CHECK(scope IN ('exercise','assessment')),
  alias_name TEXT NOT NULL,
  canonical_name TEXT NOT NULL,
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  PRIMARY KEY(gym_id, scope, alias_name)
);
CREATE INDEX IF NOT EXISTS idx_exercise_aliases_canonical ON exercise_aliases(gym_id, scope, canonical_name);
CREATE TABLE IF NOT EXISTS stage_summaries(
  id TEXT PRIMARY KEY NOT NULL,
  gym_id INTEGER NOT NULL REFERENCES gyms(id),
  student_id INTEGER NOT NULL REFERENCES students(id),
  created_by INTEGER NOT NULL REFERENCES users(id),
  start_day TEXT NOT NULL,
  end_day TEXT NOT NULL,
  recipient TEXT NOT NULL CHECK(recipient IN ('student','guardian')),
  items_json TEXT NOT NULL,
  explanation TEXT NOT NULL,
  next_step TEXT NOT NULL,
  summary_text TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_stage_summaries_student ON stage_summaries(student_id, created_at);
CREATE TABLE IF NOT EXISTS training_teams(
  id TEXT PRIMARY KEY NOT NULL,
  gym_id INTEGER NOT NULL REFERENCES gyms(id),
  coach_user_id INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  members TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS training_templates(
  id TEXT PRIMARY KEY NOT NULL,
  gym_id INTEGER NOT NULL REFERENCES gyms(id),
  created_by INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  items TEXT NOT NULL,
  shared INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS custom_exercises(
  id TEXT PRIMARY KEY NOT NULL,
  gym_id INTEGER NOT NULL REFERENCES gyms(id),
  created_by INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  muscles TEXT NOT NULL,
  equipment TEXT NOT NULL,
  notes TEXT NOT NULL,
  created TEXT NOT NULL,
  UNIQUE(gym_id, name)
);
CREATE TABLE IF NOT EXISTS cycle_templates(
  id TEXT PRIMARY KEY NOT NULL,
  gym_id INTEGER NOT NULL REFERENCES gyms(id),
  name TEXT NOT NULL,
  goal TEXT NOT NULL,
  weeks INTEGER NOT NULL,
  content TEXT NOT NULL,
  UNIQUE(gym_id, name)
);
CREATE TABLE IF NOT EXISTS training_cycles(
  id TEXT PRIMARY KEY NOT NULL,
  student INTEGER NOT NULL REFERENCES students(id),
  goal TEXT NOT NULL,
  start_day TEXT NOT NULL,
  weeks INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS cycle_weeks(
  cycle TEXT NOT NULL REFERENCES training_cycles(id),
  idx INTEGER NOT NULL,
  rev INTEGER NOT NULL,
  published INTEGER NOT NULL,
  days TEXT NOT NULL,
  PRIMARY KEY(cycle, idx)
);
CREATE TABLE IF NOT EXISTS cycle_reports(
  cycle TEXT PRIMARY KEY NOT NULL REFERENCES training_cycles(id),
  content TEXT NOT NULL,
  version TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS cycle_reviews(
  cycle TEXT PRIMARY KEY NOT NULL REFERENCES training_cycles(id),
  note TEXT NOT NULL,
  rev INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS bookings(
  id TEXT PRIMARY KEY NOT NULL,
  gym_id INTEGER NOT NULL REFERENCES gyms(id),
  coach_user_id INTEGER NOT NULL REFERENCES users(id),
  student_id INTEGER NOT NULL REFERENCES students(id),
  day TEXT NOT NULL,
  start_min INTEGER NOT NULL CHECK(start_min >= 0 AND start_min < 1440),
  duration_min INTEGER NOT NULL CHECK(duration_min IN (30,45,60,90,120)),
  status TEXT NOT NULL DEFAULT 'booked' CHECK(status IN ('booked','completed','cancelled')),
  note TEXT NOT NULL DEFAULT '',
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_by_role TEXT NOT NULL CHECK(created_by_role IN ('coach','student')),
  feedback_id TEXT REFERENCES feedback(id),
  client_request_id TEXT,
  rev INTEGER NOT NULL DEFAULT 1 CHECK(rev > 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK(start_min + duration_min <= 1440)
);
CREATE TABLE IF NOT EXISTS feedback_attributions(
  feedback_id TEXT PRIMARY KEY NOT NULL REFERENCES feedback(id),
  gym_id INTEGER NOT NULL REFERENCES gyms(id),
  student_id INTEGER NOT NULL REFERENCES students(id),
  coach_user_id INTEGER NOT NULL REFERENCES users(id),
  day TEXT NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('booking','coach_action','primary_frozen','legacy_backfill'))
);
CREATE INDEX IF NOT EXISTS idx_students_gym_coach ON students(gym_id, coach_user_id, archived);
CREATE INDEX IF NOT EXISTS idx_students_user ON students(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_bind_codes_gym ON bind_codes(gym_id);
CREATE INDEX IF NOT EXISTS plans_owner_day_rev ON plans(owner, day, rev);
CREATE INDEX IF NOT EXISTS assessments_student_day ON assessments(student, day);
CREATE INDEX IF NOT EXISTS training_cycles_student_start ON training_cycles(student, start_day);
CREATE INDEX IF NOT EXISTS idx_bookings_gym_coach_day ON bookings(gym_id, coach_user_id, day, status);
CREATE INDEX IF NOT EXISTS idx_bookings_gym_student_day ON bookings(gym_id, student_id, day, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_bookings_feedback ON bookings(feedback_id) WHERE feedback_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_bookings_client_req ON bookings(gym_id, client_request_id) WHERE client_request_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_feedback_attr_gym_coach_day ON feedback_attributions(gym_id, coach_user_id, day);
`;
}

export function backfillFeedbackAttributionsSql() {
  return `
INSERT INTO feedback_attributions(feedback_id, gym_id, student_id, coach_user_id, day, source)
SELECT f.id, s.gym_id, s.id, s.coach_user_id, p.day, 'legacy_backfill'
FROM feedback f
JOIN plans p ON p.id = f.plan
JOIN students s ON s.id = p.owner
ON CONFLICT(feedback_id) DO NOTHING;
`;
}

export function databaseOps(one, all, run, sqlitePlanOps = null) {
  async function insertReturningId(sql, ...params) {
    const row = await one(sql + ' RETURNING id', ...params);
    return row?.id;
  }

  function upsertDraft(owner, day, rev, items) {
    return run(
      `INSERT INTO drafts(owner, day, rev, items) VALUES(?,?,?,?)
       ON CONFLICT(owner, day) DO UPDATE SET rev = excluded.rev, items = excluded.items`,
      owner, day, rev, items
    );
  }

  async function insertPlan(owner, day, rev, items, kind = 'scheduled') {
    const instanceId = randomUUID();
    const id = sqlitePlanOps
      ? await sqlitePlanOps.insertPlan(owner, day, rev, items, kind, instanceId)
      : await insertReturningId(
        'INSERT INTO plans(owner,day,rev,items,kind,instance_id) VALUES(?,?,?,?,?,?)',
        owner, day, rev, items, kind, instanceId,
      );
    return id;
  }

  async function insertPlanIfAbsent(owner, day, rev, items) {
    const existing = await one('SELECT id FROM plans WHERE owner=? AND day=? AND rev=?', owner, day, rev);
    if (!existing) await insertPlan(owner, day, rev, items);
  }

  async function recordDeletedPlanHighWater(maxId) {
    if (sqlitePlanOps) sqlitePlanOps.recordDeletedPlanHighWater(maxId);
  }

  return { one, all, run, insertReturningId, upsertDraft, insertPlanIfAbsent, insertPlan, recordDeletedPlanHighWater };
}
