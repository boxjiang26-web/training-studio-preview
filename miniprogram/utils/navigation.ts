import { getSession } from './storage';
import type { Completion } from './api';
import type { StudentMembership } from './types';

export interface StudioApp {
  jumpDay: string;
  completion: (Completion & { day: string; sets: number; studentId: number }) | null;
  scanCode: string;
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
  wx.switchTab({ url: '/pages/today/index' });
}
