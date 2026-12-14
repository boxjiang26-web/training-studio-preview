import {
  bindCode, getCycleReports, getCycleWeeks, getMe, logout, saveProfile, switchGym,
} from '../../utils/api';
import type { CycleReport, CycleWeek, Me } from '../../utils/api';
import { errorText, GENDER_OPTIONS, notify, TRAINING_LEVELS } from '../../utils/format';
import { requireMembership, showToday } from '../../utils/navigation';
import type { StudioApp } from '../../utils/navigation';
import type { StudentProfile } from '../../utils/types';

function profileForm(profile: StudentProfile | null) {
  return {
    gender: profile?.gender ?? '',
    trainingLevel: profile?.trainingLevel ?? '',
    birthYear: String(profile?.birthYear ?? ''),
    weightKg: String(profile?.weightKg ?? ''),
    heightCm: String(profile?.heightCm ?? ''),
    primaryGoal: profile?.primaryGoal ?? '',
    injuryTags: profile?.injuryTags.join('、') ?? '',
    injuryNotes: profile?.injuryNotes ?? '',
  };
}

Page({
  data: {
    me: null as Me | null,
    weeks: [] as CycleWeek[],
    reports: [] as CycleReport[],
    selectedReport: '',
    form: profileForm(null),
    goals: [1, 2, 3, 4, 5, 6, 7],
    goal: 3,
    genderIndex: 0,
    levelIndex: 0,
    genders: GENDER_OPTIONS.map(value => value || '未填写'),
    levels: TRAINING_LEVELS.map(value => value || '未填写'),
    fields: [
      { key: 'birthYear', label: '出生年份', type: 'number' },
      { key: 'heightCm', label: '身高 (cm)', type: 'digit' },
      { key: 'weightKg', label: '体重 (kg)', type: 'digit' },
    ],
    code: '',
    error: '',
    busy: false,
  },

  onShow() {
    if (requireMembership() && !this.data.busy) void this.refresh();
  },

  async refresh() {
    this.setData({ busy: true, error: '', me: null });
    try {
      const [me, weeks, reports] = await Promise.all([getMe(), getCycleWeeks(), getCycleReports()]);
      this.setData({
        me, weeks, reports,
        goal: me.weeklyGoal,
        genderIndex: GENDER_OPTIONS.indexOf(me.profile?.gender || ''),
        levelIndex: TRAINING_LEVELS.indexOf(me.profile?.trainingLevel || ''),
        form: profileForm(me.profile),
        selectedReport: '',
        code: '',
      });
    } catch (error) {
      this.setData({ error: errorText(error) });
    } finally {
      this.setData({ busy: false });
    }
  },

  editCode(event: WechatMiniprogram.Input) {
    this.setData({ code: event.detail.value });
  },

  async changeGym(event: WechatMiniprogram.Tap<{ gym?: number }>) {
    const { gym } = event.currentTarget.dataset;
    if (this.data.busy) return;
    this.setData({ busy: true });
    try {
      if (gym) await switchGym(gym);
      else await bindCode(this.data.code);
      getApp<StudioApp>().completion = null;
      await this.refresh();
    } catch (error) {
      notify(errorText(error));
    } finally {
      this.setData({ busy: false });
    }
  },

  chooseGoal(event: WechatMiniprogram.Tap<{ goal: number }>) {
    this.setData({ goal: event.currentTarget.dataset.goal });
  },

  edit(event: WechatMiniprogram.Input<{ key: keyof ReturnType<typeof profileForm> }>) {
    const key = event.currentTarget.dataset.key;
    let value = event.detail.value;
    if (key === 'gender') {
      this.setData({ genderIndex: Number(value) });
      value = GENDER_OPTIONS[Number(value)];
    }
    if (key === 'trainingLevel') {
      this.setData({ levelIndex: Number(value) });
      value = TRAINING_LEVELS[Number(value)];
    }
    this.setData({ form: { ...this.data.form, [key]: value } });
  },

  async save() {
    const { me, goal, form, busy } = this.data;
    if (!me || busy) return;
    this.setData({ busy: true });
    try {
      const result = await saveProfile(me.activeMembership.studentId, goal, {
        ...form,
        birthYear: form.birthYear ? Number(form.birthYear) : null,
        heightCm: form.heightCm ? Number(form.heightCm) : null,
        weightKg: form.weightKg ? Number(form.weightKg) : null,
        injuryTags: form.injuryTags.split(/[,，、]+/).map(tag => tag.trim()).filter(Boolean),
      });
      this.setData({ form: profileForm(result.profile), goal: result.weeklyGoal });
      notify('本馆档案已保存');
    } catch (error) {
      notify(errorText(error));
    } finally {
      this.setData({ busy: false });
    }
  },

  week(event: WechatMiniprogram.Tap) {
    getApp<StudioApp>().jumpDay = event.currentTarget.dataset.day;
    showToday();
  },

  report(event: WechatMiniprogram.Tap) {
    const cycle = event.currentTarget.dataset.cycle;
    this.setData({ selectedReport: cycle === this.data.selectedReport ? '' : cycle });
  },

  library() {
    wx.navigateTo({ url: '/pages/exercise-detail/index' });
  },

  async signOut() {
    if (this.data.busy) return;
    this.setData({ busy: true });
    try {
      await logout();
      const app = getApp<StudioApp>();
      app.completion = null;
      app.jumpDay = '';
      wx.reLaunch({ url: '/pages/login/index' });
    } catch (error) {
      notify(errorText(error));
    } finally {
      this.setData({ busy: false });
    }
  },
});
