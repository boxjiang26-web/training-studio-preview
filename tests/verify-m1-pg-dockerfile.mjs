import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { schema } from '../server/schema.mjs';
import { convertPlaceholders, postgresInitialization } from '../server/db-postgres.mjs';

export default async function verify(api, base) {
  assert.equal(
    convertPlaceholders('SELECT ? FROM gyms WHERE id=? AND slug=?'),
    'SELECT $1 FROM gyms WHERE id=$2 AND slug=$3',
  );
  const sqlite = schema(false);
  const pg = schema(true);
  assert.equal(
    pg.replaceAll('SERIAL', 'INTEGER').replaceAll('JSONB', 'TEXT').replaceAll('BIGINT', 'INTEGER'),
    sqlite,
  );
  assert.equal(pg.match(/CREATE TABLE IF NOT EXISTS/g).length, 25);
  assert.match(pg, /idx_exercise_aliases_canonical ON exercise_aliases/);
  assert.match(pg, /idx_stage_summaries_student ON stage_summaries/);
  assert.match(pg, /idx_student_coaches_gym_coach ON student_coaches\(gym_id, coach_user_id\)/);
  assert.match(pg, /idx_bookings_gym_coach_day ON bookings\(gym_id, coach_user_id, day, status\)/);
  assert.match(pg, /idx_bookings_feedback ON bookings\(feedback_id\) WHERE feedback_id IS NOT NULL/);
  assert.match(pg, /idx_feedback_attr_gym_coach_day ON feedback_attributions\(gym_id, coach_user_id, day\)/);
  assert.match(pg, /workout_progress\([\s\S]+?set_logs JSONB NOT NULL/);
  assert.match(pg, /rpe INTEGER,\s+source TEXT NOT NULL DEFAULT 'student'/);
  assert.doesNotMatch(pg, /PRAGMA|AUTOINCREMENT|INSERT OR/i);
  assert.match(pg, /students_active_user/);
  const upgrade = postgresInitialization();
  assert.match(upgrade, /BEGIN ISOLATION LEVEL REPEATABLE READ/);
  assert.match(upgrade, /REVOKE ALL ON SCHEMA bodywork_backup_v20 FROM PUBLIC/);
  assert.match(upgrade, /CREATE TABLE bodywork_backup_v20[\s\S]+ALTER TABLE feedback[\s\S]+COMMIT/);
  assert.match(upgrade, /ALTER TABLE plans ADD COLUMN IF NOT EXISTS kind/);
  assert.match(upgrade, /ALTER TABLE plans ADD COLUMN IF NOT EXISTS instance_id TEXT/);
  assert.match(upgrade, /ALTER TABLE workout_progress ADD COLUMN IF NOT EXISTS reopen_meta JSONB/);
  assert.match(upgrade, /ALTER TABLE feedback ADD COLUMN IF NOT EXISTS coach_note TEXT NOT NULL DEFAULT ''/);
  assert.match(upgrade, /ALTER TABLE feedback ADD COLUMN IF NOT EXISTS submit_id TEXT/);
  assert.match(upgrade, /REVOKE ALL ON SCHEMA bodywork_backup_v23 FROM PUBLIC/);
  assert.match(upgrade, /ADD COLUMN IF NOT EXISTS condition[\s\S]+ADD COLUMN IF NOT EXISTS note/);
  assert.match(upgrade, /DROP CONSTRAINT %I[\s\S]+ADD PRIMARY KEY \(student, metric, unit, condition, day\)/);
  const laterTables = [
    'workout_progress',
    'cycle_templates',
    'student_coaches',
    'exercise_aliases',
    'stage_summaries',
    'bookings',
    'feedback_attributions',
  ];
  for (const [, table] of pg.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)) {
    if (!laterTables.includes(table)) assert.ok(upgrade.includes("'" + table + "'"), table);
  }
  const docker = fs.readFileSync('Dockerfile', 'utf8').replaceAll('\r\n', '\n');
  const [build, runtime] = docker.split('\nFROM node:24-bookworm-slim\n');
  for (const dir of ['shared', 'server', 'web-coach']) assert.ok(build.includes('COPY ' + dir + '/'));
  assert.match(build, /RUN npm run build/);
  const images = ['hero-atmosphere.jpg', 'muscle-sculpture-dual.jpg'];
  for (const file of [
    'server/*.mjs',
    'server/catalog.json',
    'shared/',
    'web-coach/index.html',
    'web-coach/style.css',
    'web-coach/workout.css',
    'web-coach/theme.css',
    ...images.map(name => 'web-coach/' + name),
    'web-coach/dist/app.js',
  ]) {
    assert.ok(runtime.includes('/app/' + file), file);
  }
  assert.match(runtime, /CMD \["node", "server\/server-postgres.mjs"\]/);
  for (const file of fs.readdirSync('server').filter((file) => file.endsWith('.mjs'))) {
    const source = fs.readFileSync('server/' + file, 'utf8');
    for (const [, dependency] of source.matchAll(/from ['"](\.[^'"]+)['"]/g)) {
      assert.ok(fs.existsSync('server/' + dependency), file + ' -> ' + dependency);
      assert.match(dependency, /^(?:\.\/catalog\.json|\.\/[^/]+\.mjs|\.\.\/shared\/[^/]+\.ts)$/);
    }
  }
  const version = (await fetch(base + '/healthz')).headers.get('x-bodywork-api');
  assert.equal(version, '2.5');
  const launcher = fs.readFileSync('launcher/launch.mjs', 'utf8');
  assert.ok(launcher.includes("get('x-bodywork-api') !== '" + version + "'"));
  for (const name of images) {
    assert.ok(launcher.includes('web-coach/' + name));
    const bytes = fs.readFileSync('miniprogram/assets/' + name);
    const etag = '"' + createHash('sha256').update(bytes).digest('hex').slice(0, 16) + '"';
    const url = base + '/' + name;
    const response = await fetch(url);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/jpeg');
    assert.equal(response.headers.get('etag'), etag);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
    const cached = await fetch(url, { headers: { 'If-None-Match': etag } });
    assert.equal(cached.status, 304);
    assert.equal(cached.headers.get('etag'), etag);
    assert.equal((await cached.arrayBuffer()).byteLength, 0);
  }
  for (const path of ['/', '/theme.css', '/style.css', '/workout.css', '/app.js']) {
    const response = await fetch(base + path);
    assert.equal(response.status, 200);
    assert.ok((await response.text()).length > 100);
  }
  const cors = await fetch(base + '/api/me', { method: 'OPTIONS' });
  assert.equal(cors.status, 204);
  assert.equal(cors.headers.get('Access-Control-Allow-Origin'), 'https://coach.example');
  for (const route of [
    'trial',
    'messages/list',
    'coach/ai/week',
    'coach/copilot',
    'coach/memory/list',
    'coach/sim/start',
    'coach/cycle/generate',
    'feedback',
    'cycle-weeks',
  ]) {
    await api(route, undefined, 404);
    await api(route, {}, 404);
  }
}
