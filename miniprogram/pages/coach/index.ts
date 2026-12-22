import { getApiBaseUrl } from '../../utils/config';
import { errorText, formatLocalDate, notify, shiftDay } from '../../utils/format';
import { createInitialSetLogs, formatPrescriptionTags, startedExerciseRows } from '../../utils/strength-calc';
import type {
  BindCode, DayState, ExerciseItem, MobileCoachRosterResponse, ReadinessRow, SetLogEntry, WorkoutProgress,
} from '../../utils/types';

type Learner = MobileCoachRosterResponse['students'][number] & { injuryText?: string };
type Roster = Omit<MobileCoachRosterResponse, 'students'> & { students: Learner[] };

type Field = 'weight' | 'reps';
type Position = { exercise: number; set: number; field: Field };
const key = (): string => 'studio.coach:' + getApiBaseUrl();
const token = (): string => wx.getStorageSync<string>(key()) || '';

function request<T>(path: string, data?: object): Promise<T> {
  const session = token();
  return new Promise((resolve, reject) => {
    let retryAvailable = !data;
    const send = () => {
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
          if ([502, 503, 504].includes(statusCode) && retryAvailable) {
            retryAvailable = false;
            setTimeout(send, 800);
            return;
          }
          if (statusCode === 401) wx.removeStorageSync(key());
          if (statusCode !== 200 || !result || typeof result !== 'object') {
            return reject(new Error((result as { error?: string })?.error || '教练服务暂不可用'));
          }
          resolve(result);
        },
        fail(error) {
          if (retryAvailable) {
            retryAvailable = false;
            setTimeout(send, 800);
            return;
          }
          reject(new Error('连接失败，请检查网络或 VPN 设置' + (error.errno ? '（' + error.errno + '）' : '')));
        },
      });
    };
    send();
  });
}

function confirmAction(content: string): Promise<boolean> {
  return new Promise(resolve => wx.showModal({
    title: '确认操作', content, confirmText: '确定', success: result => resolve(result.confirm),
  }));
}

function shiftOptionsFor(dir: 1 | -1) {
  const word = dir < 0 ? '回退' : '顺延';
  const step = dir < 0 ? '前移' : '后移';
  return {
    activeOptions: [`移动当天，遇占用依次${step}`, `保留当天，仅${word}后续`],
    shiftOptions: [`移动当天，遇占用依次${step}`, `保留当天，仅${word}后续`, '仅当天，遇占用停止', '当天及以后未开始的计划'],
  };
}

function buildWeightTexts(rows: SetLogEntry[][]): string[][] {
  return rows.map(row => row.map(entry => (entry.weight == null ? '' : String(entry.weight))));
}

function describeSetTarget(item: ExerciseItem, setIndex: number): string {
  const target = item.setTargets?.[setIndex] ?? item;
  const load = item.loadUnit === '自重'
    ? '自重'
    : target.load != null
      ? `${target.load}${item.loadUnit || 'kg'}`
      : '';
  const rpe = target.targetRpe != null ? `RPE ${target.targetRpe}` : '';
  const warmup = item.setTargets?.[setIndex]?.warmup ? '热身' : '';
  return [warmup, load, `${target.qty}${item.unit}`, rpe].filter(Boolean).join(' · ');
}

function readinessLevel(row?: ReadinessRow | null): '' | 'good' | 'normal' | 'tired' {
  if (!row) return '';
  if (row.score >= 4.5) return 'good';
  if (row.score <= 2.8 || Math.min(row.sleep, row.fatigue, row.soreness) <= 2) return 'tired';
  return 'normal';
}

