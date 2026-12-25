import { shiftDay } from '../../utils/format';
import type {
  CoachOverviewResponse,
  ExerciseItem,
  LiftHighlight,
  MobileCoachRosterResponse,
  SetLogEntry,
  SetTarget,
  SynthesisAssessment,
  TrainingMethod,
  TrainingSynthesisResponse,
} from '../../utils/types';

export type Learner = MobileCoachRosterResponse['students'][number] & {
  pinned?: boolean;
  lastLine?: string;
};
export type Roster = Omit<MobileCoachRosterResponse, 'students'> & { students: Learner[] };
export type CoachTab = 'floor' | 'overview' | 'library' | 'manage';
export type StudentSubTab = 'execute' | 'plan' | 'report';
export type ReportRange = 'week' | 'biweek' | 'month' | 'custom';
export type Field = 'weight' | 'reps';
export type Position = { exercise: number; set: number; field: Field };

export interface DraftItemView extends ExerciseItem {
  qtyText: string;
  loadText: string;
  rpeText: string;
  restText: string;
  structureBadges: string[];
}

export interface EditorialAssessmentView {
  metric: string;
  subText: string;
  beforeText: string;
  afterText: string;
  deltaText: string;
  improved: boolean;
}

export interface EditorialLiftView {
  name: string;
  subText: string;
  beforeText: string;
  afterText: string;
  deltaText: string;
  positive: boolean;
}

export interface MuscleSegmentView {
  group: string;
  sharePct: number;
  widthPct: number;
  color: string;
}

export interface MuscleRowView {
  group: string;
  sets: number;
  sharePct: number;
  barPct: number;
  deltaText: string;
}

export interface EditorialReportView {
  adherencePct: number;
  adherenceWidth: number;
  planMeta: string;
  subFacts: string;
  assessments: EditorialAssessmentView[];
  lifts: EditorialLiftView[];
  muscleSegments: MuscleSegmentView[];
  muscleRows: MuscleRowView[];
}

export interface OverviewPrView {
  id: number;
  name: string;
  day: string;
  shortDay: string;
  exercise: string;
  valueText: string;
  deltaText: string;
}

const METHOD_LABELS: Partial<Record<TrainingMethod, string>> = {
  superset: '超级组',
  compound: '复合组',
  progression: '递增组',
  drop: '递减组',
};

const MUSCLE_SWATCHES = ['#16A34A', '#1C1C1E', '#475569', '#64748B', '#94A3B8', '#CBD5E1'];

export function shiftOptionsFor(dir: 1 | -1) {
  const word = dir < 0 ? '回退' : '顺延';
  const step = dir < 0 ? '前移' : '后移';
  return {
    activeOptions: [`移动当天，遇占用依次${step}`, `保留当天，仅${word}后续`],
    shiftOptions: [`移动当天，遇占用依次${step}`, `保留当天，仅${word}后续`, '仅当天，遇占用停止', '当天及以后未开始的计划'],
  };
}

export function buildWeightTexts(rows: SetLogEntry[][]): string[][] {
  return rows.map(row => row.map(entry => (entry.weight == null ? '' : String(entry.weight))));
}

export function describeSetTarget(item: ExerciseItem, setIndex: number): string {
  if (item.adHoc) return '临场实际（无预设目标）';
  const target = item.setTargets?.[setIndex] ?? item;
  const load = item.loadUnit === '自重'
    ? '自重'
    : target.load != null
      ? `${target.load}${item.loadUnit || 'kg'}`
      : '';
  const rpe = target.targetRpe != null ? `RPE ${target.targetRpe}` : '';
  const warmup = item.setTargets?.[setIndex]?.warmup ? '热身' : '';
  return [warmup, load, `${target.qty}${item.unit}`, rpe].filter(Boolean).join(' · ');
}

