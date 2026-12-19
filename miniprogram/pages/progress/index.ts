import type { RecordGroup } from '../../utils/record-groups';
import { groupRecords } from '../../utils/record-groups';
import { getAnalytics } from '../../utils/api';
import { PR_NAMES } from '../../utils/canvas-charts';
import { errorText, formatLocalDate } from '../../utils/format';
import { requireMembership } from '../../utils/navigation';
import type { AnalyticsResponse, TrendPoint } from '../../utils/types';

type Range = AnalyticsResponse['range'];
const ranges: Record<Range, string> = { week: '周', month: '月', quarter: '季', year: '年' };

function average(points: TrendPoint[]): string {
  if (!points.length) return '—';
  return (points.reduce((sum, point) => sum + point.value, 0) / points.length).toFixed(1);
}

function summarize(data: AnalyticsResponse) {
  const exercises = [...new Set(data.e1rmSeries.map(point => point.exercise))];
  return {
    ring: data.weeklyRing,
    streak: data.streakWeeks,
    highlights: data.highlights,
    volume: Number(data.volumeSeries.reduce((sum, row) => sum + row.value, 0).toFixed(1)),
    averageRpe: average(data.rpeSeries),
    volumeSeries: data.volumeSeries,
    rpeSeries: data.rpeSeries,
    readinessSeries: data.readinessSeries,
    recordCount: data.personalRecords.length,
    exercises,
    e1rmSeries: data.e1rmSeries,
    averageReadiness: average(data.readinessSeries),
    checkIns: data.readinessSeries.length,
    pain: data.painHistory.reverse().map(row => ({ ...row, names: row.areas.join('、') })),
    tests: data.assessments.reverse(),
  };
}

Page({
  data: {
    range: 'week' as Range,
    ranges,
    options: Object.entries(ranges).map(([key, label]) => ({ key, label })),
    names: PR_NAMES,
    summary: null as ReturnType<typeof summarize> | null,
    error: '',
    recordPage: 0,
    recordTotal: 0,
    visibleRecords: [] as RecordGroup[],
    exerciseIndex: 0,
    strength: [] as TrendPoint[],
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
    this.records = [];
    this.setData({
      range, visibleRecords: [], recordTotal: 0, error: '', summary: null,
      recordPage: 0, exerciseIndex: 0, strength: [],
    });
    try {
      const data = await getAnalytics(range, formatLocalDate());
      if (id !== this.requestId) return;
      const summary = summarize(data);
      const strength = summary.e1rmSeries.filter(point => point.exercise === summary.exercises[0]);
      this.records = groupRecords(data.personalRecords);
      this.setData({
        summary, strength,
        recordTotal: this.records.length,
        visibleRecords: this.records.slice(0, 3),
      });
    } catch (error) {
      if (id === this.requestId) this.setData({ error: errorText(error) });
    }
  },
});
