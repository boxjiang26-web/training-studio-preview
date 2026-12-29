import { getApiBaseUrl } from '../../utils/config';
import type { CoachCatalogItem, CoachCatalogResponse, CustomExercise, SetLogEntry, WorkoutProgress } from '../../utils/types';

export class CoachApiError extends Error {
  readonly status: number;
  readonly network: boolean;

  constructor(message: string, status: number, network = false) {
    super(message);
    this.name = 'CoachApiError';
    this.status = status;
    this.network = network;
  }
}

export interface OfflineWorkoutBackup {
  planId: number;
  planInstanceId: string | null;
  reopenToken?: string;
  reopened: boolean;
  reopenDraft?: WorkoutProgress['reopenDraft'];
  structure: string;
  workoutRev: number;
  rows: SetLogEntry[][];
  updatedAt: number;
}

interface CatalogCachePayload {
  catalogVersion: string;
  catalog: CoachCatalogItem[];
}

export function coachTokenKey(): string {
  return 'studio.coach:' + getApiBaseUrl();
}

export function coachPinKey(gymId: number, coachUserId = 0): string {
  return `studio.coach.pinned:${getApiBaseUrl()}:${coachUserId}:${gymId}`;
}

export function coachOfflineKey(coachUserId: number, gymId: number, studentId: number, day: string): string {
  return ['studio.coach.workout', getApiBaseUrl(), coachUserId, gymId, studentId, day].join(':');
}

function catalogCacheKey(gymId: number): string {
  return `studio.coach.catalog:${getApiBaseUrl()}:${gymId}`;
}

export function coachToken(): string {
  return wx.getStorageSync<string>(coachTokenKey()) || '';
}

export function saveCoachToken(value: string): void {
  wx.setStorageSync(coachTokenKey(), value);
}

export function clearCoachToken(): void {
  wx.removeStorageSync(coachTokenKey());
}

export function loadPinned(gymId: number, coachUserId = 0): number[] {
  const saved = wx.getStorageSync<unknown>(coachPinKey(gymId, coachUserId));
  if (Array.isArray(saved)) {
    return saved.filter((id): id is number => typeof id === 'number').slice(0, 3);
  }
  // Backward-compatible read of pre-V2.7 pin key (no coachUserId segment)
  if (coachUserId > 0) {
    const legacy = wx.getStorageSync<unknown>(`studio.coach.pinned:${getApiBaseUrl()}:${gymId}`);
    if (Array.isArray(legacy)) {
      return legacy.filter((id): id is number => typeof id === 'number').slice(0, 3);
    }
  }
  return [];
}

export function savePinned(gymId: number, ids: number[], coachUserId = 0): void {
  try {
    wx.setStorageSync(coachPinKey(gymId, coachUserId), ids.slice(0, 3));
  } catch {
    wx.showToast({ title: '本地缓存更新失败', icon: 'none' });
  }
}

export function saveCoachOffline(key: string, backup: OfflineWorkoutBackup): boolean {
  try {
    wx.setStorageSync(key, backup);
    return true;
  } catch {
    return false;
  }
}

export function loadCoachOffline(key: string): OfflineWorkoutBackup | null {
  try {
    const saved = wx.getStorageSync<OfflineWorkoutBackup>(key);
    if (!saved || typeof saved !== 'object' || !Array.isArray(saved.rows)) return null;
    return saved;
  } catch {
    return null;
  }
}

export function clearCoachOffline(key: string): void {
  try {
    wx.removeStorageSync(key);
  } catch {
    wx.showToast({ title: '本地缓存更新失败', icon: 'none' });
  }
}

export function loadCatalogCache(gymId: number): CatalogCachePayload | null {
  try {
    const saved = wx.getStorageSync<CatalogCachePayload>(catalogCacheKey(gymId));
    if (!saved || typeof saved !== 'object' || typeof saved.catalogVersion !== 'string' || !Array.isArray(saved.catalog)) {
      return null;
    }
    return saved;
  } catch {
    return null;
  }
}

export function saveCatalogCache(gymId: number, payload: CatalogCachePayload): void {
  try {
    wx.setStorageSync(catalogCacheKey(gymId), payload);
  } catch {
    wx.showToast({ title: '本地缓存更新失败', icon: 'none' });
  }
}

export function vibrateLight(): void {
  wx.vibrateShort?.({ type: 'light' });
}

export function confirmAction(content: string): Promise<boolean> {
  return new Promise(resolve => wx.showModal({
    title: '确认操作',
    content,
    confirmText: '确定',
    success: result => resolve(result.confirm),
  }));
}

export function coachRequest<T>(path: string, data?: object): Promise<T> {
  const session = coachToken();
  return new Promise((resolve, reject) => {
    let retryAvailable = !data;
    const send = () => {
      wx.request<T>({
        url: getApiBaseUrl() + '/api/mp/coach/' + path,
        method: data ? 'POST' : 'GET',
        header: {
          'Content-Type': 'application/json',
          ...(session ? { Authorization: 'Bearer ' + session } : {}),
        },
        data,
        timeout: 60000,
        success({ statusCode, data: result }) {
          if (coachToken() !== session) {
            return reject(new CoachApiError('教练账号已切换', 401, false));
          }
          if ([502, 503, 504].includes(statusCode) && retryAvailable) {
            retryAvailable = false;
            setTimeout(send, 800);
            return;
          }
          if (statusCode === 401) clearCoachToken();
          if (statusCode !== 200 || !result || typeof result !== 'object') {
            const msg = (result as { error?: string })?.error || '教练服务暂不可用';
            return reject(new CoachApiError(msg, statusCode, false));
          }
          resolve(result);
        },
        fail(error) {
          if (retryAvailable) {
            retryAvailable = false;
            setTimeout(send, 800);
            return;
          }
          const msg = '连接失败，请检查网络或代理设置' + (error.errno ? '（' + error.errno + '）' : '');
          reject(new CoachApiError(msg, 0, true));
        },
      });
    };
    send();
  });
}

export async function fetchCoachCatalog(
  gymId: number,
): Promise<{ catalogVersion: string; catalog: CoachCatalogItem[]; customExercises: CustomExercise[] }> {
  const cached = loadCatalogCache(gymId);
  const query = cached?.catalogVersion ? 'catalog?version=' + encodeURIComponent(cached.catalogVersion) : 'catalog';
  const res = await coachRequest<CoachCatalogResponse>(query);
  const catalog = res.catalog ?? cached?.catalog ?? [];
  if (res.catalog) {
    saveCatalogCache(gymId, { catalogVersion: res.catalogVersion, catalog: res.catalog });
  }
  return {
    catalogVersion: res.catalogVersion,
    catalog,
    customExercises: res.customExercises ?? [],
  };
}
