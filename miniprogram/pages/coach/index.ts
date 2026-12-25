import { getApiBaseUrl } from '../../utils/config';
import { buildWeekDays, errorText, formatLocalDate, notify, shiftDay } from '../../utils/format';
import type { StudioApp } from '../../utils/navigation';
import { createInitialSetLogs, formatPrescriptionTags, getIsoWeekBounds, startedExerciseRows } from '../../utils/strength-calc';
import type {
  AdHocEntry,
  AdHocSaveResponse,
  AnalyticsResponse,
  BindCode,
  CalendarDay,
  CalendarResponse,
  CoachOverviewResponse,
  DayState,
  ExerciseItem,
  ExerciseUnit,
  FloorProgressResponse,
  GymStaff,
  LoadUnit,
  MobileCoachRosterResponse,
  ReadinessRow,
  ReportRecipient,
  Role,
  SetLogEntry,
  StageSummary,
  StageSummaryCandidate,
  StageSummaryCandidatesResponse,
  TrainingCycle,
  TrainingSynthesisResponse,
  TrainingTeam,
  TrainingTemplate,
  TrendPoint,
  WorkoutProgress,
} from '../../utils/types';

type Learner = MobileCoachRosterResponse['students'][number] & {
  pinned?: boolean;
  lastLine?: string;
};
type Roster = Omit<MobileCoachRosterResponse, 'students'> & { students: Learner[] };
type CoachTab = 'floor' | 'overview' | 'library' | 'manage';
type StudentSubTab = 'execute' | 'plan' | 'report';
type Field = 'weight' | 'reps';
type Position = { exercise: number; set: number; field: Field };
type CandidateView = StageSummaryCandidate & { selected: boolean };

interface DraftItemView extends ExerciseItem {
  loadText: string;
  rpeText: string;
  restText: string;
}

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
          reject(new Error('连接失败，请检查网络或代理设置' + (error.errno ? '（' + error.errno + '）' : '')));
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

function toDraftViews(items: ExerciseItem[]): DraftItemView[] {
  return items.map(item => ({
    ...item,
    loadUnit: item.loadUnit ?? 'kg',
    loadText: item.load == null ? '' : String(item.load),
    rpeText: item.targetRpe == null ? '' : String(item.targetRpe),
    restText: item.restSec == null ? '' : String(item.restSec),
  }));
}

function cleanDraftItems(items: DraftItemView[]): ExerciseItem[] {
  return items.map(item => {
    const loadUnit = item.loadUnit || 'kg';
    const load = loadUnit === '自重' || item.loadText === '' ? null : Number(item.loadText);
    const targetRpe = item.rpeText === '' ? null : Number(item.rpeText);
    const restSec = item.restText === '' ? null : Number(item.restText);
    return {
      ...(item.id ? { id: item.id } : {}),
      name: item.name,
      sets: Math.max(1, Math.min(30, Number(item.sets) || 3)),
      qty: Math.max(1, Math.min(3600, Number(item.qty) || 8)),
      unit: item.unit || '次',
      loadUnit,
      load: load != null && Number.isFinite(load) ? load : null,
      targetRpe: targetRpe != null && Number.isFinite(targetRpe) ? targetRpe : null,
      restSec: restSec != null && Number.isFinite(restSec) ? restSec : null,
      cue: (item.cue || '').trim(),
    };
  });
}

function rangeDatesFor(day: string, range: 'week' | 'month' | 'quarter' | 'year'): { start: string; end: string } {
  const daysMap = { week: 7, month: 30, quarter: 90, year: 365 };
  return { start: shiftDay(day, -(daysMap[range] - 1)), end: day };
}