export function summarizeLastLine(item: MobileCoachRosterResponse['students'][number]): string {
  const hl = item.recentHighlights;
  if (!hl) return '';
  if (hl.exercises?.length) {
    const first = hl.exercises[0];
    return `上次 ${hl.day?.slice(5) || ''}：${first.name} ${first.summary}`;
  }
  if (hl.assessments?.length) {
    const a = hl.assessments[0];
    const cond = a.condition ? `(${a.condition})` : '';
    return `近测 ${a.day.slice(5)}：${a.metric}${cond} ${a.score}${a.unit}`;
  }
  return '';
}

export function structureBadgesFor(item: Pick<ExerciseItem, 'method' | 'groupId' | 'setTargets' | 'tempo'>): string[] {
  const badges: string[] = [];
  if (item.method && item.method !== 'normal') {
    const label = METHOD_LABELS[item.method] || item.method;
    badges.push(item.groupId ? `${label} ${item.groupId.toUpperCase()}` : label);
  }
  if (item.setTargets?.length) badges.push(`含 ${item.setTargets.length} 组逐组目标`);
  if (item.tempo?.trim()) badges.push(`节奏 ${item.tempo.trim()}`);
  return badges;
}

export function toDraftViews(items: ExerciseItem[]): DraftItemView[] {
  return items.map(item => ({
    ...item,
    loadUnit: item.loadUnit ?? 'kg',
    qtyText: String(item.qty ?? 8),
    loadText: item.load == null ? '' : String(item.load),
    rpeText: item.targetRpe == null ? '' : String(item.targetRpe),
    restText: item.restSec == null ? '' : String(item.restSec),
    structureBadges: structureBadgesFor(item),
  }));
}

export function adjustDraftSets(item: DraftItemView, nextSets: number): DraftItemView {
  const sets = Math.max(1, Math.min(30, nextSets));
  let setTargets = item.setTargets;
  if (setTargets?.length) {
    if (sets < setTargets.length) {
      setTargets = setTargets.slice(0, sets);
    } else if (sets > setTargets.length) {
      const tail = setTargets[setTargets.length - 1];
      const extra: SetTarget[] = Array.from({ length: sets - setTargets.length }, () => ({
        qty: tail.qty,
        load: tail.load ?? null,
        targetRpe: tail.targetRpe ?? null,
      }));
      setTargets = [...setTargets, ...extra];
    }
  }
  const updated: DraftItemView = { ...item, sets, setTargets };
  return { ...updated, structureBadges: structureBadgesFor(updated) };
}

export function cleanDraftItems(items: DraftItemView[]): ExerciseItem[] {
  return items.map((item, idx) => {
    const rawQty = item.qtyText.trim();
    const qty = Number(rawQty);
    if (!rawQty || !Number.isInteger(qty) || qty < 1 || qty > 3600) {
      throw new Error(`第 ${idx + 1} 项「${item.name}」的次数/秒数须为 1–3600 的整数`);
    }
    const sets = Math.max(1, Math.min(30, Number(item.sets) || 3));
    const loadUnit = item.loadUnit || 'kg';
    const load = loadUnit === '自重' || item.loadText.trim() === '' ? null : Number(item.loadText);
    const targetRpe = item.rpeText.trim() === '' ? null : Number(item.rpeText);
    const restSec = item.restText.trim() === '' ? null : Number(item.restText);

    const cleaned: ExerciseItem = {
      ...(item.id ? { id: item.id } : {}),
      name: item.name,
      sets,
      qty,
      unit: item.unit || '次',
      loadUnit,
      load: load != null && Number.isFinite(load) ? load : null,
      targetRpe: targetRpe != null && Number.isFinite(targetRpe) ? targetRpe : null,
      restSec: restSec != null && Number.isFinite(restSec) ? restSec : null,
      cue: (item.cue || '').trim(),
    };
    if (item.tempo?.trim()) cleaned.tempo = item.tempo.trim();
    if (item.method && item.method !== 'normal') cleaned.method = item.method;
    if (item.groupId?.trim()) cleaned.groupId = item.groupId.trim();
    if (item.setTargets?.length) {
      const synced = adjustDraftSets(item, sets).setTargets;
      if (synced?.length) cleaned.setTargets = synced;
    }
    return cleaned;
  });
}

