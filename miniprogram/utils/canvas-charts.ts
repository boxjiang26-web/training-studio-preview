import type { WorkoutCompletion } from './navigation';
import type {
  ReportRecipient,
  SessionPr,
  SynthesisRadarAxis,
  TrainingSynthesisResponse,
  TrendPoint,
} from './types';

type Context = WechatMiniprogram.Canvas2DContext;
type Theme = WechatMiniprogram.Theme;
export type Accent = 'ring' | 'volume' | 'orange' | 'strength' | 'recovery';

export const PR_NAMES: Record<SessionPr['kind'], string> = {
  e1rm: '预估 1RM',
  max_weight: '最大重量',
  max_reps: '最多次数',
  max_duration: '最长时间',
};

const palettes = {
  light: {
    background: '#F2F2F7', card: '#FFFFFF', text: '#1C1C1E', secondary: '#6E6E73',
    ring: '#34C759', volume: '#FF3B30', orange: '#FF9500', strength: '#007AFF', recovery: '#AF52DE',
  },
  dark: {
    background: '#000000', card: '#1C1C1E', text: '#F5F5F7', secondary: '#98989D',
    ring: '#30D158', volume: '#FF453A', orange: '#FF9F0A', strength: '#0A84FF', recovery: '#BF5AF2',
  },
} as const;

export function getThemePalette(theme: Theme) {
  return palettes[theme];
}

export function resolveSystemTheme(): Theme {
  return typeof wx !== 'undefined' && wx.getAppBaseInfo?.()?.theme === 'dark' ? 'dark' : 'light';
}

function clamp(value: number, low: number, high: number): number {
  return Number.isNaN(value) ? low : Math.min(high, Math.max(low, value));
}

function finiteValue(value: number): number {
  return Number.isFinite(value) ? clamp(value, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER) : 0;
}

function label(
  ctx: Context, text: string, x: number, y: number, size: number, color: string,
  align: Context['textAlign'] = 'left', weight = 500, maxWidth?: number,
): void {
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.font = weight + ' ' + size + 'px sans-serif';
  if (maxWidth && ctx.measureText(text).width > maxWidth) {
    const chars = Array.from(text);
    while (chars.length && ctx.measureText(chars.join('') + '…').width > maxWidth) chars.pop();
    text = chars.join('') + '…';
  }
  ctx.fillText(text, x, y);
}

function disc(ctx: Context, x: number, y: number, radius: number, color: string): void {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, 2 * Math.PI);
  ctx.fillStyle = color;
  ctx.fill();
}

function box(
  ctx: Context, x: number, y: number, w: number, h: number, radius: number, color: string, topOnly = false,
): void {
  const r = Math.min(radius, w / 2, h / 2);
  const bottom = topOnly ? 0 : r;
  ctx.beginPath();
  ctx.moveTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - bottom);
  ctx.quadraticCurveTo(x + w, y + h, x + w - bottom, y + h);
  ctx.lineTo(x + bottom, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - bottom);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

interface Rings {
  theme: Theme;
  sessionPct: number;
  setPct?: number;
}

export function drawActivityRings(ctx: Context, width: number, height: number, opts: Rings): void {
  if (!(width > 0 && height > 0) || !Number.isFinite(width + height)) return;
  const palette = getThemePalette(opts.theme);
  const size = Math.min(width, height);
  const x = width / 2;
  const y = height / 2;
  const pct = clamp(opts.sessionPct, 0, 100);
  const start = -Math.PI / 2;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineWidth = size * 0.096;
  function ring(radius: number, percent: number, color: string): void {
    function stroke(portion: number, opacity: number): void {
      ctx.beginPath();
      ctx.arc(x, y, radius, start, start + 2 * Math.PI * portion);
      ctx.strokeStyle = color;
      ctx.globalAlpha = opacity;
      ctx.stroke();
    }
    stroke(1, 0.16);
    if (percent > 0) stroke(percent / 100, 1);
    if (percent === 100) {
      ctx.globalAlpha = 0.35;
      disc(ctx, x, y - radius, size * 0.042, '#FFFFFF');
    }
    ctx.globalAlpha = 1;
  }
  ring(size * 0.44, pct, palette.ring);
  if (opts.setPct != null) ring(size * 0.32, clamp(opts.setPct, 0, 100), palette.strength);
  ctx.font = 'bold ' + size * 0.165 + 'px monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = palette.text;
  ctx.fillText(Math.round(pct) + '%', x, y);
  ctx.restore();
}