Page({
  data: {
    identifier: '',
    password: '',
    busy: false,
    error: '',
    pollError: '',
    day: '',
    gyms: [] as string[],
    roster: null as Roster | null,
    learner: null as Learner | null,
    state: null as DayState | null,
    rows: [] as SetLogEntry[][],
    weightTexts: [] as string[][],
    setTargetsText: [] as string[][],
    itemTags: [] as string[],
    prevLabels: [] as string[],
    startedRows: [] as boolean[],
    injurySummary: '',
    injuryNotes: '',
    readyLevel: '' as '' | 'good' | 'normal' | 'tired',
    readinessText: '',
    painText: '',
    bindCode: '',
    dirty: false,
    shiftDir: 1 as 1 | -1,
    offset: '1',
    shiftMode: 'cascade',
    shiftIndex: 0,
    ...shiftOptionsFor(1),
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
      if (this.data.pollError) this.setData({ pollError: '' });
      if (latest.plan?.id === state.plan?.id && latest.workout?.rev === state.workout?.rev &&
          !latest.feedback && latest.readiness?.updated === state.readiness?.updated) return;
      this.showDay(learner, latest);
    } catch (err) {
      if (this.data.state !== state || this.data.busy) return;
      if (!token()) this.reset();
      // Keep polling alive on transient network errors instead of permanently freezing sync.
      this.setData({ pollError: '自动同步暂中断：' + errorText(err) });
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
      gyms: [], roster: null, learner: null, state: null, rows: [], weightTexts: [],
      setTargetsText: [], itemTags: [], prevLabels: [], startedRows: [],
      injurySummary: '', injuryNotes: '', readyLevel: '', readinessText: '', painText: '', bindCode: '',
      dirty: false, password: '', pollError: '', replacing: -1, matches: [], search: '',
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
    const raw = await request<MobileCoachRosterResponse>('me?day=' + this.data.day);
    const rank = ['训练中', '待训练', '已完成', '未排课'];
    const students: Learner[] = raw.students
      .map(item => ({ ...item, injuryText: (item.injuryTags ?? []).join('、') }))
      .sort((a, b) => rank.indexOf(a.status) - rank.indexOf(b.status));
    const roster: Roster = { ...raw, students };
    this.setData({
      roster, gyms: roster.memberships.map(member => member.gym.name),
      learner: null, state: null, rows: [], weightTexts: [], dirty: false, pollError: '', bindCode: '', replacing: -1,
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

  shiftDate(event: WechatMiniprogram.Tap<{ delta: number }>) {
    const nextDay = shiftDay(this.data.day, Number(event.currentTarget.dataset.delta));
    void this.run(async () => {
      const previous = this.data.day;
      this.setData({ day: nextDay });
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
    const items = state.plan?.items ?? [];
    const loadOptions = {
      bodyWeightKg: state.studentBodyWeightKg,
      latestE1rms: state.latestE1rms,
    };
    const rows = createInitialSetLogs(
      items,
      state.feedback?.setLogs ?? state.workout?.setLogs,
      state.feedback?.sets,
      loadOptions,
    );
    const startedRows = startedExerciseRows(items, rows, loadOptions);
    const pain = state.feedback?.painFlags;
    const painText = pain
      ? `${pain.areas.join('、')} · ${pain.level}/10${pain.note ? ' · ' + pain.note : ''}`
      : '';
    const prevMap = state.previousPerformances ?? {};
    const readiness = state.readiness ?? null;
    this.setData({
      startedRows,
      started: startedRows.some(Boolean),
      singleCheck: rows.reduce((n, row) => n + row.filter(entry => entry.done).length, 0) === 1,
      learner,
      state,
      rows,
      weightTexts: buildWeightTexts(rows),
      setTargetsText: items.map(item => Array.from({ length: item.sets }, (_, idx) => describeSetTarget(item, idx))),
      itemTags: items.map(item => formatPrescriptionTags(item).join(' · ')),
      prevLabels: items.map(item => (prevMap[item.name] ? `上次 ${prevMap[item.name].day.slice(5)}：${prevMap[item.name].summary}` : '')),
      injurySummary: (state.studentProfile?.injuryTags ?? []).join('、'),
      injuryNotes: state.studentProfile?.injuryNotes ?? '',
      readyLevel: readinessLevel(readiness),
      readinessText: readiness ? `${readiness.score} / 5` : '未记录',
      painText,
      pollError: '',
      dirty: false,
      replacing: -1,
      shiftDir: 1 as 1 | -1,
      shiftMode: 'cascade',
      shiftIndex: 0,
      ...shiftOptionsFor(1),
      shiftOpen: false,
    });
  },

  select(event: WechatMiniprogram.Tap<{ index: number }>) {
    const learner = this.data.roster?.students[event.currentTarget.dataset.index];
    if (learner) {
      this.setData({ bindCode: '' });
      void this.run(() => this.loadDay(learner));
    }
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
    const state = this.data.state!;
    const workout = await request<WorkoutProgress>('workout', { ...this.payload(), setLogs: this.data.rows });
    const loadOptions = {
      bodyWeightKg: state.studentBodyWeightKg,
      latestE1rms: state.latestE1rms,
    };
    const startedRows = startedExerciseRows(state.plan!.items, workout.setLogs, loadOptions);
    this.setData({
      state: { ...state, workout },
      rows: workout.setLogs,
      weightTexts: buildWeightTexts(workout.setLogs),
      dirty: false,
      startedRows,
      started: startedRows.some(Boolean),
      singleCheck: workout.setLogs.reduce((n, row) => n + row.filter(entry => entry.done).length, 0) === 1,
      shiftMode: 'cascade',
      shiftIndex: 0,
    });
  },

  async trySaveOrDiscard(): Promise<boolean> {
    if (!this.data.dirty) return true;
    try {
      await this.save();
      return true;
    } catch (err) {
      return confirmAction('同步失败（' + errorText(err) + '）。放弃未同步修改并继续？');
    }
  },

  sync() {
    void this.run(async () => {
      await this.save();
      notify('已同步');
    });
  },

  back() {
    void this.run(async () => {
      if (!await this.trySaveOrDiscard()) return;
      await this.loadRoster();
    });
  },

  quickReady(event: WechatMiniprogram.Tap<{ level: 'good' | 'normal' | 'tired' }>) {
    const { learner, day, state } = this.data;
    const level = event.currentTarget.dataset.level;
    if (!learner || !state) return;
    void this.run(async () => {
      const row = await request<ReadinessRow & { lowAlert: boolean }>('readiness', {
        student: learner.id,
        day,
        level,
      });
      this.setData({
        state: { ...state, readiness: row },
        readyLevel: level,
        readinessText: `${row.score} / 5`,
      });
      notify('已代记课前状态');
    });
  },

  issueBindCode() {
    const { learner } = this.data;
    if (!learner) return;
    void this.run(async () => {
      const res = await request<BindCode>('bind-code', { student: learner.id });
      this.setData({ bindCode: res.code });
      notify('绑定码已生成');
    });
  },

  copyBindCode() {
    if (!this.data.bindCode) return;
    wx.setClipboardData?.({
      data: this.data.bindCode,
      success: () => notify('已复制 6 位绑定码'),
    });
  },

  change(position: Position, patch: Partial<SetLogEntry>, rawWeight?: string) {
    if (this.data.busy || this.data.state?.feedback) return;
    const ex = Number(position.exercise);
    const set = Number(position.set);
    const rows = this.data.rows.map((row, i) => i !== ex ? row :
      row.map((entry, j) => j === set ? { ...entry, ...patch } : entry));
    const weightTexts = this.data.weightTexts.map((row, i) => i !== ex ? row :
      row.map((text, j) => {
        if (j !== set) return text;
        if (rawWeight !== undefined) return rawWeight;
        if ('weight' in patch) return patch.weight == null ? '' : String(patch.weight);
        return text;
      }));
    this.setData({ rows, weightTexts, dirty: true });
  },

  input(event: WechatMiniprogram.Input<Position>) {
    const position = event.currentTarget.dataset;
    const { field, exercise, set } = position;
    const raw = event.detail.value;
    const entry = this.data.rows[exercise][set];
    const valid = field === 'weight'
      ? /^\d*(\.\d{0,2})?$/.test(raw) && Number(raw || 0) <= 2000
      : /^\d*$/.test(raw) && Number(raw || 0) <= 3600;
    if (!valid) {
      return field === 'weight'
        ? this.data.weightTexts[exercise][set]
        : String(entry.reps ?? '');
    }
    const parsed = raw === '' || raw === '.' ? null : Number(raw);
    this.change(position, { [field]: parsed }, field === 'weight' ? raw : undefined);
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
      const prevDir = this.data.shiftDir;
      const setLogs = this.data.rows.map(row => row.map(entry => ({ ...entry, done: false })));
      const workout = await request<WorkoutProgress>('workout', { ...this.payload(), setLogs });
      this.showDay(this.data.learner!, { ...this.data.state!, workout });
      this.setData({ shiftOpen: true, shiftDir: prevDir, ...shiftOptionsFor(prevDir) });
      notify('已撤销勾选');
    });
  },

  toggleShift() {
    this.setData({ shiftOpen: !this.data.shiftOpen });
  },

  direction(event: WechatMiniprogram.Tap<{ dir: number }>) {
    const shiftDir: 1 | -1 = Number(event.currentTarget.dataset.dir) < 0 ? -1 : 1;
    this.setData({ shiftDir, ...shiftOptionsFor(shiftDir) });
  },

  scope(event: WechatMiniprogram.Input) {
    const mode = ['cascade', 'later', 'one', 'all'][Number(event.detail.value)];
    if (mode) this.setData({ shiftMode: mode, shiftIndex: Number(event.detail.value) });
  },

  postpone() {
    void this.run(async () => {
      const { learner, state, day, dirty, shiftMode, offset, shiftDir } = this.data;
      if (!learner || !state) return;
      const days = Number(offset);
      if (!Number.isInteger(days) || days < 1 || days > 365) {
        throw new Error('请输入 1–365 之间的整数天数');
      }
      const afterOnly = Boolean(!state.plan || state.feedback || shiftMode === 'later');
      if (dirty && !afterOnly) throw new Error('请先点击底部「同步修改」，再移动当天计划');
      const word = shiftDir < 0 ? '回退' : '顺延';
      const payload = {
        student: learner.id, day, plan: state.plan?.id, afterOnly,
        cascade: !afterOnly && shiftMode === 'cascade', following: afterOnly || shiftMode === 'all',
        offset: shiftDir < 0 ? -days : days,
      };
      const preview = await request<{
        version: string;
        moves: Array<{ from: string; to: string; hasProgress?: boolean }>;
      }>('reschedule', payload);
      const { moves } = preview;
      const action = afterOnly ? `保留当天，仅${word}后续 ` : `${word} `;
      const progress = moves.filter(move => move.hasProgress).map(move => move.from);
      const warning = progress.length ? '已记录组次将随计划移动：' + progress.join('、') + '。\n' : '';
      const dates = moves.slice(0, 5).map(move => move.from + ' → ' + move.to).join('\n');
      const tail = moves.length > 5 ? '\n… 最后一天移至 ' + moves[moves.length - 1].to : '';
      if (!await confirmAction(action + moves.length + ' 个训练日。\n' + warning + dates + tail)) return;
      await request('reschedule', { ...payload, version: preview.version });
      if (afterOnly && !moves.some(move => move.to === day)) this.setData({ shiftOpen: false });
      else if (afterOnly) await this.loadDay(learner);
      else await this.loadRoster();
      notify(`已${word} ` + preview.moves.length + ' 个训练日');
    });
  },

  student() {
    void this.run(async () => {
      if (!await this.trySaveOrDiscard()) return;
      wx.reLaunch({ url: '/pages/today/index' });
    });
  },

  logout() {
    void this.run(async () => {
      if (!await this.trySaveOrDiscard()) return;
      try {
        await request('logout', {});
      } finally {
        wx.removeStorageSync(key());
        this.reset();
      }
    });
  },
});
