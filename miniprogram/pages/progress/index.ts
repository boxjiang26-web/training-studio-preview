import type { RecordGroup } from '../../utils/record-groups';
import { groupRecords } from '../../utils/record-groups';
import { getAnalytics, getCycleReports } from '../../utils/api';
import type { CycleReport } from '../../utils/api';
import { PR_NAMES } from '../../utils/canvas-charts';
import { errorText, formatLocalDate } from '../../utils/format';
import { requireMembership } from '../../utils/navigation';
import type { AnalyticsResponse, MuscleComparison, TrendPoint } from '../../utils/types';

type Range = AnalyticsResponse['range'];
type MuscleMetric = 'sets' | 'volume' | 'duration';

const RANGE_ORDER: Range[] = ['week', 'month', 'quarter', 'year'];
const ranges: Record<Range, string> = { week: '周', month: '月', quarter: '季', year: '年' };

interface MuscleRowView {
  group: string;
  valueText: string;
  deltaText: string;
  pct: number;
  exercises: Array<{ name: string; valueText: string; deltaText: string }>;
}

function average(points: TrendPoint[]): string {
  if (!points.length) return '—';
  return (points.reduce((sum, point) => sum + point.value, 0) / points.length).toFixed(1);
}

function formatMetricVal(row: { sets: number; volumeKg: number; durationSec: number }, metric: MuscleMetric): string {
  if (metric === 'sets') return row.sets + ' 组';
  if (metric === 'volume') return row.volumeKg + ' kg';
  return row.durationSec + ' 秒';
}

function formatMetricDelta(
  row: {
    sets: number;
    prevSets: number;
    setsDelta: number;
    volumeKg: number;
    volumeDeltaPct: number | null;
    durationSec: number;
    prevDurationSec: number;
    durationDeltaSec: number;
  },
  metric: MuscleMetric,
): string {
  if (metric === 'sets') {
    if (!row.prevSets && row.sets > 0) return '上期 0';
    return row.setsDelta === 0 ? '持平' : (row.setsDelta > 0 ? '+' : '') + row.setsDelta + ' 组';
  }
  if (metric === 'volume') {
    if (row.volumeDeltaPct == null) return row.volumeKg > 0 ? '上期 0' : '—';
    const pct = Number(row.volumeDeltaPct.toFixed(1));
    return pct === 0 ? '持平' : (pct > 0 ? '+' : '') + pct + '%';
  }
  if (!row.prevDurationSec && row.durationSec > 0) return '上期 0';
  return row.durationDeltaSec === 0 ? '持平' : (row.durationDeltaSec > 0 ? '+' : '') + row.durationDeltaSec + ' 秒';
}

function buildMuscleRows(list: MuscleComparison[], metric: MuscleMetric): MuscleRowView[] {
  const active = list.filter(row => row.sets > 0 || row.prevSets > 0 || row.volumeKg > 0 || row.durationSec > 0);
  const val = (r: { sets: number; volumeKg: number; durationSec: number }) =>
    metric === 'sets' ? r.sets : metric === 'volume' ? r.volumeKg : r.durationSec;
  const maxVal = Math.max(1, ...active.map(val));
  return active.map(row => ({
    group: row.group,
    valueText: formatMetricVal(row, metric),
    deltaText: formatMetricDelta(row, metric),
    pct: Math.round((val(row) / maxVal) * 100),
    exercises: row.exercises.map(ex => ({
      name: ex.name,
      valueText: formatMetricVal(ex, metric),
      deltaText: formatMetricDelta(ex, metric),
    })),
  }));
}

function summarize(data: AnalyticsResponse) {
  const exercises = [...new Set(data.e1rmSeries.map(point => point.exercise))];
  return {
    ring: data.weeklyRing,
    streak: data.streakWeeks,
    volume: Number(data.volumeSeries.reduce((sum, row) => sum + row.value, 0).toFixed(1)),
    averageRpe: average(data.rpeSeries),
    volumeSeries: data.volumeSeries,
    rpeSeries: data.rpeSeries,
    recordCount: data.personalRecords.length,
    exercises,
    e1rmSeries: data.e1rmSeries,
    pain: [...data.painHistory].reverse().map(row => ({ ...row, names: row.areas.join('、') })),
    tests: [...data.assessments].reverse(),
    muscleComparison: data.muscleComparison ?? [],
    hasTimedWork: Boolean(data.hasTimedWork),
  };
}

