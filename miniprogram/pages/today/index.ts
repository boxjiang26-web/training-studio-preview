import { getCalendar, getDay, getMe, getReadiness, saveReadiness, submitFeedback } from '../../utils/api';
import type { Me, Readiness, ReadinessRow } from '../../utils/api';
import { buildWeekDays, errorText, formatLocalDate, notify, PAIN_AREAS, shiftDay } from '../../utils/format';
import { requireMembership } from '../../utils/navigation';
import type { StudioApp, WorkoutCompletion } from '../../utils/navigation';
import { clearDraft, loadDraft, saveDraft } from '../../utils/storage';
import type { WorkoutDraft } from '../../utils/storage';
import {
  computeSessionMetrics, createInitialSetLogs, formatPrescriptionTags, getIsoWeekBounds, LB_TO_KG,
} from '../../utils/strength-calc';
import type { PainFlags, PublishedPlan, SessionMetrics, SetLogEntry } from '../../utils/types';

type Rating = Exclude<keyof Readiness, 'note'>;
type Position = { exercise: number; set: number };
type Measure = 'weight' | 'reps';
type Tap = WechatMiniprogram.Tap;
const ratings: Array<{ key: Rating; label: string; ends: string }> = [
  { key: 'sleep', label: '睡眠', ends: '差 → 好' },
  { key: 'fatigue', label: '精力', ends: '疲惫 → 充沛' },
  { key: 'soreness', label: '酸痛', ends: '明显 → 无' },
  { key: 'mood', label: '状态', ends: '低落 → 愉快' },
];

function readinessForm(row: ReadinessRow | null): Readiness {
  const { sleep, fatigue, soreness, mood, note } = row ??
    { sleep: 3, fatigue: 3, soreness: 3, mood: 3, note: '' };
  return { sleep, fatigue, soreness, mood, note };
}

function emptyWorkout(): WorkoutDraft {
  return { plan: 0, setLogs: [], rpe: 0, note: '', painFlags: null };
}

function areas(flags: PainFlags | null) {
  return PAIN_AREAS.map(name => ({ name, selected: Boolean(flags?.areas.includes(name)) }));
}

function summary(plan: PublishedPlan, workout: WorkoutDraft) {
  const entries = workout.setLogs.flat();
  return {
    metrics: computeSessionMetrics(plan.items, workout.setLogs),
    completed: entries.filter(entry => entry.done).length,
    planned: entries.length,
  };
}

function topExercises(
  plan: PublishedPlan, workout: WorkoutDraft, metrics: SessionMetrics,
): WorkoutCompletion['topExercises'] {
  const performed = new Map<string, WorkoutCompletion['topExercises'][number]>();
  plan.items.forEach(({ name }, index) => {
    const completedSets = workout.setLogs[index].filter(set => set.done).length;
    if (!completedSets) return;
    const previous = performed.get(name);
    const { volumeKg, bestE1rmKg } = metrics.exercises[index];
    performed.set(name, {
      name,
      completedSets: (previous?.completedSets ?? 0) + completedSets,
      volumeKg: Number(((previous?.volumeKg ?? 0) + volumeKg).toFixed(1)),
      bestE1rmKg: Math.max(previous?.bestE1rmKg ?? 0, bestE1rmKg ?? 0) || null,
    });
  });
  return [...performed.values()]
    .sort((a, b) => b.volumeKg - a.volumeKg || b.completedSets - a.completedSets)
    .slice(0, 4);
}

