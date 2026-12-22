import React, { useEffect, useState } from 'react';
import type { AnalyticsResponse, AssessmentRow, MuscleComparison } from '../../shared/types';
import { api } from '../api';
import { Segments } from './controls';
import { ActivityRingSvg, HealthBarChart, HealthLineChart } from './health-charts';
import { groupRecords } from '../../shared/record-groups';
import { metricNames } from './personal-record';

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
  const [page, setPage] = useState(0);
  const groups = groupRecords(data.personalRecords);
  const pages = Math.ceil(groups.length / 3);
  const current = Math.min(page, Math.max(0, pages - 1));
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
      <div className="health-head">
        <h4>个人最佳</h4>
        <small>历史 · {groups.length} 个动作 · {data.personalRecords.length} 项</small>
      </div>
      {!data.personalRecords.length ? (
        <small>暂无个人纪录</small>
      ) : (
        <ul className="record-list">
          {groups.slice(current * 3, current * 3 + 3).map(({ exercise, records }) => (
            <li key={exercise}>
              <strong>{exercise}</strong>
              <div className="best-metrics">
                {records.map(record => (
                  <div key={record.kind}>
                    {metricNames[record.kind]} · <b>{record.value} {record.unit}</b>
                    <small>{record.day} · {record.delta == null ? '首次记录' : `+${record.delta} ${record.unit}`}</small>
                  </div>
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}
      {pages > 1 && (
        <div className="health-head">
          <button disabled={!current} onClick={() => setPage(current - 1)}>上一页</button>
          <small>{current + 1} / {pages}</small>
          <button disabled={current + 1 >= pages} onClick={() => setPage(current + 1)}>下一页</button>
        </div>
      )}
    </section>
  );
}

type MuscleMetric = 'sets' | 'volume' | 'duration';

function formatMuscleValue(row: { sets: number; volumeKg: number; durationSec: number }, metric: MuscleMetric): string {
  if (metric === 'sets') return `${row.sets} 组`;
  if (metric === 'volume') return `${row.volumeKg} kg`;
  return `${row.durationSec} 秒`;
}

function formatMuscleDelta(row: {
  sets: number;
  prevSets: number;
  setsDelta: number;
  volumeKg: number;
  prevVolumeKg: number;
  volumeDeltaPct: number | null;
  durationSec: number;
  prevDurationSec: number;
  durationDeltaSec: number;
}, metric: MuscleMetric): string {
  if (metric === 'sets') {
    if (!row.prevSets && row.sets > 0) return '上期 0';
    return row.setsDelta === 0 ? '持平' : `${row.setsDelta > 0 ? '+' : ''}${row.setsDelta} 组`;
  }
  if (metric === 'volume') {
    if (row.volumeDeltaPct == null) return row.volumeKg > 0 ? '上期 0' : '—';
    return row.volumeDeltaPct === 0 ? '持平' : `${row.volumeDeltaPct > 0 ? '+' : ''}${row.volumeDeltaPct}%`;
  }
  if (!row.prevDurationSec && row.durationSec > 0) return '上期 0';
  return row.durationDeltaSec === 0 ? '持平' : `${row.durationDeltaSec > 0 ? '+' : ''}${row.durationDeltaSec} 秒`;
}

function metricValue(row: { sets: number; volumeKg: number; durationSec: number }, metric: MuscleMetric): number {
  return metric === 'sets' ? row.sets : metric === 'volume' ? row.volumeKg : row.durationSec;
}

function MuscleComparisonCard({ data }: { data: AnalyticsResponse }) {
  const [metric, setMetric] = useState<MuscleMetric>('sets');
  const [openGroup, setOpenGroup] = useState<string>('');
  const groups = (data.muscleComparison ?? []).filter(
    (row) => row.sets > 0 || row.prevSets > 0 || row.volumeKg > 0 || row.durationSec > 0,
  );
  const activeMetric: MuscleMetric = metric === 'duration' && !data.hasTimedWork ? 'sets' : metric;
  const options: Array<[MuscleMetric, string]> = [
    ['sets', '有效组数'],
    ['volume', '总容量 (kg)'],
    ...(data.hasTimedWork ? [['duration', '静力/计时 (秒)'] as [MuscleMetric, string]] : []),
  ];
  const maxVal = Math.max(1, ...groups.map((row) => metricValue(row, activeMetric)));

  return (
    <section className="health-card muscle-card" aria-label="肌群横向对比">
      <div className="health-head">
        <h3>肌群横向对比</h3>
        <Segments<MuscleMetric> label="对比指标" value={activeMetric} onChange={setMetric} options={options} />
      </div>
      {!groups.length ? (
        <small>本期暂无已完成训练记录</small>
      ) : (
        <div className="muscle-bars">
          {groups.map((row: MuscleComparison) => {
            const value = metricValue(row, activeMetric);
            const pct = Math.round((value / maxVal) * 100);
            const expanded = openGroup === row.group;
            return (
              <div key={row.group} className="muscle-row">
                <button
                  type="button"
                  className="muscle-toggle"
                  aria-expanded={expanded}
                  onClick={() => setOpenGroup(expanded ? '' : row.group)}
                >
                  <span className="muscle-name">{row.group}</span>
                  <span className="muscle-bar-track">
                    <span className="muscle-bar-fill" style={{ width: `${pct}%` }} />
                  </span>
                  <b className="muscle-val">{formatMuscleValue(row, activeMetric)}</b>
                  <small className="muscle-delta">较上期 {formatMuscleDelta(row, activeMetric)}</small>
                </button>
                {expanded && row.exercises.length > 0 && (
                  <ul className="muscle-detail">
                    {row.exercises.map((ex) => (
                      <li key={ex.name}>
                        <span>{ex.name}</span>
                        <b>{formatMuscleValue(ex, activeMetric)}</b>
                        <small>{formatMuscleDelta(ex, activeMetric)}</small>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function SummaryCards({ data }: { data: AnalyticsResponse }) {
  const ring = data.weeklyRing;
  const divergences = data.divergenceAlerts ?? [];
  return (
    <>
      <div className="highlights">
        <h3>客观摘要</h3>
        {data.highlights.length ? (
          <ul>
            {data.highlights.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        ) : (
          <small>本期暂无训练变化摘要</small>
        )}
      </div>
      <MuscleComparisonCard data={data} />
      <div className="analytics-grid">
        <section className="health-card">
          <div className="health-head">
            <h3>本周训练闭环</h3>
            {data.streakWeeks > 0 ? (
              <span className="pill good">连续达标 {data.streakWeeks} 周</span>
            ) : (
              <span className="pill neutral">本周 {ring.completedSessions}/{ring.weeklyGoal} 次</span>
            )}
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
            label="课前状态分"
            unit="分"
            points={data.readinessSeries}
            domain={[1, 5]}
            accent="recovery"
          />
          {divergences.length > 0 && (
            <div className="alert-strip recovery">
              <b>主客观状态偏差</b>
              {divergences.map((row) => (
                <small key={row.day + row.kind}>
                  {row.day.slice(5)} · 主观 {row.score}/5 ·{' '}
                  {row.kind === 'overreporting'
                    ? `实绩承压（RPE ${row.rpe ?? '—'}${row.performanceDrop ? ' / 次数下滑' : ''}）`
                    : `实绩稳定（完成 ${Math.round(row.completion * 100)}%${row.newPr ? ' / 破 PR' : ''}）`}
                </small>
              ))}
            </div>
          )}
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
