import { getApiBaseUrl } from './config';
import { clearSession, getSession, saveSession } from './storage';
import type { Session, WorkoutDraft } from './storage';
import type {
  AnalyticsResponse, CalendarResponse, CustomExercise, CycleReportData, DayState,
  Gym, SessionMetrics, SessionPr, StudentMembership, StudentProfile, User, WorkoutProgress,
} from './types';

type Memberships = {
  activeMembership: StudentMembership;
  memberships: StudentMembership[];
};
type GymChange = Memberships & { ok: true; activeGym: Gym };
type GymBrand = Pick<Gym, 'name' | 'logoUrl' | 'slogan'>;
type Profile = { profile: StudentProfile | null; weeklyGoal: number; profileRev: string };
export type Me = Memberships & Profile & {
  user: User;
  gymBrand: GymBrand;
  coachName: string;
  moves: string[];
  customExercises: CustomExercise[];
};
export interface Readiness {
  sleep: number;
  fatigue: number;
  soreness: number;
  mood: number;
  note: string;
}
export type ReadinessRow = Readiness & { day: string; score: number; updated: string };
export interface Completion {
  id: string;
  painAlert: boolean;
  metrics: SessionMetrics;
  newPrs: SessionPr[];
  weeklyRing: AnalyticsResponse['weeklyRing'];
  streakWeeks: number;
  gymBrand: GymBrand;
}
export type CycleWeek = { goal: string; week: string; number: number };
export type CycleReport = { cycle: string; report: CycleReportData };
export interface Exercise {
  id: string;
  name: string;
  en?: string;
  category: string;
  muscles: string[];
  equipment: string[];
  notes?: string;
  video?: string;
  poster?: string;
  custom?: boolean;
}

// Switching tabs is possible while the server is changing the session's active gym.
let changingGym: Promise<GymChange> | null = null;

export function activeStudent(me: Me | null): me is Me {
  const session = getSession();
  return Boolean(me && !changingGym && session?.user.id === me.user.id &&
    session.activeMembership?.gymId === me.activeMembership.gymId &&
    session.activeMembership.studentId === me.activeMembership.studentId);
}

export class RevisionConflict extends Error {}

export async function request<T>(path: string, data?: object): Promise<T> {
  if (changingGym) await changingGym;
  const base = getApiBaseUrl();
  const session = getSession();
  const header: Record<string, string> = { 'Content-Type': 'application/json' };
  if (session && path !== 'auth/wechat-login') {
    header.Authorization = 'Bearer ' + session.token;
  }
  return new Promise((resolve, reject) => {
    wx.request<T>({
      url: base + '/api/mp/' + path,
      method: data ? 'POST' : 'GET',
      data,
      header,
      success({ statusCode, data: result }) {
        const current = getSession();
        if (base !== getApiBaseUrl() || current?.token !== session?.token ||
            current?.activeMembership?.studentId !== session?.activeMembership?.studentId) {
          reject(new Error('登录或场馆已切换'));
          return;
        }
        if (statusCode === 401) {
          clearSession();
          wx.reLaunch({ url: '/pages/login/index' });
        }
        if (statusCode < 200 || statusCode >= 300 || !result || typeof result !== 'object') {
          const detail = (result as { error?: string } | null)?.error;
          reject(statusCode === 409
            ? new RevisionConflict(detail || '记录已更新，请核对最新版本')
            : new Error(detail || '服务返回异常，请重试'));
          return;
        }
        resolve(result);
      },
      fail() {
        reject(new Error('无法连接训练服务，请检查网络和服务器地址'));
      },
    });
  });
}

export async function wechatLogin(code: string, displayName = ''): Promise<Session> {
  const session = await request<Session>('auth/wechat-login', { code, displayName });
  saveSession(session);
  return session;
}

function changeMembership(path: string, data: object): Promise<GymChange> {
  if (changingGym) return Promise.reject(new Error('正在切换场馆'));
  changingGym = request<GymChange>(path, data).then(result => {
    const session = getSession();
    if (!session) throw new Error('请重新登录');
    const { activeMembership, memberships } = result;
    saveSession({ ...session, activeMembership, memberships });
    return result;
  }).finally(() => {
    changingGym = null;
  });
  return changingGym;
}

export function bindCode(code: string, displayName = ''): Promise<GymChange> {
  return changeMembership('auth/bind', { code: code.trim(), displayName });
}

export function switchGym(gymId: number): Promise<GymChange> {
  return changeMembership('auth/switch-gym', { gymId });
}

export async function logout(): Promise<void> {
  await request<{ ok: true }>('auth/logout', {});
  clearSession();
}

export async function getMe(): Promise<Me> {
  const me = await request<Me>('me');
  const session = getSession();
  if (session) {
    const { user, activeMembership, memberships } = me;
    saveSession({ token: session.token, user, activeMembership, memberships });
  }
  return me;
}

export function saveProfile(
  student: number, weeklyGoal: number, profile: Partial<StudentProfile> | null, profileRev?: string,
): Promise<Profile & { id: number }> {
  return request('profile', { student, weeklyGoal, profile, profileRev });
}

export function getCalendar(day: string): Promise<CalendarResponse> {
  return request('calendar?day=' + day);
}

export function getDay(day: string): Promise<DayState> {
  return request('day?day=' + day);
}

export function getReadiness(day: string): Promise<{ today: ReadinessRow | null; history: ReadinessRow[] }> {
  return request('readiness?day=' + day);
}

export function saveReadiness(
  student: number, day: string, input: Readiness,
): Promise<ReadinessRow & { lowAlert: boolean }> {
  return request('readiness', { ...input, student, day });
}

export function saveWorkout(
  student: number, day: string, draft: WorkoutDraft, rev: number,
): Promise<WorkoutProgress> {
  const setLogs = draft.setLogs.map(row => row.map(({ done, weight, unit, reps }) => ({
    done, weight, unit, reps,
  })));
  return request('workout', { student, day, plan: draft.plan, rev, setLogs });
}

export function submitFeedback(
  student: number, day: string, draft: WorkoutDraft, rev = 0,
): Promise<Completion> {
  return request('feedback', { ...draft, student, day, rev });
}

export function getAnalytics(range: AnalyticsResponse['range'], day: string): Promise<AnalyticsResponse> {
  return request('analytics?range=' + range + '&day=' + day);
}

export function getCycleWeeks(): Promise<CycleWeek[]> {
  return request('cycle-weeks');
}

export function getCycleReports(): Promise<CycleReport[]> {
  return request('cycle-reports');
}

export function getExercises(): Promise<{
  moves: string[]; catalog: Exercise[]; customExercises: CustomExercise[];
}> {
  return request('exercises');
}
