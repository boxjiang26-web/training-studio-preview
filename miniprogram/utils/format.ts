import { getIsoWeekBounds } from './strength-calc';
import type { CalendarDay, SessionPr } from './types';

export const PAIN_AREAS = [
  '颈部', '左肩', '右肩', '肘/腕', '上背/胸椎', '下背/腰部',
  '髋/臀', '左膝', '右膝', '大腿/腘绳肌', '小腿/跟腱', '踝/足',
];
export const GENDER_OPTIONS = ['', '男', '女', '其他'];
export const TRAINING_LEVELS = ['', '新手', '进阶', '高阶', '竞技'];
export const PR_NAMES: Record<SessionPr['kind'], string> = {
  e1rm: '预估 1RM',
  max_weight: '最大重量',
  max_reps: '最多次数',
  max_duration: '最长时间',
};

export function formatLocalDate(date: Date = new Date()): string {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map(part => String(part).padStart(2, '0')).join('-');
}

export function shiftDay(day: string, delta: number): string {
  const date = new Date(day + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}

export function buildWeekDays(day: string, calendar: CalendarDay[] = []) {
  const { weekStart } = getIsoWeekBounds(day);
  return Array.from('一二三四五六日', (label, index) => {
    const date = shiftDay(weekStart, index);
    const entry = calendar.find(row => row.day === date);
    return {
      day: date,
      label,
      number: Number(date.slice(-2)),
      published: Boolean(entry?.published),
      completed: entry?.rpe != null,
    };
  });
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : '操作失败，请重试';
}

export function notify(title: string): void {
  wx.showToast({ title, icon: 'none' });
}
