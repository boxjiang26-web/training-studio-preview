import {
  activeStudent, RevisionConflict, bindCode, getCycleReports, getCycleWeeks, getMe, logout, saveProfile, switchGym,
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
    saveStatus: '',
    saveError: '',
    conflict: false,
  },
  debounce: 0,
  version: 0,
  dirty: false,
  writing: null as Promise<boolean> | null,

  onShow() {
    if (!requireMembership() || this.data.busy) return;
    if (activeStudent(this.data.me) && this.dirty) {
      if (!this.data.saveError) void this.flush();
      return;
    }
    void this.refresh();
  },

  onHide() {
    if (this.dirty && !this.data.saveError) void this.flush();
  },

  onUnload() {
    clearTimeout(this.debounce);
  },

  async refresh() {
    clearTimeout(this.debounce);
    this.dirty = false;
    this.setData({
      busy: true, error: '', saveStatus: '', saveError: '', conflict: false,
    });
    try {
      const [me, weeks, reports] = await Promise.all([getMe(), getCycleWeeks(), getCycleReports()]);
      this.setData({
        me, weeks, reports,
        goal: me.weeklyGoal,
        genderIndex: Math.max(0, GENDER_OPTIONS.indexOf(me.profile?.gender || '')),
        levelIndex: Math.max(0, TRAINING_LEVELS.indexOf(me.profile?.trainingLevel || '')),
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
      if (!await this.flush()) return notify('请先处理未保存的档案');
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
    if (this.data.busy || !activeStudent(this.data.me)) return;
    this.setData({ goal: event.currentTarget.dataset.goal });
    this.queueSave();
  },

  edit(event: WechatMiniprogram.Input<{ key: keyof ReturnType<typeof profileForm> }>) {
    if (this.data.busy || !activeStudent(this.data.me)) return;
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
    this.queueSave();
  },

  queueSave() {
    this.version++;
    this.dirty = true;
    clearTimeout(this.debounce);
    if (this.data.conflict) return;
    this.setData({ saveStatus: '等待自动保存…', saveError: '' });
    this.debounce = setTimeout(() => void this.flush(), 650);
  },

  async flush(): Promise<boolean> {
    clearTimeout(this.debounce);
    if (this.writing) return this.writing;
    this.writing = this.writeChanges();
    try {
      return await this.writing;
    } finally {
      this.writing = null;
    }
  },

  async writeChanges(): Promise<boolean> {
    while (this.dirty) {
      const { me, goal, form, conflict } = this.data;
      if (conflict || !activeStudent(me)) return false;
      const version = this.version;
      this.setData({ saveStatus: '正在保存…', saveError: '' });
      try {
        const result = await saveProfile(me.activeMembership.studentId, goal, {
          ...form,
          birthYear: form.birthYear ? Number(form.birthYear) : null,
          heightCm: form.heightCm ? Number(form.heightCm) : null,
          weightKg: form.weightKg ? Number(form.weightKg) : null,
          injuryTags: form.injuryTags.split(/[,，、]+/).map(tag => tag.trim()).filter(Boolean),
        }, me.profileRev);
        if (!activeStudent(me) || !this.dirty) return false;
        this.dirty = version !== this.version;
        this.setData({
          me: { ...me, profileRev: result.profileRev, profile: result.profile, weeklyGoal: result.weeklyGoal },
          saveStatus: this.dirty ? '正在保存…' : '已自动保存',
        });
      } catch (error) {
        if (!activeStudent(me) || !this.dirty) return false;
        const conflict = error instanceof RevisionConflict;
        if (!conflict && version !== this.version) continue;
        this.setData({
          conflict,
          saveError: conflict ? '档案已在其他端更新，请选择要保留的内容。' : errorText(error),
          saveStatus: '',
        });
        return false;
      }
    }
    return true;
  },

  recover(event: WechatMiniprogram.Tap) {
    if (this.data.busy) return;
    const merge = event.currentTarget.dataset.choice === 'merge';
    wx.showModal({
      title: merge ? '保留本机修改？' : '重新读取档案？',
      content: merge ? '本机改过的字段将覆盖云端对应字段，其他字段沿用云端。' : '将放弃未保存的修改。',
      confirmText: '确认',
      success: result => {
        if (result.confirm) void this.restore(merge);
      },
    });
  },

  async restore(merge: boolean) {
    const { me, form, goal, busy } = this.data;
    if (busy || !activeStudent(me)) return;
    clearTimeout(this.debounce);
    this.setData({ busy: true });
    try {
      const latest = await getMe();
      if (!activeStudent(me)) return;
      const next = profileForm(latest.profile);
      if (merge) {
        const original = profileForm(me.profile);
        for (const key of Object.keys(form) as Array<keyof typeof form>) {
          if (form[key] !== original[key]) next[key] = form[key];
        }
      }
      this.dirty = merge;
      this.setData({
        me: latest,
        form: next,
        genderIndex: Math.max(0, GENDER_OPTIONS.indexOf(next.gender)),
        levelIndex: Math.max(0, TRAINING_LEVELS.indexOf(next.trainingLevel)),
        goal: merge && goal !== me.weeklyGoal ? goal : latest.weeklyGoal,
        conflict: false, saveError: '', saveStatus: '',
      });
      if (merge) await this.flush();
    } catch (error) {
      this.setData({ saveError: errorText(error) });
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
      if (this.dirty) {
        const saved = await this.flush();
        if (!saved) {
          const force = await new Promise<boolean>((resolve) =>
            wx.showModal({
              title: '退出登录？',
              content: '本机档案修改尚未同步，是否放弃修改并退出登录？',
              confirmText: '放弃并退出',
              success: (res) => resolve(res.confirm),
            }),
          );
          if (!force) return;
        }
      }
      await logout().catch(() => undefined);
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