export function rangeDatesFor(
  day: string,
  range: ReportRange,
  customStart?: string,
  customEnd?: string,
): { start: string; end: string; analyticsRange: 'week' | 'month' | 'quarter' } {
  if (range === 'custom' && customStart && customEnd && customEnd >= customStart) {
    const spanMs = new Date(customEnd + 'T12:00:00Z').getTime() - new Date(customStart + 'T12:00:00Z').getTime();
    const spanDays = Math.round(spanMs / 86400000) + 1;
    const analyticsRange = spanDays <= 10 ? 'week' : spanDays <= 45 ? 'month' : 'quarter';
    return { start: customStart, end: customEnd, analyticsRange };
  }
  if (range === 'week') return { start: shiftDay(day, -6), end: day, analyticsRange: 'week' };
  if (range === 'biweek') return { start: shiftDay(day, -13), end: day, analyticsRange: 'month' };
  return { start: shiftDay(day, -29), end: day, analyticsRange: 'month' };
}

export function isTimedRace(row: Pick<SynthesisAssessment, 'metric' | 'unit'>): boolean {
  return (
    /^(秒|s|ms|毫秒|分|min)$/i.test(row.unit) &&
    /跑|冲刺|折返|游泳|用时|耗时|反应|\d+\s*(米|m)/i.test(row.metric)
  );
}

export function fmtNum(value: number | null | undefined, digits = 1): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const rounded = Number(value.toFixed(digits));
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

export function fmtSignedDelta(value: number | null | undefined, unit = '', digits = 1): string {
  if (value == null || !Number.isFinite(value)) return '';
  let d = digits;
  if (d < 2 && value !== 0 && Math.abs(value) < 0.1) d = 2;
  const rounded = Number(value.toFixed(d));
  if (Object.is(rounded, -0) || rounded === 0) return '';
  return `${rounded > 0 ? '+' : ''}${rounded}${unit ? ' ' + unit : ''}`;
}

export function formatOverviewPrs(prs: CoachOverviewResponse['recentPrs']): OverviewPrView[] {
  return prs.map(pr => ({
    id: pr.id,
    name: pr.name,
    day: pr.day,
    shortDay: pr.day.slice(5),
    exercise: pr.exercise,
    valueText: `${fmtNum(pr.value, 1)} ${pr.unit}`,
    deltaText: pr.delta != null ? fmtSignedDelta(pr.delta, '', 1) : '',
  }));
}

function buildAssessmentView(row: SynthesisAssessment): EditorialAssessmentView {
  const race = isTimedRace(row);
  const digits = race ? 2 : 1;
  const beforeText = row.count >= 2 ? fmtNum(row.firstScore, digits) : '';
  const afterText = `${fmtNum(row.latestScore, digits)} ${row.unit}`;
  const subText = [
    row.condition,
    row.count >= 2 ? `${row.firstDay.slice(5)} → ${row.latestDay.slice(5)}` : row.latestDay.slice(5),
  ].filter(Boolean).join(' · ');
  if (row.count < 2) {
    return { metric: row.metric, subText, beforeText, afterText, deltaText: '首次', improved: false };
  }
  const delta = Number(row.delta.toFixed(digits));
  if (Object.is(delta, -0) || delta === 0) {
    return { metric: row.metric, subText, beforeText, afterText, deltaText: '持平', improved: false };
  }
  if (race) {
    return {
      metric: row.metric,
      subText,
      beforeText,
      afterText,
      deltaText: delta < 0 ? `快 ${Math.abs(delta)} ${row.unit}` : `慢 ${delta} ${row.unit}`,
      improved: delta < 0,
    };
  }
  return {
    metric: row.metric,
    subText,
    beforeText,
    afterText,
    deltaText: `${delta > 0 ? '+' : ''}${delta} ${row.unit}`,
    improved: delta > 0,
  };
}

