import { getApiBaseUrl } from '../../utils/config';
import { errorText, formatLocalDate, notify } from '../../utils/format';
import { createInitialSetLogs, startedExerciseRows } from '../../utils/strength-calc';
import type { CoachIdentity, DayState, SetLogEntry, WorkoutProgress } from '../../utils/types';

interface Learner {
  id: number;
  name: string;
  status: string;
}

interface Roster extends Pick<CoachIdentity, 'activeGym' | 'memberships'> {
  moves: string[];
  students: Learner[];
}

type Field = 'weight' | 'reps';
type Position = { exercise: number; set: number; field: Field };
const key = (): string => 'studio.coach:' + getApiBaseUrl();
const token = (): string => wx.getStorageSync<string>(key()) || '';

function request<T>(path: string, data?: object): Promise<T> {
  const session = token();
  return new Promise((resolve, reject) => {
    wx.request<T>({
      url: getApiBaseUrl() + '/api/mp/coach/' + path,
      method: data ? 'POST' : 'GET',
      header: {
        'Content-Type': 'application/json',
        ...(session ? { Authorization: 'Bearer ' + session } : {}),
      },
      data,
      timeout: 60000,
      success({ statusCode, data: result }) {
        if (token() !== session) return reject(new Error('教练账号已切换'));
        if (statusCode === 401) wx.removeStorageSync(key());
        if (statusCode !== 200 || !result || typeof result !== 'object') {
          return reject(new Error((result as { error?: string })?.error || '教练服务暂不可用'));
        }
        resolve(result);
      },
      fail(error) {
        reject(new Error('连接失败，请检查网络或 VPN 设置' + (error.errno ? '（' + error.errno + '）' : '')));
      },
    });
  });
}

function confirmAction(content: string): Promise<boolean> {
  return new Promise(resolve => wx.showModal({
    title: '确认操作', content, confirmText: '确定', success: result => resolve(result.confirm),
  }));
}

