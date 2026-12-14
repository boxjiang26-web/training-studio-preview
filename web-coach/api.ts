import type { ApiClient } from '../shared/types';

declare global {
  interface Window {
    __STUDIO_API_BASE__?: string;
  }
}

const base = (
  window.__STUDIO_API_BASE__ ||
  document.querySelector<HTMLMetaElement>('meta[name="studio-api-base"]')?.content ||
  ''
)
  .trim()
  .replace(/\/+$/, '');

export const api: ApiClient = async <T>(path: string, data?: unknown): Promise<T> => {
  const post = data !== undefined;
  const response = await fetch(base + '/api/' + path, {
    credentials: 'include',
    method: post ? 'POST' : 'GET',
    headers: post ? { 'Content-Type': 'application/json' } : undefined,
    body: post ? JSON.stringify(data) : undefined,
  });
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error('服务器未返回有效 JSON（HTTP ' + response.status + '）');
  }
  if (!response.ok) {
    const message = (payload as { error?: unknown })?.error;
    throw new Error(
      typeof message === 'string' && message ? message : '请求失败（HTTP ' + response.status + '）',
    );
  }
  return payload as T;
};