function buildLiftView(lift: LiftHighlight): EditorialLiftView {
  const beforeText = lift.priorValue != null ? fmtNum(lift.priorValue, 1) : '';
  const afterText = `${fmtNum(lift.currentValue, 1)} ${lift.unit}`;
  const kindSub = lift.kind === 'max_duration'
    ? '单组最长'
    : lift.kind === 'max_reps'
      ? '单组最多'
      : lift.reps
        ? `最佳 ${lift.reps} 次`
        : '最佳负重';
  const dateSub = lift.priorDay ? `${lift.priorDay.slice(5)} → ${lift.currentDay.slice(5)}` : lift.currentDay.slice(5);
  const subText = `${kindSub} · ${dateSub}`;
  if (lift.priorValue == null) {
    return { name: lift.name, subText, beforeText, afterText, deltaText: '首次', positive: false };
  }
  const deltaText = fmtSignedDelta(lift.delta, lift.unit, 1) || '持平';
  return { name: lift.name, subText, beforeText, afterText, deltaText, positive: (lift.delta ?? 0) > 0 };
}

export function buildEditorialReport(report: TrainingSynthesisResponse): EditorialReportView {
  const ov = report.overview;
  const adherencePct = Math.round(ov.adherencePct);
  const adherenceWidth = Math.max(ov.sessionsCompleted > 0 ? 4 : 0, Math.min(100, adherencePct));
  const planMeta = [
    ov.sessionsPlanned > 0 ? `/ 计划 ${ov.sessionsPlanned} 练` : '',
    ov.streakWeeks > 0 ? `连续 ${ov.streakWeeks} 周达标` : '',
  ].filter(Boolean).join(' · ');
  const rpeDelta = ov.rpeDelta != null && ov.rpeDelta !== 0 ? fmtSignedDelta(ov.rpeDelta, '', 1) : '';
  const subFacts = [
    `共完成 ${ov.completedSets} 组`,
    ov.totalVolumeKg > 0 ? `累计负荷 ${Math.round(ov.totalVolumeKg)} kg` : '',
    ov.avgRpe != null ? `课后吃力感 ${fmtNum(ov.avgRpe, 1)} 分${rpeDelta ? `（较上期 ${rpeDelta}）` : ''}` : '',
  ].filter(Boolean).join(' · ');

  const groups = report.muscleBalance?.groups ?? [];
  const activeGroups = groups.filter(g => g.sets > 0);
  const totalSets = Math.max(1, activeGroups.reduce((sum, g) => sum + g.sets, 0));
  const muscleSegments: MuscleSegmentView[] = activeGroups.map((g, idx) => ({
    group: g.group,
    sharePct: g.sharePct,
    widthPct: Math.max(4, Math.round((g.sets / totalSets) * 100)),
    color: MUSCLE_SWATCHES[idx % MUSCLE_SWATCHES.length],
  }));

  const maxSets = Math.max(1, ...groups.map(g => Math.max(g.sets, g.prevSets)));
  const muscleRows: MuscleRowView[] = groups
    .filter(g => g.sets > 0 || g.prevSets > 0)
    .map(g => ({
      group: g.group,
      sets: g.sets,
      sharePct: g.sharePct,
      barPct: Math.round((g.sets / maxSets) * 100),
      deltaText: g.setsDelta === 0 ? '持平' : `${g.setsDelta > 0 ? '+' : ''}${g.setsDelta} 组`,
    }));

  return {
    adherencePct,
    adherenceWidth,
    planMeta,
    subFacts,
    assessments: (report.assessments ?? []).slice(0, 4).map(buildAssessmentView),
    lifts: (report.liftHighlights ?? []).slice(0, 4).map(buildLiftView),
    muscleSegments,
    muscleRows,
  };
}
