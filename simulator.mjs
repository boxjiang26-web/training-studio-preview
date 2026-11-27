import { randomUUID } from 'node:crypto';
import { buildDeepSeekChatBody, getDeepSeekConfig } from './ai-config.mjs';
import { isPasswordAuthEnabled } from './auth.mjs';
import { CATALOG, DEFAULT_MOVES } from './exercise-retriever.mjs';
import {
  PAIN_AREAS,
  decodeJson,
  isPainAlert,
  normalizePainFlags,
  normalizeStudentProfile,
} from './profile-pain.mjs';
import { normalizeExerciseItem, normalizeSetLogs } from './strength.mjs';

const BUILTIN_NAMES = new Set([
  ...DEFAULT_MOVES.map((item) => item.name),
  ...CATALOG.map((item) => item.name),
]);

function pickCatalogMove(keywords, fallback) {
  for (const kw of keywords) {
    const exact = CATALOG.find((row) => row.name === kw);
    if (exact) return exact.name;
    const partial = CATALOG.find((row) => row.name.includes(kw));
    if (partial) return partial.name;
  }
  return BUILTIN_NAMES.has(fallback) ? fallback : '徒手深蹲';
}

const MOVES = {
  squat: pickCatalogMove(['杠铃后深蹲', '超负荷离心深蹲', '深蹲'], '徒手深蹲'),
  deadlift: pickCatalogMove(['六角杠铃硬拉', '罗马尼亚硬拉', '硬拉'], '徒手深蹲'),
  bench: pickCatalogMove(['杠铃卧推', '哑铃卧推', '卧推'], '俯卧撑'),
  row: pickCatalogMove(['划船', '俯身划船', '坐姿划船'], '弹力带划船'),
  jump: pickCatalogMove(['六角杠铃反向纵跳', '跳箱', '跳深', '纵跳'], '徒手深蹲'),
  lunge: pickCatalogMove(['分腿蹲', '弓箭步', '保加利亚'], '徒手深蹲'),
  stretch: pickCatalogMove(['最伟大拉伸', '髋部拉伸', '拉伸'], '髋部拉伸'),
  core: '平板支撑',
  pushup: '俯卧撑',
  bandRow: '弹力带划船',
  bodySquat: '徒手深蹲',
};

