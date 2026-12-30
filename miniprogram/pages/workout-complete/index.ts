import {
  applyPageChrome, getAppearancePref, watchPageAppearance, themeClassFor,
} from '../../utils/theme';
import type { AppearancePref } from '../../utils/theme';
import { PR_NAMES } from '../../utils/canvas-charts';
import { requireMembership, showToday } from '../../utils/navigation';
import type { StudioApp } from '../../utils/navigation';

Page({
  data: {
    themeClass: themeClassFor(getAppearancePref()),
    result: null as StudioApp['completion'],
    expanded: false,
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
    this.stopAppearance?.();
    this.stopAppearance = null;
    const app = getApp<StudioApp>();
    if (app.completion?.id === this.data.result?.id) app.completion = null;
  },

  toggleRecords() {
    this.setData({ expanded: !this.data.expanded });
  },

  progress() {
    wx.switchTab({ url: '/pages/progress/index' });
  },

  showToday,

  stopAppearance: null as (() => void) | null,

  onShow() {
    this.stopAppearance?.();
    const refreshAppearance = (pref: AppearancePref): void => {
      this.setData({ themeClass: themeClassFor(pref) });
      applyPageChrome(pref, { isTabPage: false });
    };
    this.stopAppearance = watchPageAppearance(this, refreshAppearance);
  },

  onHide() {
    this.stopAppearance?.();
    this.stopAppearance = null;
  },
});
