import React, { useEffect, useMemo, useState } from 'react';
import { Library, lookup } from '../library';
import { api } from '../api';
import { calculateSuggestedLoadFrom1RM, formatPrescriptionTags } from '../../shared/strength-calc';
import type { DayState, ExerciseItem, LoadUnit, MeResponse, TrainingTemplate } from '../../shared/types';

interface DayProps {
  latestE1rms: Record<string, number>;
  deskOpen: boolean;
  me: MeResponse;
  sid: number;
  day: string;
  changed: () => void;
  library: boolean;
  toggleLibrary: (open: boolean) => void;
  refreshProfile: () => Promise<void>;
}

export function DayEditor({
  latestE1rms,
  deskOpen,
  me,
  sid,
  day,
  changed,
  library,
  toggleLibrary,
  refreshProfile,
}: DayProps) {
  const [state, setState] = useState<DayState | null>(null);
  const [items, setItems] = useState<ExerciseItem[]>([]);
  const [dirty, setDirty] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const [previewName, setPreviewName] = useState('');

  const [sourceDay, setSourceDay] = useState('');
  const [templates, setTemplates] = useState<TrainingTemplate[]>([]);
  const [templateId, setTemplateId] = useState('');
  useEffect(() => {
    if (deskOpen) return;
    let current = true;
    api<{ templates: TrainingTemplate[] }>('coach/templates/list')
      .then(({ templates }) => {
        if (!current) return;
        setTemplates(templates);
        setTemplateId((previous) => (templates.some((t) => t.id === previous) ? previous : ''));
      })
      .catch((error: Error) => {
        if (current) setStatusMsg(error.message);
      });
    return () => {
      current = false;
    };
  }, [deskOpen]);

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

  async function submitAction(
    route: 'draft' | 'publish' | 'draft/copy' | 'draft/import-template' | 'draft/delete',
    payload: Record<string, unknown>,
    message: string,
  ) {
    if (dirty && route.startsWith('draft/') && !window.confirm('将覆盖当前未保存的编辑，继续吗？')) return;
    setBusy(true);
    try {
      await api(route, {
        ...(route === 'draft/copy' ? { targetDay: day } : { day }),
        student: sid,
        ...payload,
      });

      await loadDay();
      changed();
      setStatusMsg(message);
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

  function move(index: number, offset: number) {
    const next = [...items];
    const [item] = next.splice(index, 1);
    next.splice(index + offset, 0, item);
    editItems(next);
  }
  const rev = state?.draft?.rev ?? 0;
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
            state && !busy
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
            {state.plan && (!state.draft || state.draft.rev === state.plan.rev)
              ? '已发布'
              : state.draft
                ? '草稿'
                : '待编排'}
          </h2>

          <fieldset disabled={busy} className="day-controls">
            <div className="editor-row tools">
              <label>
                复制历史日课表
                <input type="date" value={sourceDay} onChange={(e) => setSourceDay(e.target.value)} />
              </label>
              <button
                className="alt"
                disabled={!sourceDay || sourceDay === day}
                onClick={() => submitAction('draft/copy', { sourceDay, rev }, '已复制到草稿')}
              >
                复制该日课表
              </button>
              <label>
                导入本馆训练模板
                <select value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
                  <option value="">{templates.length ? '选择模板' : '暂无模板'}</option>
                  {templates.map((template) => (
                    <option key={template.id} value={template.id}>
                      {template.name}
                    </option>
                  ))}
                </select>
              </label>
              <button
                className="alt"
                disabled={!templateId}
                onClick={() => submitAction('draft/import-template', { templateId, rev }, '模板已导入草稿')}
              >
                导入模板
              </button>
              <button
                className="danger"
                disabled={!state.draft || rev === state.plan?.rev}
                onClick={() => submitAction('draft/delete', { rev }, '已清空未发布草稿')}
              >
                清空未发布草稿
              </button>
            </div>
            {items.map((item, index) => {
              const updateField = <K extends keyof ExerciseItem>(key: K, value: ExerciseItem[K]) => {
                editItems(
                  items.map((entry, entryIndex) =>
                    entryIndex === index ? { ...entry, [key]: value } : entry,
                  ),
                );
              };
              const moveOptions = quickMoves.includes(item.name) ? quickMoves : [item.name, ...quickMoves];
              const loadUnit: LoadUnit = item.loadUnit || (item.load != null ? 'kg' : '自重');

              const showSuggestion = loadUnit === '%1RM' && item.load > 0;
              const suggested = showSuggestion
                ? calculateSuggestedLoadFrom1RM(latestE1rms[item.name], item.load)
                : null;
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
                    <button className="alt" disabled={index === 0} onClick={() => move(index, -1)}>
                      上移
                    </button>
                    <button
                      className="alt"
                      disabled={index === items.length - 1}
                      onClick={() => move(index, 1)}
                    >
                      下移
                    </button>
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
                          updateField(
                            'restSec',
                            event.target.value === '' ? null : Number(event.target.value),
                          )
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
                  {showSuggestion &&
                    (suggested === null ? (
                      <small>暂无该动作 1RM 记录</small>
                    ) : (
                      <>
                        <span className="pill">
                          最新 1RM {latestE1rms[item.name]} kg → 建议 {suggested} kg
                        </span>
                        <button
                          onClick={() =>
                            editItems(
                              items.map((entry, i) =>
                                i === index ? { ...entry, loadUnit: 'kg', load: suggested } : entry,
                              ),
                            )
                          }
                        >
                          套用为 kg
                        </button>
                      </>
                    ))}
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
              onClick={() => submitAction('draft', { rev, items }, '已保存草稿')}
            >
              保存草稿
            </button>
            <button
              disabled={busy || dirty || !!state.feedback || !state.draft || state.plan?.rev === state.draft.rev}
              onClick={() => submitAction('publish', { rev }, '计划已发布')}
            >
              发布计划
            </button>
          </fieldset>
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
            disabled={dirty || busy}
          >
            刷新记录
          </button>
        </>
      )}
    </section>
  );
}
