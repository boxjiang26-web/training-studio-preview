import {
  activeStudent, getDay, getSessionSummary, getToday, RevisionConflict, saveReadiness, saveWorkout,
  submitFeedback,
} from '../../utils/api';
import type { TodayIdentity, Readiness, ReadinessRow } from '../../utils/api';
import { buildWeekDays, errorText, formatLocalDate, notify, PAIN_AREAS, shiftDay } from '../../utils/format';
import { hasCoachToken, requireMembership } from '../../utils/navigation';
import type { StudioApp, WorkoutCompletion } from '../../utils/navigation';
import {
  alignDraft, clearDraft, getSession, loadDraftState, loadPlanCache, saveDraft, savePlanCache,
} from '../../utils/storage';
import type { DraftState, WorkoutDraft } from '../../utils/storage';
import {
  createInitialSetLogs, getIsoWeekBounds, isFullBodyweightExercise, LB_TO_KG,
} from '../../utils/strength-calc';
import { differences, focusDetails, nextTurn, restAfter, workoutSummary } from '../../utils/workout-flow';
import type { Position, WorkoutView } from '../../utils/workout-flow';
import type {
  DayState, ExerciseItem, PainFlags, PreviousPerformance, PublishedPlan, SessionMetrics, SetLogEntry,
} from '../../utils/types';

type Rating = Exclude<keyof Readiness, 'note'>;
type Measure = 'weight' | 'reps';
type Tap = WechatMiniprogram.Tap;
const ratings: Array<{ key: Rating; label: string; ends: string }> = [
  { key: 'sleep', label: '睡眠', ends: '差 → 好' },
  { key: 'fatigue', label: '精力', ends: '疲惫 → 充沛' },
  { key: 'soreness', label: '酸痛', ends: '明显 → 无' },
  { key: 'mood', label: '状态', ends: '低落 → 愉快' },
];
const tiredReasonOptions: Array<{ key: Rating; label: string }> = [
  { key: 'sleep', label: '没睡好' },
  { key: 'soreness', label: '肌肉酸痛' },
  { key: 'fatigue', label: '精力偏低' },
  { key: 'mood', label: '状态一般' },
];

function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const min = Math.floor(s / 60);
  const rem = s % 60;
  return min > 0 ? `${min}:${String(rem).padStart(2, '0')}` : `${rem}s`;
}

function readinessForm(row: ReadinessRow | null): Readiness {
  const { sleep, fatigue, soreness, mood, note } = row ??
    { sleep: 3, fatigue: 3, soreness: 3, mood: 3, note: '' };
  return { sleep, fatigue, soreness, mood, note };
}

function readinessLevel(row: ReadinessRow | null): '' | 'good' | 'normal' | 'tired' {
  if (!row) return '';
  if (row.score >= 4.5) return 'good';
  if (row.score <= 2.8 || Math.min(row.sleep, row.fatigue, row.soreness) <= 2) return 'tired';
  return 'normal';
}

function emptyWorkout(): WorkoutDraft {
  return { plan: 0, setLogs: [], rpe: 0, note: '', painFlags: null };
}

function areas(flags: PainFlags | null) {
  return PAIN_AREAS.map(name => ({ name, selected: Boolean(flags?.areas.includes(name)) }));
}

