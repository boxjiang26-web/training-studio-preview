import {
  appearanceModes, appearanceAccents, appearanceSummary,
  applyPageChrome, getAppearancePref, watchPageAppearance, themeClassFor, setAppearancePref, resolveEffectiveTheme,
} from '../../utils/theme';
import type { AppearancePref, AccentKey, ThemeMode } from '../../utils/theme';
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
  cleanupBrokenGroups,
  moveExerciseBlock,
  inferExerciseUnit,
  inferLoadUnit,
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
  FloorMutationRequest,
  FloorCancelResponse,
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
  applyActual,
  applyDraftField,
  editedResult,
  groupLabels,
  structureBadgesFor,
  buildBookingViews,
  buildCoachVolumeBars,
  buildEditorialReport,
  buildMonthlyBars,
  describeSetTarget,
  formatOverviewPrs,
  rangeDatesFor,
  shiftOptionsFor,
  shouldShowWeightRow,
  summarizeLastLine,
  toDraftViews,
  validateDraftItemsStrict,
} from './helpers';
import type {
  CoachBookingView,
  CoachVolumeBarView,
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
  PICKER_PAGE_SIZE,
  MUSCLE_TAG_CHOICES,
  PICKER_GROUPS,
} from './picker-helpers';
import type { PickerExerciseItem, PickerGroup, PickerOptionView } from './picker-helpers';
import { CoachSyncStore, readStamp, writeTarget } from './sync-store';
import type { BucketConflict, FloorViewMode, SessionBucket, SyncStatus } from './sync-store';

type StaffRowView = GymStaff & { canManage: boolean };

interface OverviewAlertView {
  id: number;
  name: string;
  day: string;
  label: string;
}

type PickerMode = 'floor' | 'plan' | 'replace';
type FloorChange = Omit<FloorMutationRequest, keyof ReturnType<typeof writeTarget>>;
const shiftModes = ['cascade', 'later', 'one', 'all'];

function currentBindCode(learner?: Learner | null): string {
  const code = learner?.activeBindCode;
  return !learner?.bound && code && code.expiresAt > Date.now() ? code.code : '';
}

interface PickerSelection {
  manualSets?: boolean;
  name: string;
  sets: number;
  loadUnit: Exclude<LoadUnit, '%1RM'>;
  unit: ExerciseUnit;
  muscles: string[];
}

interface LessonShortcut {
  id: number;
  name: string;
  action: '继续在练' | '快捷进入' | '上课';
}

