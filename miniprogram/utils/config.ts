const BASE_KEY = 'studio.apiBase';
const DEFAULT_BASE = 'http://127.0.0.1:4186';

export function getApiBaseUrl(): string {
  return wx.getStorageSync<string>(BASE_KEY) || DEFAULT_BASE;
}

export function setApiBaseUrl(url: string): void {
  const base = url.trim().replace(/\/+$/, '') || DEFAULT_BASE;
  if (!/^https?:\/\/[\w.-]+(:\d{1,5})?$/i.test(base)) {
    throw new Error('请输入带 http 或 https 的服务器地址');
  }
  wx.setStorageSync(BASE_KEY, base);
}
