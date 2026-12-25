import { getApiBaseUrl } from '../../utils/config';

export function coachTokenKey(): string {
  return 'studio.coach:' + getApiBaseUrl();
}

export function coachPinKey(gymId: number): string {
  return `studio.coach.pinned:${getApiBaseUrl()}:${gymId}`;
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

export function loadPinned(gymId: number): number[] {
  const saved = wx.getStorageSync<unknown>(coachPinKey(gymId));
  return Array.isArray(saved) ? saved.filter((id): id is number => typeof id === 'number').slice(0, 3) : [];
}

export function savePinned(gymId: number, ids: number[]): void {
  wx.setStorageSync(coachPinKey(gymId), ids.slice(0, 3));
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
          if (coachToken() !== session) return reject(new Error('教练账号已切换'));
          if ([502, 503, 504].includes(statusCode) && retryAvailable) {
            retryAvailable = false;
            setTimeout(send, 800);
            return;
          }
          if (statusCode === 401) clearCoachToken();
          if (statusCode !== 200 || !result || typeof result !== 'object') {
            return reject(new Error((result as { error?: string })?.error || '教练服务暂不可用'));
          }
          resolve(result);
        },
        fail(error) {
          if (retryAvailable) {
            retryAvailable = false;
            setTimeout(send, 800);
            return;
          }
          reject(new Error('连接失败，请检查网络或代理设置' + (error.errno ? '（' + error.errno + '）' : '')));
        },
      });
    };
    send();
  });
}
