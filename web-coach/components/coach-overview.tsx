import React, { useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import type { ApiClient, CoachOverviewResponse as OverviewData } from '../../shared/types';
import { Segments } from './controls';
import { ActivityRingSvg } from './health-charts';
import { metricNames } from './personal-record';
import { IconChevronDown, IconChevronRight } from './icons';

export interface SelectStudentOptions {
  focusInspector?: boolean;
  focusRecorder?: boolean;
}

export interface CoachOverviewHandle {
  focusSelectedRow: () => void;
}

interface CoachOverviewProps {
  api: ApiClient;
  today: string;
  version: number;
  selectedStudentId: number;
  onSelectStudent: (studentId: number, day: string, options?: SelectStudentOptions) => void;
  overviewRef?: React.Ref<CoachOverviewHandle>;
}

type QueueFilter = 'all' | 'pending' | 'completed' | 'draft';

const statusLabels: Record<OverviewData['rosterToday'][number]['status'], string> = {
  completed: '已完成',
  pending: '待练',
  draft: '草稿未发',
  rest: '未排课',
};

const filterOptions: ReadonlyArray<readonly [QueueFilter, string]> = [
  ['all', '全部'],
  ['pending', '待练'],
  ['completed', '已完成'],
  ['draft', '草稿未发'],
];

export function CoachOverview({
  api,
  today,
  version,
  selectedStudentId,
  onSelectStudent,
  overviewRef,
}: CoachOverviewProps) {
  const [data, setData] = useState<OverviewData>();
  const [error, setError] = useState('');
  const [showAllRecords, setShowAllRecords] = useState(false);
  const [expanded, setExpanded] = useState(true);
  const [statusFilter, setStatusFilter] = useState<QueueFilter>('all');
  const [excludeRest, setExcludeRest] = useState(false);
  const [churnDays, setChurnDays] = useState<7 | 14 | 30>(7);
  const rowRefs = useRef(new Map<number, HTMLButtonElement>());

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

  const rosterToday = data?.rosterToday ?? [];
  const filteredRows = useMemo(() => {
    return rosterToday.filter((row) => {
      if (excludeRest && row.status === 'rest') return false;
      if (statusFilter !== 'all' && row.status !== statusFilter) return false;
      return true;
    });
  }, [rosterToday, excludeRest, statusFilter]);

  useImperativeHandle(
    overviewRef,
    () => ({
      focusSelectedRow() {
        const activeButton =
          rowRefs.current.get(selectedStudentId) ??
          (filteredRows[0] ? rowRefs.current.get(filteredRows[0].id) : undefined);
        activeButton?.focus();
      },
    }),
    [selectedStudentId, filteredRows],
  );

  if (!data || data.day !== today) return error ? <aside role="alert">{error}</aside> : <p className="muted-hint">正在读取总览…</p>;

  const { highRpeAlerts, painAlerts, churnAlerts, recentPrs } = data;
  const alertCount = highRpeAlerts.length + painAlerts.length + churnAlerts.length;
  const latest = recentPrs[0];
  const loading = data.churnDays !== churnDays;

  const { completedToday, pendingToday } = data;
  const scheduled = completedToday + pendingToday;
  const progress = scheduled ? Math.round(100 * completedToday / scheduled) : null;
  const drafts = rosterToday.filter((row) => row.status === 'draft').length;
  const shortcuts = [
    ...rosterToday.filter((row) => row.status === 'pending'),
    ...rosterToday.filter((row) => row.status === 'completed'),
  ].slice(0, 3);
  const restCount = rosterToday.filter((row) => row.status === 'rest').length;
  const filteredCompleted = filteredRows.filter((row) => row.status === 'completed').length;
  const filteredPending = filteredRows.filter((row) => row.status === 'pending').length;
  const validDenominator = filteredCompleted + filteredPending;
  const completionRateText = validDenominator > 0
    ? `${Math.round((filteredCompleted / validDenominator) * 100)}%`
    : '—';
  const filteredVolumeKg = filteredRows.reduce((sum, row) => sum + (row.volumeKg ?? 0), 0);
  const hasFilter = statusFilter !== 'all' || excludeRest;
  const excludedCount = rosterToday.length - filteredRows.length;

  function resetFilters() {
    setStatusFilter('all');
    setExcludeRest(false);
  }

  function handleQueueKeyDown(event: React.KeyboardEvent<HTMLTableSectionElement>, rowIndex: number) {
    const target = event.target as HTMLElement | null;
    if (!target || target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA') {
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const nextIndex = event.key === 'ArrowDown'
        ? Math.min(filteredRows.length - 1, rowIndex + 1)
        : Math.max(0, rowIndex - 1);
      if (nextIndex !== rowIndex && filteredRows[nextIndex]) {
        event.preventDefault();
        const nextRow = filteredRows[nextIndex];
        onSelectStudent(nextRow.id, data!.day, { focusInspector: false });
        requestAnimationFrame(() => rowRefs.current.get(nextRow.id)?.focus());
      }
      return;
    }
    if (event.key === 'Enter' && filteredRows[rowIndex]) {
      event.preventDefault();
      onSelectStudent(filteredRows[rowIndex].id, data!.day, { focusInspector: true });
    }
  }

  return (
    <div className="overview-panel" role="region" aria-label="今日总览看板">
      <section className="today-progress" aria-label="今日训练进展">
        <div>
          <h2>今日训练进展</h2>
          <p>已完成 {completedToday} 人 · 待练 {pendingToday} 人 · 草稿 {drafts} 人</p>
          {progress == null && <small>当日暂无待执行计划</small>}
          <div className="inline-actions">
            {shortcuts.map((row) => (
              <button
                type="button"
                key={row.id}
                className="alt"
                disabled={Boolean(error)}
                onClick={() => onSelectStudent(row.id, today, { focusRecorder: true })}
              >
                {row.name} · {row.status === 'pending' ? '进入代记' : '查看记录'}
              </button>
            ))}
          </div>
        </div>
        <div className="today-ring">
          <ActivityRingSvg
            label="当日训练完成率"
            dualTicks
            percent={progress ?? 0}
            centerValue={progress == null ? '—' : progress + '%'}
          />
          <small>当日训练完成率</small>
        </div>
      </section>
      <div className="health-head overview-topbar">
        <h2>
          今日队列 <small>{today}</small>
        </h2>
        <button
          type="button"
          className="detail-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? '收起今日明细' : '展开今日明细'}
          <IconChevronDown size={16} />
        </button>
      </div>

      <div className="reconcile-strip" aria-label="实时筛选汇总">
        <div className="reconcile-metric reconcile-ring">
          <ActivityRingSvg label="本周闭环率" percent={data.weeklyCompletionRate} />
          <div>
            <small>本周闭环</small>
            <strong>{data.weeklyCompletionRate}%</strong>
            <small>活跃 {data.totalStudents} 人</small>
          </div>
        </div>
        <div className="reconcile-metric">
          <small>当前显示</small>
          <strong className="metric-shown">{filteredRows.length} / {rosterToday.length} 人</strong>
          <small>已练 {filteredCompleted} · 待练 {filteredPending}</small>
        </div>
        <div className="reconcile-metric">
          <small>筛选完课率</small>
          <strong className="metric-rate">{completionRateText}</strong>
          <small>{validDenominator > 0 ? `有效分母 ${validDenominator} 人` : '当前无应练项'}</small>
        </div>
        <div className="reconcile-metric">
          <small>筛选已录容量</small>
          <strong className="metric-volume">{Math.round(filteredVolumeKg).toLocaleString('zh-CN')} kg</strong>
          <small>{latest ? `近 7 日突破 ${recentPrs.length} 项` : '近 7 日暂无突破'}</small>
        </div>
        <div className="reconcile-metric">
          <small>重点提醒</small>
          <strong className={alertCount ? 'kpi-risk' : ''}>{loading ? '—' : alertCount} 条</strong>
          <small>断练 / RPE / 疼痛</small>
        </div>
      </div>

      {expanded && (
        <div className="queue-section">
          <div className="queue-toolbar">
            <div className="queue-filters" role="group" aria-label="今日队列筛选">
              {filterOptions.map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={statusFilter === key ? 'filter-chip is-active' : 'filter-chip'}
                  aria-pressed={statusFilter === key}
                  onClick={() => setStatusFilter(key)}
                >
                  {label}
                </button>
              ))}
              <button
                type="button"
                className={excludeRest ? 'filter-chip is-active' : 'filter-chip'}
                aria-pressed={excludeRest}
                onClick={() => setExcludeRest(!excludeRest)}
              >
                排除未排课{restCount > 0 ? ` (${restCount})` : ''}
              </button>
            </div>
            {hasFilter && (
              <div className="exclusion-bar" role="status">
                <span>
                  {excludeRest && statusFilter === 'all'
                    ? `已排除 ${excludedCount} 人（未排课）`
                    : `已筛选隐藏 ${excludedCount} 人`}
                </span>
                <button type="button" className="link-btn" onClick={resetFilters}>
                  恢复全部
                </button>
              </div>
            )}
          </div>

          {!rosterToday.length ? (
            <p className="muted-hint">请先新建学员档案。</p>
          ) : !filteredRows.length ? (
            <div className="queue-empty" role="status">
              <span>当前筛选条件下没有匹配的学员。</span>
              <button type="button" className="alt" onClick={resetFilters}>
                重置筛选
              </button>
            </div>
          ) : (
            <div className="scrolltable">
              <table className="health-table queue-table" aria-label="今日训练明细">
                <thead>
                  <tr>
                    <th>学员</th>
                    <th>状态</th>
                    <th className="num-col">RPE</th>
                    <th className="num-col">容量</th>
                    <th>疼痛</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRows.map((row, idx) => {
                    const selected = row.id === selectedStudentId;
                    return (
                      <tr
                        key={row.id}
                        aria-current={selected ? 'true' : undefined}
                        onKeyDown={(event) => handleQueueKeyDown(event as unknown as React.KeyboardEvent<HTMLTableSectionElement>, idx)}
                      >
                        <td className="student-cell">
                          <button
                            ref={(node) => {
                              if (node) rowRefs.current.set(row.id, node);
                              else rowRefs.current.delete(row.id);
                            }}
                            type="button"
                            className="queue-row-btn"
                            title={row.name}
                            onClick={() => onSelectStudent(row.id, data.day, { focusInspector: false })}
                          >
                            <span className="queue-student-name">{row.name}</span>
                            {(row.goalTags ?? []).map((tag) => (
                              <span key={tag} className="goal-tag-chip">{tag}</span>
                            ))}
                            {row.primaryGoal && (
                              <span className="goal-note-inline" title={row.primaryGoal}>{row.primaryGoal}</span>
                            )}
                          </button>
                        </td>
                        <td>
                          <span className="status-cell">
                            <span className={`status-dot is-${row.status}`} aria-hidden="true" />
                            <span>{statusLabels[row.status]}</span>
                          </span>
                        </td>
                        <td className={`num-col${row.rpe != null && row.rpe >= 9 ? ' num-warn' : ''}`}>
                          {row.rpe == null ? '—' : row.rpe}
                        </td>
                        <td className="num-col">
                          {row.volumeKg == null ? '—' : `${row.volumeKg} kg`}
                        </td>
                        <td className={row.painLevel != null && row.painLevel >= 4 ? 'num-danger' : 'text-muted'}>
                          {row.painLevel == null ? '—' : `${row.painAreas.join('、')} ${row.painLevel}/10`}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <div className="overview-signals">
        <div className="overview-alerts" role="region" aria-label="断练与状态预警">
          <div className="health-head">
            <h3>断练提醒</h3>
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
                <button
                  key={row.id}
                  type="button"
                  className="signal-chip is-warn"
                  onClick={() => onSelectStudent(row.id, today, { focusInspector: true })}
                >
                  {row.name} · {row.lastDay ? `最后训练 ${row.lastDay}` : '尚未打卡'}
                </button>
              ))
            )}
          </div>
          {highRpeAlerts.length > 0 && (
            <div className="alert-strip warn">
              <b>近 7 日高 RPE ≥9</b>
              {highRpeAlerts.map((row) => (
                <button
                  key={`${row.id}-${row.day}`}
                  type="button"
                  onClick={() => onSelectStudent(row.id, row.day, { focusInspector: true })}
                >
                  {row.name} · {row.day.slice(5)} · RPE {row.rpe}
                </button>
              ))}
            </div>
          )}
          {painAlerts.length > 0 && (
            <div className="alert-strip pain">
              <b>近 7 日疼痛 ≥4/10</b>
              {painAlerts.map((row) => (
                <button
                  key={`${row.id}-${row.day}`}
                  type="button"
                  onClick={() => onSelectStudent(row.id, row.day, { focusInspector: true })}
                >
                  {row.name} · {row.day.slice(5)} · {row.areas.join('、')} {row.level}/10
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="overview-records" role="region" aria-label="近期破 PR 学员喜报墙">
          <div className="health-head">
            <h3>近期个人纪录</h3>
            {recentPrs.length > 4 && (
              <button
                type="button"
                className="detail-toggle"
                aria-expanded={showAllRecords}
                onClick={() => setShowAllRecords(!showAllRecords)}
              >
                {showAllRecords ? '收起' : '查看全部 ' + recentPrs.length + ' 项纪录'}
                <IconChevronDown size={16} />
              </button>
            )}
          </div>
          {!latest ? (
            <small>近 7 日暂无新纪录</small>
          ) : (
            <div className="record-wall">
              {(showAllRecords ? recentPrs : recentPrs.slice(0, 4)).map((record) => (
                <button
                  key={JSON.stringify([record.id, record.day, record.exercise, record.kind])}
                  type="button"
                  onClick={() => onSelectStudent(record.id, record.day, { focusInspector: true })}
                >
                  <span className="record-who">
                    <b>{record.name}</b>
                    <time dateTime={record.day} title={record.day}>{record.day.slice(5)}</time>
                  </span>
                  <span className="record-what">
                    <b>{record.exercise}</b>
                    <small>{metricNames[record.kind]} · {record.value} {record.unit}</small>
                  </span>
                  <span className="record-change">
                    {record.delta == null ? '首次记录' : `+${record.delta} ${record.unit}`}
                  </span>
                  <IconChevronRight size={15} />
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
