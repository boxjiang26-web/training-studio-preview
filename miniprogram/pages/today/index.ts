import {
  applyPageChrome, getAppearancePref, isTopPage, watchPageAppearance, themeClassFor,
} from '../../utils/theme';
import type { AppearancePref } from '../../utils/theme';
import { requireMembership, showToday } from '../../utils/navigation';
import type { StudioApp } from '../../utils/navigation';

Page({
  data: {
    themeClass: themeClassFor(getAppearancePref()),
  },

  onLoad() {
    if (requireMembership()) showToday();
  },

  stopAppearance: null as (() => void) | null,

  onShow() {
    this.stopAppearance?.();
    this.stopAppearance = null;
    if (typeof getCurrentPages === 'function' && !isTopPage(this)) return;
    if (requireMembership()) showToday();
    const refreshAppearance = (pref: AppearancePref): void => {
      this.setData({ themeClass: themeClassFor(pref) });
      applyPageChrome(pref, { isTabPage: false });
    };
    this.stopAppearance = watchPageAppearance(this, refreshAppearance);
  },

  openProgress() {
    showToday();
  },

  openCoach() {
    const app = getApp<StudioApp>();
    if (app) app.preferStudent = false;
    wx.reLaunch({ url: '/pages/coach/index' });
  },

  onHide() {
    this.stopAppearance?.();
    this.stopAppearance = null;
  },

  onUnload() {
    this.stopAppearance?.();
    this.stopAppearance = null;
  },
});
