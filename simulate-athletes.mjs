import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadLocalEnv } from './ai-config.mjs';
import { createSqliteAdapter } from './db-sqlite.mjs';
import {
  clearSimulatedData,
  getSimulationStatus,
  localToday,
  seedSimulatedRoster,
  stepSimulationDay,
} from './simulator.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
loadLocalEnv(root);

function parseArgs(argv) {
  const opts = {
    mode: '',
    weeks: 3,
    days: 1,
    day: localToday(),
    includeTodayPlan: true,
    localOnly: false,
    json: false,
    reportPath: '',
    url: process.env.STUDIO_URL || '',
    dataDir: process.env.DATA_DIR || path.join(root, 'data'),
    direct: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--status') opts.mode = 'status';
    else if (arg === '--seed') opts.mode = opts.mode === 'step' ? 'seed-and-step' : 'seed';
    else if (arg === '--step') opts.mode = opts.mode === 'seed' ? 'seed-and-step' : 'step';
    else if (arg === '--clear') opts.mode = 'clear';
    else if (arg === '--local-only') opts.localOnly = true;
    else if (arg === '--no-today-plan') opts.includeTodayPlan = false;
    else if (arg === '--include-today-plan') opts.includeTodayPlan = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--direct') opts.direct = true;
    else if (arg === '--weeks' && argv[i + 1]) opts.weeks = Number(argv[++i]);
    else if (arg === '--days' && argv[i + 1]) {
      opts.days = Number(argv[++i]);
      if (!opts.mode) opts.mode = 'step';
    } else if (arg === '--day' && argv[i + 1]) opts.day = argv[++i];
    else if (arg === '--url' && argv[i + 1]) opts.url = argv[++i];
    else if (arg === '--data-dir' && argv[i + 1]) opts.dataDir = argv[++i];
    else if (arg === '--report' && argv[i + 1]) opts.reportPath = argv[++i];
    else if (arg === '--help' || arg === '-h') opts.mode = 'help';
  }

  if (!opts.mode) opts.mode = 'status';
  return opts;
}

function shiftDay(day, offset) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}

async function isServerReachable(baseUrl) {
  try {
    const res = await fetch(`${baseUrl}/healthz`, { signal: AbortSignal.timeout(2000) });
    return res.ok;
  } catch {
    return false;
  }
}

