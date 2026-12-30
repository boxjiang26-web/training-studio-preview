import type { MuscleGroup } from './muscle-groups';

export type ApiClient = <T = unknown>(path: string, data?: unknown) => Promise<T>;

export type ExerciseUnit = '次' | '秒';
export type LoadUnit = 'kg' | 'lb' | '%1RM' | '自重';
export type SetLogUnit = 'kg' | 'lb';

export interface CustomExercise {
  gymId: number;
  createdBy: number;
  id: string;
  name: string;
  category: string;
  muscles: string[];
  equipment: string[];
  notes: string;
  created: string;
  custom: true;
}

export interface CoachCatalogItem {
  id?: string;
  en?: string;
  poster?: string;
  video?: string;
  preview?: string;
  name: string;
  muscles: string[];
  equipment: string[];
  category: string;
}

export interface CoachCatalogResponse {
  catalogVersion: string;
  catalog: CoachCatalogItem[] | null;
  customExercises: CustomExercise[];
}

export type TrainingMethod = 'normal' | 'superset' | 'compound' | 'progression' | 'drop';

export interface SetTarget {
  qty: number;
  load?: number | null;
  targetRpe?: number | null;
  warmup?: boolean;
}

export interface ExerciseItem {
  id?: string;
  adHoc?: boolean;
  plannedSets?: number;
  name: string;
  sets: number;
  qty: number;
  unit: ExerciseUnit;
  load?: number | null;
  loadUnit?: LoadUnit;
  targetRpe?: number | null;
  restSec?: number | null;
  tempo?: string;
  cue?: string;
  method?: TrainingMethod;
  groupId?: string;
  setTargets?: SetTarget[];
}

export interface SetLogEntry {
  done: boolean;
  weight: number | null;
  unit: SetLogUnit;
  reps: number | null;
  rpe?: number | null;
  prefilled?: boolean;
  userEdited?: boolean;
}

export interface ExerciseMetrics {
  volumeKg: number;
  bestE1rmKg: number | null;
}

export interface SessionMetrics {
  totalVolumeKg: number;
  exercises: ExerciseMetrics[];
}

export interface StudentProfile {
  isMinor?: boolean;
  reportRecipient?: '' | ReportRecipient;
  gender: string;
  birthYear: number | null;
  heightCm: number | null;
  weightKg: number | null;
  trainingLevel: string;
  primaryGoal: string;
  goalTags?: string[];
  injuryTags: string[];
  injuryNotes: string;
}

export interface PainFlags {
  areas: string[];
  level: number;
  note: string;
}

export type Role = 'gym_admin' | 'coach';
export type SessionChannel = 'web_coach' | 'mp_student';

export interface Gym {
  id: number;
  slug: string;
  name: string;
  logoUrl: string;
  slogan: string;
  defaultWeeklyGoal: number;
  status: 'active' | 'suspended';
}

export interface User {
  id: number;
  username: string | null;
  phone: string | null;
  displayName: string;
  avatarUrl: string;
  isSuperadmin: boolean;
}

export interface GymStaff extends User {
  studentCount?: number;
  userId: number;
  gymId: number;
  role: Role;
  disabled: boolean;
}

export interface ActiveBindCode {
  code: string;
  expiresAt: number;
}

export interface Student {
  id: number;
  gymId: number;
  name: string;
  coachUserId: number;
  weeklyGoal: number;
  coachName: string;
  bound: boolean;
  archived: boolean;
  profile?: StudentProfile | null;
  profileRev?: string;
  activeBindCode?: ActiveBindCode | null;
  isSubstitute?: boolean;
  substituteCoaches?: Array<{ id: number; displayName: string }>;
}

export interface BindCode {
  code: string;
  gymId: number;
  student: number | null;
  expiresAt: number;
  mpScene: string;
}

export interface CoachIdentity {
  user: User;
  activeGym: Gym | null;
  memberships: Array<{ gymId: number; gym: Gym; role: Role }>;
  isSuperadmin: boolean;
}

export interface StudentMembership {
  gymId: number;
  gym: Gym;
  studentId: number;
  name: string;
  weeklyGoal: number;
  coachUserId: number;
  coachName: string;
}

