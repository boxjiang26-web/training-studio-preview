import React, { useEffect, useState } from 'react';
import type { AnalyticsResponse, AssessmentRow } from '../../shared/types';
import { api } from '../api';
import { Segments } from './controls';
import { ActivityRingSvg, HealthBarChart, HealthLineChart } from './health-charts';
import { PersonalRecord } from './personal-record';

type Range = AnalyticsResponse['range'];

interface PanelProps {
  student: number;
  today: string;
  version: number;
}

function Assessments({ rows }: { rows: AssessmentRow[] }) {
  if (!rows.length) return <small>本期暂无测评</small>;
  const previous = new Map<string, number>();
  const changes = rows.map((row) => {
    const key = JSON.stringify([row.metric, row.unit]);
    const last = previous.get(key);
    previous.set(key, row.score);
    return { ...row, key, delta: last == null ? null : Number((row.score - last).toPrecision(10)) };
  });

  return (
    <div className="scrolltable">
      <table className="health-table" aria-label="区间测评成绩变化">
        <thead>
          <tr>
            <th>日期</th>
            <th>项目</th>
            <th>成绩</th>
            <th>较上次</th>
          </tr>
        </thead>
        <tbody>
          {changes.reverse().map(({ day, key, metric, score, unit, delta }) => (
            <tr key={day + key}>
              <td>{day}</td>
              <td>{metric}</td>
              <td>
                {score} {unit}
              </td>
              <td>{delta == null ? '—' : `${delta > 0 ? '+' : ''}${delta} ${unit}`}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function StrengthCard({ data }: { data: AnalyticsResponse }) {
  const exercises = Array.from(new Set(data.e1rmSeries.map((point) => point.exercise)));
  const [choice, setChoice] = useState('');
  const exercise = exercises.includes(choice) ? choice : exercises[0];

  return (
    <section className="health-card">
      <h3>力量突破与个人 PR</h3>
      {exercises.length > 0 && (
        <label className="exercise-choice">
          负重动作
          <select value={exercise} onChange={(event) => setChoice(event.target.value)}>
            {exercises.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </label>
      )}
      <HealthLineChart
        key={exercise}
        label="Epley 预估 1RM"
        accent="strength"
        unit="kg"
        points={data.e1rmSeries.filter((point) => point.exercise === exercise)}
      />
      <h4>个人 PR 荣誉榜 · 全部历史</h4>
      {!data.personalRecords.length ? (
        <small>暂无个人纪录</small>
      ) : (
        <ul className="record-list">
          {data.personalRecords.map((record) => (
            <li key={JSON.stringify([record.exercise, record.kind])}>
              <PersonalRecord record={record} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function SummaryCards({ data }: { data: AnalyticsResponse }) {
  const ring = data.weeklyRing;
  return (
    <>
      <div className="highlights">
        <h3>亮点摘要</h3>
        {data.highlights.length ? (
          <ul>
            {data.highlights.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        ) : (
          <small>本期暂无亮点</small>
        )}
      </div>
      <div className="analytics-grid">
        <section className="health-card">
          <div className="health-head">
            <h3>本周训练闭环与连续达标</h3>
            <span className="pill good">Weekly Streak · 连续达标 {data.streakWeeks} 周</span>
          </div>
          <div className="weekly-rings">
            <ActivityRingSvg label="课次" percent={ring.sessionPct} innerPercent={ring.setPct} />
            <div>
              <small>
                {ring.weekStart} 至 {ring.weekEnd}
              </small>
              <p>
                已完成{' '}
                <b>
                  {ring.completedSessions} / {ring.weeklyGoal}
                </b>{' '}
                次
              </p>
              <p>
                完成{' '}
                <b>
                  {ring.completedSets} / {ring.plannedSets}
                </b>{' '}
                组 · {ring.setPct}%
              </p>
            </div>
          </div>
        </section>
        <section className="health-card">
          <h3>训练容量与 RPE 负荷</h3>
          <div className="load-charts">
            <HealthBarChart label="场次总吨位" unit="kg" points={data.volumeSeries} />
            <HealthLineChart
              label="RPE 负荷"
              unit=""
              points={data.rpeSeries}
              domain={[1, 10]}
              accent="orange"
            />
          </div>
        </section>
        <StrengthCard data={data} />
        <section className="health-card">
          <h3>晨起恢复、伤痛与体能测评</h3>
          <HealthLineChart
            label="晨起恢复分"
            unit="分"
            points={data.readinessSeries}
            domain={[1, 5]}
            accent="recovery"
          />
          <h4>疼痛时间线</h4>
          {!data.painHistory.length ? (
            <small>本期暂无疼痛记录</small>
          ) : (
            <ol className="pain-history">
              {[...data.painHistory].reverse().map((entry) => (
                <li key={entry.day}>
                  <time>{entry.day}</time>
                  <span className={entry.level >= 4 ? 'pill pain' : 'pill warn'}>
                    {entry.areas.join('、')} · {entry.level}/10
                  </span>
                  {entry.note && <small>{entry.note}</small>}
                </li>
              ))}
            </ol>
          )}
          <h4>区间测评成绩变化</h4>
          <Assessments rows={data.assessments} />
        </section>
      </div>
    </>
  );
}

export function StudentAnalyticsPanel({ student, today, version }: PanelProps) {
  const [range, setRange] = useState<Range>('week');
  const [data, setData] = useState<AnalyticsResponse>();
  const [error, setError] = useState('');

  useEffect(() => {
    let current = true;
    setError('');
    api<AnalyticsResponse>(`coach/student/analytics?student=${student}&range=${range}&day=${today}`)
      .then((result) => {
        if (current) setData(result);
      })
      .catch((reason: Error) => {
        if (current) setError(reason.message);
      });
    return () => {
      current = false;
    };
  }, [student, today, range, version]);

  return (
    <div className="student-analytics" role="region" aria-label="学员表现趋势">
      <div className="health-head">
        <h2>
          表现趋势 <small>截至 {today}</small>
        </h2>
        <Segments<Range>
          label="统计周期"
          value={range}
          onChange={setRange}
          options={[
            ['week', '周'],
            ['month', '月'],
            ['quarter', '季'],
            ['year', '年'],
          ]}
        />
      </div>
      {error ? (
        <aside role="alert">{error}</aside>
      ) : data?.range === range ? (
        <SummaryCards data={data} />
      ) : (
        <p role="status">正在读取训练记录…</p>
      )}
    </div>
  );
}
