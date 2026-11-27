export const PAIN_AREAS = [
  '颈部',
  '左肩',
  '右肩',
  '肘/腕',
  '上背/胸椎',
  '下背/腰部',
  '髋/臀',
  '左膝',
  '右膝',
  '大腿/腘绳肌',
  '小腿/跟腱',
  '踝/足',
];

export const GENDER_OPTIONS = ['', '男', '女', '其他'];
export const TRAINING_LEVELS = ['', '新手', '进阶', '高阶', '竞技'];

function check(ok, message, status = 400) {
  if (!ok) {
    throw Object.assign(new Error(message), { status });
  }
}

export function decodeJson(value) {
  if (value === undefined || value === null || value === '') return null;
  return typeof value === 'string' ? JSON.parse(value) : value;
}

function parseOptionalInt(value, min, max, label) {
  if (value === undefined || value === null || value === '') return null;
  const num = Number(value);
  check(Number.isInteger(num) && num >= min && num <= max, `${label}须为 ${min}–${max} 之间的整数`);
  return num;
}

function parseOptionalFloat(value, min, max, label) {
  if (value === undefined || value === null || value === '') return null;
  const num = Number(value);
  check(Number.isFinite(num) && num >= min && num <= max, `${label}须在 ${min}–${max} 之间`);
  return Math.round(num * 10) / 10;
}

function cleanTags(raw, maxItems, maxLen, label) {
  if (raw === undefined || raw === null || raw === '') return [];
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(/[，,、]+/)
      : null;
  check(list !== null, `${label}格式无效`);
  const unique = Array.from(
    new Set(
      list
        .map((item) => String(item || '').trim())
        .filter(Boolean)
    )
  );
  check(
    unique.length <= maxItems && unique.every((tag) => tag.length <= maxLen),
    `${label}最多 ${maxItems} 项，每项不超过 ${maxLen} 字`
  );
  return unique;
}

export function normalizeStudentProfile(raw) {
  if (raw === undefined || raw === null) return null;
  check(typeof raw === 'object' && !Array.isArray(raw), '学员档案格式无效');

  const gender = raw.gender == null ? '' : String(raw.gender).trim();
  check(GENDER_OPTIONS.includes(gender), '性别选项无效');

  const birthYear = parseOptionalInt(raw.birthYear, 1930, 2026, '出生年份');
  const heightCm = parseOptionalFloat(raw.heightCm, 80, 250, '身高(cm)');
  const weightKg = parseOptionalFloat(raw.weightKg, 20, 300, '体重(kg)');

  const trainingLevel = raw.trainingLevel == null ? '' : String(raw.trainingLevel).trim();
  check(TRAINING_LEVELS.includes(trainingLevel), '训练水平选项无效');

  const primaryGoal = raw.primaryGoal == null ? '' : String(raw.primaryGoal).trim();
  check(primaryGoal.length <= 200, '核心目标最多 200 字');

  const injuryTags = cleanTags(raw.injuryTags, 12, 24, '伤病/禁忌部位');

  const injuryNotes = raw.injuryNotes == null ? '' : String(raw.injuryNotes).trim();
  check(injuryNotes.length <= 500, '伤病与禁忌说明最多 500 字');

  const hasContent =
    Boolean(gender) ||
    birthYear !== null ||
    heightCm !== null ||
    weightKg !== null ||
    Boolean(trainingLevel) ||
    Boolean(primaryGoal) ||
    injuryTags.length > 0 ||
    Boolean(injuryNotes);

  if (!hasContent) return null;

  return {
    gender,
    birthYear,
    heightCm,
    weightKg,
    trainingLevel,
    primaryGoal,
    injuryTags,
    injuryNotes,
  };
}

export function normalizePainFlags(raw) {
  if (raw === undefined || raw === null) return null;
  check(typeof raw === 'object' && !Array.isArray(raw), '疼痛标记格式无效');

  const areas = cleanTags(raw.areas, 12, 24, '疼痛部位');
  const note = raw.note == null ? '' : String(raw.note).trim();
  check(note.length <= 200, '疼痛说明最多 200 字');

  const hasLevel = raw.level !== undefined && raw.level !== null && raw.level !== '';
  if (areas.length === 0 && !hasLevel && !note) {
    return null;
  }

  check(areas.length > 0, '标记疼痛时请至少选择一个身体部位');
  const level = parseOptionalInt(raw.level, 1, 10, '疼痛程度');
  check(level !== null, '请选择 1–10 的疼痛程度');

  return {
    areas,
    level,
    note,
  };
}

export function isPainAlert(painFlags) {
  if (!painFlags || typeof painFlags !== 'object') return false;
  return Number(painFlags.level) >= 4 && Array.isArray(painFlags.areas) && painFlags.areas.length > 0;
}

function scrubName(text, studentName) {
  if (!text) return '';
  return studentName ? String(text).replaceAll(studentName, '学员') : String(text);
}

export function sanitizeProfileForAi(rawProfile, studentName = '') {
  const profile = decodeJson(rawProfile);
  if (!profile || typeof profile !== 'object') return null;

  const out = {};
  if (profile.gender) out.gender = profile.gender;
  if (profile.birthYear != null) out.birthYear = profile.birthYear;
  if (profile.heightCm != null) out.heightCm = profile.heightCm;
  if (profile.weightKg != null) out.weightKg = profile.weightKg;
  if (profile.trainingLevel) out.trainingLevel = profile.trainingLevel;
  if (profile.primaryGoal) out.primaryGoal = scrubName(profile.primaryGoal, studentName).slice(0, 160);
  if (Array.isArray(profile.injuryTags) && profile.injuryTags.length > 0) {
    out.injuryTags = profile.injuryTags.slice(0, 12);
  }
  if (profile.injuryNotes) out.injuryNotes = scrubName(profile.injuryNotes, studentName).slice(0, 240);

  return Object.keys(out).length > 0 ? out : null;
}

export function sanitizePainForAi(rawPain, studentName = '') {
  const pain = decodeJson(rawPain);
  if (!pain || !Array.isArray(pain.areas) || pain.areas.length === 0) return null;
  return {
    areas: pain.areas.slice(0, 12),
    level: Number(pain.level) || null,
    ...(pain.note ? { note: scrubName(pain.note, studentName).slice(0, 160) } : {}),
  };
}
