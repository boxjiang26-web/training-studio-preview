import { getApiBaseUrl } from './config';
import { clearSession, getSession, saveSession } from './storage';
import type { Session, WorkoutDraft } from './storage';
import type {
  AnalyticsResponse, CalendarResponse, CustomExercise, CycleReportData, DayState,
  Gym, QuickReadiness, SessionMetrics, SessionPr, SessionSummaryResponse,
  StudentMembership, StudentProfile, User, WorkoutProgress,
} from './types';

type Memberships = {
  activeMembership: StudentMembership;
  memberships: StudentMembership[];
};
type GymChange = Memberships & { ok: true; activeGym: Gym };
type GymBrand = Pick<Gym, 'name' | 'logoUrl' | 'slogan'>;
type Profile = { profile: StudentProfile | null; weeklyGoal: number; profileRev: string };
export type TodayIdentity = Memberships & {
  user: User;
  gymBrand: GymBrand;
  coachName: string;
  isMinor?: boolean;
};
export type Me = TodayIdentity & Profile & {
  isMinor: boolean;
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
  preview?: string;
  custom?: boolean;
}

// Switching tabs is possible while the server is changing the session's active gym.
let changingGym: Promise<GymChange> | null = null;

export function activeStudent<T extends TodayIdentity>(me: T | null): me is T {
  const session = getSession();
  return Boolean(me && !changingGym && session?.user.id === me.user.id &&
    session.activeMembership?.gymId === me.activeMembership.gymId &&
    session.activeMembership.studentId === me.activeMembership.studentId);
}

export class RevisionConflict extends Error {}

function networkFailure(message: string): { text: string; retry: boolean } {
  if (/not in domain list|domain not configured|合法域名/i.test(message)) {
    return { text: '微信未允许访问训练服务，请联系管理员检查合法域名', retry: false };
  }
  if (/ssl|tls|certificat|证书/i.test(message)) {
    return { text: '训练服务安全连接失败，请检查系统时间或切换网络', retry: false };
  }
  if (/dns|resolve|unknown.host|name.not.resolved/i.test(message)) {
    return { text: '无法解析训练服务域名，请切换网络后重试', retry: true };
  }
  if (/timeout|timed.out|超时/i.test(message)) {
    return { text: '训练服务响应超时，请稍后重试', retry: true };
  }
  if (/offline|disconnected|network is unreachable|无网络/i.test(message)) {
    return { text: '当前离线，无法连接训练服务，请联网后重试', retry: false };
  }
  return { text: '训练服务连接中断，请切换 Wi-Fi 或移动网络后重试', retry: true };
}

export async function request<T>(path: string, data?: object): Promise<T> {
  if (changingGym) await changingGym;
  const base = getApiBaseUrl();
  const session = getSession();
  const header: Record<string, string> = { 'Content-Type': 'application/json' };
  if (session && path !== 'auth/wechat-login') {
    header.Authorization = 'Bearer ' + session.token;
  }
  function sessionChanged(): boolean {
    const current = getSession();
    return base !== getApiBaseUrl() || current?.token !== session?.token ||
      current?.activeMembership?.gymId !== session?.activeMembership?.gymId ||
      current?.activeMembership?.studentId !== session?.activeMembership?.studentId;
  }

  return new Promise<T>((resolve, reject) => {
    let retryAvailable = !data;
    function retryRead(): boolean {
      if (!retryAvailable) return false;
      retryAvailable = false;
      setTimeout(() => {
        if (changingGym || sessionChanged()) {
          reject(new Error('登录或场馆已切换'));
          return;
        }
        wx.request<T>({ ...options, timeout: 60000 });
      }, 800);
      return true;
    }
    const options: WechatMiniprogram.RequestOptions<T> = {
      url: base + '/api/mp/' + path,
      timeout: data ? 90000 : 30000,
      method: data ? 'POST' : 'GET',
      data,
      header,
      success({ statusCode, data: result }) {
        if (sessionChanged()) {
          reject(new Error('登录或场馆已切换'));
          return;
        }
        if ([502, 503, 504].includes(statusCode) && retryRead()) return;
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
      fail(error) {
        const failure = networkFailure(error?.errMsg || '');
        if (failure.retry && retryRead()) return;
        const code = typeof error?.errno === 'number' ? '（' + error.errno + '）' : '';
        reject(new Error(failure.text + code));
      },
    };
    wx.request<T>(options);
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
  try {
    await request<{ ok: true }>('auth/logout', {});
  } finally {
    clearSession();
  }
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

interface Overview {
  me: TodayIdentity;
  days: CalendarResponse['days'];
  today: ReadinessRow | null;
}

export async function getToday(day: string, weekStart: string) {
  const state = await request<DayState & { overview?: Overview }>('day?day=' + day + '&weekStart=' + weekStart);
  if (state.overview) {
    const { user, memberships, activeMembership } = state.overview.me;
    const session = getSession();
    if (session) saveSession({ token: session.token, user, memberships, activeMembership });
    return { state, ...state.overview };
  }
  // Older servers return just the day until the API deployment completes.
  const [me, calendar, readiness] = await Promise.all([getMe(), getCalendar(weekStart), getReadiness(day)]);
  return { state, me, days: calendar.days, today: readiness.today };
}

export function getDay(day: string): Promise<DayState> {
  return request('day?day=' + day);
}

export function getReadiness(day: string): Promise<{ today: ReadinessRow | null; history: ReadinessRow[] }> {
  return request('readiness?day=' + day);
}

export function saveReadiness(
  student: number, day: string, input: Readiness | QuickReadiness,
): Promise<ReadinessRow & { lowAlert: boolean }> {
  return request('readiness', { ...input, student, day });
}

export function getSessionSummary(day: string): Promise<SessionSummaryResponse> {
  return request('session-summary?day=' + day);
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

interface ExerciseList {
  moves: string[];
  catalog: Exercise[];
  customExercises: CustomExercise[];
}

let builtins: { base: string; version: string; catalog: Exercise[] } | undefined;

export async function getExercises(name = ''): Promise<ExerciseList> {
  const base = getApiBaseUrl();
  const cached = builtins?.base === base ? builtins : undefined;
  const query = name ? '?name=' + encodeURIComponent(name) : cached ? '?version=' + cached.version : '';
  const result = await request<Omit<ExerciseList, 'catalog'> & {
    catalogVersion?: string;
    catalog: Exercise[] | null;
  }>('exercises' + query);
  const catalog = result.catalog ?? cached?.catalog;
  if (!catalog) throw new Error('动作库已更新，请重试');
  if (!name && result.catalogVersion) {
    builtins = { base, version: result.catalogVersion, catalog };
  }
  return { catalog, moves: result.moves, customExercises: result.customExercises };
}
