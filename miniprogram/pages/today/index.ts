import { requireMembership, showToday } from '../../utils/navigation';
import type { StudioApp } from '../../utils/navigation';

Page({
  data: {},

  onLoad() {
    if (requireMembership()) showToday();
  },

  onShow() {
    if (requireMembership()) showToday();
  },

  openProgress() {
    showToday();
  },

  openCoach() {
    const app = getApp<StudioApp>();
    if (app) app.preferStudent = false;
    wx.reLaunch({ url: '/pages/coach/index' });
  },
});