export interface AuthResponses {
  me: { authenticated: false } | (CoachIdentity & { authenticated: true });
  login: CoachIdentity & { ok: true };
  wechatLogin: {
    token: string;
    user: User;
    memberships: StudentMembership[];
    activeMembership: StudentMembership | null;
  };
}

export interface MeResponse extends CoachIdentity {
  gymRole: Role | null;
  moves: string[];
  customExercises: CustomExercise[];
  students: Student[];
  archivedStudents?: Student[];
}

export interface DraftSnapshot {
  rev: number;
  items: ExerciseItem[];
}

export interface PublishedPlan {
  id: number;
  instanceId?: string | null;
  kind: 'scheduled' | 'adhoc';
  rev: number;
  items: ExerciseItem[];
}

export interface WorkoutProgress {
  plan: number;
  reopenToken?: string;
  reopened?: boolean;
  reopenDraft?: { rpe: number | null; coachNote: string; adhocNote: string };
  rev: number;
  setLogs: SetLogEntry[][];
  source: 'coach' | 'student';
}

export interface SessionFeedback {
  id: string;
  coachNote?: string;
  plan: number;
  rpe: number | null;
  source?: 'coach' | 'student';
  note: string;
  sets: boolean[][];
  submittedAt?: string | null;
  setLogs?: SetLogEntry[][] | null;
  painFlags?: PainFlags | null;
  metrics?: SessionMetrics | null;
}

export interface PreviousPerformance {
  rawName: string;
  unit: ExerciseUnit;
  day: string;
  sets: SetLogEntry[];
  summary: string;
}

export interface ReadinessRow {
  day: string;
  sleep: number;
  fatigue: number;
  soreness: number;
  mood: number;
  score: number;
  note: string;
  updated: string;
}

export interface QuickReadiness {
  level: 'good' | 'normal' | 'tired';
  reasons?: Array<'sleep' | 'fatigue' | 'soreness' | 'mood'>;
  note?: string;
}

export interface RecentRecords {
  recentHighlights: {
    day: string | null;
    exercises: Array<{ name: string; unit: ExerciseUnit; summary: string }>;
    assessments: AssessmentRow[];
  };
  recentExerciseNames: string[];
  recentAssessmentMetrics: Array<Pick<AssessmentRow, 'metric' | 'unit' | 'condition'> & {
    lastScore: number;
    lastDay: string;
  }>;
}

export interface MobileCoachStudent extends Pick<Student, 'id' | 'name' | 'weeklyGoal' | 'coachUserId' | 'coachName' | 'bound' | 'activeBindCode'> {
  isMinor: boolean;
  isSubstitute: boolean;
  profileRev: string;
  substituteCoaches: Array<{ id: number; displayName: string }>;
}

export interface MobileCoachRosterResponse extends Pick<CoachIdentity, 'user' | 'activeGym' | 'memberships'> {
  gymRole: Role;
  customExercises: CustomExercise[];
  coaches: Array<{ id: number; displayName: string; role: Role }>;
  archivedStudents: MobileCoachStudent[];
  moves: string[];
  students: Array<MobileCoachStudent & RecentRecords & {
    status: '训练中' | '待训练' | '已完成' | '未排课';
    inProgress: boolean;
    injuryTags: string[];
    goalTags: string[];
    primaryGoal: string;
    lowReadiness: boolean;
    readinessScore: number | null;
  }>;
}

export interface DayState extends Partial<RecentRecords> {
  previousPerformances?: Record<string, PreviousPerformance>;
  studentBodyWeightKg?: number | null;
  latestE1rms?: Record<string, number>;
  studentProfile?: StudentProfile | null;
  readiness?: ReadinessRow | null;
  isSubstitute?: boolean;
  dayPlanIds?: number[];
  workout?: WorkoutProgress | null;
  draft: DraftSnapshot | null;
  plan: PublishedPlan | null;
  feedback: SessionFeedback | null;
}

