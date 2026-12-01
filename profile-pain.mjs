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

const INJURY_RISK_RULES = [
  {
    key: 'knee',
    label: '膝关节',
    areaPattern: /膝|髌|半月板|前交叉|韧带/i,
    blockedPattern:
      /深蹲|分腿蹲|弓步|箭步|保加利亚|登阶|单腿蹲|箱式蹲|跳|落地|冲刺|小步跑|折返跑|加速跑|跑步|踢|跪姿|哈克|腿屈伸|leg\s*extension|squat|lunge|split\s*squat|jump|plyo|sprint|run|kneel|step-?up/i,
    safeMobilityPattern: /^(?!.*跪姿).*(拉伸|放松|泡沫轴|绕环|激活)/i,
    reason: '规避高冲击跳跃、跪姿及高屈膝负荷动作',
  },
  {
    key: 'low_back',
    label: '下背/腰部',
    areaPattern: /下背|腰|椎间盘|骶髂/i,
    blockedPattern:
      /硬拉|深蹲|早安|山羊挺身|罗马椅|仰卧起坐|V字|健腹轮|高翻|抓举|挺举|农夫行走|摆荡|划船.*杠铃|杠铃.*划船|deadlift|squat|good\s*morning|sit-?up|swing|clean|snatch|hyperextension/i,
    safeMobilityPattern: /拉伸|放松|泡沫轴|呼吸/i,
    reason: '规避高脊柱轴向负重、大负荷屈伸与爆发硬拉动作',
  },
  {
    key: 'shoulder',
    label: '肩关节',
    areaPattern: /肩|肩袖|肩峰|冈上肌/i,
    blockedPattern:
      /卧推|推举|肩推|过头|双杠|臂屈伸|俯卧撑|飞鸟|侧平举|提拉|抓举|挺举|引体|高翻|土耳其起立|bench|press|dip|push-?up|snatch|pull-?up|overhead|fly/i,
    safeMobilityPattern: /拉伸|放松|泡沫轴|外旋|面拉|绕环/i,
    reason: '规避过头推举、大负荷卧推、双杠与高张力悬垂拉动作',
  },
  {
    key: 'ankle_calf',
    label: '小腿/踝足',
    areaPattern: /小腿|跟腱|踝|足/i,
    blockedPattern:
      /跳|落地|冲刺|小步跑|折返跑|跑步|提踵|踮脚|单腿站立跳|jump|plyo|sprint|run|calf\s*raise|hop/i,
    safeMobilityPattern: /拉伸|放松|泡沫轴|绕环/i,
    reason: '规避跳跃落地、冲刺跑动及大负荷提踵动作',
  },
  {
    key: 'hip_hamstring',
    label: '髋/臀/腘绳肌',
    areaPattern: /髋|臀|大腿|腘绳肌|股二头|腹股沟/i,
    blockedPattern:
      /硬拉|冲刺|跑|跳|深蹲|分腿蹲|弓步|箭步|摆荡|腿弯举|北欧|deadlift|sprint|jump|squat|lunge|swing|nordic|curl/i,
    safeMobilityPattern: /拉伸|放松|泡沫轴|绕环/i,
    reason: '规避高速冲刺、重负荷髋铰链与大牵拉爆发动作',
  },
  {
    key: 'wrist_elbow',
    label: '肘/腕',
    areaPattern: /肘|腕|手腕|前臂/i,
    blockedPattern:
      /俯卧撑|卧推|弯举|臂屈伸|引体|农夫行走|硬拉|双杠|高翻|抓举|推举|平板支撑|push-?up|bench|curl|dip|pull-?up|clean|snatch|plank/i,
    safeMobilityPattern: /拉伸|放松|绕环/i,
    reason: '规避高腕部承重、握持拉扯及肘关节高张力推拉动作',
  },
  {
    key: 'neck',
    label: '颈部',
    areaPattern: /颈|斜方/i,
    blockedPattern:
      /颈部负重|过头|耸肩|倒立|杠铃后深蹲|neck\s*harness|shrug|overhead/i,
    safeMobilityPattern: /拉伸|放松|绕环/i,
    reason: '规避颈部负重、过头支撑及上斜方肌高负荷动作',
  },
  {
    key: 'upper_back',
    label: '上背/胸椎',
    areaPattern: /上背|胸椎|肩胛/i,
    blockedPattern:
      /高翻|抓举|挺举|硬拉|杠铃划船|耸肩|clean|snatch|deadlift|barbell\s*row/i,
    safeMobilityPattern: /拉伸|放松|泡沫轴|面拉|外旋/i,
    reason: '规避高冲击奥举与大负荷上背拉扯动作',
  },
];

