import { buildWeekDays, errorText, formatLocalDate, notify, shiftDay } from '../../utils/format';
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
  ExerciseUnit,
  FloorProgressResponse,
  GymStaff,
  LoadUnit,
  MobileCoachRosterResponse,
  ReportRecipient,
  SetLogEntry,
  TrainingCycle,
  TrainingSynthesisResponse,
  TrainingTeam,
  TrainingTemplate,
  WorkoutProgress,
} from '../../utils/types';
import {
  clearCoachToken,
  coachRequest,
  coachToken,
  confirmAction,
  loadPinned,
  saveCoachToken,
  savePinned,
  vibrateLight,
} from './api';
import {
  adjustDraftSets,
  buildEditorialReport,
  buildWeightTexts,
  cleanDraftItems,
  describeSetTarget,
  formatOverviewPrs,
  rangeDatesFor,
  shiftOptionsFor,
  summarizeLastLine,
  toDraftViews,
} from './helpers';
import type {
  CoachTab,
  DraftItemView,
  EditorialReportView,
  Learner,
  OverviewPrView,
  Position,
  ReportRange,
  Roster,
  StudentSubTab,
} from './helpers';

type StaffRowView = GymStaff & { canManage: boolean };

interface OverviewAlertView {
  id: number;
  name: string;
  day: string;
  label: string;
}