export interface CalendarDay {
  completed?: boolean;
  day: string;
  names: string[];
  published: boolean;
  revision?: number;
  dirty?: boolean;
  rpe?: number | null;
}

export interface CalendarHistoryItem {
  day: string;
  names: string[];
  rpe: number | null;
}

export interface CalendarResponse {
  days: CalendarDay[];
  history: CalendarHistoryItem[];
}

export interface TrainingTeam {
  gymId: number;
  coachUserId: number;
  id: string;
  name: string;
  members: number[];
}

export interface TrainingTemplate {
  gymId: number;
  createdBy: number;
  shared: boolean;
  id: string;
  name: string;
  items: ExerciseItem[];
}

export interface AssessmentRow {
  day: string;
  metric: string;
  unit: string;
  condition: string;
  note: string;
  rawName?: string;
  score: number;
  delta?: number | null;
}

export interface TrainingCycle {
  id: string;
  student: number;
  goal: string;
  start_day: string;
  weeks: number;
}

export interface CycleWeekReview {
  start: string;
  published: boolean;
  sessions: number;
  reported: number;
  planned: number;
  completed: number;
  rpe: number | null;
  volumeKg?: number | null;
  volumeDeltaPct?: number | null;
  topE1rms?: Array<{ exercise: string; e1rmKg: number }>;
  tests: AssessmentRow[];
}

export interface CycleReportData {
  name: string;
  goal: string;
  start: string;
  weeks: CycleWeekReview[];
  note: string;
}

export interface WeeklyRing {
  completedSessions: number;
  weeklyGoal: number;
  completedSets: number;
  completedTargets?: number;
  plannedSets: number;
  sessionRatio: number;
  setRatio: number;
}

export interface SessionPr {
  exercise: string;
  rawName?: string;
  kind: 'e1rm' | 'max_weight' | 'max_reps' | 'max_duration';
  unit: 'kg' | '次' | '秒';
  delta: number | null;
  value: number;
  previous: number | null;
}

export interface PRRecord extends SessionPr {
  day: string;
  metric: 'e1rmKg' | 'weightKg' | 'reps' | 'seconds';
}

export interface TrendPoint {
  day: string;
  value: number;
}

export interface SessionSummaryResponse {
  id: string;
  isMinor: boolean;
  day: string;
  studentId: number;
  studentName: string;
  gymBrand: Pick<Gym, 'name' | 'logoUrl' | 'slogan'>;
  totalVolumeKg: number;
  completedSets: number;
  plannedSets: number;
  totalDurationSec: number;
  isBodyweightOnly: boolean;
  rpe: number | null;
  metrics: SessionMetrics;
  painAlert: boolean;
  exercises: Array<ExerciseMetrics & {
    name: string;
    unit: ExerciseUnit;
    plannedSets: number;
    completedSets: number;
    durationSec: number;
  }>;
  newPrs: SessionPr[];
  weeklyRing: AnalyticsResponse['weeklyRing'];
  streakWeeks: number;
}

export interface ComparisonTotals {
  sets: number;
  prevSets: number;
  setsDelta: number;
  volumeKg: number;
  prevVolumeKg: number;
  volumeDeltaPct: number | null;
  durationSec: number;
  prevDurationSec: number;
  durationDeltaSec: number;
}

export interface MuscleComparison extends ComparisonTotals {
  group: MuscleGroup;
  exercises: Array<ComparisonTotals & { name: string; unit: ExerciseUnit; rawNames: string[] }>;
}

export interface DivergenceAlert extends StudentLabel {
  day: string;
  readinessDay: string;
  kind: 'overreporting' | 'underreporting';
  score: number;
  rpe: number | null;
  completion: number;
  performanceDrop: boolean;
  newPr: boolean;
}

export interface LiftHighlight {
  name: string;
  kind: 'max_weight' | 'e1rm' | 'max_duration' | 'max_reps';
  unit: string;
  priorValue: number | null;
  priorDay: string | null;
  currentValue: number;
  currentDay: string;
  delta: number | null;
  reps: number | null;
}

export interface SynthesisLoadPoint {
  label: string;
  day: string;
  sessions: number;
  sets: number;
  volumeKg: number;
  rpe: number | null;
}

