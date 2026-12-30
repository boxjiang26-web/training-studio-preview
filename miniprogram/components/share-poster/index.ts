import { findCanvas, savePoster, sharePoster, watchPoster } from '../../utils/chart-surface';
import type { PosterState } from '../../utils/chart-surface';
import { resolveEffectiveTheme } from '../../utils/theme';
import {
  drawWorkoutPoster, POSTER_HEIGHT, POSTER_WIDTH, PR_PER_PAGE,
} from '../../utils/canvas-charts';
import { notify } from '../../utils/format';
import type { WorkoutCompletion } from '../../utils/navigation';

interface State extends PosterState {
  logo?: WechatMiniprogram.CanvasImage;
  url?: string;
}

const states = new WeakMap<object, State>();

interface Data {
  canvasError: boolean;
  theme: WechatMiniprogram.Theme;
  ready: boolean;
  exporting: boolean;
  page: number;
  pages: number;
}

interface Methods {
  retryCanvas(): void;
  initCanvas(): void;
  render(): void;
  selectTheme(event: WechatMiniprogram.Tap<{ theme: WechatMiniprogram.Theme }>): void;
  turnPage(event: WechatMiniprogram.Tap<{ delta: number }>): void;
  exportPoster(event: WechatMiniprogram.Tap<{ action: 'save' | 'share' }>): void;
}

Component<{ payload: WorkoutCompletion | null }, Data, Methods>({
  properties: {
    payload: { type: Object, value: null },
  },
  data: { canvasError: false, theme: 'light', ready: false, exporting: false, page: 0, pages: 1 },
  observers: {
    payload() {
      this.setData({ page: 0 });
      this.render();
    },
  },
  lifetimes: {
    ready() {
      const state: State = watchPoster(theme => {
        if (states.get(this) !== state) return;
        this.setData({ theme });
        this.render();
      });
      states.set(this, state);
      this.setData({ theme: resolveEffectiveTheme() });
      this.initCanvas();
    },
    detached() {
      states.get(this)?.unsubscribe();
      states.delete(this);
    },
  },
  pageLifetimes: {
    hide() {
      const state = states.get(this);
      if (!state) return;
      state.hidden = true;
      state.version++;
      this.setData({ exporting: false });
    },
    show() {
      const state = states.get(this);
      if (!state?.hidden) return;
      state.hidden = false;
      this.render();
    },
  },
  methods: {
    retryCanvas() {
      this.setData({ canvasError: false }, () => this.initCanvas());
    },
    initCanvas() {
      const state = states.get(this);
      if (!state) return;
      state.canvas = undefined;
      state.version++;
      findCanvas(this, () => states.get(this) === state, ({ node }) => {
        state.canvas = node;
        node.width = POSTER_WIDTH;
        node.height = POSTER_HEIGHT;
        this.render();
      }, () => {
        state.canvas = undefined;
        this.setData({ canvasError: true, ready: false, exporting: false });
      });
    },
    render() {
      const state = states.get(this);
      const { payload, theme, page } = this.data;
      if (!state?.canvas) return;
      state.version++;
      if (this.data.exporting) this.setData({ exporting: false });
      if (state.hidden) return;
      if (!payload) {
        state.canvas.getContext('2d').clearRect(0, 0, state.canvas.width, state.canvas.height);
        this.setData({ ready: false });
        return;
      }
      const { canvas } = state;
      const url = payload.gymBrand.logoUrl;
      if (state.url !== url) {
        state.url = url;
        state.logo = undefined;
        if (url) {
          const logo = canvas.createImage();
          logo.onload = () => {
            if (states.get(this) !== state || state.url !== url) return;
            state.logo = logo;
            this.render();
          };
          logo.onerror = () => {
            if (state.url === url) state.logo = undefined;
          };
          logo.src = url;
        }
      }
      drawWorkoutPoster(canvas.getContext('2d'), POSTER_WIDTH, POSTER_HEIGHT, {
        ...payload, theme, page, accent: state.accent, logo: state.logo,
      });
      this.setData({ ready: true, pages: Math.max(1, Math.ceil(payload.newPrs.length / PR_PER_PAGE)) });
    },
    selectTheme(event) {
      const state = states.get(this);
      if (!state || this.data.exporting) return;
      state.paper = event.currentTarget.dataset.theme;
      this.setData({ theme: state.paper });
      this.render();
    },
    turnPage(event) {
      const page = this.data.page + Number(event.currentTarget.dataset.delta);
      if (page < 0 || page >= this.data.pages) return;
      this.setData({ page });
      this.render();
    },
    exportPoster(event) {
      const state = states.get(this);
      const canvas = state?.canvas;
      if (!canvas || !this.data.ready || this.data.exporting || state.hidden) return;
      const version = ++state.version;
      const payload = this.data.payload;
      if (!payload || (payload.isMinor && event.currentTarget.dataset.action === 'share')) return;
      const current = (): boolean => states.get(this) === state && state.version === version
        && this.data.payload === payload;
      const action = event.currentTarget.dataset.action;
      this.setData({ exporting: true });
      wx.canvasToTempFilePath({
        canvas,
        width: POSTER_WIDTH,
        height: POSTER_HEIGHT,
        destWidth: POSTER_WIDTH,
        destHeight: POSTER_HEIGHT,
        fileType: 'png',
        success: ({ tempFilePath }) => {
          if (!current()) return;
          this.setData({ exporting: false });
          if (action === 'save') savePoster(tempFilePath, current);
          else sharePoster(tempFilePath, current);
        },
        fail: () => {
          if (!current()) return;
          this.setData({ exporting: false });
          notify('生成记录卡失败，请重试');
        },
      }, this);
    },
  },
});
