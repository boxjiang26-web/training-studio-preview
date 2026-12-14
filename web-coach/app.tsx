import React, { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Roster } from './roster';
import { CoachReports } from './cycle-reports';
import { CycleDesk } from './cycles';
import { PersonalReport } from './personal-report';
import { AssessmentPanel } from './assessment-panel';
import { CoachDesk } from './coach-desk';
import { CoachOverview } from './coach-overview';

import { CoachReadiness } from './readiness-panel';
import { ProfileSummaryBadge, StudentProfilePanel } from './profile-panel';
import { Library, lookup } from './library';
import { Calendar } from './calendar';
import { formatPrescriptionTags } from '../shared/strength-calc';
import type { ApiClient, AuthResponses, DayState, ExerciseItem, LoadUnit, MeResponse } from '../shared/types';

const api: ApiClient = async (path, data) => {
  const headers: Record<string, string> = {};
  if (data !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(
    '/api/' + path,
    data === undefined
      ? { headers }
      : {
          method: 'POST',
          headers,
          body: JSON.stringify(data),
        },
  );
  const payload = await response.json();
  if (!response.ok) {
    throw new Error(payload.error);
  }
  return payload;
};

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
  const [newStudentName, setNewStudentName] = useState('');
  const [renameText, setRenameText] = useState('');
  const [selectedStudentId, setSelectedStudentId] = useState(0);
  const [day, setDay] = useState(formatLocalDate());
  const [calendarVersion, setCalendarVersion] = useState(0);
  const [cycleOpen, setCycleOpen] = useState(false);
  const [deskOpen, setDeskOpen] = useState(false);
  const [dayKey, setDayKey] = useState(0);
  const [libraryOpen, setLibraryOpen] = useState(new URLSearchParams(location.search).has('library'));

  async function refreshProfile(preferStudentId?: number) {
    const profile: MeResponse = await api('me');
    setMe(profile);

    const targetId = preferStudentId ?? selectedStudentId;
    if (targetId && profile.students.some((s) => s.id === targetId)) {
      setSelectedStudentId(targetId);
    } else {
      setSelectedStudentId(profile.students[0]?.id || 0);
    }
  }

  async function enterWorkspace(
    identity: AuthResponses['login'] | Extract<AuthResponses['me'], { authenticated: true }>,
  ) {
    if (identity.isSuperadmin && !identity.activeGym) {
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

  const selectedStudent = me?.students.find((s) => s.id === selectedStudentId);
  const selectedStudentName = selectedStudent?.name;

  return (
    <>
      <header>
        <strong>练记</strong>
        <span>{me?.user.displayName || platformUser || '训练工作台'}</span>
        {me && <button onClick={() => setDeskOpen(true)}>团队工作台</button>}
        {me && (
          <button className="openlib" onClick={() => setLibraryOpen(true)}>
            动作库
          </button>
        )}
        {(me || platformUser) && (
          <button
            type="button"
            className="alt"
            onClick={() =>
              runAction(async () => {
                await api('auth/coach/logout', {});
                setPlatformUser('');
                setSelectedStudentId(0);
                setRenameText('');
                setNewStudentName('');
                setDeskOpen(false);
                setCycleOpen(false);
                setLibraryOpen(false);
                setMe(null);
              })
            }
          >
            退出登录
          </button>
        )}
      </header>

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

        {me === undefined ? (
          '加载中…'
        ) : platformUser ? (
          <p>已登录平台超管账号，当前未选择场馆。</p>
        ) : !me ? (
          <section className="login" aria-label="教练登录">
            <h1>练记 · 教练登录</h1>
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
              <label style={{ display: 'grid' }}>
                账号或手机号
                <input
                  required
                  autoComplete="username"
                  value={identifier}
                  onChange={(event) => setIdentifier(event.target.value)}
                />
              </label>
              <label style={{ display: 'grid' }}>
                教练密码
                <input
                  type="password"
                  required
                  value={loginPassword}
                  onChange={(event) => setLoginPassword(event.target.value)}
                />
              </label>
              <button disabled={loginBusy || !loginPassword}>登录工作台</button>
            </form>
          </section>
        ) : (
          <>
            <h1>训练编排</h1>

            <div className="coach-shell">
              <section className="coach-sidebar">
                <h2>学员档案</h2>

                <Roster students={me.students} sid={selectedStudentId} choose={setSelectedStudentId} />

                <ProfileSummaryBadge profile={selectedStudent?.profile} />

                <details>
                  <summary>新建学员档案</summary>
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      runAction(async () => {
                        const created = await api<{ id: number }>('students', { name: newStudentName });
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
                    <button>建立档案</button>
                  </form>
                </details>

                <details>
                  <summary>管理学员档案</summary>
                  {selectedStudentId > 0 && (
                    <div className="editor-row">
                      <label>
                        修改学员姓名
                        <input
                          maxLength={60}
                          placeholder={selectedStudentName || ''}
                          value={renameText}
                          onChange={(event) => setRenameText(event.target.value)}
                        />
                      </label>
                      <button
                        type="button"
                        disabled={!renameText.trim()}
                        onClick={() =>
                          runAction(async () => {
                            await api('coach/student/update', {
                              student: selectedStudentId,
                              name: renameText,
                            });
                            setRenameText('');
                            await refreshProfile(selectedStudentId);
                          })
                        }
                      >
                        保存改名
                      </button>
                      <button
                        type="button"
                        className="alt"
                        onClick={() =>
                          runAction(async () => {
                            await api('coach/student/archive', {
                              student: selectedStudentId,
                              archived: true,
                            });
                            setRenameText('');
                            await refreshProfile(0);
                          })
                        }
                      >
                        归档当前学员
                      </button>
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
                                await api('coach/student/archive', {
                                  student: archived.id,
                                  archived: false,
                                });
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
                  <button disabled={!selectedStudentId} onClick={() => setCycleOpen(true)}>
                    多周训练周期
                  </button>
                </div>

                <div className="profiletools">
                  <h3>测评与报告</h3>
                  <StudentProfilePanel
                    api={api}
                    studentId={selectedStudentId}
                    studentName={selectedStudentName}
                    profile={selectedStudent?.profile}
                    onSaved={async () => {
                      await refreshProfile(selectedStudentId);
                      setCalendarVersion((v) => v + 1);
                    }}
                  />
                  <CoachReports key={'report-' + selectedStudentId} api={api} student={selectedStudentId} />
                  <PersonalReport api={api} students={me.students} sid={selectedStudentId} day={day} />
                  <CoachReadiness
                    key={'readiness-' + selectedStudentId}
                    api={api}
                    student={selectedStudentId}
                    day={day}
                  />
                  <AssessmentPanel api={api} sid={selectedStudentId} students={me.students} />
                </div>
              </section>

              <div className="coach-workspace">
                <CoachOverview
                  api={api}
                  today={formatLocalDate()}
                  version={calendarVersion + me.students.length}
                  selectedStudentId={selectedStudentId}
                  onSelectStudent={(id, targetDay) => {
                    setSelectedStudentId(id);
                    if (targetDay) setDay(targetDay);
                  }}
                />

                {!selectedStudentId && libraryOpen && (
                  <Library
                    onClose={() => setLibraryOpen(false)}
                    customExercises={me.customExercises}
                    api={api}
                    coach
                    onCustomChanged={refreshProfile}
                  />
                )}

                {selectedStudentId > 0 && (
                  <>
                    <Calendar
                      key={selectedStudentId}
                      api={api}
                      sid={selectedStudentId}
                      day={day}
                      version={calendarVersion}

                      choose={setDay}
                      today={formatLocalDate()}
                    />
                    <Day
                      library={libraryOpen}
                      toggleLibrary={setLibraryOpen}
                      key={`${selectedStudentId}${day}-${dayKey}`}
                      me={me}
                      sid={selectedStudentId}
                      day={day}
                      changed={() => setCalendarVersion((v) => v + 1)}
                      refreshProfile={refreshProfile}
                    />
                  </>
                )}
              </div>
            </div>
          </>
        )}
      </main>
    </>
  );
}

interface DayProps {
  me: MeResponse;
  sid: number;
  day: string;
  changed: () => void;
  library: boolean;
  toggleLibrary: (open: boolean) => void;
  refreshProfile: () => Promise<void>;
}

function Day({ me, sid, day, changed, library, toggleLibrary, refreshProfile }: DayProps) {
  const [state, setState] = useState<DayState | null>(null);
  const [items, setItems] = useState<ExerciseItem[]>([]);
  const [dirty, setDirty] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const [previewName, setPreviewName] = useState('');

  const customExercises = me.customExercises || [];
  const customByName = useMemo(
    () => new Map(customExercises.map((item) => [item.name, item])),
    [customExercises],
  );

  const quickMoves = useMemo(
    () => Array.from(new Set([...me.moves, ...customExercises.map((item) => item.name)])),
    [me.moves, customExercises],
  );

  async function loadDay() {
    const data: DayState = await api('day?day=' + day + '&student=' + sid);
    setState(data);
    setItems(data.draft?.items ?? data.plan?.items ?? []);
    setDirty(false);
  }

  useEffect(() => {
    loadDay().catch((error: Error) => setStatusMsg(error.message));
  }, []);

  async function submitAction(route: 'draft' | 'publish', payload: Record<string, unknown>) {
    setBusy(true);
    try {
      await api(route, {
        day,
        student: sid,
        ...payload,
      });

      await loadDay();
      changed();
      setStatusMsg(route === 'draft' ? '已保存草稿' : '计划已发布');
    } catch (error) {
      setStatusMsg((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function editItems(nextItems: ExerciseItem[]) {
    setItems(nextItems);
    setDirty(true);
    setStatusMsg('');
  }

  const liveMetrics = state?.feedback?.metrics;

  return (
    <section>
      {library && (
        <Library
          onClose={() => toggleLibrary(false)}
          customExercises={customExercises}
          api={api}
          coach
          onCustomChanged={refreshProfile}
          onAdd={
            state
              ? (exercise) => {
                  editItems([
                    ...items,
                    { name: exercise.name, sets: 3, qty: 10, unit: '次', loadUnit: '自重' },
                  ]);
                  toggleLibrary(false);
                }
              : undefined
          }
        />
      )}

      {previewName && (
        <Library initial={previewName} customExercises={customExercises} onClose={() => setPreviewName('')} />
      )}

      <small>{day}</small>
      {statusMsg && <p role="status">{statusMsg}</p>}

      {!state ? (
        '正在读取…'
      ) : (
        <>
          <h2>
            日计划 ·{' '}
            {state.draft?.rev === state.plan?.rev && state.plan ? '已发布' : state.draft ? '草稿' : '待编排'}
          </h2>

          {items.map((item, index) => {
            const updateField = <K extends keyof ExerciseItem>(key: K, value: ExerciseItem[K]) => {
              editItems(
                items.map((entry, entryIndex) => (entryIndex === index ? { ...entry, [key]: value } : entry)),
              );
            };
            const moveOptions = quickMoves.includes(item.name) ? quickMoves : [item.name, ...quickMoves];
            const loadUnit: LoadUnit = item.loadUnit || (item.load != null ? 'kg' : '自重');

            return (
              <article key={index} className="plan-editor-item">
                <div className="editor-row">
                  <label>
                    动作
                    <select
                      aria-label="动作"
                      value={item.name}
                      onChange={(event) => updateField('name', event.target.value)}
                    >
                      {moveOptions.map((move) => (
                        <option key={move}>{move}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    组数
                    <input
                      type="number"
                      min={1}
                      max={30}
                      value={item.sets}
                      onChange={(event) => updateField('sets', +event.target.value)}
                    />
                  </label>
                  <label>
                    每组
                    <input
                      type="number"
                      min={1}
                      max={3600}
                      value={item.qty}
                      onChange={(event) => updateField('qty', +event.target.value)}
                    />
                  </label>
                  <label>
                    单位
                    <select
                      aria-label="单位"
                      value={item.unit}
                      onChange={(event) => updateField('unit', event.target.value as ExerciseItem['unit'])}
                    >
                      <option>次</option>
                      <option>秒</option>
                    </select>
                  </label>
                  <button className="alt" onClick={() => editItems(items.filter((_, j) => j !== index))}>
                    移除
                  </button>
                </div>

                <div className="editor-row strength-fields">
                  <label>
                    负荷类型
                    <select
                      aria-label="负荷类型"
                      value={loadUnit}
                      onChange={(event) => {
                        const nextUnit = event.target.value as LoadUnit;
                        editItems(
                          items.map((entry, entryIndex) =>
                            entryIndex === index
                              ? {
                                  ...entry,
                                  loadUnit: nextUnit,
                                  load: nextUnit === '自重' ? null : (entry.load ?? null),
                                }
                              : entry,
                          ),
                        );
                      }}
                    >
                      <option value="自重">自重</option>
                      <option value="kg">kg</option>
                      <option value="lb">lb</option>
                      <option value="%1RM">%1RM</option>
                    </select>
                  </label>
                  <label>
                    负荷
                    <input
                      aria-label="负荷"
                      type="number"
                      step="0.5"
                      min={0}
                      max={2000}
                      disabled={loadUnit === '自重'}
                      placeholder={loadUnit === '自重' ? '—' : loadUnit}
                      value={item.load ?? ''}
                      onChange={(event) =>
                        updateField('load', event.target.value === '' ? null : Number(event.target.value))
                      }
                    />
                  </label>
                  <label>
                    目标 RPE
                    <input
                      aria-label="目标 RPE"
                      type="number"
                      step="0.5"
                      min={1}
                      max={10}
                      placeholder="如 8"
                      value={item.targetRpe ?? ''}
                      onChange={(event) =>
                        updateField(
                          'targetRpe',
                          event.target.value === '' ? null : Number(event.target.value),
                        )
                      }
                    />
                  </label>
                  <label>
                    间歇(秒)
                    <input
                      aria-label="间歇(秒)"
                      type="number"
                      min={0}
                      max={1800}
                      placeholder="如 120"
                      value={item.restSec ?? ''}
                      onChange={(event) =>
                        updateField('restSec', event.target.value === '' ? null : Number(event.target.value))
                      }
                    />
                  </label>
                  <label>
                    节奏 Tempo
                    <input
                      aria-label="节奏 Tempo"
                      className="tempo-input"
                      maxLength={16}
                      placeholder="3-1-1-0"
                      value={item.tempo ?? ''}
                      onChange={(event) => updateField('tempo', event.target.value)}
                    />
                  </label>
                  <label>
                    提示备注
                    <input
                      aria-label="提示备注"
                      className="cue-input"
                      maxLength={120}
                      placeholder="要点/注意事项"
                      value={item.cue ?? ''}
                      onChange={(event) => updateField('cue', event.target.value)}
                    />
                  </label>
                </div>
              </article>
            );
          })}

          <button
            className="alt"
            onClick={() =>
              editItems([...items, { name: me.moves[0], sets: 3, qty: 10, unit: '次', loadUnit: '自重' }])
            }
          >
            添加动作
          </button>
          <button onClick={() => toggleLibrary(true)}>从动作库选择</button>
          <button
            disabled={busy || !dirty}
            onClick={() => submitAction('draft', { rev: state.draft?.rev || 0, items })}
          >
            保存草稿
          </button>
          <button
            disabled={busy || dirty || !state.draft || state.plan?.rev === state.draft.rev}
            onClick={() => submitAction('publish', { rev: state.draft!.rev })}
          >
            发布计划
          </button>
          <hr />

          <h2>学员执行记录</h2>

          {!state.plan ? (
            <p>这一天还没有已发布的训练。</p>
          ) : (
            <>
              {liveMetrics && liveMetrics.totalVolumeKg > 0 && (
                <div className="session-metrics">
                  <span>本场总容量（吨位）</span>
                  <strong>{liveMetrics.totalVolumeKg} kg</strong>
                </div>
              )}

              {state.plan.items.map((item, itemIndex) => {
                const rxTags = formatPrescriptionTags(item);
                const exMetric = liveMetrics?.exercises[itemIndex];
                const hasPreview = lookup.has(item.name) || customByName.has(item.name);

                return (
                  <article key={item.id}>
                    <div className="plan-item-head">
                      <strong>{item.name}</strong> · {item.sets} 组 × {item.qty} {item.unit}
                      {rxTags.length > 0 && <span className="rx-tags"> · {rxTags.join(' · ')}</span>}
                      {hasPreview && (
                        <button className="alt" onClick={() => setPreviewName(item.name)}>
                          查看动作示范
                        </button>
                      )}
                    </div>
                    {state.feedback?.sets[itemIndex].map((done, setIndex) => {
                      const log = state.feedback?.setLogs?.[itemIndex]?.[setIndex];
                      return (
                        <div key={setIndex}>
                          第 {setIndex + 1} 组 · {done ? '已完成' : '未完成'}
                          {done && log?.weight != null && ` · ${log.weight} ${log.unit}`}
                          {done && log?.reps != null && ` · ${log.reps} ${item.unit}`}
                          {done && log?.rpe != null && ` · RPE ${log.rpe}`}
                        </div>
                      );
                    })}

                    {exMetric && (exMetric.volumeKg > 0 || exMetric.bestE1rmKg != null) && (
                      <small className="ex-metric">
                        本动作容量 {exMetric.volumeKg} kg
                        {exMetric.bestE1rmKg != null ? ` · 预估 1RM ${exMetric.bestE1rmKg} kg` : ''}
                      </small>
                    )}
                  </article>
                );
              })}

              {state.feedback ? (
                <output>
                  已提交 · RPE {state.feedback.rpe}
                  {state.feedback.metrics && state.feedback.metrics.totalVolumeKg > 0
                    ? ` · 总容量 ${state.feedback.metrics.totalVolumeKg} kg`
                    : ''}
                  {state.feedback.painFlags && state.feedback.painFlags.areas.length > 0 && (
                    <div className="feedback-pain-tag">
                      疼痛/不适标记：{state.feedback.painFlags.areas.join('、')}（
                      {state.feedback.painFlags.level}/10）
                      {state.feedback.painFlags.note ? ` · ${state.feedback.painFlags.note}` : ''}
                    </div>
                  )}
                  <p>{state.feedback.note}</p>
                  <small>反馈编号 {state.feedback.id}</small>
                </output>
              ) : (
                <p>等待学员反馈</p>
              )}
            </>
          )}

          <button
            className="alt"
            onClick={() =>
              loadDay()
                .then(() => {
                  changed();
                  setStatusMsg('记录已刷新');
                })
                .catch((error: Error) => setStatusMsg(error.message))
            }
            disabled={dirty}
          >
            刷新记录
          </button>
        </>
      )}
    </section>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