Page({
  data: {
    identifier: '',
    password: '',
    busy: false,
    error: '',
    day: '',
    gyms: [] as string[],
    roster: null as Roster | null,
    learner: null as Learner | null,
    state: null as DayState | null,
    rows: [] as SetLogEntry[][],
    dirty: false,
    offset: '1',
    shiftMode: 'cascade',
    shiftIndex: 0,
    activeOptions: ['移动当天，遇占用依次后移', '保留当天，仅顺延后续'],
    shiftOptions: ['移动当天，遇占用依次后移', '保留当天，仅顺延后续', '仅当天，遇占用停止', '当天及以后未开始的计划'],
    shiftOpen: false,
    started: false,
    singleCheck: false,
    search: '',
    matches: [] as string[],
    replacing: -1,
  },

  polling: 0,

  onShow() {
    clearInterval(this.polling);
    this.polling = setInterval(() => void this.refreshProgress(), 10000);
  },

  onHide() {
    clearInterval(this.polling);
  },

  onUnload() {
    clearInterval(this.polling);
  },

  async refreshProgress() {
    const { learner, day, state, busy, dirty, replacing, error } = this.data;
    if (!learner || !state || busy || dirty || replacing >= 0 || error || state.feedback) return;
    try {
      const latest = await request<DayState>('day?student=' + learner.id + '&day=' + day);
      if (this.data.state !== state || this.data.learner !== learner || this.data.day !== day ||
          this.data.busy || this.data.dirty || this.data.replacing >= 0) return;
      if (latest.plan?.id === state.plan?.id && latest.workout?.rev === state.workout?.rev &&
          !latest.feedback) return;
      this.showDay(learner, latest);
    } catch (error) {
      if (this.data.state !== state || this.data.busy) return;
      if (!token()) this.reset();
      this.setData({ error: errorText(error) });
    }
  },

  onLoad() {
    this.setData({ day: formatLocalDate() });
    if (token()) void this.run(() => this.loadRoster());
  },

  async run(action: () => Promise<void>) {
    if (this.data.busy) return;
    this.setData({ busy: true, error: '' });
    try {
      await action();
    } catch (error) {
      if (!token()) this.reset();
      this.setData({ error: errorText(error) });
      wx.pageScrollTo?.({ scrollTop: 0, duration: 150 });
    } finally {
      this.setData({ busy: false });
    }
  },

  reset() {
    this.setData({
      gyms: [], roster: null, learner: null, state: null, rows: [], dirty: false, password: '',
      replacing: -1, matches: [], search: '',
    });
  },

  field(event: WechatMiniprogram.Input<{ key: 'identifier' | 'password' | 'offset' }>) {
    this.setData({ [event.currentTarget.dataset.key]: event.detail.value });
  },

  login() {
    void this.run(async () => {
      const { identifier, password } = this.data;
      this.setData({ password: '' });
      if (!identifier.trim() || !password) throw new Error('请填写教练账号和密码');
      const result = await request<{ token: string }>('login', { identifier: identifier.trim(), password });
      wx.setStorageSync(key(), result.token);
      await this.loadRoster();
    });
  },

  async loadRoster() {
    const roster = await request<Roster>('me?day=' + this.data.day);
    const rank = ['待训练', '已完成', '未排课'];
    roster.students.sort((a, b) => rank.indexOf(a.status) - rank.indexOf(b.status));
    this.setData({
      roster, gyms: roster.memberships.map(member => member.gym.name),
      learner: null, state: null, rows: [], dirty: false, replacing: -1,
    });
  },

  gym(event: WechatMiniprogram.Input) {
    const member = this.data.roster?.memberships[Number(event.detail.value)];
    if (!member) return;
    void this.run(async () => {
      await request('switch-gym', { gymId: member.gymId });
      this.reset();
      await this.loadRoster();
    });
  },

  date(event: WechatMiniprogram.Input) {
    void this.run(async () => {
      const previous = this.data.day;
      this.setData({ day: event.detail.value });
      try {
        await this.loadRoster();
      } catch (error) {
        this.setData({ day: previous });
        throw error;
      }
    });
  },

  async loadDay(learner: Learner) {
    const state = await request<DayState>('day?student=' + learner.id + '&day=' + this.data.day);
    this.showDay(learner, state);
  },

  showDay(learner: Learner, state: DayState) {
    const rows = createInitialSetLogs(state.plan?.items ?? [],
      state.feedback?.setLogs ?? state.workout?.setLogs, state.feedback?.sets);
    this.setData({
      started: startedExerciseRows(state.plan?.items ?? [], rows).some(Boolean),
      singleCheck: rows.reduce((n, row) => n + row.filter(entry => entry.done).length, 0) === 1,
      learner, state, rows, dirty: false, replacing: -1, shiftMode: 'cascade', shiftIndex: 0, shiftOpen: false,
    });
  },

  select(event: WechatMiniprogram.Tap<{ index: number }>) {
    const learner = this.data.roster?.students[event.currentTarget.dataset.index];
    if (learner) void this.run(() => this.loadDay(learner));
  },

  reload() {
    void this.run(async () => {
      if (this.data.dirty && !await confirmAction('放弃本机未同步的修改，读取最新记录？')) return;
      if (this.data.learner) await this.loadDay(this.data.learner);
      else if (token()) await this.loadRoster();
    });
  },

  payload() {
    const { learner, state, day } = this.data;
    if (!learner || !state?.plan || state.feedback) throw new Error('当前计划不可编辑');
    return { student: learner.id, day, plan: state.plan.id, rev: state.workout?.rev ?? 0 };
  },

  async save() {
    if (!this.data.dirty) return;
    const workout = await request<WorkoutProgress>('workout', { ...this.payload(), setLogs: this.data.rows });
    const started = startedExerciseRows(this.data.state!.plan!.items, workout.setLogs).some(Boolean);
    this.setData({
      state: { ...this.data.state!, workout }, rows: workout.setLogs, dirty: false, started,
      singleCheck: workout.setLogs.reduce((n, row) => n + row.filter(entry => entry.done).length, 0) === 1,
      shiftMode: 'cascade', shiftIndex: 0,
    });
  },

  sync() {
    void this.run(async () => {
      await this.save();
      notify('已同步');
    });
  },

  back() {
    void this.run(async () => {
      await this.save();
      await this.loadRoster();
    });
  },

  change(position: Position, patch: Partial<SetLogEntry>) {
    if (this.data.busy || this.data.state?.feedback) return;
    const rows = this.data.rows.map((row, i) => i !== Number(position.exercise) ? row :
      row.map((entry, j) => j === Number(position.set) ? { ...entry, ...patch } : entry));
    this.setData({ rows, dirty: true });
  },

  input(event: WechatMiniprogram.Input<Position>) {
    const position = event.currentTarget.dataset;
    const { field, exercise, set } = position;
    const raw = event.detail.value;
    const entry = this.data.rows[exercise][set];
    const valid = field === 'weight' ? /^\d*(\.\d?)?$/.test(raw) && Number(raw) <= 2000
      : /^\d*$/.test(raw) && Number(raw) <= 3600;
    if (!valid || raw === '.') return String(entry[field] ?? '');
    this.change(position, { [field]: raw ? Number(raw) : null });
    return raw;
  },

  step(event: WechatMiniprogram.Tap<Position & { delta: number }>) {
    const pos = event.currentTarget.dataset;
    const value = this.data.rows[pos.exercise][pos.set].weight ?? 0;
    const weight = Math.min(2000, Math.max(0, value + Number(pos.delta)));
    this.change(pos, { weight: Number(weight.toFixed(1)) });
  },

  toggle(event: WechatMiniprogram.Tap<Position>) {
    const pos = event.currentTarget.dataset;
    this.change(pos, { done: !this.data.rows[pos.exercise][pos.set].done });
    void this.run(() => this.save());
  },

  finish() {
    void this.run(async () => {
      if (!await confirmAction('确认结束本次训练？提交后不能再改组次。')) return;
      await this.save();
      await request('feedback', { ...this.payload(), setLogs: this.data.rows });
      await this.loadDay(this.data.learner!);
    });
  },

  choose(event: WechatMiniprogram.Tap<{ index: number }>) {
    const index = event.currentTarget.dataset.index;
    this.setData({ replacing: this.data.replacing === index ? -1 : index, search: '',
      matches: this.data.roster!.moves.slice(0, 8) });
  },

  find(event: WechatMiniprogram.Input) {
    const search = event.detail.value.trim();
    this.setData({ search, matches: this.data.roster!.moves.filter(name => name.includes(search)).slice(0, 12) });
  },

  replace(event: WechatMiniprogram.Tap<{ name: string }>) {
    const { name } = event.currentTarget.dataset;
    const index = this.data.replacing;
    void this.run(async () => {
      if (!await confirmAction('改为「' + name + '」并保留组次、负荷等处方，立即发布？')) return;
      await this.save();
      await request('replace-exercise', { ...this.payload(), index, name });
      await this.loadDay(this.data.learner!);
    });
  },

  undoCheck() {
    void this.run(async () => {
      if (!this.data.singleCheck || this.data.dirty || this.data.state?.feedback) return;
      if (!await confirmAction('撤销当天唯一的完成勾选？已填写的重量、次数和计划均保留。')) return;
      const setLogs = this.data.rows.map(row => row.map(entry => ({ ...entry, done: false })));
      const workout = await request<WorkoutProgress>('workout', { ...this.payload(), setLogs });
      this.showDay(this.data.learner!, { ...this.data.state!, workout });
      this.setData({ shiftOpen: true });
      notify('已撤销勾选');
    });
  },

  toggleShift() {
    this.setData({ shiftOpen: !this.data.shiftOpen });
  },

  scope(event: WechatMiniprogram.Input) {
    const mode = ['cascade', 'later', 'one', 'all'][Number(event.detail.value)];
    if (mode) this.setData({ shiftMode: mode, shiftIndex: Number(event.detail.value) });
  },

  postpone() {
    void this.run(async () => {
      const { learner, state, day, dirty, shiftMode, offset } = this.data;
      if (!learner || !state) return;
      const afterOnly = Boolean(!state.plan || state.feedback || shiftMode === 'later');
      if (dirty && !afterOnly) throw new Error('请先点击底部「同步修改」，再移动当天计划');
      const payload = {
        student: learner.id, day, plan: state.plan?.id, afterOnly,
        cascade: !afterOnly && shiftMode === 'cascade', following: afterOnly || shiftMode === 'all',
        offset: Number(offset),
      };
      const preview = await request<{
        version: string;
        moves: Array<{ from: string; to: string; hasProgress?: boolean }>;
      }>('reschedule', payload);
      const { moves } = preview;
      const action = afterOnly ? '保留当天，仅顺延后续 ' : '顺延 ';
      const progress = moves.filter(move => move.hasProgress).map(move => move.from);
      const warning = progress.length ? '已记录组次将随计划移动：' + progress.join('、') + '。\n' : '';
      const dates = moves.slice(0, 5).map(move => move.from + ' → ' + move.to).join('\n');
      const tail = moves.length > 5 ? '\n… 最后一天移至 ' + moves[moves.length - 1].to : '';
      if (!await confirmAction(action + moves.length + ' 个训练日。\n' + warning + dates + tail)) return;
      await request('reschedule', { ...payload, version: preview.version });
      if (afterOnly) this.setData({ shiftOpen: false });
      else await this.loadRoster();
      notify('已顺延 ' + preview.moves.length + ' 个训练日');
    });
  },

  student() {
    void this.run(async () => {
      await this.save();
      wx.reLaunch({ url: '/pages/today/index' });
    });
  },

  logout() {
    void this.run(async () => {
      await this.save();
      await request('logout', {});
      wx.removeStorageSync(key());
      this.reset();
    });
  },
});