function shouldShowWeight(item?: ExerciseItem, entry?: SetLogEntry | null): boolean {
  if (!item) return false;
  if (entry?.weight != null) return true;
  if (isFullBodyweightExercise(item.name)) return true;
  return item.loadUnit !== '自重';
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
    me: null as TodayIdentity | null,
    todayDate: formatLocalDate(),
    day: '',
    week: buildWeekDays(formatLocalDate()),
    loading: true,
    offline: false,
    error: '',
    busy: false,
    ratings,
    scale: [1, 2, 3, 4, 5],
    scores: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    ready: readinessForm(null),
    readyLevel: '' as '' | 'good' | 'normal' | 'tired',
    tiredOpen: false,
    tiredReasons: tiredReasonOptions.map(item => ({ ...item, selected: false })),
    editingReady: false,
    score: 0,
    low: false,
    plan: null as PublishedPlan | null,
    previousPerformances: {} as Record<string, PreviousPerformance>,
    studentBodyWeightKg: null as number | null,
    latestE1rms: {} as Record<string, number>,
    view: 'home' as WorkoutView,
    focus: focusDetails([], [], { exercise: 0, set: 0 }),
    weightText: '',
    showWeightRow: true,
    prevText: '',
    byCoach: false,
    conflicts: [] as string[],
    status: '',
    syncError: '',
    localError: '',
    notice: '',
    submitted: false,
    workout: emptyWorkout(),
    painAreas: areas(null),
    painOpen: false,
    ...workoutSummary([], []),
    manualRest: [60, 90, 120],
    remaining: 0,
    remainingText: '',
    paused: false,
    setTimerRemaining: 0,
    setTimerText: '',
  },
  requestId: 0,
  timer: 0,
  deadline: 0,
  setTimer: 0,
  setDeadline: 0,
  polling: 0,
  reading: false,
  debounce: 0,
  writing: null as Promise<void> | null,
  revision: 0,
  dirty: false,
  edits: 0,
  conflictBase: 0,
  remote: null as SetLogEntry[][] | null,
  readGeneration: 0,

  onShow() {
    const app = getApp<StudioApp>();
    if (!app.scanCode && !app.preferStudent && hasCoachToken()) {
      wx.reLaunch({ url: '/pages/coach/index' });
      return;
    }
    const owner = requireMembership();
    if (!owner) return;
    const sameStudent = activeStudent(this.data.me);
    const todayDate = formatLocalDate();
    const day = app.jumpDay || (sameStudent && this.data.day) || todayDate;
    app.jumpDay = '';
    this.setData({ todayDate });
    clearInterval(this.polling);
    this.polling = setInterval(() => void this.syncDay(), 8000);
    if (!sameStudent || day !== this.data.day || this.data.loading || this.data.error) {
      void this.load(day);
    } else {
      if (this.deadline) this.watchTimer();
      if (this.setDeadline) this.watchSetTimer();
      void this.syncDay();
    }
  },

  onHide() {
    clearInterval(this.polling);
    clearInterval(this.timer);
    clearInterval(this.setTimer);
    this.readGeneration++;
    if (this.data.loading) this.requestId++;
    void this.flush();
  },

  onUnload() {
    this.onHide();
    this.requestId++;
  },

  async load(day: string) {
    if (this.data.busy) return;
    // onHide may still be syncing the last checked set. Read its committed revision.
    if (this.writing) await this.writing;
    const id = ++this.requestId;
    this.readGeneration++;
    clearTimeout(this.debounce);
    this.skip();
    this.stopSetTimer();
    this.setData({ loading: true, offline: false, day, error: '', view: 'home', notice: '' });
    try {
      const { me, days, state, today: row } = await getToday(day, getIsoWeekBounds(day).weekStart);
      if (id !== this.requestId || !activeStudent(me)) return;
      savePlanCache(me.activeMembership, day, state);
      this.setData({
        me,
        loading: false,
        offline: false,
        week: buildWeekDays(day, days),
        ready: readinessForm(row),
        readyLevel: readinessLevel(row),
        tiredOpen: false,
        editingReady: false,
        score: row?.score ?? 0,
        low: Boolean(row && (row.score <= 2.5 || Math.min(row.sleep, row.fatigue, row.soreness) <= 1)),
        localError: '',
        syncError: '',
      });
      this.applyDay(state, loadDraftState(me.activeMembership, day));
      if (this.dirty && !this.remote) this.scheduleSave();
    } catch (error) {
      if (id !== this.requestId) return;
      const session = getSession();
      const cachedState = session?.activeMembership ? loadPlanCache(session.activeMembership, day) : null;
      if (session?.activeMembership && cachedState) {
        const offlineMe: TodayIdentity = this.data.me ?? {
          user: session.user,
          memberships: session.memberships,
          activeMembership: session.activeMembership,
          gymBrand: {
            name: session.activeMembership.gym.name,
            logoUrl: session.activeMembership.gym.logoUrl,
            slogan: session.activeMembership.gym.slogan,
          },
          coachName: session.activeMembership.coachName,
        };
        this.setData({
          me: offlineMe,
          loading: false,
          offline: true,
          error: '',
          week: buildWeekDays(day),
          notice: '当前离线，已载入本机缓存课表，组次记录将暂存本机。',
        });
        this.applyDay(cachedState, loadDraftState(session.activeMembership, day));
        return;
      }
      this.setData({ loading: false, error: errorText(error) });
    }
  },

  focusPatch(items: ExerciseItem[], setLogs: SetLogEntry[][], position: Position, forceWeight?: boolean) {
    const focus = focusDetails(items, setLogs, position);
    const move = items[focus.exercise];
    const prev = move ? this.data.previousPerformances[move.name] : undefined;
    return {
      focus,
      weightText: focus.entry?.weight == null ? '' : String(focus.entry.weight),
      showWeightRow: forceWeight || shouldShowWeight(move, focus.entry),
      prevText: prev ? `上次 ${prev.day.slice(5)}：${prev.summary}` : '',
    };
  },

  applyDay(state: DayState, cached: DraftState | null, refresh = false) {
    const { me, day, focus, view, plan: previous } = this.data;
    if (!activeStudent(me)) return;
    const { plan, feedback } = state;
    const loadOptions = {
      bodyWeightKg: state.studentBodyWeightKg ?? this.data.studentBodyWeightKg,
      latestE1rms: state.latestE1rms ?? this.data.latestE1rms,
    };
    const previousPerformances = state.previousPerformances ?? this.data.previousPerformances;
    const progress = state.workout?.plan === plan?.id ? state.workout : null;
    const items = plan?.items ?? [];
    const cloud = createInitialSetLogs(
      items,
      feedback ? feedback.setLogs : progress?.setLogs,
      feedback?.sets,
      loadOptions,
    );
    const replaced = refresh && previous?.id !== plan?.id;
    const local = alignDraft(me.activeMembership, day, cached, plan?.id, state.dayPlanIds);
    const stale = local && local.draft.plan !== plan?.id;
    const draft = stale || feedback ? null : local?.draft;
    if (cached && cached.draft.plan !== plan?.id && local?.draft.plan !== plan?.id && !feedback) {
      notify('计划已更新，未套用旧记录');
    }
    const notes = feedback ?? draft ?? (stale && local.draft.setLogs ? local.draft : null);
    const pending = draft && local?.dirty ? createInitialSetLogs(items, draft.setLogs, null, loadOptions) : null;
    const changes = pending ? differences(items, pending, cloud) : [];
    this.revision = progress?.rev ?? 0;
    this.dirty = changes.length > 0;
    this.remote = this.dirty && local?.rev !== this.revision ? cloud : null;
    this.conflictBase = local?.rev ?? 0;
    const workout: WorkoutDraft = {
      plan: plan?.id ?? 0,
      setLogs: pending ?? cloud,
      note: notes?.note ?? '',
      rpe: notes?.rpe ?? 0,
      painFlags: notes?.painFlags ?? null,
    };
    const summary = workoutSummary(items, workout.setLogs);
    const first = nextTurn(items, workout.setLogs);
    const finishedHere = !focus.entry?.done && workout.setLogs[focus.exercise]?.[focus.set]?.done;
    const keepFocus = refresh && !replaced && !finishedHere && focus.entry;
    const position = keepFocus ? focus : first ?? { exercise: 0, set: 0 };
    const closed = Boolean(feedback);
    if (closed || replaced || this.remote) {
      this.skip();
      this.stopSetTimer();
    }
    let nextView = view;
    if (!plan || !summary.planned || (closed && !this.data.submitted)) nextView = 'home';
    else if (view === 'focus' && !first && !keepFocus) nextView = 'review';
    const nextFocus = focusDetails(items, workout.setLogs, position);
    const activeMove = items[nextFocus.exercise];
    const prev = activeMove ? previousPerformances[activeMove.name] : undefined;
    this.setData({
      plan,
      workout,
      ...summary,
      previousPerformances,
      studentBodyWeightKg: loadOptions.bodyWeightKg ?? null,
      latestE1rms: loadOptions.latestE1rms ?? {},
      view: nextView,
      focus: nextFocus,
      weightText: nextFocus.entry?.weight == null ? '' : String(nextFocus.entry.weight),
      showWeightRow: shouldShowWeight(activeMove, nextFocus.entry),
      prevText: prev ? `上次 ${prev.day.slice(5)}：${prev.summary}` : '',
      week: this.data.week.map(entry => entry.day === day
        ? { ...entry, completed: closed, published: Boolean(plan) } : entry),
      submitted: closed,
      byCoach: feedback?.source === 'coach',
      syncError: '',
      conflicts: this.remote ? changes : [],
      status: this.dirty ? '待同步' : progress?.source === 'coach' ? '已同步教练记录' : progress ? '已同步' : '',
      painAreas: areas(workout.painFlags),
      painOpen: refresh && !closed ? this.data.painOpen : Boolean(workout.painFlags),
      notice: replaced || stale
        ? '教练已更新计划，请核对新动作和组次。' + (local?.dirty ? '旧计划未同步的组次未套用。' : '')
        : this.data.notice,
    });
    if (closed && local) clearDraft(me.activeMembership, day);
    else if (plan && !closed && local) this.persist();
  },

  async syncDay() {
    const { loading, busy, me, day, plan, submitted, syncError } = this.data;
    if (loading || busy || !activeStudent(me) || this.reading || this.writing || this.data.error) return;
    const generation = ++this.readGeneration;
    this.reading = true;
    try {
      const state = await getDay(day);
      if (generation !== this.readGeneration || !activeStudent(me) || this.data.busy) return;
      savePlanCache(me.activeMembership, day, state);
      const changed = state.plan?.id !== plan?.id || Boolean(state.feedback) !== submitted ||
        (state.workout?.rev ?? 0) !== this.revision;
      if (this.data.offline) this.setData({ offline: false, notice: '' });
      if (changed || syncError) {
        const local = plan && !submitted
          ? { draft: this.data.workout, rev: this.remote ? this.conflictBase : this.revision, dirty: this.dirty }
          : loadDraftState(me.activeMembership, day);
        this.applyDay(state, local, true);
      }
      if (this.dirty && !this.remote) await this.flush();
    } catch (error) {
      if (generation === this.readGeneration) this.setData({ syncError: errorText(error) });
    } finally {
      this.reading = false;
    }
  },

  persist() {
    const { me, day, workout } = this.data;
    if (!activeStudent(me)) return;
    try {
      saveDraft(me.activeMembership, day, workout, this.remote ? this.conflictBase : this.revision, this.dirty);
      if (this.data.localError) this.setData({ localError: '' });
    } catch (error) {
      this.setData({ localError: '暂存失败，请勿离开。' + errorText(error) });
    }
  },

  scheduleSave() {
    clearTimeout(this.debounce);
    this.debounce = setTimeout(() => void this.flush(), 500);
  },

  async flush(): Promise<void> {
    clearTimeout(this.debounce);
    if (this.writing) return this.writing;
    if (!this.dirty || this.remote || this.data.submitted || this.data.loading) return;
    this.writing = this.writeChanges();
    try {
      await this.writing;
    } finally {
      this.writing = null;
    }
  },

  async writeChanges() {
    while (this.dirty && !this.remote && !this.data.loading && !this.data.submitted) {
      const { me, day, workout } = this.data;
      if (!activeStudent(me)) return;
      const id = this.requestId;
      const edits = this.edits;
      this.readGeneration++;
      this.setData({ status: '同步中…', syncError: '' });
      try {
        const progress = await saveWorkout(me.activeMembership.studentId, day, workout, this.revision);
        if (id !== this.requestId || !activeStudent(me)) return;
        this.revision = progress.rev;
        this.dirty = this.edits !== edits;
        this.persist();
        if (!this.dirty) this.setData({ status: '已同步' });
      } catch (error) {
        if (id !== this.requestId || !activeStudent(me)) return;
        this.setData({ syncError: errorText(error), status: '待同步' });
        if (error instanceof RevisionConflict) {
          const state = await getDay(day).catch((readError: unknown) => {
            if (id === this.requestId) this.setData({ syncError: errorText(readError) });
            return null;
          });
          if (state && id === this.requestId) {
            this.applyDay(state, { draft: this.data.workout, rev: this.revision, dirty: true }, true);
          }
        }
        return;
      }
    }
  },

  resolveConflict(event: Tap) {
    const { plan, workout, focus } = this.data;
    const remote = this.remote;
    if (!plan || !remote) return;
    const useCloud = event.currentTarget.dataset.choice === 'cloud';
    wx.showModal({
      title: useCloud ? '采用云端组次？' : '用本机组次覆盖云端？',
      content: '将替换整节课的逐组记录。你的 RPE 和日志仍保存在本机。',
      confirmText: '确认',
      success: result => {
        if (!result.confirm || this.remote !== remote || this.data.workout !== workout) return;
        this.remote = null;
        this.dirty = !useCloud;
        const setLogs = useCloud ? remote : workout.setLogs;
        this.setData({
          workout: { ...workout, setLogs },
          ...workoutSummary(plan.items, setLogs),
          ...this.focusPatch(plan.items, setLogs, focus),
          conflicts: [],
          status: useCloud ? '已同步' : '待同步',
        });
        this.persist();
        if (!useCloud) void this.flush();
      },
    });
  },

  dismissNotice() {
    this.setData({ notice: '' });
  },

  reload() {
    void this.load(this.data.day);
  },

  async changeDay(event: Tap) {
    const { date, offset } = event.currentTarget.dataset;
    const day = date || (offset ? shiftDay(this.data.day, Number(offset)) : formatLocalDate());
    if (day === this.data.day || this.data.busy) return;
    await this.flush();
    if (!this.data.localError) void this.load(day);
  },

  switchView(view: WorkoutView) {
    this.stopSetTimer();
    this.setData({ view });
    wx.pageScrollTo?.({ scrollTop: 0, duration: 0 });
  },

  home() {
    this.switchView('home');
  },

  directory() {
    this.switchView('directory');
  },

  review() {
    this.switchView('review');
  },

  openSet(position: Position) {
    const { plan, workout } = this.data;
    if (!plan || !workout.setLogs[position.exercise]?.[position.set]) return;
    this.stopSetTimer();
    this.setData(this.focusPatch(plan.items, workout.setLogs, position));
    this.switchView('focus');
  },

  jump(event: WechatMiniprogram.Tap<Position>) {
    this.openSet(event.currentTarget.dataset);
  },

  resume() {
    const { plan, workout, submitted } = this.data;
    if (!plan) return;
    const first = nextTurn(plan.items, workout.setLogs);
    if (submitted || !first) this.review();
    else this.openSet(first);
  },

  async openPoster() {
    const { busy, me, day, submitted } = this.data;
    if (busy || !submitted || !activeStudent(me)) return;
    this.setData({ busy: true });
    try {
      const summary = await getSessionSummary(day);
      getApp<StudioApp>().completion = {
        id: summary.id,
        day: summary.day,
        studentId: summary.studentId,
        studentName: summary.studentName,
        ...(summary.isMinor ? { isMinor: true } : {}),
        gymBrand: summary.gymBrand,
        rpe: summary.rpe,
        painAlert: summary.painAlert,
        metrics: summary.metrics,
        newPrs: summary.newPrs,
        weeklyRing: summary.weeklyRing,
        streakWeeks: summary.streakWeeks,
        completedSets: summary.completedSets,
        plannedSets: summary.plannedSets,
        topExercises: summary.exercises
          .filter(ex => ex.completedSets > 0)
          .sort((a, b) => b.volumeKg - a.volumeKg || b.completedSets - a.completedSets)
          .slice(0, 4)
          .map(ex => ({
            name: ex.name,
            completedSets: ex.completedSets,
            volumeKg: ex.volumeKg,
            bestE1rmKg: ex.bestE1rmKg,
          })),
      };
      wx.navigateTo({ url: '/pages/workout-complete/index' });
    } catch (error) {
      notify(errorText(error));
    } finally {
      this.setData({ busy: false });
    }
  },

  async quickReady(event: WechatMiniprogram.Tap<{ level: 'good' | 'normal' | 'tired' }>) {
    const { busy, me, day } = this.data;
    const level = event.currentTarget.dataset.level;
    if (busy || !me) return;
    if (level === 'tired') {
      this.setData({ tiredOpen: !this.data.tiredOpen, readyLevel: 'tired' });
      return;
    }
    this.setData({ busy: true, tiredOpen: false });
    try {
      const row = await saveReadiness(me.activeMembership.studentId, day, { level });
      this.setData({
        ready: readinessForm(row),
        readyLevel: level,
        editingReady: false,
        score: row.score,
        low: row.lowAlert,
      });
      notify('已记录状态');
    } catch (error) {
      notify(errorText(error));
    } finally {
      this.setData({ busy: false });
    }
  },

  toggleTiredReason(event: WechatMiniprogram.Tap<{ key: Rating }>) {
    const key = event.currentTarget.dataset.key;
    this.setData({
      tiredReasons: this.data.tiredReasons.map(item =>
        item.key === key ? { ...item, selected: !item.selected } : item,
      ),
    });
  },

  async saveTired() {
    const { busy, me, day, tiredReasons } = this.data;
    if (busy || !me) return;
    const reasons = tiredReasons.filter(item => item.selected).map(item => item.key);
    this.setData({ busy: true });
    try {
      const row = await saveReadiness(me.activeMembership.studentId, day, { level: 'tired', reasons });
      this.setData({
        ready: readinessForm(row),
        readyLevel: 'tired',
        tiredOpen: false,
        editingReady: false,
        score: row.score,
        low: row.lowAlert,
      });
      notify('已记录状态');
    } catch (error) {
      notify(errorText(error));
    } finally {
      this.setData({ busy: false });
    }
  },

  toggleReady() {
    this.setData({ editingReady: !this.data.editingReady, tiredOpen: false });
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
      this.setData({
        editingReady: false,
        tiredOpen: false,
        readyLevel: readinessLevel(row),
        score: row.score,
        low: row.lowAlert,
      });
      notify('已记录状态');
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

  addWeight() {
    this.setData({ showWeightRow: true });
  },

  applyToRemaining() {
    const { plan, workout, focus } = this.data;
    if (!plan || !focus.entry) return;
    const { exercise, set } = focus;
    const current = workout.setLogs[exercise][set];
    const setLogs = workout.setLogs.slice();
    setLogs[exercise] = setLogs[exercise].map((entry, idx) =>
      idx > set && !entry.done ? { ...entry, weight: current.weight, unit: current.unit } : entry,
    );
    this.updateWorkout({ setLogs });
    notify('已套用到后续未完成组');
  },

  updateWorkout(patch: Partial<WorkoutDraft>, keepWeightText?: string) {
    const { me, plan, submitted, busy, focus } = this.data;
    if (!plan || !activeStudent(me) || submitted || busy || this.remote || this.data.loading) return;
    const workout = { ...this.data.workout, ...patch };
    if (patch.setLogs) {
      this.dirty = true;
      this.edits++;
      this.scheduleSave();
    }
    const nextFocus = patch.setLogs ? focusDetails(plan.items, patch.setLogs, focus) : focus;
    this.setData({
      workout,
      ...(patch.setLogs ? {
        ...workoutSummary(plan.items, patch.setLogs),
        focus: nextFocus,
        weightText: keepWeightText !== undefined
          ? keepWeightText
          : (nextFocus.entry?.weight == null ? '' : String(nextFocus.entry.weight)),
        status: '待同步',
      } : {}),
      ...('painFlags' in patch ? { painAreas: areas(workout.painFlags) } : {}),
    });
    this.persist();
  },

  changeSet(position: Position, patch: Partial<SetLogEntry>, keepWeightText?: string) {
    const { exercise, set } = position;
    const setLogs = this.data.workout.setLogs.slice();
    setLogs[exercise] = setLogs[exercise].slice();
    setLogs[exercise][set] = { ...setLogs[exercise][set], ...patch };
    this.updateWorkout({ setLogs }, keepWeightText);
  },

  toggleSet(event: WechatMiniprogram.Tap<Position>) {
    const position = event.currentTarget.dataset;
    const { exercise, set } = position;
    const { plan, busy, submitted, view, workout } = this.data;
    if (!plan || busy || submitted || this.remote || !activeStudent(this.data.me)) return;
    const done = !workout.setLogs[exercise][set].done;
    this.changeSet(position, { done });
    this.skip();
    this.stopSetTimer();
    if (!done) return;
    const logs = this.data.workout.setLogs;
    const next = nextTurn(plan.items, logs, position);
    const rest = restAfter(plan.items, logs, position);
    if (next && rest) this.startTimer(rest);
    if (view === 'focus') {
      if (next) this.openSet(next);
      else this.review();
    }
  },

  step(event: WechatMiniprogram.Tap<Position & { field: Measure; delta: number }>) {
    const position = event.currentTarget.dataset;
    const { exercise, set, field, delta } = position;
    const current = this.data.workout.setLogs[exercise][set][field] ?? 0;
    const limit = field === 'weight' ? 2000 : 3600;
    const next = Math.max(0, Math.min(limit, current + Number(delta)));
    this.changeSet(position, { [field]: Number(next.toFixed(
        field === 'weight' && this.data.workout.setLogs[exercise][set].unit === 'kg' ? 1 : 2,
      )) });
  },

  inputSet(event: WechatMiniprogram.Input<Position & { field: Measure }>) {
    const position = event.currentTarget.dataset;
    const { exercise, set, field } = position;
    const raw = event.detail.value;
    const value = raw === '' || raw === '.' ? null : Number(raw);
    const valid = field === 'weight'
      ? (this.data.workout.setLogs[exercise][set].unit === 'kg'
          ? /^\d*(\.\d{0,2})?$/.test(raw)
          : /^\d*(\.\d{0,2})?$/.test(raw)) && Number(raw || 0) <= 2000
      : /^\d*$/.test(raw) && Number(raw || 0) <= 3600;
    if (!valid) {
      return field === 'weight'
        ? this.data.weightText
        : String(this.data.workout.setLogs[exercise][set][field] ?? '');
    }
    this.changeSet(position, { [field]: value }, field === 'weight' ? raw : undefined);
    return raw;
  },

  toggleUnit(event: WechatMiniprogram.Tap<Position>) {
    const position = event.currentTarget.dataset;
    const entry = this.data.workout.setLogs[position.exercise][position.set];
    const toKg = entry.unit === 'lb';
    const factor = toKg ? LB_TO_KG : 1 / LB_TO_KG;
    const weight = entry.weight == null ? null : Number((entry.weight * factor).toFixed(toKg ? 1 : 2));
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
    if (busy || submitted || this.remote) return;
    if (!workout.rpe) return notify('请先选择训练 RPE');
    const pain = workout.painFlags;
    if (pain && (!pain.areas.length || !pain.level)) {
      this.setData({ painOpen: true });
      return notify('请选择疼痛部位和程度');
    }
    const content = completed === 0
      ? '当前尚未勾选任何已完成组，确认以 0 组提交并锁定当天记录吗？'
      : '已勾选 ' + completed + ' / ' + planned + ' 组，提交后无法修改。';
    wx.showModal({
      title: '提交训练记录？',
      content,
      confirmText: '提交',
      success: result => {
        if (!result.confirm) return;
        if (workout !== this.data.workout) return notify('记录已变化，请重新确认');
        void this.submit();
      },
    });
  },

  async submit() {
    const { me, day, workout, completed, planned, plan, submitted, busy } = this.data;
    if (!activeStudent(me) || !plan || submitted || busy || this.remote || !workout.rpe) return;
    this.setData({ busy: true });
    this.readGeneration++;
    try {
      await this.flush();
      if (this.dirty || this.remote || this.data.submitted || this.data.plan?.id !== plan.id) return;
      if (!activeStudent(me)) return;
      const { studentId } = me.activeMembership;
      const result = await submitFeedback(studentId, day, workout, this.revision);
      this.skip();
      this.stopSetTimer();
      this.setData({
        submitted: true, view: 'home', byCoach: false, status: '',
        week: this.data.week.map(entry => entry.day === day ? { ...entry, completed: true } : entry),
      });
      clearDraft(me.activeMembership, day);
      getApp<StudioApp>().completion = {
        ...result,
        day,
        studentId,
        studentName: me.activeMembership.name,
        ...(me.isMinor ? { isMinor: true } : {}),
        rpe: workout.rpe,
        completedSets: completed,
        plannedSets: planned,
        topExercises: topExercises(plan, workout, result.metrics),
      };
      wx.navigateTo({ url: '/pages/workout-complete/index' });
    } catch (error) {
      notify(errorText(error));
      if (error instanceof RevisionConflict) {
        this.setData({ busy: false });
        await this.syncDay();
      }
    } finally {
      this.setData({ busy: false });
    }
  },

  toggleSetTimer() {
    if (this.data.setTimerRemaining > 0) {
      this.stopSetTimer();
      return;
    }
    const seconds = Number(this.data.focus.entry?.reps ?? this.data.plan?.items[this.data.focus.exercise]?.qty ?? 0);
    if (!(seconds > 0)) return notify('请先填写计时秒数');
    this.setDeadline = Date.now() + seconds * 1000;
    this.setData({ setTimerRemaining: seconds, setTimerText: formatClock(seconds) });
    this.watchSetTimer();
  },

  watchSetTimer() {
    clearInterval(this.setTimer);
    const tick = () => {
      const rem = Math.ceil((this.setDeadline - Date.now()) / 1000);
      if (rem <= 0) {
        this.stopSetTimer();
        wx.vibrateShort({ type: 'medium' });
        notify('本组计时结束');
      } else if (rem !== this.data.setTimerRemaining) {
        this.setData({ setTimerRemaining: rem, setTimerText: formatClock(rem) });
      }
    };
    this.setTimer = setInterval(tick, 250);
    tick();
  },

  stopSetTimer() {
    clearInterval(this.setTimer);
    this.setDeadline = 0;
    if (this.data.setTimerRemaining) this.setData({ setTimerRemaining: 0, setTimerText: '' });
  },

  manualTimer(event: Tap) {
    this.startTimer(Number(event.currentTarget.dataset.seconds));
  },

  startTimer(seconds: number) {
    this.deadline = Date.now() + seconds * 1000;
    this.setData({ paused: false, remaining: seconds, remainingText: formatClock(seconds) });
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
        this.setData({ remaining, remainingText: formatClock(remaining) });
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
    if (this.data.paused) this.setData({ remaining: seconds, remainingText: formatClock(seconds) });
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
    this.setData({ paused: false, remaining: 0, remainingText: '' });
  },

  openProgress() {
    wx.switchTab({ url: '/pages/progress/index' });
  },

  openCoach() {
    getApp<StudioApp>().preferStudent = false;
    wx.reLaunch({ url: '/pages/coach/index' });
  },
});
