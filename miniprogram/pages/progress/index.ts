import { getAnalytics } from '../../utils/api';
import { errorText, formatLocalDate, PR_NAMES } from '../../utils/format';
import { requireMembership } from '../../utils/navigation';
import type { AnalyticsResponse, TrendPoint } from '../../utils/types';

type Range = AnalyticsResponse['range'];
const ranges: Record<Range, string> = { week: '周', month: '月', quarter: '季', year: '年' };

function average(points: TrendPoint[]): string {
  if (!points.length) return '—';
  return (points.reduce((sum, point) => sum + point.value, 0) / points.length).toFixed(1);
}

function summarize(data: AnalyticsResponse) {
  const max = Math.max(1, ...data.volumeSeries.map(point => point.value));
  const sessions = data.volumeSeries.map(({ day, value }, index) => ({
    day,
    volume: value,
    percent: Math.round(100 * value / max),
    rpe: data.rpeSeries[index].value,
  })).reverse();
  const records = [...data.personalRecords].sort((a, b) => b.day.localeCompare(a.day));
  return {
    ring: data.weeklyRing,
    streak: data.streakWeeks,
    highlights: data.highlights,
    volume: Number(sessions.reduce((sum, row) => sum + row.volume, 0).toFixed(1)),
    averageRpe: average(data.rpeSeries),
    sessions,
    records,
    estimates: Object.entries(data.latestE1rms).map(([name, value]) => ({ name, value })),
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
    expanded: false,
  },
  requestId: 0,

  onShow() {
    if (requireMembership()) void this.load(this.data.range);
  },

  onHide() {
    this.requestId++;
  },

  select(event: WechatMiniprogram.Tap<{ range: Range }>) {
    void this.load(event.currentTarget.dataset.range);
  },

  toggleSessions() {
    this.setData({ expanded: !this.data.expanded });
  },

  async load(range: Range) {
    const id = ++this.requestId;
    this.setData({ range, error: '', summary: null, expanded: false });
    try {
      const data = await getAnalytics(range, formatLocalDate());
      if (id === this.requestId) this.setData({ summary: summarize(data) });
    } catch (error) {
      if (id === this.requestId) this.setData({ error: errorText(error) });
    }
  },
});
