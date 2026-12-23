import { getApiBaseUrl } from '../../utils/config';
import { errorText, formatLocalDate, notify, shiftDay } from '../../utils/format';
import { createInitialSetLogs, formatPrescriptionTags, startedExerciseRows } from '../../utils/strength-calc';
import type {
  AdHocEntry,
  AdHocSaveResponse,
  BindCode,
  DayState,
  ExerciseItem,
  ExerciseUnit,
  FloorProgressResponse,
  MobileCoachRosterResponse,
  ReadinessRow,
  ReportRecipient,
  SetLogEntry,
  StageSummary,
  StageSummaryCandidate,
  StageSummaryCandidatesResponse,
  WorkoutProgress,
} from '../../utils/types';

type Learner = MobileCoachRosterResponse['students'][number] & {
  injuryText?: string;
  pinned?: boolean;
  lastLine?: string;
};
type Roster = Omit<MobileCoachRosterResponse, 'students'> & { students: Learner[] };

type Field = 'weight' | 'reps';
type Position = { exercise: number; set: number; field: Field };
type CandidateView = StageSummaryCandidate & { selected: boolean };

const key = (): string => 'studio.coach:' + getApiBaseUrl();
const pinKey = (gymId: number): string => `studio.coach.pinned:${getApiBaseUrl()}:${gymId}`;
const token = (): string => wx.getStorageSync<string>(key()) || '';

function loadPinned(gymId: number): number[] {
  const saved = wx.getStorageSync<unknown>(pinKey(gymId));
  return Array.isArray(saved) ? saved.filter((id): id is number => typeof id === 'number').slice(0, 3) : [];
}

function savePinned(gymId: number, ids: number[]): void {
  wx.setStorageSync(pinKey(gymId), ids.slice(0, 3));
}

function request<T>(path: string, data?: object): Promise<T> {
  const session = token();
  return new Promise((resolve, reject) => {
    let retryAvailable = !data;
    const send = () => {
      wx.request<T>({
        url: getApiBaseUrl() + '/api/mp/coach/' + path,
        method: data ? 'POST' : 'GET',
        header: {
          'Content-Type': 'application/json',
          ...(session ? { Authorization: 'Bearer ' + session } : {}),
        },
        data,
        timeout: 60000,
        success({ statusCode, data: result }) {
          if (token() !== session) return reject(new Error('教练账号已切换'));
          if ([502, 503, 504].includes(statusCode) && retryAvailable) {
            retryAvailable = false;
            setTimeout(send, 800);
            return;
          }
          if (statusCode === 401) wx.removeStorageSync(key());
          if (statusCode !== 200 || !result || typeof result !== 'object') {
            return reject(new Error((result as { error?: string })?.error || '教练服务暂不可用'));
          }
          resolve(result);
        },
        fail(error) {
          if (retryAvailable) {
            retryAvailable = false;
            setTimeout(send, 800);
            return;
          }
          reject(new Error('连接失败，请检查网络或 VPN 设置' + (error.errno ? '（' + error.errno + '）' : '')));
        },
      });
    };
    send();
  });
}

function confirmAction(content: string): Promise<boolean> {
  return new Promise(resolve => wx.showModal({
    title: '确认操作', content, confirmText: '确定', success: result => resolve(result.confirm),
  }));
}

function shiftOptionsFor(dir: 1 | -1) {
  const word = dir < 0 ? '回退' : '顺延';
  const step = dir < 0 ? '前移' : '后移';
  return {
    activeOptions: [`移动当天，遇占用依次${step}`, `保留当天，仅${word}后续`],
    shiftOptions: [`移动当天，遇占用依次${step}`, `保留当天，仅${word}后续`, '仅当天，遇占用停止', '当天及以后未开始的计划'],
  };
}

function buildWeightTexts(rows: SetLogEntry[][]): string[][] {
  return rows.map(row => row.map(entry => (entry.weight == null ? '' : String(entry.weight))));
}