interface Domain {
  domainMin?: number;
  domainMax?: number;
}
export interface ChartOptions extends Domain {
  theme: Theme;
  accent: Accent;
  points: TrendPoint[];
  activeIndex?: number;
}

export interface ChartGeometry {
  points: Array<{ x: number; y: number }>;
  top: number;
  bottom: number;
  left: number;
  right: number;
  step: number;
  min: number;
  max: number;
}

export function computeChartGeometry(
  points: TrendPoint[], width: number, height: number, opts: Domain = {},
): ChartGeometry {
  const w = clamp(width, 0, 1e6);
  const h = clamp(height, 0, 1e6);
  const left = Math.min(6, w / 10);
  const right = w - Math.min(52, w * 0.25);
  const top = Math.min(12, h / 5);
  const bottom = h - Math.min(24, h / 4);
  const step = (right - left) / Math.max(1, points.length);
  const values = points.map(point => finiteValue(point.value));
  let min = values[0] ?? 0;
  let max = values[0] ?? 1;
  for (const value of values) {
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  if (opts.domainMin != null) min = finiteValue(opts.domainMin);
  if (opts.domainMax != null) max = finiteValue(opts.domainMax);
  if (max <= min) {
    const pad = Math.max(1, Math.abs(min) * 0.1);
    if (opts.domainMin == null) min = max - pad;
    if (opts.domainMax == null || max <= min) max = min + (opts.domainMin == null ? 2 : 1) * pad;
  }
  return {
    top, bottom, left, right, step, min, max,
    points: values.map((value, index) => ({
      x: left + (index + 0.5) * step,
      y: bottom - clamp((value - min) / (max - min), 0, 1) * (bottom - top),
    })),
  };
}

export function hitTestChartIndex(x: number, geometry: ChartGeometry): number {
  const { points, left, step } = geometry;
  if (!points.length) return -1;
  return step ? clamp(Math.floor((x - left) / step), 0, points.length - 1) : 0;
}

function chartFrame(ctx: Context, width: number, height: number, opts: ChartOptions, progress: number) {
  const geometry = computeChartGeometry(opts.points, width, height, opts);
  const { min, max, left, right, top, bottom, points } = geometry;
  const palette = getThemePalette(opts.theme);
  const color = palette[opts.accent];
  const index = Math.trunc(clamp(opts.activeIndex ?? points.length - 1, 0, points.length - 1));
  ctx.clearRect(0, 0, finiteValue(width), finiteValue(height));
  function rule(x1: number, y1: number, x2: number, y2: number, tint: string, opacity: number): void {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.lineWidth = 1;
    ctx.strokeStyle = tint;
    ctx.globalAlpha = opacity;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  if (points.length) {
    for (const [value, y] of [[max, top], [min, bottom]]) {
      rule(left, y, right, y, palette.secondary, 0.22);
      label(ctx, String(Number(value.toFixed(2))), right + 5, y, 10, palette.secondary, 'left', 400, 46);
    }
    const day = (i: number) => opts.points[i].day.slice(5).replace('-', '/');
    label(ctx, day(0), left, bottom + 15, 10, palette.secondary);
    if (points.length > 1) label(ctx, day(points.length - 1), right, bottom + 15, 10, palette.secondary, 'right');
    const active = points[index];
    const guide = clamp((progress - 0.85) / 0.15, 0, 1);
    rule(active.x, top, active.x, bottom, color, 0.55 * guide);
    rule(left, active.y, active.x, active.y, color, 0.28 * guide);
  }
  return { geometry, color, index };
}

export function drawBarChart(
  ctx: Context, width: number, height: number, opts: ChartOptions, progress = 1,
): ChartGeometry {
  ctx.save();
  const { geometry, color, index } = chartFrame(ctx, width, height, {
    ...opts, domainMin: opts.domainMin ?? 0,
  }, progress);
  const barWidth = Math.min(34, geometry.step * 0.72);
  geometry.points.forEach(({ x, y }, i) => {
    ctx.globalAlpha = i === index ? 1 : 0.28;
    const delay = 0.24 * i / Math.max(1, geometry.points.length - 1);
    const fraction = clamp((progress - delay) / (1 - delay), 0, 1);
    const barHeight = (geometry.bottom - y) * fraction;
    box(ctx, x - barWidth / 2, geometry.bottom - barHeight, barWidth, barHeight, 6, color, true);
  });
  ctx.restore();
  return geometry;
}

export function drawLineChart(
  ctx: Context, width: number, height: number, opts: ChartOptions, progress = 1,
): ChartGeometry {
  ctx.save();
  const { geometry, color, index } = chartFrame(ctx, width, height, opts, progress);
  const { points, top, bottom } = geometry;
  if (points.length > 1) {
    if (progress < 1) {
      const edge = points[0].x + (points[points.length - 1].x - points[0].x) * progress;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(edge, 0);
      ctx.lineTo(edge, height);
      ctx.lineTo(0, height);
      ctx.closePath();
      ctx.clip();
    }
    const gradient = ctx.createLinearGradient(0, top, 0, bottom);
    const rgb = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16)).join(',');
    gradient.addColorStop(0, 'rgba(' + rgb + ',0.26)');
    gradient.addColorStop(1, 'rgba(' + rgb + ',0)');
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) {
      const prev = points[i - 1];
      const next = points[i];
      const mid = (prev.x + next.x) / 2;
      ctx.bezierCurveTo(mid, prev.y, mid, next.y, next.x, next.y);
    }
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = color;
    ctx.stroke();
    ctx.lineTo(points[points.length - 1].x, bottom);
    ctx.lineTo(points[0].x, bottom);
    ctx.closePath();
    ctx.fillStyle = gradient;
    ctx.fill();
    if (progress < 1) ctx.restore();
  }
  if (points.length) {
    const { x, y } = points[index];
    const reveal = points.length === 1 ? progress : clamp((progress - 0.85) / 0.15, 0, 1);
    const pulse = Math.sin(Math.PI * reveal);
    ctx.globalAlpha = 0.18 * reveal;
    disc(ctx, x, y, 10 + 6 * pulse, color);
    ctx.globalAlpha = reveal;
    disc(ctx, x, y, 5.5 * reveal, color);
    disc(ctx, x, y, 2.5 * reveal, getThemePalette(opts.theme).card);
  }
  ctx.restore();
  return geometry;
}

