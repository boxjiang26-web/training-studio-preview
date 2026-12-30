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
    errno?: number;
  }
  interface Touch {
    touches: Array<{ x: number; y: number; identifier: number }>;
    changedTouches: Array<{ x: number; y: number; identifier: number }>;
  }
  interface ViewTouchPoint {
    identifier: number;
    clientX: number;
    clientY: number;
  }
  interface ViewTouch {
    touches: ViewTouchPoint[];
    changedTouches: ViewTouchPoint[];
  }
  type Theme = 'light' | 'dark';
  type ThemeListener = (event: { theme: Theme }) => void;
  interface CanvasGradient {
    addColorStop(offset: number, color: string): void;
  }
  interface CanvasImage {
    src: string;
    width: number;
    height: number;
    onload: () => void;
    onerror: (error: unknown) => void;
  }
  interface Canvas2DContext {
    fillStyle: string | CanvasGradient;
    strokeStyle: string | CanvasGradient;
    lineWidth: number;
    lineCap: 'round' | 'butt' | 'square';
    globalAlpha: number;
    font: string;
    textAlign: 'left' | 'center' | 'right';
    textBaseline: 'top' | 'middle' | 'bottom' | 'alphabetic';
    save(): void;
    restore(): void;
    scale(x: number, y: number): void;
    translate(x: number, y: number): void;
    clearRect(x: number, y: number, width: number, height: number): void;
    fillRect(x: number, y: number, width: number, height: number): void;
    beginPath(): void;
    closePath(): void;
    moveTo(x: number, y: number): void;
    lineTo(x: number, y: number): void;
    quadraticCurveTo(cx: number, cy: number, x: number, y: number): void;
    bezierCurveTo(x1: number, y1: number, x2: number, y2: number, x: number, y: number): void;
    arc(x: number, y: number, radius: number, start: number, end: number, anticlockwise?: boolean): void;
    fill(): void;
    stroke(): void;
    clip(): void;
    fillText(text: string, x: number, y: number): void;
    measureText(text: string): { width: number };
    drawImage(image: CanvasImage, x: number, y: number, width: number, height: number): void;
    createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient;
  }
  interface Canvas {
    requestAnimationFrame?(callback: () => void): number;
    cancelAnimationFrame?(frame: number): void;
    width: number;
    height: number;
    getContext(type: '2d'): Canvas2DContext;
    createImage(): CanvasImage;
  }
  interface CanvasNode {
    node: Canvas;
    width: number;
    height: number;
  }
  interface NodesRef {
    fields(options: { node: true; size: true }, callback: (result: CanvasNode | null) => void): SelectorQuery;
  }
  interface SelectorQuery {
    select(selector: string): NodesRef;
    exec(): void;
  }
  interface Callbacks<T = void> {
    success?(result: T): void;
    fail?(error: ErrorResult): void;
  }
  interface Settings {
    authSetting: Partial<Record<string, boolean>>;
  }
  type PropertyType<T> = T extends string ? StringConstructor
    : T extends number ? NumberConstructor
    : T extends boolean ? BooleanConstructor
    : T extends unknown[] ? ArrayConstructor : ObjectConstructor;
  type Properties<P> = {
    [K in keyof P]: PropertyType<NonNullable<P[K]>> | {
      type: PropertyType<NonNullable<P[K]>> | null;
      value: P[K];
    };
  };
  interface IntersectionObserver {
    relativeToViewport(): IntersectionObserver;
    observe(selector: string, callback: (result: { intersectionRatio: number }) => void): void;
    disconnect(): void;
  }
  interface ComponentInstance<P, D> {
    createIntersectionObserver?(): IntersectionObserver;
    data: D & P;
    properties: P;
    triggerEvent(name: string, detail?: object): void;
    setData(patch: Partial<D>, callback?: () => void): void;
    createSelectorQuery(): SelectorQuery;
  }
  interface RequestOptions<T> {
    url: string;
    timeout?: number;
    method: 'GET' | 'POST';
    data?: object;
    header: Record<string, string>;
    success(response: { statusCode: number; data: T }): void;
    fail(error: ErrorResult): void;
  }
  interface Wx {
    createSelectorQuery(): SelectorQuery;
    setNavigationBarColor?(options: Callbacks & {
      frontColor: '#000000' | '#ffffff';
      backgroundColor: string;
    }): void;
    setBackgroundColor?(options: Callbacks & {
      backgroundColor: string;
      backgroundColorTop?: string;
      backgroundColorBottom?: string;
    }): void;
    setTabBarStyle?(options: Callbacks & {
      color: string;
      selectedColor: string;
      backgroundColor: string;
      borderStyle: 'black' | 'white';
    }): void;
    setTabBarItem?(options: Callbacks & {
      index: number;
      selectedIconPath: string;
    }): void;
    getAppBaseInfo?(): { theme?: Theme };
    getWindowInfo?(): { pixelRatio: number; windowWidth: number; windowHeight: number };
    onThemeChange?(listener: ThemeListener): void;
    offThemeChange?(listener: ThemeListener): void;
    canvasToTempFilePath(options: Callbacks<{ tempFilePath: string }> & {
      canvas: Canvas;
      fileType: 'png' | 'jpg';
      width: number;
      height: number;
      destWidth: number;
      destHeight: number;
    }, component?: object): void;
    saveImageToPhotosAlbum(options: Callbacks & { filePath: string }): void;
    showShareImageMenu?(options: Callbacks & { path: string }): void;
    previewImage(options: Callbacks & { urls: string[]; current?: string }): void;
    getSetting(options: Callbacks<Settings>): void;
    openSetting(options: Callbacks<Settings>): void;
    request<T>(options: RequestOptions<T>): void;
    login(options: { success(result: { code: string }): void; fail(error: ErrorResult): void }): void;
    getStorageInfoSync?(): { keys: string[] };
    getStorageSync<T>(key: string): T | '';
    setStorageSync(key: string, value: unknown): void;
    removeStorageSync(key: string): void;
    reLaunch(options: { url: string }): void;
    navigateTo(options: { url: string }): void;
    pageScrollTo?(options: { scrollTop?: number; selector?: string; duration: number }): void;
    switchTab(options: { url: string }): void;
    vibrateShort?(options: { type: 'heavy' | 'medium' | 'light' }): void;
    setClipboardData?(options: Callbacks & { data: string }): void;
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
declare function Component<P extends object, D extends object, M extends object>(
  options: {
    properties: WechatMiniprogram.Properties<P>;
    data: D;
    methods: M;
    observers?: Record<string, (...values: never[]) => void>;
    lifetimes?: Partial<Record<'created' | 'attached' | 'ready' | 'moved' | 'detached', () => void>>;
    pageLifetimes?: {
      resize?(): void;
      hide?(): void;
      show?(): void;
    };
  } & ThisType<WechatMiniprogram.ComponentInstance<P, D> & M>
): void;
declare function getApp<T>(): T;
declare function getCurrentPages(): WechatMiniprogram.PageInstance<object>[];
declare function setInterval(callback: () => void, ms: number): number;
declare function clearInterval(id: number): void;
declare function setTimeout(callback: () => void, ms: number): number;
declare function clearTimeout(id: number): void;