export const SIM_PERSONAS = [
  {
    key: 'power-lin',
    name: '林燃',
    archetype: '力量举进阶',
    compliance: 0.95,
    baseRpe: 8,
    baseReadiness: 4.1,
    painTriggerArea: '下背/腰部',
    painTriggerProb: 0.2,
    painTriggerLevel: 3,
    chatStyle: '数据控，喜欢汇报具体重量和杠铃速度，沟通干脆',
    profile: {
      gender: '男',
      birthYear: 2000,
      heightCm: 178,
      weightKg: 82.5,
      trainingLevel: '高阶',
      primaryGoal: '12周内深蹲突破150kg、硬拉突破190kg',
      injuryTags: ['下背/腰部'],
      injuryNotes: '高强度硬拉后偶有下背紧绷，需注意热身激活与组间控制',
    },
    assessments: [
      { metric: '深蹲 1RM', unit: 'kg', base: 132, delta: 6 },
      { metric: '硬拉 1RM', unit: 'kg', base: 168, delta: 8 },
    ],
    starterQuestion: '教练你好，这周深蹲最后一组感觉底部起身略慢，下周需要维持重量还是微降 5% 巩固动作速度？',
    planTemplate: [
      { name: MOVES.squat, sets: 4, qty: 5, unit: '次', load: 112.5, loadUnit: 'kg', targetRpe: 8, restSec: 180, tempo: '3-1-1-0', cue: '保持核心刚性与膝盖轨迹' },
      { name: MOVES.deadlift, sets: 3, qty: 5, unit: '次', load: 140, loadUnit: 'kg', targetRpe: 8, restSec: 180, cue: '髋铰链主导，避免圆背' },
      { name: MOVES.core, sets: 3, qty: 45, unit: '秒', loadUnit: '自重', targetRpe: 7, restSec: 60 },
    ],
  },
  {
    key: 'hoops-su',
    name: '苏晴',
    archetype: '篮球爆发力（右膝既往史）',
    compliance: 0.9,
    baseRpe: 7.5,
    baseReadiness: 3.8,
    painTriggerArea: '右膝',
    painTriggerProb: 0.55,
    painTriggerLevel: 5,
    chatStyle: '积极认真，对膝盖感受非常敏感，落地不适会及时反馈',
    profile: {
      gender: '女',
      birthYear: 2004,
      heightCm: 171,
      weightKg: 61,
      trainingLevel: '进阶',
      primaryGoal: '提升摸高纵跳与防守横移爆发，同时保护右膝',
      injuryTags: ['右膝'],
      injuryNotes: '既往右膝髌腱炎，连续高冲击跳跃或大负荷深蹲易诱发膝前刺痛',
    },
    assessments: [
      { metric: '立定跳远', unit: '厘米', base: 212, delta: 6 },
      { metric: '助跑纵跳', unit: '厘米', base: 54, delta: 3 },
    ],
    starterQuestion: '教练，昨天打完半场对抗感觉右膝髌骨下方有点发紧，今天的跳跃和下肢课需要降冲击吗？',
    planTemplate: [
      { name: MOVES.jump, sets: 3, qty: 5, unit: '次', load: 20, loadUnit: 'kg', targetRpe: 7, restSec: 120, cue: '轻柔缓冲落地，若右膝不适立刻停' },
      { name: MOVES.lunge, sets: 3, qty: 8, unit: '次', load: 24, loadUnit: 'kg', targetRpe: 7.5, restSec: 90, cue: '控制离心下放' },
      { name: MOVES.stretch, sets: 2, qty: 40, unit: '秒', loadUnit: '自重', restSec: 45 },
    ],
  },
  {
    key: 'office-zhou',
    name: '周默',
    archetype: '高压熬夜减脂上班族',
    compliance: 0.72,
    baseRpe: 7,
    baseReadiness: 2.1,
    painTriggerArea: '下背/腰部',
    painTriggerProb: 0.25,
    painTriggerLevel: 3,
    chatStyle: '工作忙常熬夜，语气温和但经常道歉说昨晚睡晚了、精力不够',
    profile: {
      gender: '男',
      birthYear: 1993,
      heightCm: 175,
      weightKg: 84.5,
      trainingLevel: '新手',
      primaryGoal: '3个月减脂 8kg，改善久坐腰酸与精力不足',
      injuryTags: ['下背/腰部'],
      injuryNotes: '长期久坐加班，睡眠常不足 6 小时，下背易疲劳',
    },
    assessments: [
      { metric: '体重', unit: 'kg', base: 86.2, delta: -1.7 },
      { metric: '静息心率', unit: 'bpm', base: 76, delta: -4 },
    ],
    starterQuestion: '教练不好意思，昨晚上线熬到两点半，今天状态比较差，我把重量稍微调轻完成可以吗？',
    planTemplate: [
      { name: MOVES.bodySquat, sets: 3, qty: 12, unit: '次', loadUnit: '自重', targetRpe: 6.5, restSec: 75 },
      { name: MOVES.pushup, sets: 3, qty: 10, unit: '次', loadUnit: '自重', targetRpe: 7, restSec: 75 },
      { name: MOVES.bandRow, sets: 3, qty: 15, unit: '次', loadUnit: '自重', targetRpe: 6.5, restSec: 60 },
    ],
  },
  {
    key: 'runner-chen',
    name: '陈越',
    archetype: '半马跑者力量补强',
    compliance: 0.92,
    baseRpe: 7,
    baseReadiness: 4.0,
    painTriggerArea: '小腿/跟腱',
    painTriggerProb: 0.35,
    painTriggerLevel: 4,
    chatStyle: '自律细致，会顺带提本周跑量和配速',
    profile: {
      gender: '男',
      birthYear: 1997,
      heightCm: 173,
      weightKg: 65,
      trainingLevel: '进阶',
      primaryGoal: '半马破 1 小时 35 分，强化单腿稳定与防伤能力',
      injuryTags: ['小腿/跟腱'],
      injuryNotes: '周跑量超过 50km 时跟腱与比目鱼肌偶有晨僵',
    },
    assessments: [
      { metric: '5公里配速测试', unit: '秒', base: 1290, delta: -35 },
      { metric: '单腿提踵耐力', unit: '次', base: 24, delta: 5 },
    ],
    starterQuestion: '本周跑量加到了 52 公里，今天跑完间歇小腿有点紧，下肢力量课我重点把离心做慢可以吗？',
    planTemplate: [
      { name: MOVES.lunge, sets: 3, qty: 10, unit: '次', load: 30, loadUnit: 'kg', targetRpe: 7, restSec: 90 },
      { name: MOVES.deadlift, sets: 3, qty: 8, unit: '次', load: 65, loadUnit: 'kg', targetRpe: 7, restSec: 120 },
      { name: MOVES.stretch, sets: 2, qty: 45, unit: '秒', loadUnit: '自重', restSec: 45 },
    ],
  },
  {
    key: 'home-gu',
    name: '顾晚',
    archetype: '居家徒手新手',
    compliance: 0.85,
    baseRpe: 6.5,
    baseReadiness: 4.2,
    painTriggerArea: '肘/腕',
    painTriggerProb: 0.12,
    painTriggerLevel: 2,
    chatStyle: '礼貌好奇，经常问动作发力感和呼吸配合',
    profile: {
      gender: '女',
      birthYear: 1998,
      heightCm: 163,
      weightKg: 54,
      trainingLevel: '新手',
      primaryGoal: '居家每周坚持 3 练，改善体态与核心力量',
      injuryTags: [],
      injuryNotes: '无明确旧伤，仅居家瑜伽垫与弹力带训练',
    },
    assessments: [
      { metric: '平板支撑', unit: '秒', base: 40, delta: 20 },
      { metric: '跪姿俯卧撑', unit: '次', base: 10, delta: 6 },
    ],
    starterQuestion: '教练，我做平板支撑到后 15 秒腰会有点塌，是不是先把每组拆成 30 秒更稳妥呀？',
    planTemplate: [
      { name: MOVES.bodySquat, sets: 3, qty: 12, unit: '次', loadUnit: '自重', targetRpe: 6.5, restSec: 60 },
      { name: MOVES.bandRow, sets: 3, qty: 12, unit: '次', loadUnit: '自重', targetRpe: 6.5, restSec: 60 },
      { name: MOVES.core, sets: 3, qty: 35, unit: '秒', loadUnit: '自重', targetRpe: 7, restSec: 60 },
    ],
  },
  {
    key: 'grinder-shen',
    name: '沈川',
    archetype: '过载自律狠人（高 RPE 代表）',
    compliance: 0.98,
    baseRpe: 9.2,
    baseReadiness: 3.1,
    painTriggerArea: '左肩',
    painTriggerProb: 0.4,
    painTriggerLevel: 4,
    chatStyle: '好胜心强，总想自己多加 2.5-5kg 冲极限，需要教练按住别过度训练',
    profile: {
      gender: '男',
      birthYear: 1995,
      heightCm: 180,
      weightKg: 79,
      trainingLevel: '进阶',
      primaryGoal: '上肢增肌与卧推突破 110kg',
      injuryTags: ['左肩'],
      injuryNotes: '左肩前束在大重量卧推底端偶有弹响，易过度冲极限导致高 RPE',
    },
    assessments: [
      { metric: '卧推 1RM', unit: 'kg', base: 96, delta: 4 },
      { metric: '引体向上', unit: '次', base: 12, delta: 2 },
    ],
    starterQuestion: '今天感觉状态不错，我把最后两组卧推自己多加了 5kg 顶到力竭，左肩稍微有点酸应该没事吧？',
    planTemplate: [
      { name: MOVES.bench, sets: 4, qty: 6, unit: '次', load: 85, loadUnit: 'kg', targetRpe: 8.5, restSec: 150, cue: '肩胛下沉收紧，切勿盲目冲 RPE 10' },
      { name: MOVES.row, sets: 4, qty: 8, unit: '次', load: 60, loadUnit: 'kg', targetRpe: 8, restSec: 120 },
      { name: MOVES.pushup, sets: 3, qty: 15, unit: '次', loadUnit: '自重', targetRpe: 8.5, restSec: 90 },
    ],
  },
  {
    key: 'rehab-xu',
    name: '许知',
    archetype: '久坐肩颈康复与柔韧恢复',
    compliance: 0.88,
    baseRpe: 5.5,
    baseReadiness: 3.7,
    painTriggerArea: '右肩',
    painTriggerProb: 0.45,
    painTriggerLevel: 4,
    chatStyle: '注重体感和恢复节奏，反馈详细',
    profile: {
      gender: '女',
      birthYear: 1991,
      heightCm: 165,
      weightKg: 58,
      trainingLevel: '新手',
      primaryGoal: '缓解长期伏案导致的颈肩僵硬与右肩活动度受限',
      injuryTags: ['颈部', '右肩'],
      injuryNotes: '久坐办公族，高举过头推举易触发右肩前侧夹挤，需以拉类与胸椎灵活度为主',
    },
    assessments: [
      { metric: '胸椎旋转活动度', unit: '度', base: 38, delta: 7 },
    ],
    starterQuestion: '教练，弹力带划船做完肩背轻松很多，但右手高举还是略卡，这周继续保持低负荷灵活度练习吗？',
    planTemplate: [
      { name: MOVES.stretch, sets: 3, qty: 40, unit: '秒', loadUnit: '自重', targetRpe: 5, restSec: 45, cue: '配合缓慢呼气打开胸椎' },
      { name: MOVES.bandRow, sets: 3, qty: 12, unit: '次', loadUnit: '自重', targetRpe: 6, restSec: 60, cue: '沉肩夹背，避免耸肩代偿' },
      { name: MOVES.core, sets: 2, qty: 30, unit: '秒', loadUnit: '自重', targetRpe: 6, restSec: 60 },
    ],
  },
];