Page({
  data: {
    me: null as Me | null,
    day: '',
    week: buildWeekDays(formatLocalDate()),
    loading: true,
    error: '',
    busy: false,
    ratings,
    scale: [1, 2, 3, 4, 5],
    scores: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    ready: readinessForm(null),
    editingReady: false,
    score: 0,
    low: false,
    plan: null as PublishedPlan | null,
    tags: [] as string[][],
    submitted: false,
    workout: emptyWorkout(),
    painAreas: areas(null),
    painOpen: false,
    metrics: computeSessionMetrics([], []),
    completed: 0,
    planned: 0,
    manualRest: [60, 90, 120],
    remaining: 0,
    paused: false,
  },
  requestId: 0,
  timer: 0,
  deadline: 0,

  onShow() {
    const owner = requireMembership();
    if (!owner) return;
    const app = getApp<StudioApp>();
    const sameStudent = owner.studentId === this.data.me?.activeMembership.studentId;
    const day = app.jumpDay || (sameStudent && this.data.day) || formatLocalDate();
    app.jumpDay = '';
    if (!sameStudent) this.skip();
    if (this.deadline) this.watchTimer();
    if (!this.data.busy) void this.load(day);
  },

  onHide() {
    this.requestId++;
    clearInterval(this.timer);
  },

  onUnload() {
    this.onHide();
  },

  async load(day: string) {
    if (this.data.busy) return;
    const id = ++this.requestId;
    if (day !== this.data.day) this.skip();
    this.setData({ loading: true, day, error: '' });
    try {
      const [me, calendar, state, readiness] = await Promise.all([
        getMe(), getCalendar(getIsoWeekBounds(day).weekStart), getDay(day), getReadiness(day),
      ]);
      if (id !== this.requestId) return;
      const { plan, feedback } = state;
      if (feedback || plan?.id !== this.data.plan?.id) this.skip();
      const row = readiness.today;
      const saved = loadDraft(me.activeMembership, day);
      const draft = saved?.plan === plan?.id ? saved : null;
      if (saved && feedback) clearDraft(me.activeMembership, day);
      if (saved && !draft && !feedback) notify('计划已更新，未套用旧记录');
      const previous = feedback || draft;
      const workout: WorkoutDraft = {
        plan: plan?.id ?? 0,
        setLogs: createInitialSetLogs(plan?.items ?? [], previous?.setLogs, feedback?.sets),
        note: previous?.note || '',
        rpe: previous?.rpe ?? 0,
        painFlags: previous?.painFlags ?? null,
      };
      this.setData({
        me, plan, workout,
        loading: false,
        week: buildWeekDays(day, calendar.days),
        ready: readinessForm(row),
        editingReady: false,
        score: row?.score ?? 0,
        low: Boolean(row && (row.score <= 2.5 || Math.min(row.sleep, row.fatigue, row.soreness) <= 1)),
        submitted: Boolean(feedback),
        tags: plan?.items.map(formatPrescriptionTags) ?? [],
        painAreas: areas(workout.painFlags),
        painOpen: Boolean(workout.painFlags),
        ...(plan ? summary(plan, workout) : {}),
      });
    } catch (error) {
      if (id === this.requestId) this.setData({ loading: false, error: errorText(error) });
    }
  },

  reload() {
    void this.load(this.data.day);
  },

  changeDay(event: Tap) {
    const { date, offset } = event.currentTarget.dataset;
    const day = date || (offset ? shiftDay(this.data.day, Number(offset)) : formatLocalDate());
    if (day !== this.data.day) void this.load(day);
  },

  toggleReady() {
    this.setData({ editingReady: !this.data.editingReady });
  },

  rate(event: WechatMiniprogram.Tap<{ key: Rating; value: number }>) {
    const { key, value } = event.currentTarget.dataset;
    this.setData({ ready: { ...this.data.ready, [key]: value } });
  },

  readyNote(event: WechatMiniprogram.Input) {
    this.setData({ ready: { ...this.data.ready, note: event.detail.value } });
  },

  async checkIn() {
    const { busy, me, day, ready } = this.data;
    if (busy || !me) return;
    this.setData({ busy: true });
    try {
      const row = await saveReadiness(me.activeMembership.studentId, day, ready);
      this.setData({ editingReady: false, score: row.score, low: row.lowAlert });
      notify('已记录晨起状态');
    } catch (error) {
      notify(errorText(error));
    } finally {
      this.setData({ busy: false });
    }
  },

  demo(event: Tap) {
    const name = encodeURIComponent(event.currentTarget.dataset.name);
    wx.navigateTo({ url: '/pages/exercise-detail/index?name=' + name });
  },

  updateWorkout(patch: Partial<WorkoutDraft>) {
    const { me, day, plan, submitted, busy } = this.data;
    if (!plan || !me || submitted || busy) return;
    const workout = { ...this.data.workout, ...patch };
    this.setData({
      workout,
      ...(patch.setLogs ? summary(plan, workout) : {}),
      ...('painFlags' in patch ? { painAreas: areas(workout.painFlags) } : {}),
    });
    try {
      saveDraft(me.activeMembership, day, workout);
    } catch (error) {
      notify('暂存失败，请勿离开。' + errorText(error));
    }
  },

  changeSet(position: Position, patch: Partial<SetLogEntry>) {
    const { exercise, set } = position;
    const setLogs = this.data.workout.setLogs.slice();
    setLogs[exercise] = setLogs[exercise].slice();
    setLogs[exercise][set] = { ...setLogs[exercise][set], ...patch };
    this.updateWorkout({ setLogs });
  },

  toggleSet(event: WechatMiniprogram.Tap<Position>) {
    const position = event.currentTarget.dataset;
    const { exercise, set } = position;
    const done = !this.data.workout.setLogs[exercise][set].done;
    this.changeSet(position, { done });
    const rest = this.data.plan?.items[exercise].restSec;
    if (done && rest) this.startTimer(rest);
  },

  step(event: WechatMiniprogram.Tap<Position & { field: Measure; delta: number }>) {
    const position = event.currentTarget.dataset;
    const { exercise, set, field, delta } = position;
    const current = this.data.workout.setLogs[exercise][set][field] ?? 0;
    const limit = field === 'weight' ? 2000 : 3600;
    const next = Math.max(0, Math.min(limit, current + Number(delta)));
    this.changeSet(position, { [field]: Number(next.toFixed(2)) });
  },

  inputSet(event: WechatMiniprogram.Input<Position & { field: Measure }>) {
    const position = event.currentTarget.dataset;
    const { exercise, set, field } = position;
    const raw = event.detail.value;
    const value = raw === '' ? null : Number(raw);
    const valid = field === 'weight'
      ? /^\d*(\.\d{0,2})?$/.test(raw) && Number(raw) <= 2000
      : /^\d*$/.test(raw) && Number(raw) <= 3600;
    if (!valid) {
      return String(this.data.workout.setLogs[exercise][set][field] ?? '');
    }
    this.changeSet(position, { [field]: value });
    return raw;
  },

  toggleUnit(event: WechatMiniprogram.Tap<Position>) {
    const position = event.currentTarget.dataset;
    const entry = this.data.workout.setLogs[position.exercise][position.set];
    const toKg = entry.unit === 'lb';
    const factor = toKg ? LB_TO_KG : 1 / LB_TO_KG;
    const weight = entry.weight == null ? null : Number((entry.weight * factor).toFixed(2));
    if (weight != null && weight > 2000) return notify('换算后超出 2000 lb 上限');
    this.changeSet(position, { weight, unit: toKg ? 'kg' : 'lb' });
  },

  selectRpe(event: Tap) {
    this.updateWorkout({ rpe: Number(event.currentTarget.dataset.value) });
  },

  note(event: WechatMiniprogram.Input) {
    this.updateWorkout({ note: event.detail.value });
  },

  togglePain() {
    this.setData({ painOpen: !this.data.painOpen });
  },

  updatePain(patch: Partial<PainFlags>) {
    const flags = { areas: [], level: 0, note: '', ...this.data.workout.painFlags, ...patch };
    this.updateWorkout({ painFlags: flags.areas.length || flags.level || flags.note ? flags : null });
  },

  toggleArea(event: Tap) {
    const name = event.currentTarget.dataset.name;
    const current = this.data.workout.painFlags?.areas ?? [];
    this.updatePain({
      areas: current.includes(name) ? current.filter(area => area !== name) : [...current, name],
    });
  },

  painLevel(event: Tap) {
    this.updatePain({ level: Number(event.currentTarget.dataset.value) });
  },

  painNote(event: WechatMiniprogram.Input) {
    this.updatePain({ note: event.detail.value });
  },

  clearPain() {
    this.updateWorkout({ painFlags: null });
    this.setData({ painOpen: false });
  },

  confirmSubmit() {
    const { workout, completed, planned, busy, submitted } = this.data;
    if (busy || submitted) return;
    if (!workout.rpe) return notify('请先选择训练 RPE');
    const pain = workout.painFlags;
    if (pain && (!pain.areas.length || !pain.level)) {
      this.setData({ painOpen: true });
      return notify('请选择疼痛部位和程度');
    }
    wx.showModal({
      title: '提交训练记录？',
      content: '已勾选 ' + completed + ' / ' + planned + ' 组，提交后无法修改。',
      confirmText: '提交',
      success: result => {
        if (result.confirm) void this.submit();
      },
    });
  },

  async submit() {
    const { me, day, workout, completed, planned, plan, submitted, busy } = this.data;
    if (!me || !plan || submitted || busy) return;
    this.setData({ busy: true });
    try {
      const { studentId } = me.activeMembership;
      const result = await submitFeedback(studentId, day, workout);
      this.skip();
      this.setData({ submitted: true });
      clearDraft(me.activeMembership, day);
      getApp<StudioApp>().completion = {
        ...result,
        day,
        studentId,
        studentName: me.activeMembership.name,
        rpe: workout.rpe,
        completedSets: completed,
        plannedSets: planned,
        topExercises: topExercises(plan, workout, result.metrics),
      };
      wx.navigateTo({ url: '/pages/workout-complete/index' });
    } catch (error) {
      notify(errorText(error));
    } finally {
      this.setData({ busy: false });
    }
  },

  manualTimer(event: Tap) {
    this.startTimer(Number(event.currentTarget.dataset.seconds));
  },

  startTimer(seconds: number) {
    this.deadline = Date.now() + seconds * 1000;
    this.setData({ paused: false, remaining: seconds });
    this.watchTimer();
  },

  watchTimer() {
    clearInterval(this.timer);
    const tick = () => {
      const remaining = Math.ceil((this.deadline - Date.now()) / 1000);
      if (remaining <= 0) {
        this.skip();
        wx.vibrateShort({ type: 'medium' });
      } else if (remaining !== this.data.remaining) {
        this.setData({ remaining });
      }
    };
    this.timer = setInterval(tick, 250);
    tick();
  },

  adjustTimer(event: Tap) {
    const seconds = this.data.remaining + Number(event.currentTarget.dataset.delta);
    if (seconds <= 0) {
      this.skip();
      wx.vibrateShort({ type: 'medium' });
      return;
    }
    if (this.data.paused) this.setData({ remaining: seconds });
    else this.startTimer(seconds);
  },

  pauseTimer() {
    if (this.data.paused) return this.startTimer(this.data.remaining);
    clearInterval(this.timer);
    this.deadline = 0;
    this.setData({ paused: true });
  },

  skip() {
    clearInterval(this.timer);
    this.deadline = 0;
    this.setData({ paused: false, remaining: 0 });
  },
});
