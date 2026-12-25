import { findCanvas } from '../../utils/chart-surface';
import {
  computeReportPosterHeight,
  drawSynthesisReportPoster,
  REPORT_POSTER_HEIGHT,
  REPORT_POSTER_WIDTH,
  resolveSystemTheme,
} from '../../utils/canvas-charts';
import { notify } from '../../utils/format';
import type { ReportRecipient, TrainingSynthesisResponse } from '../../utils/types';

interface State {
  canvas?: WechatMiniprogram.Canvas;
  posterHeight: number;
}

const states = new WeakMap<object, State>();

function saveImage(filePath: string): void {
  wx.saveImageToPhotosAlbum({
    filePath,
    success: () => notify('报告长图已保存到相册'),
    fail(error) {
      if (/cancel/i.test(error.errMsg)) return;
      wx.getSetting({
        success({ authSetting }) {
          if (authSetting['scope.writePhotosAlbum'] !== false && !/auth|deny|denied/i.test(error.errMsg)) {
            return notify('保存失败，请检查相册权限');
          }
          wx.showModal({
            title: '允许保存到相册',
            content: '请在设置中开启保存到相册权限，返回后再次保存训练小结长图。',
            confirmText: '去设置',
            success({ confirm }) {
              if (!confirm) return;
              wx.openSetting({
                success({ authSetting: next }) {
                  if (next['scope.writePhotosAlbum']) {
                    wx.saveImageToPhotosAlbum({
                      filePath,
                      success: () => notify('报告长图已保存到相册'),
                      fail: () => notify('保存失败，请检查相册权限'),
                    });
                  }
                },
                fail: () => notify('请手动在设置中授权相册权限'),
              });
            },
          });
        },
        fail: () => notify('请检查相册权限'),
      });
    },
  });
}

function shareImage(path: string): void {
  const preview = () => wx.previewImage({
    urls: [path],
    fail: () => notify('预览失败，请先保存到相册'),
  });
  if (!wx.showShareImageMenu) return preview();
  wx.showShareImageMenu({
    path,
    fail(error) {
      if (!/cancel/i.test(error.errMsg)) preview();
    },
  });
}

interface Props {
  report: TrainingSynthesisResponse | null;
  coachNote: string;
  recipient: ReportRecipient;
  includeMuscles: boolean;
}

interface Data {
  canvasError: boolean;
  theme: WechatMiniprogram.Theme;
  ready: boolean;
  exporting: boolean;
  canvasHeightRpx: number;
}

interface Methods {
  retryCanvas(): void;
  initCanvas(): void;
  render(): void;
  selectTheme(event: WechatMiniprogram.Tap<{ theme: WechatMiniprogram.Theme }>): void;
  exportReport(event: WechatMiniprogram.Tap<{ action: 'save' | 'share' }>): void;
}

Component<Props, Data, Methods>({
  properties: {
    report: { type: Object, value: null },
    coachNote: { type: String, value: '' },
    recipient: { type: String, value: 'student' },
    includeMuscles: { type: Boolean, value: false },
  },
  data: {
    canvasError: false,
    theme: 'light',
    ready: false,
    exporting: false,
    canvasHeightRpx: 1080,
  },
  observers: {
    'report, coachNote, recipient, includeMuscles'() {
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
      const state: State = { posterHeight: REPORT_POSTER_HEIGHT };
      states.set(this, state);
      findCanvas(this, () => states.get(this) === state, ({ node }) => {
        state.canvas = node;
        node.width = REPORT_POSTER_WIDTH;
        node.height = REPORT_POSTER_HEIGHT;
        this.render();
      }, () => this.setData({ canvasError: true }));
    },
    render() {
      const state = states.get(this);
      const { report, theme, coachNote, recipient, includeMuscles } = this.data;
      if (!state?.canvas || !report) return;
      const h = computeReportPosterHeight(report, {
        coachNote: coachNote || '',
        includeMuscles: Boolean(includeMuscles),
      });
      state.posterHeight = h;
      state.canvas.width = REPORT_POSTER_WIDTH;
      state.canvas.height = h;
      drawSynthesisReportPoster(state.canvas.getContext('2d'), REPORT_POSTER_WIDTH, h, report, {
        theme,
        coachNote: coachNote || '',
        recipient: recipient || 'student',
        includeMuscles: Boolean(includeMuscles),
      });
      this.setData({
        ready: true,
        canvasHeightRpx: Math.round((630 * h) / REPORT_POSTER_WIDTH),
      });
    },
    selectTheme(event) {
      this.setData({ theme: event.currentTarget.dataset.theme });
      this.render();
    },
    exportReport(event) {
      const state = states.get(this);
      const canvas = state?.canvas;
      if (!canvas || !this.data.ready || this.data.exporting) return;
      wx.vibrateShort?.({ type: 'light' });
      const action = event.currentTarget.dataset.action;
      const h = state.posterHeight || REPORT_POSTER_HEIGHT;
      this.setData({ exporting: true });
      wx.canvasToTempFilePath({
        canvas,
        width: REPORT_POSTER_WIDTH,
        height: h,
        destWidth: REPORT_POSTER_WIDTH,
        destHeight: h,
        fileType: 'png',
        success: ({ tempFilePath }) => {
          if (!states.has(this)) return;
          this.setData({ exporting: false });
          if (action === 'save') saveImage(tempFilePath);
          else shareImage(tempFilePath);
        },
        fail: () => {
          if (!states.has(this)) return;
          this.setData({ exporting: false });
          notify('导出报告图失败，请重试');
        },
      }, this);
    },
  },
});
