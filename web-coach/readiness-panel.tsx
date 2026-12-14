import React, { useEffect, useState } from 'react';
import type { ApiClient } from '../shared/types';

interface ReadinessRow {
  day: string;
  sleep: number;
  fatigue: number;
  soreness: number;
  mood: number;
  note: string;
  score: number;
  updated: string;
}

export function CoachReadiness({ api, student, day }: { api: ApiClient; student: number; day: string }) {
  const [open, setOpen] = useState(false);
  const [history, setHistory] = useState<ReadinessRow[]>([]);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (!open || !student) return;
    let live = true;
    setErr('');
    api<{ history: ReadinessRow[] }>(`readiness?student=${student}&day=${day}`)
      .then((res) => {
        if (live) setHistory(res.history || []);
      })
      .catch((error: Error) => {
        if (live) setErr(error.message);
      });
    return () => {
      live = false;
    };
  }, [open, student, day]);

  return (
    <>
      <button type="button" className="alt" disabled={!student} onClick={() => setOpen(!open)}>
        {open ? '收起状态监控' : '状态监控'}
      </button>
      {open && (
        <div className="readiness-coach-box">
          {err ? (
            <aside>{err}</aside>
          ) : history.length === 0 ? (
            <small>这名学员还没有晨起状态记录。</small>
          ) : (
            history.slice(0, 7).map((item) => (
              <small key={item.day}>
                {item.day} · 综合 {item.score}（睡 {item.sleep} / 精 {item.fatigue} / 肌 {item.soreness} / 态{' '}
                {item.mood}）{item.note ? ' · ' + item.note : ''}
              </small>
            ))
          )}
        </div>
      )}
    </>
  );
}