function check(ok, message, status = 400) {
  if (!ok) throw Object.assign(new Error(message), { status });
}

function isValidDate(day) {
  return (
    typeof day === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(day) &&
    new Date(`${day}T00:00:00Z`).toJSON()?.startsWith(day) === true
  );
}

export function localToday() {
  const now = new Date();
  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ].join('-');
}

function shiftDay(day, offset) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}

function hashSeed(input) {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

function roundHalf(value) {
  return Math.round(value * 2) / 2;
}

export function isSimulatorEnabled() {
  if (!isPasswordAuthEnabled()) return true;
  return process.env.ENABLE_SIMULATOR === '1';
}

function buildPersonaLookup(simPersonaRaw) {
  const parsed = decodeJson(simPersonaRaw);
  const preset = parsed?.key ? SIM_PERSONAS.find((p) => p.key === parsed.key) : null;
  if (preset) return { ...preset, ...parsed };
  return (
    parsed || {
      key: 'custom-sim',
      name: '模拟学员',
      archetype: '通用模拟学员',
      compliance: 0.85,
      baseRpe: 7,
      baseReadiness: 3.6,
      painTriggerArea: '下背/腰部',
      painTriggerProb: 0.2,
      painTriggerLevel: 3,
      chatStyle: '自然简洁',
      planTemplate: SIM_PERSONAS[2].planTemplate,
    }
  );
}

function simulateReadinessDeterministic(persona, day) {
  const r1 = hashSeed(`${persona.key}:r1:${day}`);
  const r2 = hashSeed(`${persona.key}:r2:${day}`);
  const r3 = hashSeed(`${persona.key}:r3:${day}`);
  const r4 = hashSeed(`${persona.key}:r4:${day}`);
  const clampScale = (v) => Math.max(1, Math.min(5, Math.round(v)));

  const base = persona.baseReadiness ?? 3.6;
  const sleep = clampScale(base + (r1 - 0.5) * 1.4 - (persona.key === 'office-zhou' ? 0.5 : 0));
  const fatigue = clampScale(base + (r2 - 0.5) * 1.4 - (persona.key === 'grinder-shen' ? 0.4 : 0));
  const soreness = clampScale(base + (r3 - 0.5) * 1.4);
  const mood = clampScale(base + (r4 - 0.45) * 1.2);
  const score = Math.round(((sleep + fatigue + soreness + mood) / 4) * 10) / 10;

  let note = '整体状态平稳，按计划推进。';
  if (score <= 2.5) {
    note = persona.key === 'office-zhou' ? '昨晚加班睡太晚，今天精力偏低。' : '身体略感疲劳，建议热身拉长并控制强度。';
  } else if (persona.painTriggerArea && r3 < 0.35) {
    note = `晨起感觉${persona.painTriggerArea}轻微发紧，训练前会多做激活。`;
  }

  return { sleep, fatigue, soreness, mood, score, note };
}

function buildSimulatedSetLogs(planItems, persona, day, options = {}) {
  const compliance = options.completedRatio ?? persona.compliance ?? 0.85;
  const weightAdjPct = options.weightAdjustmentPct ?? 0;
  const progressionFactor = options.progressionFactor ?? 1;

  const rawLogs = planItems.map((item, itemIndex) => {
    const setsCount = item.sets;
    const baseLoad =
      item.load != null && item.load > 0 && (item.loadUnit === 'kg' || item.loadUnit === 'lb')
        ? item.load
        : null;
    const unit = item.loadUnit === 'lb' ? 'lb' : 'kg';

    return Array.from({ length: setsCount }, (_, setIdx) => {
      const roll = hashSeed(`${persona.key}:set:${day}:${itemIndex}:${setIdx}`);
      const done = setIdx === 0 ? true : roll <= compliance + 0.08;
      const grinderBoost = persona.key === 'grinder-shen' && setIdx === setsCount - 1 ? 1.04 : 1;
      const effectiveLoad =
        baseLoad != null
          ? Math.max(0.5, roundHalf(baseLoad * progressionFactor * (1 + weightAdjPct / 100) * grinderBoost))
          : null;
      const reps =
        item.unit === '次'
          ? Math.max(1, done ? item.qty : Math.max(1, item.qty - 2))
          : null;

      return {
        done,
        weight: item.unit === '次' ? effectiveLoad : null,
        unit,
        reps,
      };
    });
  });

  const normalized = normalizeSetLogs(rawLogs, planItems);
  const sets = normalized.map((row) => row.map((entry) => entry.done));
  return { setLogs: normalized, sets };
}

function simulateWorkoutDeterministic(persona, planItems, day, readiness, options = {}) {
  const roll = hashSeed(`${persona.key}:workout:${day}`);
  const isLow = readiness && readiness.score <= 2.5;
  const completedRatio = isLow ? Math.max(0.6, (persona.compliance || 0.85) - 0.15) : persona.compliance || 0.85;
  const weightAdjustmentPct =
    persona.key === 'grinder-shen' ? 3 : isLow ? -5 : (roll - 0.5) * 4;

  const { setLogs, sets } = buildSimulatedSetLogs(planItems, persona, day, {
    completedRatio,
    weightAdjustmentPct,
    progressionFactor: options.progressionFactor ?? 1,
  });

  const baseRpe = persona.baseRpe ?? 7;
  const rpeRaw = baseRpe + (isLow ? 1 : 0) + (roll - 0.45) * 1.8;
  const rpe = Math.max(1, Math.min(10, Math.round(rpeRaw)));

  const forcePain = options.forcePain === true;
  const triggersPain =
    Boolean(persona.painTriggerArea) &&
    (forcePain || hashSeed(`${persona.key}:pain:${day}`) < (persona.painTriggerProb ?? 0.2));

  const painFlags = triggersPain
    ? normalizePainFlags({
        areas: [persona.painTriggerArea],
        level: Math.max(1, Math.min(10, (persona.painTriggerLevel ?? 4) + (roll > 0.7 ? 1 : 0))),
        note: `执行${planItems[0]?.name || '主项'}后半段感觉${persona.painTriggerArea}有酸胀/牵拉感`,
      })
    : null;

  let note = `按计划完成训练（${persona.archetype}），整体节奏可控。`;
  if (painFlags && painFlags.level >= 4) {
    note = `主项后半段${painFlags.areas.join('、')}出现明显不适（${painFlags.level}/10），最后一组放慢了速度。`;
  } else if (rpe >= 9) {
    note = '今天最后两组咬牙顶完了，力竭感很强，肌肉泵感拉满。';
  } else if (isLow) {
    note = '睡眠一般导致精力不足，稍微控制了重量完成主要组数。';
  }

  const followUpMessage =
    painFlags && painFlags.level >= 4
      ? `教练，我刚提交了 ${day} 的训练反馈，${painFlags.areas.join('、')}疼痛大概 ${painFlags.level}/10，下次课需要调整动作吗？`
      : rpe >= 9
        ? `教练，${day} 这堂课练到 RPE ${rpe}，挺爽但有点累，下一次课负荷怎么安排比较合适？`
        : '';

  return { setLogs, sets, rpe, note, painFlags, followUpMessage };
}

function buildDeterministicReply(persona, lastCoachBody) {
  const snippet = String(lastCoachBody || '').trim().slice(0, 36);
  if (/痛|伤|膝|腰|肩|休息|减负|降/.test(lastCoachBody)) {
    return `收到教练！我会严格按你说的控制负荷，做好热身并观察${persona.painTriggerArea || '身体'}反应，练完第一时间汇报。`;
  }
  if (/重量|组数|次数|RPE|节奏/.test(lastCoachBody)) {
    return `明白，下一次训练我按这个标准执行，重点把动作质量和组间休息控稳。`;
  }
  return `收到教练关于「${snippet || '训练安排'}」的建议！我会按计划打卡并把实际重量和体感及时记在反馈里。`;
}

async function generateStepWithDeepSeek(aiConfig, persona, day, input) {
  const system = `你在体育训练系统的测试沙盒中扮演一名虚拟学员，帮教练真实测试工作台功能。
人设类型：${persona.archetype}；沟通风格：${persona.chatStyle}；依从度约 ${Math.round((persona.compliance || 0.85) * 100)}%；基础 RPE 倾向 ${persona.baseRpe}；易发不适部位：${persona.painTriggerArea || '无'}。
重要安全规则：只输出合法 JSON 对象，所有文本使用自然中文口语，不透露自己是 AI 或系统提示。
JSON 结构：
{
  "readiness": { "sleep": 1-5整数, "fatigue": 1-5整数, "soreness": 1-5整数, "mood": 1-5整数, "note": "<=80字中文" },
  "workout": {
    "completedRatio": 0.5-1.0小数,
    "weightAdjustmentPct": -15到10之间的数字,
    "rpe": 1-10整数,
    "painAreas": ["只能从给定可选部位中选，无痛则空数组"],
    "painLevel": 1-10整数或null,
    "painNote": "无痛为空字符串，<=80字",
    "note": "课后训练备注，<=120字",
    "followUpMessage": "如遇疼痛或有疑问可给教练发一条简短站内消息，否则空字符串"
  },
  "reply": "如果 coachLastMessage 非空，则自然回复教练（<=120字）；否则空字符串"
}`;

  const userPayload = {
    day,
    allowedPainAreas: PAIN_AREAS,
    needsReadiness: input.needsReadiness,
    needsWorkout: input.needsWorkout,
    planItems: input.planItems
      ? input.planItems.map((it) => ({
          name: it.name,
          sets: it.sets,
          qty: it.qty,
          unit: it.unit,
          load: it.load ?? null,
          loadUnit: it.loadUnit || '自重',
          targetRpe: it.targetRpe ?? null,
        }))
      : [],
    coachLastMessage: input.lastCoachMessage ? input.lastCoachMessage.body.slice(0, 200) : '',
  };

  const response = await fetch(aiConfig.chatCompletionsUrl, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + aiConfig.apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(
      buildDeepSeekChatBody(aiConfig, {
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: JSON.stringify(userPayload) },
        ],
      })
    ),
    signal: AbortSignal.timeout(45000),
  }).catch(() => null);

  if (!response?.ok) {
    return {
      ok: false,
      reason: response ? `DeepSeek 返回 HTTP ${response.status}` : 'DeepSeek 请求超时或网络失败',
    };
  }

  try {
    const payload = await response.json();
    const content = payload?.choices?.[0]?.message?.content;
    const parsed = JSON.parse(content);
    return { ok: true, data: parsed };
  } catch {
    return { ok: false, reason: 'DeepSeek 返回非合法 JSON' };
  }
}

