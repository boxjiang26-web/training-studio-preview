import type { RecordGroup } from '../../utils/record-groups';
import { groupRecords } from '../../utils/record-groups';
import { getAnalytics } from '../../utils/api';
import {
  cancelStudentBooking,
  createStudentBooking,
  getStudentBookings,
  getStudentSynthesis,
  updateStudentBooking,
} from '../../utils/student-bookings';
import { PR_NAMES } from '../../utils/canvas-charts';
import { BOOKING_DURATIONS, errorText, formatLocalDate, notify } from '../../utils/format';
import { requireMembership } from '../../utils/navigation';
import { getSession } from '../../utils/storage';
import type {
  AnalyticsResponse,
  BookingDuration,
  LiftHighlight,
  MuscleComparison,
  StudentBooking,
  StudentSynthesisAssessment,
  StudentSynthesisResponse,
  TrendPoint,
} from '../../utils/types';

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

interface StageCompareRow {
  title: string;
  subText: string;
  beforeText: string;
  afterText: string;
  deltaText: string;
  positive: boolean;
}

interface StageSummaryView {
  periodLabel: string;
  sessionsCompleted: number;
  adherencePct: number;
  adherenceWidth: number;
  planMeta: string;
  subFacts: string;
  lifts: StageCompareRow[];
  assessments: StageCompareRow[];
  empty: boolean;
}

interface StudentBookingView extends StudentBooking {
  timeRange: string;
  statusLabel: string;
}

function fmtNum(value: number | null | undefined, digits = 1): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const rounded = Number(value.toFixed(digits));
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

function bookingOwnerKey(): string {
  const session = getSession();
  return [session?.user.id, session?.activeMembership?.gymId, session?.activeMembership?.studentId].join(':');
}

function fmtSigned(value: number | null | undefined, unit = '', digits = 1): string {
  if (value == null || !Number.isFinite(value)) return '';
  let d = digits;
  if (d < 2 && value !== 0 && Math.abs(value) < 0.1) d = 2;
  const rounded = Number(value.toFixed(d));
  if (Object.is(rounded, -0) || rounded === 0) return '';
  return `${rounded > 0 ? '+' : ''}${rounded}${unit ? ' ' + unit : ''}`;
}

function isTimedRaceMetric(row: Pick<StudentSynthesisAssessment, 'metric' | 'unit'>): boolean {
  return (
    /^(秒|s|ms|毫秒|分|min)$/i.test(row.unit) &&
    /跑|冲刺|折返|游泳|用时|耗时|反应|\d+\s*(米|m)/i.test(row.metric)
  );
}

function buildLiftRow(lift: LiftHighlight): StageCompareRow {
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
    return { title: lift.name, subText, beforeText, afterText, deltaText: '首次', positive: false };
  }
  const deltaText = fmtSigned(lift.delta, lift.unit, 1) || '持平';
  return { title: lift.name, subText, beforeText, afterText, deltaText, positive: (lift.delta ?? 0) > 0 };
}

function buildAssessmentRow(row: StudentSynthesisAssessment): StageCompareRow {
  const race = isTimedRaceMetric(row);
  const digits = race ? 2 : 1;
  const beforeText = row.count >= 2 ? fmtNum(row.firstScore, digits) : '';
  const afterText = `${fmtNum(row.latestScore, digits)} ${row.unit}`;
  const subText = [
    row.condition,
    row.count >= 2 ? `${row.firstDay.slice(5)} → ${row.latestDay.slice(5)}` : row.latestDay.slice(5),
  ].filter(Boolean).join(' · ');
  if (row.count < 2) {
    return { title: row.metric, subText, beforeText, afterText, deltaText: '首次', positive: false };
  }
  const delta = Number(row.delta.toFixed(digits));
  if (Object.is(delta, -0) || delta === 0) {
    return { title: row.metric, subText, beforeText, afterText, deltaText: '持平', positive: false };
  }
  if (race) {
    return {
      title: row.metric,
      subText,
      beforeText,
      afterText,
      deltaText: delta < 0 ? `快 ${Math.abs(delta)} ${row.unit}` : `慢 ${delta} ${row.unit}`,
      positive: delta < 0,
    };
  }
  return {
    title: row.metric,
    subText,
    beforeText,
    afterText,
    deltaText: `${delta > 0 ? '+' : ''}${delta} ${row.unit}`,
    positive: delta > 0,
  };
}