async function createHttpRunner(baseUrl) {
  const headers = { 'Content-Type': 'application/json' };
  const trialRes = await fetch(`${baseUrl}/api/trial`, {
    method: 'POST',
    headers,
    body: '{}',
  });
  if (!trialRes.ok) {
    const err = await trialRes.json().catch(() => ({}));
    throw new Error(`HTTP 沙盒鉴权失败 (${trialRes.status}): ${err.error || '请确认未开启密码认证或直接加 --direct'}`);
  }
  const { token } = await trialRes.json();

  async function callApi(route, body) {
    const res = await fetch(`${baseUrl}/api/${route}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        'x-studio-session': token,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const payload = await res.json();
    if (!res.ok) throw new Error(payload.error || `HTTP ${res.status}`);
    return payload;
  }

  return {
    transport: `http (${baseUrl})`,
    status: (day) => callApi(`coach/sim/status?day=${encodeURIComponent(day)}`),
    seed: (body) => callApi('coach/sim/seed', body),
    step: (body) => callApi('coach/sim/step', body),
    clear: () => callApi('coach/sim/clear', {}),
    close: () => {},
  };
}

function createDirectRunner(dataDir) {
  const db = createSqliteAdapter(dataDir);
  return {
    transport: `direct-sqlite (${dataDir})`,
    status: (day) => getSimulationStatus(db, day),
    seed: (body) => seedSimulatedRoster(db, body),
    step: (body) => stepSimulationDay(db, body),
    clear: () => clearSimulatedData(db),
    close: () => db.close(),
  };
}

const opts = parseArgs(process.argv.slice(2));

if (opts.mode === 'help') {
  console.log(`Usage: node simulate-athletes.mjs [options]
  --status                Show current simulated roster & AI readiness
  --seed                  Create 7 personas + backfill historical data
  --step                  Simulate morning readiness, workout feedback & coach replies
  --clear                 Remove ONLY simulated athletes and their records (safe for real students)
  --weeks <1-8>           History weeks to backfill with --seed (default: 3)
  --days <N>              Number of consecutive days to step (default: 1)
  --day <YYYY-MM-DD>      Target start date (default: local today)
  --local-only            Force deterministic local simulation (no external DeepSeek API)
  --no-today-plan         Do not auto-publish today's sample workouts during --seed
  --url <URL>             Connect to a running server (default: STUDIO_URL or http://127.0.0.1:4186 if alive)
  --direct                Operate directly on local SQLite DATA_DIR without HTTP server
  --json                  Output structured JSON summary (ideal for overnight harness)
  --report <file>         Write JSON summary report to specified path`);
  process.exit(0);
}

let runner;
if (opts.direct) {
  runner = createDirectRunner(opts.dataDir);
} else if (opts.url) {
  runner = await createHttpRunner(opts.url.replace(/\/+$/, ''));
} else if (await isServerReachable('http://127.0.0.1:4186')) {
  runner = await createHttpRunner('http://127.0.0.1:4186');
} else {
  runner = createDirectRunner(opts.dataDir);
}

const summary = {
  at: new Date().toISOString(),
  transport: runner.transport,
  mode: opts.mode,
  localOnly: opts.localOnly,
  results: {},
};

try {
  if (opts.mode === 'clear') {
    summary.results.clear = await runner.clear();
  } else {
    if (opts.mode === 'seed' || opts.mode === 'seed-and-step') {
      summary.results.seed = await runner.seed({
        weeks: opts.weeks,
        day: opts.day,
        includeTodayPlan: opts.includeTodayPlan,
      });
    }

    if (opts.mode === 'step' || opts.mode === 'seed-and-step') {
      const steps = [];
      const totalDays = Math.max(1, Math.min(30, Number(opts.days) || 1));
      for (let i = 0; i < totalDays; i += 1) {
        const targetDay = shiftDay(opts.day, i);
        const res = await runner.step({
          day: targetDay,
          useAi: !opts.localOnly,
        });
        steps.push(res);
      }
      summary.results.steps = steps;
    }

    if (opts.mode === 'status' || opts.mode === 'seed' || opts.mode === 'seed-and-step') {
      summary.results.status = await runner.status(opts.day);
    }
  }

  if (opts.reportPath) {
    fs.mkdirSync(path.dirname(path.resolve(opts.reportPath)), { recursive: true });
    fs.writeFileSync(opts.reportPath, JSON.stringify(summary, null, 2), 'utf8');
  }

  if (opts.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(`[simulate-athletes] transport=${summary.transport} mode=${summary.mode}`);
    if (summary.results.clear) {
      console.log(`Cleared simulated students: ${summary.results.clear.clearedStudents}`);
    }
    if (summary.results.seed) {
      const s = summary.results.seed;
      console.log(
        `Seeded: totalSimulated=${s.totalSimulated} (+${s.createdStudents} new), plans=${s.seededPlans}, feedback=${s.seededFeedback}, readiness=${s.seededReadiness}, assessments=${s.seededAssessments}, messages=${s.seededMessages}, todayPlans=${s.todayPlansCreated}`
      );
    }
    if (summary.results.steps) {
      for (const st of summary.results.steps) {
        console.log(
          `Step ${st.day} [${st.engineMode}/${st.modelName}]: processed=${st.processedStudents}, readiness=${st.readinessLogged}, workouts=${st.workoutsLogged}, painAlerts=${st.painAlertsTriggered}, replies=${st.repliesSent}, followUps=${st.messagesSent}${st.fallbackReason ? ` (${st.fallbackReason})` : ''}`
        );
      }
    }
    if (summary.results.status) {
      const st = summary.results.status;
      console.log(
        `Status (${st.day}): simulated=${st.count}, pendingToday=${st.todayPending}, completedToday=${st.todayCompleted}, readiness=${st.todayReadiness}, waitingReply=${st.waitingReplyCount}, deepseek=${st.aiConfigured ? st.aiModel : 'not-configured'}`
      );
    }
  }
} finally {
  runner.close();
}
