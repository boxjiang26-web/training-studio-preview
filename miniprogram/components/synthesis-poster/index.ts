import { findCanvas, savePoster, sharePoster, watchPoster } from '../../utils/chart-surface';
import type { PosterState } from '../../utils/chart-surface';
import { resolveEffectiveTheme } from '../../utils/theme';
import {
  computeReportPosterHeight,
  drawSynthesisReportPoster,
  REPORT_POSTER_HEIGHT,
  REPORT_POSTER_WIDTH,
} from '../../utils/canvas-charts';
import { notify } from '../../utils/format';
import type { ReportRecipient } from '../../utils/types';
import type { SynthesisPosterData } from '../../utils/canvas-charts';
import { getSession } from '../../utils/storage';

function ownsReport(report: SynthesisPosterData, ownerKey: string): boolean {
  if (!report.range) return true;
  const session = getSession();
  const membership = session?.activeMembership;
  return Boolean(session && membership && membership.studentId === report.student.id
    && membership.gym.name === report.gymBrand.name
    && [session.user.id, membership.gymId, membership.studentId].join(':') === ownerKey);
}

interface State extends PosterState {
  posterHeight: number;
}

const states = new WeakMap<object, State>();

interface Props {
  report: SynthesisPosterData | null;
  ownerKey: string;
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
    ownerKey: String,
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
    'report, ownerKey, coachNote, recipient, includeMuscles'() {
      this.render();
    },
  },
  lifetimes: {
    ready() {
      const state: State = Object.assign(watchPoster(theme => {
        if (states.get(this) !== state) return;
        this.setData({ theme });
        this.render();
      }), { posterHeight: REPORT_POSTER_HEIGHT });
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
        node.width = REPORT_POSTER_WIDTH;
        node.height = REPORT_POSTER_HEIGHT;
        this.render();
      }, () => {
        state.canvas = undefined;
        this.setData({ canvasError: true, ready: false, exporting: false });
      });
    },
    render() {
      const state = states.get(this);
      const { report, theme, coachNote, recipient, includeMuscles } = this.data;
      if (!state?.canvas) return;
      state.version++;
      if (this.data.exporting) this.setData({ exporting: false });
      if (state.hidden) return;
      if (!report || !ownsReport(report, this.data.ownerKey)) {
        state.canvas.getContext('2d').clearRect(0, 0, state.canvas.width, state.canvas.height);
        this.setData({ ready: false });
        return;
      }
      const h = computeReportPosterHeight(report, {
        coachNote: report.range ? undefined : coachNote,
        includeMuscles: Boolean(includeMuscles),
      });
      state.posterHeight = h;
      state.canvas.width = REPORT_POSTER_WIDTH;
      state.canvas.height = h;
      drawSynthesisReportPoster(state.canvas.getContext('2d'), REPORT_POSTER_WIDTH, h, report, {
        theme,
        accent: state.accent,
        coachNote: report.range ? undefined : coachNote,
        recipient: recipient || 'student',
        includeMuscles: Boolean(includeMuscles),
      });
      this.setData({
        ready: true,
        canvasHeightRpx: Math.round((630 * h) / REPORT_POSTER_WIDTH),
      });
    },
    selectTheme(event) {
      const state = states.get(this);
      if (!state || this.data.exporting) return;
      state.paper = event.currentTarget.dataset.theme;
      this.setData({ theme: state.paper });
      this.render();
    },
    exportReport(event) {
      const state = states.get(this);
      const canvas = state?.canvas;
      if (!canvas || !this.data.ready || this.data.exporting || state.hidden) return;
      const version = ++state.version;
      const { report, ownerKey, theme } = this.data;
      if (!report || !ownsReport(report, ownerKey)) {
        this.render();
        return;
      }
      const { range, startDay, endDay } = report;
      const studentId = report.student.id;
      const accent = state.accent;
      const current = (): boolean => states.get(this) === state && state.version === version
        && this.data.report === report && this.data.ownerKey === ownerKey
        && report.student.id === studentId && report.range === range && report.startDay === startDay && report.endDay === endDay
        && this.data.theme === theme && state.accent === accent && ownsReport(report, ownerKey);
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
          if (!current()) return;
          this.setData({ exporting: false });
          if (action === 'save') savePoster(tempFilePath, current);
          else sharePoster(tempFilePath, current);
        },
        fail: () => {
          if (!current()) return;
          this.setData({ exporting: false });
          notify('导出报告图失败，请重试');
        },
      }, this);
    },
  },
});
