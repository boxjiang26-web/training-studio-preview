import { PR_NAMES } from '../../utils/format';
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

  progress() {
    wx.switchTab({ url: '/pages/progress/index' });
  },

  showToday,
});
