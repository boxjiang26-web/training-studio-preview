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

export function saveDraft(owner: Owner, day: string, draft: WorkoutDraft): void {
  wx.setStorageSync(draftKey(owner, day), draft);
}

export function loadDraft(owner: Owner, day: string): WorkoutDraft | null {
  return wx.getStorageSync<WorkoutDraft>(draftKey(owner, day)) || null;
}

export function clearDraft(owner: Owner, day: string): void {
  wx.removeStorageSync(draftKey(owner, day));
}
