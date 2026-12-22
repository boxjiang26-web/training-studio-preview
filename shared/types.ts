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

export type TrainingMethod = 'normal' | 'superset' | 'compound' | 'progression' | 'drop';

export interface SetTarget {
  qty: number;
  load?: number | null;
  targetRpe?: number | null;
  warmup?: boolean;
}

export interface ExerciseItem {
  id?: string;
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
  gender: string;
  birthYear: number | null;
  heightCm: number | null;
  weightKg: number | null;
  trainingLevel: string;
  primaryGoal: string;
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
  rev: number;
  items: ExerciseItem[];
}

export interface WorkoutProgress {
  plan: number;
  rev: number;
  setLogs: SetLogEntry[][];
  source: 'coach' | 'student';
}

export interface SessionFeedback {
  id: string;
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

export interface MobileCoachRosterResponse extends Pick<CoachIdentity, 'activeGym' | 'memberships'> {
  moves: string[];
  students: Array<StudentLabel & {
    status: '训练中' | '待训练' | '已完成' | '未排课';
    inProgress: boolean;
    injuryTags: string[];
    lowReadiness: boolean;
    readinessScore: number | null;
    isSubstitute: boolean;
    bound: boolean;
  }>;
}

export interface DayState {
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
  plannedSets: number;
  sessionRatio: number;
  setRatio: number;
}

export interface SessionPr {
  exercise: string;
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
  exercises: Array<ComparisonTotals & { name: string }>;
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

export interface AnalyticsResponse {
  muscleComparison?: MuscleComparison[];
  hasTimedWork?: boolean;
  divergenceAlerts?: DivergenceAlert[];
  range: 'week' | 'month' | 'quarter' | 'year';
  weeklyRing: WeeklyRing & { sessionPct: number; setPct: number; weekStart: string; weekEnd: string };
  streakWeeks: number;
  volumeSeries: TrendPoint[];
  rpeSeries: TrendPoint[];
  e1rmSeries: Array<TrendPoint & { exercise: string }>;
  latestE1rms: Record<string, number>;
  personalRecords: PRRecord[];
  readinessSeries: TrendPoint[];
  painHistory: Array<PainFlags & { day: string }>;
  assessments: AssessmentRow[];
  highlights: string[];
}

type StudentLabel = Pick<Student, 'id' | 'name'>;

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
      painLevel: number | null;
      painAreas: string[];
      readinessScore: number | null;
    }
  >;
}
