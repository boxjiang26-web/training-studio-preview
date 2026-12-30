import { getApiBaseUrl } from './config';
import type { AuthResponses, DayState, PainFlags, SetLogEntry, StudentMembership } from './types';

export type Session = AuthResponses['wechatLogin'];
export type Owner = Pick<StudentMembership, 'gymId' | 'studentId'>;

export interface WorkoutDraft {
  plan: number;
  setLogs: SetLogEntry[][];
  rpe: number;
  note: string;
  painFlags: PainFlags | null;
}

function sessionKey(): string {
  return 'studio.session:' + getApiBaseUrl();
}

export function getSession(): Session | null {
  return wx.getStorageSync<Session>(sessionKey()) || null;
}

const sessionListeners = new Set<() => void>();

export function onSessionChange(listener: () => void): () => void {
  sessionListeners.add(listener);
  return () => sessionListeners.delete(listener);
}

export function saveSession(session: Session): void {
  wx.setStorageSync(sessionKey(), session);
  for (const listener of sessionListeners) listener();
}

export function clearSession(): void {
  wx.removeStorageSync(sessionKey());
  for (const listener of sessionListeners) listener();
}

function draftKey(owner: Owner, day: string): string {
  // A coach may reassign the same student profile to a different account.
  const account = getSession()?.user.id;
  if (!account) throw new Error('请先登录');
  return ['studio.workout', getApiBaseUrl(), account, owner.gymId, owner.studentId, day].join(':');
}

export interface DraftState {
  draft: WorkoutDraft;
  rev: number;
  dirty: boolean;
}

export function saveDraft(owner: Owner, day: string, draft: WorkoutDraft, rev = 0, dirty = true): void {
  wx.setStorageSync(draftKey(owner, day), { draft, rev, dirty });
}

export function loadDraftState(owner: Owner, day: string): DraftState | null {
  const stored = wx.getStorageSync<DraftState | WorkoutDraft>(draftKey(owner, day));
  if (!stored) return null;
  // Existing device-only drafts predate shared progress.
  return 'draft' in stored ? stored : { draft: stored, rev: 0, dirty: true };
}

// Preserve on-device notes when a different plan takes this date.
export function alignDraft(
  owner: Owner, day: string, local: DraftState | null, plan: number | undefined, dayPlanIds?: number[],
): DraftState | null {
  if (!dayPlanIds || (local && local.draft.plan === plan)) return local;
  if (local && !dayPlanIds.includes(local.draft.plan)) {
    const saved = loadDraftState(owner, day);
    if (saved?.draft.plan === local.draft.plan) {
      saveDraft(owner, 'plan-' + saved.draft.plan, saved.draft, saved.rev, saved.dirty);
      clearDraft(owner, day);
    }
    local = null;
  }
  if (!plan) return local;
  const prefix = draftKey(owner, '');
  const dates = (wx.getStorageInfoSync?.().keys ?? [])
    .filter(key => key.startsWith(prefix))
    .map(key => key.slice(prefix.length))
    .filter(date => date !== day && /^\d{4}-\d{2}-\d{2}$/.test(date));
  for (const source of ['plan-' + plan, ...dates]) {
    const previous = loadDraftState(owner, source);
    if (previous?.draft.plan !== plan) continue;
    saveDraft(owner, day, previous.draft, previous.rev, previous.dirty);
    clearDraft(owner, source);
    return previous;
  }
  return local;
}

export function loadDraft(owner: Owner, day: string): WorkoutDraft | null {
  return loadDraftState(owner, day)?.draft ?? null;
}

export function clearDraft(owner: Owner, day: string): void {
  wx.removeStorageSync(draftKey(owner, day));
}

function planCacheKey(owner: Owner, day: string): string {
  const account = getSession()?.user.id;
  if (!account) throw new Error('请先登录');
  return ['studio.plan-cache', getApiBaseUrl(), account, owner.gymId, owner.studentId, day].join(':');
}

export function savePlanCache(owner: Owner, day: string, state: DayState): void {
  if (!state.plan) return;
  try {
    wx.setStorageSync(planCacheKey(owner, day), {
      plan: state.plan,
      workout: state.workout ?? null,
      feedback: state.feedback ?? null,
      studentBodyWeightKg: state.studentBodyWeightKg ?? null,
      latestE1rms: state.latestE1rms ?? {},
      previousPerformances: state.previousPerformances ?? {},
    });
  } catch {
    // Storage quota full: keep recording in memory without interrupting workout.
  }
}

export function loadPlanCache(owner: Owner, day: string): DayState | null {
  try {
    const cached = wx.getStorageSync<DayState>(planCacheKey(owner, day));
    return cached && typeof cached === 'object' && cached.plan ? cached : null;
  } catch {
    return null;
  }
}
