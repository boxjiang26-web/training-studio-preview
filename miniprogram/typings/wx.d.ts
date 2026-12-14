declare namespace WechatMiniprogram {
  type Query = Record<string, string | undefined>;
  interface LaunchOptions {
    path: string;
    query: Query;
  }
  interface Tap<D = Record<string, string>> {
    currentTarget: { dataset: D };
  }
  interface Input<D = Record<string, string>> extends Tap<D> {
    detail: { value: string };
  }
  interface PageInstance<D> {
    data: D;
    route: string;
    setData(patch: Partial<D>, callback?: () => void): void;
  }
  interface ErrorResult {
    errMsg: string;
  }
  interface RequestOptions<T> {
    url: string;
    method: 'GET' | 'POST';
    data?: object;
    header: Record<string, string>;
    success(response: { statusCode: number; data: T }): void;
    fail(error: ErrorResult): void;
  }
  interface Wx {
    request<T>(options: RequestOptions<T>): void;
    login(options: { success(result: { code: string }): void; fail(error: ErrorResult): void }): void;
    getStorageSync<T>(key: string): T | '';
    setStorageSync(key: string, value: unknown): void;
    removeStorageSync(key: string): void;
    reLaunch(options: { url: string }): void;
    navigateTo(options: { url: string }): void;
    switchTab(options: { url: string }): void;
    vibrateShort(options: { type: 'medium' }): void;
    showToast(options: { title: string; icon: 'none' | 'success' }): void;
    showModal(options: {
      title: string;
      content: string;
      confirmText: string;
      success(result: { confirm: boolean }): void;
    }): void;
  }
}

declare const wx: WechatMiniprogram.Wx;
declare function App<T extends object>(options: T & ThisType<T>): void;
declare function Page<D extends object, M extends object>(
  options: { data: D } & M & ThisType<WechatMiniprogram.PageInstance<D> & M>
): void;
declare function Component<D extends object, M extends object>(
  options: { data: D; methods: M & ThisType<WechatMiniprogram.PageInstance<D> & M> }
): void;
declare function getApp<T>(): T;
declare function getCurrentPages(): WechatMiniprogram.PageInstance<object>[];
declare function setInterval(callback: () => void, ms: number): number;
declare function clearInterval(id: number): void;
