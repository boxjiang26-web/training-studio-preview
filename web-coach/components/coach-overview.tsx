import React, { useEffect, useState } from 'react';
import type { ApiClient, CoachOverviewResponse as OverviewData } from '../../shared/types';
import { Segments } from './controls';
import { ActivityRingSvg } from './health-charts';
import { PersonalRecord } from './personal-record';

interface CoachOverviewProps {
  api: ApiClient;
  today: string;
  version: number;
  selectedStudentId: number;
  onSelectStudent: (studentId: number, day: string) => void;
}

const statuses = {
  completed: ['已完成', 'good'],
  pending: ['待练', 'warn'],
  draft: ['草稿未发', ''],
  rest: ['未排课', 'neutral'],
};

function TodayRoster({
  data,
  selectedStudentId,
  onSelectStudent,
}: Pick<CoachOverviewProps, 'selectedStudentId' | 'onSelectStudent'> & { data: OverviewData }) {
  if (!data.rosterToday.length) return <p>请先新建学员档案。</p>;
  const lowReadiness = new Set(data.lowReadinessAlerts.map((row) => row.id));
  return (
    <div className="scrolltable">
      <table className="health-table" aria-label="今日训练明细">
        <thead>
          <tr>
            {['学员', '状态', '晨起恢复', 'RPE', '容量', '疼痛', '伤病标签'].map((title) => (
              <th key={title}>{title}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.rosterToday.map((row) => {
            const [status, tone] = statuses[row.status];
            return (
              <tr key={row.id} aria-current={row.id === selectedStudentId}>
                <td>
                  <button className="alt" onClick={() => onSelectStudent(row.id, data.day)}>
                    {row.name}
                  </button>
                </td>
                <td>
                  <span className={`pill ${tone}`}>{status}</span>
                </td>
                <td>
                  {row.readinessScore == null ? (
                    '—'
                  ) : (
                    <span className={lowReadiness.has(row.id) ? 'pill recovery' : 'pill good'}>
                      {row.readinessScore} / 5
                    </span>
                  )}
                </td>
                <td>
                  {row.rpe == null ? (
                    '—'
                  ) : (
                    <span className={row.rpe >= 9 ? 'pill warn' : 'pill neutral'}>{row.rpe}</span>
                  )}
                </td>
                <td>{row.volumeKg == null ? '—' : <span className="pill">{row.volumeKg} kg</span>}</td>
                <td>
                  {row.painLevel == null ? (
                    '—'
                  ) : (
                    <span className={row.painLevel >= 4 ? 'pill pain' : 'pill neutral'}>
                      {row.painAreas.join('、')} {row.painLevel}/10
                    </span>
                  )}
                </td>
                <td>
                  {row.injuryTags.length
                    ? row.injuryTags.map((tag) => (
                        <span className="injury-chip" key={tag}>
                          {tag}
                        </span>
                      ))
                    : '—'}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function CoachOverview({
  api,
  today,
  version,
  selectedStudentId,
  onSelectStudent,
}: CoachOverviewProps) {
  const [data, setData] = useState<OverviewData>();
  const [error, setError] = useState('');
  const [showAllRecords, setShowAllRecords] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [churnDays, setChurnDays] = useState<7 | 14 | 30>(7);

  useEffect(() => {
    let current = true;
    setError('');
    api<OverviewData>(`coach/overview?day=${today}&churnDays=${churnDays}`)
      .then((result) => {
        if (current) setData(result);
      })
      .catch((reason: Error) => {
        if (current) setError(reason.message);
      });
    return () => {
      current = false;
    };
  }, [api, today, version, churnDays]);

  if (!data) return error ? <aside role="alert">{error}</aside> : <p>正在读取总览…</p>;
  const { highRpeAlerts, painAlerts, lowReadinessAlerts, churnAlerts, recentPrs } = data;
  const divergenceAlerts = data.divergenceAlerts ?? [];
  const alertCount =
    highRpeAlerts.length +
    painAlerts.length +
    lowReadinessAlerts.length +
    churnAlerts.length +
    divergenceAlerts.length;
  const latest = recentPrs[0];
  const loading = data.churnDays !== churnDays;

  return (
    <div className="overview-panel" role="region" aria-label="今日总览看板">
      <div className="health-head">
        <h2>
          今日总览 <small>{today}</small>
        </h2>
        <button className="alt" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? '收起今日明细' : '展开今日明细'}
        </button>
      </div>
      <div className="kpi-grid">
        <section className="kpi-card">
          <h3>本周闭环率</h3>
          <ActivityRingSvg label="本周闭环率" percent={data.weeklyCompletionRate} />
          <small>活跃学员 {data.totalStudents} 人</small>
        </section>
        <section className="kpi-card">
          <h3>今日训练进度</h3>
          <strong className="kpi-progress">
            {data.completedToday} <span>· 待练 {data.pendingToday}</span>
          </strong>
          <small>已完成 {data.completedToday} · 待练 {data.pendingToday}</small>
        </section>
        <section className="kpi-card">
          <h3>重点风险预警</h3>
          <strong className={alertCount ? 'kpi-risk' : ''}>{loading ? '—' : alertCount}</strong>
          <small>断练、负荷、疼痛与状态</small>
        </section>
        <section className="kpi-card">
          <h3>近 7 日破 PR 喜报</h3>
          <strong className="kpi-pr">{recentPrs.length}</strong>
          <small>
            {latest ? `${latest.name} · ${latest.exercise} ${latest.value} ${latest.unit}` : '暂无新纪录'}
          </small>
        </section>
      </div>

      {expanded && (
        <section>
          <TodayRoster data={data} selectedStudentId={selectedStudentId} onSelectStudent={onSelectStudent} />
        </section>
      )}
      <section aria-label="断练与状态预警">
        <div className="health-head">
          <h3>断练流失预警</h3>
          <Segments<7 | 14 | 30>
            label="断练天数"
            value={churnDays}
            onChange={setChurnDays}
            options={[
              [7, '7天'],
              [14, '14天'],
              [30, '30天'],
            ]}
          />
        </div>
        <div className="alert-list" aria-live="polite">
          {error ? (
            <aside role="alert">{error}</aside>
          ) : loading ? (
            <small>正在更新…</small>
          ) : !churnAlerts.length ? (
            <small>暂无断练满 {churnDays} 天的学员</small>
          ) : (
            churnAlerts.map((row) => (
              <button key={row.id} className="pill warn" onClick={() => onSelectStudent(row.id, today)}>
                {row.name} · {row.lastDay ? `最后训练 ${row.lastDay}` : '尚未打卡'}
              </button>
            ))
          )}
        </div>
        {highRpeAlerts.length > 0 && (
          <div className="alert-strip warn">
            <b>近 7 日高 RPE ≥9</b>
            {highRpeAlerts.map((row) => (
              <button key={`${row.id}-${row.day}`} onClick={() => onSelectStudent(row.id, row.day)}>
                {row.name} · {row.day.slice(5)} · RPE {row.rpe}
              </button>
            ))}
          </div>
        )}
        {painAlerts.length > 0 && (
          <div className="alert-strip pain">
            <b>近 7 日疼痛 ≥4/10</b>
            {painAlerts.map((row) => (
              <button key={`${row.id}-${row.day}`} onClick={() => onSelectStudent(row.id, row.day)}>
                {row.name} · {row.day.slice(5)} · {row.areas.join('、')} {row.level}/10
              </button>
            ))}
          </div>
        )}
        {lowReadinessAlerts.length > 0 && (
          <div className="alert-strip recovery">
            <b>今日低状态</b>
            {lowReadinessAlerts.map((row) => (
              <button key={row.id} onClick={() => onSelectStudent(row.id, row.day)}>
                {row.name} · 恢复 {row.score}/5 · 睡眠 {row.sleep} / 疲劳 {row.fatigue} / 酸痛 {row.soreness}
              </button>
            ))}
          </div>
        )}
        {divergenceAlerts.length > 0 && (
          <div className="alert-strip recovery">
            <b>近 7 日主客观偏差</b>
            {divergenceAlerts.map((row) => (
              <button key={`${row.id}-${row.day}-${row.kind}`} onClick={() => onSelectStudent(row.id, row.day)}>
                {row.name} · {row.day.slice(5)} · 主观 {row.score}/5 ·{' '}
                {row.kind === 'overreporting' ? '实绩承压' : '实绩稳定'}
              </button>
            ))}
          </div>
        )}
      </section>
      <section aria-label="近期破 PR 学员喜报墙">
        <h3>近期破 PR 学员喜报墙</h3>
        {!latest ? (
          <small>近 7 日暂无新纪录</small>
        ) : (
          <div className="record-wall">
            {(showAllRecords ? recentPrs : recentPrs.slice(0, 4)).map((record) => (
              <button
                key={JSON.stringify([record.id, record.day, record.exercise, record.kind])}
                onClick={() => onSelectStudent(record.id, record.day)}
              >
                <b>{record.name}</b>
                <PersonalRecord record={record} />
              </button>
            ))}
          </div>
        )}
        {recentPrs.length > 4 && (
          <button aria-expanded={showAllRecords} onClick={() => setShowAllRecords(!showAllRecords)}>
            {showAllRecords ? '收起' : '查看全部 ' + recentPrs.length + ' 项纪录'}
          </button>
        )}
      </section>
    </div>
  );
}
