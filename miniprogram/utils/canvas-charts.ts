import type { WorkoutCompletion } from './navigation';
import type {
  LiftHighlight,
  ReportRecipient,
  SessionPr,
  StudentSynthesisAssessment,
  StudentSynthesisResponse,
  TrainingSynthesisResponse,
  TrendPoint,
} from './types';

type Context = WechatMiniprogram.Canvas2DContext;
type Theme = WechatMiniprogram.Theme;
export type Accent = 'ring' | 'volume' | 'orange' | 'strength';

export type AccentKey = 'emerald' | 'cyan' | 'indigo' | 'amber' | 'coral';

const accents = {
  light: {
    emerald: { accent: '#059669', tint: 'rgba(5, 150, 105, 0.12)', text: '#047857' },
    cyan: { accent: '#007A99', tint: 'rgba(0, 122, 153, 0.12)', text: '#00647D' },
    indigo: { accent: '#4F46E5', tint: 'rgba(79, 70, 229, 0.12)', text: '#4338CA' },
    amber: { accent: '#B45309', tint: 'rgba(180, 83, 9, 0.12)', text: '#92400E' },
    coral: { accent: '#C81E68', tint: 'rgba(200, 30, 104, 0.12)', text: '#AD1457' },
  },
  dark: {
    emerald: { accent: '#22D37A', tint: 'rgba(34, 211, 122, 0.16)', text: '#22D37A' },
    cyan: { accent: '#22D3EE', tint: 'rgba(34, 211, 238, 0.16)', text: '#22D3EE' },
    indigo: { accent: '#818CF8', tint: 'rgba(129, 140, 248, 0.16)', text: '#818CF8' },
    amber: { accent: '#FBBF24', tint: 'rgba(251, 191, 36, 0.16)', text: '#FBBF24' },
    coral: { accent: '#FF4D8D', tint: 'rgba(255, 77, 141, 0.16)', text: '#FF4D8D' },
  },
} as const;

export function accentPalette(theme: Theme, accent: AccentKey = 'emerald') {
  return accents[theme][accent];
}

export const PR_NAMES: Record<SessionPr['kind'], string> = {
  e1rm: '预估 1RM',
  max_weight: '最大重量',
  max_reps: '最多次数',
  max_duration: '最长时间',
};

const palettes = {
  light: {
    background: '#F2F2F7', card: '#FFFFFF', text: '#141619', secondary: '#636872',
    ring: '#059669', volume: '#4F46E5', orange: '#D97706', strength: '#007A99',
  },
  dark: {
    background: '#0D0F12', card: '#161A20', text: '#F2F4F8', secondary: '#8E95A2',
    ring: '#22D37A', volume: '#818CF8', orange: '#FBBF24', strength: '#22D3EE',
  },
} as const;

export function getThemePalette(theme: Theme) {
  return palettes[theme];
}

export function resolveSystemTheme(): Theme {
  try {
    return typeof wx !== 'undefined' && wx.getAppBaseInfo?.()?.theme === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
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

const ticks = Array.from({ length: 60 }, (_, index) => {
  const angle = (index / 30 - 0.5) * Math.PI;
  return { dx: Math.cos(angle), dy: Math.sin(angle), major: index % 5 === 0 };
});

interface Rings {
  accent?: AccentKey;
  accentColor?: string;
  dualTicks?: boolean;
  centerValue?: string;
  centerLabel?: string;
  theme: Theme;
  sessionPct: number;
  setPct?: number | null;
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
  const outer = opts.accentColor || accentPalette(opts.theme, opts.accent).accent;
  const inner = outer === palette.strength ? palette.volume : palette.strength;
  if (opts.dualTicks) {
    ctx.strokeStyle = outer;
    ctx.lineWidth = size * 0.008;
    for (const { dx, dy, major } of ticks) {
      const radius = size * (major ? 0.45 : 0.467);
      ctx.globalAlpha = major ? 0.9 : 0.45;
      ctx.beginPath();
      ctx.moveTo(x + dx * radius, y + dy * radius);
      ctx.lineTo(x + dx * size * 0.49, y + dy * size * 0.49);
      ctx.stroke();
    }
  }
  ctx.lineCap = 'round';
  const lineWidth = size * (opts.dualTicks ? 0.062 : 0.096);
  ctx.lineWidth = lineWidth;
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
      disc(ctx, x, y - radius, lineWidth * 0.44, '#FFFFFF');
    }
    ctx.globalAlpha = 1;
  }
  ring(size * (opts.dualTicks ? 0.397 : 0.44), pct, outer);
  if (opts.setPct != null) {
    ring(size * (opts.dualTicks ? 0.308 : 0.32), clamp(opts.setPct, 0, 100), inner);
  }
  const value = opts.centerValue || Math.round(pct) + '%';
  const caption = opts.centerLabel || (opts.dualTicks ? '出勤率' : '');
  const fontSize = size * Math.min(0.165, 0.82 / value.length);
  label(ctx, value, x, caption ? y - size * 0.047 : y, fontSize, palette.text, 'center', 700, size * 0.525);
  if (caption) label(ctx, caption, x, y + size * 0.098, size * 0.078, palette.secondary, 'center', 500, size * 0.46);
  ctx.restore();
}