function extractAvoidanceText(extraText) {
  const text = String(extraText || '').trim();
  if (!text) return '';
  const signal = /避开|避伤|规避|保护|伤病|伤痛|受伤|疼痛|疼|痛|不适|拉伤|肌腱|腱炎|劳损|复健|康复/;
  if (!signal.test(text)) return '';
  return text
    .split(/[，,。；;！!？?\n]+/)
    .filter((clause) => signal.test(clause))
    .join(' ');
}

export function collectInjuryRiskAreas({ profile = null, painAlerts = [], extraText = '' } = {}) {
  const areaLabels = new Set();
  const rawSources = [];

  if (Array.isArray(profile?.injuryTags)) {
    for (const tag of profile.injuryTags) {
      const cleaned = String(tag || '').trim();
      if (cleaned) {
        areaLabels.add(cleaned);
        rawSources.push(cleaned);
      }
    }
  }
  if (profile?.injuryNotes) {
    rawSources.push(String(profile.injuryNotes));
  }
  if (Array.isArray(painAlerts)) {
    for (const alert of painAlerts) {
      if (!alert || !Array.isArray(alert.areas)) continue;
      if (alert.level != null && Number(alert.level) < 4) continue;
      for (const area of alert.areas) {
        const cleaned = String(area || '').trim();
        if (cleaned) {
          areaLabels.add(cleaned);
          rawSources.push(cleaned);
        }
      }
      if (alert.note) rawSources.push(String(alert.note));
    }
  }
  const avoidanceClause = extractAvoidanceText(extraText);
  if (avoidanceClause) {
    rawSources.push(avoidanceClause);
  }

  const combinedText = rawSources.join(' ');
  const groups = [];
  for (const rule of INJURY_RISK_RULES) {
    if (rule.areaPattern.test(combinedText)) {
      groups.push(rule);
    }
  }

  const labels =
    areaLabels.size > 0
      ? Array.from(areaLabels)
      : groups.map((rule) => rule.label);

  return {
    groups,
    labels,
  };
}

export function checkExerciseContraindication(exercise, riskProfile) {
  if (!riskProfile || !Array.isArray(riskProfile.groups) || riskProfile.groups.length === 0) {
    return { blocked: false, reasons: [] };
  }

  const name = typeof exercise === 'string' ? exercise : String(exercise?.name || '');
  const en = typeof exercise === 'string' ? '' : String(exercise?.en || '');
  const notes = typeof exercise === 'string' ? '' : String(exercise?.notes || '');
  const searchText = `${name} ${en} ${notes}`.trim();
  const reasons = [];

  for (const rule of riskProfile.groups) {
    if (rule.safeMobilityPattern && rule.safeMobilityPattern.test(name)) {
      continue;
    }
    if (rule.blockedPattern.test(searchText)) {
      reasons.push(`${rule.label}：${rule.reason}`);
    }
  }

  return {
    blocked: reasons.length > 0,
    reasons,
  };
}

export function filterSafeExercises(exercises, riskProfile) {
  const safe = [];
  const excluded = [];

  for (const exercise of exercises || []) {
    const verdict = checkExerciseContraindication(exercise, riskProfile);
    if (verdict.blocked) {
      excluded.push({ exercise, reasons: verdict.reasons });
    } else {
      safe.push(exercise);
    }
  }

  return { safe, excluded };
}
