import {
  BOOKING_DURATIONS,
  buildWeekDays,
  errorText,
  formatLocalDate,
  formatLocalMonth,
  GOAL_TAGS,
  notify,
  shiftDay,
  shiftMonth,
} from '../../utils/format';
import {
  createInitialSetLogs,
  formatPrescriptionTags,
  getIsoWeekBounds,
  LB_TO_KG,
  startedExerciseRows,
} from '../../utils/strength-calc';
import {
  clampPosition,
  focusDetails,
  isExtraSet,
  nextTurn,
  restAfter,
  workoutSummary,
} from '../../utils/workout-flow';
import type { Position as FlowPosition } from '../../utils/workout-flow';
import type {
  AdHocEntry,
  AdHocSaveResponse,
  AnalyticsResponse,
  BindCode,
  BookingDuration,
  CalendarDay,
  CalendarResponse,
  CoachBooking,
  CoachCatalogItem,
  CoachOverviewResponse,
  DayState,
  ExerciseItem,
  ExerciseUnit,
  FloorProgressResponse,
  GymStaff,
  LoadUnit,
  MobileCoachRosterResponse,
  ReportRecipient,
  SessionStatsResponse,
  SetLogEntry,
  SetLogUnit,
  TrainingCycle,
  TrainingSynthesisResponse,
  TrainingTeam,
  TrainingTemplate,
  WorkoutProgress,
} from '../../utils/types';
import {
  clearCoachToken,
  CoachApiError,
  coachRequest,
  coachToken,
  confirmAction,
  fetchCoachCatalog,
  loadPinned,
  saveCoachToken,
  savePinned,
  vibrateLight,
} from './api';
import {
  adjustDraftSets,
  buildBookingViews,
  buildCoachCylinderBars,
  buildEditorialReport,
  buildMonthlyBars,
  buildWeightTexts,
  describeSetTarget,
  formatOverviewPrs,
  makeDraftCid,
  rangeDatesFor,
  shiftOptionsFor,
  shouldShowWeightRow,
  summarizeLastLine,
  toDraftViews,
  validateDraftItemsStrict,
} from './helpers';
import type {
  CoachBookingView,
  CoachCylinderBarView,
  CoachTab,
  DraftItemView,
  EditorialReportView,
  Field,
  Learner,
  MonthlyBarView,
  OverviewPrView,
  Position,
  ReportRange,
  Roster,
  StudentSubTab,
} from './helpers';
import {
  buildCatalogIndex,
  filterPickerItems,
  formatClock,
  inferExerciseUnit,
  inferLoadUnit,
  MUSCLE_TAG_CHOICES,
  PICKER_GROUPS,
} from './picker-helpers';
import type { PickerExerciseItem, PickerGroup, PickerOptionView } from './picker-helpers';
import { CoachSyncStore } from './sync-store';
import type { BucketConflict, FloorViewMode, SessionBucket, SyncStatus } from './sync-store';

type StaffRowView = GymStaff & { canManage: boolean };

interface OverviewAlertView {
  id: number;
  name: string;
  day: string;
  label: string;
}

interface PickerSelection {
  name: string;
  sets: number;
  loadUnit: Exclude<LoadUnit, '%1RM'>;
  unit: ExerciseUnit;
  muscles: string[];
  isCustomFreeText: boolean;
}

interface FocusExerciseChip {
  index: number;
  name: string;
  doneCount: number;
  totalSets: number;
  adHoc: boolean;
  active: boolean;
  allDone: boolean;
}

const TAB_ORDER: CoachTab[] = ['floor', 'overview', 'report', 'manage'];
const SUB_TAB_ORDER: StudentSubTab[] = ['execute', 'plan', 'report'];
const RANGE_ORDER: ReportRange[] = ['week', 'biweek', 'month', 'custom'];
const DRAFT_DEBOUNCE_MS = 600;

function buildGoalTagOptions(selected: string[]): Array<{ tag: string; selected: boolean }> {
  const set = new Set(selected);
  return GOAL_TAGS.map(tag => ({ tag, selected: set.has(tag) }));
}