function bookingFocus(bookings: CoachBookingView[], students: Learner[], day: string, today: string) {
  const completed = bookings.filter(row => row.status === 'completed').length;
  const pending = bookings.length - completed;
  const booked = new Set(bookings.filter(row => row.status === 'booked').map(row => row.studentId));
  const shortcuts: LessonShortcut[] = [];
  for (const student of students) {
    const { id, name } = student;
    if (day === today && student.inProgress && student.status === '训练中') {
      shortcuts.push({ id, name, action: '继续在练' });
    } else if (booked.has(id)) {
      shortcuts.push({ id, name, action: '上课' });
    } else if (student.pinned) {
      shortcuts.push({ id, name, action: '快捷进入' });
    }
  }
  return {
    completed,
    pending,
    shortcuts,
  };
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
    themeClass: themeClassFor(getAppearancePref()),
    appearance: getAppearancePref(),
    modes: appearanceModes,
    accents: appearanceAccents,
    appearanceOpen: false,
    appearanceLabel: appearanceSummary(getAppearancePref()),
    darkMode: resolveEffectiveTheme() === 'dark',
    identifier: '',
    password: '',
    busy: false,
    error: '',
    pollError: '',
    day: '',
    todayDate: '',
    scheduleDate: '',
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
    coachFilterId: 0,
    coachFilterNames: ['全部教练'] as string[],
    operations: [] as SessionBucket['operations'],
    operationsOpen: false,
    pinnedStudents: [] as Learner[],
    learner: null as Learner | null,
    state: null as DayState | null,
    rows: [] as SetLogEntry[][],
    weightTexts: [] as string[][],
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
    pickerMode: 'floor' as PickerMode,
    pickerKeyboardHeight: 0,
    pickerLimit: PICKER_PAGE_SIZE,
    pickerTotal: 0,
    pickerPreview: null as PickerOptionView | null,
    pickerSaving: false,
    replacing: -1,
    replaceAdhoc: false,
    quickNames: [] as string[],
    groupLabels: [] as string[],
    canGroupNext: false,
    canMoveUp: false,
    canMoveDown: false,
    manualRestOptions: [60, 90, 120],
    canFinish: false,
    finishOpen: false,
    sessionRpe: null as number | null,
    rpeOptions: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    coachNote: '',
    attributesOpen: false,
    exerciseCue: '',
    exerciseRest: '',
    exerciseUnit: '次' as ExerciseUnit,
    exerciseLoad: 'kg' as Exclude<LoadUnit, '%1RM'>,
    templateOpen: false,
    startTemplateOpen: false,
    planTemplateName: '',
    includeLoad: false,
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
    lessonFocus: bookingFocus([], [], '', ''),
    quickRosterOpen: false,
    bookingLoadState: 'loading' as 'loading' | 'ready' | 'error',
    bookingFormOpen: false,
    bookingDraftActive: false,
    bookingDraftDirty: false,
    bookingEditId: '',
    bookingEditRev: 0,
    bookingEditLabel: '',
    bookingStudentNames: [] as string[],
    bookingStudentIndex: 0,
    bookingStudentId: 0,
    bookingCoachIndex: 0,
    bookingCoachId: 0,
    bookingDay: '',
    bookingStartTime: '10:00',
    bookingDuration: 60 as BookingDuration,
    bookingDurations: [...BOOKING_DURATIONS] as BookingDuration[],
    bookingNote: '',
    bookingError: '',
    bookingBusy: false,
    // Floor quick actions
    highlightsOpen: false,
    highlightsDayLabel: '',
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
    coachVolumeBars: [] as CoachVolumeBarView[],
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
    distTemplateIndex: 0,
    distDay: '',
    distSelectedIds: [] as number[],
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
    reassignOpen: false,
    reassignStudentId: 0,
    reassignCoachId: 0,
    reassignStudentIndex: -1,
    reassignCoachIndex: -1,
    reassignMissing: false,
    brandOpen: false,
    brandDirty: false,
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
  swipe: null as { start: WechatMiniprogram.ViewTouchPoint; valid: () => boolean } | null,
  navGeneration: 0,
  pickerGeneration: 0,
  catalogRequest: 0,
  rosterRequest: 0,
  pickerTarget: null as (() => boolean) | null,
  panelTarget: null as (() => boolean) | null,
  weightForceShowKey: '',
  // Catalog cache in memory (per activeGym)
  catalogGymId: 0,
  catalogItems: [] as CoachCatalogItem[],
  catalogIndex: [] as PickerExerciseItem[],
  // Independent daily plan draft auto-save state (P0-5)
  draftEditSeq: 0,
  draftAckSeq: 0,
  draftDebounceTimer: null as ReturnType<typeof setTimeout> | null,
  draftWritePromise: null as Promise<boolean> | null,
  staffRequestSeq: 0,
  joinCodeRequestSeq: 0,
  statsRequestSeq: 0,
  bookingsRequestSeq: 0,
  reportRequestSeq: 0,
  bookingPendingRequestId: '',

  ensureSyncStore(): CoachSyncStore {
    if (!this.syncStore) {
      this.syncStore = new CoachSyncStore({
        onBucketChange: bucket => {
          if (bucket === this.currentBucket()) {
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

  stopAppearance: null as (() => void) | null,

  toggleAppearance() {
    this.setData({ appearanceOpen: !this.data.appearanceOpen });
  },

  chooseMode(event: WechatMiniprogram.Tap<{ mode: ThemeMode }>) {
    const { mode } = event.currentTarget.dataset;
    setAppearancePref({ mode });
  },

  chooseAccent(event: WechatMiniprogram.Tap<{ accent: AccentKey }>) {
    const { accent } = event.currentTarget.dataset;
    setAppearancePref({ accent });
  },

  onShow() {
    this.stopAppearance?.();
    const refreshAppearance = (pref: AppearancePref): void => {
      this.setData({
        themeClass: themeClassFor(pref),
        appearance: pref,
        appearanceLabel: appearanceSummary(pref),
        darkMode: resolveEffectiveTheme(pref) === 'dark',
      });
      applyPageChrome(pref, { isTabPage: false });
    };
    this.stopAppearance = watchPageAppearance(this, refreshAppearance);
    if (!this.stopAppearance && typeof getCurrentPages === 'function') return;
    clearInterval(this.polling);
    this.polling = setInterval(() => void this.refreshProgress(), 10000);
    this.startClockTicker();
  },

  onHide() {
    this.cancelSwipe();
    this.stopAppearance?.();
    this.stopAppearance = null;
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
    this.syncStore?.clearAll();
    this.setData({ operations: [], operationsOpen: false });
    this.activeBucketKey = '';
    this.navGeneration++;
  },

  startClockTicker() {
    clearInterval(this.clockTicker);
    this.clockTicker = setInterval(() => this.refreshClockView(), 1000);
    this.refreshClockView();
  },

  refreshClockView() {
    const today = formatLocalDate();
    if (this.data.todayDate !== today) {
      this.setData({ todayDate: today });
      this.updateLessonFocus();
    }
    const bucket = this.currentBucket();
    if (!bucket) {
      if (this.data.restRemaining || this.data.setTimerRemaining || this.data.restPaused) {
        this.setData({ restRemaining: 0, restText: '', restPaused: false, setTimerRemaining: 0, setTimerText: '' });
      }
      return;
    }
    if (this.data.bindCode && !currentBindCode(this.data.learner)) this.setData({ bindCode: '' });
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
      learner, day, state, busy, error,
      pickerOpen, testOpen, settingsOpen, tab, subTab,
    } = this.data;
    const bucket = this.currentBucket();
    if (
      tab !== 'floor' || subTab !== 'execute' || !learner || !state || !bucket ||
      busy || error || state.feedback ||
      this.panelVisible() || pickerOpen || testOpen || settingsOpen ||
      bucket.writing || bucket.structuralPending || bucket.conflict ||
      bucket.editSeq > bucket.acknowledgedSeq
    ) {
      return;
    }
    const gen = this.navGeneration;
    const stamp = readStamp(bucket);
    try {
      const latest = await coachRequest<DayState>('day?student=' + learner.id + '&day=' + day);
      if (gen !== this.navGeneration || this.currentBucket() !== bucket || this.data.busy || this.panelVisible() || this.data.pickerOpen) {
        return;
      }
      this.ensureSyncStore().mergeRemotePoll(bucket, latest, stamp);
      if (this.data.pollError) this.setData({ pollError: '' });
    } catch (err) {
      if (gen !== this.navGeneration || !this.ensureSyncStore().canMerge(bucket, stamp) ||
          this.currentBucket() !== bucket || this.data.busy) return;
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
    this.cancelSwipe();
    this.navGeneration++;
    this.activeBucketKey = '';
    this.weightForceShowKey = '';
    this.catalogRequest++;
    this.rosterRequest++;
    this.catalogGymId = 0;
    this.catalogItems = [];
    this.catalogIndex = [];
    this.cancelDraftTimer();
    this.draftEditSeq = 0;
    this.draftAckSeq = 0;
    this.staffRequestSeq++;
    this.joinCodeRequestSeq++;
    this.statsRequestSeq++;
    this.bookingsRequestSeq++;
    this.reportRequestSeq++;
    this.bookingPendingRequestId = '';
    this.pickerTarget = null;
    this.panelTarget = null;
    this.syncStore?.clearAll();
    this.setData({
      tab: 'floor', tabIndex: 0, subTab: 'execute', subTabIndex: 0,
      isAdmin: false, isSuperadmin: false, gyms: [], roster: null, filteredStudents: [],
      studentIdHints: {}, rosterQuery: '',
      coachFilterIndex: 0, coachFilterId: 0, coachFilterNames: ['全部教练'],
      newStudentOpen: false, newStudentName: '', newStudentCoachIndex: 0,
      operations: [], operationsOpen: false,
      pinnedStudents: [], learner: null, state: null, rows: [], weightTexts: [],
      itemTags: [], prevLabels: [], startedRows: [],
      isMinor: false, painText: '', bindCode: '',
      dirty: false, password: '', pollError: '', replacing: -1, catalogLoading: false,
      floorView: 'focus', syncStatus: 'idle', syncLabel: '', syncError: '', structuralPending: false,
      conflict: null, focusMove: null, focusRow: null, focusChips: [], directory: [],
      completedCount: 0, plannedCount: 0, completionPct: 0,
      restRemaining: 0, restText: '', restPaused: false, setTimerRemaining: 0, setTimerText: '',
      pickerOpen: false, pickerQuery: '', pickerSelected: [], pickerMatches: [], pickerCanUseFreeText: false, pickerFreeMuscle: '',
      pickerPreview: null, pickerSaving: false, finishOpen: false, coachNote: '', sessionRpe: null,
      attributesOpen: false, templateOpen: false, startTemplateOpen: false, shiftOpen: false,
      distSelectedIds: [], templateNames: [], quickNames: [],
      highlightsOpen: false, testOpen: false, settingsOpen: false,
      editGoalTags: [], editGoalTagOptions: buildGoalTagOptions([]), editPrimaryGoal: '',
      lessonFocus: bookingFocus([], [], '', ''), quickRosterOpen: false,
      dayBookings: [], bookingLoadState: 'loading', bookingFormOpen: false,
      bookingDraftActive: false, bookingDraftDirty: false, bookingEditId: '', bookingEditRev: 0, bookingEditLabel: '',
      bookingStudentNames: [], bookingStudentIndex: 0, bookingStudentId: 0, bookingCoachIndex: 0, bookingCoachId: 0,
      bookingNote: '', bookingError: '', bookingBusy: false,
      overview: null, overviewPrs: [], churnAlertViews: [], highRpeAlertViews: [], painAlertViews: [],
      sessionStats: null, coachVolumeBars: [], monthlyBars: [],
      reportStudentId: 0, reportStudentNames: [], reportStudentIndex: 0, reportSelectedStudent: null,
      analytics: null, synthesis: null, editorial: null, reportNote: '', includeMuscles: false, posterOpen: false,
      draftItems: [], draftDirty: false, draftStatus: '', draftStatusTone: 'muted',
      staffList: [], templates: [], teams: [],
      newStaffOpen: false, attachStaffOpen: false, attachIdentifier: '',
      newStaffName: '', newStaffUser: '', newStaffPhone: '', newStaffPass: '',
      editingStaffId: 0, resetPassMap: {}, joinCode: '',
      reassignOpen: false, reassignMissing: false,
      reassignStudentIndex: -1, reassignCoachIndex: -1, reassignStudentId: 0, reassignCoachId: 0,
      reassignStudentNames: [], assignCoachNames: [],
      appearanceOpen: false, brandOpen: false, brandDirty: false,
      brandName: '', brandSlogan: '', brandGoal: '3',
    });
  },

  field(event: WechatMiniprogram.Input<{ key: string }>) {
    const fieldKey = event.currentTarget.dataset.key;
    const value = event.detail.value;
    if (fieldKey === 'brandName' || fieldKey === 'brandSlogan' || fieldKey === 'brandGoal') {
      if (this.data.busy || !this.data.isAdmin) return;
      this.setData({ [fieldKey]: value, brandDirty: true, brandOpen: true });
      return;
    }
    if (this.data.busy && (fieldKey.startsWith('newStaff') || fieldKey === 'attachIdentifier')) return;
    if (fieldKey === 'editWeight' && !/^\d*(\.\d?)?$/.test(value)) return this.data.editWeight;
    this.setData({ [fieldKey]: value });
    if (fieldKey === 'bookingNote') this.setData({ bookingDraftDirty: true });
    if (fieldKey === 'pickerQuery') {
      this.setData({ pickerLimit: PICKER_PAGE_SIZE, pickerFreeMuscle: '' });
      this.refreshPickerMatches(value, this.data.pickerGroup);
    }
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
    this.updateLessonFocus();
  },

  async loadRoster() {
    const request = ++this.rosterRequest;
    const gen = this.navGeneration;
    const raw = await coachRequest<MobileCoachRosterResponse>('me?day=' + this.data.day);
    if (request !== this.rosterRequest || gen !== this.navGeneration) return;
    const previous = this.data.roster;
    if (previous && (previous.user.id !== raw.user.id || previous.activeGym?.id !== raw.activeGym?.id ||
        previous.gymRole !== raw.gymRole)) {
      this.reset();
    }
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
    const { reassignStudentId, reassignCoachId } = this.data;
    const reassignStudentIndex = roster.students.findIndex(student => student.id === reassignStudentId);
    const reassignCoachIndex = coaches.findIndex(coach => coach.id === reassignCoachId);
    const reassignMissing = this.data.reassignMissing ||
      (reassignStudentId > 0 && reassignStudentIndex < 0) || (reassignCoachId > 0 && reassignCoachIndex < 0);
    const matchedFilterCoach = this.data.coachFilterId > 0
      ? coaches.findIndex(c => c.id === this.data.coachFilterId)
      : -1;
    const filterIdx = matchedFilterCoach >= 0
      ? matchedFilterCoach + 1
      : (this.data.coachFilterId === 0 && this.data.coachFilterIndex < coachFilterNames.length ? this.data.coachFilterIndex : 0);
    const coachFilterId = filterIdx > 0 ? (coaches[filterIdx - 1]?.id ?? 0) : 0;
    const filteredStudents = this.computeFiltered(roster.students, filterIdx, coaches);
    this.syncStore?.discardPending(this.currentBucket());
    this.activeBucketKey = '';
    this.cancelDraftTimer();
    this.draftEditSeq = 0;
    this.draftAckSeq = 0;
    this.rebuildCatalogIndex(roster, []);
    const studentNames = roster.students.map(s =>
      (nameCounts.get(s.name) ?? 0) > 1 ? `${s.name} · #${s.id}` : s.name,
    );
    const bookingStudentIndex = this.data.bookingDraftActive
      ? roster.students.findIndex(student => student.id === this.data.bookingStudentId)
      : 0;
    const bookingCoachIndex = this.data.bookingDraftActive
      ? coaches.findIndex(coach => coach.id === this.data.bookingCoachId)
      : 0;
    const selectionMissing = this.data.bookingDraftActive && !this.data.bookingEditId && (
      bookingStudentIndex < 0 ||
      (roster.gymRole === 'gym_admin' && this.data.bookingCoachId > 0 && bookingCoachIndex < 0)
    );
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
      coachFilterId,
      coachFilterNames,
      assignCoachNames,
      bookingStudentNames: studentNames,
      bookingStudentIndex,
      bookingCoachIndex,
      bookingDay: this.data.bookingDraftActive ? this.data.bookingDay : this.data.day || this.data.todayDate,
      bookingError: selectionMissing ? '所选学员或教练已不在名单中，请重新选择。' : this.data.bookingError,
      reportStudentId: reportStudent?.id ?? 0,
      reportStudentNames: studentNames,
      reportStudentIndex,
      reportSelectedStudent: reportStudent,
      reassignStudentNames: roster.students.map((student, index) => studentNames[index] + '（' + student.coachName + '）'),
      reassignStudentIndex,
      reassignCoachIndex,
      reassignStudentId: reassignStudentIndex < 0 ? 0 : reassignStudentId,
      reassignCoachId: reassignCoachIndex < 0 ? 0 : reassignCoachId,
      reassignMissing,
      reassignOpen: reassignMissing || this.data.reassignOpen,
      gyms: roster.memberships.map(member => member.gym.name),
      ...(!this.data.brandDirty ? {
        brandName: roster.activeGym?.name ?? '',
        brandSlogan: roster.activeGym?.slogan ?? '',
        brandGoal: String(roster.activeGym?.defaultWeeklyGoal ?? 3),
      } : {}),
      operations: [], operationsOpen: false,
      learner: null, state: null, rows: [], weightTexts: [], dirty: false, draftDirty: false,
      draftStatus: '', draftStatusTone: 'muted',
      pollError: '', bindCode: '', replacing: -1, conflict: null,
      syncStatus: 'idle', syncLabel: '', syncError: '', structuralPending: false,
      pickerOpen: false, testOpen: false, settingsOpen: false,
      });
    await this.loadDayBookings(this.data.day, roster.students);
  },

  async loadDayBookings(targetDay?: string, studentsOverride?: Learner[]) {
    const day = targetDay || this.data.day || this.data.todayDate;
    const seq = ++this.bookingsRequestSeq;
    this.setData({
      scheduleDate: day.slice(5),
      bookingLoadState: 'loading',
      lessonFocus: bookingFocus([], [], '', ''),
      quickRosterOpen: false,
    });
    try {
      const res = await coachRequest<{ bookings: CoachBooking[] }>(`bookings?day=${day}`);
      if (seq !== this.bookingsRequestSeq || day !== this.data.day) return;
      const students = studentsOverride ?? this.data.roster?.students ?? [];
      const dayBookings = buildBookingViews(res.bookings ?? [], students).filter(row => row.day === day);
      this.setData({ dayBookings, bookingLoadState: 'ready' });
      this.updateLessonFocus();
    } catch {
      if (seq === this.bookingsRequestSeq) this.setData({ dayBookings: [], bookingLoadState: 'error' });
    }
  },

  updateLessonFocus() {
    const { dayBookings, day, todayDate, filteredStudents, bookingLoadState } = this.data;
    if (bookingLoadState !== 'ready') return;
    this.setData({ lessonFocus: bookingFocus(dayBookings, filteredStudents, day, todayDate) });
  },

  toggleQuickRoster() {
    if (this.data.busy || this.data.bookingBusy || this.data.bookingLoadState !== 'ready') return;
    this.setData({
      quickRosterOpen: !this.data.quickRosterOpen,
      bookingFormOpen: false,
      newStudentOpen: false,
    });
  },

  enterLesson(event: WechatMiniprogram.Tap<{ id: number; day: string; quick?: boolean }>) {
    const { bookingLoadState, day, busy, bookingBusy, filteredStudents, dayBookings } = this.data;
    const { id, quick } = event.currentTarget.dataset;
    if (bookingLoadState !== 'ready' || busy || bookingBusy || day !== event.currentTarget.dataset.day) return;
    const index = filteredStudents.findIndex(student => student.id === Number(id));
    if (index < 0) return;
    const studentId = filteredStudents[index].id;
    const shortcut = bookingFocus(dayBookings, filteredStudents, day, formatLocalDate())
      .shortcuts.find(item => item.id === studentId);
    if (quick ? !this.data.quickRosterOpen : !shortcut) return;
    this.setData({
      quickRosterOpen: false, bookingFormOpen: false, newStudentOpen: false,
      subTab: 'execute', subTabIndex: 0,
    });
    if (!quick && shortcut?.action === '上课') {
      this.startBookedLesson({ currentTarget: { dataset: { studentId, day } } });
    } else if (filteredStudents[index].pinned) {
      this.switchPinned({ currentTarget: { dataset: { id: studentId } } });
    } else {
      this.select({ currentTarget: { dataset: { index, id: studentId } } });
    }
  },

  retryDayBookings() {
    void this.loadDayBookings(this.data.day);
  },

  toggleBookingForm() {
    if (this.data.bookingBusy) return;
    const next = !this.data.bookingFormOpen;
    if (!next) {
      this.setData({ bookingFormOpen: false });
      return;
    }
    if (this.data.bookingDraftActive) {
      this.setData({ bookingFormOpen: true, quickRosterOpen: false, newStudentOpen: false });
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
      quickRosterOpen: false,
      bookingDraftActive: true,
      bookingDraftDirty: false,
      newStudentOpen: false,
      bookingEditId: '',
      bookingEditRev: 0,
      bookingEditLabel: '',
      bookingStudentIndex: 0,
      bookingStudentId: defaultStu?.id ?? 0,
      bookingCoachIndex: defaultCoachIdx,
      bookingCoachId: coaches[defaultCoachIdx]?.id ?? 0,
      bookingDay: this.data.day || this.data.todayDate,
      bookingStartTime: '10:00',
      bookingDuration: 60,
      bookingNote: '',
      bookingError: '',
    });
  },

  openEditBooking(event: WechatMiniprogram.Tap<{ id: string }>) {
    if (this.data.bookingBusy) return;
    const target = this.data.dayBookings.find(b => b.id === event.currentTarget.dataset.id);
    if (!target) return;
    if (this.data.bookingDraftActive && this.data.bookingEditId === target.id) {
      this.setData({ bookingFormOpen: true, quickRosterOpen: false, newStudentOpen: false }, () => {
        wx.pageScrollTo?.({ selector: '#coach-booking-form', duration: 0 });
      });
      return;
    }
    if (this.data.bookingDraftActive && this.data.bookingDraftDirty) {
      const gymId = this.data.roster?.activeGym?.id;
      void (async () => {
        if (await confirmAction('已有未提交的预约修改，放弃后继续改期？') &&
            !this.data.bookingBusy && gymId === this.data.roster?.activeGym?.id &&
            this.data.dayBookings.some(booking => booking.id === target.id && booking.rev === target.rev)) {
          this.startEditBooking(target);
        }
      })();
      return;
    }
    this.startEditBooking(target);
  },

  startEditBooking(target: CoachBookingView) {
    const students = this.data.roster?.students ?? [];
    const coaches = this.data.roster?.coaches ?? [];
    this.setData({
      bookingFormOpen: true,
      quickRosterOpen: false,
      bookingDraftActive: true,
      bookingDraftDirty: false,
      newStudentOpen: false,
      bookingEditId: target.id,
      bookingEditRev: target.rev,
      bookingEditLabel: `${target.studentName} · ${target.day} ${target.timeRange}`,
      bookingStudentIndex: students.findIndex(s => s.id === target.studentId),
      bookingStudentId: target.studentId,
      bookingCoachIndex: coaches.findIndex(c => c.id === target.coachUserId),
      bookingCoachId: target.coachUserId,
      bookingDay: target.day,
      bookingStartTime: target.startTime,
      bookingDuration: target.durationMin,
      bookingNote: target.note || '',
      bookingError: '',
    }, () => wx.pageScrollTo?.({ selector: '#coach-booking-form', duration: 0 }));
  },

  discardBookingDraft() {
    if (this.data.bookingBusy) return;
    const gymId = this.data.roster?.activeGym?.id;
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
    void (async () => {
      if (await confirmAction('放弃尚未提交的预约修改？') &&
          gymId === this.data.roster?.activeGym?.id && editId === this.data.bookingEditId) discard();
    })();
  },

  pickBookingStudent(event: WechatMiniprogram.Input) {
    const idx = Number(event.detail.value);
    const student = this.data.roster?.students[idx];
    const coaches = this.data.roster?.coaches ?? [];
    if (!student) return;
    const foundCoach = coaches.findIndex(c => c.id === student.coachUserId);
    const coachIdx = foundCoach >= 0 ? foundCoach : this.data.bookingCoachIndex;
    this.setData({
      bookingStudentIndex: idx,
      bookingStudentId: student.id,
      bookingCoachIndex: coachIdx,
      bookingCoachId: coaches[coachIdx]?.id ?? 0,
      bookingDraftDirty: true,
      bookingError: '',
    });
  },

  pickBookingCoach(event: WechatMiniprogram.Input) {
    const index = Number(event.detail.value);
    const coach = this.data.roster?.coaches?.[index];
    if (!coach) return;
    this.setData({ bookingCoachIndex: index, bookingCoachId: coach.id, bookingDraftDirty: true, bookingError: '' });
  },

  pickBookingDay(event: WechatMiniprogram.Input) {
    this.setData({ bookingDay: event.detail.value, bookingDraftDirty: true, bookingError: '' });
  },

  pickBookingTime(event: WechatMiniprogram.Input) {
    this.setData({ bookingStartTime: event.detail.value, bookingDraftDirty: true, bookingError: '' });
  },

  pickBookingDuration(event: WechatMiniprogram.Tap<{ duration: number }>) {
    this.setData({
      bookingDuration: Number(event.currentTarget.dataset.duration) as BookingDuration,
      bookingDraftDirty: true,
      bookingError: '',
    });
  },

  submitBooking() {
    if (this.data.bookingBusy) return;
    const students = this.data.roster?.students ?? [];
    const coaches = this.data.roster?.coaches ?? [];
    const {
      bookingEditId,
      bookingEditRev,
      bookingStudentId,
      bookingCoachId,
      bookingDay,
      bookingStartTime,
      bookingDuration,
      bookingNote,
      isAdmin,
    } = this.data;
    const student = students.find(item => item.id === bookingStudentId);
    const coach = coaches.find(item => item.id === bookingCoachId);
    if (!bookingEditId && !student) {
      return this.setData({ bookingError: '请先新建并选择一位学员' });
    }
    if (!bookingEditId && isAdmin && (coaches.length > 0 || bookingCoachId > 0) && !coach) {
      return this.setData({ bookingError: '所选教练已不在名单中，请重新选择。' });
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
          notify(`预约已改至 ${bookingDay} ${bookingStartTime}`);
        } else {
          const clientRequestId = this.bookingPendingRequestId || makeClientRequestId();
          this.bookingPendingRequestId = clientRequestId;
          await coachRequest('bookings/create', {
            student: student!.id,
            ...(isAdmin && coach ? { coachUserId: coach.id } : {}),
            day: bookingDay,
            startTime: bookingStartTime,
            durationMin: bookingDuration,
            note: bookingNote.trim(),
            clientRequestId,
          });
          this.bookingPendingRequestId = '';
          vibrateLight();
          notify(`已预约 ${bookingDay} ${bookingStartTime}`);
        }
        this.setData({
          bookingFormOpen: false,
          bookingDraftActive: false,
          bookingDraftDirty: false,
          bookingEditId: '',
          bookingEditRev: 0,
          bookingEditLabel: '',
          bookingError: '',
          bookingNote: '',
        });
        await this.loadDayBookings(this.data.day);
      } catch (err) {
        this.setData({ bookingError: errorText(err) });
      } finally {
        this.setData({ bookingBusy: false });
      }
    })();
  },

  completeBooking(event: WechatMiniprogram.Tap<{ id: string }>) {
    if (this.data.bookingBusy) return;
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
    if (this.data.bookingBusy) return;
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
      bindCode: '', pickerOpen: false, testOpen: false, settingsOpen: false,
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
    if (next === this.data.tab || this.data.busy) return;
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
      coachVolumeBars: stats.role === 'admin' ? buildCoachVolumeBars(stats.coaches ?? []) : [],
      monthlyBars: buildMonthlyBars(stats.monthly ?? [], stats.month),
    });
  },

  shiftStatsMonth(event: WechatMiniprogram.Tap<{ delta: number }>) {
    const delta = Number(event.currentTarget.dataset.delta);
    const nextMonth = shiftMonth(this.data.statsMonth || formatLocalMonth(), delta);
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
    const coachFilterId = roster.coaches?.[idx - 1]?.id ?? 0;
    this.setData({
      coachFilterIndex: idx,
      coachFilterId,
      filteredStudents: this.computeFiltered(roster.students, idx, roster.coaches ?? []),
    });
    this.updateLessonFocus();
  },

  toggleNewStudent() {
    if (this.data.busy || this.data.bookingBusy) return;
    const next = !this.data.newStudentOpen;
    this.setData(next ? { newStudentOpen: true, quickRosterOpen: false, bookingFormOpen: false } : { newStudentOpen: false });
  },

  openNewStudentFromBooking() {
    if (this.data.busy || this.data.bookingBusy) return;
    this.setData({ newStudentOpen: true, quickRosterOpen: false, bookingFormOpen: false }, () => {
      wx.pageScrollTo?.({ selector: '#roster-new-student-form', duration: 0 });
    });
  },

  pickNewStudentCoach(event: WechatMiniprogram.Input) {
    this.setData({ newStudentCoachIndex: Number(event.detail.value) });
  },

  createStudent() {
    if (this.data.busy || this.data.bookingBusy) return;
    const name = this.data.newStudentName.trim();
    if (!name) return notify('请填写学员姓名');
    void this.run(async () => {
      const coaches = this.data.roster?.coaches ?? [];
      const coachUserId = this.data.isAdmin && coaches[this.data.newStudentCoachIndex]
        ? coaches[this.data.newStudentCoachIndex].id
        : undefined;
      const filteredCoachId = this.data.isAdmin ? this.data.coachFilterId : 0;
      await coachRequest<{ id: number }>('students', { name, coachUserId });
      this.setData({ newStudentName: '', newStudentOpen: false, rosterQuery: '' });
      await this.loadRoster();
      const hiddenByFilter = filteredCoachId > 0 && coachUserId !== undefined && coachUserId !== filteredCoachId;
      notify(hiddenByFilter ? '学员已建立，切换「全部教练」可查看' : '学员档案已建立');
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
      this.updateLessonFocus();
      return;
    }
    if (current.length >= 3) return notify('本节在练最多固定 3 位学员');
    const updated = this.applyPins(roster, [...current, id]);
    this.setData({
      ...updated,
      filteredStudents: this.computeFiltered(updated.roster.students, this.data.coachFilterIndex, updated.roster.coaches ?? []),
    });
    this.updateLessonFocus();
  },

  gym(event: WechatMiniprogram.Input) {
    if (this.data.bookingBusy) return notify('预约保存中，请稍候');
    const member = this.data.roster?.memberships[Number(event.detail.value)];
    if (!member) return;
    void this.run(async () => {
      if (!await this.ensureCleanBeforeNavigate()) return;
      this.navGeneration++;
      this.setData({ bindCode: '' });
      await coachRequest('switch-gym', { gymId: member.gymId });
      this.reset();
      await this.loadRoster();
    });
  },

  date(event: WechatMiniprogram.Input) {
    this.changeDate(event.detail.value);
  },

  shiftDate(event: WechatMiniprogram.Tap<{ delta: number }>) {
    this.changeDate(shiftDay(this.data.day, Number(event.currentTarget.dataset.delta)));
  },

  changeDate(nextDay: string) {
    void this.run(async () => {
      if (!await this.ensureCleanBeforeNavigate()) return;
      const previous = this.data.day;
      this.setData({ day: nextDay, scheduleDate: nextDay.slice(5) });
      if (!this.data.learner) {
        this.bookingsRequestSeq++;
        this.setData({ bookingLoadState: 'loading', lessonFocus: bookingFocus([], [], '', '') });
      }
      try {
        if (this.data.learner) await this.loadDay(this.data.learner);
        else await this.loadRoster();
      } catch (error) {
        this.setData({ day: previous, scheduleDate: previous.slice(5) });
        if (!this.data.learner) await this.loadDayBookings(previous);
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
    const started = startedRows.some(Boolean);
    const shiftIndex = Math.max(0, Math.min(started ? 1 : 3, this.data.shiftIndex));
    const quickNames = state.recentExerciseNames?.length
      ? state.recentExerciseNames.slice(0, 8)
      : Array.from(new Set([
          ...(this.data.roster?.customExercises ?? []).slice(0, 4).map(item => item.name),
          '杠铃高杠深蹲', '俯卧撑', '平板支撑', '哑铃卧推',
        ]));
    const safeFocus = clampPosition(items, rows, bucket.focus);
    bucket.focus = safeFocus;
    const focus = focusDetails(items, rows, safeFocus);
    const focusMove = items[focus.exercise] ?? null;
    let first = focus.exercise;
    let last = focus.exercise;
    if (focusMove?.groupId) {
      while (items[first - 1]?.groupId === focusMove.groupId) first--;
      while (items[last + 1]?.groupId === focusMove.groupId) last++;
    }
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
      itemTags: items.map(item => formatPrescriptionTags(item).join(' · ')),
      prevLabels,
      startedRows,
      started,
      shiftIndex,
      shiftMode: shiftModes[shiftIndex],
      quickNames,
      canFinish: summary.completed > 0 || rows.some(row => row.some(editedResult)),
      groupLabels: groupLabels(items),
      canGroupNext: Boolean(!focusMove?.groupId && items[last + 1]?.adHoc && !items[last + 1].groupId),
      canMoveUp: Boolean(items[first - 1]?.adHoc),
      canMoveDown: Boolean(items[last + 1]?.adHoc),
      singleCheck: rows.reduce((n, row) => n + row.filter(entry => entry.done).length, 0) === 1,
      painText,
      dirty: bucket.editSeq > bucket.acknowledgedSeq,
      floorView: bucket.floorView,
      syncStatus: bucket.syncStatus,
      syncLabel: syncLabelFor(bucket.syncStatus),
      syncError: bucket.syncError,
      structuralPending: bucket.structuralPending,
      operations: bucket.operations,
      operationsOpen: Boolean(bucket.operations.length && this.data.operationsOpen),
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
    const store = this.ensureSyncStore();
    const key = this.bucketKeyFor(learner.id, targetDay);
    if (this.activeBucketKey !== key) store.discardPending(this.currentBucket());
    const existing = store.get(key);
    const stamp = existing && readStamp(existing);
    this.setData({ bindCode: '' });
    const state = await coachRequest<DayState>('day?student=' + learner.id + '&day=' + targetDay);
    if (gen !== this.navGeneration) return;
    if (existing && stamp && !store.canMerge(existing, stamp)) {
      if (!store.valid(existing)) return;
      this.activateBucket(learner, existing);
    } else {
      this.showDay(learner, state);
    }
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
    if (this.activeBucketKey !== bucket.key) this.syncStore?.discardPending(this.currentBucket());
    this.activeBucketKey = bucket.key;
    this.pickerGeneration++;
    this.pickerTarget = null;
    this.panelTarget = null;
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
      const editableItems = state.draft?.items ?? (state.plan?.items ?? [])
        .filter(item => !item.adHoc)
        .map(({ plannedSets, ...item }) => ({ ...item, sets: plannedSets ?? item.sets }));
      draftPatch.draftItems = toDraftViews(editableItems);
      draftPatch.draftDirty = false;
      draftPatch.draftStatus = '';
      draftPatch.draftStatusTone = 'muted';
    }

    if (this.data.roster) {
      this.rebuildCatalogIndex(this.data.roster, recentNames);
    }

    this.renderBucket(bucket, {
      operationsOpen: false,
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
      bindCode: currentBindCode(learner),
      pickerOpen: false,
      pickerQuery: '',
      pickerSelected: [],
      pickerMatches: [],
      pickerFreeMuscle: '',
      pickerSaving: false,
      pickerPreview: null,
      catalogLoading: false,
      finishOpen: false,
      attributesOpen: false,
      templateOpen: false,
      startTemplateOpen: false,
      coachNote: '',
      sessionRpe: null,
      cycles: [],
      cyclesOpen: false,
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
    const stamp = readStamp(bucket);
    try {
      const latest = await coachRequest<DayState>('day?student=' + learner.id + '&day=' + bucket.day);
      if (gen !== this.navGeneration || this.currentBucket() !== bucket || this.data.pickerOpen || this.panelVisible()) return;
      this.ensureSyncStore().mergeRemotePoll(bucket, latest, stamp);
    } catch (err) {
      if (gen === this.navGeneration && this.currentBucket() === bucket && this.ensureSyncStore().canMerge(bucket, stamp)) {
        this.setData({ pollError: '自动同步暂中断：' + errorText(err) });
      }
    }
  },

  select(event: WechatMiniprogram.Tap<{ index: number; id?: number }>) {
    if (this.data.busy) return;
    const id = event.currentTarget.dataset.id;
    const learner = id
      ? this.data.roster?.students.find(s => s.id === Number(id))
      : this.data.filteredStudents[event.currentTarget.dataset.index] ?? this.data.roster?.students[event.currentTarget.dataset.index];
    if (!learner) return;
    this.setData({
      subTab: 'execute', subTabIndex: 0,
      bindCode: '', pickerOpen: false, testOpen: false, settingsOpen: false,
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
    if (this.data.learner?.id === id || this.data.busy) return;
    const target = this.data.roster?.students.find(s => s.id === id);
    if (!target) return;

    const resetUi = {
      bindCode: '', pickerOpen: false, testOpen: false, settingsOpen: false,
      reportNote: '', includeMuscles: false, posterOpen: false, synthesis: null, editorial: null, error: '',
    };
    if (this.data.draftDirty) {
      this.setData({ bindCode: '' });
      void this.run(async () => {
        if (!await this.ensureCleanBeforeNavigate()) {
          this.setData({ bindCode: currentBindCode(this.data.learner) });
          return;
        }
        this.setData(resetUi);
        await this.loadDay(target);
      });
      return;
    }

    // Kick off silent background flush for outgoing student without blocking
    const outgoing = this.currentBucket();
    this.syncStore?.discardPending(outgoing);
    if (outgoing && outgoing.editSeq > outgoing.acknowledgedSeq) {
      void this.ensureSyncStore().flush(outgoing);
    }
    const targetKey = this.bucketKeyFor(target.id, this.data.day);
    const cached = this.ensureSyncStore().get(targetKey);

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
    if (!learner || this.data.busy || this.data.structuralPending || next === this.data.subTab) return;
    const applySub = () => {
      this.closePanel();
      this.setData({ shiftOpen: false });
      if (this.data.pickerOpen) this.closePicker();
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
      if (bucket?.structuralPending || bucket?.writing) return notify('正在同步，请稍候刷新');
      const valid = bucket && this.freezeTarget(bucket);
      if (
        ((bucket && bucket.editSeq > bucket.acknowledgedSeq) || this.data.draftDirty) &&
        !await confirmAction('放弃本机未保存的修改，读取最新记录？')
      ) {
        return;
      }
      if (valid && !valid()) return;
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
      if (ok && bucket === this.currentBucket()) {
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
      const valid = this.freezeTarget(bucket);
      if (!await confirmAction(prompt) || !valid()) return;
      const ok = await this.ensureSyncStore().resolveConflict(bucket, choice);
      if (ok && bucket === this.currentBucket()) {
        vibrateLight();
        notify(choice === 'cloud' ? '已采用云端记录' : '已同步本机记录');
      }
    })();
  },

  back() {
    if (this.data.busy) return;
    const proceed = async () => {
      if (!await this.ensureCleanBeforeNavigate()) return;
      this.navGeneration++;
      this.syncStore?.discardPending(this.currentBucket());
      this.activeBucketKey = '';
      this.setData({
        bindCode: '', learner: null, state: null, rows: [], weightTexts: [], dirty: false, draftDirty: false,
        draftStatus: '', conflict: null, syncStatus: 'idle', syncLabel: '', syncError: '',
        settingsOpen: false, pickerOpen: false, testOpen: false, posterOpen: false,
      });
      if (!this.data.busy) void this.run(() => this.loadRoster());
    };
    void proceed();
  },

  // --- Focus Mode / Directory Navigation & Timers ---
  setFloorView(event: WechatMiniprogram.Tap<{ view: FloorViewMode }>) {
    const bucket = this.currentBucket();
    this.cancelSwipe();
    const view = event.currentTarget.dataset.view;
    if (!bucket || bucket.floorView === view) return;
    bucket.floorView = view;
    this.renderBucket(bucket);
  },

  toggleOperations() {
    this.setData({ operationsOpen: !this.data.operationsOpen });
  },

  canSwipe(bucket: SessionBucket): boolean {
    return bucket.floorView === 'focus' && this.data.subTab === 'execute' && this.data.tab === 'floor' &&
      this.data.learner?.id === bucket.studentId && this.data.day === bucket.day &&
      !bucket.structuralPending && !this.data.structuralPending && !bucket.conflict &&
      !this.data.pickerOpen && !this.panelVisible() && !bucket.state.feedback && Boolean(bucket.state.plan);
  },

  startSwipe(event: WechatMiniprogram.ViewTouch) {
    this.cancelSwipe();
    const bucket = this.currentBucket();
    if (!bucket || !this.canSwipe(bucket) || event.touches.length !== 1) return;
    const sameTarget = this.freezeTarget(bucket);
    const { exercise, set } = bucket.focus;
    this.swipe = {
      start: { ...event.touches[0] },
      valid: () => sameTarget() && this.canSwipe(bucket) &&
        bucket.focus.exercise === exercise && bucket.focus.set === set,
    };
  },

  moveSwipe(event: WechatMiniprogram.ViewTouch) {
    if (event.touches.length !== 1 || event.touches[0].identifier !== this.swipe?.start.identifier) {
      this.cancelSwipe();
    }
  },

  cancelSwipe() {
    this.swipe = null;
  },

  endSwipe(event: WechatMiniprogram.ViewTouch) {
    const swipe = this.swipe;
    this.cancelSwipe();
    if (!swipe || event.touches.length || event.changedTouches.length !== 1 || !swipe.valid()) return;
    const end = event.changedTouches[0];
    if (end.identifier !== swipe.start.identifier) return;
    const dx = end.clientX - swipe.start.clientX;
    const dy = end.clientY - swipe.start.clientY;
    if (Math.abs(dx) >= 40 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      this.adjacentFocus(dx < 0 ? 1 : -1);
    }
  },

  stepFocus(event: WechatMiniprogram.Tap<{ delta: number }>) {
    this.adjacentFocus(Number(event.currentTarget.dataset.delta));
  },

  adjacentFocus(delta: number) {
    const bucket = this.currentBucket();
    if (!bucket || !this.canSwipe(bucket) || Math.abs(delta) !== 1) return;
    const exercise = bucket.focus.exercise + delta;
    if (!bucket.state.plan?.items[exercise]) return;
    this.jumpFocus({ currentTarget: { dataset: { exercise } } });
  },

  jumpFocus(event: WechatMiniprogram.Tap<{ exercise: number; set?: number }>) {
    const bucket = this.currentBucket();
    this.cancelSwipe();
    if (!bucket || !bucket.state.plan || bucket.structuralPending) return;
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
    const nextWeight = entry.weight == null ? null : Number((entry.weight * factor).toFixed(toKg ? 1 : 2));
    if (nextWeight != null && nextWeight > 2000) return notify('换算后超出 2000 上限');
    this.ensureSyncStore().applyEdit(bucket, (rows, weightTexts) => {
      rows[ex][set] = applyActual(rows[ex][set], { weight: nextWeight, unit: nextUnit });
      weightTexts[ex][set] = nextWeight == null ? '' : String(nextWeight);
    });
  },

  applyToRemaining() {
    const bucket = this.currentBucket();
    if (!bucket || bucket.state.feedback || bucket.structuralPending || bucket.conflict) return;
    const { exercise, set } = bucket.focus;
    const move = bucket.state.plan?.items[exercise];
    const row = bucket.rows[exercise];
    const current = row?.[set];
    if (!move || !current || set + 1 >= move.sets) return;
    const { weight, unit, reps } = current;
    if (weight == null && reps == null) {
      return notify('请先输入参考重量或' + (move.unit === '秒' ? '时长' : '次数'));
    }
    const targets: number[] = [];
    let skipped = 0;
    const nextRow = row.map((entry, index): SetLogEntry => {
      if (index <= set || entry.done) return entry;
      if (entry.userEdited) {
        skipped++;
        return entry;
      }
      const next: SetLogEntry = {
        ...entry,
        ...(weight != null ? { weight, unit } : {}),
        ...(reps != null ? { reps } : {}),
        done: false,
        prefilled: true,
        userEdited: false,
      };
      if (entry.prefilled && entry.weight === next.weight && entry.unit === next.unit && entry.reps === next.reps) {
        return entry;
      }
      targets.push(index);
      return next;
    });
    const hint = skipped ? `，跳过手填 ${skipped} 组` : '';
    if (!targets.length) return notify('后续组无变化' + hint);
    this.ensureSyncStore().applyEdit(bucket, (rows, weightTexts) => {
      rows[exercise] = nextRow;
      if (weight != null) {
        const texts = [...weightTexts[exercise]];
        for (const index of targets) texts[index] = String(weight);
        weightTexts[exercise] = texts;
      }
    }, { operation: { kind: 'apply', exercise, targets } });
    notify(`已套用 ${targets.length} 组` + hint);
  },

  manualRest(event: WechatMiniprogram.Tap<{ seconds: number }>) {
    const bucket = this.currentBucket();
    if (!bucket || bucket.state.feedback || bucket.structuralPending) return;
    bucket.restDeadline = Date.now() + Number(event.currentTarget.dataset.seconds) * 1000;
    bucket.restPausedRemaining = 0;
    this.refreshClockView();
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
    if (!bucket?.state.plan || bucket.state.feedback || bucket.structuralPending) return;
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

  panelVisible(): boolean {
    return this.data.shiftOpen || this.data.finishOpen || this.data.templateOpen || this.data.attributesOpen || this.data.startTemplateOpen;
  },

  closePanel() {
    if (this.data.structuralPending) return;
    this.panelTarget = null;
    this.setData({ finishOpen: false, templateOpen: false, attributesOpen: false, startTemplateOpen: false });
  },

  freezeTarget(bucket: SessionBucket, exercise = bucket.focus.exercise, set = bucket.focus.set): () => boolean {
    const { planId, planInstanceId, reopenToken, structuralSeq, editSeq } = bucket;
    const gen = this.navGeneration;
    const exerciseId = bucket.state.plan?.items[exercise]?.id;
    const entry = bucket.rows[exercise]?.[set];
    return () => this.navGeneration === gen && this.currentBucket() === bucket &&
      bucket.planId === planId && bucket.planInstanceId === planInstanceId && bucket.reopenToken === reopenToken &&
      bucket.structuralSeq === structuralSeq && bucket.editSeq === editSeq &&
      bucket.state.plan?.items[exercise]?.id === exerciseId && bucket.rows[exercise]?.[set] === entry;
  },

  async runFloor(
    bucket: SessionBucket,
    action: (fresh: SessionBucket, active: () => boolean, current: () => boolean) => Promise<void>,
  ): Promise<void> {
    const gen = this.navGeneration;
    const active = () => this.currentBucket() === bucket && this.navGeneration === gen;
    try {
      const store = this.ensureSyncStore();
      await store.runStructural(bucket, async fresh => {
        if (active()) await action(fresh, active, store.guardSession(fresh));
      });
    } catch (error) {
      if (active()) {
        if (this.data.pickerOpen) this.pickerTarget = this.freezeTarget(bucket, this.data.replacing);
        if (this.panelVisible()) this.panelTarget = this.freezeTarget(bucket);
        notify(errorText(error));
      }
    }
  },

  async mutateExercise(exercise: number, change: FloorChange, prompt?: string): Promise<void> {
    const bucket = this.currentBucket();
    const item = bucket?.state.plan?.items[exercise];
    if (!bucket || !item || bucket.state.feedback || bucket.structuralPending) return;
    const valid = this.freezeTarget(bucket, exercise, change.setIndex ?? bucket.focus.set);
    const picker = this.pickerGeneration;
    const panel = this.panelTarget;
    if (prompt && !await confirmAction(prompt)) return;
    if (!valid() || picker !== this.pickerGeneration || panel !== this.panelTarget) return;
    const store = this.ensureSyncStore();
    await this.runFloor(bucket, async (fresh, active, current) => {
      const payload: FloorMutationRequest = {
        ...writeTarget(fresh),
        exerciseIndex: exercise,
        exerciseId: item.id,
        ...change,
      };
      const result = await coachRequest<FloorProgressResponse | FloorCancelResponse>('floor/mutate', payload);
      if (!current()) return;
      if ('cancelled' in result) {
        await store.applyCancelResult(fresh, result, '撤销本次速记');
        if (active()) notify('已撤销本次速记');
        return;
      }
      const index = change.op === 'move_exercise'
        ? result.plan.items.findIndex(move => move.id === item.id)
        : Math.min(exercise, result.plan.items.length - 1);
      const set = change.op === 'add_set' ? result.plan.items[index].sets - 1
        : change.op === 'remove_exercise' ? 0 : change.setIndex ?? fresh.focus.set;
      const descriptions: Record<FloorChange['op'], string> = {
        add_set: '加组',
        remove_set: '删组 · 第 ' + (set + 1) + ' 组',
        remove_exercise: '删除临场动作',
        cancel_adhoc: '撤销本次速记',
        rename_exercise: '替换动作 → ' + result.plan.items[index].name,
        update_exercise: '修改属性',
        move_exercise: '调整顺序',
        set_group: '调整组合',
      };
      store.applyFloorResult(fresh, result, { exercise: index, set }, item.name + ' · ' + descriptions[change.op]);
      if (!active()) return;
      if (change.op === 'rename_exercise' && picker === this.pickerGeneration) {
        this.closePicker();
        this.catalogGymId = 0;
      }
      if (change.op === 'update_exercise') this.setData({ attributesOpen: false });
      vibrateLight();
    });
  },

  floorAddSet(event: WechatMiniprogram.Tap<{ exercise: number }>) {
    void this.mutateExercise(Number(event.currentTarget.dataset.exercise), { op: 'add_set' });
  },

  floorRemoveSet(event: WechatMiniprogram.Tap<FlowPosition>) {
    const exercise = Number(event.currentTarget.dataset.exercise);
    const setIndex = Number(event.currentTarget.dataset.set);
    const name = this.data.state?.plan?.items[exercise]?.name;
    void this.mutateExercise(exercise, { op: 'remove_set', setIndex }, `删除「${name}」第 ${setIndex + 1} 组？`);
  },

  floorRemoveExercise(event: WechatMiniprogram.Tap<{ exercise: number }>) {
    const exercise = Number(event.currentTarget.dataset.exercise);
    const item = this.data.state?.plan?.items[exercise];
    if (!item?.adHoc) return;
    void this.mutateExercise(exercise, { op: 'remove_exercise' }, `删除临场动作「${item.name}」及其全部实绩？`);
  },

  cancelAdhoc() {
    const bucket = this.currentBucket();
    if (!bucket || bucket.reopened || !this.data.focusCanResetAdhoc) return;
    const prompt = this.data.completedCount
      ? `已有 ${this.data.completedCount} 组完成，撤销会清空当日全部实绩，无法恢复。确定撤销本次速记？`
      : '撤销本次速记并清空当日实绩？原有排课草稿会保留。';
    void this.mutateExercise(0, { op: 'cancel_adhoc', confirmCancel: true }, prompt);
  },

  async resetSingleAdhocLogs() {
    const bucket = this.currentBucket();
    if (!bucket || !this.data.focusCanResetAdhoc) return;
    const valid = this.freezeTarget(bucket);
    if (!await confirmAction('清空该动作所有实绩和勾选？') || !valid()) return;
    this.ensureSyncStore().applyEdit(bucket, (rows, weightTexts) => {
      rows[0] = rows[0].map(entry => ({
        ...entry, done: false, weight: null, reps: null, rpe: null, prefilled: false, userEdited: false,
      }));
      weightTexts[0] = rows[0].map(() => '');
    }, { immediate: true });
  },

  moveFloor(event: WechatMiniprogram.Tap<{ delta: number }>) {
    const delta = Number(event.currentTarget.dataset.delta);
    void this.mutateExercise(this.data.focus.exercise, { op: 'move_exercise', delta });
  },

  groupFloor(event: WechatMiniprogram.Tap<{ method: 'normal' | 'compound' | 'superset' }>) {
    const method = event.currentTarget.dataset.method;
    const items = this.data.state?.plan?.items ?? [];
    const index = this.data.focus.exercise;
    const members = method === 'normal'
      ? items.filter(item => item.groupId === items[index]?.groupId)
      : items.slice(index, index + 2);
    if (!members.length || members.some(item => !item.adHoc || !item.id)) return;
    void this.mutateExercise(index, { op: 'set_group', method, exerciseIds: members.map(item => item.id!) });
  },

  openAttributes() {
    const item = this.data.focusMove;
    const bucket = this.currentBucket();
    if (!item?.adHoc || !bucket) return;
    this.panelTarget = this.freezeTarget(bucket);
    this.setData({
      attributesOpen: true,
      exerciseCue: item.cue ?? '',
      exerciseRest: String(item.restSec ?? ''),
      exerciseLoad: item.loadUnit === 'lb' || item.loadUnit === 'kg' ? item.loadUnit : '自重',
      exerciseUnit: item.unit,
    });
  },

  switchAttribute(event: WechatMiniprogram.Tap<{ field: string }>) {
    const { exerciseLoad, exerciseUnit } = this.data;
    if (event.currentTarget.dataset.field === 'unit') {
      this.setData({ exerciseUnit: exerciseUnit === '次' ? '秒' : '次' });
    } else {
      this.setData({ exerciseLoad: exerciseLoad === 'kg' ? 'lb' : exerciseLoad === 'lb' ? '自重' : 'kg' });
    }
  },

  saveAttributes() {
    if (!this.panelTarget?.()) return notify('记录已变化，请重新打开属性');
    const { exerciseRest, exerciseCue, exerciseUnit, exerciseLoad } = this.data;
    const restSec = exerciseRest === '' ? null : Number(exerciseRest);
    if (restSec != null && (!Number.isInteger(restSec) || restSec < 0 || restSec > 1800)) {
      return notify('间歇须为 0–1800 秒');
    }
    this.updateFloorType(this.data.focus.exercise, {
      op: 'update_exercise', cue: exerciseCue.trim(), restSec, unit: exerciseUnit, loadUnit: exerciseLoad,
    });
  },

  updateFloorType(index: number, change: FloorChange) {
    const item = this.data.state?.plan?.items[index];
    if (!item?.adHoc) return;
    const resetLogs = item.unit !== change.unit || (item.loadUnit === '自重') !== (change.loadUnit === '自重');
    const hasLogs = this.data.rows[index].some(entry => entry.done || entry.reps != null || entry.weight != null);
    const prompt = resetLogs && hasLogs
      ? `「${item.name}」从 ${item.loadUnit} / ${item.unit} 改为 ${change.loadUnit} / ${change.unit}，将清空该动作的实绩与勾选。确认继续？`
      : undefined;
    void this.mutateExercise(index, { ...change, resetLogs }, prompt);
  },

  async openStartTemplates() {
    const bucket = this.currentBucket();
    if (!bucket || bucket.state.plan) return;
    this.panelTarget = this.freezeTarget(bucket);
    this.setData({ startTemplateOpen: true });
    await this.run(() => this.loadResources());
  },

  startFrom(event: WechatMiniprogram.Tap<{ id?: string }>) {
    const bucket = this.currentBucket();
    const templateId = event.currentTarget.dataset.id;
    if (!bucket || bucket.state.plan || (templateId && !this.panelTarget?.())) return;
    void this.runFloor(bucket, async (fresh, active, current) => {
      const result = await coachRequest<FloorProgressResponse>('floor/start-from', {
        student: fresh.studentId,
        day: fresh.day,
        planInstanceId: fresh.planInstanceId,
        mode: templateId ? 'template' : 'last_session',
        templateId,
      });
      if (!current()) return;
      fresh.floorView = 'focus';
      this.ensureSyncStore().applyFloorResult(fresh, result, { exercise: 0, set: 0 },
        templateId ? '临场新增 · 套用模板' : '临场新增 · 沿用上次课');
      if (active()) this.setData({ startTemplateOpen: false });
    });
  },

  openPlanTemplate() {
    const bucket = this.currentBucket();
    if (!bucket?.state.plan) return;
    this.panelTarget = this.freezeTarget(bucket);
    this.setData({ templateOpen: true, planTemplateName: '', includeLoad: false });
  },

  toggleIncludeLoad() {
    this.setData({ includeLoad: !this.data.includeLoad });
  },

  savePlanTemplate() {
    const bucket = this.currentBucket();
    const name = this.data.planTemplateName.trim();
    const includeLoad = this.data.includeLoad;
    if (!name) return notify('请填写模板名');
    if (!bucket || !this.panelTarget?.()) return notify('记录已变化，请重新打开');
    void this.runFloor(bucket, async (fresh, active) => {
      await coachRequest('templates/create', {
        ...writeTarget(fresh),
        source: 'plan',
        feedbackId: fresh.state.feedback?.id,
        name,
        includeLoad,
      });
      if (active()) {
        this.setData({ templateOpen: false });
        notify('已保存到本馆模板');
      }
    });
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
    const gymId = this.data.roster?.activeGym?.id;
    if (!gymId || (this.catalogGymId === gymId && this.catalogItems.length)) return;
    const request = ++this.catalogRequest;
    const gen = this.navGeneration;
    const current = () => request === this.catalogRequest && this.navGeneration === gen &&
      this.data.roster?.activeGym?.id === gymId;
    this.setData({ catalogLoading: true });
    try {
      const fetched = await fetchCoachCatalog(gymId);
      const roster = this.data.roster;
      if (!current() || !roster) return;
      this.catalogGymId = gymId;
      this.catalogItems = fetched.catalog;
      const mergedRoster: Roster = {
        ...roster,
        customExercises: fetched.customExercises,
        moves: Array.from(new Set([...roster.moves, ...fetched.customExercises.map(e => e.name)])),
      };
      this.rebuildCatalogIndex(mergedRoster, this.data.state?.recentExerciseNames ?? []);
      this.setData({ roster: mergedRoster });
      if (this.data.pickerOpen) this.refreshPickerMatches(this.data.pickerQuery, this.data.pickerGroup);
    } catch (error) {
      if (current() && this.data.pickerOpen) notify('暂用本地动作列表 · ' + errorText(error));
    } finally {
      if (current()) this.setData({ catalogLoading: false });
    }
  },

  refreshPickerMatches(query: string, group: PickerGroup) {
    const { matches, canUseFreeText, total } = filterPickerItems(this.catalogIndex, {
      query,
      group,
      selectedNames: this.data.pickerSelected.map(item => item.name),
      limit: this.data.pickerLimit,
    });
    this.setData({ pickerMatches: matches, pickerTotal: total, pickerCanUseFreeText: canUseFreeText });
  },

  pickerKeyboard(event: { detail: { height: number } }) {
    if (this.data.pickerOpen) this.setData({ pickerKeyboardHeight: event.detail.height });
  },

  loadMorePicker() {
    this.setData({ pickerLimit: this.data.pickerLimit + PICKER_PAGE_SIZE });
    this.refreshPickerMatches(this.data.pickerQuery, this.data.pickerGroup);
  },

  pickerImageError(event: WechatMiniprogram.Tap<{ name: string; src: string }>) {
    const { name, src } = event.currentTarget.dataset;
    const item = this.catalogIndex.find(row => row.name === name);
    if (!item || !src || item.thumbnail !== src) return;
    item.thumbnail = src === item.poster ? '' : item.poster;
    this.refreshPickerMatches(this.data.pickerQuery, this.data.pickerGroup);
  },

  previewExercise(event: WechatMiniprogram.Tap<{ name: string }>) {
    const item = this.data.pickerMatches.find(row => row.name === event.currentTarget.dataset.name);
    if (!item?.previewVideo) return notify('暂无演示视频');
    this.setData({ pickerPreview: item });
  },

  previewError(event: WechatMiniprogram.Tap<{ src: string }>) {
    const item = this.data.pickerPreview;
    if (!item || item.previewVideo !== event.currentTarget.dataset.src) return;
    if (item.video && item.video !== item.previewVideo) {
      this.setData({ pickerPreview: { ...item, previewVideo: item.video } });
    } else {
      this.closePreview();
      notify('演示暂时无法播放');
    }
  },

  closePreview() {
    this.setData({ pickerPreview: null });
  },

  openPicker(mode: PickerMode, index = -1) {
    const roster = this.data.roster;
    const bucket = this.currentBucket();
    if (!roster || !bucket || bucket.state.feedback || bucket.structuralPending) return;
    this.pickerGeneration++;
    this.pickerTarget = this.freezeTarget(bucket, index);
    this.rebuildCatalogIndex(roster, bucket.state.recentExerciseNames ?? []);
    this.setData({
      pickerOpen: true,
      pickerSaving: false,
      pickerMode: mode,
      replacing: index,
      replaceAdhoc: Boolean(bucket.state.plan?.items[index]?.adHoc),
      pickerKeyboardHeight: 0,
      pickerLimit: PICKER_PAGE_SIZE,
      pickerQuery: '',
      pickerGroup: '全部',
      pickerFreeMuscle: '',
      pickerSelected: [],
      pickerPreview: null,
      testOpen: false,
      settingsOpen: false,
      shiftOpen: false,
    });
    this.refreshPickerMatches('', '全部');
    void this.ensureCoachCatalogLoaded();
  },

  openFloorPicker() {
    this.openPicker('floor');
  },

  openPlanPicker() {
    this.openPicker('plan');
  },

  choose(event: WechatMiniprogram.Tap<{ index: number }>) {
    this.openPicker('replace', Number(event.currentTarget.dataset.index));
  },

  closePicker() {
    this.pickerGeneration++;
    this.pickerTarget = null;
    this.setData({
      pickerOpen: false, pickerSaving: false, pickerPreview: null, replacing: -1,
      pickerQuery: '', pickerSelected: [], pickerFreeMuscle: '',
    });
  },

  pickPickerGroup(event: WechatMiniprogram.Tap<{ group: PickerGroup }>) {
    const group = event.currentTarget.dataset.group;
    this.setData({ pickerGroup: group, pickerLimit: PICKER_PAGE_SIZE });
    this.refreshPickerMatches(this.data.pickerQuery, group);
  },

  pickFreeMuscle(event: WechatMiniprogram.Tap<{ muscle: string }>) {
    const muscle = event.currentTarget.dataset.muscle;
    this.setData({ pickerFreeMuscle: this.data.pickerFreeMuscle === muscle ? '' : muscle });
  },

  selectionFor(name: string): PickerSelection {
    const found = this.catalogIndex.find(item => item.name === name);
    return {
      name,
      sets: 3,
      loadUnit: found?.defaultLoadUnit ?? inferLoadUnit(name),
      unit: found?.defaultUnit ?? inferExerciseUnit(name),
      muscles: found?.muscles ?? (this.data.pickerFreeMuscle ? [this.data.pickerFreeMuscle] : []),
    };
  },

  togglePickerOption(event: WechatMiniprogram.Tap<{ name: string }>) {
    const name = event.currentTarget.dataset.name;
    const current = this.data.pickerSelected;
    const base = this.data.pickerMode === 'replace' ? [] : current;
    const next = current.some(item => item.name === name)
      ? current.filter(item => item.name !== name)
      : [...base, this.selectionFor(name)];
    this.setData({ pickerSelected: next });
    this.refreshPickerMatches(this.data.pickerQuery, this.data.pickerGroup);
  },

  pickFreeTextExercise() {
    const name = this.data.pickerQuery.trim();
    if (!name || this.data.pickerSelected.some(item => item.name === name)) return;
    if (name.length > 60) return notify('动作名称最多 60 字');
    const base = this.data.pickerMode === 'replace' ? [] : this.data.pickerSelected;
    this.setData({
      pickerSelected: [...base, this.selectionFor(name)],
      pickerQuery: '',
      pickerFreeMuscle: '',
      pickerLimit: PICKER_PAGE_SIZE,
    });
    this.refreshPickerMatches('', this.data.pickerGroup);
  },

  quickStartRecentExercise(event: WechatMiniprogram.Tap<{ name: string }>) {
    const name = event.currentTarget.dataset.name;
    if (name && !this.data.state?.plan) void this.submitFloorSelections([this.selectionFor(name)]);
  },

  adjustPickerSelection(event: WechatMiniprogram.Tap<{ index: number; delta?: number; toggle?: 'load' | 'unit' | 'remove' }>) {
    const { index, delta, toggle } = event.currentTarget.dataset;
    const idx = Number(index);
    const next = [...this.data.pickerSelected];
    const item = next[idx];
    if (!item) return;
    if (toggle === 'remove') {
      next.splice(idx, 1);
    } else if (toggle === 'load') {
      const order: Array<Exclude<LoadUnit, '%1RM'>> = ['kg', '自重', 'lb'];
      next[idx] = { ...item, loadUnit: order[(order.indexOf(item.loadUnit) + 1) % order.length] };
    } else if (toggle === 'unit') {
      next[idx] = { ...item, unit: item.unit === '次' ? '秒' : '次' };
    } else {
      const sets = Math.max(1, Math.min(30, item.sets + Number(delta || 0)));
      next[idx] = { ...item, sets, manualSets: true };
    }
    this.setData({ pickerSelected: next });
    this.refreshPickerMatches(this.data.pickerQuery, this.data.pickerGroup);
  },

  confirmPicker() {
    if (!this.data.pickerOpen || this.data.pickerSaving || this.data.structuralPending) return;
    if (!this.pickerTarget?.()) return notify('训练已变化，请重新选择');
    const name = this.data.pickerQuery.trim();
    const list = this.data.pickerSelected.length ? this.data.pickerSelected : name ? [this.selectionFor(name)] : [];
    if (!list.length) return notify('请先选择或输入至少一个动作');
    if (this.data.pickerMode === 'replace') {
      const index = this.data.replacing;
      const { name, unit, loadUnit, muscles } = list[0];
      if (this.data.replaceAdhoc) {
        this.updateFloorType(index, { op: 'rename_exercise', name, unit, loadUnit, muscles });
      } else {
        void this.replaceScheduled(index, list[0]);
      }
    } else if (this.data.pickerMode === 'floor') {
      void this.submitFloorSelections(list);
    } else {
      void this.submitPlanSelections(list);
    }
  },

  async registerSelection(item: PickerSelection): Promise<void> {
    if (this.data.roster?.moves.includes(item.name)) return;
    await coachRequest('exercises', { name: item.name, muscles: item.muscles, notes: '' });
  },

  async replaceScheduled(index: number, selection: PickerSelection) {
    const bucket = this.currentBucket();
    const generation = this.pickerGeneration;
    if (!bucket || !await confirmAction('改为「' + selection.name + '」并保留组次、负荷等处方？')) return;
    if (generation !== this.pickerGeneration || !this.pickerTarget?.()) return;
    await this.runFloor(bucket, async (fresh, active, current) => {
      await this.registerSelection(selection);
      if (!current() || !active() || generation !== this.pickerGeneration) return;
      const previous = fresh.state.plan?.items[index].name;
      const saved = await coachRequest<{ rev: number }>('replace-exercise', {
        ...writeTarget(fresh), index, name: selection.name,
      });
      const store = this.ensureSyncStore();
      if (!current()) return;
      const latest = await coachRequest<DayState>('day?student=' + fresh.studentId + '&day=' + fresh.day);
      if (!current()) return;
      const confirmed = latest.plan?.rev === saved.rev && latest.plan.items[index]?.name === selection.name &&
        latest.workout?.reopenToken === fresh.reopenToken;
      store.applyDay(fresh, latest, fresh.focus, confirmed ? '替换动作 · ' + previous + ' → ' + selection.name : undefined);
      if (!active() || generation !== this.pickerGeneration) return;
      this.catalogGymId = 0;
      this.closePicker();
      if (!this.data.draftDirty && fresh.state.draft) this.setData({ draftItems: toDraftViews(fresh.state.draft.items) });
      notify('已换为「' + selection.name + '」');
    });
  },

  async submitFloorSelections(selections: PickerSelection[]) {
    const bucket = this.currentBucket();
    if (!bucket || bucket.state.feedback) return;
    const generation = this.pickerGeneration;
    const entries: AdHocEntry[] = selections.map(sel => ({
      name: sel.name,
      unit: sel.unit,
      loadUnit: sel.loadUnit,
      ...(sel.manualSets ? { sets: sel.sets } : {}),
      ...(sel.muscles.length ? { muscles: sel.muscles } : {}),
    }));
    await this.runFloor(bucket, async (fresh, active, current) => {
      const start = fresh.state.plan?.items.length ?? 0;
      const result = await coachRequest<FloorProgressResponse>(fresh.planId ? 'floor/append' : 'adhoc/save', {
        ...writeTarget(fresh),
        plan: fresh.planId || null,
        entries,
        prefill: true,
        confirm: false,
      });
      if (!current()) return;
      fresh.floorView = 'focus';
      this.ensureSyncStore().applyFloorResult(fresh, result, { exercise: start, set: 0 },
        '临场新增 · ' + entries.map(entry => entry.name).join('、'));
      if (!active() || generation !== this.pickerGeneration) return;
      if (selections.some(item => !this.data.roster?.moves.includes(item.name))) this.catalogGymId = 0;
      this.closePicker();
      vibrateLight();
      notify(`已加入 ${selections.length} 个动作`);
    });
  },

  async submitPlanSelections(selections: PickerSelection[]) {
    const generation = this.pickerGeneration;
    const active = () => generation === this.pickerGeneration && this.pickerTarget?.();
    this.setData({ pickerSaving: true });
    try {
      for (const selection of selections) {
        await this.registerSelection(selection);
        if (!active()) return;
      }
      const added = toDraftViews(selections.map(item => ({
        name: item.name, sets: item.sets, qty: item.unit === '秒' ? 30 : 10,
        unit: item.unit, loadUnit: item.loadUnit, targetRpe: 8, restSec: 90,
      })));
      this.catalogGymId = 0;
      this.setData({ draftItems: [...this.data.draftItems, ...added] });
      this.closePicker();
      this.markDraftEdited();
      notify(`已加入 ${added.length} 个动作`);
    } catch (error) {
      if (active()) notify(errorText(error));
    } finally {
      if (generation === this.pickerGeneration) this.setData({ pickerSaving: false });
    }
  },

  toggleHighlights() {
    this.setData({ highlightsOpen: !this.data.highlightsOpen });
  },

  // --- Student Quick Settings Drawer ---
  toggleSettings() {
    this.setData({
      settingsOpen: !this.data.settingsOpen,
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
    const bucket = this.currentBucket();
    if (!bucket) return;
    const name = this.data.editName.trim();
    const weeklyGoal = Number(this.data.editGoal);
    if (!name) return notify('请填写学员姓名');
    if (!Number.isInteger(weeklyGoal) || weeklyGoal < 1 || weeklyGoal > 7) return notify('周目标须为 1–7');
    const rawWeight = this.data.editWeight.trim();
    const weightKg = rawWeight ? Number(rawWeight) : null;
    if (weightKg != null && (!/^\d+(\.\d)?$/.test(rawWeight) || weightKg < 20 || weightKg > 300)) {
      return notify('体重须为 20–300 kg，最多 1 位小数');
    }
    void this.run(async () => {
      if (!await this.ensureCleanBeforeNavigate()) return;
      const updatedMeta = await coachRequest<{ profileRev?: number }>('student/update', {
        student: learner.id,
        name,
        weeklyGoal,
        profileRev: learner.profileRev,
      });
      if (this.currentBucket() !== bucket) return;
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
      if (this.currentBucket() !== bucket) return;
      if (!learner.isSubstitute && this.data.substituteOptions.length) {
        const coachUserIds = this.data.substituteOptions.filter(o => o.selected).map(o => o.id);
        await coachRequest('student/coaches', { student: learner.id, coachUserIds });
      }
      if (this.currentBucket() !== bucket) return;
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
        const frozenGen = this.navGeneration;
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
          if (this.navGeneration !== frozenGen || this.data.learner?.id !== frozenStudentId || this.data.day !== frozenDay) {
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
          if (this.navGeneration === frozenGen && this.data.learner?.id === frozenStudentId && this.data.day === frozenDay) {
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
    const gen = this.navGeneration;
    const cal = await coachRequest<CalendarResponse>(`calendar?student=${studentId}&day=${weekStart}`);
    if (gen !== this.navGeneration || this.data.learner?.id !== studentId || this.data.day !== day) return;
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

  editDraftNum(event: WechatMiniprogram.Tap<{ index: number; key: 'sets' | 'qty' | 'load'; delta: number }>) {
    const { index, key: fieldKey, delta } = event.currentTarget.dataset;
    const idx = Number(index);
    const items = this.data.draftItems.map((item, i) => {
      if (i !== idx) return item;
      if (fieldKey === 'sets') {
        return adjustDraftSets(item, (Number(item.sets) || 1) + Number(delta));
      }
      if (fieldKey === 'load') {
        const load = (Number(item.loadText) || 0) + Number(delta);
        const next = item.loadUnit === '%1RM' ? Math.min(200, Math.max(1, load)) : Math.min(2000, Math.max(0, load));
        return applyDraftField(item, 'loadText', String(Number(next.toFixed(item.loadUnit === 'kg' ? 1 : 2))));
      }
      const nextQty = Math.max(1, Math.min(3600, (Number(item.qtyText) || item.qty || 1) + Number(delta)));
      return applyDraftField(item, 'qtyText', String(nextQty));
    });
    this.setData({ draftItems: items });
    this.markDraftEdited();
  },

  editDraftField(event: WechatMiniprogram.Input<{ index: number; key: 'loadText' | 'rpeText' | 'restText' | 'cue' | 'qtyText' }>) {
    const { index, key: fieldKey } = event.currentTarget.dataset;
    const idx = Number(index);
    const raw = event.detail.value;
    const item = this.data.draftItems[idx];
    if (!item) return;
    if (fieldKey === 'loadText' && item.loadUnit === 'kg' && !/^\d*(\.\d?)?$/.test(raw)) return item.loadText;
    const items = [...this.data.draftItems];
    items[idx] = applyDraftField(item, fieldKey, raw);
    this.setData({ draftItems: items });
    this.markDraftEdited();
    return raw;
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
      if (next !== '自重') return { ...item, loadUnit: next };
      return {
        ...item,
        loadUnit: next,
        loadText: '',
        load: null,
        setTargets: item.setTargets?.map(target => ({ ...target, load: null })),
      };
    });
    this.setData({ draftItems: items });
    this.markDraftEdited();
  },

  moveDraftItem(event: WechatMiniprogram.Tap<{ index: number; delta: number }>) {
    const idx = Number(event.currentTarget.dataset.index);
    const list = moveExerciseBlock(this.data.draftItems, idx, Number(event.currentTarget.dataset.delta));
    if (list !== this.data.draftItems) this.applyDraftStructure(list);
  },

  removeDraftItem(event: WechatMiniprogram.Tap<{ index: number }>) {
    const idx = Number(event.currentTarget.dataset.index);
    this.applyDraftStructure(this.data.draftItems.filter((_, i) => i !== idx));
  },

  applyDraftStructure(list: DraftItemView[]) {
    const draftItems = cleanupBrokenGroups(list).map(item => ({
      ...item, structureBadges: structureBadgesFor(item),
    }));
    this.setData({ draftItems });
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
    if (!Number.isInteger(weeks) || weeks < 2 || weeks > 52) return notify('周数须为 2–52');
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
    const gen = this.navGeneration;
    const res = await coachRequest<{ teams: TrainingTeam[]; templates: TrainingTemplate[] }>('resources');
    if (gen !== this.navGeneration) return;
    this.setData({
      teams: res.teams ?? [],
      templates: res.templates ?? [],
      templateNames: (res.templates ?? []).map(t => t.name),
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
  managementGuard(): () => boolean {
    const generation = this.navGeneration;
    const token = coachToken();
    const { roster, isAdmin } = this.data;
    return () => Boolean(roster && generation === this.navGeneration && coachToken() === token &&
      this.data.roster?.activeGym?.id === roster.activeGym?.id &&
      this.data.roster?.user.id === roster.user.id && this.data.isAdmin === isAdmin);
  },

  async loadStaff() {
    if (!this.data.isAdmin || !this.data.roster) return;
    const current = this.managementGuard();
    const seq = ++this.staffRequestSeq;
    const res = await coachRequest<{ staff: GymStaff[] }>('gym/staff');
    if (seq !== this.staffRequestSeq || !current()) return;
    const meId = this.data.roster.user.id;
    const superadmin = this.data.isSuperadmin;
    const staffList: StaffRowView[] = (res.staff ?? []).map(item => ({
      ...item,
      canManage: item.userId !== meId && !item.isSuperadmin && (superadmin || item.role !== 'gym_admin'),
    }));
    this.setData({ staffList });
  },

  toggleNewStaff() {
    if (this.data.busy || !this.data.isAdmin) return;
    this.setData({ newStaffOpen: !this.data.newStaffOpen, attachStaffOpen: false });
  },

  toggleAttachStaff() {
    if (this.data.busy || !this.data.isAdmin) return;
    this.setData({ attachStaffOpen: !this.data.attachStaffOpen, newStaffOpen: false });
  },

  toggleEditStaff(event: WechatMiniprogram.Tap<{ id: number }>) {
    if (this.data.busy || !this.data.isAdmin) return;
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
    if (this.data.busy || !this.data.isAdmin) return;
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

  toggleReassign() {
    if (!this.data.isAdmin || this.data.busy) return;
    this.setData({ reassignOpen: !this.data.reassignOpen });
  },

  toggleBrand() {
    if (!this.data.isAdmin || this.data.busy) return;
    this.setData({ brandOpen: !this.data.brandOpen });
  },

  pickReassignStudent(event: WechatMiniprogram.Input) {
    if (!this.data.isAdmin || this.data.busy) return;
    const index = Number(event.detail.value);
    const student = this.data.roster?.students[index];
    if (!student) return;
    this.setData({
      reassignStudentIndex: index,
      reassignStudentId: student.id,
      reassignMissing: this.data.reassignMissing && !this.data.reassignCoachId,
    });
  },

  pickReassignCoach(event: WechatMiniprogram.Input) {
    if (!this.data.isAdmin || this.data.busy) return;
    const index = Number(event.detail.value);
    const coach = this.data.roster?.coaches[index];
    if (!coach) return;
    this.setData({
      reassignCoachIndex: index,
      reassignCoachId: coach.id,
      reassignMissing: this.data.reassignMissing && !this.data.reassignStudentId,
    });
  },

  reassignStudent() {
    const { roster, isAdmin, busy, reassignStudentId, reassignCoachId } = this.data;
    if (!isAdmin || busy || !roster) return;
    this.setData({ reassignOpen: true });
    const student = roster.students.find(item => item.id === reassignStudentId);
    const coach = roster.coaches.find(item => item.id === reassignCoachId);
    if (!student || !coach) return notify('请重新选择学员和负责教练');
    const current = this.managementGuard();
    void this.run(async () => {
      await coachRequest('gym/students/reassign', { studentId: student.id, coachUserId: coach.id });
      if (!current()) return;
      await Promise.all([this.loadRoster(), this.loadStaff()]);
      if (current()) notify(`已将「${student.name}」分配给 ${coach.displayName}`);
    });
  },

  saveGymBrand() {
    if (!this.data.isAdmin || this.data.busy || !this.data.roster) return;
    this.setData({ brandOpen: true });
    const name = this.data.brandName.trim();
    const goal = Number(this.data.brandGoal);
    if (!name) return notify('请填写场馆名称');
    if (!Number.isInteger(goal) || goal < 1 || goal > 7) return notify('默认周目标须为 1–7');
    const current = this.managementGuard();
    void this.run(async () => {
      await coachRequest('gym/settings', {
        name,
        slogan: this.data.brandSlogan.trim(),
        defaultWeeklyGoal: goal,
      });
      if (!current()) return;
      this.setData({ brandDirty: false });
      await this.loadRoster();
      if (current()) notify('场馆设置已保存');
    });
  },

  issueJoinCode() {
    if (!this.data.roster || this.data.busy) return;
    const current = this.managementGuard();
    const seq = ++this.joinCodeRequestSeq;
    void this.run(async () => {
      const res = await coachRequest<BindCode>('gym-join-code', {});
      if (seq !== this.joinCodeRequestSeq || !current()) return;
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

  toggleTest() {
    this.setData({ testOpen: !this.data.testOpen, pickerOpen: false, settingsOpen: false });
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
      const gen = this.navGeneration;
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
      if (gen !== this.navGeneration) return;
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
        notify('专项测试已保存');
      }
    });
  },

  issueBindCode() {
    const { learner } = this.data;
    if (!learner) return;
    void this.run(async () => {
      const gen = this.navGeneration;
      const res = await coachRequest<BindCode>('bind-code', { student: learner.id });
      const roster = this.data.roster;
      if (!roster || gen !== this.navGeneration || this.data.learner?.id !== learner.id) return;
      const updated = { ...learner, activeBindCode: { code: res.code, expiresAt: res.expiresAt } };
      const refresh = (students: Learner[]) => students.map(item => item.id === learner.id ? updated : item);
      this.setData({
        bindCode: currentBindCode(updated),
        learner: updated,
        roster: { ...roster, students: refresh(roster.students) },
        filteredStudents: refresh(this.data.filteredStudents),
        pinnedStudents: refresh(this.data.pinnedStudents),
      });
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
      rows[ex][set] = applyActual(rows[ex][set], patch);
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
    const rounded = field === 'weight' ? Number(next.toFixed(entry.unit === 'lb' ? 2 : 1)) : Math.round(next);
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
    }, {
      operation: done ? undefined : { kind: 'undo', exercise: ex, targets: [set] },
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
    const bucket = this.currentBucket();
    if (!bucket?.state.plan || bucket.state.feedback || bucket.structuralPending || bucket.conflict) return;
    if (!this.data.canFinish) return notify('请先勾选完成组或手填实绩');
    this.panelTarget = this.freezeTarget(bucket);
    this.setData({
      finishOpen: true,
      sessionRpe: bucket.reopenDraft?.rpe ?? null,
      coachNote: bucket.reopenDraft?.coachNote ?? '',
    });
  },

  pickSessionRpe(event: WechatMiniprogram.Tap<{ value: number }>) {
    const rpe = Number(event.currentTarget.dataset.value);
    this.setData({ sessionRpe: this.data.sessionRpe === rpe ? null : rpe });
  },

  async submitFinish() {
    const bucket = this.currentBucket();
    const valid = this.panelTarget;
    if (!bucket?.state.plan || !valid?.() || !this.data.finishOpen || bucket.structuralPending) return;
    const { sessionRpe, coachNote } = this.data;
    const auto = !bucket.rows.some(row => row.some(entry => entry.done));
    const count = bucket.rows.reduce((total, row) => total + row.filter(editedResult).length, 0);
    if (auto && !count) return notify('请先勾选完成组或手填实绩');
    if (auto && !await confirmAction(`检测到 ${count} 组已手填实绩但未勾选，是否自动勾选并结课？`)) return;
    if (!valid() || this.panelTarget !== valid) return;
    const setLogs = bucket.rows.map(row => row.map(entry => ({
      ...entry,
      done: entry.done || (auto && editedResult(entry)),
    })));
    const ignored = bucket.state.plan.items.filter((item, index) =>
      item.adHoc && !setLogs[index].some(entry => entry.done),
    );
    if (ignored.length && !await confirmAction('将忽略未完成的临场动作：' +
        ignored.map(item => item.name).join('、') + '。确认结课？')) return;
    if (!valid() || this.panelTarget !== valid) return;
    await this.runFloor(bucket, async (fresh, active, current) => {
      const payload = {
        ...writeTarget(fresh),
        rev: fresh.workoutRev,
        setLogs,
        trimAdhoc: true,
        rpe: sessionRpe,
        coachNote: coachNote.trim(),
      };
      const signature = JSON.stringify(payload);
      if (fresh.submission?.signature !== signature) {
        fresh.submission = { signature, id: makeClientRequestId() };
      }
      await coachRequest('feedback', { ...payload, clientRequestId: fresh.submission.id });
      if (!current()) return;
      await this.ensureSyncStore().refreshDay(fresh);
      if (active()) {
        this.setData({ finishOpen: false });
        vibrateLight();
      }
    });
  },

  async reopenFeedback() {
    const bucket = this.currentBucket();
    const feedbackId = bucket?.state.feedback?.id;
    if (!bucket || !feedbackId) return;
    const valid = this.freezeTarget(bucket);
    if (!await confirmAction('重新打开修改？原结课数据会保留到重新保存。') || !valid()) return;
    await this.runFloor(bucket, async (fresh, _active, current) => {
      const result = await coachRequest<FloorProgressResponse>('feedback/reopen', {
        ...writeTarget(fresh), feedbackId,
      });
      if (!current()) return;
      fresh.floorView = 'focus';
      this.ensureSyncStore().applyFloorResult(fresh, result, { exercise: 0, set: 0 }, '重开修改');
    });
  },

  async cancelReopen() {
    const bucket = this.currentBucket();
    if (!bucket?.reopened || !bucket.reopenToken) return;
    const valid = this.freezeTarget(bucket);
    if (!await confirmAction('放弃本次全部修改，恢复原结课记录？') || !valid()) return;
    await this.runFloor(bucket, async (fresh, _active, current) => {
      const result = await coachRequest<Pick<FloorCancelResponse, 'cancelled'>>(
        'feedback/reopen-cancel', writeTarget(fresh),
      );
      if (!current()) return;
      await this.ensureSyncStore().applyCancelResult(fresh, result);
    });
  },

  async undoCheck() {
    const bucket = this.currentBucket();
    if (!bucket || !this.data.singleCheck || this.data.dirty || bucket.state.feedback) return;
    const valid = this.freezeTarget(bucket);
    if (!await confirmAction('撤销当天唯一的完成勾选？已填写的重量、次数和计划均保留。') || !valid()) return;
    await this.runFloor(bucket, async (fresh, _active, current) => {
      const setLogs = fresh.rows.map(row => row.map(entry => ({ ...entry, done: false })));
      const workout = await coachRequest<WorkoutProgress>('workout', {
        ...writeTarget(fresh), rev: fresh.workoutRev, setLogs,
      });
      if (!current()) return;
      this.ensureSyncStore().applyDay(fresh, { ...fresh.state, workout }, fresh.focus, '撤销唯一完成勾选');
    });
  },

  toggleShift() {
    if (this.currentBucket()?.reopened) return;
    this.setData({ shiftOpen: !this.data.shiftOpen, settingsOpen: false, pickerOpen: false });
  },

  direction(event: WechatMiniprogram.Tap<{ dir: number }>) {
    const shiftDir: 1 | -1 = Number(event.currentTarget.dataset.dir) < 0 ? -1 : 1;
    this.setData({ shiftDir, ...shiftOptionsFor(shiftDir) });
  },

  scope(event: WechatMiniprogram.Input) {
    const shiftIndex = Math.min(this.data.started ? 1 : 3, Math.max(0, Number(event.detail.value)));
    if (shiftModes[shiftIndex]) this.setData({ shiftMode: shiftModes[shiftIndex], shiftIndex });
  },

  postpone() {
    void this.run(async () => {
      const { learner, state, day, shiftMode, offset, shiftDir } = this.data;
      const bucket = this.currentBucket();
      if (!learner || !state || !bucket || bucket.reopened || bucket.structuralPending) return;
      const valid = this.freezeTarget(bucket);
      if (this.data.draftDirty && !await this.flushDraftAutoSave()) return;
      const days = Number(offset);
      if (!Number.isInteger(days) || days < 1 || days > 365) {
        throw new Error('请输入 1–365 之间的整数天数');
      }
      const afterOnly = Boolean(!state.plan || state.feedback || shiftMode === 'later');
      // Flush all pending edits for this student before rescheduling
      await this.ensureSyncStore().flushAllDirty();
      if (!valid()) return;
      if (bucket.editSeq > bucket.acknowledgedSeq && !afterOnly) {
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
      if (!valid()) return;
      await this.ensureSyncStore().runStructural(bucket, async () => {
        await coachRequest('reschedule', { ...payload, version: preview.version });
      });
      if (this.currentBucket() !== bucket) return;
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
    if (this.data.bookingBusy) return notify('预约保存中，请稍候');
    const go = async () => {
      if (!await this.ensureCleanBeforeNavigate()) return;
      wx.reLaunch({ url: '/pages/login/index?choose=1' });
    };
    void go();
  },

  logout() {
    if (this.data.bookingBusy) return notify('预约保存中，请稍候');
    const exit = async () => {
      if (!await this.ensureCleanBeforeNavigate()) return;
      try {
        await coachRequest('logout', {});
      } catch (err) {
        notify('仅退出本机：' + errorText(err));
      } finally {
        clearCoachToken();
        this.reset();
      }
    };
    void exit();
  },
});
