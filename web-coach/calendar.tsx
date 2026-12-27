import type { ApiClient, CalendarResponse } from '../shared/types';
import React, { useEffect, useState } from 'react';

function shift(day: string, offset: number) {
  const d = new Date(day + 'T12:00:00');
  d.setDate(d.getDate() + offset);
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0'),
  ].join('-');
}
export function Calendar({
  api,
  sid,
  day,
  choose,
  postpone,
  version,
  today,
}: {
  api: ApiClient;
  sid: number;
  day: string;
  choose: (day: string) => void;
  postpone: () => void;
  version: number;
  today: string;
}) {
  const start = shift(day, -((new Date(day + 'T12:00:00').getDay() + 6) % 7));
  const [result, setResult] = useState<{ start: string; data: CalendarResponse }>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true,
      latest = 0;
    async function refresh() {
      const seq = ++latest;
      try {
        const data = await api<CalendarResponse>('calendar?day=' + start + '&student=' + sid);
        if (active && seq === latest) {
          setResult({ start, data });
          setError('');
        }
      } catch (e) {
        if (active && seq === latest) setError(e.message);
      }
    }
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      active = false;
      window.removeEventListener('focus', refresh);
    };
  }, [sid, start, version]);
  const data = result?.start === start ? result.data : null;
  return (
    <section className="calendar">
      <div className="cal-top">
        <div>
          <h2>周计划</h2>
          <small>
            {start} 至 {shift(start, 6)}
          </small>
        </div>
        <div className="week-actions">
          <button className="alt" onClick={() => choose(shift(day, -7))}>
            上一周
          </button>
          <button className="alt" onClick={() => choose(today)}>
            今天
          </button>
          <button className="alt" onClick={() => choose(shift(day, 7))}>
            下一周
          </button>
        </div>
      </div>
      {error && <aside role="alert">{error}</aside>}
      <div className="days">
        {Array.from({ length: 7 }, (_, i) => {
          const key = shift(start, i),
            entry = data?.days.find((s) => s.day === key);
          const completed = entry?.completed || entry?.rpe != null;
          const status = completed ? '已反馈'
            : entry?.dirty ? (entry.published ? '有新草稿' : '草稿') : '已发布';
          return (
            <button
              type="button"
              key={key}
              aria-label={`${key} 周${'一二三四五六日'[i]}，${entry ? entry.names.length + ' 个动作，' + status : data ? '未安排' : '读取中'}`}
              data-day={key}
              data-completed={Boolean(completed)}
              aria-current={today === key ? 'date' : undefined}
              aria-pressed={day === key}
              className={'tile ' + (entry ? 'scheduled' : '')}
              onClick={() => choose(key)}
            >
              <span>周{'一二三四五六日'[i]}</span>
              <b><span className="month-prefix">{key.slice(5, 7)}/</span>{key.slice(-2)}</b>
              <span className="summary">
                {entry ? entry.names.length + ' 个动作' : data ? '未安排' : '读取中…'}
              </span>
              {entry && <small>{status}</small>}
              <span className="day-mark" aria-hidden="true">
                {completed ? '已练' : entry?.dirty ? '草稿' : entry ? '已排' : data ? '—' : '…'}
              </span>
            </button>
          );
        })}
      </div>
      <div className="cal-top calendar-tools">
        <label>
          训练日期
          <input type="date" value={day} onChange={(e) => e.target.value && choose(e.target.value)} />
        </label>
        <button className="alt" onClick={postpone}>计划顺延/回退</button>
      </div>
    </section>
  );
}
