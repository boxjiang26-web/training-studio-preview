import {
  appearanceModes, appearanceAccents, appearanceSummary,
  applyPageChrome, getAppearancePref, watchPageAppearance, themeClassFor, setAppearancePref, resolveEffectiveTheme,
} from '../../utils/theme';
import type { AppearancePref, AccentKey, ThemeMode } from '../../utils/theme';
import {
  activeStudent, RevisionConflict, bindCode, getMe, logout, saveProfile, switchGym,
} from '../../utils/api';
import type { Me } from '../../utils/api';
import { errorText, GENDER_OPTIONS, notify, TRAINING_LEVELS } from '../../utils/format';
import { requireMembership } from '../../utils/navigation';
import type { StudioApp } from '../../utils/navigation';
import type { StudentProfile } from '../../utils/types';

function profileForm(profile: StudentProfile | null) {
  return {
    gender: profile?.gender ?? '',
    trainingLevel: profile?.trainingLevel ?? '',
    birthYear: String(profile?.birthYear ?? ''),
    weightKg: String(profile?.weightKg ?? ''),
    heightCm: String(profile?.heightCm ?? ''),
    injuryTags: profile?.injuryTags.join('、') ?? '',
    injuryNotes: profile?.injuryNotes ?? '',
  };
}

Page({
  data: {
    themeClass: themeClassFor(getAppearancePref()),
    appearance: getAppearancePref(),
    darkMode: resolveEffectiveTheme() === 'dark',
    modes: appearanceModes,
    accents: appearanceAccents,
    appearanceOpen: false,
    appearanceLabel: appearanceSummary(getAppearancePref()),
    me: null as Me | null,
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
    bindingOpen: false,
    profileOpen: false,
    profileDirty: false,
    profileSaving: false,
    code: '',
    error: '',
    busy: false,
    saveStatus: '',
    saveError: '',
    conflict: false,
  },
  debounce: 0,
  version: 0,
  pendingBinding: null as Me['activeMembership'] | null,
  writing: null as Promise<boolean> | null,

  stopAppearance: null as (() => void) | null,

  toggleAppearance() {
    this.setData({ appearanceOpen: !this.data.appearanceOpen });
  },

  chooseMode(event: WechatMiniprogram.Tap<{ mode: ThemeMode }>) {
    const { mode } = event.currentTarget.dataset;
    setAppearancePref({ mode });
  },

  chooseAccent(event: WechatMiniprogram.Tap<{ accent: AccentKey }>) {
    const { accent } = event.currentTarget.dataset;
    setAppearancePref({ accent });
  },

  onShow() {
    this.stopAppearance?.();
    const refreshAppearance = (pref: AppearancePref): void => {
      this.setData({
        themeClass: themeClassFor(pref),
        appearance: pref,
        appearanceLabel: appearanceSummary(pref),
        darkMode: resolveEffectiveTheme(pref) === 'dark',
      });
      applyPageChrome(pref, { isTabPage: true });
    };
    this.stopAppearance = watchPageAppearance(this, refreshAppearance);
    if (!this.stopAppearance && typeof getCurrentPages === 'function') return;
    if (!requireMembership() || this.data.busy) return;
    if (activeStudent(this.data.me) && this.data.profileDirty) {
      if (!this.data.saveError) void this.flush();
      return;
    }
    void this.refresh();
  },

  onHide() {
    this.stopAppearance?.();
    this.stopAppearance = null;
    if (this.data.profileDirty && !this.data.saveError) void this.flush();
  },

  onUnload() {
    this.stopAppearance?.();
    this.stopAppearance = null;
    clearTimeout(this.debounce);
  },

  toggleProfile() {
    const { busy, profileDirty, profileSaving, conflict, saveError, profileOpen } = this.data;
    if (busy || profileDirty || profileSaving || conflict || saveError) return;
    this.setData({ profileOpen: !profileOpen });
  },

  toggleBinding() {
    if (!this.data.busy) this.setData({ bindingOpen: !this.data.bindingOpen });
  },

  async refresh(): Promise<boolean> {
    if (this.data.busy || this.data.profileDirty || this.writing) return false;
    this.setData({ busy: true });
    try {
      return await this.readProfile();
    } finally {
      this.setData({ busy: false });
    }
  },

  async readProfile(): Promise<boolean> {
    try {
      const me = await getMe();
      const target = this.pendingBinding;
      if (!activeStudent(me) || (target && (me.activeMembership.gymId !== target.gymId ||
          me.activeMembership.studentId !== target.studentId))) {
        throw new Error('场馆身份已变化，请重新加载');
      }
      this.setData({
        me,
        goal: me.weeklyGoal,
        genderIndex: Math.max(0, GENDER_OPTIONS.indexOf(me.profile?.gender || '')),
        levelIndex: Math.max(0, TRAINING_LEVELS.indexOf(me.profile?.trainingLevel || '')),
        form: profileForm(me.profile),
        error: '', saveStatus: '', saveError: '', conflict: false,
        profileDirty: false, profileSaving: false,
        ...(target ? { code: '', bindingOpen: false } : {}),
      });
      this.pendingBinding = null;
      return true;
    } catch (error) {
      this.setData({ error: errorText(error) });
      return false;
    }
  },

  editCode(event: WechatMiniprogram.Input) {
    if (!this.data.busy) this.setData({ code: event.detail.value });
  },

  async changeGym(event: WechatMiniprogram.Tap<{ gym?: number }>) {
    const { gym } = event.currentTarget.dataset;
    if (this.data.busy || this.pendingBinding) return;
    this.setData({ busy: true, bindingOpen: !gym || this.data.bindingOpen });
    try {
      if (!await this.flush()) return notify('请先处理未保存的档案');
      if (gym) {
        await switchGym(gym);
      } else {
        const result = await bindCode(this.data.code);
        this.pendingBinding = result.activeMembership;
      }
      getApp<StudioApp>().completion = null;
      if (!await this.readProfile()) notify(this.data.error);
    } catch (error) {
      notify(errorText(error));
    } finally {
      this.setData({ busy: false });
    }
  },

  chooseGoal(event: WechatMiniprogram.Tap<{ goal: number }>) {
    if (this.data.busy || !activeStudent(this.data.me)) return;
    wx.vibrateShort?.({ type: 'light' });
    this.setData({ goal: event.currentTarget.dataset.goal });
    this.queueSave();
  },

  edit(event: WechatMiniprogram.Input<{ key: keyof ReturnType<typeof profileForm> }>) {
    if (this.data.busy || !activeStudent(this.data.me)) return;
    const key = event.currentTarget.dataset.key;
    let value = event.detail.value;
    if (key === 'weightKg' && !/^\d*(\.\d?)?$/.test(value)) return this.data.form.weightKg;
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
    this.setData({ profileDirty: true, profileOpen: true });
    clearTimeout(this.debounce);
    if (this.data.conflict) return;
    this.setData({ saveStatus: '等待自动保存…', saveError: '' });
    this.debounce = setTimeout(() => void this.flush(), 650);
  },

  async flush(): Promise<boolean> {
    clearTimeout(this.debounce);
    if (this.writing) return this.writing;
    if (!this.data.profileDirty) return true;
    this.setData({ profileSaving: true, profileOpen: true });
    this.writing = this.writeChanges();
    try {
      return await this.writing;
    } finally {
      this.writing = null;
      this.setData({ profileSaving: false });
    }
  },

  async writeChanges(): Promise<boolean> {
    while (this.data.profileDirty) {
      const { me, goal, form, conflict } = this.data;
      if (conflict || !activeStudent(me)) return false;
      if (form.weightKg && (!/^\d+(\.\d)?$/.test(form.weightKg) ||
          Number(form.weightKg) < 20 || Number(form.weightKg) > 300)) {
        this.setData({ saveStatus: '', saveError: '体重须为 20–300 kg，最多 1 位小数' });
        return false;
      }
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
        if (!activeStudent(me) || !this.data.profileDirty) return false;
        const profileDirty = version !== this.version;
        this.setData({
          profileDirty,
          me: { ...me, profileRev: result.profileRev, profile: result.profile, weeklyGoal: result.weeklyGoal },
          saveStatus: profileDirty ? '正在保存…' : '已自动保存',
        });
      } catch (error) {
        if (!activeStudent(me) || !this.data.profileDirty) return false;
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
    if (busy || this.writing || !activeStudent(me)) return;
    clearTimeout(this.debounce);
    this.setData({ busy: true, profileOpen: true });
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
      this.setData({
        profileDirty: merge,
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

  library() {
    wx.navigateTo({ url: '/pages/exercise-detail/index' });
  },

  openCoach() {
    const app = getApp<StudioApp>();
    if (app) app.preferStudent = false;
    wx.reLaunch({ url: '/pages/coach/index' });
  },

  async signOut() {
    if (this.data.busy) return;
    this.setData({ busy: true });
    try {
      if (this.data.profileDirty) {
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
