import { getApiBaseUrl } from './config';
import type { AuthResponses, PainFlags, SetLogEntry, StudentMembership } from './types';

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

export function saveSession(session: Session): void {
  wx.setStorageSync(sessionKey(), session);
}

export function clearSession(): void {
  wx.removeStorageSync(sessionKey());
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

export function loadDraft(owner: Owner, day: string): WorkoutDraft | null {
  return loadDraftState(owner, day)?.draft ?? null;
}

export function clearDraft(owner: Owner, day: string): void {
  wx.removeStorageSync(draftKey(owner, day));
}
