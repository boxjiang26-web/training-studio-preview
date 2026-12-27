import type { ApiClient, AssessmentRow } from '../shared/types';
import React, { useEffect, useState } from 'react';
import { Modal, useAction } from './components/controls';

const scoreLimit = 1e12;

function History({
  rows,
  onUpdate,
  onDelete,
}: {
  rows: AssessmentRow[];
  onUpdate: (row: AssessmentRow, score: number, note: string) => Promise<void>;
  onDelete: (row: AssessmentRow) => Promise<void>;
}) {
  const groups = new Map<string, AssessmentRow[]>();
  const { busy, notice, run } = useAction();
  const [editing, setEditing] = useState<string>('');
  const [draftScore, setDraftScore] = useState<string>('');
  const [draftNote, setDraftNote] = useState<string>('');
  for (const r of rows) {
    const key = JSON.stringify([r.metric, r.unit, r.condition || '']);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(r);
  }
  if (!rows.length) return <p>这名学员还没有测评成绩。</p>;
  return (
    <div className="assessment-history scrolltable">
      {notice}
      {Array.from(groups, ([key, series]) => (
        <div key={key}>
          <h4>
            {series[0].metric}
            {series[0].unit ? '（' + series[0].unit + '）' : ''}
            {series[0].condition ? ' · 条件：' + series[0].condition : ''}
          </h4>
          <table>
            <thead>
              <tr>
                <th>测评日期</th>
                <th>成绩</th>
                <th>较上次</th>
                <th>备注</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {series
                .map((r, i) => {
                  const rowKey = JSON.stringify([r.day, r.metric, r.unit, r.condition || '']);
                  const delta = i ? Number((r.score - series[i - 1].score).toPrecision(10)) : null;
                  const isEditing = editing === rowKey;
                  return (
                    <tr key={r.day + ':' + (r.condition || '')}>
                      <td>{r.day}</td>
                      <td>
                        {isEditing ? (
                          <input
                            aria-label={'修改成绩 ' + r.day}
                            type="number"
                            min={-scoreLimit}
                            max={scoreLimit}
                            step="any"
                            value={draftScore}
                            onChange={(e) => setDraftScore(e.target.value)}
                          />
                        ) : (
                          r.score
                        )}
                      </td>
                      <td>
                        {delta === null ? '首次' : delta === 0 ? '持平' : (delta > 0 ? '+' : '') + delta}
                      </td>
                      <td>
                        {isEditing ? (
                          <input
                            aria-label={'修改备注 ' + r.day}
                            maxLength={120}
                            value={draftNote}
                            onChange={(e) => setDraftNote(e.target.value)}
                          />
                        ) : (
                          r.note || '—'
                        )}
                      </td>
                      <td>
                        {isEditing ? (
                          <div className="inline-actions">
                            <button
                              type="button"
                              disabled={busy || !draftScore || Math.abs(Number(draftScore)) > scoreLimit}
                              onClick={() =>
                                run(async () => {
                                  await onUpdate(r, Number(draftScore), draftNote.trim());
                                  setEditing('');
                                })
                              }
                            >
                              保存成绩
                            </button>
                            <button
                              type="button"
                              className="alt"
                              disabled={busy}
                              onClick={() => setEditing('')}
                            >
                              取消
                            </button>
                          </div>
                        ) : (
                          <div className="inline-actions">
                            <button
                              type="button"
                              className="alt"
                              disabled={busy}
                              onClick={() => {
                                setEditing(rowKey);
                                setDraftScore(String(r.score));
                                setDraftNote(r.note || '');
                              }}
                            >
                              修正
                            </button>
                            <button
                              type="button"
                              className="danger"
                              disabled={busy}
                              onClick={() => {
                                const value = [r.score, r.unit].filter(String).join(' ');
                                const cond = r.condition ? `（${r.condition}）` : '';
                                if (window.confirm(`删除 ${r.day} 的${r.metric}${cond}成绩（${value}）？`)) {
                                  run(() => onDelete(r));
                                }
                              }}
                            >
                              删除
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
                .reverse()}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}

interface AssessmentPanelProps {
  api: ApiClient;
  sid: number;
  studentName: string;
  day: string;
  version: number;
  onChanged: () => void;
}

export function AssessmentPanel({ api, sid, studentName, day, version, onChanged }: AssessmentPanelProps) {
  const [entryOpen, setEntryOpen] = useState<boolean>(false);
  const [historyOpen, setHistoryOpen] = useState<boolean>(false);
  const [rows, setRows] = useState<AssessmentRow[] | null>(null);
  const [historyError, setHistoryError] = useState<string>('');
  const [message, setMessage] = useState<string>('');
  const [busy, setBusy] = useState<boolean>(false);
  const loadHistory = entryOpen || historyOpen;

  useEffect(() => {
    if (!loadHistory || !sid) {
      return;
    }
    let live = true;
    setRows(null);
    setHistoryError('');
    api<{ rows: AssessmentRow[] }>('coach/assessments/history?student=' + sid)
      .then((result) => {
        if (live) {
          setRows(result.rows);
        }
      })
      .catch((error: Error) => {
        if (live) {
          setHistoryError(error.message);
        }
      });
    return () => {
      live = false;
    };
  }, [api, loadHistory, historyOpen, sid, version]);

  async function saveAssessment(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setMessage('');
    try {
      const { created } = await api<{ created: boolean }>('coach/assessments/create', {
        student: sid,
        day: data.get('day'),
        metric: data.get('metric'),
        unit: data.get('unit'),
        condition: data.get('condition') || '',
        note: data.get('note') || '',
        score: Number(data.get('score')),
      });
      setEntryOpen(false);
      setHistoryOpen(true);
      setMessage(created ? '测评已保存' : '相同成绩已记录，无需重复录入');
      onChanged();
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function changeAssessment(row: AssessmentRow, score?: number, note?: string): Promise<void> {
    const action = score === undefined ? 'delete' : 'update';
    setMessage('');
    await api('coach/assessments/' + action, {
      student: sid,
      day: row.day,
      metric: row.metric,
      unit: row.unit,
      condition: row.condition || '',
      expectedScore: row.score,
      expectedNote: row.note || '',
      score,
      ...(note !== undefined ? { note } : {}),
    });
    onChanged();
  }

  return (
    <div className="assessment-pane">
      <h3>体能测评</h3>
      <div className="inline-actions">
        <button
          type="button"
          className="alt"
          disabled={!sid || busy}
          aria-expanded={entryOpen}
          onClick={() => {
            setMessage('');
            setEntryOpen(!entryOpen);
          }}
        >
          录入测评
        </button>
        <button
          type="button"
          className="alt"
          disabled={!sid}
          aria-expanded={historyOpen}
          onClick={() => setHistoryOpen(!historyOpen)}
        >
          历次测评
        </button>
      </div>
      {entryOpen && (
        <Modal title="录入体能测评" variant="drawer" closeLabel="返回" close={() => setEntryOpen(false)}>
          <form className="tools assessment-drawer-form" aria-label="录入测评" onSubmit={saveAssessment}>
            <strong>{studentName}</strong>
            <div className="editor-row">
              <label>
                测评日期
                <input name="day" type="date" defaultValue={day} required disabled={busy} />
              </label>
              <label>
                测评项目
                <input
                  name="metric"
                  list="assessment-metrics"
                  placeholder="如立定跳远"
                  maxLength={80}
                  required
                  autoFocus
                  disabled={busy}
                />
                <datalist id="assessment-metrics">
                  {Array.from(new Set(rows?.map((row) => row.metric)), (metric) => (
                    <option key={metric} value={metric} />
                  ))}
                </datalist>
              </label>
              <label>
                成绩
                <input
                  name="score"
                  type="number"
                  step="any"
                  min={-scoreLimit}
                  max={scoreLimit}
                  required
                  disabled={busy}
                />
              </label>
              <label>
                单位（选填）
                <input name="unit" size={7} maxLength={24} placeholder="如 cm" disabled={busy} />
              </label>
              <label>
                测试条件（选填，不同条件不合并）
                <input
                  name="condition"
                  list="assessment-conditions"
                  maxLength={40}
                  placeholder="如 无摆臂原地"
                  disabled={busy}
                />
                <datalist id="assessment-conditions">
                  {Array.from(new Set(rows?.map((row) => row.condition).filter(Boolean)), (cond) => (
                    <option key={cond} value={cond} />
                  ))}
                </datalist>
              </label>
              <label>
                备注（选填）
                <input name="note" maxLength={120} placeholder="如 落地稳定" disabled={busy} />
              </label>
            </div>
            <div className="inline-actions">
              <button type="submit" disabled={busy}>
                保存测评
              </button>
            </div>
          </form>
        </Modal>
      )}
      {message && <output role="status">{message}</output>}
      {historyOpen && (
        historyError ? (
          <aside>{historyError}</aside>
        ) : rows ? (
          <History rows={rows} onUpdate={changeAssessment} onDelete={(row) => changeAssessment(row)} />
        ) : (
          <p>正在读取…</p>
        )
      )}
    </div>
  );
}