export async function getSimulationStatus(db, dayInput) {
  const day = isValidDate(dayInput) ? dayInput : localToday();
  const aiCfg = getDeepSeekConfig();
  const simStudents = await db.all(
    'SELECT id, name, profile, sim_persona FROM students WHERE is_simulated = 1 AND archived = 0 ORDER BY id'
  );

  let todayPending = 0;
  let todayCompleted = 0;
  let todayReadiness = 0;
  let waitingReplyCount = 0;
  const students = [];

  for (const row of simStudents) {
    const persona = buildPersonaLookup(row.sim_persona);
    const plan = await db.one(
      'SELECT id FROM plans WHERE owner = ? AND day = ? ORDER BY rev DESC LIMIT 1',
      row.id,
      day
    );
    const fb = plan ? await db.one('SELECT id, rpe FROM feedback WHERE plan = ?', plan.id) : null;
    const rd = await db.one('SELECT score FROM readiness WHERE student = ? AND day = ?', row.id, day);
    const lastMsg = await db.one(
      'SELECT sender FROM messages WHERE student = ? ORDER BY id DESC LIMIT 1',
      row.id
    );

    if (rd) todayReadiness += 1;
    if (plan) {
      if (fb) todayCompleted += 1;
      else todayPending += 1;
    }
    const needsReply = lastMsg?.sender === 'coach';
    if (needsReply) waitingReplyCount += 1;

    students.push({
      id: row.id,
      name: row.name,
      key: persona.key,
      archetype: persona.archetype,
      todayStatus: !plan ? 'rest' : fb ? 'completed' : 'pending',
      readinessScore: rd?.score ?? null,
      needsReply,
    });
  }

  return {
    enabled: isSimulatorEnabled(),
    aiConfigured: aiCfg.configured,
    aiModel: aiCfg.model,
    day,
    count: simStudents.length,
    todayPending,
    todayCompleted,
    todayReadiness,
    waitingReplyCount,
    students,
  };
}