function describeSetTarget(item: ExerciseItem, setIndex: number): string {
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

function readinessLevel(row?: ReadinessRow | null): '' | 'good' | 'normal' | 'tired' {
  if (!row) return '';
  if (row.score >= 4.5) return 'good';
  if (row.score <= 2.8 || Math.min(row.sleep, row.fatigue, row.soreness) <= 2) return 'tired';
  return 'normal';
}

function summarizeLastLine(item: MobileCoachRosterResponse['students'][number]): string {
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

Page({
  data: {
    identifier: '',
    password: '',
    busy: false,
    error: '',
    pollError: '',
    day: '',
    gyms: [] as string[],
    roster: null as Roster | null,
    pinnedStudents: [] as Learner[],
    learner: null as Learner | null,
    state: null as DayState | null,
    rows: [] as SetLogEntry[][],
    weightTexts: [] as string[][],
    setTargetsText: [] as string[][],
    itemTags: [] as string[],
    prevLabels: [] as string[],
    startedRows: [] as boolean[],
    injurySummary: '',
    injuryNotes: '',
    isMinor: false,
    readyLevel: '' as '' | 'good' | 'normal' | 'tired',
    readinessText: '',
    painText: '',
    bindCode: '',
    dirty: false,
    shiftDir: 1 as 1 | -1,
    offset: '1',
    shiftMode: 'cascade',
    shiftIndex: 0,
    ...shiftOptionsFor(1),
    shiftOpen: false,
    started: false,
    singleCheck: false,
    search: '',
    matches: [] as string[],
    replacing: -1,
    // V2.4 floor quick features
    highlightsOpen: false,
    adhocOpen: false,
    adhocName: '',
    adhocLoadUnit: 'kg' as 'kg' | 'lb' | '自重',
    adhocLoad: '',
    adhocReps: '5',
    adhocUnit: '次' as ExerciseUnit,
    adhocNote: '',
    adhocQueue: [] as AdHocEntry[],
    adhocSuggestions: [] as string[],
    testOpen: false,
    testMetric: '',
    testUnit: 'cm',
    testCondition: '',
    testScore: '',
    testNote: '',
    unitChoices: ['cm', '秒', 'm', 'kg', '次'],
    summaryOpen: false,
    summaryStart: '',
    summaryEnd: '',
    summaryIsMinor: false,
    summaryRecipient: 'student' as ReportRecipient,
    summaryCandidates: [] as CandidateView[],
    summaryExplanation: '',
    summaryNextStep: '',
    summaryResult: null as StageSummary | null,
  },

  polling: 0,

  onShow() {
    clearInterval(this.polling);
    this.polling = setInterval(() => void this.refreshProgress(), 10000);
  },

  onHide() {
    clearInterval(this.polling);
  },

  onUnload() {
    clearInterval(this.polling);
  },

  async refreshProgress() {
    const { learner, day, state, busy, dirty, replacing, error, adhocOpen, testOpen, summaryOpen } = this.data;
    if (!learner || !state || busy || dirty || replacing >= 0 || error || state.feedback ||
      adhocOpen || testOpen || summaryOpen) return;
    try {
      const latest = await request<DayState>('day?student=' + learner.id + '&day=' + day);
      if (this.data.state !== state || this.data.learner !== learner || this.data.day !== day ||
          this.data.busy || this.data.dirty || this.data.replacing >= 0) return;
      if (this.data.pollError) this.setData({ pollError: '' });
      if (latest.plan?.id === state.plan?.id && latest.workout?.rev === state.workout?.rev &&
          !latest.feedback && latest.readiness?.updated === state.readiness?.updated) return;
      this.showDay(learner, latest);
    } catch (err) {
      if (this.data.state !== state || this.data.busy) return;
      if (!token()) this.reset();
      this.setData({ pollError: '自动同步暂中断：' + errorText(err) });
    }
  },

  onLoad() {
    const today = formatLocalDate();
    this.setData({ day: today, summaryEnd: today, summaryStart: shiftDay(today, -29) });
    if (token()) void this.run(() => this.loadRoster());
  },

  async run(action: () => Promise<void>) {
    if (this.data.busy) return;
    this.setData({ busy: true, error: '' });
    try {
      await action();
    } catch (error) {
      if (!token()) this.reset();
      this.setData({ error: errorText(error) });
      wx.pageScrollTo?.({ scrollTop: 0, duration: 150 });
    } finally {
      this.setData({ busy: false });
    }
  },

  reset() {
    this.setData({
      gyms: [], roster: null, pinnedStudents: [], learner: null, state: null, rows: [], weightTexts: [],
      setTargetsText: [], itemTags: [], prevLabels: [], startedRows: [],
      injurySummary: '', injuryNotes: '', isMinor: false, readyLevel: '', readinessText: '', painText: '', bindCode: '',
      dirty: false, password: '', pollError: '', replacing: -1, matches: [], search: '',
      highlightsOpen: false, adhocOpen: false, adhocQueue: [], testOpen: false, summaryOpen: false, summaryResult: null,
    });
  },

  field(event: WechatMiniprogram.Input<{ key: string }>) {
    const fieldKey = event.currentTarget.dataset.key;
    const value = event.detail.value;
    this.setData({ [fieldKey]: value });
    if (fieldKey === 'adhocName') this.updateAdhocSuggestions(value);
  },

  updateAdhocSuggestions(query: string) {
    const term = query.trim();
    const recent = this.data.state?.recentExerciseNames ?? [];
    const moves = this.data.roster?.moves ?? [];
    const pool = Array.from(new Set([...recent, ...moves]));
    const filtered = term ? pool.filter(name => name.includes(term)).slice(0, 8) : recent.slice(0, 8);
    this.setData({ adhocSuggestions: filtered });
  },

  login() {
    void this.run(async () => {
      const { identifier, password } = this.data;
      this.setData({ password: '' });
      if (!identifier.trim() || !password) throw new Error('请填写教练账号和密码');
      const result = await request<{ token: string }>('login', { identifier: identifier.trim(), password });
      wx.setStorageSync(key(), result.token);
      await this.loadRoster();
    });
  },

  applyPins(rawRoster: Roster, pinIds: number[]): { roster: Roster; pinnedStudents: Learner[] } {
    const validPins = pinIds.filter(id => rawRoster.students.some(s => s.id === id)).slice(0, 3);
    if (rawRoster.activeGym) savePinned(rawRoster.activeGym.id, validPins);
    const students: Learner[] = rawRoster.students.map(s => ({ ...s, pinned: validPins.includes(s.id) }));
    const pinnedStudents: Learner[] = [];
    for (const id of validPins) {
      const found = students.find(s => s.id === id);
      if (found) pinnedStudents.push(found);
    }
    return { roster: { ...rawRoster, students }, pinnedStudents };
  },

  async loadRoster() {
    const raw = await request<MobileCoachRosterResponse>('me?day=' + this.data.day);
    const rank = ['训练中', '待训练', '已完成', '未排课'];
    const baseStudents: Learner[] = raw.students
      .map(item => ({
        ...item,
        injuryText: (item.injuryTags ?? []).join('、'),
        lastLine: summarizeLastLine(item),
      }))
      .sort((a, b) => rank.indexOf(a.status) - rank.indexOf(b.status));
    const pinIds = raw.activeGym ? loadPinned(raw.activeGym.id) : [];
    const { roster, pinnedStudents } = this.applyPins({ ...raw, students: baseStudents }, pinIds);
    this.setData({
      roster,
      pinnedStudents,
      gyms: roster.memberships.map(member => member.gym.name),
      learner: null, state: null, rows: [], weightTexts: [], dirty: false, pollError: '', bindCode: '', replacing: -1,
      adhocOpen: false, testOpen: false, summaryOpen: false, summaryResult: null,
    });
  },

  togglePin(event: WechatMiniprogram.Tap<{ id: number }>) {
    const { roster } = this.data;
    if (!roster) return;
    const id = Number(event.currentTarget.dataset.id);
    const current = this.data.pinnedStudents.map(s => s.id);
    if (current.includes(id)) {
      const next = current.filter(item => item !== id);
      this.setData(this.applyPins(roster, next));
      return;
    }
    if (current.length >= 3) {
      notify('本节在练最多固定 3 位学员');
      return;
    }
    this.setData(this.applyPins(roster, [...current, id]));
  },

  gym(event: WechatMiniprogram.Input) {
    const member = this.data.roster?.memberships[Number(event.detail.value)];
    if (!member) return;
    void this.run(async () => {
      await request('switch-gym', { gymId: member.gymId });
      this.reset();
      await this.loadRoster();
    });
  },

  date(event: WechatMiniprogram.Input) {
    void this.run(async () => {
      const previous = this.data.day;
      this.setData({ day: event.detail.value });
      try {
        await this.loadRoster();
      } catch (error) {
        this.setData({ day: previous });
        throw error;
      }
    });
  },

  shiftDate(event: WechatMiniprogram.Tap<{ delta: number }>) {
    const nextDay = shiftDay(this.data.day, Number(event.currentTarget.dataset.delta));
    void this.run(async () => {
      const previous = this.data.day;
      this.setData({ day: nextDay });
      try {
        await this.loadRoster();
      } catch (error) {
        this.setData({ day: previous });
        throw error;
      }
    });
  },

  async loadDay(learner: Learner) {
    const state = await request<DayState>('day?student=' + learner.id + '&day=' + this.data.day);
    this.showDay(learner, state);
  },

  showDay(learner: Learner, state: DayState) {
    const items = state.plan?.items ?? [];
    const loadOptions = {
      bodyWeightKg: state.studentBodyWeightKg,
      latestE1rms: state.latestE1rms,
    };
    const rows = createInitialSetLogs(
      items,
      state.feedback?.setLogs ?? state.workout?.setLogs,
      state.feedback?.sets,
      loadOptions,
    );
    const startedRows = startedExerciseRows(items, rows, loadOptions);
    const pain = state.feedback?.painFlags;
    const painText = pain
      ? `${pain.areas.join('、')} · ${pain.level}/10${pain.note ? ' · ' + pain.note : ''}`
      : '';
    const prevMap = state.previousPerformances ?? {};
    const readiness = state.readiness ?? null;
    const recentNames = state.recentExerciseNames ?? [];
    this.setData({
      startedRows,
      started: startedRows.some(Boolean),
      singleCheck: rows.reduce((n, row) => n + row.filter(entry => entry.done).length, 0) === 1,
      learner,
      state,
      rows,
      weightTexts: buildWeightTexts(rows),
      setTargetsText: items.map(item => Array.from({ length: item.sets }, (_, idx) => describeSetTarget(item, idx))),
      itemTags: items.map(item => formatPrescriptionTags(item).join(' · ')),
      prevLabels: items.map(item => (prevMap[item.name] ? `上次 ${prevMap[item.name].day.slice(5)}：${prevMap[item.name].summary}` : '')),
      injurySummary: (state.studentProfile?.injuryTags ?? []).join('、'),
      injuryNotes: state.studentProfile?.injuryNotes ?? '',
      isMinor: Boolean(state.studentProfile?.isMinor),
      readyLevel: readinessLevel(readiness),
      readinessText: readiness ? `${readiness.score} / 5` : '未记录',
      painText,
      pollError: '',
      dirty: false,
      replacing: -1,
      shiftDir: 1 as 1 | -1,
      shiftMode: 'cascade',
      shiftIndex: 0,
      ...shiftOptionsFor(1),
      shiftOpen: false,
      adhocSuggestions: recentNames.slice(0, 8),
      summaryEnd: this.data.day,
      summaryStart: shiftDay(this.data.day, -29),
    });
  },

  select(event: WechatMiniprogram.Tap<{ index: number }>) {
    const learner = this.data.roster?.students[event.currentTarget.dataset.index];
    if (learner) {
      this.setData({ bindCode: '', adhocOpen: false, testOpen: false, summaryOpen: false, summaryResult: null });
      void this.run(() => this.loadDay(learner));
    }
  },

  switchPinned(event: WechatMiniprogram.Tap<{ id: number }>) {
    const id = Number(event.currentTarget.dataset.id);
    if (this.data.learner?.id === id) return;
    const target = this.data.roster?.students.find(s => s.id === id);
    if (!target) return;
    void this.run(async () => {
      if (!await this.trySaveOrDiscard()) return;
      this.setData({ bindCode: '', adhocOpen: false, adhocQueue: [], testOpen: false, summaryOpen: false, summaryResult: null });
      await this.loadDay(target);
    });
  },

  reload() {
    void this.run(async () => {
      if (this.data.dirty && !await confirmAction('放弃本机未同步的修改，读取最新记录？')) return;
      if (this.data.learner) await this.loadDay(this.data.learner);
      else if (token()) await this.loadRoster();
    });
  },

  payload() {
    const { learner, state, day } = this.data;
    if (!learner || !state?.plan || state.feedback) throw new Error('当前计划不可编辑');
    return { student: learner.id, day, plan: state.plan.id, rev: state.workout?.rev ?? 0 };
  },

  async save() {
    if (!this.data.dirty) return;
    const state = this.data.state!;
    const workout = await request<WorkoutProgress>('workout', { ...this.payload(), setLogs: this.data.rows });
    const loadOptions = {
      bodyWeightKg: state.studentBodyWeightKg,
      latestE1rms: state.latestE1rms,
    };
    const startedRows = startedExerciseRows(state.plan!.items, workout.setLogs, loadOptions);
    this.setData({
      state: { ...state, workout },
      rows: workout.setLogs,
      weightTexts: buildWeightTexts(workout.setLogs),
      dirty: false,
      startedRows,
      started: startedRows.some(Boolean),
      singleCheck: workout.setLogs.reduce((n, row) => n + row.filter(entry => entry.done).length, 0) === 1,
      shiftMode: 'cascade',
      shiftIndex: 0,
    });
  },

  async trySaveOrDiscard(): Promise<boolean> {
    if (!this.data.dirty) return true;
    try {
      await this.save();
      return true;
    } catch (err) {
      return confirmAction('同步失败（' + errorText(err) + '）。放弃未同步修改并继续？');
    }
  },

  sync() {
    void this.run(async () => {
      await this.save();
      notify('已同步');
    });
  },

  back() {
    void this.run(async () => {
      if (!await this.trySaveOrDiscard()) return;
      await this.loadRoster();
    });
  },

  toggleHighlights() {
    this.setData({ highlightsOpen: !this.data.highlightsOpen });
  },

  // --- V2.4 Ad-hoc floor recording & append ---
  toggleAdhoc() {
    const next = !this.data.adhocOpen;
    this.setData({
      adhocOpen: next,
      testOpen: false,
      summaryOpen: false,
      ...(next ? { adhocSuggestions: (this.data.state?.recentExerciseNames ?? []).slice(0, 8) } : {}),
    });
  },

  pickAdhocName(event: WechatMiniprogram.Tap<{ name: string }>) {
    const name = event.currentTarget.dataset.name;
    this.setData({ adhocName: name });
    this.updateAdhocSuggestions(name);
  },

  pickAdhocLoadUnit(event: WechatMiniprogram.Tap<{ unit: 'kg' | 'lb' | '自重' }>) {
    this.setData({ adhocLoadUnit: event.currentTarget.dataset.unit });
  },

  pickAdhocUnit(event: WechatMiniprogram.Tap<{ unit: ExerciseUnit }>) {
    this.setData({ adhocUnit: event.currentTarget.dataset.unit });
  },

  buildAdhocEntry(): AdHocEntry | null {
    const name = this.data.adhocName.trim();
    if (!name) return null;
    const loadVal = this.data.adhocLoadUnit === '自重' || this.data.adhocLoad === '' ? null : Number(this.data.adhocLoad);
    const repsVal = this.data.adhocReps === '' ? null : Number(this.data.adhocReps);
    return {
      name,
      unit: this.data.adhocUnit,
      loadUnit: this.data.adhocLoadUnit,
      load: loadVal != null && Number.isFinite(loadVal) ? loadVal : null,
      reps: repsVal != null && Number.isFinite(repsVal) ? repsVal : null,
      note: this.data.adhocNote.trim(),
    };
  },

  queueAdhoc() {
    const entry = this.buildAdhocEntry();
    if (!entry) return notify('请先填写动作名称');
    this.setData({
      adhocQueue: [...this.data.adhocQueue, entry],
      adhocName: '',
      adhocLoad: '',
      adhocReps: '5',
      adhocNote: '',
      adhocSuggestions: (this.data.state?.recentExerciseNames ?? []).slice(0, 8),
    });
  },

  removeAdhocItem(event: WechatMiniprogram.Tap<{ index: number }>) {
    const idx = Number(event.currentTarget.dataset.index);
    this.setData({ adhocQueue: this.data.adhocQueue.filter((_, i) => i !== idx) });
  },

  saveAdhoc(event: WechatMiniprogram.Tap<{ confirm: string }>) {
    const confirmNow = event.currentTarget.dataset.confirm === '1';
    const current = this.buildAdhocEntry();
    const entries = current ? [...this.data.adhocQueue, current] : this.data.adhocQueue;
    if (!entries.length) return notify('请先填写至少一个动作');
    void this.run(async () => {
      const { learner, day, state } = this.data;
      if (!learner || !state) return;
      if (confirmNow && !await confirmAction('确认提交本次临场记录？提交后立即生效并计入学员实绩。')) return;
      await request<AdHocSaveResponse>('adhoc/save', {
        student: learner.id,
        day,
        plan: state.plan?.id ?? null,
        rev: state.plan?.rev ?? 0,
        workoutRev: state.workout?.rev ?? 0,
        entries,
        confirm: confirmNow,
      });
      this.setData({
        adhocOpen: false,
        adhocQueue: [],
        adhocName: '',
        adhocLoad: '',
        adhocReps: '5',
        adhocNote: '',
      });
      await this.loadDay(learner);
      notify(confirmNow ? '临场记录已确认生效' : '已暂存练中记录');
    });
  },

  appendFloor() {
    const entry = this.buildAdhocEntry();
    if (!entry) return notify('请填写要加记的动作名称');
    void this.run(async () => {
      const { learner, day, state } = this.data;
      if (!learner || !state?.plan) return;
      await this.save();
      const latestState = this.data.state!;
      await request<FloorProgressResponse>('floor/append', {
        student: learner.id,
        day,
        plan: latestState.plan!.id,
        rev: latestState.plan!.rev,
        workoutRev: latestState.workout?.rev ?? 0,
        entry,
      });
      this.setData({
        adhocOpen: false,
        adhocName: '',
        adhocLoad: '',
        adhocReps: '5',
        adhocNote: '',
      });
      await this.loadDay(learner);
      notify('已加记临场动作');
    });
  },

  // --- V2.4 Mobile Assessments with Condition ---
  toggleTest() {
    this.setData({ testOpen: !this.data.testOpen, adhocOpen: false, summaryOpen: false });
  },

  pickTestHistory(event: WechatMiniprogram.Tap<{ index: number }>) {
    const item = this.data.state?.recentAssessmentMetrics?.[Number(event.currentTarget.dataset.index)];
    if (!item) return;
    this.setData({
      testMetric: item.metric,
      testUnit: item.unit,
      testCondition: item.condition,
    });
  },

  pickTestUnit(event: WechatMiniprogram.Tap<{ unit: string }>) {
    this.setData({ testUnit: event.currentTarget.dataset.unit });
  },

  saveTest() {
    const metric = this.data.testMetric.trim();
    const score = Number(this.data.testScore);
    if (!metric || this.data.testScore === '' || !Number.isFinite(score)) {
      return notify('请填写测试项目与有效成绩');
    }
    void this.run(async () => {
      const { learner, day } = this.data;
      if (!learner) return;
      await request('assessments/create', {
        student: learner.id,
        day,
        metric,
        unit: this.data.testUnit.trim(),
        condition: this.data.testCondition.trim(),
        note: this.data.testNote.trim(),
        score,
      });
      this.setData({ testOpen: false, testScore: '', testNote: '' });
      await this.loadDay(learner);
      notify('专项测试已保存');
    });
  },

  // --- V2.4 Mobile Stage Training Summary ---
  toggleSummary() {
    const next = !this.data.summaryOpen;
    this.setData({ summaryOpen: next, adhocOpen: false, testOpen: false, summaryResult: null });
    if (next) void this.run(() => this.loadSummaryCandidates());
  },

  summaryDate(event: WechatMiniprogram.Input<{ key: 'summaryStart' | 'summaryEnd' }>) {
    this.setData({ [event.currentTarget.dataset.key]: event.detail.value });
  },

  refreshSummary() {
    void this.run(() => this.loadSummaryCandidates());
  },

  async loadSummaryCandidates() {
    const { learner, summaryStart, summaryEnd } = this.data;
    if (!learner || !summaryStart || !summaryEnd || summaryEnd < summaryStart) return;
    const res = await request<StageSummaryCandidatesResponse>(
      `stage-summary/candidates?student=${learner.id}&start=${summaryStart}&end=${summaryEnd}`,
    );
    const defaultSelected = new Set(
      (res.candidates.some(c => c.comparable)
        ? res.candidates.filter(c => c.comparable).slice(0, 5)
        : res.candidates.slice(0, 3)
      ).map(c => c.key),
    );
    this.setData({
      summaryIsMinor: res.isMinor,
      summaryRecipient: res.defaultRecipient,
      summaryCandidates: res.candidates.map(c => ({ ...c, selected: defaultSelected.has(c.key) })),
    });
  },

  pickRecipient(event: WechatMiniprogram.Tap<{ recipient: ReportRecipient }>) {
    this.setData({ summaryRecipient: event.currentTarget.dataset.recipient });
  },

  toggleCandidate(event: WechatMiniprogram.Tap<{ index: number }>) {
    const idx = Number(event.currentTarget.dataset.index);
    const next = this.data.summaryCandidates.map((item, i) =>
      i === idx ? { ...item, selected: !item.selected } : item,
    );
    this.setData({ summaryCandidates: next });
  },

  createSummary() {
    void this.run(async () => {
      const {
        learner, summaryStart, summaryEnd, summaryRecipient,
        summaryCandidates, summaryExplanation, summaryNextStep, summaryIsMinor,
      } = this.data;
      if (!learner) return;
      const selectedKeys = summaryCandidates.filter(c => c.selected).map(c => c.key);
      if (!selectedKeys.length && !summaryExplanation.trim() && !summaryNextStep.trim()) {
        throw new Error('请至少勾选一条记录或填写阶段解释/建议');
      }
      const targetLabel = summaryRecipient === 'guardian' ? '家长/监护人' : '学员本人';
      const prompt = summaryIsMinor
        ? `该学员为未成年人，确认仅生成发给「${targetLabel}」的私发摘要？（不会自动外发或公开）`
        : `确认生成发给「${targetLabel}」的阶段训练摘要？（不会自动外发）`;
      if (!await confirmAction(prompt)) return;
      const created = await request<StageSummary>('stage-summary/create', {
        student: learner.id,
        startDay: summaryStart,
        endDay: summaryEnd,
        recipient: summaryRecipient,
        selectedKeys,
        explanation: summaryExplanation.trim(),
        nextStep: summaryNextStep.trim(),
      });
      this.setData({ summaryResult: created });
      notify('阶段摘要已确认保存');
    });
  },

  copySummary() {
    const text = this.data.summaryResult?.summaryText;
    if (!text) return;
    wx.setClipboardData?.({
      data: text,
      success: () => notify('已复制，可私发微信'),
    });
  },

  quickReady(event: WechatMiniprogram.Tap<{ level: 'good' | 'normal' | 'tired' }>) {
    const { learner, day, state } = this.data;
    const level = event.currentTarget.dataset.level;
    if (!learner || !state) return;
    void this.run(async () => {
      const row = await request<ReadinessRow & { lowAlert: boolean }>('readiness', {
        student: learner.id,
        day,
        level,
      });
      this.setData({
        state: { ...state, readiness: row },
        readyLevel: level,
        readinessText: `${row.score} / 5`,
      });
      notify('已代记课前状态');
    });
  },

  issueBindCode() {
    const { learner } = this.data;
    if (!learner) return;
    void this.run(async () => {
      const res = await request<BindCode>('bind-code', { student: learner.id });
      this.setData({ bindCode: res.code });
      notify('绑定码已生成');
    });
  },

  copyBindCode() {
    if (!this.data.bindCode) return;
    wx.setClipboardData?.({
      data: this.data.bindCode,
      success: () => notify('已复制 6 位绑定码'),
    });
  },

  change(position: Position, patch: Partial<SetLogEntry>, rawWeight?: string) {
    if (this.data.busy || this.data.state?.feedback) return;
    const ex = Number(position.exercise);
    const set = Number(position.set);
    const rows = this.data.rows.map((row, i) => i !== ex ? row :
      row.map((entry, j) => j === set ? { ...entry, ...patch } : entry));
    const weightTexts = this.data.weightTexts.map((row, i) => i !== ex ? row :
      row.map((text, j) => {
        if (j !== set) return text;
        if (rawWeight !== undefined) return rawWeight;
        if ('weight' in patch) return patch.weight == null ? '' : String(patch.weight);
        return text;
      }));
    this.setData({ rows, weightTexts, dirty: true });
  },

  input(event: WechatMiniprogram.Input<Position>) {
    const position = event.currentTarget.dataset;
    const { field, exercise, set } = position;
    const raw = event.detail.value;
    const entry = this.data.rows[exercise][set];
    const valid = field === 'weight'
      ? /^\d*(\.\d{0,2})?$/.test(raw) && Number(raw || 0) <= 2000
      : /^\d*$/.test(raw) && Number(raw || 0) <= 3600;
    if (!valid) {
      return field === 'weight'
        ? this.data.weightTexts[exercise][set]
        : String(entry.reps ?? '');
    }
    const parsed = raw === '' || raw === '.' ? null : Number(raw);
    this.change(position, { [field]: parsed }, field === 'weight' ? raw : undefined);
    return raw;
  },

  step(event: WechatMiniprogram.Tap<Position & { delta: number }>) {
    const pos = event.currentTarget.dataset;
    const value = this.data.rows[pos.exercise][pos.set].weight ?? 0;
    const weight = Math.min(2000, Math.max(0, value + Number(pos.delta)));
    this.change(pos, { weight: Number(weight.toFixed(1)) });
  },

  toggle(event: WechatMiniprogram.Tap<Position>) {
    const pos = event.currentTarget.dataset;
    this.change(pos, { done: !this.data.rows[pos.exercise][pos.set].done });
    void this.run(() => this.save());
  },

  finish() {
    void this.run(async () => {
      if (!await confirmAction('确认结束本次训练？提交后立即生效且不能再改组次。')) return;
      await this.save();
      await request('feedback', { ...this.payload(), setLogs: this.data.rows });
      await this.loadDay(this.data.learner!);
    });
  },

  choose(event: WechatMiniprogram.Tap<{ index: number }>) {
    const index = event.currentTarget.dataset.index;
    this.setData({ replacing: this.data.replacing === index ? -1 : index, search: '',
      matches: this.data.roster!.moves.slice(0, 8) });
  },

  find(event: WechatMiniprogram.Input) {
    const search = event.detail.value.trim();
    this.setData({ search, matches: this.data.roster!.moves.filter(name => name.includes(search)).slice(0, 12) });
  },

  replace(event: WechatMiniprogram.Tap<{ name: string }>) {
    const { name } = event.currentTarget.dataset;
    const index = this.data.replacing;
    void this.run(async () => {
      if (!await confirmAction('改为「' + name + '」并保留组次、负荷等处方，立即发布？')) return;
      await this.save();
      await request('replace-exercise', { ...this.payload(), index, name });
      await this.loadDay(this.data.learner!);
    });
  },

  undoCheck() {
    void this.run(async () => {
      if (!this.data.singleCheck || this.data.dirty || this.data.state?.feedback) return;
      if (!await confirmAction('撤销当天唯一的完成勾选？已填写的重量、次数和计划均保留。')) return;
      const prevDir = this.data.shiftDir;
      const setLogs = this.data.rows.map(row => row.map(entry => ({ ...entry, done: false })));
      const workout = await request<WorkoutProgress>('workout', { ...this.payload(), setLogs });
      this.showDay(this.data.learner!, { ...this.data.state!, workout });
      this.setData({ shiftOpen: true, shiftDir: prevDir, ...shiftOptionsFor(prevDir) });
      notify('已撤销勾选');
    });
  },

  toggleShift() {
    this.setData({ shiftOpen: !this.data.shiftOpen });
  },

  direction(event: WechatMiniprogram.Tap<{ dir: number }>) {
    const shiftDir: 1 | -1 = Number(event.currentTarget.dataset.dir) < 0 ? -1 : 1;
    this.setData({ shiftDir, ...shiftOptionsFor(shiftDir) });
  },

  scope(event: WechatMiniprogram.Input) {
    const mode = ['cascade', 'later', 'one', 'all'][Number(event.detail.value)];
    if (mode) this.setData({ shiftMode: mode, shiftIndex: Number(event.detail.value) });
  },

  postpone() {
    void this.run(async () => {
      const { learner, state, day, dirty, shiftMode, offset, shiftDir } = this.data;
      if (!learner || !state) return;
      const days = Number(offset);
      if (!Number.isInteger(days) || days < 1 || days > 365) {
        throw new Error('请输入 1–365 之间的整数天数');
      }
      const afterOnly = Boolean(!state.plan || state.feedback || shiftMode === 'later');
      if (dirty && !afterOnly) throw new Error('请先点击底部「同步修改」，再移动当天计划');
      const word = shiftDir < 0 ? '回退' : '顺延';
      const payload = {
        student: learner.id, day, plan: state.plan?.id, afterOnly,
        cascade: !afterOnly && shiftMode === 'cascade', following: afterOnly || shiftMode === 'all',
        offset: shiftDir < 0 ? -days : days,
      };
      const preview = await request<{
        version: string;
        moves: Array<{ from: string; to: string; hasProgress?: boolean }>;
      }>('reschedule', payload);
      const { moves } = preview;
      const action = afterOnly ? `保留当天，仅${word}后续 ` : `${word} `;
      const progress = moves.filter(move => move.hasProgress).map(move => move.from);
      const warning = progress.length ? '已记录组次将随计划移动：' + progress.join('、') + '。\n' : '';
      const dates = moves.slice(0, 5).map(move => move.from + ' → ' + move.to).join('\n');
      const tail = moves.length > 5 ? '\n… 最后一天移至 ' + moves[moves.length - 1].to : '';
      if (!await confirmAction(action + moves.length + ' 个训练日。\n' + warning + dates + tail)) return;
      await request('reschedule', { ...payload, version: preview.version });
      if (afterOnly && !moves.some(move => move.to === day)) this.setData({ shiftOpen: false });
      else if (afterOnly) await this.loadDay(learner);
      else await this.loadRoster();
      notify(`已${word} ` + preview.moves.length + ' 个训练日');
    });
  },

  student() {
    void this.run(async () => {
      if (!await this.trySaveOrDiscard()) return;
      wx.reLaunch({ url: '/pages/today/index' });
    });
  },

  logout() {
    void this.run(async () => {
      if (!await this.trySaveOrDiscard()) return;
      try {
        await request('logout', {});
      } finally {
        wx.removeStorageSync(key());
        this.reset();
      }
    });
  },
});