export interface SynthesisMuscleRatios {
  pushSets: number;
  pullSets: number;
  pushPullRatio: number | null;
  pushPullStatus: '均衡' | '推偏多' | '拉偏多' | '待补充';
  upperSets: number;
  lowerSets: number;
  upperLowerRatio: number | null;
  upperLowerStatus: '均衡' | '上肢偏多' | '下肢偏多' | '待补充';
  coreSharePct: number;
}

export interface SynthesisMuscleGroup extends ComparisonTotals {
  group: '腿部' | '背部' | '胸部' | '肩部' | '手臂' | '核心';
  sharePct: number;
  prevSharePct: number;
  exercises: MuscleComparison['exercises'];
}

export interface SynthesisOverview {
  sessionsPlanned: number;
  sessionsCompleted: number;
  priorSessionsCompleted: number;
  adherencePct: number;
  completedSets: number;
  plannedSets: number;
  setCompletionPct: number;
  totalVolumeKg: number;
  priorVolumeKg: number;
  volumeDeltaPct: number | null;
  avgRpe: number | null;
  priorAvgRpe: number | null;
  rpeDelta: number | null;
  streakWeeks: number;
  activeDays: number;
}

export interface SynthesisAssessment extends Pick<AssessmentRow, 'metric' | 'unit' | 'condition'> {
  count: number;
  firstDay: string;
  firstScore: number;
  latestDay: string;
  latestScore: number;
  delta: number;
  deltaPct: number | null;
  points: Array<Pick<AssessmentRow, 'day' | 'score' | 'note'>>;
}

export type SynthesisMilestone = {
  day: string;
  name: string;
  unit: string;
  value: number;
  delta: number | null;
} & (
  | { kind: 'exercise'; metric: SessionPr['kind'] }
  | { kind: 'assessment'; condition: string }
);

export interface TrainingSynthesisResponse {
  student: StudentLabel & { weeklyGoal: number; isMinor: boolean; defaultRecipient: ReportRecipient };
  gymBrand: Pick<Gym, 'name' | 'logoUrl' | 'slogan'>;
  startDay: string;
  endDay: string;
  priorStartDay: string;
  priorEndDay: string;
  trainedDays: string[];
  overview: SynthesisOverview;
  liftHighlights: LiftHighlight[];
  loadSeries: SynthesisLoadPoint[];
  muscleBalance: { groups: SynthesisMuscleGroup[]; ratios: SynthesisMuscleRatios };
  weeklyRhythm: Array<{
    weekStart: string;
    completedSessions: number;
    weeklyGoal: number;
    completedSets: number;
    plannedSets: number;
    avgRpe: number | null;
    volumeKg: number;
  }>;
  assessments: SynthesisAssessment[];
  milestones: SynthesisMilestone[];
  cycle?: Pick<TrainingCycle, 'id' | 'goal' | 'weeks'> & {
    start: string;
    note: string;
    version: string;
    sent: boolean;
  };
}

export interface AnalyticsResponse {
  loadSeries: SynthesisLoadPoint[];
  muscleRatios: SynthesisMuscleRatios;
  muscleComparison?: MuscleComparison[];
  hasTimedWork?: boolean;
  divergenceAlerts?: DivergenceAlert[];
  range: 'week' | 'month' | 'quarter' | 'year';
  weeklyRing: WeeklyRing & { sessionPct: number; setPct: number; weekStart: string; weekEnd: string };
  streakWeeks: number;
  volumeSeries: TrendPoint[];
  rpeSeries: TrendPoint[];
  e1rmSeries: Array<TrendPoint & { exercise: string; rawName?: string }>;
  latestE1rms: Record<string, number>;
  personalRecords: PRRecord[];
  readinessSeries: TrendPoint[];
  painHistory: Array<PainFlags & { day: string }>;
  assessments: AssessmentRow[];
  highlights: string[];
}

type StudentLabel = Pick<Student, 'id' | 'name'>;