export async function seedSimulatedRoster(db, options = {}) {
  const weeks = options.weeks == null ? 3 : Number(options.weeks);
  check(Number.isInteger(weeks) && weeks >= 1 && weeks <= 8, '历史周数须为 1–8 的整数');
  const day = options.day ? String(options.day) : localToday();
  check(isValidDate(day), '日期无效');
  const includeTodayPlan = options.includeTodayPlan !== false;

  return db.transaction(true, async (tx) => {
    const existingRows = await tx.all(
      'SELECT id, name, sim_persona FROM students WHERE is_simulated = 1 ORDER BY id'
    );
    const existingByKey = new Map();
    for (const row of existingRows) {
      const p = decodeJson(row.sim_persona);
      if (p?.key) existingByKey.set(p.key, row.id);
    }

    let createdStudents = 0;
    let seededPlans = 0;
    let seededFeedback = 0;
    let seededReadiness = 0;
    let seededAssessments = 0;
    let seededMessages = 0;
    let todayPlansCreated = 0;

    const simStudentIds = [];

    for (const [personaIdx, persona] of SIM_PERSONAS.entries()) {
      let sid = existingByKey.get(persona.key);
      const profileJson = JSON.stringify(normalizeStudentProfile(persona.profile));
      const personaJson = JSON.stringify({
        key: persona.key,
        archetype: persona.archetype,
        compliance: persona.compliance,
        baseRpe: persona.baseRpe,
        baseReadiness: persona.baseReadiness,
        painTriggerArea: persona.painTriggerArea,
        painTriggerProb: persona.painTriggerProb,
        painTriggerLevel: persona.painTriggerLevel,
        chatStyle: persona.chatStyle,
      });

      if (!sid) {
        sid = await tx.createStudent(persona.name);
        await tx.run(
          'UPDATE students SET is_simulated = 1, profile = ?, sim_persona = ?, archived = 0 WHERE id = ?',
          profileJson,
          personaJson,
          sid
        );
        createdStudents += 1;
      } else {
        await tx.run(
          'UPDATE students SET archived = 0, profile = COALESCE(profile, ?), sim_persona = ? WHERE id = ?',
          profileJson,
          personaJson,
          sid
        );
      }
      simStudentIds.push(sid);

      // Seed historical workouts over the past `weeks` weeks (up to yesterday).
      const totalHistoryDays = weeks * 7;
      for (let back = totalHistoryDays; back >= 1; back -= 1) {
        const targetDay = shiftDay(day, -back);
        const dow = new Date(`${targetDay}T00:00:00Z`).getUTCDay(); // 0=Sun..6=Sat
        const trainDays = personaIdx % 2 === 0 ? [1, 3, 5] : [2, 4, 6];

        // Readiness for the most recent 7 days before today.
        if (back <= 7) {
          const hasRd = await tx.one('SELECT day FROM readiness WHERE student = ? AND day = ?', sid, targetDay);
          if (!hasRd) {
            const rd = simulateReadinessDeterministic(persona, targetDay);
            await tx.run(
              'INSERT INTO readiness(student, day, sleep, fatigue, soreness, mood, note, score, updated) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(student, day) DO NOTHING',
              sid,
              targetDay,
              rd.sleep,
              rd.fatigue,
              rd.soreness,
              rd.mood,
              rd.note,
              rd.score,
              new Date().toISOString()
            );
            seededReadiness += 1;
          }
        }

        if (!trainDays.includes(dow)) continue;
        const occupiedPlan = await tx.one('SELECT id FROM plans WHERE owner = ? AND day = ? LIMIT 1', sid, targetDay);
        const occupiedDraft = await tx.one('SELECT rev FROM drafts WHERE owner = ? AND day = ? LIMIT 1', sid, targetDay);
        if (occupiedPlan || occupiedDraft) continue;

        const progressRatio = (totalHistoryDays - back) / Math.max(1, totalHistoryDays);
        const progressionFactor = 0.94 + progressRatio * 0.08;
        const normalizedItems = persona.planTemplate.map((item) =>
          normalizeExerciseItem(item, BUILTIN_NAMES)
        );
        const itemsJson = JSON.stringify(normalizedItems);
        await tx.upsertDraft(sid, targetDay, 1, itemsJson);
        await tx.insertPlanIfAbsent(sid, targetDay, 1, itemsJson);
        seededPlans += 1;

        const planRow = await tx.one(
          'SELECT id FROM plans WHERE owner = ? AND day = ? ORDER BY rev DESC LIMIT 1',
          sid,
          targetDay
        );
        if (planRow) {
          const rd = simulateReadinessDeterministic(persona, targetDay);
          // Ensure demo-friendly alerts in the most recent week for Su (pain) and Shen (RPE).
          const forcePain = persona.key === 'hoops-su' && back <= 4;
          const simW = simulateWorkoutDeterministic(persona, normalizedItems, targetDay, rd, {
            progressionFactor,
            forcePain,
          });
          await tx.run(
            'INSERT INTO feedback(id, plan, rpe, note, sets, set_logs, pain_flags) VALUES(?,?,?,?,?,?,?)',
            randomUUID(),
            planRow.id,
            simW.rpe,
            simW.note,
            JSON.stringify(simW.sets),
            JSON.stringify(simW.setLogs),
            simW.painFlags ? JSON.stringify(simW.painFlags) : null
          );
          seededFeedback += 1;
        }
      }

      // Seed 2 longitudinal assessments per persona.
      for (const test of persona.assessments || []) {
        const firstDay = shiftDay(day, -Math.max(14, weeks * 7));
        const recentDay = shiftDay(day, -2);
        for (const [dStr, val] of [
          [firstDay, test.base],
          [recentDay, Math.round((test.base + test.delta) * 10) / 10],
        ]) {
          const existed = await tx.one(
            'SELECT student FROM assessments WHERE student = ? AND metric = ? AND unit = ? AND day = ?',
            sid,
            test.metric,
            test.unit,
            dStr
          );
          if (!existed) {
            await tx.run(
              'INSERT INTO assessments(student, day, metric, unit, score) VALUES(?,?,?,?,?) ON CONFLICT(student, metric, unit, day) DO NOTHING',
              sid,
              dStr,
              test.metric,
              test.unit,
              val
            );
            seededAssessments += 1;
          }
        }
      }

      // Seed one realistic starter message from the athlete to coach (idempotent via request_id).
      if (persona.starterQuestion) {
        const reqId = `sim-intro-${persona.key}`;
        const existedMsg = await tx.one(
          "SELECT id FROM messages WHERE student = ? AND sender = 'student' AND request_id = ?",
          sid,
          reqId
        );
        if (!existedMsg) {
          await tx.run(
            "INSERT INTO messages(student, sender, request_id, body, created, seen) VALUES(?, 'student', ?, ?, ?, 0) ON CONFLICT(student, sender, request_id) DO NOTHING",
            sid,
            reqId,
            persona.starterQuestion,
            new Date().toISOString()
          );
          seededMessages += 1;
        }
      }

      // Optionally publish today's sample workout so coach can test live step immediately.
      if (includeTodayPlan) {
        const hasTodayPlan = await tx.one('SELECT id FROM plans WHERE owner = ? AND day = ? LIMIT 1', sid, day);
        const hasTodayDraft = await tx.one('SELECT rev FROM drafts WHERE owner = ? AND day = ? LIMIT 1', sid, day);
        if (!hasTodayPlan && !hasTodayDraft) {
          const todayItems = persona.planTemplate.map((item) =>
            normalizeExerciseItem(item, BUILTIN_NAMES)
          );
          const todayJson = JSON.stringify(todayItems);
          await tx.upsertDraft(sid, day, 1, todayJson);
          await tx.insertPlanIfAbsent(sid, day, 1, todayJson);
          todayPlansCreated += 1;
        }
      }
    }

    // Create or refresh the "模拟测试团" team for team template/report testing.
    const simTeam = await tx.one("SELECT id FROM training_teams WHERE name = '模拟测试团'");
    if (simTeam) {
      await tx.run(
        'UPDATE training_teams SET members = ? WHERE id = ?',
        JSON.stringify(simStudentIds),
        simTeam.id
      );
    } else if (simStudentIds.length > 0) {
      await tx.run(
        'INSERT INTO training_teams VALUES(?,?,?)',
        randomUUID(),
        '模拟测试团',
        JSON.stringify(simStudentIds)
      );
    }

    return {
      day,
      weeks,
      createdStudents,
      totalSimulated: simStudentIds.length,
      seededPlans,
      seededFeedback,
      seededReadiness,
      seededAssessments,
      seededMessages,
      todayPlansCreated,
    };
  });
}

