import { useChartMotion } from './chart-motion';
import React, { useId, useState } from 'react';
import type {
  SynthesisAssessment,
  SynthesisLoadPoint,
  SynthesisRadarAxis,
  TrendPoint,
} from '../../shared/types';

interface RingProps {
  label: string;
  percent: number;
  innerPercent?: number;
}

export function ActivityRingSvg({ label, percent, innerPercent }: RingProps) {
  const { ref, counter } = useChartMotion<SVGSVGElement>(label + ':' + (innerPercent ?? ''), 760, percent);

  function ring(radius: number, value: number, color: string) {
    return (
      <g fill="none" stroke={color} strokeWidth="9" transform="rotate(-90 60 60)">
        <circle cx="60" cy="60" r={radius} strokeOpacity=".17" />
        {value > 0 && (
          <circle
            cx="60"
            cy="60"
            r={radius}
            pathLength="100"
            strokeDasharray="100 100"
            style={{ strokeDashoffset: `calc(100px - ${Math.min(value, 100)}px * var(--chart-progress, 1))` }}
            strokeLinecap="round"
          />
        )}
      </g>
    );
  }

  const detail = innerPercent == null ? '' : `，组数 ${innerPercent}%`;
  return (
    <svg
      ref={ref}
      className="activity-ring"
      role="img"
      aria-label={`${label} ${percent}%${detail}`}
      viewBox="0 0 120 120"
    >
      {ring(54, percent, 'var(--accent-ring)')}
      {innerPercent != null && ring(42, innerPercent, 'var(--accent-strength)')}
      <text
        ref={counter}
        x="60"
        y="61"
        textAnchor="middle"
        dominantBaseline="central"
        fill="var(--text-primary)"
        fontWeight="700"
        fontSize={innerPercent == null ? 26 : 21}
      >
        {percent + '%'}
      </text>
    </svg>
  );
}

interface ChartProps {
  label: string;
  points: TrendPoint[];
  unit: string;
}

interface LineProps extends ChartProps {
  accent: 'orange' | 'strength' | 'recovery' | 'ring';
  domain?: [number, number];
}

const numberFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
const width = 336;
const height = 116;
const inset = 8;

