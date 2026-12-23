import React, { useEffect, useRef, useState } from 'react';
import type {
  ApiClient,
  ReportRecipient,
  StageSummary,
  StageSummaryCandidatesResponse,
} from '../../shared/types';

interface StageSummaryDialogProps {
  api: ApiClient;
  studentId: number;
  studentName: string;
  day: string;
}

function shiftDate(day: string, delta: number): string {
  const date = new Date(day + 'T12:00:00Z');
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}

export function StageSummaryDialog({ api, studentId, studentName, day }: StageSummaryDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [startDay, setStartDay] = useState(() => shiftDate(day, -29));
  const [endDay, setEndDay] = useState(day);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [data, setData] = useState<StageSummaryCandidatesResponse | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [recipient, setRecipient] = useState<ReportRecipient>('student');
  const [explanation, setExplanation] = useState('');
  const [nextStep, setNextStep] = useState('');
  const [activeSummary, setActiveSummary] = useState<StageSummary | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    setEndDay(day);
    setStartDay(shiftDate(day, -29));
  }, [day, studentId]);

  useEffect(() => {
    if (!open) return;
    dialog.current?.showModal();
    void loadCandidates();
  }, [open, studentId]);

  async function loadCandidates(start = startDay, end = endDay) {
    if (!studentId || !start || !end || end < start) return;
    setLoading(true);
    setError('');
    setNotice('');
    try {
      const res = await api<StageSummaryCandidatesResponse>(
        `coach/stage-summary/candidates?student=${studentId}&start=${start}&end=${end}`,
      );
      setData(res);
      setRecipient(res.defaultRecipient);
      const defaults = res.candidates.filter((item) => item.comparable).slice(0, 5).map((item) => item.key);
      setSelected(defaults.length ? defaults : res.candidates.slice(0, 3).map((item) => item.key));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  function toggleKey(key: string) {
    setSelected((prev) => (prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key]));
  }

  async function createSummary(event: React.FormEvent) {
    event.preventDefault();
    if (busy || !studentId) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const created = await api<StageSummary>('coach/stage-summary/create', {
        student: studentId,
        startDay,
        endDay,
        recipient,
        selectedKeys: selected,
        explanation: explanation.trim(),
        nextStep: nextStep.trim(),
      });
      setActiveSummary(created);
      setNotice('阶段训练摘要已确认保存（未自动外发，请手动复制发给指定接收人）');
      await loadCandidates(startDay, endDay);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function copyText(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setNotice('已复制到剪贴板，可在微信中私发给接收对象');
    } catch {
      setNotice('自动复制失败，请手动全选下方摘要文本复制');
    }
  }

  async function removeSummary(id: string) {
    if (!window.confirm('删除这条已保存的阶段训练摘要？')) return;
    setBusy(true);
    setError('');
    try {
      await api('coach/stage-summary/delete', { id, student: studentId });
      if (activeSummary?.id === id) setActiveSummary(null);
      await loadCandidates(startDay, endDay);
      setNotice('已删除该条阶段摘要');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" className="alt" disabled={!studentId} onClick={() => setOpen(true)}>
        阶段训练摘要
      </button>

      {open && (
        <dialog
          ref={dialog}
          className="desk"
          aria-label="阶段训练摘要"
          onCancel={() => {
            if (!busy) setOpen(false);
          }}
        >
          <div className="deskhead">
            <h2>{studentName} · 阶段训练摘要</h2>
            <button type="button" className="alt" disabled={busy} onClick={() => setOpen(false)}>
              关闭
            </button>
          </div>

          <div className="editor-row">
            <label>
              开始日期
              <input type="date" value={startDay} onChange={(e) => setStartDay(e.target.value)} />
            </label>
            <label>
              结束日期
              <input type="date" value={endDay} onChange={(e) => setEndDay(e.target.value)} />
            </label>
            <button
              type="button"
              className="alt"
              disabled={loading || !startDay || !endDay || endDay < startDay}
              onClick={() => void loadCandidates(startDay, endDay)}
            >
              {loading ? '加载中…' : '筛选区间记录'}
            </button>
          </div>

          {data?.isMinor && (
            <aside role="note" className="minor-alert">
              未成年学员：默认仅私发给家长/监护人，不公开、不自动外发。请先确认下方接收对象。
            </aside>
          )}

          {error && <aside role="alert">{error}</aside>}
          {notice && <output role="status" className="status-banner">{notice}</output>}

          {data && (
            <form onSubmit={createSummary}>
              <div className="editor-row" style={{ marginTop: 8 }}>
                <label>
                  确认接收对象
                  <select
                    aria-label="确认接收对象"
                    value={recipient}
                    onChange={(e) => setRecipient(e.target.value as ReportRecipient)}
                  >
                    <option value="guardian">家长 / 监护人（私发）</option>
                    <option value="student">学员本人（私发）</option>
                  </select>
                </label>
              </div>

              <h3>选取客观记录（已选 {selected.length} 项）</h3>
              {!data.candidates.length ? (
                <p>该区间内暂无正式提交的训练实绩或测评成绩。</p>
              ) : (
                <div className="candidate-list">
                  {data.candidates.map((item) => {
                    const checked = selected.includes(item.key);
                    return (
                      <label key={item.key} className={`candidate-row ${checked ? 'is-selected' : ''}`}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleKey(item.key)}
                        />
                        <div className="candidate-body">
                          <div className="candidate-head">
                            <strong>
                              {item.name}
                              {item.condition ? `（${item.condition}）` : ''}
                            </strong>
                            <span className={`pill ${item.comparable ? 'good' : ''}`}>
                              {item.comparable ? `可对比 · ${item.count} 次` : '单次记录'}
                            </span>
                          </div>
                          <small>{item.comparisonText}</small>
                        </div>
                      </label>
                    );
                  })}
                </div>
              )}

              <label style={{ display: 'grid', marginTop: 10 }}>
                教练解释（客观说明变化与观察）
                <textarea
                  aria-label="教练解释"
                  maxLength={500}
                  placeholder="例如：本阶段同条件纵跳表现有改善，起跳节奏更稳"
                  value={explanation}
                  onChange={(e) => setExplanation(e.target.value)}
                />
              </label>

              <label style={{ display: 'grid', marginTop: 8 }}>
                下阶段建议（重点观察或后续安排）
                <textarea
                  aria-label="下阶段建议"
                  maxLength={500}
                  placeholder="例如：下阶段重点观察落地稳定性，暂不盲目加量"
                  value={nextStep}
                  onChange={(e) => setNextStep(e.target.value)}
                />
              </label>

              <div className="editor-row" style={{ marginTop: 10 }}>
                <button
                  type="submit"
                  disabled={busy || (!selected.length && !explanation.trim() && !nextStep.trim())}
                >
                  {busy ? '生成中…' : '人工确认并生成摘要'}
                </button>
              </div>
            </form>
          )}

          {activeSummary && (
            <section className="summary-preview" aria-label="阶段摘要预览">
              <div className="record-toolbar">
                <h3>
                  已确认摘要 · 接收人：
                  {activeSummary.recipient === 'guardian' ? '家长/监护人' : '学员本人'}
                </h3>
                <button type="button" onClick={() => void copyText(activeSummary.summaryText)}>
                  一键复制（私发微信）
                </button>
              </div>
              <pre className="summary-text-box">{activeSummary.summaryText}</pre>
            </section>
          )}

          {data && data.summaries.length > 0 && (
            <details style={{ marginTop: 12 }}>
              <summary>历史阶段摘要（{data.summaries.length} 条）</summary>
              <div className="candidate-list">
                {data.summaries.map((item) => (
                  <div key={item.id} className="crud-box">
                    <div className="record-toolbar">
                      <strong>
                        {item.startDay} 至 {item.endDay} ·{' '}
                        {item.recipient === 'guardian' ? '发给监护人' : '发给学员本人'}
                      </strong>
                      <div className="editor-row">
                        <button type="button" className="alt" onClick={() => setActiveSummary(item)}>
                          查看
                        </button>
                        <button type="button" className="alt" onClick={() => void copyText(item.summaryText)}>
                          复制
                        </button>
                        <button type="button" className="danger" disabled={busy} onClick={() => void removeSummary(item.id)}>
                          删除
                        </button>
                      </div>
                    </div>
                    <small>{item.explanation || item.nextStep || '含 ' + item.items.length + ' 项客观记录'}</small>
                  </div>
                ))}
              </div>
            </details>
          )}
        </dialog>
      )}
    </>
  );
}
