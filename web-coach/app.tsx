import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Roster } from './roster';
import { CycleDesk } from './cycles';
import { AssessmentPanel } from './assessment-panel';
import { CoachDesk } from './coach-desk';
import { CoachOverview, type CoachOverviewHandle, type SelectStudentOptions } from './components/coach-overview';
import { StudentAnalyticsPanel } from './components/student-analytics-panel';
import { Library } from './library';
import { Calendar } from './calendar';

import type { AnalyticsResponse, AuthResponses, GymStaff, MeResponse, Student } from '../shared/types';
import { api } from './api';
import { AdminPanel, switchGym } from './components/admin-panel';
import { GymPanel } from './components/gym-panel';
import { beforeIdentityChange, DayEditor } from './components/day-editor';
import { TrainingReportModal } from './components/training-report-modal';
import { Brand, CodeButton, Modal, PasswordForm, Segments, StaffOptions } from './components/controls';
import { IconArrowRight, IconCalendar, IconChevronDown, IconRefresh, IconUsers } from './components/icons';

const GOAL_TAG_CHOICES = ['减脂', '增肌', '力量', '体态', '体能', '康复'] as const;

function matchesCoach(student: Student, coachId: number): boolean {
  if (!coachId) return true;
  return student.coachUserId === coachId ||
    (student.substituteCoaches ?? []).some((coach) => coach.id === coachId);
}

const ACCENTS = [
  ['emerald', '翠绿'],
  ['cyan', '青蓝'],
  ['indigo', '靛紫'],
  ['amber', '琥珀橙'],
  ['coral', '活力玫红'],
] as const;

type Accent = typeof ACCENTS[number][0];
type ThemeMode = 'system' | 'light' | 'dark';