function TrendChart({
  label,
  points,
  unit,
  accent,
  domain,
}: ChartProps & {
  accent: LineProps['accent'] | 'volume';
  domain?: [number, number];
}) {
  const gradient = useId();
  const series = points.map((point) => point.day + '=' + point.value).join(',');
  const { ref } = useChartMotion<SVGSVGElement>(series, 560);
  const [selectedDay, setSelectedDay] = useState<string>();
  if (points.length === 0) {
    return (
      <figure className="health-chart">
        <figcaption>{label}</figcaption>
        <p className="chart-empty">本期暂无记录</p>
      </figure>
    );
  }

  const isBar = accent === 'volume';
  const color = `var(--accent-${accent})`;
  const values = points.map((point) => point.value);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const min = domain?.[0] ?? (isBar ? 0 : low === high ? Math.max(0, low - 1) : low);
  const max = domain?.[1] ?? (isBar ? Math.max(high, 1) : low === high ? high + 1 : high);
  const last = points.length - 1;
  const slot = (width - 2 * inset) / (isBar ? points.length : Math.max(last, 1));
  const barWidth = Math.min(38, slot * 0.72);
  const positions = points.map(({ value }, index) => ({
    x: last === 0 ? width / 2 : inset + (index + (isBar ? 0.5 : 0)) * slot,
    y: inset + ((height - 2 * inset) * (max - value)) / (max - min),
  }));
  const selected = points.findIndex((point) => point.day === selectedDay);
  const index = selected < 0 ? last : selected;
  const active = points[index];
  const readout = `${numberFormat.format(active.value)} ${unit}`.trim();

  function select(next: number) {
    setSelectedDay(points[Math.min(last, Math.max(0, next))].day);
  }

  function pointAt(event: React.MouseEvent<SVGSVGElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = ((event.clientX - bounds.left) * width) / bounds.width;
    select(Math.round((x - positions[0].x) / slot));
  }

  function onKeyDown(event: React.KeyboardEvent<SVGSVGElement>) {
    const keys: Record<string, number> = {
      ArrowRight: index + 1,
      ArrowUp: index + 1,
      ArrowLeft: index - 1,
      ArrowDown: index - 1,
      Home: 0,
      End: last,
    };
    if (Object.hasOwn(keys, event.key)) {
      event.preventDefault();
      select(keys[event.key]);
    }
  }

  const line = isBar
    ? ''
    : positions
        .map(({ x, y }, i) => {
          if (!i) return `M ${x} ${y}`;
          const previous = positions[i - 1];
          const mid = (previous.x + x) / 2;
          return `C ${mid} ${previous.y} ${mid} ${y} ${x} ${y}`;
        })
        .join(' ');

  return (
    <figure className="health-chart">
      <figcaption>
        <span>{label}</span>
        <time>{active.day}</time>
        <strong>{readout}</strong>
      </figcaption>
      <div className="chart-body">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          ref={ref}
          role="slider"
          aria-label={label}
          aria-valuemin={1}
          aria-valuemax={points.length}
          aria-valuenow={index + 1}
          aria-valuetext={`${active.day} · ${readout}`}
          tabIndex={0}
          onPointerMove={pointAt}
          onClick={pointAt}
          onKeyDown={onKeyDown}
        >
          {[inset, height / 2, height - inset].map((y) => (
            <line key={y} x1="0" x2={width} y1={y} y2={y} stroke="var(--border-subtle)" />
          ))}
          {isBar ? (
            positions.map(({ x, y }, i) => {
              const delay = (0.24 * i) / Math.max(1, last);
              const bottom = height - inset;
              const barHeight = bottom - y;
              const radius = Math.min(5, barWidth / 2, barHeight);
              return (
                <path
                  key={points[i].day}
                  className="chart-bar"
                  style={{
                    transform: `scaleY(clamp(0, (var(--chart-progress, 1) - ${delay}) / ${1 - delay}, 1))`,
                  }}
                  fill={color}
                  opacity={i === index ? 1 : 0.48}
                  d={`M ${x - barWidth / 2} ${bottom} v ${radius - barHeight}
                    q 0 ${-radius} ${radius} ${-radius} h ${barWidth - 2 * radius}
                    q ${radius} 0 ${radius} ${radius} V ${bottom} Z`}
                />
              );
            })
          ) : (
            <>
              <defs>
                <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
                  <stop stopColor={color} stopOpacity=".25" />
                  <stop offset="1" stopColor={color} stopOpacity=".02" />
                </linearGradient>
              </defs>
              {last > 0 && (
                <g className="chart-trace">
                  <path d={`${line} V ${height - inset} H ${inset} Z`} fill={`url(#${gradient})`} />
                  <path d={line} stroke={color} strokeWidth="2.5" fill="none" />
                  {points.length <= 32 &&
                    positions.map(({ x, y }, i) => (
                      <circle key={points[i].day} cx={x} cy={y} r="3" fill={color} />
                    ))}
                </g>
              )}
            </>
          )}
          <g className={last === 0 && !isBar ? 'chart-single' : 'chart-marker'}>
            <line
              x1={positions[index].x}
              x2={positions[index].x}
              y1="0"
              y2={height - inset}
              stroke="var(--text-secondary)"
              strokeDasharray="3 4"
              opacity=".65"
            />
            <circle className="chart-halo" cx={positions[index].x} cy={positions[index].y} r="10" fill={color} />
            <circle
              cx={positions[index].x}
              cy={positions[index].y}
              r="5"
              fill={color}
              stroke="var(--bg-card)"
              strokeWidth="2"
            />
          </g>
        </svg>
        <div className="chart-axis">
          <span>{numberFormat.format(max)}</span>
          <span>{numberFormat.format(min)}</span>
        </div>
      </div>
      <div className="chart-dates">
        <span>{points[0].day.slice(5)}</span>
        {last > 0 && <span>{points[last].day.slice(5)}</span>}
      </div>
    </figure>
  );
}