export const POSTER_WIDTH = 750;
export const POSTER_HEIGHT = 1240;
export const PR_PER_PAGE = 5;

type PosterPayload = Pick<WorkoutCompletion,
  'gymBrand' | 'day' | 'studentName' | 'rpe' | 'completedSets' | 'plannedSets' |
  'weeklyRing' | 'streakWeeks' | 'metrics' | 'newPrs' | 'topExercises'
> & {
  theme: Theme;
  logo?: WechatMiniprogram.CanvasImage;
  page?: number;
};

export function drawWorkoutPoster(ctx: Context, width: number, height: number, payload: PosterPayload): void {
  const { gymBrand, theme, weeklyRing, newPrs, topExercises, logo } = payload;
  const colors = getThemePalette(theme);
  const { text, card, secondary, strength, ring, orange } = colors;
  ctx.save();
  ctx.scale(width / POSTER_WIDTH, height / POSTER_HEIGHT);
  ctx.fillStyle = colors.background;
  ctx.fillRect(0, 0, POSTER_WIDTH, POSTER_HEIGHT);
  disc(ctx, 85, 80, 49, strength);
  if (logo) {
    ctx.save();
    ctx.clip();
    ctx.drawImage(logo, 36, 31, 98, 98);
    ctx.restore();
  } else {
    label(ctx, Array.from(gymBrand.name)[0] || 'B', 85, 80, 48, '#FFFFFF', 'center', 700);
  }
  label(ctx, gymBrand.name, 158, 60, 36, text, 'left', 700, 546);
  label(ctx, gymBrand.slogan || '训练记录卡', 158, 108, 24, secondary, 'left', 500, 546);

  box(ctx, 32, 158, 686, 280, 36, card);
  ctx.save();
  ctx.translate(56, 182);
  drawActivityRings(ctx, 232, 232, { theme, sessionPct: weeklyRing.sessionPct, setPct: weeklyRing.setPct });
  ctx.restore();
  label(ctx, payload.studentName, 320, 212, 33, text, 'left', 700, 200);
  label(ctx, payload.day, 686, 212, 23, secondary, 'right');
  label(ctx, '本周课次  ' + weeklyRing.completedSessions + ' / ' + weeklyRing.weeklyGoal, 320, 269, 28, ring);
  label(ctx, '本周组数  ' + weeklyRing.completedSets + ' / ' + weeklyRing.plannedSets, 320, 316, 28, strength);
  ctx.globalAlpha = 0.14;
  box(ctx, 320, 352, 276, 54, 27, ring);
  ctx.globalAlpha = 1;
  label(
    ctx,
    payload.streakWeeks > 0
      ? '连续 ' + payload.streakWeeks + ' 周达标'
      : '本周 ' + weeklyRing.completedSessions + ' / ' + weeklyRing.weeklyGoal + ' 次',
    458,
    379,
    25,
    text,
    'center',
    700,
  );

  function metric(x: number, w: number, title: string, value: string, color: string): void {
    box(ctx, x, 458, w, 140, 28, card);
    label(ctx, title, x + 22, 498, 23, secondary);
    const size = Math.min(42, (w - 40) / Math.max(1, value.length * 0.62));
    label(ctx, value, x + 22, 552, size, color, 'left', 700);
  }
  if (payload.metrics.totalVolumeKg > 0) {
    metric(32, 260, '本场总吨位 · kg', String(payload.metrics.totalVolumeKg), colors.volume);
  } else {
    metric(32, 260, '完成动作数', String(topExercises.length), colors.volume);
  }
  metric(308, 218, '完成组数', payload.completedSets + ' / ' + payload.plannedSets, ring);
  metric(542, 176, '主观 RPE', payload.rpe == null ? '—' : String(payload.rpe), orange);

  if (newPrs.length) {
    const pages = Math.ceil(newPrs.length / PR_PER_PAGE);
    const page = clamp(payload.page ?? 0, 0, pages - 1);
    box(ctx, 32, 618, 686, 270, 32, card);
    label(ctx, 'PR  ·  刷新个人纪录', 60, 660, 30, orange, 'left', 700);
    if (pages > 1) label(ctx, (page + 1) + ' / ' + pages, 688, 660, 22, secondary, 'right');
    const records = newPrs.slice(page * PR_PER_PAGE, (page + 1) * PR_PER_PAGE);
    records.forEach((pr, index) => {
      const y = 686 + (index + 0.5) * (182 / records.length);
      const size = records.length > 3 ? 22 : 25;
      label(ctx, pr.exercise, 60, y, size, text, 'left', 600, 210);
      label(ctx, PR_NAMES[pr.kind], 282, y, size, secondary);
      label(ctx, pr.value + ' ' + pr.unit, 560, y, size, text, 'right', 700);
      label(ctx, pr.delta == null ? '首次' : '+' + pr.delta + ' ' + pr.unit, 688, y, size, orange, 'right', 700);
    });
  }

  const start = newPrs.length ? 908 : 618;
  box(ctx, 32, start, 686, 1160 - start, 32, card);
  label(ctx, '核心动作', 60, start + 42, 29, text, 'left', 700);
  label(ctx, '组数', 362, start + 42, 21, secondary, 'right');
  label(ctx, '容量 kg', 515, start + 42, 21, secondary, 'right');
  label(ctx, '预估 1RM kg', 688, start + 42, 21, secondary, 'right');
  const exercises = topExercises.slice(0, 4);
  if (!exercises.length) label(ctx, '本场未勾选完成组', 375, (start + 1210) / 2, 25, secondary, 'center');
  exercises.forEach((item, index) => {
    const y = start + 76 + (index + 0.5) * ((1064 - start) / exercises.length);
    const size = newPrs.length ? 23 : 26;
    label(ctx, item.name, 60, y, size, text, 'left', 600, 236);
    label(ctx, String(item.completedSets), 362, y, size, text, 'right');
    label(ctx, String(item.volumeKg), 515, y, size, colors.volume, 'right');
    label(ctx, String(item.bestE1rmKg ?? '—'), 688, y, size, strength, 'right');
  });
  label(ctx, 'Bodywork · ' + gymBrand.name, 375, 1200, 24, secondary, 'center', 600, 670);
  ctx.restore();
}