export async function stepSimulationDay(db, options = {}) {
  const day = options.day ? String(options.day) : localToday();
  check(isValidDate(day), '日期无效');
  const wantAi = options.useAi !== false;
  const aiCfg = getDeepSeekConfig();
  const canUseAi = wantAi && aiCfg.configured;
  const filterIds =
    Array.isArray(options.studentIds) && options.studentIds.length > 0
      ? new Set(options.studentIds.map(Number))
      : null;

  const simRows = await db.all(
    'SELECT id, name, sim_persona FROM students WHERE is_simulated = 1 AND archived = 0 ORDER BY id'
  );
  const targets = filterIds ? simRows.filter((r) => filterIds.has(r.id)) : simRows;

  let liveCallsSucceeded = 0;
  let fallbackReason = !wantAi
    ? '已指定本地仿真模式'
    : !aiCfg.configured
      ? '未配置 DEEPSEEK_API_KEY，已自动使用本地仿真引擎'
      : '';

  let readinessLogged = 0;
  let workoutsLogged = 0;
  let painAlertsTriggered = 0;
  let messagesSent = 0;
  let repliesSent = 0;
  const details = [];

  for (const row of targets) {
    const persona = buildPersonaLookup(row.sim_persona);
    const existingRd = await db.one(
      'SELECT * FROM readiness WHERE student = ? AND day = ?',
      row.id,
      day
    );
    const plan = await db.one(
      'SELECT id, items FROM plans WHERE owner = ? AND day = ? ORDER BY rev DESC LIMIT 1',
      row.id,
      day
    );
    const existingFb = plan
      ? await db.one('SELECT id FROM feedback WHERE plan = ?', plan.id)
      : null;
    const lastMsg = await db.one(
      'SELECT id, sender, body FROM messages WHERE student = ? ORDER BY id DESC LIMIT 1',
      row.id
    );

    const needsReadiness = !existingRd;
    const needsWorkout = Boolean(plan && !existingFb);
    const needsReply = lastMsg?.sender === 'coach';

    if (!needsReadiness && !needsWorkout && !needsReply) {
      details.push({ studentId: row.id, name: row.name, actions: ['无待执行项（已跳过）'] });
      continue;
    }

    const planItems = plan ? decodeJson(plan.items) : [];
    let aiData = null;
    if (canUseAi) {
      const llmRes = await generateStepWithDeepSeek(aiCfg, persona, day, {
        needsReadiness,
        needsWorkout,
        planItems,
        lastCoachMessage: needsReply ? lastMsg : null,
      });
      if (llmRes.ok) {
        aiData = llmRes.data;
        liveCallsSucceeded += 1;
      } else if (!fallbackReason) {
        fallbackReason = `${llmRes.reason}，部分/全部学员降级本地仿真`;
      }
    }

    const clampInt = (v, min, max, fallback) => {
      const n = Math.round(Number(v));
      return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
    };

    const rdBase = simulateReadinessDeterministic(persona, day);
    const nextReadiness = needsReadiness
      ? (() => {
          const aiRd = aiData?.readiness;
          if (!aiRd || typeof aiRd !== 'object') return rdBase;
          const sleep = clampInt(aiRd.sleep, 1, 5, rdBase.sleep);
          const fatigue = clampInt(aiRd.fatigue, 1, 5, rdBase.fatigue);
          const soreness = clampInt(aiRd.soreness, 1, 5, rdBase.soreness);
          const mood = clampInt(aiRd.mood, 1, 5, rdBase.mood);
          const score = Math.round(((sleep + fatigue + soreness + mood) / 4) * 10) / 10;
          const note =
            typeof aiRd.note === 'string' && aiRd.note.trim()
              ? aiRd.note.trim().slice(0, 280)
              : rdBase.note;
          return { sleep, fatigue, soreness, mood, score, note };
        })()
      : existingRd;

    let nextWorkout = null;
    if (needsWorkout) {
      const detW = simulateWorkoutDeterministic(persona, planItems, day, nextReadiness);
      const aiW = aiData?.workout;
      if (aiW && typeof aiW === 'object') {
        const ratio = Number(aiW.completedRatio);
        const completedRatio = Number.isFinite(ratio)
          ? Math.max(0.4, Math.min(1, ratio))
          : persona.compliance || 0.85;
        const adj = Number(aiW.weightAdjustmentPct);
        const weightAdjustmentPct = Number.isFinite(adj) ? Math.max(-20, Math.min(15, adj)) : 0;
        const { setLogs, sets } = buildSimulatedSetLogs(planItems, persona, day, {
          completedRatio,
          weightAdjustmentPct,
        });
        const rpe = clampInt(aiW.rpe, 1, 10, detW.rpe);
        let painFlags = null;
        if (Array.isArray(aiW.painAreas) && aiW.painAreas.length > 0) {
          const validAreas = aiW.painAreas.filter((a) => PAIN_AREAS.includes(a));
          if (validAreas.length > 0) {
            try {
              painFlags = normalizePainFlags({
                areas: validAreas,
                level: clampInt(aiW.painLevel, 1, 10, persona.painTriggerLevel || 4),
                note: typeof aiW.painNote === 'string' ? aiW.painNote.trim().slice(0, 180) : '',
              });
            } catch {
              painFlags = detW.painFlags;
            }
          }
        }
        const note =
          typeof aiW.note === 'string' && aiW.note.trim()
            ? aiW.note.trim().slice(0, 900)
            : detW.note;
        const followUpMessage =
          typeof aiW.followUpMessage === 'string' ? aiW.followUpMessage.trim().slice(0, 500) : '';
        nextWorkout = { setLogs, sets, rpe, note, painFlags, followUpMessage };
      } else {
        nextWorkout = detW;
      }
    }

    const nextReply = needsReply
      ? typeof aiData?.reply === 'string' && aiData.reply.trim()
        ? aiData.reply.trim().slice(0, 1000)
        : buildDeterministicReply(persona, lastMsg.body)
      : '';

    const actions = [];
    await db.transaction(true, async (tx) => {
      if (needsReadiness) {
        await tx.run(
          'INSERT INTO readiness(student, day, sleep, fatigue, soreness, mood, note, score, updated) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(student, day) DO NOTHING',
          row.id,
          day,
          nextReadiness.sleep,
          nextReadiness.fatigue,
          nextReadiness.soreness,
          nextReadiness.mood,
          nextReadiness.note,
          nextReadiness.score,
          new Date().toISOString()
        );
        readinessLogged += 1;
        actions.push(`晨起状态 ${nextReadiness.score}`);
      }

      if (needsWorkout && nextWorkout) {
        const stillNoFb = !(await tx.one('SELECT id FROM feedback WHERE plan = ?', plan.id));
        if (stillNoFb) {
          await tx.run(
            'INSERT INTO feedback(id, plan, rpe, note, sets, set_logs, pain_flags) VALUES(?,?,?,?,?,?,?)',
            randomUUID(),
            plan.id,
            nextWorkout.rpe,
            nextWorkout.note,
            JSON.stringify(nextWorkout.sets),
            JSON.stringify(nextWorkout.setLogs),
            nextWorkout.painFlags ? JSON.stringify(nextWorkout.painFlags) : null
          );
          workoutsLogged += 1;
          actions.push(`完成训练 RPE ${nextWorkout.rpe}`);
          if (isPainAlert(nextWorkout.painFlags)) {
            painAlertsTriggered += 1;
            actions.push(`疼痛预警 ${nextWorkout.painFlags.areas.join('、')}(${nextWorkout.painFlags.level}/10)`);
          }
          if (nextWorkout.followUpMessage) {
            const reqId = `sim-post-${day}-${plan.id}`;
            const existed = await tx.one(
              "SELECT id FROM messages WHERE student = ? AND sender = 'student' AND request_id = ?",
              row.id,
              reqId
            );
            if (!existed) {
              await tx.run(
                "INSERT INTO messages(student, sender, request_id, body, created, seen) VALUES(?, 'student', ?, ?, ?, 0) ON CONFLICT(student, sender, request_id) DO NOTHING",
                row.id,
                reqId,
                nextWorkout.followUpMessage,
                new Date().toISOString()
              );
              messagesSent += 1;
              actions.push('发送课后留言');
            }
          }
        }
      }

      if (needsReply && nextReply) {
        await tx.run(
          "UPDATE messages SET seen = 1 WHERE student = ? AND sender = 'coach' AND seen = 0",
          row.id
        );
        const reqId = `sim-reply-${day}-${lastMsg.id}`;
        const existed = await tx.one(
          "SELECT id FROM messages WHERE student = ? AND sender = 'student' AND request_id = ?",
          row.id,
          reqId
        );
        if (!existed) {
          await tx.run(
            "INSERT INTO messages(student, sender, request_id, body, created, seen) VALUES(?, 'student', ?, ?, ?, 0) ON CONFLICT(student, sender, request_id) DO NOTHING",
            row.id,
            reqId,
            nextReply,
            new Date().toISOString()
          );
          repliesSent += 1;
          actions.push('已回复教练消息');
        }
      }
    });

    details.push({ studentId: row.id, name: row.name, actions });
  }

  return {
    day,
    engineMode: liveCallsSucceeded > 0 ? 'live' : 'local',
    modelName: aiCfg.model,
    liveCallsSucceeded,
    fallbackReason: liveCallsSucceeded > 0 ? '' : fallbackReason,
    processedStudents: targets.length,
    readinessLogged,
    workoutsLogged,
    painAlertsTriggered,
    messagesSent,
    repliesSent,
    details,
  };
}