export function HealthBarChart(props: ChartProps) {
  return <TrendChart {...props} accent="volume" />;
}

export function HealthLineChart(props: LineProps) {
  return <TrendChart {...props} />;
}

export function RadarComparisonSvg({ axes }: { axes: SynthesisRadarAxis[] }) {
  const cx = 140;
  const cy = 122;
  const radius = 84;
  const count = axes.length || 5;

  function vertex(index: number, value: number): [number, number] {
    const angle = -Math.PI / 2 + (index * 2 * Math.PI) / count;
    const dist = (Math.max(0, Math.min(100, value)) / 100) * radius;
    return [cx + Math.cos(angle) * dist, cy + Math.sin(angle) * dist];
  }

  const rings = [25, 50, 75, 100];
  const currentPts = axes.map((axis, i) => vertex(i, axis.current).join(',')).join(' ');
  const priorPts = axes.map((axis, i) => vertex(i, axis.prior).join(',')).join(' ');
  const summaryLabel = axes.map((a) => `${a.label}${a.current}`).join('，');

  return (
    <div className="radar-wrap">
      <svg
        className="radar-svg"
        viewBox="0 0 280 244"
        role="img"
        aria-label={`五维体能自比雷达：${summaryLabel}`}
      >
        {rings.map((level) => (
          <polygon
            key={level}
            points={axes.map((_, i) => vertex(i, level).join(',')).join(' ')}
            fill="none"
            stroke="var(--border-subtle)"
            strokeWidth="1"
          />
        ))}
        {axes.map((axis, i) => {
          const [x, y] = vertex(i, 100);
          const [lx, ly] = vertex(i, 124);
          const anchor = Math.abs(lx - cx) < 12 ? 'middle' : lx > cx ? 'start' : 'end';
          return (
            <g key={axis.key}>
              <line x1={cx} y1={cy} x2={x} y2={y} stroke="var(--border-subtle)" strokeWidth="1" />
              <text
                x={lx}
                y={ly}
                textAnchor={anchor}
                dominantBaseline="central"
                fill="var(--text-secondary)"
                fontSize="11.5"
                fontWeight="600"
              >
                {axis.label}
              </text>
            </g>
          );
        })}
        {axes.some((a) => a.prior > 0) && (
          <polygon
            points={priorPts}
            fill="var(--text-secondary)"
            fillOpacity="0.10"
            stroke="var(--text-secondary)"
            strokeOpacity="0.65"
            strokeWidth="1.6"
            strokeDasharray="4 3"
          />
        )}
        <polygon
          points={currentPts}
          fill="var(--accent-strength)"
          fillOpacity="0.22"
          stroke="var(--accent-strength)"
          strokeWidth="2.4"
        />
        {axes.map((axis, i) => {
          const [x, y] = vertex(i, axis.current);
          return (
            <circle
              key={axis.key}
              cx={x}
              cy={y}
              r="3.8"
              fill="var(--accent-strength)"
              stroke="var(--bg-card)"
              strokeWidth="1.6"
            />
          );
        })}
      </svg>
      <div className="radar-legend">
        <span>
          <i className="legend-dot current" /> 本期
        </span>
        <span>
          <i className="legend-dot prior" /> 上期基准
        </span>
      </div>
    </div>
  );
}