interface Domain {
  domainMin?: number;
  domainMax?: number;
}
export interface ChartOptions extends Domain {
  theme: Theme;
  accent?: Accent | AccentKey;
  seriesColor?: Accent;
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
  const key = opts.accent;
  const color = key === 'volume' || key === 'strength' || key === 'orange' || key === 'ring'
    ? palette[key]
    : accentPalette(opts.theme, key).accent;
  const seriesColor = opts.seriesColor ? palette[opts.seriesColor] : color;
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
  return { geometry, color, seriesColor, index };
}

export function drawBarChart(
  ctx: Context, width: number, height: number, opts: ChartOptions, progress = 1,
): ChartGeometry {
  ctx.save();
  const { geometry, color, seriesColor, index } = chartFrame(ctx, width, height, {
    ...opts, domainMin: opts.domainMin ?? 0,
  }, progress);
  const barWidth = Math.min(34, geometry.step * 0.72);
  geometry.points.forEach(({ x, y }, i) => {
    ctx.globalAlpha = i === index ? 1 : 0.28;
    const delay = 0.24 * i / Math.max(1, geometry.points.length - 1);
    const fraction = clamp((progress - delay) / (1 - delay), 0, 1);
    const barHeight = (geometry.bottom - y) * fraction;
    box(ctx, x - barWidth / 2, geometry.bottom - barHeight, barWidth, barHeight, 6, i === index ? color : seriesColor, true);
  });
  ctx.restore();
  return geometry;
}