export async function clearSimulatedData(db) {
  return db.transaction(true, async (tx) => {
    const rows = await tx.all('SELECT id FROM students WHERE is_simulated = 1');
    const simIds = rows.map((r) => r.id);
    if (simIds.length === 0) {
      return { clearedStudents: 0 };
    }

    const placeholders = simIds.map(() => '?').join(',');
    const simSet = new Set(simIds);

    // Delete in strict reverse FK order so both SQLite (PRAGMA foreign_keys=ON) and PostgreSQL succeed cleanly.
    const cycleRows = await tx.all(
      `SELECT id FROM training_cycles WHERE student IN (${placeholders})`,
      ...simIds
    );
    if (cycleRows.length > 0) {
      const cycleIds = cycleRows.map((c) => c.id);
      const cPh = cycleIds.map(() => '?').join(',');
      await tx.run(`DELETE FROM cycle_reports WHERE cycle IN (${cPh})`, ...cycleIds);
      await tx.run(`DELETE FROM cycle_reviews WHERE cycle IN (${cPh})`, ...cycleIds);
      await tx.run(`DELETE FROM cycle_weeks WHERE cycle IN (${cPh})`, ...cycleIds);
      await tx.run(`DELETE FROM training_cycles WHERE id IN (${cPh})`, ...cycleIds);
    }

    const planRows = await tx.all(`SELECT id FROM plans WHERE owner IN (${placeholders})`, ...simIds);
    if (planRows.length > 0) {
      const planIds = planRows.map((p) => p.id);
      const pPh = planIds.map(() => '?').join(',');
      await tx.run(`DELETE FROM feedback WHERE plan IN (${pPh})`, ...planIds);
    }

    await tx.run(`DELETE FROM plans WHERE owner IN (${placeholders})`, ...simIds);
    await tx.run(`DELETE FROM drafts WHERE owner IN (${placeholders})`, ...simIds);
    await tx.run(`DELETE FROM sessions WHERE owner IN (${placeholders})`, ...simIds);
    await tx.run(`DELETE FROM readiness WHERE student IN (${placeholders})`, ...simIds);
    await tx.run(`DELETE FROM assessments WHERE student IN (${placeholders})`, ...simIds);
    await tx.run(`DELETE FROM ai_weeks WHERE student IN (${placeholders})`, ...simIds);
    await tx.run(`DELETE FROM training_memory WHERE student IN (${placeholders})`, ...simIds);
    await tx.run(`DELETE FROM messages WHERE student IN (${placeholders})`, ...simIds);

    const teams = await tx.all('SELECT id, name, members FROM training_teams');
    for (const team of teams) {
      const members = decodeJson(team.members) || [];
      const kept = members.filter((id) => !simSet.has(id));
      if (kept.length === 0) {
        await tx.run('DELETE FROM training_teams WHERE id = ?', team.id);
      } else if (kept.length !== members.length) {
        await tx.run('UPDATE training_teams SET members = ? WHERE id = ?', JSON.stringify(kept), team.id);
      }
    }

    await tx.run(`DELETE FROM students WHERE id IN (${placeholders}) AND is_simulated = 1`, ...simIds);

    return { clearedStudents: simIds.length };
  });
}