export function LoadRpeComboSvg({ points }: { points: SynthesisLoadPoint[] }) {
  const [selected, setSelected] = useState<number>(-1);
  if (!points.length) {
    return (
      <figure className="health-chart">
        <figcaption>负荷 × RPE 适应走势</figcaption>
        <p className="chart-empty">本期暂无已完成训练</p>
      </figure>
    );
  }
  const w = 360;
  const h = 136;
  const padL = 12;
  const padR = 12;
  const padT = 12;
  const padB = 22;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const useVolume = points.some((p) => p.volumeKg > 0);
  const loadVals = points.map((p) => (useVolume ? p.volumeKg : p.sets));
  const maxLoad = Math.max(1, ...loadVals);
  const slot = plotW / points.length;
  const barW = Math.min(28, slot * 0.62);
  const idx = selected >= 0 && selected < points.length ? selected : points.length - 1;
  const active = points[idx];

  const rpePts = points
    .map((p, i) =>
      p.rpe == null
        ? null
        : {
            x: padL + (i + 0.5) * slot,
            y: padT + plotH * (1 - (Math.max(1, Math.min(10, p.rpe)) - 1) / 9),
          },
    )
    .filter((p): p is { x: number; y: number } => Boolean(p));

  const rpePath = rpePts
    .map((pt, i) => (i === 0 ? `M ${pt.x} ${pt.y}` : `L ${pt.x} ${pt.y}`))
    .join(' ');

  return (
    <figure className="health-chart combo-chart">
      <figcaption>
        <span>{useVolume ? '负荷容量 × RPE' : '有效组数 × RPE'}</span>
        <time>{active.label}</time>
        <strong>
          {useVolume ? `${active.volumeKg} kg` : `${active.sets} 组`}
          {active.rpe != null ? ` · RPE ${active.rpe}` : ''}
        </strong>
      </figcaption>
      <svg
        viewBox={`0 0 ${w} ${h}`}
        role="img"
        aria-label="负荷与 RPE 双轴趋势图"
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          const x = ((event.clientX - rect.left) * w) / rect.width;
          const next = Math.max(0, Math.min(points.length - 1, Math.floor((x - padL) / slot)));
          setSelected(next);
        }}
      >
        {[0, 0.5, 1].map((ratio) => (
          <line
            key={ratio}
            x1={padL}
            x2={w - padR}
            y1={padT + plotH * ratio}
            y2={padT + plotH * ratio}
            stroke="var(--border-subtle)"
          />
        ))}
        {points.map((pt, i) => {
          const val = useVolume ? pt.volumeKg : pt.sets;
          const bh = Math.max(2, (val / maxLoad) * plotH);
          const x = padL + (i + 0.5) * slot - barW / 2;
          const y = padT + plotH - bh;
          return (
            <rect
              key={pt.day + ':' + i}
              x={x}
              y={y}
              width={barW}
              height={bh}
              rx={Math.min(4, barW / 2)}
              fill="var(--accent-strength)"
              opacity={i === idx ? 0.92 : 0.42}
            />
          );
        })}
        {rpePts.length > 1 && (
          <path d={rpePath} fill="none" stroke="var(--accent-orange)" strokeWidth="2.4" strokeLinecap="round" />
        )}
        {rpePts.map((pt, i) => (
          <circle
            key={i}
            cx={pt.x}
            cy={pt.y}
            r="3.6"
            fill="var(--accent-orange)"
            stroke="var(--bg-card)"
            strokeWidth="1.5"
          />
        ))}
        <text x={padL} y={h - 5} fill="var(--text-secondary)" fontSize="10.5">
          {points[0].label}
        </text>
        {points.length > 1 && (
          <text x={w - padR} y={h - 5} textAnchor="end" fill="var(--text-secondary)" fontSize="10.5">
            {points[points.length - 1].label}
          </text>
        )}
      </svg>
    </figure>
  );
}