function buildStageSummary(syn: StudentSynthesisResponse): StageSummaryView {
  const ov = syn.overview;
  const adherencePct = Math.round(ov.adherencePct);
  const adherenceWidth = Math.max(ov.sessionsCompleted > 0 ? 4 : 0, Math.min(100, adherencePct));
  const planMeta = [
    ov.sessionsPlanned > 0 ? `/ 计划 ${ov.sessionsPlanned} 练` : '',
    ov.streakWeeks > 0 ? `连续 ${ov.streakWeeks} 周达标` : '',
  ].filter(Boolean).join(' · ');
  const subFacts = [
    `共完成 ${ov.completedSets} 组`,
    ov.totalVolumeKg > 0 ? `累计负荷 ${Math.round(ov.totalVolumeKg)} kg` : '',
    ov.avgRpe != null ? `平均吃力感 ${fmtNum(ov.avgRpe, 1)} 分` : '',
  ].filter(Boolean).join(' · ');
  const lifts = (syn.liftHighlights ?? []).slice(0, 4).map(buildLiftRow);
  const assessments = (syn.assessments ?? []).slice(0, 4).map(buildAssessmentRow);
  return {
    periodLabel: `${syn.startDay.slice(5)} – ${syn.endDay.slice(5)}`,
    sessionsCompleted: ov.sessionsCompleted,
    adherencePct,
    adherenceWidth,
    planMeta,
    subFacts,
    lifts,
    assessments,
    empty: ov.sessionsCompleted === 0 && !lifts.length && !assessments.length,
  };
}

function buildStudentBookingViews(list: StudentBooking[]): StudentBookingView[] {
  return list
    .filter(b => b.status !== 'cancelled')
    .map(b => ({
      ...b,
      timeRange: `${b.startTime}–${b.endTime}`,
      statusLabel: b.status === 'completed' ? '已完成' : '已预约',
    }));
}