export const REPORT_POSTER_WIDTH = 750;
export const REPORT_POSTER_HEIGHT = 1480;

export function drawRadarChart(
  ctx: Context,
  width: number,
  height: number,
  axes: SynthesisRadarAxis[],
  theme: Theme,
): void {
  if (!(width > 0 && height > 0) || !axes.length) return;
  const palette = getThemePalette(theme);
  const cx = width / 2;
  const cy = height / 2 + 4;
  const radius = Math.min(width, height) * 0.31;
  const count = axes.length;
  const vertex = (index: number, val: number): [number, number] => {
    const angle = -Math.PI / 2 + (index * 2 * Math.PI) / count;
    const dist = (clamp(val, 0, 100) / 100) * radius;
    return [cx + Math.cos(angle) * dist, cy + Math.sin(angle) * dist];
  };

  ctx.save();
  ctx.clearRect(0, 0, width, height);
  ctx.strokeStyle = palette.secondary;
  ctx.lineWidth = 1;
  for (const level of [25, 50, 75, 100]) {
    ctx.globalAlpha = 0.22;
    ctx.beginPath();
    axes.forEach((_, i) => {
      const [x, y] = vertex(i, level);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.closePath();
    ctx.stroke();
  }
  axes.forEach((axis, i) => {
    const [x, y] = vertex(i, 100);
    ctx.globalAlpha = 0.22;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(x, y);
    ctx.stroke();
    ctx.globalAlpha = 1;
    const [lx, ly] = vertex(i, 130);
    const align: Context['textAlign'] = Math.abs(lx - cx) < 10 ? 'center' : lx > cx ? 'left' : 'right';
    label(ctx, `${axis.label} ${axis.current}`, lx, ly, Math.max(11, Math.min(13, width * 0.036)), palette.secondary, align, 600);
  });

  if (axes.some(item => item.prior > 0)) {
    ctx.beginPath();
    axes.forEach((item, i) => {
      const [x, y] = vertex(i, item.prior);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.closePath();
    ctx.globalAlpha = 0.14;
    ctx.fillStyle = palette.secondary;
    ctx.fill();
    ctx.globalAlpha = 0.55;
    ctx.strokeStyle = palette.secondary;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  ctx.beginPath();
  axes.forEach((item, i) => {
    const [x, y] = vertex(i, item.current);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.closePath();
  ctx.globalAlpha = 0.24;
  ctx.fillStyle = palette.strength;
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.strokeStyle = palette.strength;
  ctx.lineWidth = 2.4;
  ctx.stroke();

  axes.forEach((item, i) => {
    const [x, y] = vertex(i, item.current);
    disc(ctx, x, y, 4, palette.strength);
  });
  ctx.restore();
}

export function drawSynthesisReportPoster(
  ctx: Context,
  width: number,
  height: number,
  report: TrainingSynthesisResponse,
  opts: { theme: Theme; coachNote: string; recipient: ReportRecipient },
): void {
  const palette = getThemePalette(opts.theme);
  const { background, card, text, secondary, ring, strength, orange } = palette;
  ctx.save();
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, width, height);

  // Top Header Card
  const grad = ctx.createLinearGradient(0, 0, width, 160);
  grad.addColorStop(0, opts.theme === 'dark' ? '#16283B' : '#102A43');
  grad.addColorStop(1, opts.theme === 'dark' ? '#1E3A5F' : '#1E4E79');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, 152);
  label(ctx, `${report.gymBrand.name} · 体能推演报告`, 36, 52, 32, '#FFFFFF', 'left', 700, 678);
  const targetLabel = opts.recipient === 'guardian' ? '发给家长/监护人' : '发给学员本人';
  label(ctx, `${report.student.name}  ·  ${report.startDay} 至 ${report.endDay}`, 36, 102, 22, '#E2E8F0', 'left', 500, 480);
  label(ctx, targetLabel, 714, 102, 20, '#BFDBFE', 'right', 600);

  // Phase & Headline
  box(ctx, 28, 174, 694, 118, 24, card);
  const tone = report.deduction.phaseTone === 'good' ? ring : report.deduction.phaseTone === 'warn' ? orange : strength;
  box(ctx, 48, 194, 180, 40, 20, tone);
  label(ctx, report.deduction.phaseLabel, 138, 214, 21, '#FFFFFF', 'center', 700);
  label(ctx, report.deduction.headline, 244, 214, 22, text, 'left', 700, 456);
  const tagLine = [...report.deduction.evidenceTags, ...report.deduction.nonStrengthWins].slice(0, 3).join('  ·  ');
  label(ctx, tagLine || '客观训练数据周期汇总', 48, 260, 20, secondary, 'left', 500, 650);

  // 4 KPI Cards (2x2)
  const ov = report.overview;
  const kpis: Array<[string, string, string, string]> = [
    ['完成课次', `${ov.sessionsCompleted} 场`, `达标率 ${ov.adherencePct}%`, ring],
    [
      '有效负荷',
      ov.totalVolumeKg > 0 ? `${ov.totalVolumeKg} kg` : `${ov.completedSets} 组`,
      ov.volumeDeltaPct != null ? `较上期 ${ov.volumeDeltaPct >= 0 ? '+' : ''}${ov.volumeDeltaPct}%` : `完成 ${ov.completedSets} 组`,
      strength,
    ],
    [
      '平均 RPE',
      ov.avgRpe != null ? String(ov.avgRpe) : '—',
      ov.rpeDelta != null ? `较上期 ${ov.rpeDelta >= 0 ? '+' : ''}${ov.rpeDelta}` : '主观强度均值',
      orange,
    ],
    [
      '负荷效率',
      ov.efficiencyIndex != null ? String(ov.efficiencyIndex) : '—',
      ov.efficiencyDeltaPct != null ? `较上期 ${ov.efficiencyDeltaPct >= 0 ? '+' : ''}${ov.efficiencyDeltaPct}%` : '单位 RPE 产出',
      ring,
    ],
  ];
  kpis.forEach(([title, value, sub, color], idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const x = 28 + col * 356;
    const y = 310 + row * 120;
    box(ctx, x, y, 338, 106, 22, card);
    label(ctx, title, x + 22, y + 30, 20, secondary);
    label(ctx, value, x + 22, y + 70, 32, color, 'left', 700, 175);
    label(ctx, sub, x + 318, y + 70, 19, secondary, 'right', 500, 150);
  });

  // Radar Chart Card
  box(ctx, 28, 558, 694, 300, 24, card);
  label(ctx, '五维体能自比雷达（本期 vs 上期）', 50, 594, 24, text, 'left', 700);
  ctx.save();
  ctx.translate(75, 610);
  drawRadarChart(ctx, 600, 236, report.radar, opts.theme);
  ctx.restore();

  // Muscle Balance Card
  box(ctx, 28, 876, 694, 242, 24, card);
  label(ctx, '六大肌群结构均衡', 50, 910, 24, text, 'left', 700);
  const r = report.muscleBalance.ratios;
  label(
    ctx,
    `推/拉 ${r.pushPullRatio ?? '—'} (${r.pushPullStatus}) · 上/下肢 ${r.upperLowerRatio ?? '—'} (${r.upperLowerStatus}) · 核心 ${r.coreSharePct}%`,
    50, 944, 18, secondary, 'left', 500, 650,
  );
  const maxSets = Math.max(1, ...report.muscleBalance.groups.map(g => Math.max(g.sets, g.prevSets)));
  report.muscleBalance.groups.forEach((group, idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const gx = 50 + col * 336;
    const gy = 982 + row * 44;
    label(ctx, group.group, gx, gy, 20, text, 'left', 600);
    box(ctx, gx + 58, gy - 8, 172, 14, 7, background);
    const barW = Math.max(group.sets ? 10 : 0, (group.sets / maxSets) * 172);
    if (barW > 0) box(ctx, gx + 58, gy - 8, barW, 14, 7, strength);
    label(ctx, `${group.sets}组 ${group.sharePct}%`, gx + 314, gy, 18, secondary, 'right', 600);
  });

  // 3 Synthesis Deduction Cards + Coach Note
  box(ctx, 28, 1136, 694, 294, 24, card);
  label(ctx, '体能状态推演与下阶段方向', 50, 1170, 24, text, 'left', 700);
  report.deduction.cards.slice(0, 3).forEach((item, idx) => {
    const dy = 1208 + idx * 54;
    label(ctx, `${item.title}：${item.summary}`, 50, dy, 19, text, 'left', 600, 650);
    label(ctx, `→ ${item.action}`, 50, dy + 24, 17, ring, 'left', 500, 650);
  });
  const note = opts.coachNote.trim();
  label(
    ctx,
    note ? `教练寄语：${note}` : '教练已完成本阶段客观数据复盘，建议稳步推进下一阶段训练。',
    50, 1394, 19, strength, 'left', 600, 650,
  );

  label(ctx, `Bodywork · ${report.gymBrand.name} · 客观训练数据推演`, 375, 1456, 20, secondary, 'center', 600, 680);
  ctx.restore();
}