Page({
  data: {
    range: 'week' as Range,
    rangeIndex: 0,
    ranges,
    options: RANGE_ORDER.map(key => ({ key, label: ranges[key] })),
    names: PR_NAMES,
    summary: null as ReturnType<typeof summarize> | null,
    refreshing: false,
    error: '',
    recordPage: 0,
    recordTotal: 0,
    visibleRecords: [] as RecordGroup[],
    exerciseIndex: 0,
    strength: [] as TrendPoint[],
    muscleMetric: 'sets' as MuscleMetric,
    muscleMetricIndex: 0,
    muscleRows: [] as MuscleRowView[],
    openMuscle: '',
    reports: [] as CycleReport[],
    selectedReport: '',
  },
  requestId: 0,
  records: [] as RecordGroup[],

  onShow() {
    if (requireMembership()) void this.load(this.data.range);
  },

  onHide() {
    this.requestId++;
  },

  select(event: WechatMiniprogram.Tap<{ range: Range }>) {
    void this.load(event.currentTarget.dataset.range);
  },

  selectMuscleMetric(event: WechatMiniprogram.Tap<{ metric: MuscleMetric }>) {
    const metric = event.currentTarget.dataset.metric;
    const summary = this.data.summary;
    if (!summary) return;
    const order: MuscleMetric[] = summary.hasTimedWork ? ['sets', 'volume', 'duration'] : ['sets', 'volume'];
    this.setData({
      muscleMetric: metric,
      muscleMetricIndex: Math.max(0, order.indexOf(metric)),
      muscleRows: buildMuscleRows(summary.muscleComparison, metric),
    });
  },

  toggleMuscle(event: WechatMiniprogram.Tap<{ group: string }>) {
    const group = event.currentTarget.dataset.group;
    this.setData({ openMuscle: this.data.openMuscle === group ? '' : group });
  },

  toggleReport(event: WechatMiniprogram.Tap<{ cycle: string }>) {
    const cycle = event.currentTarget.dataset.cycle;
    this.setData({ selectedReport: this.data.selectedReport === cycle ? '' : cycle });
  },

  turnRecords(event: WechatMiniprogram.Tap<{ delta: number }>) {
    const recordPage = this.data.recordPage + Number(event.currentTarget.dataset.delta);
    if (recordPage < 0 || recordPage * 3 >= this.records.length) return;
    this.setData({
      recordPage,
      visibleRecords: this.records.slice(recordPage * 3, recordPage * 3 + 3),
    });
  },

  selectExercise(event: WechatMiniprogram.Input) {
    const summary = this.data.summary;
    const exerciseIndex = Number(event.detail.value);
    if (!summary) return;
    const strength = summary.e1rmSeries.filter(point => point.exercise === summary.exercises[exerciseIndex]);
    this.setData({ exerciseIndex, strength });
  },

  async load(range: Range) {
    const id = ++this.requestId;
    this.setData({
      range,
      rangeIndex: Math.max(0, RANGE_ORDER.indexOf(range)),
      error: '',
      refreshing: Boolean(this.data.summary),
    });
    try {
      const [data, reports] = await Promise.all([
        getAnalytics(range, formatLocalDate()),
        getCycleReports().catch(() => this.data.reports),
      ]);
      if (id !== this.requestId) return;
      const summary = summarize(data);
      const prevExercise = this.data.summary?.exercises[this.data.exerciseIndex];
      const nextIdx = prevExercise ? Math.max(0, summary.exercises.indexOf(prevExercise)) : 0;
      const strength = summary.e1rmSeries.filter(point => point.exercise === summary.exercises[nextIdx]);
      const metric: MuscleMetric = this.data.muscleMetric === 'duration' && !summary.hasTimedWork
        ? 'sets'
        : this.data.muscleMetric;
      const order: MuscleMetric[] = summary.hasTimedWork ? ['sets', 'volume', 'duration'] : ['sets', 'volume'];
      this.records = groupRecords(data.personalRecords);
      const maxPage = Math.max(0, Math.ceil(this.records.length / 3) - 1);
      const recordPage = Math.min(this.data.recordPage, maxPage);
      this.setData({
        summary,
        refreshing: false,
        strength,
        exerciseIndex: nextIdx,
        muscleMetric: metric,
        muscleMetricIndex: Math.max(0, order.indexOf(metric)),
        muscleRows: buildMuscleRows(summary.muscleComparison, metric),
        recordPage,
        recordTotal: this.records.length,
        visibleRecords: this.records.slice(recordPage * 3, recordPage * 3 + 3),
        reports,
      });
    } catch (error) {
      if (id === this.requestId) this.setData({ refreshing: false, error: errorText(error) });
    }
  },
});