function ThemeSwitch() {
  const root = document.documentElement;
  const [mode, setMode] = useState<ThemeMode>(
    root.dataset.mode === 'light' || root.dataset.mode === 'dark' ? root.dataset.mode : 'system',
  );
  const [accent, setAccent] = useState<Accent>(
    ACCENTS.find(([key]) => key === root.dataset.accent)?.[0] ?? 'emerald',
  );
  const [failed, setFailed] = useState(false);

  function applyTheme(nextMode: ThemeMode, nextAccent: Accent): void {
    setMode(nextMode);
    setAccent(nextAccent);
    root.dataset.mode = nextMode;
    root.dataset.accent = nextAccent;
    root.dispatchEvent(new Event('studio-theme'));
    try {
      localStorage.setItem('studio_theme', nextMode);
      localStorage.setItem('studio_accent', nextAccent);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }

  return (
    <div className="theme-switch-wrap">
      <Segments<ThemeMode>
        label="主题"
        value={mode}
        onChange={value => applyTheme(value, accent)}
        options={[
          ['system', '跟随系统'],
          ['light', '浅色'],
          ['dark', '深色'],
        ]}
      />
      <div className="accent-switch" role="group" aria-label="强调色">
        {ACCENTS.map(([key, label]) => (
          <button
            type="button"
            key={key}
            data-swatch={key}
            aria-label={label}
            title={label}
            aria-pressed={accent === key}
            onClick={() => applyTheme(mode, key)}
          />
        ))}
      </div>
      {failed && <small>仅本次生效</small>}
    </div>
  );
}

function formatLocalDate(date = new Date()): string {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}

function App() {
  const [me, setMe] = useState<MeResponse | null | undefined>(undefined);
  const [platformUser, setPlatformUser] = useState<string>('');
  const [identifier, setIdentifier] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [noticeMsg, setNoticeMsg] = useState('');
  const [newStudentName, setNewStudentName] = useState('');
  const [panel, setPanel] = useState<'platform' | 'gym' | 'password' | null>(null);
  const [staff, setStaff] = useState<GymStaff[]>([]);
  const [gymCoaches, setGymCoaches] = useState<Array<{ id: number; displayName: string; role: string }>>([]);
  const [filter, setFilter] = useState(0);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const accountRoot = useRef<HTMLDivElement>(null);
  const accountTrigger = useRef<HTMLButtonElement>(null);
  const [rosterQuery, setRosterQuery] = useState('');
  const [workspaceMode, setWorkspaceMode] = useState<'overview' | 'focus'>('overview');
  const [strength, setStrength] = useState<{ id: number; values: Record<string, number> }>();
  const today = formatLocalDate();
  const [selectedStudentId, setSelectedStudentId] = useState(0);
  const [view, setView] = useState<'plan' | 'analytics'>('plan');
  const shiftDialog = useRef<HTMLDialogElement>(null);
  const openShift = useRef<(() => void) | null>(null);
  const workspace = useRef<HTMLDivElement>(null);
  const inspectorRef = useRef<HTMLElement>(null);
  const overviewRef = useRef<CoachOverviewHandle>(null);
  const [day, setDay] = useState(formatLocalDate());
  const [calendarVersion, setCalendarVersion] = useState(0);
  const [assessmentVersion, setAssessmentVersion] = useState(0);
  const [cycleOpen, setCycleOpen] = useState(false);
  const [deskOpen, setDeskOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [focusRecorder, setFocusRecorder] = useState<{ student: number; day: string } | null>(null);
  const [dayKey, setDayKey] = useState(0);
  const [libraryOpen, setLibraryOpen] = useState(new URLSearchParams(location.search).has('library'));

  useEffect(() => {
    if (focusRecorder && (focusRecorder.student !== selectedStudentId || focusRecorder.day !== day || view !== 'plan')) {
      setFocusRecorder(null);
    }
  }, [focusRecorder, selectedStudentId, day, view]);

  const accountName = me?.user.displayName || platformUser;
  const accountLabel = me || platformUser ? '账号与设置' : '外观设置';
  const roleLabel = !me || me.isSuperadmin ? '超管' : me.gymRole === 'gym_admin' ? '馆长' : '教练';

  useEffect(() => {
    setAccountOpen(false);
  }, [me?.user.id, me?.activeGym.id, me?.gymRole, platformUser, panel, cycleOpen, deskOpen, reportOpen, libraryOpen]);

  useEffect(() => {
    if (!accountOpen) return;
    function closeOutside(event: Event): void {
      if (event.target instanceof Node && !accountRoot.current?.contains(event.target)) {
        setAccountOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setAccountOpen(false);
      accountTrigger.current?.focus();
    }
    document.addEventListener('pointerdown', closeOutside, true);
    document.addEventListener('click', closeOutside, true);
    document.addEventListener('focusin', closeOutside);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', closeOutside, true);
      document.removeEventListener('click', closeOutside, true);
      document.removeEventListener('focusin', closeOutside);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [accountOpen]);

  function focusWorkspace() {
    workspace.current?.focus({ preventScroll: true });
    workspace.current?.scrollIntoView({ block: 'start' });
  }

  async function refreshProfile(preferStudentId?: number) {
    const profile: MeResponse = await api('me');
    const [team, coachesRes] = await Promise.all([
      profile.isSuperadmin || profile.gymRole === 'gym_admin'
        ? api<{ staff: GymStaff[] }>('gym/staff')
        : Promise.resolve(null),
      api<{ coaches: Array<{ id: number; displayName: string; role: string }> }>('coach/gym-coaches').catch(() => ({
        coaches: [] as Array<{ id: number; displayName: string; role: string }>,
      })),
    ]);
    if (team) setStaff(team.staff);
    setGymCoaches(coachesRes.coaches);
    setMe(profile);
    setCalendarVersion((v) => v + 1);

    const targetId = preferStudentId ?? selectedStudentId;
    if (filter && !profile.students.some((s) => s.id === targetId && matchesCoach(s, filter))) setFilter(0);
    if (targetId && profile.students.some((s) => s.id === targetId)) {
      setSelectedStudentId(targetId);
    } else {
      setSelectedStudentId(profile.students[0]?.id || 0);
    }
  }

  async function enterWorkspace(
    identity: AuthResponses['login'] | Extract<AuthResponses['me'], { authenticated: true }>,
  ) {
    if (identity.isSuperadmin && identity.activeGym?.status !== 'active') {
      setPlatformUser(identity.user.displayName);
      setMe(null);
      return;
    }
    await refreshProfile();
  }

  useEffect(() => {
    (async () => {
      const identity = await api<AuthResponses['me']>('auth/coach/me');
      if (identity.authenticated) {
        await enterWorkspace(identity);
      } else {
        setMe(null);
      }
    })().catch((error: Error) => {
      setMe(null);
      setErrorMsg(error.message);
    });
  }, []);

  async function runAction(fn: () => Promise<void>) {
    try {
      setErrorMsg('');
      await fn();
    } catch (error) {
      setErrorMsg((error as Error).message);
    }
  }

  useEffect(() => {
    if (!selectedStudentId) return;
    let current = true;
    api<AnalyticsResponse>(`coach/student/analytics?student=${selectedStudentId}&range=year&day=${today}`)
      .then((data) => {
        if (current) setStrength({ id: selectedStudentId, values: data.latestE1rms });
      })
      .catch((error: Error) => {
        if (current) setErrorMsg(error.message);
      });
    return () => {
      current = false;
    };
  }, [selectedStudentId, today, calendarVersion]);

  const manager = me?.gymRole === 'gym_admin' || me?.isSuperadmin;
  const roster = useMemo(
    () => me?.students.filter((s) => matchesCoach(s, filter)) ?? [],
    [me, filter],
  );
  const selectedStudent = me?.students.find((s) => s.id === selectedStudentId);
  const selectedStudentName = selectedStudent?.name;
  const focused = workspaceMode === 'focus' && Boolean(selectedStudent);

  function visitStudent(id: number, targetDay: string, options: SelectStudentOptions = { focusInspector: true }) {
    const target = me?.students.find((student) => student.id === id);
    if (!target) {
      setErrorMsg('学员名单已变更，请刷新后重新选择。');
      return;
    }
    setFilter((current) => (matchesCoach(target, current) ? current : 0));
    setRosterQuery('');
    setSelectedStudentId(id);
    setView('plan');
    setDay(targetDay);
    setFocusRecorder(options.focusRecorder ? { student: id, day: targetDay } : null);
    if (!options.focusRecorder && options.focusInspector !== false) {
      requestAnimationFrame(() => {
        if (inspectorRef.current && inspectorRef.current.offsetParent !== null) {
          inspectorRef.current.focus({ preventScroll: true });
        } else {
          focusWorkspace();
        }
      });
    }
  }

  return (
    <>
      <header>
        <Brand gym={me?.activeGym} />
        {me && me.memberships.length > 1 && (
          <select
            aria-label="切换场馆"
            value={me.activeGym.id}
            onChange={(event) => {
              const id = Number(event.target.value);
              setAccountOpen(false);
              runAction(() => switchGym(id));
            }}
          >
            {!me.gymRole && <option value={me.activeGym.id}>{me.activeGym.name}</option>}
            {me.memberships.map((m) => (
              <option key={m.gymId} value={m.gymId}>
                {m.gym.name}
              </option>
            ))}
          </select>
        )}
        <nav aria-label="工作台导航">
          {me?.isSuperadmin && <button onClick={() => setPanel('platform')}>平台管理</button>}
          {manager && <button onClick={() => setPanel('gym')}>场馆管理</button>}
          {me && (
            <>
              <button onClick={() => setDeskOpen(true)}>团队工作台</button>
              <button
                onClick={() => {
                  setView('plan');
                  setLibraryOpen(true);
                }}
              >
                动作库
              </button>
            </>
          )}
        </nav>
        <div className="account-menu" ref={accountRoot}>
          <button
            className="account-toggle"
            ref={accountTrigger}
            aria-label={accountLabel}
            aria-controls="account-tools"
            aria-expanded={accountOpen}
            onClick={() => setAccountOpen(open => !open)}
          >
            <span className="account-name">{accountName || accountLabel}</span>
            {(me || platformUser) && <span className="pill neutral role-badge">{roleLabel}</span>}
            <IconChevronDown size={15} />
          </button>
          {accountOpen && (
            <div id="account-tools" className="account-tools" role="group" aria-label={accountLabel}>
              {(me || platformUser) && (
                <strong>{accountName}<span className="pill neutral role-badge">{roleLabel}</span></strong>
              )}
              <small>外观与主题色</small>
              <ThemeSwitch />
              {(me || platformUser) && (
                <div className="account-actions">
                  <button onClick={() => {
                    setAccountOpen(false);
                    accountTrigger.current?.focus();
                    setPanel('password');
                  }}>
                    修改密码
                  </button>
                  <button onClick={() => {
                    setAccountOpen(false);
                    runAction(() => beforeIdentityChange(() => api('auth/coach/logout', {})));
                  }}>
                    退出登录
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </header>
      {panel === 'password' && (
        <Modal title="修改密码" variant="drawer" close={() => setPanel(null)}>
          <PasswordForm />
        </Modal>
      )}
      {panel === 'platform' && me?.isSuperadmin && (
        <Modal title="平台管理" variant="drawer" close={() => setPanel(null)}>
          <AdminPanel activeGymId={me.activeGym.id} />
        </Modal>
      )}
      {panel === 'gym' && manager && (
        <Modal title="场馆管理" variant="drawer" close={() => setPanel(null)}>
          <GymPanel me={me} staff={staff} refresh={() => refreshProfile()} />
        </Modal>
      )}
      <main className="coach-container">
        {me && cycleOpen && (
          <CycleDesk
            api={api}
            student={selectedStudentId}
            name={selectedStudentName}
            day={day}
            customExercises={me.customExercises}
            close={() => setCycleOpen(false)}
            onPublish={(weekStart) => {
              setDay(weekStart);
              setCalendarVersion((v) => v + 1);
              setDayKey((v) => v + 1);
            }}
          />
        )}

        {me && deskOpen && (
          <CoachDesk
            api={api}
            students={me.students}
            student={selectedStudentId}
            day={day}
            onClose={() => setDeskOpen(false)}
            onPublished={(publishedIds, targetDate) => {
              setCalendarVersion((v) => v + 1);
              if (publishedIds.includes(selectedStudentId) && targetDate === day) {
                setDayKey((v) => v + 1);
              }
            }}
          />
        )}

        {errorMsg && <aside role="alert">{errorMsg}</aside>}
        {noticeMsg && <output role="status" className="status-banner">{noticeMsg}</output>}

        {me === undefined ? (
          '加载中…'
        ) : platformUser ? (
          <AdminPanel />
        ) : !me ? (
          <section className="login" aria-label="教练登录">
            <h1>Bodywork · 教练登录</h1>
            <p>学员请使用微信小程序登录。</p>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                setLoginBusy(true);
                setErrorMsg('');
                api<AuthResponses['login']>('auth/coach/login', { identifier, password: loginPassword })
                  .then(async (identity) => {
                    setLoginPassword('');
                    await enterWorkspace(identity);
                  })
                  .catch((error: Error) => setErrorMsg(error.message))
                  .finally(() => setLoginBusy(false));
              }}
            >
              <label>
                账号或手机号
                <input
                  required
                  autoComplete="username"
                  value={identifier}
                  onChange={(event) => setIdentifier(event.target.value)}
                />
              </label>
              <label>
                教练密码
                <input
                  type="password"
                  autoComplete="current-password"
                  required
                  value={loginPassword}
                  onChange={(event) => setLoginPassword(event.target.value)}
                />
              </label>
              <button disabled={loginBusy}>登录工作台</button>
            </form>
          </section>
        ) : (
          <>
            <div className="workbench-title">
              <h1>训练工作台</h1>
              {selectedStudent && (
                <div className="workspace-controls">
                  {!focused && (
                    <button className="workspace-jump" onClick={focusWorkspace}>
                      <span>查看{selectedStudentName}的{view === 'plan' ? '日计划' : '表现趋势'}</span>
                      <IconArrowRight size={17} />
                    </button>
                  )}
                  <button
                    className="focus-toggle"
                    aria-controls="daily-overview"
                    aria-expanded={!focused}
                    onClick={() => setWorkspaceMode(focused ? 'overview' : 'focus')}
                  >
                    <IconChevronDown size={16} />
                    {focused ? '展开今日总览' : '收起总览，专注上课'}
                  </button>
                </div>
              )}
            </div>

            <div className="coach-shell">
              <section className="coach-sidebar" aria-label="学员名单与档案">
                <div className="health-head">
                  <h2>学员名单 <small>{roster.length} 人</small></h2>
                  {selectedStudent && (
                    <button
                      className="detail-toggle tools-toggle"
                      aria-expanded={toolsOpen}
                      aria-controls="student-tools"
                      onClick={() => setToolsOpen(!toolsOpen)}
                    >
                      {toolsOpen ? '收起工具' : '搜索与管理'}
                      <IconChevronDown size={16} />
                    </button>
                  )}
                </div>

                {manager && (
                  <div className="manager-quick-box">
                    <button
                      type="button"
                      className="full-width-btn btn-with-icon"
                      onClick={() => setPanel('gym')}
                    >
                      <IconUsers size={15} />
                      <span>新建 / 管理教练账号</span>
                    </button>
                    <label>
                      按教练筛选
                      <select
                        value={filter}
                        onChange={(event) => {
                          const id = Number(event.target.value);
                          setFilter(id);
                          setRosterQuery('');
                          setSelectedStudentId(me.students.find((s) => matchesCoach(s, id))?.id ?? 0);
                        }}
                      >
                        <option value={0}>全部教练</option>
                        {staff.map((person) => (
                          <option key={person.userId} value={person.userId}>
                            {person.displayName}
                            {person.disabled ? '（停用）' : ''}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                )}
                <Roster
                  students={roster}
                  sid={selectedStudentId}
                  query={rosterQuery}
                  setQuery={setRosterQuery}
                  choose={setSelectedStudentId}
                />
                {selectedStudent && (
                  <div className="pills">
                    <span className={selectedStudent.bound ? 'pill good' : 'pill warn'}>
                      {selectedStudent.bound ? '已绑小程序' : '待扫码认领'}
                    </span>
                    <span className="pill">每周 {selectedStudent.weeklyGoal} 次</span>
                    <span className="pill">{selectedStudent.coachName}</span>
                    {(selectedStudent.profile?.goalTags ?? []).map((tag) => (
                      <span key={tag} className="pill good">{tag}</span>
                    ))}
                    {selectedStudent.profile?.primaryGoal && (
                      <span className="pill" title={selectedStudent.profile.primaryGoal}>
                        {selectedStudent.profile.primaryGoal}
                      </span>
                    )}
                    {selectedStudent.isSubstitute && <span className="pill warn">协管教练</span>}
                    {(selectedStudent.substituteCoaches ?? []).length > 0 && (
                      <span className="pill">
                        协管：{(selectedStudent.substituteCoaches ?? []).map((coach) => coach.displayName).join('、')}
                      </span>
                    )}
                    {selectedStudent.profile?.isMinor && <span className="pill warn">未成年</span>}
                  </div>
                )}
                <div
                  id="student-tools"
                  className={selectedStudent && !toolsOpen ? 'student-tools compact' : 'student-tools'}
                >
                  {selectedStudent && (
                    <>
                      <button
                        className="alt btn-with-icon"
                        onClick={() => runAction(() => refreshProfile(selectedStudentId))}
                      >
                        <IconRefresh size={14} />
                        <span>刷新绑定状态</span>
                      </button>
                      {selectedStudent.bound ? (
                        !selectedStudent.isSubstitute && (
                          <button
                            className="danger"
                            onClick={() => {
                              if (!confirm(`确认解除「${selectedStudent.name}」的小程序绑定？解绑后需重新扫码认领。`)) return;
                              runAction(async () => {
                                await api('coach/student/unbind', { student: selectedStudentId });
                                await refreshProfile();
                              });
                            }}
                          >
                            解绑小程序
                          </button>
                        )
                      ) : (
                        <CodeButton
                          key={selectedStudentId + '-' + selectedStudent.coachUserId}
                          label="生成 6 位绑定码"
                          student={selectedStudentId}
                          initialCode={selectedStudent.activeBindCode}
                        />
                      )}
                    </>
                  )}
                  {me.gymRole && <CodeButton label="生成我的入馆码" />}
                  <details>
                    <summary>新建学员档案</summary>
                    <form
                      onSubmit={(event) => {
                        event.preventDefault();
                        const data = new FormData(event.currentTarget);
                        runAction(async () => {
                          const created = await api<{ id: number }>('students', {
                            name: newStudentName,
                            coachUserId: Number(data.get('coachUserId')) || undefined,
                          });
                          await refreshProfile(created.id);
                          setNewStudentName('');
                        });
                      }}
                    >
                      <label>
                        新学员姓名
                        <input
                          required
                          maxLength={60}
                          value={newStudentName}
                          onChange={(event) => setNewStudentName(event.target.value)}
                        />
                      </label>
                      {manager && (
                        <label>
                          负责教练
                          <select
                            required
                            name="coachUserId"
                            key={filter}
                            defaultValue={filter || (me.gymRole ? me.user.id : '')}
                          >
                            <option value="">选择教练</option>
                            <StaffOptions staff={staff} />
                          </select>
                        </label>
                      )}
                      <button>建立档案</button>
                    </form>
                  </details>

                  <details>
                    <summary>管理学员档案</summary>
                    {selectedStudent && (
                      <form
                        key={selectedStudentId + ':' + selectedStudent.profileRev}
                        onSubmit={(event) => {
                          event.preventDefault();
                          const data = new FormData(event.currentTarget);
                          runAction(async () => {
                            const nextName = String(data.get('name') ?? '');
                            const nextGoal = Number(data.get('weeklyGoal'));
                            const rawWeight = String(data.get('weightKg') ?? '').trim();
                            const nextWeight = rawWeight ? Number(rawWeight) : null;
                            const nextMinor = data.get('isMinor') === 'on';
                            const nextGoalTags = data.getAll('goalTags').map(String).slice(0, 2);
                            const nextPrimaryGoal = String(data.get('primaryGoal') ?? '').trim();
                            const updatedMeta = await api<{ profileRev?: number }>('coach/student/update', {
                              student: selectedStudentId,
                              name: nextName,
                              weeklyGoal: nextGoal,
                              profileRev: selectedStudent.profileRev,
                            });
                            const prevWeight = selectedStudent.profile?.weightKg ?? null;
                            const prevMinor = Boolean(selectedStudent.profile?.isMinor);
                            const prevGoalTags = selectedStudent.profile?.goalTags ?? [];
                            const prevPrimaryGoal = selectedStudent.profile?.primaryGoal ?? '';
                            const tagsChanged =
                              nextGoalTags.length !== prevGoalTags.length ||
                              nextGoalTags.some((t, i) => t !== prevGoalTags[i]);
                            if (
                              nextWeight !== prevWeight ||
                              nextMinor !== prevMinor ||
                              tagsChanged ||
                              nextPrimaryGoal !== prevPrimaryGoal
                            ) {
                              await api('coach/profile', {
                                student: selectedStudentId,
                                weeklyGoal: nextGoal,
                                rev: updatedMeta.profileRev ?? selectedStudent.profileRev,
                                profile: {
                                  ...(selectedStudent.profile ?? {}),
                                  weightKg: nextWeight,
                                  isMinor: nextMinor,
                                  reportRecipient: nextMinor ? 'guardian' : selectedStudent.profile?.reportRecipient || '',
                                  goalTags: nextGoalTags,
                                  primaryGoal: nextPrimaryGoal,
                                },
                              });
                            }
                            await refreshProfile();
                          });
                        }}
                      >
                        <label>
                          修改学员姓名
                          <input required maxLength={60} name="name" defaultValue={selectedStudent.name} />
                        </label>
                        <label>
                          每周训练目标
                          <input
                            required
                            type="number"
                            min={1}
                            max={7}
                            name="weeklyGoal"
                            defaultValue={selectedStudent.weeklyGoal}
                          />
                        </label>
                        <label>
                          体重 kg（选填，用于自重动作换算）
                          <input
                            type="number"
                            step="0.1"
                            min={20}
                            max={300}
                            name="weightKg"
                            defaultValue={selectedStudent.profile?.weightKg ?? ''}
                          />
                        </label>
                        <label className="check">
                          <input
                            type="checkbox"
                            name="isMinor"
                            defaultChecked={Boolean(selectedStudent.profile?.isMinor)}
                          />
                          未成年学员（报告默认建议发家长）
                        </label>
                        <div className="goal-tags-field">
                          <small>训练目标标签（最多选 2 个，仅教练/馆长维护）</small>
                          <div className="goal-tags-grid">
                            {GOAL_TAG_CHOICES.map((tag) => (
                              <label key={tag} className="check">
                                <input
                                  type="checkbox"
                                  name="goalTags"
                                  value={tag}
                                  defaultChecked={(selectedStudent.profile?.goalTags ?? []).includes(tag)}
                                  onChange={(event) => {
                                    const form = event.currentTarget.form;
                                    if (!form) return;
                                    const checked = form.querySelectorAll('input[name="goalTags"]:checked');
                                    if (checked.length > 2) {
                                      event.currentTarget.checked = false;
                                      setErrorMsg('训练目标标签最多选 2 个');
                                    } else {
                                      setErrorMsg('');
                                    }
                                  }}
                                />
                                {tag}
                              </label>
                            ))}
                          </div>
                        </div>
                        <label>
                          训练目标简短备注（选填）
                          <input
                            maxLength={60}
                            name="primaryGoal"
                            placeholder="例如 3 个月减脂 5kg"
                            defaultValue={selectedStudent.profile?.primaryGoal ?? ''}
                          />
                        </label>
                        <button>保存档案</button>
                        {!selectedStudent.isSubstitute && (
                          <button
                            type="button"
                            className="alt"
                            onClick={() => {
                              if (!confirm(`确认归档「${selectedStudent.name}」？归档后历史记录保留，可随时恢复。`)) return;
                              runAction(async () => {
                                await api('coach/student/archive', {
                                  student: selectedStudentId,
                                  archived: true,
                                });
                                await refreshProfile(0);
                              });
                            }}
                          >
                            归档当前学员
                          </button>
                        )}
                      </form>
                    )}
                    {selectedStudent && !selectedStudent.isSubstitute && gymCoaches.length > 1 && (
                      <div className="substitute-box">
                        <small>同馆协管教练（可看历史、现场代记与调排期）</small>
                        <div className="substitute-list">
                          {gymCoaches
                            .filter((person) => person.id !== selectedStudent.coachUserId)
                            .map((person) => {
                              const currentIds = (selectedStudent.substituteCoaches ?? []).map((c) => c.id);
                              const checked = currentIds.includes(person.id);
                              return (
                                <label key={person.id} className="check">
                                  <input
                                    type="checkbox"
                                    aria-label={'协管教练 ' + person.displayName}
                                    checked={checked}
                                    onChange={(event) => {
                                      const nextIds = event.target.checked
                                        ? [...currentIds, person.id]
                                        : currentIds.filter((id) => id !== person.id);
                                      runAction(async () => {
                                        await api('coach/student/coaches', {
                                          student: selectedStudentId,
                                          coachUserIds: nextIds,
                                        });
                                        await refreshProfile(selectedStudentId);
                                      });
                                    }}
                                  />
                                  {person.displayName}
                                </label>
                              );
                            })}
                        </div>
                      </div>
                    )}
                    {(me.archivedStudents || []).length > 0 && (
                      <div className="archived-list">
                        <small>已归档学员（历史记录保留）</small>
                        {(me.archivedStudents || []).map((archived) => (
                          <div key={archived.id} className="editor-row">
                            <span>
                              {archived.name} · #{archived.id}
                            </span>
                            <button
                              type="button"
                              className="alt"
                              onClick={() =>
                                runAction(async () => {
                                  const res = await api<{ unboundDueToConflict?: boolean }>('coach/student/archive', {
                                    student: archived.id,
                                    archived: false,
                                  });
                                  setNoticeMsg(
                                    res.unboundDueToConflict
                                      ? `已恢复「${archived.name}」；原微信号已绑定本馆其他活跃档案，本档案已自动解绑。`
                                      : '',
                                  );
                                  await refreshProfile(archived.id);
                                })
                              }
                            >
                              恢复档案
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </details>

                  <div className="profiletools">
                    <h3>训练编排</h3>
                    <button
                      className="btn-with-icon full-width-btn"
                      disabled={!selectedStudentId}
                      onClick={() => setCycleOpen(true)}
                    >
                      <IconCalendar size={15} />
                      <span>多周训练周期</span>
                    </button>
                  </div>

                  <div className="profiletools">
                    <h3>报告与测评</h3>
                    <TrainingReportModal
                      gymId={me.activeGym.id}
                      userId={me.user.id}
                      api={api}
                      students={me.students}
                      sid={selectedStudentId}
                      day={day}
                      open={reportOpen}
                      onOpenChange={setReportOpen}
                    />
                    <AssessmentPanel
                      key={selectedStudentId}
                      api={api}
                      sid={selectedStudentId}
                      studentName={selectedStudentName}
                      day={day}
                      version={assessmentVersion}
                      onChanged={() => setAssessmentVersion((v) => v + 1)}
                    />
                  </div>
                </div>
              </section>

              <div className="coach-workspace">
                {!selectedStudentId && libraryOpen && (
                  <Library
                    scope={me.activeGym.id + ':' + me.user.id}
                    onClose={() => setLibraryOpen(false)}
                    customExercises={me.customExercises}
                    api={api}
                    coach
                    onCustomChanged={refreshProfile}
                  />
                )}

                <div className={`ops-deck${focused ? ' is-focused' : ''}${view === 'analytics' || !selectedStudentId ? ' is-single' : ''}`}>
                  <div className="ops-main">
                    <div id="daily-overview" hidden={focused}>
                      <CoachOverview
                        key={me.activeGym.id + ':' + me.user.id}
                        api={api}
                        today={today}
                        version={calendarVersion}
                        selectedStudentId={selectedStudentId}
                        onSelectStudent={visitStudent}
                        overviewRef={overviewRef}
                      />
                    </div>

                    {selectedStudentId > 0 && (
                      <>
                        <div className="health-head workspace-head" ref={workspace} tabIndex={-1}>
                          <div className="workspace-person">
                            <small>{view === 'plan' ? '训练日期 · ' + day : '学员表现'}</small>
                            <h2>
                              {selectedStudentName}
                              {me.students.some((person) => person.name === selectedStudentName && person.id !== selectedStudentId)
                                && ' · #' + selectedStudentId}
                            </h2>
                          </div>
                          <Segments<'plan' | 'analytics'>
                            label="学员工作区"
                            value={view}
                            onChange={setView}
                            options={[
                              ['plan', '日计划编排'],
                              ['analytics', '表现趋势'],
                            ]}
                          />
                        </div>
                        {view === 'analytics' && (
                          <StudentAnalyticsPanel
                            key={me.activeGym.id + ':' + me.user.id + ':' + selectedStudentId}
                            student={selectedStudentId}
                            today={today}
                            version={calendarVersion + assessmentVersion}
                            onOpenReport={() => setReportOpen(true)}
                          />
                        )}
                        <div hidden={view !== 'plan'}>
                          <Calendar
                            key={selectedStudentId}
                            api={api}
                            sid={selectedStudentId}
                            day={day}
                            version={calendarVersion}
                            choose={setDay}
                            postpone={() => openShift.current?.()}
                            today={today}
                          />
                        </div>
                      </>
                    )}
                  </div>

                  {selectedStudentId > 0 && (
                    <div className="ops-inspector" hidden={view !== 'plan'}>
                      <DayEditor
                        shiftDialog={shiftDialog}
                        shiftOpenerRef={openShift}
                        deskOpen={deskOpen}
                        latestE1rms={strength?.id === selectedStudentId ? strength.values : {}}
                        library={libraryOpen}
                        toggleLibrary={setLibraryOpen}
                        key={`${me.activeGym.id}-${me.user.id}-${selectedStudentId}-${day}-${dayKey}`}
                        focusRecorder={focusRecorder?.student === selectedStudentId && focusRecorder.day === day}
                        onRecorderFocused={() => setFocusRecorder(null)}
                        me={me}
                        sid={selectedStudentId}
                        studentName={selectedStudentName}
                        day={day}
                        changed={() => setCalendarVersion((v) => v + 1)}
                        refreshProfile={refreshProfile}
                        inspectorRef={inspectorRef}
                        onReturnToQueue={() => overviewRef.current?.focusSelectedRow()}
                      />
                    </div>
                  )}
                </div>
              </div>
            </div>
          </>
        )}
      </main>
    </>
  );
}

class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <main className="page">
          <section className="login" role="alert">
            <h1>页面渲染遇到异常</h1>
            <p>{this.state.error.message || '请刷新页面或重启本地服务后重试。'}</p>
            <button type="button" onClick={() => window.location.reload()}>
              重新加载工作台
            </button>
          </section>
        </main>
      );
    }
    return this.props.children;
  }
}

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
);
