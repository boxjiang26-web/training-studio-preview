import { PR_NAMES } from '../../utils/canvas-charts';
import { requireMembership, showToday } from '../../utils/navigation';
import type { StudioApp } from '../../utils/navigation';

Page({
  data: {
    result: null as StudioApp['completion'],
    names: PR_NAMES,
  },

  onLoad() {
    const owner = requireMembership();
    if (!owner) return;
    const result = getApp<StudioApp>().completion;
    if (!result || result.studentId !== owner.studentId) return showToday();
    this.setData({ result });
  },

  onUnload() {
    const app = getApp<StudioApp>();
    if (app.completion?.id === this.data.result?.id) app.completion = null;
  },

  progress() {
    wx.switchTab({ url: '/pages/progress/index' });
  },

  showToday,
});