export interface AdHocEntry {
  name: string;
  sets?: number;
  method?: TrainingMethod;
  groupId?: string;
  restSec?: number | null;
  muscles?: string[];
  unit?: ExerciseUnit;
  loadUnit?: Exclude<LoadUnit, '%1RM'>;
  load?: number | null;
  reps?: number | null;
  note?: string;
  setLogs?: SetLogEntry[];
}

export interface FloorDayRequest {
  student: number;
  planInstanceId?: string | null;
  reopenToken?: string;
  prefill?: boolean;
  day: string;
  plan?: number | null;
  rev?: number;
  workoutRev?: number;
}

export interface AdHocSaveRequest extends FloorDayRequest {
  entries: AdHocEntry[];
  rpe?: number | null;
  note?: string;
  coachNote?: string;
  confirm?: boolean;
}

export type FloorAppendRequest = FloorDayRequest & (
  | { entry: AdHocEntry; entries?: never }
  | { entries: AdHocEntry[]; entry?: never }
);

export interface FloorMutationRequest {
  student: number;
  day: string;
  plan: number;
  rev: number;
  workoutRev: number;
  exerciseIndex?: number;
  exerciseId?: string;
  op: 'add_set' | 'remove_set' | 'remove_exercise' | 'cancel_adhoc' |
    'rename_exercise' | 'update_exercise' | 'move_exercise' | 'set_group';
  planInstanceId?: string | null;
  reopenToken?: string;
  confirmCancel?: boolean;
  name?: string;
  muscles?: string[];
  unit?: ExerciseUnit;
  loadUnit?: Exclude<LoadUnit, '%1RM'>;
  resetLogs?: boolean;
  cue?: string;
  restSec?: number | null;
  delta?: number;
  method?: TrainingMethod;
  exerciseIds?: string[];
  setIndex?: number;
}

export interface FeedbackReopenRequest {
  student: number;
  day: string;
  plan: number;
  planInstanceId?: string | null;
  feedbackId?: string;
}

export interface FeedbackReopenCancelRequest extends FeedbackReopenRequest {
  reopenToken: string;
  workoutRev: number;
}

export interface FloorCancelResponse {
  cancelled: true;
  plan: null;
  workout: null;
  feedback: null;
}

export interface FloorStartFromRequest extends FloorDayRequest {
  mode: 'last_session' | 'template';
  templateId?: string;
}

export interface FloorProgressResponse {
  previousPerformances?: Record<string, PreviousPerformance>;
  latestE1rms?: Record<string, number>;
  plan: PublishedPlan;
  workout: WorkoutProgress;
  feedback: null;
}

export interface AdHocConfirmedResponse {
  plan: PublishedPlan;
  feedback: SessionFeedback;
  workout: null;
  newPrs: SessionPr[];
  weeklyRing: AnalyticsResponse['weeklyRing'];
  streakWeeks: number;
}

export type AdHocSaveResponse = FloorProgressResponse | AdHocConfirmedResponse;
export type AliasScope = 'exercise' | 'assessment';

export interface AliasBinding {
  scope: AliasScope;
  aliasName: string;
  canonicalName: string;
  createdAt: string;
  createdBy: number;
}

export interface AliasPerformance {
  rawName: string;
  day: string;
  unit: string;
  display: string;
  condition?: string;
  score?: number;
}

export interface AliasPreviewSide {
  name: string;
  units: string[];
  latest: AliasPerformance | null;
  gymLatest: AliasPerformance | null;
}

export interface AliasPreview {
  scope: AliasScope;
  alias: AliasPreviewSide;
  canonical: AliasPreviewSide;
  compatible: boolean;
  reason: string;
}

export type ReportRecipient = 'student' | 'guardian';

export interface StageSummaryPoint extends TrendPoint {
  display: string;
  rawName: string;
  note: string;
}

export interface StageSummaryCandidate {
  key: string;
  kind: AliasScope;
  name: string;
  unit: string;
  condition: string;
  points: StageSummaryPoint[];
  count: number;
  comparable: boolean;
  comparisonText: string;
}

export interface StageSummaryRequest {
  student: number;
  startDay: string;
  endDay: string;
  recipient: ReportRecipient;
  selectedKeys: string[];
  explanation: string;
  nextStep: string;
}