function makeStudentReqId(): string {
  return `sb-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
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
    // V2.9 Stage Summary on Student Homepage (zero coach notes!)
    synthesis: null as StudentSynthesisResponse | null,
    stageSummary: null as StageSummaryView | null,
    // V2.9 Student Course Bookings
    bookingsGymId: 0,
    bookingsStudentId: 0,
    bookingCoachName: '',
    studentBookings: [] as StudentBookingView[],
    busySlotsText: '',
    bookingLoadState: 'loading' as 'loading' | 'ready' | 'error',
    bookingFormOpen: false,
    bookingDraftActive: false,
    bookingDraftDirty: false,
    bookingEditId: '',
    bookingEditRev: 0,
    bookingEditLabel: '',
    bookingDay: '',
    bookingStartTime: '10:00',
    bookingDuration: 60 as BookingDuration,
    bookingDurations: [...BOOKING_DURATIONS] as BookingDuration[],
    bookingNote: '',
    bookingError: '',
    bookingBusy: false,
  },
  requestId: 0,
  bookingsReqId: 0,
  bookingDraftOwner: '',
  pendingBookingClientReqId: '',
  records: [] as RecordGroup[],

  onShow() {
    if (this.data.bookingDraftActive && this.bookingDraftOwner !== bookingOwnerKey()) {
      this.bookingDraftOwner = '';
      this.setData({
        bookingFormOpen: false,
        bookingDraftActive: false,
        bookingDraftDirty: false,
        bookingEditId: '',
        bookingEditRev: 0,
        bookingEditLabel: '',
        bookingNote: '',
        bookingError: '',
      });
      notify('场馆已切换，之前的预约草稿已关闭');
    }
    if (!this.data.bookingDay) {
      this.setData({ bookingDay: formatLocalDate() });
    }
    if (requireMembership()) void this.load(this.data.range);
  },

  onHide() {
    this.requestId++;
    this.bookingsReqId++;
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

  async refreshBookings(day?: string) {
    const reqId = ++this.bookingsReqId;
    const targetDay = day || this.data.bookingDay || formatLocalDate();
    const session = getSession();
    const isCurrent = () => {
      const current = getSession();
      return reqId === this.bookingsReqId &&
        current?.token === session?.token &&
        current?.activeMembership?.gymId === session?.activeMembership?.gymId &&
        current?.activeMembership?.studentId === session?.activeMembership?.studentId;
    };
    this.setData({ bookingLoadState: 'loading', busySlotsText: '' });
    try {
      const res = await getStudentBookings(targetDay);
      if (!isCurrent()) return;
      const busyText = (res.busySlots ?? []).map(s => `${s.startTime}–${s.endTime}`).join('、');
      this.setData({
        bookingsGymId: res.gymId,
        bookingsStudentId: res.studentId,
        bookingCoachName: res.coach?.name ?? '',
        studentBookings: buildStudentBookingViews(res.bookings ?? []),
        busySlotsText: busyText,
        bookingLoadState: 'ready',
      });
    } catch {
      if (isCurrent()) {
        this.setData({ bookingLoadState: 'error', busySlotsText: '' });
      }
    }
  },

  retryBookings() {
    void this.refreshBookings(this.data.bookingDay);
  },

  toggleBookingForm() {
    if (this.data.bookingBusy) return;
    const next = !this.data.bookingFormOpen;
    if (!next) {
      this.setData({ bookingFormOpen: false });
      return;
    }
    if (this.data.bookingDraftActive) {
      this.setData({ bookingFormOpen: true });
      return;
    }
    this.pendingBookingClientReqId = makeStudentReqId();
    this.bookingDraftOwner = bookingOwnerKey();
    const day = this.data.bookingDay || formatLocalDate();
    this.setData({
      bookingFormOpen: true,
      bookingDraftActive: true,
      bookingDraftDirty: false,
      bookingEditId: '',
      bookingEditRev: 0,
      bookingEditLabel: '',
      bookingDay: day,
      bookingStartTime: '10:00',
      bookingDuration: 60,
      bookingNote: '',
      bookingError: '',
    });
    void this.refreshBookings(day);
  },

  openEditBooking(event: WechatMiniprogram.Tap<{ id: string }>) {
    if (this.data.bookingBusy) return;
    const target = this.data.studentBookings.find(b => b.id === event.currentTarget.dataset.id);
    if (!target) return;
    if (this.data.bookingDraftActive && this.data.bookingEditId === target.id) {
      this.setData({ bookingFormOpen: true }, () => {
        wx.pageScrollTo?.({ selector: '#student-booking-form', duration: 0 });
      });
      return;
    }
    if (this.data.bookingDraftActive && this.data.bookingDraftDirty) {
      const owner = bookingOwnerKey();
      wx.showModal({
        title: '放弃当前预约修改？',
        content: '切换后，当前尚未提交的修改不会保留。',
        confirmText: '放弃',
        success: result => {
          if (result.confirm && !this.data.bookingBusy && owner === bookingOwnerKey() &&
              this.data.studentBookings.some(booking => booking.id === target.id && booking.rev === target.rev)) {
            this.startEditBooking(target);
          }
        },
      });
      return;
    }
    this.startEditBooking(target);
  },

  startEditBooking(target: StudentBookingView) {
    this.bookingDraftOwner = bookingOwnerKey();
    this.setData({
      bookingFormOpen: true,
      bookingDraftActive: true,
      bookingDraftDirty: false,
      bookingEditId: target.id,
      bookingEditRev: target.rev,
      bookingEditLabel: `${target.day} ${target.timeRange}`,
      bookingDay: target.day,
      bookingStartTime: target.startTime,
      bookingDuration: target.durationMin,
      bookingNote: target.note || '',
      bookingError: '',
    }, () => wx.pageScrollTo?.({ selector: '#student-booking-form', duration: 0 }));
    void this.refreshBookings(target.day);
  },

  discardBookingDraft() {
    if (this.data.bookingBusy) return;
    const owner = this.bookingDraftOwner;
    const editId = this.data.bookingEditId;
    const discard = () => this.setData({
      bookingFormOpen: false,
      bookingDraftActive: false,
      bookingDraftDirty: false,
      bookingEditId: '',
      bookingEditRev: 0,
      bookingEditLabel: '',
      bookingError: '',
    });
    if (!this.data.bookingDraftDirty) {
      discard();
      return;
    }
    wx.showModal({
      title: '放弃预约修改？',
      content: '尚未提交的修改不会保留。',
      confirmText: '放弃修改',
      success: result => {
        if (result.confirm && owner === this.bookingDraftOwner && editId === this.data.bookingEditId) discard();
      },
    });
  },

  pickBookingDay(event: WechatMiniprogram.Input) {
    const day = event.detail.value;
    this.setData({ bookingDay: day, bookingError: '', bookingDraftDirty: true });
    void this.refreshBookings(day);
  },

  pickBookingTime(event: WechatMiniprogram.Input) {
    this.setData({ bookingStartTime: event.detail.value, bookingError: '', bookingDraftDirty: true });
  },

  pickBookingDuration(event: WechatMiniprogram.Tap<{ duration: number }>) {
    this.setData({
      bookingDuration: Number(event.currentTarget.dataset.duration) as BookingDuration,
      bookingError: '',
      bookingDraftDirty: true,
    });
  },

  editBookingNote(event: WechatMiniprogram.Input) {
    this.setData({ bookingNote: event.detail.value, bookingDraftDirty: true });
  },

  submitBooking() {
    if (this.data.bookingBusy) return;
    if (this.bookingDraftOwner !== bookingOwnerKey()) {
      this.setData({ bookingError: '场馆或账号已切换，请重新选择预约。' });
      return;
    }
    const {
      bookingEditId,
      bookingEditRev,
      bookingDay,
      bookingStartTime,
      bookingDuration,
      bookingNote,
      bookingsGymId,
      bookingsStudentId,
    } = this.data;
    this.setData({ bookingBusy: true, bookingError: '' });
    void (async () => {
      try {
        if (bookingEditId) {
          await updateStudentBooking({
            id: bookingEditId,
            rev: bookingEditRev,
            day: bookingDay,
            startTime: bookingStartTime,
            durationMin: bookingDuration,
            note: bookingNote.trim(),
            ...(bookingsGymId ? { gymId: bookingsGymId } : {}),
            ...(bookingsStudentId ? { studentId: bookingsStudentId } : {}),
          });
          notify(`已改期至 ${bookingDay}`);
        } else {
          const clientRequestId = this.pendingBookingClientReqId || makeStudentReqId();
          this.pendingBookingClientReqId = clientRequestId;
          await createStudentBooking({
            day: bookingDay,
            startTime: bookingStartTime,
            durationMin: bookingDuration,
            note: bookingNote.trim(),
            clientRequestId,
            ...(bookingsGymId ? { gymId: bookingsGymId } : {}),
            ...(bookingsStudentId ? { studentId: bookingsStudentId } : {}),
          });
          this.pendingBookingClientReqId = '';
          notify(`已预约 ${bookingDay}`);
        }
        this.setData({
          bookingFormOpen: false,
          bookingDraftActive: false,
          bookingDraftDirty: false,
          bookingEditId: '',
          bookingEditRev: 0,
          bookingEditLabel: '',
          bookingNote: '',
          bookingError: '',
        });
        await this.refreshBookings(bookingDay);
      } catch (err) {
        this.setData({ bookingError: errorText(err) });
      } finally {
        this.setData({ bookingBusy: false });
      }
    })();
  },

  cancelBooking(event: WechatMiniprogram.Tap<{ id: string }>) {
    const target = this.data.studentBookings.find(b => b.id === event.currentTarget.dataset.id);
    if (!target || target.status !== 'booked' || this.data.bookingBusy) return;
    wx.showModal({
      title: '取消预约？',
      content: `确认取消 ${target.day} ${target.timeRange} 的课程预约？`,
      confirmText: '确认取消',
      success: res => {
        if (!res.confirm || this.data.bookingBusy) return;
        this.setData({ bookingBusy: true });
        void (async () => {
          try {
            await cancelStudentBooking({
              id: target.id,
              rev: target.rev,
              ...(this.data.bookingsGymId ? { gymId: this.data.bookingsGymId } : {}),
              ...(this.data.bookingsStudentId ? { studentId: this.data.bookingsStudentId } : {}),
            });
            notify('已取消预约');
            await this.refreshBookings(this.data.bookingDay);
          } catch (err) {
            notify(errorText(err));
          } finally {
            this.setData({ bookingBusy: false });
          }
        })();
      },
    });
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
    const bookingDay = this.data.bookingDay || formatLocalDate();
    void this.refreshBookings(bookingDay);
    this.setData({
      range,
      rangeIndex: Math.max(0, RANGE_ORDER.indexOf(range)),
      error: '',
      refreshing: Boolean(this.data.summary),
    });
    try {
      const today = formatLocalDate();
      const [data, synthesis] = await Promise.all([
        getAnalytics(range, today),
        getStudentSynthesis(range, today).catch(() => this.data.synthesis),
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
        synthesis,
        stageSummary: synthesis ? buildStageSummary(synthesis) : null,
        refreshing: false,
        strength,
        exerciseIndex: nextIdx,
        muscleMetric: metric,
        muscleMetricIndex: Math.max(0, order.indexOf(metric)),
        muscleRows: buildMuscleRows(summary.muscleComparison, metric),
        recordPage,
        recordTotal: this.records.length,
        visibleRecords: this.records.slice(recordPage * 3, recordPage * 3 + 3),
      });
    } catch (error) {
      if (id === this.requestId) this.setData({ refreshing: false, error: errorText(error) });
    }
  },
});