function makeClientRequestId(): string {
  return `bk-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function syncLabelFor(status: SyncStatus): string {
  if (status === 'syncing' || status === 'pending') return '同步中…';
  if (status === 'synced') return '已同步';
  if (status === 'offline') return '离线暂存 · 点重试';
  if (status === 'error') return '同步异常 · 点重试';
  if (status === 'conflict') return '进度冲突 · 待处理';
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
    studentIdHints: {} as Record<number, boolean>,
    rosterQuery: '',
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
    // V2.7 zero-flicker sync & Focus Mode view state
    floorView: 'focus' as FloorViewMode,
    syncStatus: 'idle' as SyncStatus,
    syncLabel: '',
    syncError: '',
    structuralPending: false,
    conflict: null as BucketConflict | null,
    focus: focusDetails([], [], { exercise: 0, set: 0 }),
    focusMove: null as ExerciseItem | null,
    focusRow: null as ReturnType<typeof workoutSummary>['directory'][number] | null,
    focusMetric: { volumeKg: 0, bestE1rmKg: null as number | null },
    focusWeightText: '',
    focusRepsText: '',
    focusShowWeight: true,
    focusPrevText: '',
    focusSetTarget: '',
    focusCanRemoveSet: false,
    focusCanRemoveExercise: false,
    focusCanResetAdhoc: false,
    focusCanReplace: false,
    focusChips: [] as FocusExerciseChip[],
    directory: [] as ReturnType<typeof workoutSummary>['directory'],
    completedCount: 0,
    plannedCount: 0,
    completionPct: 0,
    restRemaining: 0,
    restText: '',
    restPaused: false,
    setTimerRemaining: 0,
    setTimerText: '',
    // Unified smart exercise picker (shared by Floor Ad-hoc & Plan Editor)
    pickerOpen: false,
    pickerMode: 'floor' as 'floor' | 'plan',
    pickerQuery: '',
    pickerGroups: [...PICKER_GROUPS] as PickerGroup[],
    pickerGroup: '全部' as PickerGroup,
    pickerMatches: [] as PickerOptionView[],
    pickerCanUseFreeText: false,
    pickerFreeMuscle: '',
    muscleTagChoices: [...MUSCLE_TAG_CHOICES] as string[],
    pickerSelected: [] as PickerSelection[],
    catalogLoading: false,
    // Reschedule & replace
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
    editGoalTags: [] as string[],
    editGoalTagOptions: buildGoalTagOptions([]),
    editPrimaryGoal: '',
    substituteOptions: [] as Array<{ id: number; displayName: string; selected: boolean }>,
    // V2.9 Course Bookings (floor tab)
    dayBookings: [] as CoachBookingView[],
    bookingFormOpen: false,
    bookingEditId: '',
    bookingEditRev: 0,
    bookingStudentNames: [] as string[],
    bookingStudentIndex: 0,
    bookingCoachIndex: 0,
    bookingDay: '',
    bookingStartTime: '10:00',
    bookingDuration: 60 as BookingDuration,
    bookingDurations: [...BOOKING_DURATIONS] as BookingDuration[],
    bookingNote: '',
    bookingError: '',
    bookingBusy: false,
    // Floor quick actions & legacy ad-hoc compatibility fields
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
    statsMonth: '',
    sessionStats: null as SessionStatsResponse | null,
    coachCylinderBars: [] as CoachCylinderBarView[],
    monthlyBars: [] as MonthlyBarView[],
    // Top-level Stage Summary tab (replaces old template tab)
    reportStudentId: 0,
    reportStudentNames: [] as string[],
    reportStudentIndex: 0,
    reportSelectedStudent: null as Learner | null,
    // Plan / Lossless Draft editor sub-tab with independent auto-save queue
    weekDays: [] as Array<ReturnType<typeof buildWeekDays>[number] & { dirty?: boolean }>,
    draftItems: [] as DraftItemView[],
    draftDirty: false,
    draftStatus: '',
    draftStatusTone: 'muted' as 'muted' | 'green' | 'orange' | 'red',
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

  polling: 0 as ReturnType<typeof setInterval> | 0,
  clockTicker: 0 as ReturnType<typeof setInterval> | 0,
  syncStore: null as CoachSyncStore | null,
  activeBucketKey: '',
  navGeneration: 0,
  weightForceShowKey: '',
  // Catalog cache in memory (per activeGym)
  catalogGymId: 0,
  catalogVersion: '',
  catalogItems: [] as CoachCatalogItem[],
  catalogIndex: [] as PickerExerciseItem[],
  // Independent daily plan draft auto-save state (P0-5)
  draftEditSeq: 0,
  draftAckSeq: 0,
  draftDebounceTimer: null as ReturnType<typeof setTimeout> | null,
  draftWritePromise: null as Promise<boolean> | null,
  statsRequestSeq: 0,
  bookingsRequestSeq: 0,
  reportRequestSeq: 0,
  bookingPendingRequestId: '',

  ensureSyncStore(): CoachSyncStore {
    if (!this.syncStore) {
      this.syncStore = new CoachSyncStore({
        onBucketChange: bucket => {
          if (bucket.key === this.activeBucketKey) {
            this.renderBucket(bucket);
          }
        },
        onAuthInvalid: () => {
          this.reset();
        },
      });
    }
    return this.syncStore;
  },

  currentBucket(): SessionBucket | null {
    if (!this.activeBucketKey || !this.syncStore) return null;
    return this.syncStore.get(this.activeBucketKey) ?? null;
  },

  bucketKeyFor(studentId: number, day: string): string {
    const store = this.ensureSyncStore();
    const coachId = this.data.roster?.user.id ?? 0;
    const gymId = this.data.roster?.activeGym?.id ?? 0;
    return store.keyFor(coachId, gymId, studentId, day);
  },

  onShow() {
    clearInterval(this.polling);
    this.polling = setInterval(() => void this.refreshProgress(), 10000);
    this.startClockTicker();
  },

  onHide() {
    clearInterval(this.polling);
    clearInterval(this.clockTicker);
    this.polling = 0;
    this.clockTicker = 0;
    if (this.draftDebounceTimer) {
      clearTimeout(this.draftDebounceTimer);
      this.draftDebounceTimer = null;
    }
    if (this.syncStore) void this.syncStore.flushAllDirty();
    if (this.draftEditSeq > this.draftAckSeq) void this.flushDraftAutoSave();
  },

  onUnload() {
    this.onHide();
    this.navGeneration++;
  },

  startClockTicker() {
    clearInterval(this.clockTicker);
    this.clockTicker = setInterval(() => this.refreshClockView(), 1000);
    this.refreshClockView();
  },

  refreshClockView() {
    const bucket = this.currentBucket();
    if (!bucket) {
      if (this.data.restRemaining || this.data.setTimerRemaining || this.data.restPaused) {
        this.setData({ restRemaining: 0, restText: '', restPaused: false, setTimerRemaining: 0, setTimerText: '' });
      }
      return;
    }
    const now = Date.now();
    let restRemaining = 0;
    let restPaused = false;
    if (bucket.restPausedRemaining > 0) {
      restRemaining = bucket.restPausedRemaining;
      restPaused = true;
    } else if (bucket.restDeadline > 0) {
      restRemaining = Math.max(0, Math.ceil((bucket.restDeadline - now) / 1000));
      if (restRemaining === 0) {
        bucket.restDeadline = 0;
        vibrateLight();
      }
    }

    let setTimerRemaining = 0;
    const sameSet =
      bucket.setTimerPos &&
      bucket.setTimerPos.exercise === bucket.focus.exercise &&
      bucket.setTimerPos.set === bucket.focus.set;
    if (bucket.setTimerDeadline > 0 && sameSet) {
      setTimerRemaining = Math.max(0, Math.ceil((bucket.setTimerDeadline - now) / 1000));
      if (setTimerRemaining === 0) {
        bucket.setTimerDeadline = 0;
        bucket.setTimerPos = null;
        vibrateLight();
      }
    } else if (bucket.setTimerDeadline > 0 && !sameSet) {
      bucket.setTimerDeadline = 0;
      bucket.setTimerPos = null;
    }

    if (
      restRemaining !== this.data.restRemaining ||
      restPaused !== this.data.restPaused ||
      setTimerRemaining !== this.data.setTimerRemaining
    ) {
      this.setData({
        restRemaining,
        restText: restRemaining > 0 ? formatClock(restRemaining) : '',
        restPaused,
        setTimerRemaining,
        setTimerText: setTimerRemaining > 0 ? formatClock(setTimerRemaining) : '',
      });
    }
  },

  async refreshProgress() {
    const {
      learner, day, state, busy, replacing, error,
      adhocOpen, pickerOpen, testOpen, settingsOpen, tab, subTab,
    } = this.data;
    const bucket = this.currentBucket();
    if (
      tab !== 'floor' || subTab !== 'execute' || !learner || !state || !bucket ||
      busy || replacing >= 0 || error || state.feedback ||
      adhocOpen || pickerOpen || testOpen || settingsOpen ||
      bucket.writing || bucket.structuralPending || bucket.conflict ||
      bucket.editSeq > bucket.acknowledgedSeq
    ) {
      return;
    }
    const gen = this.navGeneration;
    const bucketKey = bucket.key;
    try {
      const latest = await coachRequest<DayState>('day?student=' + learner.id + '&day=' + day);
      if (gen !== this.navGeneration || this.activeBucketKey !== bucketKey || this.data.busy || this.data.replacing >= 0) {
        return;
      }
      if (this.data.pollError) this.setData({ pollError: '' });
      this.ensureSyncStore().mergeRemotePoll(bucket, latest);
    } catch (err) {
      if (gen !== this.navGeneration || this.activeBucketKey !== bucketKey || this.data.busy) return;
      if (!coachToken()) this.reset();
      this.setData({ pollError: '自动同步暂中断：' + errorText(err) });
    }
  },

  onLoad() {
    const today = formatLocalDate();
    this.ensureSyncStore();
    this.setData({
      day: today,
      todayDate: today,
      bookingDay: today,
      statsMonth: formatLocalMonth(),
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
    this.navGeneration++;
    this.activeBucketKey = '';
    this.weightForceShowKey = '';
    this.catalogGymId = 0;
    this.catalogVersion = '';
    this.catalogItems = [];
    this.catalogIndex = [];
    this.cancelDraftTimer();
    this.draftEditSeq = 0;
    this.draftAckSeq = 0;
    this.statsRequestSeq++;
    this.bookingsRequestSeq++;
    this.reportRequestSeq++;
    this.bookingPendingRequestId = '';
    this.syncStore?.clearAll();
    this.setData({
      tab: 'floor', tabIndex: 0, subTab: 'execute', subTabIndex: 0,
      isAdmin: false, isSuperadmin: false, gyms: [], roster: null, filteredStudents: [],
      studentIdHints: {}, rosterQuery: '',
      pinnedStudents: [], learner: null, state: null, rows: [], weightTexts: [],
      setTargetsText: [], itemTags: [], prevLabels: [], startedRows: [],
      isMinor: false, painText: '', bindCode: '',
      dirty: false, password: '', pollError: '', replacing: -1, matches: [], search: '',
      floorView: 'focus', syncStatus: 'idle', syncLabel: '', syncError: '', structuralPending: false,
      conflict: null, focusMove: null, focusRow: null, focusChips: [], directory: [],
      completedCount: 0, plannedCount: 0, completionPct: 0,
      restRemaining: 0, restText: '', restPaused: false, setTimerRemaining: 0, setTimerText: '',
      pickerOpen: false, pickerQuery: '', pickerSelected: [], pickerMatches: [], pickerCanUseFreeText: false, pickerFreeMuscle: '',
      highlightsOpen: false, adhocOpen: false, adhocQueue: [], testOpen: false, settingsOpen: false,
      editGoalTags: [], editGoalTagOptions: buildGoalTagOptions([]), editPrimaryGoal: '',
      dayBookings: [], bookingFormOpen: false, bookingEditId: '', bookingEditRev: 0,
      bookingStudentNames: [], bookingStudentIndex: 0, bookingCoachIndex: 0,
      bookingNote: '', bookingError: '', bookingBusy: false,
      overview: null, overviewPrs: [], churnAlertViews: [], highRpeAlertViews: [], painAlertViews: [],
      sessionStats: null, coachCylinderBars: [], monthlyBars: [],
      reportStudentId: 0, reportStudentNames: [], reportStudentIndex: 0, reportSelectedStudent: null,
      analytics: null, synthesis: null, editorial: null, reportNote: '', includeMuscles: false, posterOpen: false,
      draftItems: [], draftDirty: false, draftStatus: '', draftStatusTone: 'muted',
      staffList: [], templates: [], teams: [],
      newStaffOpen: false, attachStaffOpen: false, attachIdentifier: '',
    });
  },

  field(event: WechatMiniprogram.Input<{ key: string }>) {
    const fieldKey = event.currentTarget.dataset.key;
    const value = event.detail.value;
    this.setData({ [fieldKey]: value });
    if (fieldKey === 'adhocName') this.updateAdhocSuggestions(value);
    if (fieldKey === 'addMoveSearch') this.updateAddMoveMatches(value);
    if (fieldKey === 'pickerQuery') this.refreshPickerMatches(value, this.data.pickerGroup);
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
    if (rawRoster.activeGym) savePinned(rawRoster.activeGym.id, validPins, rawRoster.user.id);
    const students: Learner[] = rawRoster.students.map(s => ({ ...s, pinned: validPins.includes(s.id) }));
    const pinnedStudents: Learner[] = [];
    for (const id of validPins) {
      const found = students.find(s => s.id === id);
      if (found) pinnedStudents.push(found);
    }
    return { roster: { ...rawRoster, students }, pinnedStudents };
  },

  computeFiltered(
    students: Learner[],
    coachFilterIndex: number,
    coaches: Roster['coaches'],
    query?: string,
  ): Learner[] {
    const coach = coaches[coachFilterIndex - 1];
    const needle = (query ?? this.data.rosterQuery).trim().toLowerCase();
    return students.filter(student =>
      (!coach || student.coachUserId === coach.id) &&
      (!needle || (student.name + ' #' + student.id).toLowerCase().includes(needle)),
    );
  },

  searchRoster(event: WechatMiniprogram.Input) {
    this.updateRosterQuery(event.detail.value);
  },

  clearRosterSearch() {
    this.updateRosterQuery('');
  },

  updateRosterQuery(query: string) {
    const roster = this.data.roster;
    if (!roster) return;
    this.setData({
      rosterQuery: query,
      filteredStudents: this.computeFiltered(roster.students, this.data.coachFilterIndex, roster.coaches, query),
    });
  },

  async loadRoster() {
    const raw = await coachRequest<MobileCoachRosterResponse>('me?day=' + this.data.day);
    const rank = ['训练中', '待训练', '已完成', '未排课'];
    const baseStudents: Learner[] = raw.students
      .map(item => ({ ...item, lastLine: summarizeLastLine(item) }))
      .sort((a, b) => rank.indexOf(a.status) - rank.indexOf(b.status));
    const nameCounts = new Map<string, number>();
    for (const student of baseStudents) {
      nameCounts.set(student.name, (nameCounts.get(student.name) ?? 0) + 1);
    }
    const studentIdHints: Record<number, boolean> = {};
    for (const student of baseStudents) {
      if (student.name.length > 5 || (nameCounts.get(student.name) ?? 0) > 1) {
        studentIdHints[student.id] = true;
      }
    }
    const pinIds = raw.activeGym ? loadPinned(raw.activeGym.id, raw.user.id) : [];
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
    this.activeBucketKey = '';
    this.cancelDraftTimer();
    this.draftEditSeq = 0;
    this.draftAckSeq = 0;
    this.rebuildCatalogIndex(roster, []);
    const studentNames = roster.students.map(s => s.name);
    const prevReportId = this.data.reportStudentId;
    const reportStudent = roster.students.find(s => s.id === prevReportId) ?? roster.students[0] ?? null;
    const reportStudentIndex = reportStudent ? Math.max(0, roster.students.findIndex(s => s.id === reportStudent.id)) : 0;
    this.setData({
      roster,
      isAdmin: roster.gymRole === 'gym_admin',
      isSuperadmin: Boolean(roster.user.isSuperadmin),
      pinnedStudents,
      studentIdHints,
      filteredStudents,
      coachFilterIndex: filterIdx,
      coachFilterNames,
      assignCoachNames,
      bookingStudentNames: studentNames,
      bookingStudentIndex: this.data.bookingStudentIndex < studentNames.length ? this.data.bookingStudentIndex : 0,
      bookingDay: this.data.day || this.data.todayDate,
      reportStudentId: reportStudent?.id ?? 0,
      reportStudentNames: studentNames,
      reportStudentIndex,
      reportSelectedStudent: reportStudent,
      reassignStudentNames: roster.students.map(s => `${s.name}（${s.coachName}）`),
      distStudentOptions,
      gyms: roster.memberships.map(member => member.gym.name),
      brandName: roster.activeGym?.name ?? '',
      brandSlogan: roster.activeGym?.slogan ?? '',
      brandGoal: String(roster.activeGym?.defaultWeeklyGoal ?? 3),
      learner: null, state: null, rows: [], weightTexts: [], dirty: false, draftDirty: false,
      draftStatus: '', draftStatusTone: 'muted',
      pollError: '', bindCode: '', replacing: -1, conflict: null,
      syncStatus: 'idle', syncLabel: '', syncError: '', structuralPending: false,
      adhocOpen: false, pickerOpen: false, testOpen: false, settingsOpen: false,
      addMoveMatches: (roster.moves ?? []).slice(0, 16),
      addMoveCanCreate: false,
    });
    await this.loadDayBookings(this.data.day, roster.students);
  },

  async loadDayBookings(targetDay?: string, studentsOverride?: Learner[]) {
    const day = targetDay || this.data.day || this.data.todayDate;
    const seq = ++this.bookingsRequestSeq;
    try {
      const res = await coachRequest<{ bookings: CoachBooking[] }>(`bookings?day=${day}`);
      if (seq !== this.bookingsRequestSeq) return;
      const students = studentsOverride ?? this.data.roster?.students ?? [];
      this.setData({ dayBookings: buildBookingViews(res.bookings ?? [], students) });
    } catch {
      if (seq === this.bookingsRequestSeq) this.setData({ dayBookings: [] });
    }
  },

  toggleBookingForm() {
    const next = !this.data.bookingFormOpen;
    if (!next) {
      this.setData({ bookingFormOpen: false, bookingEditId: '', bookingEditRev: 0, bookingError: '' });
      return;
    }
    this.bookingPendingRequestId = makeClientRequestId();
    const students = this.data.roster?.students ?? [];
    const coaches = this.data.roster?.coaches ?? [];
    const defaultStu = students[0];
    const defaultCoachIdx = defaultStu
      ? Math.max(0, coaches.findIndex(c => c.id === defaultStu.coachUserId))
      : 0;
    this.setData({
      bookingFormOpen: true,
      newStudentOpen: false,
      bookingEditId: '',
      bookingEditRev: 0,
      bookingStudentIndex: 0,
      bookingCoachIndex: defaultCoachIdx,
      bookingDay: this.data.day || this.data.todayDate,
      bookingStartTime: '10:00',
      bookingDuration: 60,
      bookingNote: '',
      bookingError: '',
    });
  },

  openEditBooking(event: WechatMiniprogram.Tap<{ id: string }>) {
    const target = this.data.dayBookings.find(b => b.id === event.currentTarget.dataset.id);
    if (!target) return;
    const students = this.data.roster?.students ?? [];
    const coaches = this.data.roster?.coaches ?? [];
    this.setData({
      bookingFormOpen: true,
      newStudentOpen: false,
      bookingEditId: target.id,
      bookingEditRev: target.rev,
      bookingStudentIndex: Math.max(0, students.findIndex(s => s.id === target.studentId)),
      bookingCoachIndex: Math.max(0, coaches.findIndex(c => c.id === target.coachUserId)),
      bookingDay: target.day,
      bookingStartTime: target.startTime,
      bookingDuration: target.durationMin,
      bookingNote: target.note || '',
      bookingError: '',
    });
  },

  pickBookingStudent(event: WechatMiniprogram.Input) {
    const idx = Number(event.detail.value);
    const student = this.data.roster?.students[idx];
    const coaches = this.data.roster?.coaches ?? [];
    const coachIdx = student ? Math.max(0, coaches.findIndex(c => c.id === student.coachUserId)) : this.data.bookingCoachIndex;
    this.setData({ bookingStudentIndex: idx, bookingCoachIndex: coachIdx, bookingError: '' });
  },

  pickBookingCoach(event: WechatMiniprogram.Input) {
    this.setData({ bookingCoachIndex: Number(event.detail.value), bookingError: '' });
  },

  pickBookingDay(event: WechatMiniprogram.Input) {
    this.setData({ bookingDay: event.detail.value, bookingError: '' });
  },

  pickBookingTime(event: WechatMiniprogram.Input) {
    this.setData({ bookingStartTime: event.detail.value, bookingError: '' });
  },

  pickBookingDuration(event: WechatMiniprogram.Tap<{ duration: number }>) {
    this.setData({ bookingDuration: Number(event.currentTarget.dataset.duration) as BookingDuration, bookingError: '' });
  },

  submitBooking() {
    if (this.data.bookingBusy) return;
    const students = this.data.roster?.students ?? [];
    const coaches = this.data.roster?.coaches ?? [];
    const {
      bookingEditId,
      bookingEditRev,
      bookingStudentIndex,
      bookingCoachIndex,
      bookingDay,
      bookingStartTime,
      bookingDuration,
      bookingNote,
      isAdmin,
    } = this.data;
    if (!bookingEditId && !students[bookingStudentIndex]) {
      return this.setData({ bookingError: '请先新建并选择一位学员' });
    }
    this.setData({ bookingBusy: true, bookingError: '' });
    void (async () => {
      try {
        if (bookingEditId) {
          await coachRequest('bookings/update', {
            id: bookingEditId,
            rev: bookingEditRev,
            day: bookingDay,
            startTime: bookingStartTime,
            durationMin: bookingDuration,
            note: bookingNote.trim(),
          });
          vibrateLight();
          notify('预约已改期');
        } else {
          const student = students[bookingStudentIndex];
          const coach = isAdmin ? coaches[bookingCoachIndex] : undefined;
          const clientRequestId = this.bookingPendingRequestId || makeClientRequestId();
          this.bookingPendingRequestId = clientRequestId;
          await coachRequest('bookings/create', {
            student: student.id,
            ...(coach ? { coachUserId: coach.id } : {}),
            day: bookingDay,
            startTime: bookingStartTime,
            durationMin: bookingDuration,
            note: bookingNote.trim(),
            clientRequestId,
          });
          this.bookingPendingRequestId = '';
          vibrateLight();
          notify('预约课程已创建');
        }
        this.setData({ bookingFormOpen: false, bookingEditId: '', bookingEditRev: 0, bookingError: '', bookingNote: '' });
        await this.loadDayBookings(this.data.day);
      } catch (err) {
        this.setData({ bookingError: errorText(err) });
      } finally {
        this.setData({ bookingBusy: false });
      }
    })();
  },

  completeBooking(event: WechatMiniprogram.Tap<{ id: string }>) {
    const target = this.data.dayBookings.find(b => b.id === event.currentTarget.dataset.id);
    if (!target || target.status !== 'booked') return;
    void this.run(async () => {
      if (!await confirmAction(`确认将「${target.studentName} ${target.timeRange}」标记为已完成？`)) return;
      await coachRequest('bookings/update', { id: target.id, rev: target.rev, status: 'completed' });
      vibrateLight();
      await this.loadDayBookings(this.data.day);
      notify('已标记完成');
    });
  },

  cancelBooking(event: WechatMiniprogram.Tap<{ id: string }>) {
    const target = this.data.dayBookings.find(b => b.id === event.currentTarget.dataset.id);
    if (!target || target.status !== 'booked') return;
    void this.run(async () => {
      if (!await confirmAction(`确认取消「${target.studentName} ${target.timeRange}」的预约？`)) return;
      await coachRequest('bookings/cancel', { id: target.id, rev: target.rev });
      await this.loadDayBookings(this.data.day);
      notify('已取消预约');
    });
  },

  startBookedLesson(event: WechatMiniprogram.Tap<{ studentId: number; day: string }>) {
    const studentId = Number(event.currentTarget.dataset.studentId);
    const targetDay = event.currentTarget.dataset.day || this.data.day;
    const learner = this.data.roster?.students.find(s => s.id === studentId);
    if (!learner) return notify('未在当前名单中找到该学员');
    this.setData({
      day: targetDay,
      subTab: 'execute',
      subTabIndex: 0,
      bookingFormOpen: false,
      bindCode: '', adhocOpen: false, pickerOpen: false, testOpen: false, settingsOpen: false,
      reportNote: '', includeMuscles: false, posterOpen: false, synthesis: null, editorial: null,
    });
    void this.run(() => this.loadDay(learner));
  },

  async ensureCleanBeforeNavigate(): Promise<boolean> {
    const bucket = this.currentBucket();
    if (bucket && bucket.editSeq > bucket.acknowledgedSeq) {
      const ok = await this.ensureSyncStore().flush(bucket);
      if (!ok) {
        const msg = bucket.syncError || '当前训练修改尚未同步';
        if (!await confirmAction(`同步未完成（${msg}）。仍要切换吗？（本机已暂存不会丢失）`)) {
          return false;
        }
      }
    }
    if (this.draftEditSeq > this.draftAckSeq || this.data.draftDirty) {
      const saved = await this.flushDraftAutoSave();
      if (!saved) {
        if (!await confirmAction('当前日计划草稿有未保存或未填完的修改，确定放弃并切换？')) return false;
        this.draftEditSeq = this.draftAckSeq;
        this.setData({ draftDirty: false, draftStatus: '', draftStatusTone: 'muted' });
      }
    }
    return true;
  },

  // --- Top-level Coach Tabs ---
  switchTab(event: WechatMiniprogram.Tap<{ tab: CoachTab }>) {
    const next = event.currentTarget.dataset.tab;
    if (next === this.data.tab) return;
    const bucket = this.currentBucket();
    const needsCheck = Boolean(
      (bucket && bucket.editSeq > bucket.acknowledgedSeq) ||
      this.draftEditSeq > this.draftAckSeq ||
      this.data.draftDirty,
    );
    if (needsCheck) {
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
    if (tab === 'floor') {
      void this.loadDayBookings(this.data.day);
    } else if (tab === 'overview') {
      void this.run(async () => {
        await Promise.all([
          this.loadOverview(this.data.churnDays),
          this.loadSessionStats(this.data.statsMonth),
        ]);
      });
    } else if (tab === 'report') {
      const students = this.data.roster?.students ?? [];
      const preferredId = this.data.learner?.id || this.data.reportStudentId || students[0]?.id || 0;
      const target = students.find(s => s.id === preferredId) ?? students[0] ?? null;
      const idx = target ? Math.max(0, students.findIndex(s => s.id === target.id)) : 0;
      this.setData({
        reportStudentId: target?.id ?? 0,
        reportStudentIndex: idx,
        reportSelectedStudent: target,
        posterOpen: false,
      });
      if (target) {
        void this.run(() => this.loadTrendsAndReport(target.id, this.data.reportRange));
      }
    } else if (tab === 'manage' && this.data.isAdmin) {
      void this.run(() => this.loadStaff());
    }
  },

  async loadSessionStats(month?: string) {
    const targetMonth = month || this.data.statsMonth || formatLocalMonth();
    const seq = ++this.statsRequestSeq;
    const stats = await coachRequest<SessionStatsResponse>(`session-stats?month=${targetMonth}`);
    if (seq !== this.statsRequestSeq) return;
    this.setData({
      statsMonth: stats.month,
      sessionStats: stats,
      coachCylinderBars: stats.role === 'admin' ? buildCoachCylinderBars(stats.coaches ?? []) : [],
      monthlyBars: buildMonthlyBars(stats.monthly ?? [], stats.month),
    });
  },

  shiftStatsMonth(event: WechatMiniprogram.Tap<{ delta: number }>) {
    const delta = Number(event.currentTarget.dataset.delta);
    const nextMonth = shiftMonth(this.data.statsMonth || formatLocalMonth(), delta);
    this.setData({ statsMonth: nextMonth });
    void this.run(() => this.loadSessionStats(nextMonth));
  },

  pickReportStudent(event: WechatMiniprogram.Input) {
    const idx = Number(event.detail.value);
    const student = this.data.roster?.students[idx];
    if (!student) return;
    this.setData({
      reportStudentId: student.id,
      reportStudentIndex: idx,
      reportSelectedStudent: student,
      posterOpen: false,
      reportNote: '',
      synthesis: null,
      editorial: null,
    });
    void this.run(() => this.loadTrendsAndReport(student.id, this.data.reportRange));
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
      this.setData({ newStudentName: '', newStudentOpen: false, rosterQuery: '' });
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

  // --- Authoritative Bucket Rendering (Zero-Flicker) ---
  renderBucket(bucket: SessionBucket, extraPatch?: Record<string, unknown>) {
    const state = bucket.state;
    const items = state.plan?.items ?? [];
    const rows = bucket.rows;
    const loadOptions = {
      bodyWeightKg: state.studentBodyWeightKg,
      latestE1rms: state.latestE1rms,
    };
    const startedRows = startedExerciseRows(items, rows, loadOptions);
    const summary = workoutSummary(items, rows);
    const safeFocus = clampPosition(items, rows, bucket.focus);
    bucket.focus = safeFocus;
    const focus = focusDetails(items, rows, safeFocus);
    const focusMove = items[focus.exercise] ?? null;
    const focusRow = summary.directory[focus.exercise] ?? null;
    const focusMetric = summary.metrics.exercises[focus.exercise] ?? { volumeKg: 0, bestE1rmKg: null };
    const focusWeightText = bucket.weightTexts[focus.exercise]?.[focus.set] ?? '';
    const focusRepsText = focus.entry?.reps == null ? '' : String(focus.entry.reps);
    const forceKey = `${bucket.key}:${bucket.planId}:${focus.exercise}:${focus.set}`;
    const focusShowWeight =
      this.weightForceShowKey === forceKey ||
      shouldShowWeightRow(focusMove ?? undefined, focus.entry, focus.set);
    const prevMap = state.previousPerformances ?? {};
    const prevLabels = items.map(item =>
      prevMap[item.name] ? `上次 ${prevMap[item.name].day.slice(5)}：${prevMap[item.name].summary}` : '',
    );
    const focusPrevText = prevLabels[focus.exercise] ?? '';
    const focusSetTarget = focusMove ? describeSetTarget(focusMove, focus.set) : '';
    const focusCanRemoveSet = Boolean(
      focusMove && !state.feedback && (
        focusMove.adHoc
          ? focusMove.sets > 1
          : isExtraSet(focusMove, focus.set)
      ),
    );
    const focusCanRemoveExercise = Boolean(
      focusMove && !state.feedback && focusMove.adHoc &&
      (state.plan?.kind !== 'adhoc' || items.length > 1),
    );
    const focusCanResetAdhoc = Boolean(
      focusMove && !state.feedback && focusMove.adHoc &&
      state.plan?.kind === 'adhoc' && items.length === 1,
    );
    const focusCanReplace = Boolean(
      focusMove && !state.feedback && !focusMove.adHoc &&
      !startedRows[focus.exercise] && focusMove.plannedSets == null,
    );
    const focusChips: FocusExerciseChip[] = items.map((item, idx) => {
      const doneCount = summary.directory[idx]?.count ?? 0;
      return {
        index: idx,
        name: item.name,
        doneCount,
        totalSets: item.sets,
        adHoc: Boolean(item.adHoc),
        active: idx === focus.exercise,
        allDone: item.sets > 0 && doneCount >= item.sets,
      };
    });
    const pain = state.feedback?.painFlags;
    const painText = pain
      ? `${pain.areas.join('、')} · ${pain.level}/10${pain.note ? ' · ' + pain.note : ''}`
      : '';

    this.setData({
      state,
      rows,
      weightTexts: bucket.weightTexts,
      setTargetsText: items.map(item => Array.from({ length: item.sets }, (_, idx) => describeSetTarget(item, idx))),
      itemTags: items.map(item => formatPrescriptionTags(item).join(' · ')),
      prevLabels,
      startedRows,
      started: startedRows.some(Boolean),
      singleCheck: rows.reduce((n, row) => n + row.filter(entry => entry.done).length, 0) === 1,
      painText,
      dirty: bucket.editSeq > bucket.acknowledgedSeq,
      floorView: bucket.floorView,
      syncStatus: bucket.syncStatus,
      syncLabel: syncLabelFor(bucket.syncStatus),
      syncError: bucket.syncError,
      structuralPending: bucket.structuralPending,
      conflict: bucket.conflict,
      focus,
      focusMove,
      focusRow,
      focusMetric,
      focusWeightText,
      focusRepsText,
      focusShowWeight,
      focusPrevText,
      focusSetTarget,
      focusCanRemoveSet,
      focusCanRemoveExercise,
      focusCanResetAdhoc,
      focusCanReplace,
      focusChips,
      directory: summary.directory,
      completedCount: summary.completed,
      plannedCount: summary.planned,
      completionPct: summary.percent,
      ...(extraPatch ?? {}),
    });
    this.refreshClockView();
  },

  async loadDay(learner: Learner) {
    const targetDay = this.data.day;
    const gen = ++this.navGeneration;
    const state = await coachRequest<DayState>('day?student=' + learner.id + '&day=' + targetDay);
    if (gen !== this.navGeneration) return;
    this.showDay(learner, state);
    if (this.data.subTab === 'plan') {
      await this.loadWeekCalendar(learner.id, targetDay);
    } else if (this.data.subTab === 'report') {
      await this.loadTrendsAndReport(learner.id, this.data.reportRange);
    }
  },

  showDay(learner: Learner, state: DayState) {
    const key = this.bucketKeyFor(learner.id, this.data.day);
    const bucket = this.ensureSyncStore().hydrate(key, learner.id, this.data.day, state, true);
    this.activateBucket(learner, bucket, true);
  },

  activateBucket(learner: Learner, bucket: SessionBucket, resetDraftEditor = true) {
    const entering = !this.data.learner;
    this.activeBucketKey = bucket.key;
    const state = bucket.state;
    const recentNames = state.recentExerciseNames ?? [];
    const subIds = new Set((learner.substituteCoaches ?? []).map(c => c.id));
    const substituteOptions = (this.data.roster?.coaches ?? [])
      .filter(c => c.id !== learner.coachUserId)
      .map(c => ({ id: c.id, displayName: c.displayName, selected: subIds.has(c.id) }));

    const draftPatch: Record<string, unknown> = {};
    if (resetDraftEditor) {
      this.cancelDraftTimer();
      this.draftEditSeq = 0;
      this.draftAckSeq = 0;
      const editableItems = state.draft?.items ?? state.plan?.items ?? [];
      draftPatch.draftItems = toDraftViews(editableItems);
      draftPatch.draftDirty = false;
      draftPatch.draftStatus = '';
      draftPatch.draftStatusTone = 'muted';
    }

    if (this.data.roster) {
      this.rebuildCatalogIndex(this.data.roster, recentNames);
    }

    this.renderBucket(bucket, {
      learner,
      highlightsDayLabel: state.recentHighlights?.day ? `（${state.recentHighlights.day.slice(5)}）` : '',
      isMinor: Boolean(state.studentProfile?.isMinor ?? learner.isMinor),
      pollError: '',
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
      editGoalTags: [...(state.studentProfile?.goalTags ?? learner.goalTags ?? [])],
      editGoalTagOptions: buildGoalTagOptions(state.studentProfile?.goalTags ?? learner.goalTags ?? []),
      editPrimaryGoal: state.studentProfile?.primaryGoal ?? learner.primaryGoal ?? '',
      substituteOptions,
      ...draftPatch,
    });
    if (entering) wx.pageScrollTo?.({ scrollTop: 0, duration: 0 });
  },

  async backgroundRevalidate(learner: Learner, bucket: SessionBucket) {
    const gen = this.navGeneration;
    const key = bucket.key;
    try {
      const latest = await coachRequest<DayState>('day?student=' + learner.id + '&day=' + bucket.day);
      if (gen !== this.navGeneration || this.activeBucketKey !== key) return;
      this.ensureSyncStore().mergeRemotePoll(bucket, latest);
    } catch {
      // Quiet background check: never interrupt smooth cached switching
    }
  },

  select(event: WechatMiniprogram.Tap<{ index: number; id?: number }>) {
    const id = event.currentTarget.dataset.id;
    const learner = id
      ? this.data.roster?.students.find(s => s.id === Number(id))
      : this.data.filteredStudents[event.currentTarget.dataset.index] ?? this.data.roster?.students[event.currentTarget.dataset.index];
    if (!learner) return;
    this.setData({
      subTab: 'execute', subTabIndex: 0,
      bindCode: '', adhocOpen: false, pickerOpen: false, testOpen: false, settingsOpen: false,
      reportNote: '', includeMuscles: false, posterOpen: false, synthesis: null, editorial: null,
    });
    const key = this.bucketKeyFor(learner.id, this.data.day);
    const cached = this.ensureSyncStore().get(key);
    if (cached) {
      this.navGeneration++;
      this.activateBucket(learner, cached, true);
      void this.backgroundRevalidate(learner, cached);
      return;
    }
    void this.run(() => this.loadDay(learner));
  },

  switchPinned(event: WechatMiniprogram.Tap<{ id: number }>) {
    const id = Number(event.currentTarget.dataset.id);
    if (this.data.learner?.id === id) return;
    const target = this.data.roster?.students.find(s => s.id === id);
    if (!target) return;

    // Kick off silent background flush for outgoing student without blocking
    const outgoing = this.currentBucket();
    if (outgoing && outgoing.editSeq > outgoing.acknowledgedSeq) {
      void this.ensureSyncStore().flush(outgoing);
    }
    if (this.draftEditSeq > this.draftAckSeq) {
      void this.flushDraftAutoSave();
    }

    const targetKey = this.bucketKeyFor(target.id, this.data.day);
    const cached = this.ensureSyncStore().get(targetKey);
    const resetUi = {
      bindCode: '', adhocOpen: false, adhocQueue: [], pickerOpen: false, testOpen: false, settingsOpen: false,
      reportNote: '', includeMuscles: false, posterOpen: false, synthesis: null, editorial: null, error: '',
    };

    if (cached && this.data.subTab === 'execute') {
      // 0ms instant switch for semi-private 2-3 athlete coaching!
      this.navGeneration++;
      this.setData(resetUi);
      this.activateBucket(target, cached, true);
      void this.backgroundRevalidate(target, cached);
      return;
    }

    void this.run(async () => {
      this.setData(resetUi);
      await this.loadDay(target);
    });
  },

  switchSubTab(event: WechatMiniprogram.Tap<{ sub: StudentSubTab }>) {
    const next = event.currentTarget.dataset.sub;
    const learner = this.data.learner;
    if (!learner || next === this.data.subTab) return;
    const applySub = () => {
      this.setData({ subTab: next, subTabIndex: Math.max(0, SUB_TAB_ORDER.indexOf(next)), error: '', pickerOpen: false });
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
    if (this.draftEditSeq > this.draftAckSeq || this.data.draftDirty) {
      void this.run(async () => {
        if (!await this.ensureCleanBeforeNavigate()) return;
        applySub();
      });
      return;
    }
    // Silent flush of workout edits when leaving Execute sub-tab
    const bucket = this.currentBucket();
    if (bucket && bucket.editSeq > bucket.acknowledgedSeq) {
      void this.ensureSyncStore().flush(bucket);
    }
    applySub();
  },

  reload() {
    void this.run(async () => {
      const bucket = this.currentBucket();
      if (
        ((bucket && bucket.editSeq > bucket.acknowledgedSeq) || this.data.draftDirty) &&
        !await confirmAction('放弃本机未保存的修改，读取最新记录？')
      ) {
        return;
      }
      this.cancelDraftTimer();
      this.draftEditSeq = 0;
      this.draftAckSeq = 0;
      this.setData({ draftDirty: false, draftStatus: '' });
      if (this.data.tab === 'overview') {
        await Promise.all([
          this.loadOverview(this.data.churnDays),
          this.loadSessionStats(this.data.statsMonth),
        ]);
      } else if (this.data.tab === 'report') {
        const targetId = this.data.reportStudentId || this.data.learner?.id;
        if (targetId) await this.loadTrendsAndReport(targetId, this.data.reportRange);
        else await this.loadRoster();
      } else if (this.data.tab === 'manage' && this.data.isAdmin) await this.loadStaff();
      else if (this.data.learner) {
        this.ensureSyncStore().invalidateStudent(this.data.learner.id, [this.data.day]);
        await this.loadDay(this.data.learner);
      } else if (coachToken()) {
        await this.loadRoster();
      }
    });
  },

  payload() {
    const { learner, state, day } = this.data;
    const bucket = this.currentBucket();
    if (!learner || !state?.plan || state.feedback) throw new Error('当前计划不可编辑');
    return {
      student: learner.id,
      day,
      plan: bucket?.planId ?? state.plan.id,
      rev: bucket?.workoutRev ?? state.workout?.rev ?? 0,
    };
  },

  // Preserved public save() contract for tests & explicit flush callers
  async save() {
    const bucket = this.currentBucket();
    if (!bucket || bucket.editSeq <= bucket.acknowledgedSeq) return;
    const ok = await this.ensureSyncStore().flush(bucket);
    if (!ok) {
      throw new Error(bucket.syncError || '同步失败');
    }
  },

  retrySync() {
    const bucket = this.currentBucket();
    if (!bucket) return;
    void this.ensureSyncStore().flush(bucket).then(ok => {
      if (ok) {
        vibrateLight();
        notify('已同步');
      }
    });
  },

  resolveConflict(event: WechatMiniprogram.Tap<{ choice: 'cloud' | 'local' }>) {
    const bucket = this.currentBucket();
    if (!bucket?.conflict) return;
    const choice = event.currentTarget.dataset.choice;
    void (async () => {
      const prompt = choice === 'cloud'
        ? '采用云端最新记录？本机冲突差异将被替换。'
        : '用本机记录覆盖云端进度？';
      if (!await confirmAction(prompt)) return;
      const ok = await this.ensureSyncStore().resolveConflict(bucket, choice);
      if (ok) {
        vibrateLight();
        notify(choice === 'cloud' ? '已采用云端记录' : '已同步本机记录');
      }
    })();
  },

  sync() {
    this.retrySync();
  },

  back() {
    const proceed = async () => {
      if (!await this.ensureCleanBeforeNavigate()) return;
      this.activeBucketKey = '';
      this.setData({
        learner: null, state: null, rows: [], weightTexts: [], dirty: false, draftDirty: false,
        draftStatus: '', conflict: null, syncStatus: 'idle', syncLabel: '', syncError: '',
        settingsOpen: false, adhocOpen: false, pickerOpen: false, testOpen: false, posterOpen: false,
      });
      if (!this.data.busy) void this.run(() => this.loadRoster());
    };
    void proceed();
  },

  // --- Focus Mode / Directory Navigation & Timers ---
  setFloorView(event: WechatMiniprogram.Tap<{ view: FloorViewMode }>) {
    const bucket = this.currentBucket();
    const view = event.currentTarget.dataset.view;
    if (!bucket || bucket.floorView === view) return;
    bucket.floorView = view;
    this.renderBucket(bucket);
  },

  jumpFocus(event: WechatMiniprogram.Tap<{ exercise: number; set?: number }>) {
    const bucket = this.currentBucket();
    if (!bucket || !bucket.state.plan) return;
    const exercise = Number(event.currentTarget.dataset.exercise);
    const items = bucket.state.plan.items;
    const rawSet = event.currentTarget.dataset.set;
    let set: number;
    if (rawSet !== undefined && rawSet !== null && String(rawSet) !== '') {
      set = Number(rawSet);
    } else {
      const pending = (bucket.rows[exercise] ?? []).findIndex(entry => !entry.done);
      set = pending >= 0 ? pending : 0;
    }
    const fromDirectory = bucket.floorView === 'directory';
    bucket.focus = clampPosition(items, bucket.rows, { exercise, set });
    bucket.floorView = 'focus';
    bucket.setTimerDeadline = 0;
    bucket.setTimerPos = null;
    this.renderBucket(bucket);
    if (fromDirectory) wx.pageScrollTo?.({ scrollTop: 0, duration: 0 });
  },

  revealWeightRow() {
    const bucket = this.currentBucket();
    if (!bucket) return;
    this.weightForceShowKey = `${bucket.key}:${bucket.planId}:${bucket.focus.exercise}:${bucket.focus.set}`;
    this.renderBucket(bucket);
  },

  toggleWeightUnit(event: WechatMiniprogram.Tap<FlowPosition>) {
    const bucket = this.currentBucket();
    if (!bucket || bucket.state.feedback || bucket.structuralPending || bucket.conflict) return;
    const ex = Number(event.currentTarget.dataset.exercise);
    const set = Number(event.currentTarget.dataset.set);
    const entry = bucket.rows[ex]?.[set];
    if (!entry) return;
    const toKg = entry.unit === 'lb';
    const nextUnit: SetLogUnit = toKg ? 'kg' : 'lb';
    const factor = toKg ? LB_TO_KG : 1 / LB_TO_KG;
    const nextWeight = entry.weight == null ? null : Number((entry.weight * factor).toFixed(1));
    if (nextWeight != null && nextWeight > 2000) return notify('换算后超出 2000 上限');
    this.ensureSyncStore().applyEdit(bucket, (rows, weightTexts) => {
      rows[ex][set] = { ...rows[ex][set], weight: nextWeight, unit: nextUnit };
      weightTexts[ex][set] = nextWeight == null ? '' : String(nextWeight);
    });
  },

  applyToRemaining() {
    const bucket = this.currentBucket();
    if (!bucket || bucket.state.feedback || bucket.structuralPending || bucket.conflict) return;
    const { exercise, set } = bucket.focus;
    const current = bucket.rows[exercise]?.[set];
    if (!current) return;
    let updatedCount = 0;
    this.ensureSyncStore().applyEdit(bucket, (rows, weightTexts) => {
      rows[exercise] = rows[exercise].map((entry, idx) => {
        if (idx > set && !entry.done) {
          updatedCount++;
          weightTexts[exercise][idx] = current.weight == null ? '' : String(current.weight);
          return { ...entry, weight: current.weight, unit: current.unit };
        }
        return entry;
      });
    });
    notify(updatedCount > 0 ? `已套用到后续 ${updatedCount} 个未完成组` : '后续组均已完成');
  },

  toggleRestPause() {
    const bucket = this.currentBucket();
    if (!bucket) return;
    if (bucket.restPausedRemaining > 0) {
      bucket.restDeadline = Date.now() + bucket.restPausedRemaining * 1000;
      bucket.restPausedRemaining = 0;
    } else if (bucket.restDeadline > 0) {
      bucket.restPausedRemaining = Math.max(1, Math.ceil((bucket.restDeadline - Date.now()) / 1000));
      bucket.restDeadline = 0;
    }
    this.refreshClockView();
  },

  skipRest() {
    const bucket = this.currentBucket();
    if (!bucket) return;
    bucket.restDeadline = 0;
    bucket.restPausedRemaining = 0;
    this.refreshClockView();
  },

  toggleSetTimer() {
    const bucket = this.currentBucket();
    if (!bucket || !bucket.state.plan) return;
    if (bucket.setTimerDeadline > 0) {
      bucket.setTimerDeadline = 0;
      bucket.setTimerPos = null;
      this.refreshClockView();
      return;
    }
    const { exercise, set } = bucket.focus;
    const move = bucket.state.plan.items[exercise];
    const entry = bucket.rows[exercise]?.[set];
    const sec = Math.max(1, Number(entry?.reps || move?.qty || 30));
    bucket.setTimerDeadline = Date.now() + sec * 1000;
    bucket.setTimerPos = { exercise, set };
    this.refreshClockView();
  },

  // --- Floor Live Structure Mutations (+ 加一组 / 删多余组 / 删临场动作 / 清空单临场实绩) ---
  floorAddSet(event: WechatMiniprogram.Tap<{ exercise: number }>) {
    const bucket = this.currentBucket();
    const exerciseIndex = Number(event.currentTarget.dataset.exercise);
    const item = bucket?.state.plan?.items[exerciseIndex];
    if (!bucket || !item || bucket.state.feedback) return;
    void (async () => {
      try {
        await this.ensureSyncStore().runStructural(bucket, async fresh => {
          const target = fresh.state.plan?.items[exerciseIndex];
          if (!target || !fresh.state.plan) return;
          const res = await coachRequest<FloorProgressResponse>('floor/mutate', {
            student: fresh.studentId,
            day: fresh.day,
            plan: fresh.planId,
            rev: fresh.planRev,
            workoutRev: fresh.workoutRev,
            exerciseIndex,
            ...(target.id ? { exerciseId: target.id } : {}),
            op: 'add_set',
          });
          const nextSet = Math.max(0, (res.plan.items[exerciseIndex]?.sets ?? 1) - 1);
          this.ensureSyncStore().applyFloorResult(fresh, res, { exercise: exerciseIndex, set: nextSet });
          vibrateLight();
          notify('已加一组');
        });
      } catch (err) {
        notify(errorText(err));
      }
    })();
  },

  floorRemoveSet(event: WechatMiniprogram.Tap<{ exercise: number; set: number }>) {
    const bucket = this.currentBucket();
    const exerciseIndex = Number(event.currentTarget.dataset.exercise);
    const setIndex = Number(event.currentTarget.dataset.set);
    const item = bucket?.state.plan?.items[exerciseIndex];
    if (!bucket || !item || bucket.state.feedback) return;
    void (async () => {
      if (!await confirmAction(`删除「${item.name}」第 ${setIndex + 1} 组？`)) return;
      try {
        await this.ensureSyncStore().runStructural(bucket, async fresh => {
          const target = fresh.state.plan?.items[exerciseIndex];
          if (!target || !fresh.state.plan) return;
          const res = await coachRequest<FloorProgressResponse>('floor/mutate', {
            student: fresh.studentId,
            day: fresh.day,
            plan: fresh.planId,
            rev: fresh.planRev,
            workoutRev: fresh.workoutRev,
            exerciseIndex,
            ...(target.id ? { exerciseId: target.id } : {}),
            op: 'remove_set',
            setIndex,
          });
          const clampedSet = Math.max(0, Math.min(setIndex, (res.plan.items[exerciseIndex]?.sets ?? 1) - 1));
          this.ensureSyncStore().applyFloorResult(fresh, res, { exercise: exerciseIndex, set: clampedSet });
          notify('已删除该组');
        });
      } catch (err) {
        notify(errorText(err));
      }
    })();
  },

  floorRemoveExercise(event: WechatMiniprogram.Tap<{ exercise: number }>) {
    const bucket = this.currentBucket();
    const exerciseIndex = Number(event.currentTarget.dataset.exercise);
    const item = bucket?.state.plan?.items[exerciseIndex];
    if (!bucket || !item || !item.adHoc || bucket.state.feedback) return;
    void (async () => {
      if (!await confirmAction(`删除误加的临场动作「${item.name}」？`)) return;
      try {
        await this.ensureSyncStore().runStructural(bucket, async fresh => {
          const target = fresh.state.plan?.items[exerciseIndex];
          if (!target || !fresh.state.plan) return;
          const res = await coachRequest<FloorProgressResponse>('floor/mutate', {
            student: fresh.studentId,
            day: fresh.day,
            plan: fresh.planId,
            rev: fresh.planRev,
            workoutRev: fresh.workoutRev,
            exerciseIndex,
            ...(target.id ? { exerciseId: target.id } : {}),
            op: 'remove_exercise',
          });
          const nextEx = Math.max(0, Math.min(exerciseIndex, res.plan.items.length - 1));
          this.ensureSyncStore().applyFloorResult(fresh, res, { exercise: nextEx, set: 0 });
          notify('已移除临场动作');
        });
      } catch (err) {
        notify(errorText(err));
      }
    })();
  },

  resetSingleAdhocLogs() {
    const bucket = this.currentBucket();
    if (!bucket || bucket.state.feedback || bucket.state.plan?.kind !== 'adhoc') return;
    const ex = bucket.focus.exercise;
    const move = bucket.state.plan.items[ex];
    if (!move) return;
    void (async () => {
      if (!await confirmAction(`清空「${move.name}」已填实绩？若想改练其他动作，可先点「+ 记动作」再删此项。`)) return;
      this.ensureSyncStore().applyEdit(bucket, (rows, weightTexts) => {
        rows[ex] = rows[ex].map(entry => ({ ...entry, done: false, weight: null, reps: null }));
        weightTexts[ex] = rows[ex].map(() => '');
      }, { immediate: true });
      notify('已清空实绩');
    })();
  },

  // --- Unified Smart Exercise Picker (Shared by Floor Ad-Hoc & Daily Plan Editor) ---
  rebuildCatalogIndex(roster: Roster, recentNames: readonly string[]) {
    this.catalogIndex = buildCatalogIndex(
      this.catalogItems,
      roster.customExercises ?? [],
      roster.moves ?? [],
      recentNames,
    );
  },

  async ensureCoachCatalogLoaded() {
    const roster = this.data.roster;
    const gymId = roster?.activeGym?.id;
    if (!roster || !gymId) return;
    if (this.catalogGymId === gymId && this.catalogItems.length > 0) return;
    this.setData({ catalogLoading: true });
    try {
      const fetched = await fetchCoachCatalog(
        gymId,
        this.catalogGymId === gymId && this.catalogVersion
          ? { catalogVersion: this.catalogVersion, catalog: this.catalogItems }
          : null,
      );
      this.catalogGymId = gymId;
      this.catalogVersion = fetched.catalogVersion;
      this.catalogItems = fetched.catalog;
      const mergedRoster: Roster = {
        ...roster,
        customExercises: fetched.customExercises,
        moves: Array.from(new Set([...roster.moves, ...fetched.customExercises.map(e => e.name)])),
      };
      this.rebuildCatalogIndex(mergedRoster, this.data.state?.recentExerciseNames ?? []);
      this.setData({ roster: mergedRoster });
      if (this.data.pickerOpen) {
        this.refreshPickerMatches(this.data.pickerQuery, this.data.pickerGroup);
      }
    } catch {
      // Fallback gracefully to roster.moves + roster.customExercises already in memory
    } finally {
      this.setData({ catalogLoading: false });
    }
  },

  refreshPickerMatches(query: string, group: PickerGroup, selected?: PickerSelection[]) {
    const chosen = selected ?? this.data.pickerSelected;
    const { matches, canUseFreeText } = filterPickerItems(this.catalogIndex, {
      query,
      group,
      selectedNames: chosen.map(s => s.name),
      limit: 24,
    });
    this.setData({
      pickerMatches: matches,
      pickerCanUseFreeText: canUseFreeText,
    });
  },

  openPicker(mode: 'floor' | 'plan', preselectName?: string) {
    const roster = this.data.roster;
    if (roster) {
      this.rebuildCatalogIndex(roster, this.data.state?.recentExerciseNames ?? []);
    }
    const defaultSets = mode === 'floor' ? 1 : 3;
    const initialSelected: PickerSelection[] = [];
    if (preselectName) {
      const found = this.catalogIndex.find(item => item.name === preselectName);
      initialSelected.push({
        name: preselectName,
        sets: defaultSets,
        loadUnit: found?.defaultLoadUnit ?? inferLoadUnit(preselectName),
        unit: found?.defaultUnit ?? inferExerciseUnit(preselectName),
        muscles: found?.muscles ?? [],
        isCustomFreeText: !found,
      });
    }
    this.setData({
      pickerOpen: true,
      pickerMode: mode,
      pickerQuery: '',
      pickerGroup: '全部',
      pickerFreeMuscle: '',
      pickerSelected: initialSelected,
      adhocOpen: false,
      testOpen: false,
      settingsOpen: false,
      shiftOpen: false,
    }, () => {
      if (this.data.pickerOpen) wx.pageScrollTo?.({ scrollTop: 0, duration: 0 });
    });
    this.refreshPickerMatches('', '全部', initialSelected);
    void this.ensureCoachCatalogLoaded();
  },

  openFloorPicker() {
    if (this.data.state?.feedback) return;
    this.openPicker('floor');
  },

  openPlanPicker() {
    if (this.data.state?.feedback) return;
    this.openPicker('plan');
  },

  closePicker() {
    this.setData({ pickerOpen: false, pickerQuery: '', pickerSelected: [], pickerFreeMuscle: '' });
  },

  pickPickerGroup(event: WechatMiniprogram.Tap<{ group: PickerGroup }>) {
    const group = event.currentTarget.dataset.group;
    this.setData({ pickerGroup: group });
    this.refreshPickerMatches(this.data.pickerQuery, group);
  },

  pickFreeMuscle(event: WechatMiniprogram.Tap<{ muscle: string }>) {
    const muscle = event.currentTarget.dataset.muscle;
    this.setData({ pickerFreeMuscle: this.data.pickerFreeMuscle === muscle ? '' : muscle });
  },

  togglePickerOption(event: WechatMiniprogram.Tap<{ name: string }>) {
    const name = event.currentTarget.dataset.name;
    const current = this.data.pickerSelected;
    const exists = current.some(item => item.name === name);
    let next: PickerSelection[];
    if (exists) {
      next = current.filter(item => item.name !== name);
    } else {
      const found = this.catalogIndex.find(item => item.name === name);
      next = [
        ...current,
        {
          name,
          sets: this.data.pickerMode === 'floor' ? 1 : 3,
          loadUnit: found?.defaultLoadUnit ?? inferLoadUnit(name),
          unit: found?.defaultUnit ?? inferExerciseUnit(name),
          muscles: found?.muscles ?? [],
          isCustomFreeText: !found,
        },
      ];
    }
    this.setData({ pickerSelected: next });
    this.refreshPickerMatches(this.data.pickerQuery, this.data.pickerGroup, next);
  },

  pickFreeTextExercise() {
    const name = this.data.pickerQuery.trim();
    if (!name) return;
    if (name.length > 60) return notify('动作名称最多 60 字');
    const exists = this.data.pickerSelected.some(item => item.name === name);
    if (exists) return;
    const muscles = this.data.pickerFreeMuscle ? [this.data.pickerFreeMuscle] : [];
    const next: PickerSelection[] = [
      ...this.data.pickerSelected,
      {
        name,
        sets: this.data.pickerMode === 'floor' ? 1 : 3,
        loadUnit: inferLoadUnit(name),
        unit: inferExerciseUnit(name),
        muscles,
        isCustomFreeText: true,
      },
    ];
    this.setData({ pickerSelected: next, pickerQuery: '', pickerFreeMuscle: '' });
    this.refreshPickerMatches('', this.data.pickerGroup, next);
  },

  quickStartRecentExercise(event: WechatMiniprogram.Tap<{ name: string }>) {
    const name = event.currentTarget.dataset.name;
    if (!name || this.data.state?.feedback) return;
    const found = this.catalogIndex.find(item => item.name === name);
    const selection: PickerSelection = {
      name,
      sets: 1,
      loadUnit: found?.defaultLoadUnit ?? inferLoadUnit(name),
      unit: found?.defaultUnit ?? inferExerciseUnit(name),
      muscles: found?.muscles ?? [],
      isCustomFreeText: !found,
    };
    void this.submitFloorSelections([selection]);
  },

  adjustPickerSelection(event: WechatMiniprogram.Tap<{ index: number; delta?: number; toggle?: 'load' | 'unit' | 'remove' }>) {
    const idx = Number(event.currentTarget.dataset.index);
    const { delta, toggle } = event.currentTarget.dataset;
    const current = this.data.pickerSelected;
    if (!current[idx]) return;
    let next: PickerSelection[];
    if (toggle === 'remove') {
      next = current.filter((_, i) => i !== idx);
    } else if (toggle === 'load') {
      const order: Array<Exclude<LoadUnit, '%1RM'>> = ['kg', '自重', 'lb'];
      const cur = current[idx].loadUnit;
      const nextLoad = order[(order.indexOf(cur) + 1) % order.length];
      next = current.map((item, i) => (i === idx ? { ...item, loadUnit: nextLoad } : item));
    } else if (toggle === 'unit') {
      next = current.map((item, i) => (i === idx ? { ...item, unit: item.unit === '次' ? '秒' : '次' } : item));
    } else {
      const sets = Math.max(1, Math.min(30, current[idx].sets + Number(delta || 0)));
      next = current.map((item, i) => (i === idx ? { ...item, sets } : item));
    }
    this.setData({ pickerSelected: next });
    this.refreshPickerMatches(this.data.pickerQuery, this.data.pickerGroup, next);
  },

  confirmPicker() {
    let list = [...this.data.pickerSelected];
    // If user typed a free-text name and directly hit confirm without tapping add first
    if (!list.length && this.data.pickerQuery.trim()) {
      const name = this.data.pickerQuery.trim();
      const found = this.catalogIndex.find(item => item.name === name);
      list = [{
        name,
        sets: this.data.pickerMode === 'floor' ? 1 : 3,
        loadUnit: found?.defaultLoadUnit ?? inferLoadUnit(name),
        unit: found?.defaultUnit ?? inferExerciseUnit(name),
        muscles: this.data.pickerFreeMuscle ? [this.data.pickerFreeMuscle] : (found?.muscles ?? []),
        isCustomFreeText: !found,
      }];
    }
    if (!list.length) return notify('请先选择或输入至少一个动作');
    if (this.data.pickerMode === 'floor') {
      void this.submitFloorSelections(list);
    } else {
      void this.submitPlanSelections(list);
    }
  },

  async submitFloorSelections(selections: PickerSelection[]) {
    const bucket = this.currentBucket();
    if (!bucket || bucket.state.feedback) return;
    // P1-5: Explicitly submit blank uncompleted setLogs so coach lands straight in Focus Mode to record
    const entries: AdHocEntry[] = selections.map(sel => ({
      name: sel.name,
      unit: sel.unit,
      loadUnit: sel.loadUnit,
      ...(sel.muscles.length ? { muscles: sel.muscles } : {}),
      setLogs: Array.from({ length: sel.sets }, () => ({
        done: false,
        weight: null,
        unit: sel.loadUnit === 'lb' ? 'lb' : 'kg',
        reps: null,
      })),
    }));

    try {
      await this.ensureSyncStore().runStructural(bucket, async fresh => {
        const hadPlan = Boolean(fresh.state.plan);
        const startIdx = fresh.state.plan?.items.length ?? 0;
        let res: FloorProgressResponse;
        if (!hadPlan) {
          res = await coachRequest<FloorProgressResponse>('adhoc/save', {
            student: fresh.studentId,
            day: fresh.day,
            plan: null,
            rev: 0,
            workoutRev: 0,
            entries,
            confirm: false,
          });
        } else {
          res = await coachRequest<FloorProgressResponse>('floor/append', {
            student: fresh.studentId,
            day: fresh.day,
            plan: fresh.planId,
            rev: fresh.planRev,
            workoutRev: fresh.workoutRev,
            entries,
          });
        }
        // Merge any newly created free-text names into local roster & catalog index
        const roster = this.data.roster;
        if (roster) {
          let changed = false;
          const nextMoves = [...roster.moves];
          const nextCustom = [...roster.customExercises];
          for (const sel of selections) {
            if (!nextMoves.includes(sel.name)) {
              nextMoves.unshift(sel.name);
              changed = true;
            }
            if (sel.isCustomFreeText && !nextCustom.some(c => c.name === sel.name)) {
              nextCustom.unshift({
                id: 'local-' + sel.name,
                gymId: roster.activeGym?.id ?? 0,
                createdBy: roster.user.id,
                name: sel.name,
                category: 'custom',
                muscles: sel.muscles,
                equipment: [],
                notes: '',
                created: new Date().toISOString(),
                custom: true,
              });
              changed = true;
            }
          }
          if (changed) {
            const updatedRoster: Roster = { ...roster, moves: nextMoves, customExercises: nextCustom };
            this.rebuildCatalogIndex(updatedRoster, fresh.state.recentExerciseNames ?? []);
            this.setData({ roster: updatedRoster });
          }
        }
        fresh.floorView = 'focus';
        this.ensureSyncStore().applyFloorResult(fresh, res, { exercise: startIdx, set: 0 });
        this.setData({ pickerOpen: false, pickerQuery: '', pickerSelected: [], pickerFreeMuscle: '' });
        vibrateLight();
        notify(`已加入 ${selections.length} 个动作`);
      });
    } catch (err) {
      notify(errorText(err));
    }
  },

  async submitPlanSelections(selections: PickerSelection[]) {
    const roster = this.data.roster;
    if (!roster) return;
    const knownNames = new Set(roster.moves);
    const toCreate = selections.filter(sel => !knownNames.has(sel.name));
    if (toCreate.length) {
      try {
        for (const sel of toCreate) {
          await coachRequest('exercises', { name: sel.name, muscles: sel.muscles, notes: '' });
          knownNames.add(sel.name);
        }
        const nextMoves = [...toCreate.map(s => s.name), ...roster.moves];
        const updatedRoster: Roster = { ...roster, moves: nextMoves };
        this.rebuildCatalogIndex(updatedRoster, this.data.state?.recentExerciseNames ?? []);
        this.setData({ roster: updatedRoster });
      } catch (err) {
        notify(errorText(err));
        return;
      }
    }
    const added: DraftItemView[] = selections.map(sel => ({
      _cid: makeDraftCid(),
      name: sel.name,
      sets: sel.sets,
      qty: sel.unit === '秒' ? 30 : 10,
      qtyText: sel.unit === '秒' ? '30' : '10',
      unit: sel.unit,
      loadUnit: sel.loadUnit,
      load: null,
      targetRpe: 8,
      restSec: 90,
      cue: '',
      loadText: '',
      rpeText: '8',
      restText: '90',
      structureBadges: [],
    }));
    this.setData({
      draftItems: [...this.data.draftItems, ...added],
      pickerOpen: false,
      pickerQuery: '',
      pickerSelected: [],
      pickerFreeMuscle: '',
    });
    this.markDraftEdited();
    notify(`已加入 ${added.length} 个动作`);
  },

  toggleHighlights() {
    this.setData({ highlightsOpen: !this.data.highlightsOpen });
  },

  // --- Student Quick Settings Drawer ---
  toggleSettings() {
    this.setData({
      settingsOpen: !this.data.settingsOpen,
      adhocOpen: false,
      pickerOpen: false,
      testOpen: false,
      shiftOpen: false,
    });
  },

  toggleEditMinor() {
    this.setData({ editMinor: !this.data.editMinor });
  },

  toggleEditGoalTag(event: WechatMiniprogram.Tap<{ tag: string }>) {
    const tag = event.currentTarget.dataset.tag;
    const current = this.data.editGoalTags;
    if (current.includes(tag)) {
      const next = current.filter(item => item !== tag);
      this.setData({ editGoalTags: next, editGoalTagOptions: buildGoalTagOptions(next) });
      return;
    }
    if (current.length >= 2) {
      return notify('训练目标标签最多选 2 个');
    }
    const next = [...current, tag];
    this.setData({ editGoalTags: next, editGoalTagOptions: buildGoalTagOptions(next) });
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
      if (!await this.ensureCleanBeforeNavigate()) return;
      const updatedMeta = await coachRequest<{ profileRev?: number }>('student/update', {
        student: learner.id,
        name,
        weeklyGoal,
        profileRev: learner.profileRev,
      });
      const existingProfile = this.data.state?.studentProfile;
      await coachRequest('profile', {
        student: learner.id,
        weeklyGoal,
        rev: updatedMeta.profileRev ?? learner.profileRev,
        profile: {
          ...(existingProfile ?? {}),
          weightKg,
          isMinor: this.data.editMinor,
          reportRecipient: this.data.editMinor ? 'guardian' : '',
          goalTags: this.data.editGoalTags,
          primaryGoal: this.data.editPrimaryGoal.trim(),
        },
      });
      if (!learner.isSubstitute && this.data.substituteOptions.length) {
        const coachUserIds = this.data.substituteOptions.filter(o => o.selected).map(o => o.id);
        await coachRequest('student/coaches', { student: learner.id, coachUserIds });
      }
      this.ensureSyncStore().invalidateStudent(learner.id);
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
      this.ensureSyncStore().invalidateStudent(learner.id);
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
      this.ensureSyncStore().invalidateStudent(learner.id);
      await this.loadRoster();
      notify('已归档学员');
    });
  },

  // --- Daily Plan / Lossless Draft Editor with Independent Auto-Save Queue (P0-5) ---
  cancelDraftTimer() {
    if (this.draftDebounceTimer) {
      clearTimeout(this.draftDebounceTimer);
      this.draftDebounceTimer = null;
    }
  },

  markDraftEdited() {
    this.draftEditSeq += 1;
    const items = this.data.draftItems;
    if (!items.length) {
      this.cancelDraftTimer();
      this.setData({
        draftDirty: true,
        draftStatus: this.data.state?.draft ? '动作已移空，可点「清草稿」或继续添加' : '',
        draftStatusTone: 'muted',
      });
      return;
    }
    const validation = validateDraftItemsStrict(items);
    if (!validation.ok) {
      this.cancelDraftTimer();
      this.setData({
        draftDirty: true,
        draftStatus: validation.reason,
        draftStatusTone: 'orange',
      });
      return;
    }
    this.setData({
      draftDirty: true,
      draftStatus: '待自动保存…',
      draftStatusTone: 'muted',
    });
    this.cancelDraftTimer();
    this.draftDebounceTimer = setTimeout(() => {
      this.draftDebounceTimer = null;
      void this.flushDraftAutoSave();
    }, DRAFT_DEBOUNCE_MS);
  },

  flushDraftAutoSave(): Promise<boolean> {
    this.cancelDraftTimer();
    if (this.draftEditSeq <= this.draftAckSeq) return Promise.resolve(true);
    if (this.draftWritePromise) {
      return this.draftWritePromise.then(() => {
        if (this.draftEditSeq > this.draftAckSeq && this.data.draftStatusTone !== 'orange' && this.data.draftStatusTone !== 'red') {
          return this.flushDraftAutoSave();
        }
        return this.draftEditSeq <= this.draftAckSeq;
      });
    }

    const runner = (async (): Promise<boolean> => {
      while (this.draftEditSeq > this.draftAckSeq) {
        const learner = this.data.learner;
        const state = this.data.state;
        const day = this.data.day;
        if (!learner || !state || state.feedback) return true;
        if (!this.data.draftItems.length) {
          this.setData({
            draftStatus: state.draft ? '动作已移空，可点「清草稿」或继续添加' : '',
            draftStatusTone: 'muted',
          });
          return false;
        }
        const validation = validateDraftItemsStrict(this.data.draftItems);
        if (!validation.ok) {
          this.setData({ draftStatus: validation.reason, draftStatusTone: 'orange' });
          return false;
        }
        const frozenSeq = this.draftEditSeq;
        const frozenStudentId = learner.id;
        const frozenDay = day;
        const frozenCids = this.data.draftItems.map(item => item._cid);
        const frozenRev = state.draft?.rev ?? 0;

        this.setData({ draftStatus: '自动保存中…', draftStatusTone: 'muted' });
        try {
          const saved = await coachRequest<{ rev: number; items: ExerciseItem[] }>('draft', {
            student: frozenStudentId,
            day: frozenDay,
            rev: frozenRev,
            items: validation.items,
          });
          // Guard against navigation while request was in flight
          if (this.data.learner?.id !== frozenStudentId || this.data.day !== frozenDay) {
            return true;
          }
          // Backfill stable server IDs onto current draftItems by _cid without clobbering active typing (P0-5)
          const idByCid = new Map<string, string>();
          frozenCids.forEach((cid, idx) => {
            const id = saved.items[idx]?.id;
            if (id) idByCid.set(cid, id);
          });
          const nextDraftItems = this.data.draftItems.map(item => {
            const serverId = idByCid.get(item._cid);
            return serverId && item.id !== serverId ? { ...item, id: serverId } : item;
          });
          const nextState: DayState = {
            ...this.data.state!,
            draft: { rev: saved.rev, items: saved.items },
          };
          const bucket = this.currentBucket();
          if (bucket && bucket.studentId === frozenStudentId && bucket.day === frozenDay) {
            bucket.state = nextState;
          }
          if (this.draftEditSeq === frozenSeq) {
            this.draftAckSeq = frozenSeq;
            this.setData({
              state: nextState,
              draftItems: nextDraftItems,
              draftDirty: false,
              draftStatus: '草稿已自动保存',
              draftStatusTone: 'green',
            });
            return true;
          }
          // Newer edits arrived while saving: persist updated rev & IDs and loop
          this.setData({ state: nextState, draftItems: nextDraftItems });
        } catch (err) {
          if (this.data.learner?.id === frozenStudentId && this.data.day === frozenDay) {
            this.setData({
              draftStatus: '草稿保存失败：' + errorText(err),
              draftStatusTone: 'red',
            });
          }
          return false;
        }
      }
      return true;
    })();

    this.draftWritePromise = runner.finally(() => {
      this.draftWritePromise = null;
    });
    return this.draftWritePromise;
  },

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
    this.openPlanPicker();
  },

  appendDraftMove(name: string) {
    const found = this.catalogIndex.find(item => item.name === name);
    const loadUnit = found?.defaultLoadUnit ?? inferLoadUnit(name);
    const unit = found?.defaultUnit ?? inferExerciseUnit(name);
    const qty = unit === '秒' ? 30 : 10;
    const nextItem: DraftItemView = {
      _cid: makeDraftCid(),
      name,
      sets: 3,
      qty,
      qtyText: String(qty),
      unit,
      loadUnit,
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
      addMoveOpen: false,
      addMoveSearch: '',
      addMoveCanCreate: false,
    });
    this.markDraftEdited();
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
    this.setData({ draftItems: items });
    this.markDraftEdited();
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
          ...(raw.trim() && /^\d+$/.test(raw.trim()) && parsed >= 1 ? { qty: parsed } : {}),
        };
      }
      return { ...item, [fieldKey]: raw };
    });
    this.setData({ draftItems: items });
    this.markDraftEdited();
  },

  toggleDraftUnit(event: WechatMiniprogram.Tap<{ index: number }>) {
    const idx = Number(event.currentTarget.dataset.index);
    const items = this.data.draftItems.map((item, i) =>
      i === idx ? { ...item, unit: (item.unit === '次' ? '秒' : '次') as ExerciseUnit } : item,
    );
    this.setData({ draftItems: items });
    this.markDraftEdited();
  },

  cycleDraftLoadUnit(event: WechatMiniprogram.Tap<{ index: number }>) {
    const idx = Number(event.currentTarget.dataset.index);
    const order: LoadUnit[] = ['kg', '自重', 'lb', '%1RM'];
    const items = this.data.draftItems.map((item, i) => {
      if (i !== idx) return item;
      const next = order[(order.indexOf(item.loadUnit || 'kg') + 1) % order.length];
      return { ...item, loadUnit: next, loadText: next === '自重' ? '' : item.loadText };
    });
    this.setData({ draftItems: items });
    this.markDraftEdited();
  },

  moveDraftItem(event: WechatMiniprogram.Tap<{ index: number; delta: number }>) {
    const idx = Number(event.currentTarget.dataset.index);
    const target = idx + Number(event.currentTarget.dataset.delta);
    const list = [...this.data.draftItems];
    if (target < 0 || target >= list.length) return;
    [list[idx], list[target]] = [list[target], list[idx]];
    this.setData({ draftItems: list });
    this.markDraftEdited();
  },

  removeDraftItem(event: WechatMiniprogram.Tap<{ index: number }>) {
    const idx = Number(event.currentTarget.dataset.index);
    this.setData({
      draftItems: this.data.draftItems.filter((_, i) => i !== idx),
    });
    this.markDraftEdited();
  },

  saveDraft(event: WechatMiniprogram.Tap<{ publish?: string }>) {
    const publishNow = event.currentTarget.dataset.publish === '1';
    const { learner, day, state, draftItems } = this.data;
    if (!learner || !state) return;
    if (!draftItems.length) return notify('请先添加至少一个动作');
    void this.run(async () => {
      this.cancelDraftTimer();
      if (this.draftWritePromise) await this.draftWritePromise;
      const validation = validateDraftItemsStrict(this.data.draftItems);
      if (!validation.ok) throw new Error(validation.reason);

      let latestRev = this.data.state?.draft?.rev ?? 0;
      if (this.draftEditSeq > this.draftAckSeq || !this.data.state?.draft) {
        const saved = await coachRequest<{ rev: number; items: ExerciseItem[] }>('draft', {
          student: learner.id,
          day,
          rev: latestRev,
          items: validation.items,
        });
        latestRev = saved.rev;
        this.draftAckSeq = this.draftEditSeq;
      }
      if (publishNow) {
        await coachRequest('publish', { student: learner.id, day, rev: latestRev });
        vibrateLight();
      }
      this.ensureSyncStore().invalidateStudent(learner.id, [day]);
      await this.loadDay(learner);
      notify(publishNow ? '计划已发布' : '草稿已保存');
    });
  },

  clearDraft() {
    const { learner, day, state } = this.data;
    if (!learner || !state?.draft) return;
    void this.run(async () => {
      if (!await confirmAction('清空当日未发布草稿？')) return;
      this.cancelDraftTimer();
      if (this.draftWritePromise) await this.draftWritePromise;
      const latestRev = this.data.state?.draft?.rev ?? state.draft!.rev;
      await coachRequest('draft/delete', { student: learner.id, day, rev: latestRev });
      this.ensureSyncStore().invalidateStudent(learner.id, [day]);
      await this.loadDay(learner);
      notify('草稿已清空');
    });
  },

  pickCopyDay(event: WechatMiniprogram.Input) {
    this.setData({ copyFromDay: event.detail.value });
  },

  copyHistoryDay() {
    const { learner, day, copyFromDay } = this.data;
    if (!learner || !copyFromDay) return;
    void this.run(async () => {
      this.cancelDraftTimer();
      if (this.draftWritePromise) await this.draftWritePromise;
      await coachRequest('draft/copy', {
        student: learner.id,
        sourceDay: copyFromDay,
        targetDay: day,
        rev: this.data.state?.draft?.rev ?? 0,
      });
      this.ensureSyncStore().invalidateStudent(learner.id, [day]);
      await this.loadDay(learner);
      notify('已复制历史课表到草稿');
    });
  },

  pickTemplateToImport(event: WechatMiniprogram.Input) {
    const idx = Number(event.detail.value);
    const tpl = this.data.templates[idx];
    const { learner, day } = this.data;
    if (!tpl || !learner) return;
    this.setData({ templatePickIndex: idx });
    void this.run(async () => {
      this.cancelDraftTimer();
      if (this.draftWritePromise) await this.draftWritePromise;
      await coachRequest('draft/import-template', {
        student: learner.id,
        day,
        templateId: tpl.id,
        rev: this.data.state?.draft?.rev ?? 0,
      });
      this.ensureSyncStore().invalidateStudent(learner.id, [day]);
      await this.loadDay(learner);
      notify(`已导入模板「${tpl.name}」`);
    });
  },

  saveAsTemplate() {
    const { learner, day, saveTplName } = this.data;
    const name = saveTplName.trim();
    if (!learner || !name) return notify('请先填写模板名称');
    void this.run(async () => {
      const saved = await this.flushDraftAutoSave();
      if (!saved) throw new Error(this.data.draftStatus || '请先修正并保存当日草稿');
      if (!this.data.state?.draft) throw new Error('请先编辑当日草稿，再存为模板');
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

  // --- Editorial Trends & WYSIWYG Report (Shared by Top-level Report Tab & Student Sub-Tab) ---
  activeReportStudentId(): number {
    return this.data.tab === 'report'
      ? this.data.reportStudentId
      : (this.data.learner?.id ?? this.data.reportStudentId);
  },

  async loadTrendsAndReport(studentId: number, range: ReportRange) {
    const seq = ++this.reportRequestSeq;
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
    if (seq !== this.reportRequestSeq) return;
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
    const targetId = this.activeReportStudentId();
    if (!targetId) return;
    const range = event.currentTarget.dataset.range;
    this.setData({
      reportRange: range,
      reportRangeIndex: Math.max(0, RANGE_ORDER.indexOf(range)),
      posterOpen: false,
      reportNote: '',
    });
    if (range !== 'custom') {
      void this.run(() => this.loadTrendsAndReport(targetId, range));
    }
  },

  pickReportCustomDate(event: WechatMiniprogram.Input<{ key: 'reportCustomStart' | 'reportCustomEnd' }>) {
    this.setData({ [event.currentTarget.dataset.key]: event.detail.value });
  },

  applyCustomReportRange() {
    const targetId = this.activeReportStudentId();
    const { reportCustomStart, reportCustomEnd } = this.data;
    if (!targetId) return;
    if (!reportCustomStart || !reportCustomEnd || reportCustomEnd < reportCustomStart) {
      return notify('结束日期不能早于开始日期');
    }
    this.setData({ posterOpen: false, reportNote: '' });
    void this.run(() => this.loadTrendsAndReport(targetId, 'custom'));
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
      for (const sid of res.published) {
        this.ensureSyncStore().invalidateStudent(sid, [this.data.distDay]);
      }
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

  // --- Legacy Floor Ad-hoc Compatibility Handlers & Conditioned Assessments ---
  toggleAdhoc() {
    const next = !this.data.adhocOpen;
    this.setData({
      adhocOpen: next,
      pickerOpen: false,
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
      this.ensureSyncStore().invalidateStudent(learner.id, [day]);
      await this.loadDay(learner);
      notify(confirmNow ? '临场记录已确认生效' : '已暂存练中记录');
    });
  },

  appendFloor() {
    const entry = this.buildAdhocEntry();
    if (!entry) return notify('请填写要加记的动作名称');
    void this.run(async () => {
      const bucket = this.currentBucket();
      if (!bucket || !bucket.state.plan) return;
      await this.ensureSyncStore().runStructural(bucket, async fresh => {
        const startIdx = fresh.state.plan?.items.length ?? 0;
        const res = await coachRequest<FloorProgressResponse>('floor/append', {
          student: fresh.studentId,
          day: fresh.day,
          plan: fresh.planId,
          rev: fresh.planRev,
          workoutRev: fresh.workoutRev,
          entry,
        });
        this.ensureSyncStore().applyFloorResult(fresh, res, { exercise: startIdx, set: 0 });
        this.setData({ adhocOpen: false, adhocName: '', adhocLoad: '', adhocReps: '5', adhocNote: '' });
        notify('已加记临场动作');
      });
    });
  },

  toggleTest() {
    this.setData({ testOpen: !this.data.testOpen, adhocOpen: false, pickerOpen: false, settingsOpen: false });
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
      // Refresh recent assessment metrics quietly without dropping unsaved workout edits
      const latest = await coachRequest<DayState>('day?student=' + learner.id + '&day=' + day);
      const bucket = this.currentBucket();
      if (bucket && bucket.studentId === learner.id && bucket.day === day) {
        bucket.state = {
          ...bucket.state,
          recentAssessmentMetrics: latest.recentAssessmentMetrics,
          recentHighlights: latest.recentHighlights,
        };
        this.renderBucket(bucket);
      } else {
        this.showDay(learner, latest);
      }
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

  // --- Zero-Flicker Optimistic Set Edits (NEVER sets global busy!) ---
  change(position: Position, patch: Partial<SetLogEntry>, rawWeight?: string) {
    const bucket = this.currentBucket();
    if (!bucket || bucket.state.feedback || bucket.structuralPending || bucket.conflict) return;
    const ex = Number(position.exercise);
    const set = Number(position.set);
    if (!bucket.rows[ex]?.[set]) return;
    this.ensureSyncStore().applyEdit(bucket, (rows, weightTexts) => {
      rows[ex][set] = { ...rows[ex][set], ...patch };
      if (rawWeight !== undefined) {
        weightTexts[ex][set] = rawWeight;
      } else if ('weight' in patch) {
        weightTexts[ex][set] = patch.weight == null ? '' : String(patch.weight);
      }
    });
  },

  input(event: WechatMiniprogram.Input<Position>) {
    const position = event.currentTarget.dataset;
    const field = position.field ?? 'weight';
    const ex = Number(position.exercise);
    const set = Number(position.set);
    const bucket = this.currentBucket();
    const entry = bucket?.rows[ex]?.[set];
    if (!bucket || !entry) return '';
    const raw = event.detail.value;
    // Excel 261218 #1: kg strictly allows max 1 decimal place (preserve intermediate "20." while typing)
    const valid = field === 'weight'
      ? (entry.unit === 'kg' ? /^\d*(\.\d?)?$/ : /^\d*(\.\d{0,2})?$/).test(raw) && Number(raw || 0) <= 2000
      : /^\d*$/.test(raw) && Number(raw || 0) <= 3600;
    if (!valid) {
      return field === 'weight'
        ? (bucket.weightTexts[ex]?.[set] ?? '')
        : String(entry.reps ?? '');
    }
    const parsed = raw === '' || raw === '.' ? null : Number(raw);
    this.change({ exercise: ex, set, field }, { [field]: parsed }, field === 'weight' ? raw : undefined);
    return raw;
  },

  step(event: WechatMiniprogram.Tap<Position & { delta: number; field?: Field }>) {
    const pos = event.currentTarget.dataset;
    const field: Field = pos.field === 'reps' ? 'reps' : 'weight';
    const ex = Number(pos.exercise);
    const set = Number(pos.set);
    const bucket = this.currentBucket();
    const entry = bucket?.rows[ex]?.[set];
    if (!bucket || !entry) return;
    const current = entry[field] ?? 0;
    const limit = field === 'weight' ? 2000 : 3600;
    const next = Math.min(limit, Math.max(0, current + Number(pos.delta)));
    const rounded = field === 'weight' ? Number(next.toFixed(1)) : Math.round(next);
    this.change({ exercise: ex, set, field }, { [field]: rounded });
  },

  toggle(event: WechatMiniprogram.Tap<FlowPosition>) {
    const bucket = this.currentBucket();
    if (!bucket || !bucket.state.plan || bucket.state.feedback || bucket.structuralPending || bucket.conflict) return;
    const ex = Number(event.currentTarget.dataset.exercise);
    const set = Number(event.currentTarget.dataset.set);
    const entry = bucket.rows[ex]?.[set];
    if (!entry) return;

    const done = !entry.done;
    vibrateLight();
    bucket.setTimerDeadline = 0;
    bucket.setTimerPos = null;
    bucket.restDeadline = 0;
    bucket.restPausedRemaining = 0;

    // 0ms optimistic local toggle + debounced background sync (ZERO global busy flicker!)
    this.ensureSyncStore().applyEdit(bucket, rows => {
      rows[ex][set] = { ...rows[ex][set], done };
    });

    if (done) {
      const items = bucket.state.plan.items;
      const pos = { exercise: ex, set };
      const next = nextTurn(items, bucket.rows, pos);
      const rest = next ? restAfter(items, bucket.rows, pos) : 0;
      if (next && rest > 0) {
        bucket.restDeadline = Date.now() + rest * 1000;
        bucket.restPausedRemaining = 0;
      }
      if (bucket.floorView === 'focus' && next) {
        bucket.focus = next;
      }
      this.renderBucket(bucket);
    }
  },

  finish() {
    void this.run(async () => {
      const bucket = this.currentBucket();
      const learner = this.data.learner;
      if (!bucket || !learner || !bucket.state.plan || bucket.state.feedback) return;
      if (!await confirmAction('确认结束本次训练？提交后立即生效且不能再改组次。')) return;
      await this.ensureSyncStore().runStructural(bucket, async fresh => {
        await coachRequest('feedback', {
          student: fresh.studentId,
          day: fresh.day,
          plan: fresh.planId,
          rev: fresh.workoutRev,
          setLogs: fresh.rows,
        });
        vibrateLight();
        this.ensureSyncStore().invalidateStudent(fresh.studentId, [fresh.day]);
        await this.loadDay(learner);
      });
    });
  },

  choose(event: WechatMiniprogram.Tap<{ index: number }>) {
    const index = Number(event.currentTarget.dataset.index);
    this.setData({
      replacing: this.data.replacing === index ? -1 : index,
      search: '',
      matches: (this.data.roster?.moves ?? []).slice(0, 8),
    });
  },

  find(event: WechatMiniprogram.Input) {
    const search = event.detail.value.trim();
    this.setData({
      search,
      matches: (this.data.roster?.moves ?? []).filter(name => name.includes(search)).slice(0, 12),
    });
  },

  replace(event: WechatMiniprogram.Tap<{ name: string }>) {
    const { name } = event.currentTarget.dataset;
    const index = this.data.replacing;
    const bucket = this.currentBucket();
    const learner = this.data.learner;
    if (!bucket || !learner) return;
    void this.run(async () => {
      if (!await confirmAction('改为「' + name + '」并保留组次、负荷等处方，立即生效？')) return;
      await this.ensureSyncStore().runStructural(bucket, async fresh => {
        await coachRequest('replace-exercise', {
          student: fresh.studentId,
          day: fresh.day,
          plan: fresh.planId,
          rev: fresh.workoutRev,
          workoutRev: fresh.workoutRev,
          index,
          name,
        });
        this.ensureSyncStore().invalidateStudent(fresh.studentId, [fresh.day]);
        await this.loadDay(learner);
        notify(`已换为「${name}」`);
      });
    });
  },

  undoCheck() {
    void this.run(async () => {
      const bucket = this.currentBucket();
      if (!bucket || !this.data.singleCheck || bucket.editSeq > bucket.acknowledgedSeq || bucket.state.feedback) return;
      if (!await confirmAction('撤销当天唯一的完成勾选？已填写的重量、次数和计划均保留。')) return;
      const prevDir = this.data.shiftDir;
      await this.ensureSyncStore().runStructural(bucket, async fresh => {
        const setLogs = fresh.rows.map(row => row.map(entry => ({ ...entry, done: false })));
        const workout = await coachRequest<WorkoutProgress>('workout', {
          student: fresh.studentId,
          day: fresh.day,
          plan: fresh.planId,
          rev: fresh.workoutRev,
          setLogs,
        });
        fresh.workoutRev = workout.rev;
        fresh.rows = workout.setLogs;
        fresh.weightTexts = buildWeightTexts(workout.setLogs);
        fresh.state = { ...fresh.state, workout };
        fresh.editSeq = 0;
        fresh.acknowledgedSeq = 0;
        fresh.syncStatus = 'synced';
        this.renderBucket(fresh, {
          shiftOpen: true,
          shiftDir: prevDir,
          ...shiftOptionsFor(prevDir),
        });
        notify('已撤销勾选');
      });
    });
  },

  toggleShift() {
    this.setData({ shiftOpen: !this.data.shiftOpen, settingsOpen: false, pickerOpen: false });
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
      const { learner, state, day, shiftMode, offset, shiftDir } = this.data;
      if (!learner || !state) return;
      const days = Number(offset);
      if (!Number.isInteger(days) || days < 1 || days > 365) {
        throw new Error('请输入 1–365 之间的整数天数');
      }
      const afterOnly = Boolean(!state.plan || state.feedback || shiftMode === 'later');
      // Flush all pending edits for this student before rescheduling
      await this.ensureSyncStore().flushAllDirty();
      const bucket = this.currentBucket();
      if (bucket && bucket.editSeq > bucket.acknowledgedSeq && !afterOnly) {
        throw new Error('当前有未同步修改，请先处理同步后再调期');
      }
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
      // Invalidate all affected days for this student (P0-3 / P1-6)
      const affectedDays = moves.flatMap(m => [m.from, m.to]);
      this.ensureSyncStore().invalidateStudent(learner.id, affectedDays);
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
