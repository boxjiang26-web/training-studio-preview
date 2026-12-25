import { getApiBaseUrl } from './config';
import { getSession } from './storage';
import type { Completion } from './api';
import type { ExerciseMetrics, StudentMembership } from './types';

export interface WorkoutCompletion extends Completion {
  studentId: number;
  studentName: string;
  isMinor?: boolean;
  day: string;
  rpe: number | null;
  completedSets: number;
  plannedSets: number;
  topExercises: Array<ExerciseMetrics & { name: string; completedSets: number }>;
}

export interface StudioApp {
  jumpDay: string;
  completion: WorkoutCompletion | null;
  scanCode: string;
  preferStudent?: boolean;
}

export function hasCoachToken(): boolean {
  return Boolean(wx.getStorageSync<string>('studio.coach:' + getApiBaseUrl()));
}

export function readCode(query: WechatMiniprogram.Query = {}): string {
  const raw = query.code || query.scene || '';
  try {
    const decoded = decodeURIComponent(raw);
    return decoded.match(/(?:^|[&?]code=|^code=)([a-z0-9]{6})(?:&|$)/i)?.[1] || '';
  } catch (error) {
    if (error instanceof URIError) return '';
    throw error;
  }
}

export function requireMembership(): StudentMembership | null {
  const session = getSession();
  const code = getApp<StudioApp>().scanCode;
  if (code || !session?.activeMembership) {
    const query = code ? '?code=' + code : '?auto=1';
    wx.reLaunch({ url: '/pages/login/index' + query });
    return null;
  }
  return session.activeMembership;
}

export function showToday(): void {
  wx.switchTab({ url: '/pages/progress/index' });
}