export function WeeklyRhythmSvg({
  weeks,
}: {
  weeks: Array<{ weekStart: string; completedSessions: number; weeklyGoal: number }>;
}) {
  if (!weeks.length) {
    return (
      <figure className="health-chart">
        <figcaption>周出勤节律</figcaption>
        <p className="chart-empty">本期暂无周节律数据</p>
      </figure>
    );
  }
  const w = 340;
  const h = 112;
  const pad = 12;
  const plotW = w - pad * 2;
  const plotH = h - 32;
  const maxVal = Math.max(1, ...weeks.map((item) => Math.max(item.completedSessions, item.weeklyGoal)));
  const slot = plotW / weeks.length;
  const barW = Math.min(30, slot * 0.62);
  const goalY = 10 + plotH * (1 - weeks[0].weeklyGoal / maxVal);

  return (
    <figure className="health-chart">
      <figcaption>
        <span>周出勤节律</span>
        <strong>周目标 {weeks[0].weeklyGoal} 次</strong>
      </figcaption>
      <svg viewBox={`0 0 ${w} ${h}`} role="img" aria-label="周出勤节律图">
        <line
          x1={pad}
          x2={w - pad}
          y1={goalY}
          y2={goalY}
          stroke="var(--accent-ring)"
          strokeDasharray="4 4"
          strokeOpacity="0.7"
        />
        {weeks.map((week, i) => {
          const bh = (week.completedSessions / maxVal) * plotH;
          const x = pad + (i + 0.5) * slot - barW / 2;
          const y = 10 + plotH - bh;
          const met = week.completedSessions >= week.weeklyGoal;
          return (
            <g key={week.weekStart}>
              <rect
                x={x}
                y={y}
                width={barW}
                height={Math.max(2, bh)}
                rx={4}
                fill={met ? 'var(--accent-ring)' : 'var(--accent-strength)'}
                opacity={week.completedSessions ? 0.88 : 0.2}
              />
              {weeks.length <= 10 && (
                <text
                  x={x + barW / 2}
                  y={h - 4}
                  textAnchor="middle"
                  fill="var(--text-secondary)"
                  fontSize="10"
                >
                  {week.weekStart.slice(5)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </figure>
  );
}

export function AssessmentCompareChart({ rows }: { rows: SynthesisAssessment[] }) {
  if (!rows.length) return null;
  return (
    <div className="assess-compare" aria-label="专项测评汇总对比">
      {rows.map((row) => {
        const title = `${row.metric}${row.condition ? `（${row.condition}）` : ''}`;
        const maxVal = Math.max(Math.abs(row.firstScore), Math.abs(row.latestScore), 1);
        const firstPct = Math.round((Math.abs(row.firstScore) / maxVal) * 100);
        const latestPct = Math.round((Math.abs(row.latestScore) / maxVal) * 100);
        const deltaText =
          row.count < 2
            ? '首次'
            : `${row.delta > 0 ? '+' : ''}${row.delta} ${row.unit}${row.deltaPct != null ? ` (${row.deltaPct > 0 ? '+' : ''}${row.deltaPct}%)` : ''}`;
        return (
          <div key={title + row.unit} className="assess-compare-row">
            <div className="assess-compare-head">
              <strong>{title}</strong>
              <span className={row.count >= 2 && row.delta !== 0 ? 'pill good' : 'pill neutral'}>
                {row.latestScore} {row.unit} · {deltaText}
              </span>
            </div>
            <div className="dual-bars">
              {row.count >= 2 && (
                <div className="dual-bar-line">
                  <small>首测 {row.firstScore}</small>
                  <span className="muscle-bar-track">
                    <span className="muscle-bar-fill prior" style={{ width: `${firstPct}%` }} />
                  </span>
                </div>
              )}
              <div className="dual-bar-line">
                <small>{row.count >= 2 ? `近测 ${row.latestScore}` : `实测 ${row.latestScore}`}</small>
                <span className="muscle-bar-track">
                  <span className="muscle-bar-fill ring" style={{ width: `${latestPct}%` }} />
                </span>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
