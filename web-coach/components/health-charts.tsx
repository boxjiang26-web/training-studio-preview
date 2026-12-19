import { useChartMotion } from './chart-motion';
import React, { useId, useState } from 'react';
import type { TrendPoint } from '../../shared/types';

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
  accent: 'orange' | 'strength' | 'recovery';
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
  const series = points.map(point => point.day + '=' + point.value).join(',');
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

  // Horizontal tangents keep each curve inside the two measured values.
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
              const delay = 0.24 * i / Math.max(1, last);
              const bottom = height - inset;
              const barHeight = bottom - y;
              const radius = Math.min(5, barWidth / 2, barHeight);
              return (
                <path
                  key={points[i].day}
                  className="chart-bar"
                  style={{ transform: `scaleY(clamp(0, (var(--chart-progress, 1) - ${delay}) / ${1 - delay}, 1))` }}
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
