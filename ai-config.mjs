import fs from 'node:fs';
import path from 'node:path';

let loadedEnvDir = '';

export function loadLocalEnv(rootDir) {
  const dir = path.resolve(rootDir);
  if (loadedEnvDir === dir) return false;
  loadedEnvDir = dir;

  const envPath = path.join(dir, '.env');
  if (!fs.existsSync(envPath)) return false;

  try {
    if (typeof process.loadEnvFile === 'function') {
      process.loadEnvFile(envPath);
      return true;
    }
  } catch {
    // Fallback to lightweight .env parser below.
  }

  try {
    const raw = fs.readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      if (!key || process.env[key] !== undefined) continue;
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      process.env[key] = val;
    }
    return true;
  } catch {
    return false;
  }
}

export function getDeepSeekConfig() {
  const apiKey = String(process.env.DEEPSEEK_API_KEY || '').trim();
  const model = String(process.env.DEEPSEEK_MODEL || 'deepseek-chat').trim() || 'deepseek-chat';
  const baseUrl =
    String(process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com')
      .trim()
      .replace(/\/+$/, '') || 'https://api.deepseek.com';
  const disableThinking = process.env.DEEPSEEK_DISABLE_THINKING === '1';

  return {
    apiKey,
    model,
    baseUrl,
    chatCompletionsUrl: `${baseUrl}/chat/completions`,
    configured: Boolean(apiKey),
    disableThinking,
  };
}

export function buildDeepSeekChatBody(config, payload) {
  return {
    model: config.model,
    ...(config.disableThinking ? { thinking: { type: 'disabled' } } : {}),
    ...payload,
  };
}