const TAB_ORDER: CoachTab[] = ['floor', 'overview', 'library', 'manage'];
const SUB_TAB_ORDER: StudentSubTab[] = ['execute', 'plan', 'report'];
const RANGE_ORDER: ReportRange[] = ['week', 'biweek', 'month', 'custom'];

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
    tabIndex: 0,
    subTab: 'execute' as StudentSubTab,
    subTabIndex: 0,
    isAdmin: false,
    isSuperadmin: false,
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
    // Roster drawers
    newStudentOpen: false,
    newStudentName: '',
    newStudentCoachIndex: 0,
    assignCoachNames: [] as string[],
    archivedOpen: false,
    // Student quick settings
    settingsOpen: false,
    editName: '',
    editGoal: '3',
    editWeight: '',
    editMinor: false,
    substituteOptions: [] as Array<{ id: number; displayName: string; selected: boolean }>,
    // Floor quick actions
    highlightsOpen: false,
    highlightsDayLabel: '',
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
    // Overview tab
    overview: null as CoachOverviewResponse | null,
    overviewPrs: [] as OverviewPrView[],
    churnAlertViews: [] as OverviewAlertView[],
    highRpeAlertViews: [] as OverviewAlertView[],
    painAlertViews: [] as OverviewAlertView[],
    churnDays: 7 as 7 | 14 | 30,
    showAllPrs: false,
    // Plan / Draft editor sub-tab
    weekDays: [] as Array<ReturnType<typeof buildWeekDays>[number] & { dirty?: boolean }>,
    draftItems: [] as DraftItemView[],
    draftDirty: false,
    copyFromDay: '',
    addMoveOpen: false,
    addMoveSearch: '',
    addMoveMatches: [] as string[],
    addMoveCanCreate: false,
    saveTplName: '',
    templateNames: [] as string[],
    templatePickIndex: 0,
    cyclesOpen: false,
    cycles: [] as TrainingCycle[],
    newCycleGoal: '',
    newCycleWeeks: '4',
    // Trends & Editorial Report sub-tab
    reportRange: 'month' as ReportRange,
    reportRangeIndex: 2,
    reportCustomStart: '',
    reportCustomEnd: '',
    analytics: null as AnalyticsResponse | null,
    synthesis: null as TrainingSynthesisResponse | null,
    editorial: null as EditorialReportView | null,
    reportPeriodLabel: '',
    reportRecipient: 'student' as ReportRecipient,
    reportNote: '',
    includeMuscles: false,
    posterOpen: false,
    internalTrendsOpen: false,
    // Library, Templates & Ephemeral Batch Distribute tab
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
    // Gym Admin Manage tab (strictly coach-only for gym_admin)
    staffList: [] as StaffRowView[],
    newStaffOpen: false,
    attachStaffOpen: false,
    attachIdentifier: '',
    editingStaffId: 0,
    newStaffName: '',
    newStaffUser: '',
    newStaffPhone: '',
    newStaffPass: '',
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
      adhocOpen, testOpen, settingsOpen, tab, subTab,
    } = this.data;
    if (tab !== 'floor' || subTab !== 'execute' || !learner || !state || busy || dirty ||
      replacing >= 0 || error || state.feedback || adhocOpen || testOpen || settingsOpen) return;
    try {
      const latest = await coachRequest<DayState>('day?student=' + learner.id + '&day=' + day);
      if (this.data.state !== state || this.data.learner !== learner || this.data.day !== day ||
          this.data.busy || this.data.dirty || this.data.replacing >= 0) return;
      if (this.data.pollError) this.setData({ pollError: '' });
      if (latest.plan?.id === state.plan?.id && latest.workout?.rev === state.workout?.rev &&
          !latest.feedback) return;
      this.showDay(learner, latest);
    } catch (err) {
      if (this.data.state !== state || this.data.busy) return;
      if (!coachToken()) this.reset();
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
      reportCustomStart: shiftDay(today, -29),
      reportCustomEnd: today,
    });
    if (coachToken()) void this.run(() => this.loadRoster());
  },

  async run(action: () => Promise<void>) {
    if (this.data.busy) return;
    this.setData({ busy: true, error: '' });
    try {
      await action();
    } catch (error) {
      if (!coachToken()) this.reset();
      this.setData({ error: errorText(error) });
      wx.pageScrollTo?.({ scrollTop: 0, duration: 150 });
    } finally {
      this.setData({ busy: false });
    }
  },

  reset() {
    this.setData({
      tab: 'floor', tabIndex: 0, subTab: 'execute', subTabIndex: 0,
      isAdmin: false, isSuperadmin: false, gyms: [], roster: null, filteredStudents: [],
      pinnedStudents: [], learner: null, state: null, rows: [], weightTexts: [],
      setTargetsText: [], itemTags: [], prevLabels: [], startedRows: [],
      isMinor: false, painText: '', bindCode: '',
      dirty: false, password: '', pollError: '', replacing: -1, matches: [], search: '',
      highlightsOpen: false, adhocOpen: false, adhocQueue: [], testOpen: false, settingsOpen: false,
      overview: null, overviewPrs: [], churnAlertViews: [], highRpeAlertViews: [], painAlertViews: [],
      analytics: null, synthesis: null, editorial: null, reportNote: '', includeMuscles: false, posterOpen: false,
      draftItems: [], draftDirty: false, staffList: [], templates: [], teams: [],
      newStaffOpen: false, attachStaffOpen: false, attachIdentifier: '',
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
    const exact = Boolean(term && moves.some(name => name.trim() === term));
    this.setData({ addMoveMatches: filtered, addMoveCanCreate: Boolean(term && !exact) });
  },

  login() {
    void this.run(async () => {
      const { identifier, password } = this.data;
      this.setData({ password: '' });
      if (!identifier.trim() || !password) throw new Error('请填写教练账号和密码');
      const result = await coachRequest<{ token: string }>('login', { identifier: identifier.trim(), password });
      saveCoachToken(result.token);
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
    const raw = await coachRequest<MobileCoachRosterResponse>('me?day=' + this.data.day);
    const rank = ['训练中', '待训练', '已完成', '未排课'];
    const baseStudents: Learner[] = raw.students
      .map(item => ({ ...item, lastLine: summarizeLastLine(item) }))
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
      isSuperadmin: Boolean(roster.user.isSuperadmin),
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
      learner: null, state: null, rows: [], weightTexts: [], dirty: false, draftDirty: false,
      pollError: '', bindCode: '', replacing: -1,
      adhocOpen: false, testOpen: false, settingsOpen: false,
      addMoveMatches: (roster.moves ?? []).slice(0, 16),
      addMoveCanCreate: false,
    });
  },

  async ensureCleanBeforeNavigate(): Promise<boolean> {
    if (this.data.dirty && !await this.trySaveOrDiscard()) return false;
    if (this.data.draftDirty && !await confirmAction('当前日计划草稿有未保存修改，确定放弃并切换？')) return false;
    if (this.data.draftDirty) this.setData({ draftDirty: false });
    return true;
  },

  // --- Top-level Coach Tabs ---
  switchTab(event: WechatMiniprogram.Tap<{ tab: CoachTab }>) {
    const next = event.currentTarget.dataset.tab;
    if (next === this.data.tab) return;
    if (this.data.dirty || this.data.draftDirty) {
      void this.run(async () => {
        if (!await this.ensureCleanBeforeNavigate()) return;
        this.activateTab(next);
      });
      return;
    }
    this.activateTab(next);
  },

  activateTab(tab: CoachTab) {
    this.setData({ tab, tabIndex: Math.max(0, TAB_ORDER.indexOf(tab)), error: '' });
    if (tab === 'overview') void this.run(() => this.loadOverview(this.data.churnDays));
    if (tab === 'library') void this.run(() => this.loadResources());
    if (tab === 'manage' && this.data.isAdmin) void this.run(() => this.loadStaff());
  },

  // --- Overview Tab ---
  async loadOverview(days?: 7 | 14 | 30) {
    const targetDays = days ?? this.data.churnDays;
    const overview = await coachRequest<CoachOverviewResponse>(
      `overview?day=${this.data.todayDate || this.data.day}&churnDays=${targetDays}`,
    );
    const churnAlertViews: OverviewAlertView[] = (overview.churnAlerts ?? []).map(item => ({
      id: item.id,
      name: item.name,
      day: this.data.todayDate || this.data.day,
      label: `${item.name} · ${item.lastDay ? item.lastDay.slice(5) : '尚未打卡'}`,
    }));
    const highRpeAlertViews: OverviewAlertView[] = (overview.highRpeAlerts ?? []).map(item => ({
      id: item.id,
      name: item.name,
      day: item.day,
      label: `${item.name} · ${item.day.slice(5)} · RPE ${item.rpe}`,
    }));
    const painAlertViews: OverviewAlertView[] = (overview.painAlerts ?? []).map(item => ({
      id: item.id,
      name: item.name,
      day: item.day,
      label: `${item.name} · ${item.areas.join('、')} ${item.level}/10`,
    }));
    this.setData({
      overview,
      overviewPrs: formatOverviewPrs(overview.recentPrs ?? []),
      churnAlertViews,
      highRpeAlertViews,
      painAlertViews,
      churnDays: targetDays,
      showAllPrs: false,
    });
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
    this.setData({ tab: 'floor', tabIndex: 0, subTab: 'execute', subTabIndex: 0, day: targetDay });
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
      await coachRequest<{ id: number }>('students', { name, coachUserId });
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
      await coachRequest('student/archive', { student: id, archived: false });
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
      const updated = this.applyPins(roster, current.filter(item => item !== id));
      this.setData({
        ...updated,
        filteredStudents: this.computeFiltered(updated.roster.students, this.data.coachFilterIndex, updated.roster.coaches ?? []),
      });
      return;
    }
    if (current.length >= 3) return notify('本节在练最多固定 3 位学员');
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
      if (!await this.ensureCleanBeforeNavigate()) return;
      await coachRequest('switch-gym', { gymId: member.gymId });
      this.reset();
      await this.loadRoster();
    });
  },

  date(event: WechatMiniprogram.Input) {
    const nextDay = event.detail.value;
    void this.run(async () => {
      if (!await this.ensureCleanBeforeNavigate()) return;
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

  shiftDate(event: WechatMiniprogram.Tap<{ delta: number }>) {
    const nextDay = shiftDay(this.data.day, Number(event.currentTarget.dataset.delta));
    void this.run(async () => {
      if (!await this.ensureCleanBeforeNavigate()) return;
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
    const state = await coachRequest<DayState>('day?student=' + learner.id + '&day=' + this.data.day);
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
      highlightsDayLabel: state.recentHighlights?.day ? `（${state.recentHighlights.day.slice(5)}）` : '',
      isMinor: Boolean(state.studentProfile?.isMinor ?? learner.isMinor),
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
    if (!learner) return;
    this.setData({
      subTab: 'execute', subTabIndex: 0,
      bindCode: '', adhocOpen: false, testOpen: false, settingsOpen: false,
      reportNote: '', includeMuscles: false, posterOpen: false, synthesis: null, editorial: null,
    });
    void this.run(() => this.loadDay(learner));
  },

  switchPinned(event: WechatMiniprogram.Tap<{ id: number }>) {
    const id = Number(event.currentTarget.dataset.id);
    if (this.data.learner?.id === id) return;
    const target = this.data.roster?.students.find(s => s.id === id);
    if (!target) return;
    void this.run(async () => {
      if (!await this.ensureCleanBeforeNavigate()) return;
      this.setData({
        bindCode: '', adhocOpen: false, adhocQueue: [], testOpen: false, settingsOpen: false,
        reportNote: '', includeMuscles: false, posterOpen: false, synthesis: null, editorial: null,
      });
      await this.loadDay(target);
    });
  },

  switchSubTab(event: WechatMiniprogram.Tap<{ sub: StudentSubTab }>) {
    const next = event.currentTarget.dataset.sub;
    const learner = this.data.learner;
    if (!learner || next === this.data.subTab) return;
    const applySub = () => {
      this.setData({ subTab: next, subTabIndex: Math.max(0, SUB_TAB_ORDER.indexOf(next)), error: '' });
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
    };
    if (this.data.dirty || this.data.draftDirty) {
      void this.run(async () => {
        if (!await this.ensureCleanBeforeNavigate()) return;
        applySub();
      });
      return;
    }
    applySub();
  },

  reload() {
    void this.run(async () => {
      if ((this.data.dirty || this.data.draftDirty) && !await confirmAction('放弃本机未保存的修改，读取最新记录？')) return;
      this.setData({ draftDirty: false });
      if (this.data.tab === 'overview') await this.loadOverview(this.data.churnDays);
      else if (this.data.tab === 'library') await this.loadResources();
      else if (this.data.tab === 'manage' && this.data.isAdmin) await this.loadStaff();
      else if (this.data.learner) await this.loadDay(this.data.learner);
      else if (coachToken()) await this.loadRoster();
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
    const workout = await coachRequest<WorkoutProgress>('workout', { ...this.payload(), setLogs: this.data.rows });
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
      vibrateLight();
      notify('已同步');
    });
  },

  back() {
    const proceed = async () => {
      if (!await this.ensureCleanBeforeNavigate()) return;
      this.setData({
        learner: null, state: null, rows: [], weightTexts: [], dirty: false, draftDirty: false,
        settingsOpen: false, adhocOpen: false, testOpen: false, posterOpen: false,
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
      await coachRequest('student/update', {
        student: learner.id,
        name,
        weeklyGoal,
        profileRev: learner.profileRev,
      });
      await coachRequest('profile', {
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
        await coachRequest('student/coaches', { student: learner.id, coachUserIds });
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
      await coachRequest('student/unbind', { student: learner.id });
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
      await coachRequest('student/archive', { student: learner.id, archived: true });
      await this.loadRoster();
      notify('已归档学员');
    });
  },

  // --- Daily Plan / Lossless Draft Editor ---
  async loadWeekCalendar(studentId: number, day: string) {
    const weekStart = getIsoWeekBounds(day).weekStart;
    const cal = await coachRequest<CalendarResponse>(`calendar?student=${studentId}&day=${weekStart}`);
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
    if (next === this.data.day) return;
    void this.run(async () => {
      if (!await this.ensureCleanBeforeNavigate()) return;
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
      addMoveCanCreate: false,
    });
  },

  appendDraftMove(name: string) {
    const nextItem: DraftItemView = {
      name,
      sets: 3,
      qty: 10,
      qtyText: '10',
      unit: '次',
      loadUnit: 'kg',
      load: null,
      targetRpe: 8,
      restSec: 90,
      cue: '',
      loadText: '',
      rpeText: '8',
      restText: '90',
      structureBadges: [],
    };
    this.setData({
      draftItems: [...this.data.draftItems, nextItem],
      draftDirty: true,
      addMoveOpen: false,
      addMoveSearch: '',
      addMoveCanCreate: false,
    });
  },

  addMoveToDraft(event: WechatMiniprogram.Tap<{ name: string }>) {
    this.appendDraftMove(event.currentTarget.dataset.name);
  },

  quickCreateAndAddMove() {
    const name = this.data.addMoveSearch.trim();
    if (!name) return;
    void this.run(async () => {
      await coachRequest('exercises', { name, muscles: [], notes: '' });
      const roster = this.data.roster;
      if (roster && !roster.moves.includes(name)) {
        const nextMoves = [name, ...roster.moves];
        this.setData({ roster: { ...roster, moves: nextMoves } });
      }
      this.appendDraftMove(name);
      notify(`已新建动作「${name}」并加入`);
    });
  },

  editDraftNum(event: WechatMiniprogram.Tap<{ index: number; key: 'sets' | 'qty'; delta: number }>) {
    const { index, key: fieldKey, delta } = event.currentTarget.dataset;
    const idx = Number(index);
    const items = this.data.draftItems.map((item, i) => {
      if (i !== idx) return item;
      if (fieldKey === 'sets') {
        return adjustDraftSets(item, (Number(item.sets) || 1) + Number(delta));
      }
      const nextQty = Math.max(1, Math.min(3600, (Number(item.qtyText) || item.qty || 1) + Number(delta)));
      return { ...item, qty: nextQty, qtyText: String(nextQty) };
    });
    this.setData({ draftItems: items, draftDirty: true });
  },

  editDraftField(event: WechatMiniprogram.Input<{ index: number; key: 'loadText' | 'rpeText' | 'restText' | 'cue' | 'qtyText' }>) {
    const { index, key: fieldKey } = event.currentTarget.dataset;
    const idx = Number(index);
    const raw = event.detail.value;
    const items = this.data.draftItems.map((item, i) => {
      if (i !== idx) return item;
      if (fieldKey === 'qtyText') {
        const parsed = Number(raw);
        return {
          ...item,
          qtyText: raw,
          ...(raw.trim() && Number.isInteger(parsed) && parsed >= 1 ? { qty: parsed } : {}),
        };
      }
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
      const saved = await coachRequest<{ rev: number }>('draft', {
        student: learner.id,
        day,
        rev: state.draft?.rev ?? 0,
        items,
      });
      if (publishNow) {
        await coachRequest('publish', { student: learner.id, day, rev: saved.rev });
        vibrateLight();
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
      await coachRequest('draft/delete', { student: learner.id, day, rev: state.draft!.rev });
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
      await coachRequest('draft/copy', {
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
      await coachRequest('draft/import-template', {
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
      await coachRequest('templates/create', { name, student: learner.id, day });
      this.setData({ saveTplName: '' });
      await this.loadResources();
      notify('已保存为本馆模板');
    });
  },

  toggleCycles() {
    const next = !this.data.cyclesOpen;
    this.setData({ cyclesOpen: next });
    if (next && this.data.learner) {
      void this.run(async () => {
        const res = await coachRequest<{ cycles: TrainingCycle[] }>(`cycle/list?student=${this.data.learner!.id}`);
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
      await coachRequest('cycle/create', {
        student: learner.id,
        goal,
        start: getIsoWeekBounds(this.data.day).weekStart,
        weeks,
      });
      const res = await coachRequest<{ cycles: TrainingCycle[] }>(`cycle/list?student=${learner.id}`);
      this.setData({ cycles: res.cycles, newCycleGoal: '' });
      notify('训练周期已建立');
    });
  },

  // --- Editorial Trends & WYSIWYG Report Sub-Tab ---
  async loadTrendsAndReport(studentId: number, range: ReportRange) {
    const refDay = this.data.todayDate || this.data.day;
    const { start, end, analyticsRange } = rangeDatesFor(
      refDay,
      range,
      this.data.reportCustomStart,
      this.data.reportCustomEnd,
    );
    const [analytics, synthesis] = await Promise.all([
      coachRequest<AnalyticsResponse>(`analytics?student=${studentId}&range=${analyticsRange}&day=${end}`),
      coachRequest<TrainingSynthesisResponse>(`synthesis?student=${studentId}&start=${start}&end=${end}`),
    ]);
    this.setData({
      reportRange: range,
      reportRangeIndex: Math.max(0, RANGE_ORDER.indexOf(range)),
      reportCustomStart: start,
      reportCustomEnd: end,
      analytics,
      synthesis,
      editorial: buildEditorialReport(synthesis),
      reportPeriodLabel: `${synthesis.startDay.slice(5)} – ${synthesis.endDay.slice(5)}`,
      reportRecipient: synthesis.student.defaultRecipient,
    });
  },

  pickReportRange(event: WechatMiniprogram.Tap<{ range: ReportRange }>) {
    const learner = this.data.learner;
    if (!learner) return;
    const range = event.currentTarget.dataset.range;
    this.setData({
      reportRange: range,
      reportRangeIndex: Math.max(0, RANGE_ORDER.indexOf(range)),
      posterOpen: false,
      reportNote: '',
    });
    if (range !== 'custom') {
      void this.run(() => this.loadTrendsAndReport(learner.id, range));
    }
  },

  pickReportCustomDate(event: WechatMiniprogram.Input<{ key: 'reportCustomStart' | 'reportCustomEnd' }>) {
    this.setData({ [event.currentTarget.dataset.key]: event.detail.value });
  },

  applyCustomReportRange() {
    const { learner, reportCustomStart, reportCustomEnd } = this.data;
    if (!learner) return;
    if (!reportCustomStart || !reportCustomEnd || reportCustomEnd < reportCustomStart) {
      return notify('结束日期不能早于开始日期');
    }
    this.setData({ posterOpen: false, reportNote: '' });
    void this.run(() => this.loadTrendsAndReport(learner.id, 'custom'));
  },

  pickReportRecipient(event: WechatMiniprogram.Tap<{ recipient: ReportRecipient }>) {
    this.setData({ reportRecipient: event.currentTarget.dataset.recipient });
  },

  toggleIncludeMuscles() {
    this.setData({ includeMuscles: !this.data.includeMuscles });
  },

  togglePoster() {
    this.setData({ posterOpen: !this.data.posterOpen });
  },

  toggleInternalTrends() {
    this.setData({ internalTrendsOpen: !this.data.internalTrendsOpen });
  },

  // --- Library, Templates & Ephemeral Batch Distribute Tab ---
  async loadResources() {
    const res = await coachRequest<{ teams: TrainingTeam[]; templates: TrainingTemplate[] }>('resources');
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
      await coachRequest('exercises', {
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
      await coachRequest('exercises/delete', { id });
      await this.loadRoster();
      notify('已删除动作');
    });
  },

  deleteTemplate(event: WechatMiniprogram.Tap<{ id: string; name: string }>) {
    const { id, name } = event.currentTarget.dataset;
    void this.run(async () => {
      if (!await confirmAction(`删除训练模板「${name}」？`)) return;
      await coachRequest('templates/delete', { id });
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

  applySavedTeam(event: WechatMiniprogram.Tap<{ index: number }>) {
    const team = this.data.teams[Number(event.currentTarget.dataset.index)];
    if (!team) return;
    const validIds = new Set((this.data.roster?.students ?? []).map(s => s.id));
    const nextIds = team.members.filter(id => validIds.has(id));
    this.setData({
      distSelectedIds: nextIds,
      distStudentOptions: this.data.distStudentOptions.map(s => ({ ...s, selected: nextIds.includes(s.id) })),
    });
    notify(`已选中「${team.name}」${nextIds.length} 人`);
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

  saveDistTeam() {
    const name = this.data.distTeamName.trim();
    const members = this.data.distSelectedIds;
    if (!name) return notify('请填写分组名称');
    if (!members.length) return notify('请先勾选至少一位学员');
    void this.run(async () => {
      await coachRequest('teams/create', { name, members });
      this.setData({ distTeamName: '' });
      await this.loadResources();
      notify(`已保存分组「${name}」`);
    });
  },

  batchDistribute() {
    const tpl = this.data.templates[this.data.distTemplateIndex];
    const members = this.data.distSelectedIds;
    if (!tpl) return notify('请先保存至少一个训练模板');
    if (!members.length) return notify('请勾选至少一位学员');
    void this.run(async () => {
      const res = await coachRequest<{ published: number[]; skipped: number[] }>('distribute', {
        members,
        template: tpl.id,
        day: this.data.distDay,
      });
      vibrateLight();
      notify(`已发布 ${res.published.length} 人（跳过 ${res.skipped.length} 人）`);
    });
  },

  // --- Gym Admin Manage Tab (strict coach-only creation/attach for gym_admin) ---
  async loadStaff() {
    const res = await coachRequest<{ staff: GymStaff[] }>('gym/staff');
    const meId = this.data.roster?.user.id ?? 0;
    const superadmin = this.data.isSuperadmin;
    const staffList: StaffRowView[] = (res.staff ?? []).map(item => ({
      ...item,
      canManage: item.userId !== meId && !item.isSuperadmin && (superadmin || item.role !== 'gym_admin'),
    }));
    this.setData({ staffList });
  },

  toggleNewStaff() {
    this.setData({ newStaffOpen: !this.data.newStaffOpen, attachStaffOpen: false });
  },

  toggleAttachStaff() {
    this.setData({ attachStaffOpen: !this.data.attachStaffOpen, newStaffOpen: false });
  },

  toggleEditStaff(event: WechatMiniprogram.Tap<{ id: number }>) {
    const id = Number(event.currentTarget.dataset.id);
    this.setData({ editingStaffId: this.data.editingStaffId === id ? 0 : id });
  },

  createStaffAccount() {
    const displayName = this.data.newStaffName.trim();
    const username = this.data.newStaffUser.trim();
    const password = this.data.newStaffPass;
    const phone = this.data.newStaffPhone.trim();
    if (!displayName || !username || !password) return notify('请填写姓名、账号与初始密码');
    void this.run(async () => {
      await coachRequest('gym/staff/create', {
        displayName,
        username,
        phone,
        password,
        role: 'coach',
      });
      this.setData({
        newStaffOpen: false,
        newStaffName: '',
        newStaffUser: '',
        newStaffPhone: '',
        newStaffPass: '',
      });
      await Promise.all([this.loadStaff(), this.loadRoster()]);
      notify('教练账号已创建');
    });
  },

  attachStaffAccount() {
    const identifier = this.data.attachIdentifier.trim();
    if (!identifier) return notify('请填写已有教练的账号或手机号');
    void this.run(async () => {
      await coachRequest('gym/staff/attach', { identifier, role: 'coach' });
      this.setData({ attachStaffOpen: false, attachIdentifier: '' });
      await Promise.all([this.loadStaff(), this.loadRoster()]);
      notify('已关联该教练到本馆');
    });
  },

  toggleStaffStatus(event: WechatMiniprogram.Tap<{ id: number; name: string; disabled: boolean }>) {
    const { id, name, disabled } = event.currentTarget.dataset;
    const nextDisabled = !disabled;
    void this.run(async () => {
      if (nextDisabled && !await confirmAction(`确认停用「${name}」的本馆权限？`)) return;
      await coachRequest('gym/staff/status', { userId: Number(id), disabled: nextDisabled });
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
      await coachRequest('gym/staff/reset-password', { userId: id, newPassword });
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
      await coachRequest('gym/students/reassign', { studentId: student.id, coachUserId: coach.id });
      await Promise.all([this.loadRoster(), this.loadStaff()]);
      notify(`已将「${student.name}」分配给 ${coach.displayName}`);
    });
  },

  saveGymBrand() {
    const name = this.data.brandName.trim();
    const goal = Number(this.data.brandGoal);
    if (!name) return notify('请填写场馆名称');
    if (!Number.isInteger(goal) || goal < 1 || goal > 7) return notify('默认周目标须为 1–7');
    void this.run(async () => {
      await coachRequest('gym/settings', {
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
      const res = await coachRequest<BindCode>('gym-join-code', {});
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

  // --- Floor Ad-hoc Recording & Conditioned Assessments ---
  toggleAdhoc() {
    const next = !this.data.adhocOpen;
    this.setData({
      adhocOpen: next,
      testOpen: false,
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
      await coachRequest<AdHocSaveResponse>('adhoc/save', {
        student: learner.id,
        day,
        plan: state.plan?.id ?? null,
        rev: state.plan?.rev ?? 0,
        workoutRev: state.workout?.rev ?? 0,
        entries,
        confirm: confirmNow,
      });
      if (confirmNow) vibrateLight();
      this.setData({
        adhocOpen: false, adhocQueue: [], adhocName: '', adhocLoad: '', adhocReps: '5', adhocNote: '',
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
      await coachRequest<FloorProgressResponse>('floor/append', {
        student: learner.id,
        day,
        plan: latestState.plan!.id,
        rev: latestState.plan!.rev,
        workoutRev: latestState.workout?.rev ?? 0,
        entry,
      });
      this.setData({ adhocOpen: false, adhocName: '', adhocLoad: '', adhocReps: '5', adhocNote: '' });
      await this.loadDay(learner);
      notify('已加记临场动作');
    });
  },

  toggleTest() {
    this.setData({ testOpen: !this.data.testOpen, adhocOpen: false, settingsOpen: false });
  },

  pickTestHistory(event: WechatMiniprogram.Tap<{ index: number }>) {
    const item = this.data.state?.recentAssessmentMetrics?.[Number(event.currentTarget.dataset.index)];
    if (!item) return;
    this.setData({ testMetric: item.metric, testUnit: item.unit, testCondition: item.condition });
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
      await coachRequest('assessments/create', {
        student: learner.id,
        day,
        metric,
        unit: this.data.testUnit.trim(),
        condition: this.data.testCondition.trim(),
        note: this.data.testNote.trim(),
        score,
      });
      vibrateLight();
      this.setData({ testOpen: false, testScore: '', testNote: '' });
      await this.loadDay(learner);
      notify('专项测试已保存');
    });
  },

  issueBindCode() {
    const { learner } = this.data;
    if (!learner) return;
    void this.run(async () => {
      const res = await coachRequest<BindCode>('bind-code', { student: learner.id });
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
    vibrateLight();
    this.change(pos, { done: !this.data.rows[pos.exercise][pos.set].done });
    void this.run(() => this.save());
  },

  finish() {
    void this.run(async () => {
      if (!await confirmAction('确认结束本次训练？提交后立即生效且不能再改组次。')) return;
      await this.save();
      await coachRequest('feedback', { ...this.payload(), setLogs: this.data.rows });
      vibrateLight();
      await this.loadDay(this.data.learner!);
    });
  },

  choose(event: WechatMiniprogram.Tap<{ index: number }>) {
    const index = event.currentTarget.dataset.index;
    this.setData({
      replacing: this.data.replacing === index ? -1 : index,
      search: '',
      matches: this.data.roster!.moves.slice(0, 8),
    });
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
      await coachRequest('replace-exercise', { ...this.payload(), index, name });
      await this.loadDay(this.data.learner!);
    });
  },

  undoCheck() {
    void this.run(async () => {
      if (!this.data.singleCheck || this.data.dirty || this.data.state?.feedback) return;
      if (!await confirmAction('撤销当天唯一的完成勾选？已填写的重量、次数和计划均保留。')) return;
      const prevDir = this.data.shiftDir;
      const setLogs = this.data.rows.map(row => row.map(entry => ({ ...entry, done: false })));
      const workout = await coachRequest<WorkoutProgress>('workout', { ...this.payload(), setLogs });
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
      const preview = await coachRequest<{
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
      await coachRequest('reschedule', { ...payload, version: preview.version });
      if (afterOnly && !moves.some(move => move.to === day)) this.setData({ shiftOpen: false });
      else if (afterOnly) await this.loadDay(learner);
      else await this.loadRoster();
      notify(`已${word} ` + preview.moves.length + ' 个训练日');
    });
  },

  student() {
    const go = async () => {
      if (!await this.ensureCleanBeforeNavigate()) return;
      wx.reLaunch({ url: '/pages/login/index?choose=1' });
    };
    void go();
  },

  logout() {
    const exit = async () => {
      if (!await this.ensureCleanBeforeNavigate()) return;
      try {
        await coachRequest('logout', {});
      } catch {
        // Always clear local session even if offline
      } finally {
        clearCoachToken();
        this.reset();
      }
    };
    void exit();
  },
});
