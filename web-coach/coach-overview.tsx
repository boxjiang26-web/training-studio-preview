import React, { useEffect, useState } from 'react';
import type { ApiClient, CoachOverviewResponse as OverviewData } from '../shared/types';

type OverviewStudentRow = OverviewData['rosterToday'][number];

const STATUS_LABEL: Record<OverviewStudentRow['status'], string> = {
  completed: '已完成',
  pending: '待练',
  draft: '草稿未发',
  rest: '未排课',
};

interface CoachOverviewProps {
  api: ApiClient;
  today: string;
  version: number;
  selectedStudentId: number;
  onSelectStudent: (studentId: number, day?: string) => void;
}

export function CoachOverview({
  api,
  today,
  version,
  selectedStudentId,
  onSelectStudent,
}: CoachOverviewProps) {
  const [data, setData] = useState<OverviewData | null>(null);
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    let active = true;
    setError('');
    api<OverviewData>('coach/overview?day=' + today)
      .then((res) => {
        if (active) setData(res);
      })
      .catch((error: Error) => {
        if (active) {
          setData(null);
          setError(error.message);
        }
      });
    return () => {
      active = false;
    };
  }, [today, version]);

  if (error) return <aside role="alert">看板读取失败 · {error}</aside>;
  if (!data) return null;

  const alertCount =
    data.highRpeAlerts.length + (data.lowReadinessAlerts?.length || 0) + (data.painAlerts?.length || 0);

  return (
    <section className="overview-panel" aria-label="今日总览看板">
      <div className="overview-head">
        <div>
          <h2>今日工作台总览</h2>
          <small>
            {data.day} · 活跃学员 {data.totalStudents} 人
          </small>
        </div>
        <button type="button" className="alt" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? '收起今日明细' : '展开今日明细'}
        </button>
      </div>

      <div className="kpi-grid">
        <div className="kpi-card">
          <small>今日待练</small>
          <strong>{data.pendingToday}</strong>
        </div>
        <div className="kpi-card kpi-good">
          <small>今日已完成</small>
          <strong>{data.completedToday}</strong>
        </div>
        <div className={`kpi-card ${alertCount > 0 ? 'kpi-warn' : ''}`}>
          <small>疲劳 / 疼痛 / 状态预警</small>
          <strong>{alertCount}</strong>
        </div>
      </div>

      {data.highRpeAlerts.length > 0 && (
        <div className="alert-strip">
          <strong>近 7 日高 RPE 预警（≥9）：</strong>
          {data.highRpeAlerts.slice(0, 5).map((alert) => (
            <button
              type="button"
              key={`${alert.id}-${alert.day}`}
              className="alert-chip"
              onClick={() => onSelectStudent(alert.id, alert.day)}
            >
              {alert.name} · {alert.day.slice(5)} RPE {alert.rpe}
            </button>
          ))}
        </div>
      )}

      {(data.lowReadinessAlerts || []).length > 0 && (
        <div className="alert-strip readiness-strip">
          <strong>今日状态偏低预警：</strong>
          {(data.lowReadinessAlerts || []).slice(0, 5).map((alert) => (
            <button
              type="button"
              key={`r-${alert.id}-${alert.day}`}
              className="alert-chip"
              onClick={() => onSelectStudent(alert.id, alert.day)}
            >
              {alert.name} · 状态分 {alert.score}（睡 {alert.sleep} / 累 {alert.fatigue} / 酸 {alert.soreness}
              ）
            </button>
          ))}
        </div>
      )}

      {(data.painAlerts || []).length > 0 && (
        <div className="alert-strip pain-strip">
          <strong>近 7 日疼痛预警（≥4 分）：</strong>
          {(data.painAlerts || []).slice(0, 6).map((alert) => (
            <button
              type="button"
              key={`p-${alert.id}-${alert.day}`}
              className="alert-chip"
              onClick={() => onSelectStudent(alert.id, alert.day)}
            >
              {alert.name} · {alert.day.slice(5)} {alert.areas.join('、')}（疼痛 {alert.level}/10）
            </button>
          ))}
        </div>
      )}

      {expanded && (
        <div className="overview-roster">
          {data.rosterToday.length === 0 ? (
            <p>还没有活跃学员，请在左侧新建学员档案。</p>
          ) : (
            data.rosterToday.map((row) => (
              <button
                type="button"
                key={row.id}
                className={`overview-row status-${row.status} ${row.id === selectedStudentId ? 'is-selected' : ''}`}
                onClick={() => onSelectStudent(row.id, today)}
              >
                <span className="ov-name">{row.name}</span>
                <span className="ov-badge">{STATUS_LABEL[row.status]}</span>
                {row.rpe != null && <small>RPE {row.rpe}</small>}
                {row.volumeKg != null && <small>{row.volumeKg} kg</small>}
                {row.painLevel != null && (
                  <small className="ov-pain">
                    疼痛 {row.painLevel}/10{row.painAreas?.length ? `(${row.painAreas.join('、')})` : ''}
                  </small>
                )}
                {row.readinessScore != null && <small>状态 {row.readinessScore}</small>}
              </button>
            ))
          )}
        </div>
      )}
    </section>
  );
}