export interface StageSummary extends Omit<StageSummaryRequest, 'selectedKeys'> {
  id: string;
  gymId: number;
  createdBy: number;
  createdAt: string;
  items: StageSummaryCandidate[];
  summaryText: string;
}

export interface StageSummaryCandidatesResponse {
  student: StudentLabel;
  isMinor: boolean;
  defaultRecipient: ReportRecipient;
  candidates: StageSummaryCandidate[];
  summaries: StageSummary[];
}

export interface CoachOverviewResponse {
  divergenceAlerts?: DivergenceAlert[];
  day: string;
  churnDays: number;
  totalStudents: number;
  weeklyCompletionRate: number;
  pendingToday: number;
  completedToday: number;
  highRpeAlerts: Array<StudentLabel & { day: string; rpe: number }>;
  lowReadinessAlerts: Array<
    StudentLabel & { day: string; score: number; sleep: number; fatigue: number; soreness: number }
  >;
  painAlerts: Array<StudentLabel & PainFlags & { day: string }>;
  churnAlerts: Array<StudentLabel & { lastDay: string | null }>;
  recentPrs: Array<StudentLabel & PRRecord>;
  rosterToday: Array<
    StudentLabel & {
      status: 'rest' | 'draft' | 'pending' | 'completed';
      rpe: number | null;
      volumeKg: number | null;
      injuryTags: string[];
      goalTags?: string[];
      primaryGoal?: string;
      painLevel: number | null;
      painAreas: string[];
      readinessScore: number | null;
    }
  >;
}

export type BookingStatus = 'booked' | 'completed' | 'cancelled';
export type BookingDuration = 30 | 45 | 60 | 90 | 120;

export interface CoachBooking {
  id: string;
  gymId: number;
  coachUserId: number;
  coachName: string;
  studentId: number;
  studentName: string;
  goalTags: string[];
  primaryGoal: string;
  day: string;
  startMin: number;
  durationMin: BookingDuration;
  startTime: string;
  endTime: string;
  status: BookingStatus;
  note: string;
  createdByRole: 'coach' | 'student';
  feedbackId: string | null;
  rev: number;
}

export interface StudentBooking {
  id: string;
  coachUserId: number;
  coachName: string;
  day: string;
  startMin: number;
  durationMin: BookingDuration;
  startTime: string;
  endTime: string;
  status: BookingStatus;
  note: string;
  createdByRole: 'coach' | 'student';
  rev: number;
}

export interface BusySlot {
  startMin: number;
  endMin: number;
  startTime: string;
  endTime: string;
}

export interface StudentBookingsResponse {
  day: string;
  gymId: number;
  studentId: number;
  coach: { id: number; name: string };
  bookings: StudentBooking[];
  busySlots: BusySlot[];
}

export interface CoachSessionStatRow {
  coachId: number;
  displayName: string;
  role: Role;
  disabled: boolean;
  completed: number;
  booked: number;
}

export interface MonthlySessionStatRow {
  month: string;
  label: string;
  completed: number;
  booked: number;
}

export interface SessionStatsResponse {
  role: 'admin' | 'coach';
  month: string;
  summary: { completed: number; booked: number };
  coaches: CoachSessionStatRow[];
  monthly: MonthlySessionStatRow[];
}

export type StudentSynthesisAssessment = Omit<SynthesisAssessment, 'points'>;

export interface StudentSynthesisResponse {
  range: 'week' | 'month' | 'quarter' | 'year';
  startDay: string;
  endDay: string;
  trainedDays: string[];
  student: { id: number; name: string; weeklyGoal: number };
  overview: {
    sessionsPlanned: number;
    sessionsCompleted: number;
    adherencePct: number;
    completedSets: number;
    plannedSets: number;
    setCompletionPct: number | null;
    totalVolumeKg: number;
    avgRpe: number | null;
    streakWeeks: number;
    activeDays: number;
  };
  liftHighlights: LiftHighlight[];
  assessments: StudentSynthesisAssessment[];
}
