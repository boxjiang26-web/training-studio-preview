import React, { useEffect, useState } from 'react';
import type { AnalyticsResponse, MuscleComparison } from '../../shared/types';
import { api } from '../api';
import { Segments } from './controls';
import {
  ActivityRingSvg,
  HealthBarChart,
  HealthLineChart,
  RadarComparisonSvg,
} from './health-charts';
import { groupRecords } from '../../shared/record-groups';
import { metricNames } from './personal-record';

type Range = AnalyticsResponse['range'];

interface PanelProps {
  student: number;
  today: string;
  version: number;
  onOpenReport?: () => void;
}

function phaseClass(tone: AnalyticsResponse['deduction']['phaseTone']): string {
  if (tone === 'good') return 'pill good';
  if (tone === 'warn') return 'pill warn';
  if (tone === 'info') return 'pill';
  return 'pill neutral';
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
      <div className="health-head">
        <h3>动作表现与个人里程碑</h3>
        <small>含力量、次数与维持时长</small>
      </div>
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
        <small>
          历史 · {groups.length} 个动作 · {data.personalRecords.length} 项
        </small>
      </div>
      {!data.personalRecords.length ? (
        <small>暂无个人纪录</small>
      ) : (
        <ul className="record-list">
          {groups.slice(current * 3, current * 3 + 3).map(({ exercise, records }) => (
            <li key={exercise}>
              <strong>{exercise}</strong>
              <div className="best-metrics">
                {records.map((record) => (
                  <div key={record.kind}>
                    {metricNames[record.kind]} · <b>{record.value} {record.unit}</b>
                    <small>
                      {record.day} · {record.delta == null ? '首次记录' : `+${record.delta} ${record.unit}`}
                    </small>
                  </div>
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}
      {pages > 1 && (
        <div className="health-head">
          <button disabled={!current} onClick={() => setPage(current - 1)}>
            上一页
          </button>
          <small>
            {current + 1} / {pages}
          </small>
          <button disabled={current + 1 >= pages} onClick={() => setPage(current + 1)}>
            下一页
          </button>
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

function formatMuscleDelta(
  row: {
    sets: number;
    prevSets: number;
    setsDelta: number;
    volumeKg: number;
    prevVolumeKg: number;
    volumeDeltaPct: number | null;
    durationSec: number;
    prevDurationSec: number;
    durationDeltaSec: number;
  },
  metric: MuscleMetric,
): string {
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

function prevMetricValue(
  row: { prevSets: number; prevVolumeKg: number; prevDurationSec: number },
  metric: MuscleMetric,
): number {
  return metric === 'sets' ? row.prevSets : metric === 'volume' ? row.prevVolumeKg : row.prevDurationSec;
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
  const maxVal = Math.max(
    1,
    ...groups.map((row) => Math.max(metricValue(row, activeMetric), prevMetricValue(row, activeMetric))),
  );
  const ratios = data.muscleRatios;

  return (
    <section className="health-card muscle-card" aria-label="肌群横向对比">
      <div className="health-head">
        <h3>肌群结构均衡对比（本期 vs 上期）</h3>
        <Segments<MuscleMetric> label="对比指标" value={activeMetric} onChange={setMetric} options={options} />
      </div>
      {ratios && (ratios.pushSets > 0 || ratios.pullSets > 0 || ratios.upperSets > 0 || ratios.lowerSets > 0) && (
        <div className="ratio-strip">
          <span className={ratios.pushPullStatus === '均衡' ? 'pill good' : 'pill warn'}>
            推/拉比 {ratios.pushPullRatio != null ? `${ratios.pushPullRatio}:1` : `${ratios.pushSets}/${ratios.pullSets}`} ·{' '}
            {ratios.pushPullStatus}
          </span>
          <span className={ratios.upperLowerStatus === '均衡' ? 'pill good' : 'pill warn'}>
            上/下肢比{' '}
            {ratios.upperLowerRatio != null ? `${ratios.upperLowerRatio}:1` : `${ratios.upperSets}/${ratios.lowerSets}`} ·{' '}
            {ratios.upperLowerStatus}
          </span>
          <span className="pill neutral">核心占比 {ratios.coreSharePct}%</span>
        </div>
      )}
      {!groups.length ? (
        <small>本期暂无已完成训练记录</small>
      ) : (
        <div className="muscle-bars">
          {groups.map((row: MuscleComparison) => {
            const value = metricValue(row, activeMetric);
            const prevVal = prevMetricValue(row, activeMetric);
            const pct = Math.round((value / maxVal) * 100);
            const prevPct = Math.round((prevVal / maxVal) * 100);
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
                  <span className="muscle-dual-track">
                    <span className="muscle-bar-track">
                      <span className="muscle-bar-fill" style={{ width: `${pct}%` }} />
                    </span>
                    {prevVal > 0 && (
                      <span className="muscle-bar-track prior-track">
                        <span className="muscle-bar-fill prior" style={{ width: `${prevPct}%` }} />
                      </span>
                    )}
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

function SummaryCards({ data, onOpenReport }: { data: AnalyticsResponse; onOpenReport?: () => void }) {
  const ring = data.weeklyRing;
  const deduction = data.deduction;
  const efficiencySeries = (data.loadSeries ?? [])
    .filter((pt) => pt.efficiency != null)
    .map((pt) => ({ day: pt.day, value: pt.efficiency as number }));

  return (
    <>
      {deduction && (
        <div className="synthesis-strip" role="region" aria-label="体能状态速览">
          <div className="synthesis-strip-main">
            <span className={phaseClass(deduction.phaseTone)}>{deduction.phaseLabel}</span>
            <div className="synthesis-chips">
              {deduction.evidenceTags.map((tag) => (
                <span key={tag} className="pill neutral">
                  {tag}
                </span>
              ))}
              {deduction.nonStrengthWins.slice(0, 2).map((win) => (
                <span key={win} className="pill good">
                  {win}
                </span>
              ))}
            </div>
          </div>
          {onOpenReport && (
            <button type="button" className="alt" onClick={onOpenReport}>
              可视化推演报告 / PDF ›
            </button>
          )}
        </div>
      )}

      <MuscleComparisonCard data={data} />

      <div className="analytics-grid">
        <section className="health-card" aria-label="多维体能自比雷达">
          <div className="health-head">
            <h3>多维体能自比</h3>
            <small>本期 vs 上期 · 不止看最大重量</small>
          </div>
          <RadarComparisonSvg axes={data.radar ?? []} />
          <div className="radar-scores">
            {(data.radar ?? []).map((axis) => {
              const diff = axis.current - axis.prior;
              return (
                <div key={axis.key} className="radar-score-pill">
                  <small>{axis.label}</small>
                  <b>{axis.current}</b>
                  <span className={diff > 0 ? 'delta-up' : diff < 0 ? 'delta-down' : ''}>
                    {diff === 0 ? '持平' : `${diff > 0 ? '+' : ''}${diff}`}
                  </span>
                </div>
              );
            })}
          </div>
        </section>

        <section className="health-card">
          <div className="health-head">
            <h3>本周训练闭环</h3>
            {data.streakWeeks > 0 ? (
              <span className="pill good">连续达标 {data.streakWeeks} 周</span>
            ) : (
              <span className="pill neutral">
                本周 {ring.completedSessions}/{ring.weeklyGoal} 次
              </span>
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
          <div className="health-head">
            <h3>训练容量、RPE 与负荷效率</h3>
            <small>同等强度产出越高 = 体能越稳</small>
          </div>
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
          <div className="efficiency-subchart">
            <HealthLineChart
              label="负荷效率指数（单位 RPE 产出）"
              unit=""
              points={efficiencySeries}
              accent="ring"
            />
          </div>
        </section>

        <StrengthCard data={data} />
      </div>
    </>
  );
}

export function StudentAnalyticsPanel({ student, today, version, onOpenReport }: PanelProps) {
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
        <SummaryCards data={data} onOpenReport={onOpenReport} />
      ) : (
        <p role="status">正在读取训练记录…</p>
      )}
    </div>
  );
}