export function drawLineChart(
  ctx: Context, width: number, height: number, opts: ChartOptions, progress = 1,
): ChartGeometry {
  ctx.save();
  const { geometry, color, seriesColor, index } = chartFrame(ctx, width, height, opts, progress);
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
    const rgb = [1, 3, 5].map(i => parseInt(seriesColor.slice(i, i + 2), 16)).join(',');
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
    ctx.strokeStyle = seriesColor;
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

export function drawTrendChart(
  ctx: Context, width: number, height: number,
  opts: ChartOptions & { kind?: 'bar' | 'line' }, progress = 1,
): ChartGeometry {
  const draw = opts.kind === 'bar' ? drawBarChart : drawLineChart;
  return draw(ctx, width, height, opts, progress);
}

export const POSTER_WIDTH = 750;
export const POSTER_HEIGHT = 1240;
export const PR_PER_PAGE = 5;

type PosterPayload = Pick<WorkoutCompletion,
  'gymBrand' | 'day' | 'studentName' | 'rpe' | 'completedSets' | 'plannedSets' |
  'weeklyRing' | 'streakWeeks' | 'metrics' | 'newPrs' | 'topExercises'
> & {
  theme: Theme;
  accent?: AccentKey;
  logo?: WechatMiniprogram.CanvasImage;
  page?: number;
};

export function drawWorkoutPoster(ctx: Context, width: number, height: number, payload: PosterPayload): void {
  const { gymBrand, theme, weeklyRing, newPrs, topExercises, logo } = payload;
  const colors = getThemePalette(theme);
  const { text, card, secondary, orange } = colors;
  const ring = accentPalette(theme, payload.accent).accent;
  const strength = ring === colors.strength ? colors.volume : colors.strength;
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
  drawActivityRings(ctx, 232, 232, {
    theme,
    accent: payload.accent,
    sessionPct: weeklyRing.sessionPct,
    setPct: weeklyRing.setPct,
  });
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
export const REPORT_POSTER_HEIGHT = 1280;

export interface SynthesisPosterData {
  student: { id: number; name: string };
  gymBrand: { name: string };
  startDay: string;
  endDay: string;
  range?: StudentSynthesisResponse['range'];
  overview: Pick<StudentSynthesisResponse['overview'],
    'sessionsCompleted' | 'sessionsPlanned' | 'streakWeeks' | 'adherencePct' |
    'completedSets' | 'totalVolumeKg' | 'avgRpe'
  > & { rpeDelta?: number | null };
  assessments: StudentSynthesisAssessment[];
  liftHighlights: LiftHighlight[];
  muscleBalance?: Pick<TrainingSynthesisResponse['muscleBalance'], 'groups'>;
}

export interface SynthesisPosterOptions {
  theme: Theme;
  accent?: AccentKey;
  coachNote?: string;
  recipient: ReportRecipient;
  includeMuscles?: boolean;
}

function isTimedRaceAssessment(row: Pick<StudentSynthesisAssessment, 'metric' | 'unit'>): boolean {
  return (
    /^(秒|s|ms|毫秒|分|min)$/i.test(row.unit) &&
    /跑|冲刺|折返|游泳|用时|耗时|反应|\d+\s*(米|m)/i.test(row.metric)
  );
}

function fmtNum(value: number | null | undefined, digits = 1): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const rounded = Number(value.toFixed(digits));
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

function fmtSigned(value: number | null | undefined, unit = '', digits = 1): string {
  if (value == null || !Number.isFinite(value)) return '';
  let d = digits;
  if (d < 2 && value !== 0 && Math.abs(value) < 0.1) d = 2;
  const rounded = Number(value.toFixed(d));
  if (Object.is(rounded, -0) || rounded === 0) return '';
  return `${rounded > 0 ? '+' : ''}${rounded}${unit ? ' ' + unit : ''}`;
}

function fmtAssessmentDelta(row: StudentSynthesisAssessment): { text: string; improved: boolean } {
  if (row.count < 2) return { text: '首次', improved: false };
  const race = isTimedRaceAssessment(row);
  const delta = Number(row.delta.toFixed(race ? 2 : 1));
  if (Object.is(delta, -0) || delta === 0) return { text: '持平', improved: false };
  if (race) {
    return {
      text: delta < 0 ? `快 ${Math.abs(delta)} ${row.unit}` : `慢 ${delta} ${row.unit}`,
      improved: delta < 0,
    };
  }
  return {
    text: `${delta > 0 ? '+' : ''}${delta} ${row.unit}`,
    improved: delta > 0,
  };
}

function fmtLiftRow(lift: LiftHighlight): {
  sub: string;
  before: string | null;
  after: string;
  deltaText: string;
  positive: boolean;
} {
  const before = lift.priorValue != null ? fmtNum(lift.priorValue, 1) : null;
  const after = `${fmtNum(lift.currentValue, 1)} ${lift.unit}`;
  const dateSub = lift.priorDay ? `${lift.priorDay.slice(5)} → ${lift.currentDay.slice(5)}` : lift.currentDay.slice(5);
  const kindSub = lift.kind === 'max_duration'
    ? '单组最长'
    : lift.kind === 'max_reps'
      ? '单组最多'
      : lift.reps
        ? `最佳 ${lift.reps} 次`
        : '最佳负重';
  const sub = `${kindSub} · ${dateSub}`;
  if (lift.priorValue == null) {
    return { sub, before, after, deltaText: '首次', positive: false };
  }
  const deltaText = fmtSigned(lift.delta, lift.unit, 1) || '持平';
  return { sub, before, after, deltaText, positive: (lift.delta ?? 0) > 0 };
}

function outlineBox(
  ctx: Context, x: number, y: number, w: number, h: number, radius: number, fill: string, stroke: string,
): void {
  const r = Math.min(radius, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

function wrapNoteLines(ctx: Context, text: string, maxWidth: number, maxLines = 8): string[] {
  const lines: string[] = [];
  for (const para of text.split(/\r?\n/)) {
    let line = '';
    for (const ch of Array.from(para)) {
      if (ctx.measureText(line + ch).width > maxWidth && line) {
        lines.push(line);
        line = ch;
        if (lines.length >= maxLines) return lines;
      } else {
        line += ch;
      }
    }
    if (line) {
      lines.push(line);
      if (lines.length >= maxLines) return lines;
    }
  }
  return lines;
}

export function computeReportPosterHeight(
  report: SynthesisPosterData,
  opts: Pick<SynthesisPosterOptions, 'coachNote' | 'includeMuscles'>,
): number {
  const pad = 44;
  const note = report.range ? '' : (opts.coachNote || '').trim();
  const estNoteLines = note
    ? Math.min(8, note.split(/\r?\n/).reduce((sum, p) => sum + Math.max(1, Math.ceil(Array.from(p).length / 22)), 0))
    : 0;
  const assessments = (report.assessments ?? []).slice(0, 4);
  const lifts = (report.liftHighlights ?? []).slice(0, 4);
  const muscleGroups = opts.includeMuscles
    ? (report.muscleBalance?.groups ?? []).filter(g => g.sets > 0)
    : [];

  let h = pad + 116; // Header + divider
  if (estNoteLines) h += 78 + estNoteLines * 38 + 26;
  h += 148; // Attendance progress anchor
  if (assessments.length) h += 44 + assessments.length * 102 + 16;
  if (lifts.length) h += 44 + lifts.length * 102 + 16;
  if (muscleGroups.length) h += 142;
  h += 72; // Footer
  return Math.max(640, h);
}

export function drawSynthesisReportPoster(
  ctx: Context,
  width: number,
  height: number,
  report: SynthesisPosterData,
  opts: SynthesisPosterOptions,
): void {
  if (!(width > 0 && height > 0) || !Number.isFinite(width + height)) return;
  const dark = opts.theme === 'dark';
  const palette = getThemePalette(opts.theme);
  const paper = palette.card;
  const surface = dark ? '#1E232B' : '#F5F5F7';
  const track = dark ? '#272D37' : '#ECEEF1';
  const hairline = dark ? 'rgba(255,255,255,0.10)' : 'rgba(20,22,25,0.10)';
  const { accent, tint, text: accentText } = accentPalette(opts.theme, opts.accent);
  const text = palette.text;
  const secondary = palette.secondary;

  const pad = 44;
  const innerW = REPORT_POSTER_WIDTH - pad * 2;
  const note = report.range ? '' : (opts.coachNote || '').trim();
  const assessments = (report.assessments ?? []).slice(0, 4);
  const lifts = (report.liftHighlights ?? []).slice(0, 4);
  const muscleGroups = opts.includeMuscles
    ? (report.muscleBalance?.groups ?? []).filter(g => g.sets > 0)
    : [];

  ctx.save();
  ctx.font = '500 25px sans-serif';
  const noteLines = note ? wrapNoteLines(ctx, note, innerW - 56, 8) : [];

  let naturalH = pad + 116;
  if (noteLines.length) naturalH += 76 + noteLines.length * 38 + 26;
  naturalH += 148;
  if (assessments.length) naturalH += 44 + assessments.length * 102 + 16;
  if (lifts.length) naturalH += 44 + lifts.length * 102 + 16;
  if (muscleGroups.length) naturalH += 142;
  naturalH += 72;

  const scaleX = width / REPORT_POSTER_WIDTH;
  const scaleY = height / Math.max(naturalH, height / scaleX);
  const scale = Math.min(scaleX, scaleY);
  ctx.fillStyle = paper;
  ctx.fillRect(0, 0, width, height);
  ctx.scale(scale, scale);

  const canvasH = height / scale;
  let y = pad;

  // 1. Editorial Header (zero dark-navy gradient banner)
  label(ctx, `${report.student.name} · 阶段小结`, pad, y + 22, 36, text, 'left', 700, 430);
  const gymName = report.gymBrand.name;
  ctx.font = '600 20px sans-serif';
  const gymW = Math.min(230, ctx.measureText(gymName).width + 28);
  box(ctx, REPORT_POSTER_WIDTH - pad - gymW, y + 4, gymW, 38, 19, surface);
  label(ctx, gymName, REPORT_POSTER_WIDTH - pad - gymW / 2, y + 23, 20, secondary, 'center', 600, gymW - 18);

  const recipientLabel = opts.recipient === 'guardian' ? '家长阅读版' : '学员阅读版';
  label(ctx, `${report.startDay.slice(5)} – ${report.endDay.slice(5)} · ${recipientLabel}`, pad, y + 66, 22, secondary, 'left', 500, innerW);

  y += 94;
  ctx.beginPath();
  ctx.moveTo(pad, y);
  ctx.lineTo(REPORT_POSTER_WIDTH - pad, y);
  ctx.strokeStyle = hairline;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  y += 24;

  // 2. Coach Handwritten Note on Top (omitted completely when blank)
  if (noteLines.length) {
    const noteH = 38 + noteLines.length * 38 + 38;
    box(ctx, pad, y, innerW, noteH, 18, surface);
    box(ctx, pad, y, 6, noteH, 3, accent);
    noteLines.forEach((line, idx) => {
      label(ctx, line, pad + 28, y + 34 + idx * 38, 25, text, 'left', 500, innerW - 44);
    });
    label(ctx, '主责教练手记', pad + 28, y + noteH - 22, 19, secondary, 'left', 600);
    y += noteH + 26;
  }

  // 3. Single Attendance Anchor + Progress Bar
  const ov = report.overview;
  const mainCount = `${ov.sessionsCompleted} 练`;
  ctx.font = '700 48px sans-serif';
  const countW = ctx.measureText(mainCount).width;
  label(ctx, mainCount, pad, y + 28, 48, text, 'left', 700);
  const planMeta = [
    ov.sessionsPlanned > 0 ? `/ 计划 ${ov.sessionsPlanned} 练` : '',
    ov.streakWeeks > 0 ? `连续 ${ov.streakWeeks} 周达标` : '',
  ].filter(Boolean).join(' · ');
  if (planMeta) label(ctx, planMeta, pad + countW + 14, y + 32, 22, secondary, 'left', 500, 380);
  label(ctx, `${fmtNum(ov.adherencePct, 0)}%`, REPORT_POSTER_WIDTH - pad, y + 30, 26, accent, 'right', 700);

  const barY = y + 66;
  box(ctx, pad, barY, innerW, 12, 6, track);
  const ratio = clamp(ov.adherencePct / 100, ov.sessionsCompleted > 0 ? 0.04 : 0, 1);
  if (ratio > 0) box(ctx, pad, barY, innerW * ratio, 12, 6, accent);

  const rpeDeltaStr = ov.rpeDelta != null && ov.rpeDelta !== 0 ? fmtSigned(ov.rpeDelta, '', 1) : '';
  const subFacts = [
    `共完成 ${ov.completedSets} 组`,
    ov.totalVolumeKg > 0 ? `累计负荷 ${Math.round(ov.totalVolumeKg)} kg` : '',
    ov.avgRpe != null ? `课后吃力感 ${fmtNum(ov.avgRpe, 1)} 分${rpeDeltaStr ? `（较上期 ${rpeDeltaStr}）` : ''}` : '',
  ].filter(Boolean).join(' · ');
  label(ctx, subFacts, pad, barY + 38, 20, secondary, 'left', 500, innerW);
  y += 144;

  function drawCompareCard(
    title: string,
    sub: string,
    before: string | null,
    after: string,
    deltaText: string,
    positive: boolean,
  ): void {
    const cardH = 88;
    outlineBox(ctx, pad, y, innerW, cardH, 16, paper, hairline);
    label(ctx, title, pad + 20, y + 30, 24, text, 'left', 600, 270);
    if (sub) label(ctx, sub, pad + 20, y + 62, 18, secondary, 'left', 500, 280);

    let rightX = REPORT_POSTER_WIDTH - pad - 18;
    if (deltaText) {
      ctx.font = '600 19px sans-serif';
      const dw = Math.min(136, ctx.measureText(deltaText).width + 24);
      box(ctx, rightX - dw, y + 26, dw, 36, 10, positive ? tint : surface);
      label(ctx, deltaText, rightX - dw / 2, y + 44, 19, positive ? accentText : secondary, 'center', 600, dw - 10);
      rightX -= dw + 12;
    }

    ctx.font = '700 26px sans-serif';
    label(ctx, after, rightX, y + 45, 26, text, 'right', 700, 175);
    rightX -= Math.min(175, ctx.measureText(after).width) + 10;

    if (before) {
      label(ctx, `${before} →`, rightX, y + 45, 20, secondary, 'right', 500, 120);
    }
    y += cardH + 14;
  }

  // 4. Conditioned Assessments (Before -> Now)
  if (assessments.length) {
    label(ctx, '专项实测对照', pad, y + 14, 21, secondary, 'left', 600);
    y += 38;
    for (const row of assessments) {
      const race = isTimedRaceAssessment(row);
      const before = row.count >= 2 ? fmtNum(row.firstScore, race ? 2 : 1) : null;
      const after = `${fmtNum(row.latestScore, race ? 2 : 1)} ${row.unit}`;
      const sub = [row.condition, row.count >= 2 ? `${row.firstDay.slice(5)} → ${row.latestDay.slice(5)}` : row.latestDay.slice(5)]
        .filter(Boolean).join(' · ');
      const deltaInfo = fmtAssessmentDelta(row);
      drawCompareCard(row.metric, sub, before, after, deltaInfo.text, deltaInfo.improved);
    }
    y += 14;
  }

  // 5. Representative Lifts (Before -> Now)
  if (lifts.length) {
    label(ctx, '主要动作进步', pad, y + 14, 21, secondary, 'left', 600);
    y += 38;
    for (const lift of lifts) {
      const row = fmtLiftRow(lift);
      drawCompareCard(lift.name, row.sub, row.before, row.after, row.deltaText, row.positive);
    }
    y += 14;
  }

  // 6. Optional Muscle Proportion Bar (only when coach toggles ON)
  if (muscleGroups.length) {
    label(ctx, '本期训练部位分布', pad, y + 14, 21, secondary, 'left', 600);
    y += 36;
    const totalSets = Math.max(1, muscleGroups.reduce((sum, g) => sum + g.sets, 0));
    const swatches = [...new Set([
      accent, palette.strength, palette.volume, palette.orange, palette.secondary,
      dark ? '#475569' : '#94A3B8', accentPalette(opts.theme, 'coral').accent,
    ])];
    let mx = pad;
    muscleGroups.forEach((group, idx) => {
      const segW = Math.max(6, (group.sets / totalSets) * innerW);
      box(ctx, mx, y, Math.min(segW, REPORT_POSTER_WIDTH - pad - mx), 16, 4, swatches[idx % swatches.length]);
      mx += segW + 2;
    });
    y += 36;
    const legendText = muscleGroups.map(g => `${g.group} ${g.sharePct}%`).join('   ');
    label(ctx, legendText, pad, y + 12, 19, secondary, 'left', 500, innerW);
    y += 54;
  }

  // 7. Quiet Editorial Footer
  const footY = Math.max(y + 24, canvasH - 36);
  label(ctx, `Bodywork · ${report.gymBrand.name} · 真实训练记录`, REPORT_POSTER_WIDTH / 2, footY, 19, secondary, 'center', 500, innerW);
  ctx.restore();
}

export { drawSynthesisReportPoster as drawSynthesisPoster, drawWorkoutPoster as drawSharePoster };