Page({
  data: {
    identifier: '',
    password: '',
    busy: false,
    error: '',
    pollError: '',
    day: '',
    todayDate: '',
    tab: 'floor' as CoachTab,
    subTab: 'execute' as StudentSubTab,
    isAdmin: false,
    gyms: [] as string[],
    roster: null as Roster | null,
    filteredStudents: [] as Learner[],
    coachFilterIndex: 0,
    coachFilterNames: ['全部教练'] as string[],
    pinnedStudents: [] as Learner[],
    learner: null as Learner | null,
    state: null as DayState | null,
    rows: [] as SetLogEntry[][],
    weightTexts: [] as string[][],
    setTargetsText: [] as string[][],
    itemTags: [] as string[],
    prevLabels: [] as string[],
    startedRows: [] as boolean[],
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
    // Roster: create student & archived
    newStudentOpen: false,
    newStudentName: '',
    newStudentCoachIndex: 0,
    assignCoachNames: [] as string[],
    archivedOpen: false,
    // Student settings drawer
    settingsOpen: false,
    editName: '',
    editGoal: '3',
    editWeight: '',
    editMinor: false,
    substituteOptions: [] as Array<{ id: number; displayName: string; selected: boolean }>,
    // Floor quick features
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
    // Legacy stage summary state (kept for compatibility)
    summaryOpen: false,
    summaryStart: '',
    summaryEnd: '',
    summaryIsMinor: false,
    summaryRecipient: 'student' as ReportRecipient,
    summaryCandidates: [] as CandidateView[],
    summaryExplanation: '',
    summaryNextStep: '',
    summaryResult: null as StageSummary | null,
    // V2.5 Overview tab
    overview: null as CoachOverviewResponse | null,
    churnDays: 7 as 7 | 14 | 30,
    showAllPrs: false,
    // V2.5 Plan / Draft editor sub-tab
    weekDays: [] as Array<ReturnType<typeof buildWeekDays>[number] & { dirty?: boolean }>,
    draftItems: [] as DraftItemView[],
    draftDirty: false,
    copyFromDay: '',
    addMoveOpen: false,
    addMoveSearch: '',
    addMoveMatches: [] as string[],
    saveTplName: '',
    templateNames: [] as string[],
    templatePickIndex: 0,
    cyclesOpen: false,
    cycles: [] as TrainingCycle[],
    newCycleGoal: '',
    newCycleWeeks: '4',
    // V2.5 Visual Trends & Synthesis Report sub-tab
    reportRange: 'month' as 'week' | 'month' | 'quarter' | 'year',
    analytics: null as AnalyticsResponse | null,
    synthesis: null as TrainingSynthesisResponse | null,
    efficiencyPoints: [] as TrendPoint[],
    muscleRows: [] as Array<{ group: string; sets: number; sharePct: number; barPct: number; deltaText: string }>,
    reportRecipient: 'student' as ReportRecipient,
    reportNote: '',
    posterOpen: false,
    // V2.5 Library & Templates & Batch Distribute tab
    templates: [] as TrainingTemplate[],
    teams: [] as TrainingTeam[],
    newExName: '',
    newExMuscles: '',
    newExNotes: '',
    distTemplateIndex: 0,
    distDay: '',
    distTeamName: '',
    distSelectedIds: [] as number[],
    distStudentOptions: [] as Array<{ id: number; name: string; selected: boolean }>,
    // V2.5 Gym Admin Manage tab
    staffList: [] as GymStaff[],
    newStaffOpen: false,
    editingStaffId: 0,
    newStaffName: '',
    newStaffUser: '',
    newStaffPhone: '',
    newStaffPass: '',
    newStaffRole: 'coach' as Role,
    resetPassMap: {} as Record<number, string>,
    reassignStudentIndex: 0,
    reassignCoachIndex: 0,
    reassignStudentNames: [] as string[],
    brandName: '',
    brandSlogan: '',
    brandGoal: '3',
    joinCode: '',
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
    const {
      learner, day, state, busy, dirty, replacing, error,
      adhocOpen, testOpen, summaryOpen, tab, subTab,
    } = this.data;
    if (tab !== 'floor' || subTab !== 'execute' || !learner || !state || busy || dirty ||
      replacing >= 0 || error || state.feedback || adhocOpen || testOpen || summaryOpen) return;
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
    this.setData({
      day: today,
      todayDate: today,
      distDay: today,
      copyFromDay: shiftDay(today, -1),
      summaryEnd: today,
      summaryStart: shiftDay(today, -29),
    });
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
      tab: 'floor', subTab: 'execute', isAdmin: false, gyms: [], roster: null, filteredStudents: [],
      pinnedStudents: [], learner: null, state: null, rows: [], weightTexts: [],
      setTargetsText: [], itemTags: [], prevLabels: [], startedRows: [],
      isMinor: false, readyLevel: '', readinessText: '', painText: '', bindCode: '',
      dirty: false, password: '', pollError: '', replacing: -1, matches: [], search: '',
      highlightsOpen: false, adhocOpen: false, adhocQueue: [], testOpen: false,
      summaryOpen: false, summaryResult: null, settingsOpen: false,
      overview: null, analytics: null, synthesis: null, posterOpen: false,
      draftItems: [], draftDirty: false, staffList: [], templates: [], teams: [],
    });
  },

  field(event: WechatMiniprogram.Input<{ key: string }>) {
    const fieldKey = event.currentTarget.dataset.key;
    const value = event.detail.value;
    this.setData({ [fieldKey]: value });
    if (fieldKey === 'adhocName') this.updateAdhocSuggestions(value);
    if (fieldKey === 'addMoveSearch') this.updateAddMoveMatches(value);
  },

  updateAdhocSuggestions(query: string) {
    const term = query.trim();
    const recent = this.data.state?.recentExerciseNames ?? [];
    const moves = this.data.roster?.moves ?? [];
    const pool = Array.from(new Set([...recent, ...moves]));
    const filtered = term ? pool.filter(name => name.includes(term)).slice(0, 8) : recent.slice(0, 8);
    this.setData({ adhocSuggestions: filtered });
  },

  updateAddMoveMatches(query: string) {
    const term = query.trim();
    const moves = this.data.roster?.moves ?? [];
    const filtered = term ? moves.filter(name => name.includes(term)).slice(0, 16) : moves.slice(0, 16);
    this.setData({ addMoveMatches: filtered });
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

  computeFiltered(students: Learner[], coachFilterIndex: number, coaches: Roster['coaches']): Learner[] {
    if (!coachFilterIndex || !coaches[coachFilterIndex - 1]) return students;
    const coachId = coaches[coachFilterIndex - 1].id;
    return students.filter(s => s.coachUserId === coachId);
  },

  async loadRoster() {
    const raw = await request<MobileCoachRosterResponse>('me?day=' + this.data.day);
    const rank = ['训练中', '待训练', '已完成', '未排课'];
    const baseStudents: Learner[] = raw.students
      .map(item => ({
        ...item,
        lastLine: summarizeLastLine(item),
      }))
      .sort((a, b) => rank.indexOf(a.status) - rank.indexOf(b.status));
    const pinIds = raw.activeGym ? loadPinned(raw.activeGym.id) : [];
    const { roster, pinnedStudents } = this.applyPins({ ...raw, students: baseStudents }, pinIds);
    const coaches = roster.coaches ?? [];
    const coachFilterNames = ['全部教练', ...coaches.map(c => c.displayName)];
    const assignCoachNames = coaches.map(c => c.displayName);
    const filterIdx = this.data.coachFilterIndex < coachFilterNames.length ? this.data.coachFilterIndex : 0;
    const filteredStudents = this.computeFiltered(roster.students, filterIdx, coaches);
    const distStudentOptions = roster.students.map(s => ({
      id: s.id,
      name: s.name,
      selected: this.data.distSelectedIds.includes(s.id),
    }));
    this.setData({
      roster,
      isAdmin: roster.gymRole === 'gym_admin',
      pinnedStudents,
      filteredStudents,
      coachFilterIndex: filterIdx,
      coachFilterNames,
      assignCoachNames,
      reassignStudentNames: roster.students.map(s => `${s.name}（${s.coachName}）`),
      distStudentOptions,
      gyms: roster.memberships.map(member => member.gym.name),
      brandName: roster.activeGym?.name ?? '',
      brandSlogan: roster.activeGym?.slogan ?? '',
      brandGoal: String(roster.activeGym?.defaultWeeklyGoal ?? 3),
      learner: null, state: null, rows: [], weightTexts: [], dirty: false, pollError: '', bindCode: '', replacing: -1,
      adhocOpen: false, testOpen: false, summaryOpen: false, summaryResult: null, settingsOpen: false,
      addMoveMatches: (roster.moves ?? []).slice(0, 16),
    });
  },

  // --- Top-level Coach Tabs ---
  switchTab(event: WechatMiniprogram.Tap<{ tab: CoachTab }>) {
    const next = event.currentTarget.dataset.tab;
    if (next === this.data.tab) return;
    if (this.data.dirty) {
      void this.run(async () => {
        if (!await this.trySaveOrDiscard()) return;
        this.activateTab(next);
      });
      return;
    }
    this.activateTab(next);
  },

  activateTab(tab: CoachTab) {
    this.setData({ tab, error: '' });
    if (tab === 'overview') void this.run(() => this.loadOverview(this.data.churnDays));
    if (tab === 'library') void this.run(() => this.loadResources());
    if (tab === 'manage' && this.data.isAdmin) void this.run(() => this.loadStaff());
  },

  // --- Overview Tab ---
  async loadOverview(days?: 7 | 14 | 30) {
    const targetDays = days ?? this.data.churnDays;
    const overview = await request<CoachOverviewResponse>(
      `overview?day=${this.data.todayDate || this.data.day}&churnDays=${targetDays}`,
    );
    this.setData({ overview, churnDays: targetDays, showAllPrs: false });
  },

  toggleShowAllPrs() {
    this.setData({ showAllPrs: !this.data.showAllPrs });
  },

  pickChurnDays(event: WechatMiniprogram.Tap<{ days: number }>) {
    const days = Number(event.currentTarget.dataset.days) as 7 | 14 | 30;
    void this.run(() => this.loadOverview(days));
  },

  jumpStudentFromOverview(event: WechatMiniprogram.Tap<{ id: number; day?: string }>) {
    const id = Number(event.currentTarget.dataset.id);
    const targetDay = event.currentTarget.dataset.day || this.data.todayDate || this.data.day;
    const found = this.data.roster?.students.find(s => s.id === id);
    if (!found) return;
    this.setData({ tab: 'floor', subTab: 'execute', day: targetDay });
    void this.run(() => this.loadDay(found));
  },

  // --- Roster Helpers ---
  filterCoach(event: WechatMiniprogram.Input) {
    const idx = Number(event.detail.value);
    const roster = this.data.roster;
    if (!roster) return;
    this.setData({
      coachFilterIndex: idx,
      filteredStudents: this.computeFiltered(roster.students, idx, roster.coaches ?? []),
    });
  },

  toggleNewStudent() {
    this.setData({ newStudentOpen: !this.data.newStudentOpen });
  },

  pickNewStudentCoach(event: WechatMiniprogram.Input) {
    this.setData({ newStudentCoachIndex: Number(event.detail.value) });
  },

  createStudent() {
    const name = this.data.newStudentName.trim();
    if (!name) return notify('请填写学员姓名');
    void this.run(async () => {
      const coaches = this.data.roster?.coaches ?? [];
      const coachUserId = this.data.isAdmin && coaches[this.data.newStudentCoachIndex]
        ? coaches[this.data.newStudentCoachIndex].id
        : undefined;
      await request<{ id: number }>('students', { name, coachUserId });
      this.setData({ newStudentName: '', newStudentOpen: false });
      await this.loadRoster();
      notify('学员档案已建立');
    });
  },

  toggleArchived() {
    this.setData({ archivedOpen: !this.data.archivedOpen });
  },

  restoreArchived(event: WechatMiniprogram.Tap<{ id: number; name: string }>) {
    const id = Number(event.currentTarget.dataset.id);
    const name = event.currentTarget.dataset.name;
    void this.run(async () => {
      await request('student/archive', { student: id, archived: false });
      await this.loadRoster();
      notify(`已恢复「${name}」`);
    });
  },

  togglePin(event: WechatMiniprogram.Tap<{ id: number }>) {
    const { roster } = this.data;
    if (!roster) return;
    const id = Number(event.currentTarget.dataset.id);
    const current = this.data.pinnedStudents.map(s => s.id);
    if (current.includes(id)) {
      const next = current.filter(item => item !== id);
      const updated = this.applyPins(roster, next);
      this.setData({
        ...updated,
        filteredStudents: this.computeFiltered(updated.roster.students, this.data.coachFilterIndex, updated.roster.coaches ?? []),
      });
      return;
    }
    if (current.length >= 3) {
      notify('本节在练最多固定 3 位学员');
      return;
    }
    const updated = this.applyPins(roster, [...current, id]);
    this.setData({
      ...updated,
      filteredStudents: this.computeFiltered(updated.roster.students, this.data.coachFilterIndex, updated.roster.coaches ?? []),
    });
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
        if (this.data.learner) await this.loadDay(this.data.learner);
        else await this.loadRoster();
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
        if (this.data.learner) await this.loadDay(this.data.learner);
        else await this.loadRoster();
      } catch (error) {
        this.setData({ day: previous });
        throw error;
      }
    });
  },

  async loadDay(learner: Learner) {
    const state = await request<DayState>('day?student=' + learner.id + '&day=' + this.data.day);
    this.showDay(learner, state);
    if (this.data.subTab === 'plan') {
      await this.loadWeekCalendar(learner.id, this.data.day);
    } else if (this.data.subTab === 'report') {
      await this.loadTrendsAndReport(learner.id, this.data.reportRange);
    }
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
    const subIds = new Set((learner.substituteCoaches ?? []).map(c => c.id));
    const substituteOptions = (this.data.roster?.coaches ?? [])
      .filter(c => c.id !== learner.coachUserId)
      .map(c => ({ id: c.id, displayName: c.displayName, selected: subIds.has(c.id) }));
    const editableItems = state.draft?.items ?? state.plan?.items ?? [];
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
      isMinor: Boolean(state.studentProfile?.isMinor ?? learner.isMinor),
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
      editName: learner.name,
      editGoal: String(learner.weeklyGoal ?? 3),
      editWeight: state.studentBodyWeightKg == null ? '' : String(state.studentBodyWeightKg),
      editMinor: Boolean(state.studentProfile?.isMinor ?? learner.isMinor),
      substituteOptions,
      draftItems: toDraftViews(editableItems),
      draftDirty: false,
    });
  },

  select(event: WechatMiniprogram.Tap<{ index: number; id?: number }>) {
    const id = event.currentTarget.dataset.id;
    const learner = id
      ? this.data.roster?.students.find(s => s.id === Number(id))
      : this.data.filteredStudents[event.currentTarget.dataset.index] ?? this.data.roster?.students[event.currentTarget.dataset.index];
    if (learner) {
      this.setData({
        subTab: 'execute',
        bindCode: '', adhocOpen: false, testOpen: false, summaryOpen: false, summaryResult: null,
        settingsOpen: false, posterOpen: false,
      });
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
      this.setData({
        bindCode: '', adhocOpen: false, adhocQueue: [], testOpen: false,
        summaryOpen: false, summaryResult: null, settingsOpen: false, posterOpen: false,
      });
      await this.loadDay(target);
    });
  },

  switchSubTab(event: WechatMiniprogram.Tap<{ sub: StudentSubTab }>) {
    const next = event.currentTarget.dataset.sub;
    const learner = this.data.learner;
    if (!learner || next === this.data.subTab) return;
    this.setData({ subTab: next, error: '' });
    if (next === 'plan') {
      void this.run(async () => {
        await Promise.all([
          this.loadWeekCalendar(learner.id, this.data.day),
          this.loadResources(),
        ]);
      });
    } else if (next === 'report') {
      void this.run(() => this.loadTrendsAndReport(learner.id, this.data.reportRange));
    }
  },

  reload() {
    void this.run(async () => {
      if (this.data.dirty && !await confirmAction('放弃本机未同步的修改，读取最新记录？')) return;
      if (this.data.tab === 'overview') await this.loadOverview(this.data.churnDays);
      else if (this.data.tab === 'library') await this.loadResources();
      else if (this.data.tab === 'manage' && this.data.isAdmin) await this.loadStaff();
      else if (this.data.learner) await this.loadDay(this.data.learner);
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

  // Non-blocking back to roster
  back() {
    const proceed = async () => {
      if (this.data.dirty && !await this.trySaveOrDiscard()) return;
      this.setData({
        learner: null, state: null, rows: [], weightTexts: [], dirty: false,
        settingsOpen: false, adhocOpen: false, testOpen: false, summaryOpen: false, posterOpen: false,
      });
      if (!this.data.busy) void this.run(() => this.loadRoster());
    };
    void proceed();
  },

  toggleHighlights() {
    this.setData({ highlightsOpen: !this.data.highlightsOpen });
  },

  // --- Student Quick Settings Drawer ---
  toggleSettings() {
    this.setData({ settingsOpen: !this.data.settingsOpen, adhocOpen: false, testOpen: false, shiftOpen: false });
  },

  toggleEditMinor() {
    this.setData({ editMinor: !this.data.editMinor });
  },

  toggleSubstitute(event: WechatMiniprogram.Tap<{ id: number }>) {
    const id = Number(event.currentTarget.dataset.id);
    this.setData({
      substituteOptions: this.data.substituteOptions.map(opt =>
        opt.id === id ? { ...opt, selected: !opt.selected } : opt,
      ),
    });
  },

  saveStudentSettings() {
    const learner = this.data.learner;
    if (!learner) return;
    const name = this.data.editName.trim();
    const weeklyGoal = Number(this.data.editGoal);
    if (!name) return notify('请填写学员姓名');
    if (!Number.isInteger(weeklyGoal) || weeklyGoal < 1 || weeklyGoal > 7) return notify('周目标须为 1–7');
    const rawWeight = this.data.editWeight.trim();
    const weightKg = rawWeight ? Number(rawWeight) : null;
    if (rawWeight && (!Number.isFinite(weightKg) || (weightKg as number) < 20 || (weightKg as number) > 250)) {
      return notify('体重须在 20–250 kg');
    }
    void this.run(async () => {
      await request('student/update', {
        student: learner.id,
        name,
        weeklyGoal,
        profileRev: learner.profileRev,
      });
      await request('profile', {
        student: learner.id,
        weeklyGoal,
        profile: {
          weightKg,
          isMinor: this.data.editMinor,
          reportRecipient: this.data.editMinor ? 'guardian' : '',
        },
      });
      if (!learner.isSubstitute && this.data.substituteOptions.length) {
        const coachUserIds = this.data.substituteOptions.filter(o => o.selected).map(o => o.id);
        await request('student/coaches', { student: learner.id, coachUserIds });
      }
      await this.loadRoster();
      const updated = this.data.roster?.students.find(s => s.id === learner.id);
      if (updated) await this.loadDay(updated);
      this.setData({ settingsOpen: false });
      notify('学员档案已更新');
    });
  },

  unbindLearner() {
    const learner = this.data.learner;
    if (!learner) return;
    void this.run(async () => {
      if (!await confirmAction(`确认解除「${learner.name}」的小程序绑定？`)) return;
      await request('student/unbind', { student: learner.id });
      await this.loadRoster();
      const updated = this.data.roster?.students.find(s => s.id === learner.id);
      if (updated) await this.loadDay(updated);
      notify('已解除绑定');
    });
  },

  archiveLearner() {
    const learner = this.data.learner;
    if (!learner) return;
    void this.run(async () => {
      if (!await confirmAction(`确认归档「${learner.name}」？归档后历史记录保留，可随时恢复。`)) return;
      await request('student/archive', { student: learner.id, archived: true });
      await this.loadRoster();
      notify('已归档学员');
    });
  },

  // --- V2.5 Daily Plan / Draft Editor ---
  async loadWeekCalendar(studentId: number, day: string) {
    const weekStart = getIsoWeekBounds(day).weekStart;
    const cal = await request<CalendarResponse>(`calendar?student=${studentId}&day=${weekStart}`);
    const byDay = new Map<string, CalendarDay>(cal.days.map(d => [d.day, d]));
    const weekDays = buildWeekDays(day, cal.days).map(entry => ({
      ...entry,
      dirty: Boolean(byDay.get(entry.day)?.dirty),
    }));
    this.setData({ weekDays });
  },

  pickPlanDay(event: WechatMiniprogram.Tap<{ date?: string; offset?: number }>) {
    const learner = this.data.learner;
    if (!learner) return;
    const { date, offset } = event.currentTarget.dataset;
    const next = date || (offset ? shiftDay(this.data.day, Number(offset)) : this.data.todayDate);
    void this.run(async () => {
      this.setData({ day: next });
      await this.loadDay(learner);
    });
  },

  toggleAddMove() {
    const open = !this.data.addMoveOpen;
    this.setData({
      addMoveOpen: open,
      addMoveSearch: '',
      addMoveMatches: (this.data.roster?.moves ?? []).slice(0, 16),
    });
  },

  addMoveToDraft(event: WechatMiniprogram.Tap<{ name: string }>) {
    const name = event.currentTarget.dataset.name;
    const nextItem: DraftItemView = {
      name,
      sets: 3,
      qty: 10,
      unit: '次',
      loadUnit: 'kg',
      load: null,
      targetRpe: 8,
      restSec: 90,
      cue: '',
      loadText: '',
      rpeText: '8',
      restText: '90',
    };
    this.setData({
      draftItems: [...this.data.draftItems, nextItem],
      draftDirty: true,
      addMoveOpen: false,
    });
  },

  editDraftNum(event: WechatMiniprogram.Tap<{ index: number; key: 'sets' | 'qty'; delta: number }>) {
    const { index, key: fieldKey, delta } = event.currentTarget.dataset;
    const idx = Number(index);
    const items = this.data.draftItems.map((item, i) => {
      if (i !== idx) return item;
      const limit = fieldKey === 'sets' ? 30 : 3600;
      const nextVal = Math.max(1, Math.min(limit, (Number(item[fieldKey]) || 1) + Number(delta)));
      return { ...item, [fieldKey]: nextVal };
    });
    this.setData({ draftItems: items, draftDirty: true });
  },

  editDraftField(event: WechatMiniprogram.Input<{ index: number; key: 'loadText' | 'rpeText' | 'restText' | 'cue' | 'qty' }>) {
    const { index, key: fieldKey } = event.currentTarget.dataset;
    const idx = Number(index);
    const raw = event.detail.value;
    const items = this.data.draftItems.map((item, i) => {
      if (i !== idx) return item;
      if (fieldKey === 'qty') return { ...item, qty: Math.max(1, Number(raw) || 1) };
      return { ...item, [fieldKey]: raw };
    });
    this.setData({ draftItems: items, draftDirty: true });
  },

  toggleDraftUnit(event: WechatMiniprogram.Tap<{ index: number }>) {
    const idx = Number(event.currentTarget.dataset.index);
    const items = this.data.draftItems.map((item, i) =>
      i === idx ? { ...item, unit: (item.unit === '次' ? '秒' : '次') as ExerciseUnit } : item,
    );
    this.setData({ draftItems: items, draftDirty: true });
  },

  cycleDraftLoadUnit(event: WechatMiniprogram.Tap<{ index: number }>) {
    const idx = Number(event.currentTarget.dataset.index);
    const order: LoadUnit[] = ['kg', '自重', 'lb', '%1RM'];
    const items = this.data.draftItems.map((item, i) => {
      if (i !== idx) return item;
      const next = order[(order.indexOf(item.loadUnit || 'kg') + 1) % order.length];
      return { ...item, loadUnit: next, loadText: next === '自重' ? '' : item.loadText };
    });
    this.setData({ draftItems: items, draftDirty: true });
  },

  moveDraftItem(event: WechatMiniprogram.Tap<{ index: number; delta: number }>) {
    const idx = Number(event.currentTarget.dataset.index);
    const target = idx + Number(event.currentTarget.dataset.delta);
    const list = [...this.data.draftItems];
    if (target < 0 || target >= list.length) return;
    [list[idx], list[target]] = [list[target], list[idx]];
    this.setData({ draftItems: list, draftDirty: true });
  },

  removeDraftItem(event: WechatMiniprogram.Tap<{ index: number }>) {
    const idx = Number(event.currentTarget.dataset.index);
    this.setData({
      draftItems: this.data.draftItems.filter((_, i) => i !== idx),
      draftDirty: true,
    });
  },

  saveDraft(event: WechatMiniprogram.Tap<{ publish?: string }>) {
    const publishNow = event.currentTarget.dataset.publish === '1';
    const { learner, day, state, draftItems } = this.data;
    if (!learner || !state) return;
    if (!draftItems.length) return notify('请先添加至少一个动作');
    void this.run(async () => {
      const items = cleanDraftItems(draftItems);
      const saved = await request<{ rev: number }>('draft', {
        student: learner.id,
        day,
        rev: state.draft?.rev ?? 0,
        items,
      });
      if (publishNow) {
        await request('publish', { student: learner.id, day, rev: saved.rev });
      }
      await this.loadDay(learner);
      notify(publishNow ? '计划已发布' : '草稿已保存');
    });
  },

  clearDraft() {
    const { learner, day, state } = this.data;
    if (!learner || !state?.draft) return;
    void this.run(async () => {
      if (!await confirmAction('清空当日未发布草稿？')) return;
      await request('draft/delete', { student: learner.id, day, rev: state.draft!.rev });
      await this.loadDay(learner);
      notify('草稿已清空');
    });
  },

  pickCopyDay(event: WechatMiniprogram.Input) {
    this.setData({ copyFromDay: event.detail.value });
  },

  copyHistoryDay() {
    const { learner, day, copyFromDay, state } = this.data;
    if (!learner || !copyFromDay) return;
    void this.run(async () => {
      await request('draft/copy', {
        student: learner.id,
        sourceDay: copyFromDay,
        targetDay: day,
        rev: state?.draft?.rev ?? 0,
      });
      await this.loadDay(learner);
      notify('已复制历史课表到草稿');
    });
  },

  pickTemplateToImport(event: WechatMiniprogram.Input) {
    const idx = Number(event.detail.value);
    const tpl = this.data.templates[idx];
    const { learner, day, state } = this.data;
    if (!tpl || !learner) return;
    this.setData({ templatePickIndex: idx });
    void this.run(async () => {
      await request('draft/import-template', {
        student: learner.id,
        day,
        templateId: tpl.id,
        rev: state?.draft?.rev ?? 0,
      });
      await this.loadDay(learner);
      notify(`已导入模板「${tpl.name}」`);
    });
  },

  saveAsTemplate() {
    const { learner, day, state, saveTplName } = this.data;
    const name = saveTplName.trim();
    if (!learner || !name) return notify('请先填写模板名称');
    if (!state?.draft) return notify('请先保存当日草稿，再存为模板');
    void this.run(async () => {
      await request('templates/create', { name, student: learner.id, day });
      this.setData({ saveTplName: '' });
      await this.loadResources();
      notify('已保存为本馆模板');
    });
  },

  // --- Quick Multi-Week Cycles ---
  toggleCycles() {
    const next = !this.data.cyclesOpen;
    this.setData({ cyclesOpen: next });
    if (next && this.data.learner) {
      void this.run(async () => {
        const res = await request<{ cycles: TrainingCycle[] }>(`cycle/list?student=${this.data.learner!.id}`);
        this.setData({ cycles: res.cycles });
      });
    }
  },

  createQuickCycle() {
    const learner = this.data.learner;
    const goal = this.data.newCycleGoal.trim();
    const weeks = Number(this.data.newCycleWeeks);
    if (!learner || !goal) return notify('请填写周期目标');
    if (!Number.isInteger(weeks) || weeks < 1 || weeks > 12) return notify('周数须为 1–12');
    void this.run(async () => {
      await request('cycle/create', {
        student: learner.id,
        goal,
        start: getIsoWeekBounds(this.data.day).weekStart,
        weeks,
      });
      const res = await request<{ cycles: TrainingCycle[] }>(`cycle/list?student=${learner.id}`);
      this.setData({ cycles: res.cycles, newCycleGoal: '' });
      notify('训练周期已建立');
    });
  },

  // --- V2.5 Visual Trends & Synthesis Report ---
  async loadTrendsAndReport(studentId: number, range: 'week' | 'month' | 'quarter' | 'year') {
    const refDay = this.data.todayDate || this.data.day;
    const { start, end } = rangeDatesFor(refDay, range);
    const [analytics, synthesis] = await Promise.all([
      request<AnalyticsResponse>(`analytics?student=${studentId}&range=${range}&day=${refDay}`),
      request<TrainingSynthesisResponse>(`synthesis?student=${studentId}&start=${start}&end=${end}`),
    ]);
    const efficiencyPoints: TrendPoint[] = (analytics.loadSeries ?? [])
      .filter(pt => pt.efficiency != null)
      .map(pt => ({ day: pt.day, value: pt.efficiency as number }));
    const maxSets = Math.max(1, ...synthesis.muscleBalance.groups.map(g => Math.max(g.sets, g.prevSets)));
    const muscleRows = synthesis.muscleBalance.groups
      .filter(g => g.sets > 0 || g.prevSets > 0)
      .map(g => ({
        group: g.group,
        sets: g.sets,
        sharePct: g.sharePct,
        barPct: Math.round((g.sets / maxSets) * 100),
        deltaText: g.setsDelta === 0 ? '持平' : `${g.setsDelta > 0 ? '+' : ''}${g.setsDelta} 组`,
      }));
    this.setData({
      reportRange: range,
      analytics,
      synthesis,
      efficiencyPoints,
      muscleRows,
      reportRecipient: synthesis.student.defaultRecipient,
    });
  },

  pickReportRange(event: WechatMiniprogram.Tap<{ range: 'week' | 'month' | 'quarter' | 'year' }>) {
    const learner = this.data.learner;
    if (!learner) return;
    const range = event.currentTarget.dataset.range;
    this.setData({ posterOpen: false });
    void this.run(() => this.loadTrendsAndReport(learner.id, range));
  },

  pickReportRecipient(event: WechatMiniprogram.Tap<{ recipient: ReportRecipient }>) {
    this.setData({ reportRecipient: event.currentTarget.dataset.recipient });
  },

  togglePoster() {
    this.setData({ posterOpen: !this.data.posterOpen });
  },

  // --- V2.5 Library, Templates & Batch Distribute Tab ---
  async loadResources() {
    const res = await request<{ teams: TrainingTeam[]; templates: TrainingTemplate[] }>('resources');
    this.setData({
      teams: res.teams ?? [],
      templates: res.templates ?? [],
      templateNames: (res.templates ?? []).map(t => t.name),
    });
  },

  createCustomExercise() {
    const name = this.data.newExName.trim();
    if (!name) return notify('请填写动作名称');
    const muscles = this.data.newExMuscles
      .split(/[、,，\s]+/)
      .map(s => s.trim())
      .filter(Boolean);
    void this.run(async () => {
      await request('exercises', {
        name,
        muscles,
        notes: this.data.newExNotes.trim(),
      });
      this.setData({ newExName: '', newExMuscles: '', newExNotes: '' });
      await this.loadRoster();
      notify('自定义动作已入库');
    });
  },

  deleteCustomExercise(event: WechatMiniprogram.Tap<{ id: string; name: string }>) {
    const { id, name } = event.currentTarget.dataset;
    void this.run(async () => {
      if (!await confirmAction(`删除自定义动作「${name}」？`)) return;
      await request('exercises/delete', { id });
      await this.loadRoster();
      notify('已删除动作');
    });
  },

  deleteTemplate(event: WechatMiniprogram.Tap<{ id: string; name: string }>) {
    const { id, name } = event.currentTarget.dataset;
    void this.run(async () => {
      if (!await confirmAction(`删除训练模板「${name}」？`)) return;
      await request('templates/delete', { id });
      await this.loadResources();
      notify('已删除模板');
    });
  },

  pickDistTemplate(event: WechatMiniprogram.Input) {
    this.setData({ distTemplateIndex: Number(event.detail.value) });
  },

  pickDistDay(event: WechatMiniprogram.Input) {
    this.setData({ distDay: event.detail.value });
  },

  toggleDistStudent(event: WechatMiniprogram.Tap<{ id: number }>) {
    const id = Number(event.currentTarget.dataset.id);
    const exists = this.data.distSelectedIds.includes(id);
    const nextIds = exists
      ? this.data.distSelectedIds.filter(item => item !== id)
      : [...this.data.distSelectedIds, id];
    this.setData({
      distSelectedIds: nextIds,
      distStudentOptions: this.data.distStudentOptions.map(s => ({ ...s, selected: nextIds.includes(s.id) })),
    });
  },

  batchDistribute() {
    const tpl = this.data.templates[this.data.distTemplateIndex];
    const members = this.data.distSelectedIds;
    if (!tpl) return notify('请先保存至少一个训练模板');
    if (!members.length) return notify('请勾选至少一位学员');
    void this.run(async () => {
      const teamName = this.data.distTeamName.trim() || `快捷发课 ${this.data.distDay}`;
      const team = await request<{ id: string }>('teams/create', { name: teamName, members });
      const res = await request<{ published: number[]; skipped: number[] }>('distribute', {
        team: team.id,
        template: tpl.id,
        day: this.data.distDay,
      });
      await this.loadResources();
      notify(`已发布 ${res.published.length} 人（跳过 ${res.skipped.length} 人）`);
    });
  },

  // --- V2.5 Gym Admin Manage Tab ---
  async loadStaff() {
    const res = await request<{ staff: GymStaff[] }>('gym/staff');
    this.setData({ staffList: res.staff });
  },

  toggleNewStaff() {
    this.setData({ newStaffOpen: !this.data.newStaffOpen });
  },

  toggleEditStaff(event: WechatMiniprogram.Tap<{ id: number }>) {
    const id = Number(event.currentTarget.dataset.id);
    this.setData({ editingStaffId: this.data.editingStaffId === id ? 0 : id });
  },

  pickNewStaffRole(event: WechatMiniprogram.Tap<{ role: Role }>) {
    this.setData({ newStaffRole: event.currentTarget.dataset.role });
  },

  createStaffAccount() {
    const displayName = this.data.newStaffName.trim();
    const username = this.data.newStaffUser.trim();
    const password = this.data.newStaffPass;
    const phone = this.data.newStaffPhone.trim();
    if (!displayName || !username || !password) return notify('请填写姓名、账号与初始密码');
    const roleLabel = this.data.newStaffRole === 'gym_admin' ? '馆长' : '教练';
    void this.run(async () => {
      await request('gym/staff/create', {
        displayName,
        username,
        phone,
        password,
        role: this.data.newStaffRole,
      });
      this.setData({
        newStaffOpen: false,
        newStaffName: '',
        newStaffUser: '',
        newStaffPhone: '',
        newStaffPass: '',
      });
      await Promise.all([this.loadStaff(), this.loadRoster()]);
      notify(`${roleLabel}账号已创建`);
    });
  },

  toggleStaffStatus(event: WechatMiniprogram.Tap<{ id: number; name: string; disabled: boolean }>) {
    const { id, name, disabled } = event.currentTarget.dataset;
    const nextDisabled = !disabled;
    void this.run(async () => {
      if (nextDisabled && !await confirmAction(`确认停用「${name}」的本馆权限？`)) return;
      await request('gym/staff/status', { userId: Number(id), disabled: nextDisabled });
      await Promise.all([this.loadStaff(), this.loadRoster()]);
      notify(nextDisabled ? '已停用' : '已启用');
    });
  },

  inputStaffPass(event: WechatMiniprogram.Input<{ id: number }>) {
    const id = Number(event.currentTarget.dataset.id);
    this.setData({ resetPassMap: { ...this.data.resetPassMap, [id]: event.detail.value } });
  },

  resetStaffPass(event: WechatMiniprogram.Tap<{ id: number; name: string }>) {
    const id = Number(event.currentTarget.dataset.id);
    const newPassword = this.data.resetPassMap[id] || '';
    if (!newPassword.trim()) return notify('请先输入新密码');
    void this.run(async () => {
      await request('gym/staff/reset-password', { userId: id, newPassword });
      const next = { ...this.data.resetPassMap };
      delete next[id];
      this.setData({ resetPassMap: next });
      notify(`已重置「${event.currentTarget.dataset.name}」密码`);
    });
  },

  pickReassignStudent(event: WechatMiniprogram.Input) {
    this.setData({ reassignStudentIndex: Number(event.detail.value) });
  },

  pickReassignCoach(event: WechatMiniprogram.Input) {
    this.setData({ reassignCoachIndex: Number(event.detail.value) });
  },

  reassignStudent() {
    const student = this.data.roster?.students[this.data.reassignStudentIndex];
    const coach = this.data.roster?.coaches?.[this.data.reassignCoachIndex];
    if (!student || !coach) return;
    void this.run(async () => {
      await request('gym/students/reassign', { studentId: student.id, coachUserId: coach.id });
      await this.loadRoster();
      notify(`已将「${student.name}」分配给 ${coach.displayName}`);
    });
  },

  saveGymBrand() {
    const name = this.data.brandName.trim();
    const goal = Number(this.data.brandGoal);
    if (!name) return notify('请填写场馆名称');
    if (!Number.isInteger(goal) || goal < 1 || goal > 7) return notify('默认周目标须为 1–7');
    void this.run(async () => {
      await request('gym/settings', {
        name,
        slogan: this.data.brandSlogan.trim(),
        defaultWeeklyGoal: goal,
      });
      await this.loadRoster();
      notify('场馆设置已保存');
    });
  },

  issueJoinCode() {
    void this.run(async () => {
      const res = await request<BindCode>('gym-join-code', {});
      this.setData({ joinCode: res.code });
      notify('公开入馆码已生成');
    });
  },

  copyJoinCode() {
    if (!this.data.joinCode) return;
    wx.setClipboardData?.({
      data: this.data.joinCode,
      success: () => notify('已复制 6 位入馆码'),
    });
  },

  // --- V2.4 Ad-hoc floor recording & append ---
  toggleAdhoc() {
    const next = !this.data.adhocOpen;
    this.setData({
      adhocOpen: next,
      testOpen: false,
      summaryOpen: false,
      settingsOpen: false,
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

  // --- Conditioned Assessments ---
  toggleTest() {
    this.setData({ testOpen: !this.data.testOpen, adhocOpen: false, summaryOpen: false, settingsOpen: false });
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

  // --- Stage Summary (preserved for API/test compatibility) ---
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
        ? `该学员为未成年人，确认仅生成发给「${targetLabel}」的摘要？（不会自动外发）`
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
      notify('阶段摘要已保存');
    });
  },

  copySummary() {
    const text = this.data.summaryResult?.summaryText;
    if (!text) return;
    wx.setClipboardData?.({
      data: text,
      success: () => notify('已复制，可发送微信'),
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
      notify('已记录状态');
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
    this.setData({ shiftOpen: !this.data.shiftOpen, settingsOpen: false });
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

  // Non-blocking role switch & logout
  student() {
    const go = async () => {
      if (this.data.dirty && !await this.trySaveOrDiscard()) return;
      wx.reLaunch({ url: '/pages/login/index?choose=1' });
    };
    void go();
  },

  logout() {
    const exit = async () => {
      if (this.data.dirty && !await this.trySaveOrDiscard()) return;
      try {
        await request('logout', {});
      } catch {
        // Always allow local sign-out even if network drops
      } finally {
        wx.removeStorageSync(key());
        this.reset();
      }
    };
    void exit();
  },
});
