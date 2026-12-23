import { findCanvas } from '../../utils/chart-surface';
import {
  drawWorkoutPoster, POSTER_HEIGHT, POSTER_WIDTH, PR_PER_PAGE, resolveSystemTheme,
} from '../../utils/canvas-charts';
import { notify } from '../../utils/format';
import type { WorkoutCompletion } from '../../utils/navigation';

interface State {
  canvas?: WechatMiniprogram.Canvas;
  logo?: WechatMiniprogram.CanvasImage;
  url?: string;
}

const states = new WeakMap<object, State>();

function save(filePath: string): void {
  wx.saveImageToPhotosAlbum({
    filePath,
    success: () => notify('已保存到相册'),
    fail(error) {
      if (/cancel/i.test(error.errMsg)) return;
      wx.getSetting({
        success({ authSetting }) {
          if (authSetting['scope.writePhotosAlbum'] !== false && !/auth|deny|denied/i.test(error.errMsg)) {
            return notify('保存失败，请检查系统相册权限和空间');
          }
          wx.showModal({
            title: '允许保存到相册',
            content: '请在设置中开启保存到相册权限，返回后将再次保存训练记录卡。',
            confirmText: '去设置',
            success({ confirm }) {
              if (!confirm) return;
              wx.openSetting({
                success({ authSetting: next }) {
                  if (next['scope.writePhotosAlbum']) {
                    wx.saveImageToPhotosAlbum({
                      filePath,
                      success: () => notify('已保存到相册'),
                      fail: () => notify('保存失败，请检查系统相册权限'),
                    });
                  }
                },
                fail: () => notify('无法打开设置，请手动授权'),
              });
            },
          });
        },
        fail: () => notify('请检查保存到相册权限'),
      });
    },
  });
}

function share(path: string): void {
  const preview = () => wx.previewImage({
    urls: [path],
    fail: () => notify('预览失败，请保存后分享'),
  });
  if (!wx.showShareImageMenu) return preview();
  wx.showShareImageMenu({
    path,
    fail(error) {
      if (!/cancel/i.test(error.errMsg)) preview();
    },
  });
}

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
      this.setData({ theme: resolveSystemTheme() });
      this.initCanvas();
    },
    detached() {
      states.delete(this);
    },
  },
  methods: {
    retryCanvas() {
      this.setData({ canvasError: false }, () => this.initCanvas());
    },
    initCanvas() {
      const state: State = {};
      states.set(this, state);
      findCanvas(this, () => states.get(this) === state, ({ node }) => {
        state.canvas = node;
        node.width = POSTER_WIDTH;
        node.height = POSTER_HEIGHT;
        this.render();
      }, () => this.setData({ canvasError: true }));
    },
    render() {
      const state = states.get(this);
      const { payload, theme, page } = this.data;
      if (!state?.canvas || !payload) return;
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
        ...payload, theme, page, logo: state.logo,
      });
      this.setData({ ready: true, pages: Math.max(1, Math.ceil(payload.newPrs.length / PR_PER_PAGE)) });
    },
    selectTheme(event) {
      this.setData({ theme: event.currentTarget.dataset.theme });
      this.render();
    },
    turnPage(event) {
      const page = this.data.page + Number(event.currentTarget.dataset.delta);
      if (page < 0 || page >= this.data.pages) return;
      this.setData({ page });
      this.render();
    },
    exportPoster(event) {
      const canvas = states.get(this)?.canvas;
      if (!canvas || !this.data.ready || this.data.exporting) return;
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
          if (!states.has(this)) return;
          this.setData({ exporting: false });
          if (action === 'save') save(tempFilePath);
          else share(tempFilePath);
        },
        fail: () => {
          if (!states.has(this)) return;
          this.setData({ exporting: false });
          notify('生成记录卡失败，请重试');
        },
      }, this);
    },
  },
});
