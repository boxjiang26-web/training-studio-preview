import React, { useEffect, useRef, useState } from 'react';
import { jsPDF } from 'jspdf';
import type {
  ApiClient,
  ReportRecipient,
  Student,
  TrainingCycle,
  TrainingSynthesisResponse,
} from '../../shared/types';
import {
  AssessmentCompareChart,
  LoadRpeComboSvg,
  RadarComparisonSvg,
  WeeklyRhythmSvg,
} from './health-charts';

interface TrainingReportModalProps {
  api: ApiClient;
  students: Student[];
  sid: number;
  day: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function formatMetric(value: number | null | undefined, digits = 1): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return String(Number(value.toFixed(digits)));
}

function formatSigned(value: number | null | undefined, suffix = '', digits = 1): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const rounded = Number(value.toFixed(digits));
  return `${rounded >= 0 ? '+' : ''}${rounded}${suffix}`;
}

function shiftDate(day: string, delta: number): string {
  const date = new Date(day + 'T12:00:00Z');
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines = 4): string[] {
  const lines: string[] = [];
  for (const para of text.split(/\r?\n/)) {
    let line = '';
    for (const ch of para) {
      if (ctx.measureText(line + ch).width > maxWidth && line) {
        lines.push(line);
        line = ch;
        if (lines.length >= maxLines) return lines;
      } else {
        line += ch;
      }
    }
    if (line) {
      lines.push(line);
      if (lines.length >= maxLines) return lines;
    }
  }
  return lines;
}

function drawCanvasRadar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  axes: TrainingSynthesisResponse['radar'],
) {
  const cx = x + w / 2;
  const cy = y + h / 2 + 12;
  const r = Math.min(w, h) * 0.31;
  const count = axes.length || 5;
  const pt = (index: number, val: number): [number, number] => {
    const angle = -Math.PI / 2 + (index * 2 * Math.PI) / count;
    const dist = (Math.max(0, Math.min(100, val)) / 100) * r;
    return [cx + Math.cos(angle) * dist, cy + Math.sin(angle) * dist];
  };

  ctx.save();
  ctx.strokeStyle = '#DCE2EC';
  ctx.lineWidth = 1.5;
  for (const level of [25, 50, 75, 100]) {
    ctx.beginPath();
    axes.forEach((_, i) => {
      const [px, py] = pt(i, level);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.closePath();
    ctx.stroke();
  }
  axes.forEach((axis, i) => {
    const [px, py] = pt(i, 100);
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(px, py);
    ctx.stroke();
    const [lx, ly] = pt(i, 128);
    ctx.fillStyle = '#3A3A3C';
    ctx.font = 'bold 20px "Microsoft YaHei", "PingFang SC", sans-serif';
    ctx.textAlign = Math.abs(lx - cx) < 16 ? 'center' : lx > cx ? 'left' : 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${axis.label} ${axis.current}`, lx, ly);
  });

  if (axes.some((a) => a.prior > 0)) {
    ctx.beginPath();
    axes.forEach((a, i) => {
      const [px, py] = pt(i, a.prior);
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.closePath();
    ctx.fillStyle = 'rgba(110, 110, 115, 0.12)';
    ctx.fill();
    ctx.setLineDash([7, 5]);
    ctx.strokeStyle = '#8E8E93';
    ctx.lineWidth = 2.4;
    ctx.stroke();
    ctx.setLineDash([]);
  }

  ctx.beginPath();
  axes.forEach((a, i) => {
    const [px, py] = pt(i, a.current);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  });
  ctx.closePath();
  ctx.fillStyle = 'rgba(0, 122, 255, 0.22)';
  ctx.fill();
  ctx.strokeStyle = '#007AFF';
  ctx.lineWidth = 3.5;
  ctx.stroke();

  axes.forEach((a, i) => {
    const [px, py] = pt(i, a.current);
    ctx.beginPath();
    ctx.arc(px, py, 6, 0, Math.PI * 2);
    ctx.fillStyle = '#007AFF';
    ctx.fill();
  });
  ctx.restore();
}

function drawCanvasCombo(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  points: TrainingSynthesisResponse['loadSeries'],
) {
  ctx.save();
  if (!points.length) {
    ctx.fillStyle = '#8E8E93';
    ctx.font = '20px "Microsoft YaHei", sans-serif';
    ctx.fillText('本期暂无已完成训练记录', x + 20, y + h / 2);
    ctx.restore();
    return;
  }
  const padL = 24;
  const padR = 24;
  const padT = 32;
  const padB = 38;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const useVol = points.some((p) => p.volumeKg > 0);
  const maxLoad = Math.max(1, ...points.map((p) => (useVol ? p.volumeKg : p.sets)));
  const slot = plotW / points.length;
  const barW = Math.min(36, slot * 0.58);

  ctx.strokeStyle = '#E5E5EA';
  ctx.lineWidth = 1.5;
  for (const ratio of [0, 0.5, 1]) {
    const gy = y + padT + plotH * ratio;
    ctx.beginPath();
    ctx.moveTo(x + padL, gy);
    ctx.lineTo(x + w - padR, gy);
    ctx.stroke();
  }

  const rpeCoords: Array<[number, number]> = [];
  points.forEach((pt, i) => {
    const val = useVol ? pt.volumeKg : pt.sets;
    const bh = Math.max(4, (val / maxLoad) * plotH);
    const bx = x + padL + (i + 0.5) * slot - barW / 2;
    const by = y + padT + plotH - bh;
    roundRectPath(ctx, bx, by, barW, bh, 6);
    ctx.fillStyle = 'rgba(0, 122, 255, 0.52)';
    ctx.fill();
    if (pt.rpe != null) {
      const rx = x + padL + (i + 0.5) * slot;
      const ry = y + padT + plotH * (1 - (Math.max(1, Math.min(10, pt.rpe)) - 1) / 9);
      rpeCoords.push([rx, ry]);
    }
  });

  if (rpeCoords.length > 1) {
    ctx.beginPath();
    rpeCoords.forEach(([rx, ry], i) => (i === 0 ? ctx.moveTo(rx, ry) : ctx.lineTo(rx, ry)));
    ctx.strokeStyle = '#FF9500';
    ctx.lineWidth = 3.5;
    ctx.stroke();
  }
  for (const [rx, ry] of rpeCoords) {
    ctx.beginPath();
    ctx.arc(rx, ry, 6, 0, Math.PI * 2);
    ctx.fillStyle = '#FF9500';
    ctx.fill();
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  ctx.fillStyle = '#6E6E73';
  ctx.font = '18px "Microsoft YaHei", sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(points[0].label, x + padL, y + h - 10);
  if (points.length > 1) {
    ctx.textAlign = 'right';
    ctx.fillText(points[points.length - 1].label, x + w - padR, y + h - 10);
  }
  ctx.restore();
}

function drawCanvasMuscles(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  muscleBalance: TrainingSynthesisResponse['muscleBalance'],
) {
  ctx.save();
  const rows = muscleBalance.groups;
  const maxSets = Math.max(1, ...rows.map((g) => Math.max(g.sets, g.prevSets)));
  const rowH = Math.floor((h - 46) / Math.max(1, rows.length));
  const trackX = x + 94;
  const trackW = w - 230;

  ctx.fillStyle = '#3A3A3C';
  ctx.font = '18px "Microsoft YaHei", sans-serif';
  const r = muscleBalance.ratios;
  const ratioLine = `推/拉：${r.pushPullRatio != null ? `${r.pushPullRatio}:1` : '—'}（${r.pushPullStatus}）   上/下肢：${r.upperLowerRatio != null ? `${r.upperLowerRatio}:1` : '—'}（${r.upperLowerStatus}）   核心占比：${r.coreSharePct}%`;
  ctx.fillText(ratioLine, x + 16, y + 26);

  rows.forEach((row, idx) => {
    const ry = y + 48 + idx * rowH;
    ctx.fillStyle = '#1C1C1E';
    ctx.font = 'bold 20px "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(row.group, x + 16, ry + 20);

    roundRectPath(ctx, trackX, ry + 4, trackW, 12, 6);
    ctx.fillStyle = '#E9EEF5';
    ctx.fill();
    const curW = Math.max(row.sets ? 8 : 0, (row.sets / maxSets) * trackW);
    if (curW > 0) {
      roundRectPath(ctx, trackX, ry + 4, curW, 12, 6);
      ctx.fillStyle = '#007AFF';
      ctx.fill();
    }

    roundRectPath(ctx, trackX, ry + 20, trackW, 7, 4);
    ctx.fillStyle = '#F2F2F7';
    ctx.fill();
    const prevW = Math.max(row.prevSets ? 6 : 0, (row.prevSets / maxSets) * trackW);
    if (prevW > 0) {
      roundRectPath(ctx, trackX, ry + 20, prevW, 7, 4);
      ctx.fillStyle = '#AEAEB2';
      ctx.fill();
    }

    ctx.fillStyle = '#1C1C1E';
    ctx.font = 'bold 18px "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(`${row.sets} 组 (${row.sharePct}%)`, x + w - 16, ry + 20);
  });
  ctx.restore();
}

function drawCanvasRhythm(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  weeks: TrainingSynthesisResponse['weeklyRhythm'],
) {
  ctx.save();
  if (!weeks.length) {
    ctx.fillStyle = '#8E8E93';
    ctx.font = '20px "Microsoft YaHei", sans-serif';
    ctx.fillText('本期暂无周节律记录', x + 20, y + h / 2);
    ctx.restore();
    return;
  }
  const padL = 24;
  const padR = 24;
  const padT = 26;
  const padB = 38;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const maxVal = Math.max(1, ...weeks.map((item) => Math.max(item.completedSessions, item.weeklyGoal)));
  const slot = plotW / weeks.length;
  const barW = Math.min(44, slot * 0.56);
  const goalY = y + padT + plotH * (1 - weeks[0].weeklyGoal / maxVal);

  ctx.setLineDash([8, 6]);
  ctx.strokeStyle = '#34C759';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(x + padL, goalY);
  ctx.lineTo(x + w - padR, goalY);
  ctx.stroke();
  ctx.setLineDash([]);

  weeks.forEach((wk, i) => {
    const bh = (wk.completedSessions / maxVal) * plotH;
    const bx = x + padL + (i + 0.5) * slot - barW / 2;
    const by = y + padT + plotH - bh;
    roundRectPath(ctx, bx, by, barW, Math.max(4, bh), 6);
    ctx.fillStyle = wk.completedSessions >= wk.weeklyGoal ? '#34C759' : '#007AFF';
    ctx.fill();
    if (weeks.length <= 8) {
      ctx.fillStyle = '#6E6E73';
      ctx.font = '16px "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(wk.weekStart.slice(5), bx + barW / 2, y + h - 10);
    }
  });
  ctx.restore();
}

function renderReportCanvasPages(
  report: TrainingSynthesisResponse,
  coachNote: string,
  recipient: ReportRecipient,
): HTMLCanvasElement[] {
  const W = 1240;
  const H = 1754;
  const pages: HTMLCanvasElement[] = [];

  function makePage(pageNo: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#F5F7FA';
    ctx.fillRect(0, 0, W, H);

    // Header banner
    const grad = ctx.createLinearGradient(0, 0, W, 150);
    grad.addColorStop(0, '#111827');
    grad.addColorStop(1, '#1F2937');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, 148);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 38px "Microsoft YaHei", "PingFang SC", sans-serif';
    ctx.fillText(`${report.gymBrand.name} · 体能训练推演报告`, 56, 66);
    ctx.fillStyle = 'rgba(255,255,255,0.86)';
    ctx.font = '22px "Microsoft YaHei", "PingFang SC", sans-serif';
    const recipientText = recipient === 'guardian' ? '接收对象：家长/监护人' : '接收对象：学员本人';
    ctx.fillText(
      `学员：${report.student.name}   周期：${report.startDay} 至 ${report.endDay}   ${recipientText}`,
      56,
      114,
    );
    ctx.textAlign = 'right';
    ctx.fillText(`第 ${pageNo} 页`, W - 56, 114);
    ctx.textAlign = 'left';
    pages.push(canvas);
    return [canvas, ctx];
  }

  function card(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, title?: string) {
    roundRectPath(ctx, x, y, w, h, 20);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.strokeStyle = '#E5E7EB';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    if (title) {
      ctx.fillStyle = '#1C1C1E';
      ctx.font = 'bold 24px "Microsoft YaHei", "PingFang SC", sans-serif';
      ctx.fillText(title, x + 24, y + 40);
    }
  }

  // Page 1: Executive KPIs + 5-axis Radar + Load×RPE + 6-Muscle Balance
  const [, ctx1] = makePage(1);

  // Phase summary bar
  card(ctx1, 48, 174, W - 96, 122);
  const toneColor =
    report.deduction.phaseTone === 'good'
      ? '#248A3D'
      : report.deduction.phaseTone === 'warn'
        ? '#D97706'
        : '#007AFF';
  roundRectPath(ctx1, 72, 198, 210, 44, 22);
  ctx1.fillStyle = toneColor;
  ctx1.fill();
  ctx1.fillStyle = '#FFFFFF';
  ctx1.font = 'bold 22px "Microsoft YaHei", sans-serif';
  ctx1.textAlign = 'center';
  ctx1.fillText(report.deduction.phaseLabel, 177, 227);
  ctx1.textAlign = 'left';

  ctx1.fillStyle = '#1C1C1E';
  ctx1.font = 'bold 24px "Microsoft YaHei", sans-serif';
  ctx1.fillText(report.deduction.headline, 304, 228);

  const tags = [...report.deduction.evidenceTags, ...report.deduction.nonStrengthWins].slice(0, 5);
  let tx = 72;
  ctx1.font = '18px "Microsoft YaHei", sans-serif';
  for (const tag of tags) {
    const tw = ctx1.measureText(tag).width + 26;
    if (tx + tw > W - 72) break;
    roundRectPath(ctx1, tx, 254, tw, 30, 15);
    ctx1.fillStyle = '#EEF4FF';
    ctx1.fill();
    ctx1.fillStyle = '#1E4E79';
    ctx1.fillText(tag, tx + 13, 275);
    tx += tw + 10;
  }

  // 4 KPI Cards
  const ov = report.overview;
  const kpis = [
    ['完成课次 / 达标率', `${ov.sessionsCompleted} 场`, `出勤达标 ${formatMetric(ov.adherencePct, 1)}%`],
    [
      '有效负荷',
      ov.totalVolumeKg > 0 ? `${Math.round(ov.totalVolumeKg).toLocaleString()} kg` : `${ov.completedSets} 组`,
      ov.volumeDeltaPct != null
        ? `较上期 ${formatSigned(ov.volumeDeltaPct, '%', 1)}`
        : `完成 ${ov.completedSets} 组`,
    ],
    [
      '平均 RPE',
      ov.avgRpe != null ? formatMetric(ov.avgRpe, 1) : '—',
      ov.rpeDelta != null ? `较上期 ${formatSigned(ov.rpeDelta, '', 1)}` : '主观强度均值',
    ],
    [
      '负荷效率指数',
      ov.efficiencyIndex != null ? formatMetric(ov.efficiencyIndex, 2) : '—',
      ov.efficiencyDeltaPct != null
        ? `较上期 ${formatSigned(ov.efficiencyDeltaPct, '%', 1)}`
        : '单位 RPE 产出',
    ],
  ];
  const kw = (W - 96 - 36) / 4;
  kpis.forEach(([label, val, sub], i) => {
    const kx = 48 + i * (kw + 12);
    card(ctx1, kx, 316, kw, 134);
    ctx1.fillStyle = '#6E6E73';
    ctx1.font = '18px "Microsoft YaHei", sans-serif';
    ctx1.fillText(label, kx + 20, 352);
    ctx1.fillStyle = '#1C1C1E';
    ctx1.font = 'bold 34px "Microsoft YaHei", sans-serif';
    ctx1.fillText(val, kx + 20, 400);
    ctx1.fillStyle = '#007AFF';
    ctx1.font = '17px "Microsoft YaHei", sans-serif';
    ctx1.fillText(sub, kx + 20, 432);
  });

  // Row 2: Radar (left) + Load×RPE Combo (right)
  const halfW = (W - 96 - 16) / 2;
  card(ctx1, 48, 470, halfW, 440, '五维体能自比雷达（本期 vs 上期）');
  drawCanvasRadar(ctx1, 56, 514, halfW - 16, 386, report.radar);

  card(ctx1, 48 + halfW + 16, 470, halfW, 440, '负荷 × RPE 适应走势');
  drawCanvasCombo(ctx1, 48 + halfW + 24, 524, halfW - 16, 370, report.loadSeries);

  // Row 3: 6-Muscle Balance (full width)
  card(ctx1, 48, 930, W - 96, 380, '六大肌群结构均衡对比（蓝=本期，灰=上期）');
  drawCanvasMuscles(ctx1, 56, 982, W - 112, 316, report.muscleBalance);

  // Row 4: Weekly Rhythm
  card(ctx1, 48, 1330, W - 96, 360, '周出勤节律（绿=达标，虚线=周目标）');
  drawCanvasRhythm(ctx1, 56, 1384, W - 112, 294, report.weeklyRhythm);

  // Page 2: Deterministic S&C Deduction + Assessments + Milestones + Coach Note
  const [, ctx2] = makePage(2);
  let y = 178;

  // 3 Synthesis Deduction Cards
  card(ctx2, 48, y, W - 96, 490, '体能状态推演与下阶段建议（基于客观训练数据规则推演）');
  let cy = y + 66;
  for (const item of report.deduction.cards) {
    roundRectPath(ctx2, 72, cy, W - 144, 126, 14);
    ctx2.fillStyle = '#F7F9FC';
    ctx2.fill();
    ctx2.fillStyle = '#007AFF';
    ctx2.font = 'bold 22px "Microsoft YaHei", sans-serif';
    ctx2.fillText(item.title, 94, cy + 34);
    ctx2.fillStyle = '#1C1C1E';
    ctx2.font = '20px "Microsoft YaHei", sans-serif';
    const summaryLines = wrapLines(ctx2, item.summary, W - 188, 2);
    summaryLines.forEach((line, i) => ctx2.fillText(line, 94, cy + 68 + i * 28));
    ctx2.fillStyle = '#248A3D';
    ctx2.font = 'bold 18px "Microsoft YaHei", sans-serif';
    const actionLines = wrapLines(ctx2, '建议：' + item.action, W - 188, 1);
    ctx2.fillText(actionLines[0] ?? '', 94, cy + 114);
    cy += 138;
  }
  y += 514;

  // Assessments + Milestones side by side
  card(ctx2, 48, y, halfW, 470, '专项体能测评汇总（同条件对比）');
  if (!report.assessments.length) {
    ctx2.fillStyle = '#8E8E93';
    ctx2.font = '20px "Microsoft YaHei", sans-serif';
    ctx2.fillText('本区间暂无专项测评成绩', 72, y + 96);
  } else {
    let ay = y + 72;
    for (const row of report.assessments.slice(0, 6)) {
      const label = `${row.metric}${row.condition ? `(${row.condition})` : ''}`;
      ctx2.fillStyle = '#1C1C1E';
      ctx2.font = 'bold 20px "Microsoft YaHei", sans-serif';
      ctx2.fillText(label, 72, ay);
      ctx2.textAlign = 'right';
      const delta = row.count >= 2 ? `（${row.delta >= 0 ? '+' : ''}${row.delta} ${row.unit}）` : '（首测）';
      ctx2.fillStyle = '#248A3D';
      ctx2.fillText(`${row.latestScore} ${row.unit} ${delta}`, 48 + halfW - 24, ay);
      ctx2.textAlign = 'left';
      const maxVal = Math.max(Math.abs(row.firstScore), Math.abs(row.latestScore), 1);
      roundRectPath(ctx2, 72, ay + 12, halfW - 48, 12, 6);
      ctx2.fillStyle = '#E5E7EB';
      ctx2.fill();
      roundRectPath(ctx2, 72, ay + 12, Math.max(8, (Math.abs(row.latestScore) / maxVal) * (halfW - 48)), 12, 6);
      ctx2.fillStyle = '#34C759';
      ctx2.fill();
      ay += 62;
    }
  }

  const mx = 48 + halfW + 16;
  card(ctx2, mx, y, halfW, 470, '核心突破（精选）');
  if (!report.milestones.length) {
    ctx2.fillStyle = '#8E8E93';
    ctx2.font = '20px "Microsoft YaHei", sans-serif';
    ctx2.fillText('完成更多训练后将自动汇总突破', mx + 24, y + 96);
  } else {
    let my = y + 78;
    for (const item of report.milestones.slice(0, 4)) {
      ctx2.fillStyle = '#1C1C1E';
      ctx2.font = 'bold 21px "Microsoft YaHei", sans-serif';
      const sub = item.kind === 'assessment' && item.condition ? ` · ${item.condition}` : '';
      ctx2.fillText(`${item.name}${sub}`, mx + 24, my);
      ctx2.fillStyle = '#6E6E73';
      ctx2.font = '17px "Microsoft YaHei", sans-serif';
      ctx2.fillText(item.day, mx + 24, my + 26);
      ctx2.textAlign = 'right';
      ctx2.fillStyle = '#1C1C1E';
      ctx2.font = 'bold 21px "Microsoft YaHei", sans-serif';
      const deltaStr = item.delta != null && item.delta !== 0 ? ` (${formatSigned(item.delta, '', 1)})` : '';
      ctx2.fillText(`${item.value} ${item.unit}${deltaStr}`, mx + halfW - 24, my + 10);
      ctx2.textAlign = 'left';
      my += 84;
    }
  }
  y += 494;

  // Coach Review Note & Footer
  card(ctx2, 48, y, W - 96, 390, '教练复盘寄语与下阶段重点');
  ctx2.fillStyle = '#1C1C1E';
  ctx2.font = '22px "Microsoft YaHei", sans-serif';
  const noteText =
    coachNote.trim() ||
    report.cycle?.note ||
    '教练已完成本阶段数据核对，建议结合上方推演与结构比稳步推进下一阶段训练。';
  const noteLines = wrapLines(ctx2, noteText, W - 144, 8);
  noteLines.forEach((line, i) => ctx2.fillText(line, 72, y + 84 + i * 36));

  ctx2.fillStyle = '#8E8E93';
  ctx2.font = '17px "Microsoft YaHei", sans-serif';
  ctx2.fillText(
    `${report.gymBrand.name} · Bodywork 训练工作台自动生成（客观数据汇总与规则推演，供教练复盘沟通使用）`,
    56,
    H - 42,
  );

  return pages;
}

function downloadBlob(url: string, filename: string) {
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
}

export function TrainingReportModal({
  api,
  students,
  sid,
  day,
  open,
  onOpenChange,
}: TrainingReportModalProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [studentId, setStudentId] = useState(sid);
  const [mode, setMode] = useState<'range' | 'cycle'>('range');
  const [start, setStart] = useState(() => shiftDate(day, -29));
  const [end, setEnd] = useState(day);
  const [cycles, setCycles] = useState<TrainingCycle[]>([]);
  const [cycleId, setCycleId] = useState('');
  const [report, setReport] = useState<TrainingSynthesisResponse | null>(null);
  const [recipient, setRecipient] = useState<ReportRecipient>('student');
  const [coachNote, setCoachNote] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    setStudentId(sid);
  }, [sid]);

  useEffect(() => {
    if (!open) return;
    dialog.current?.showModal();
    const target = sid || studentId;
    if (!target) return;
    setStudentId(target);
    void loadCycles(target);
    void loadSynthesis(target, start, end, '');
  }, [open, sid]);

  async function loadCycles(targetStudent: number) {
    try {
      const res = await api<{ cycles: TrainingCycle[] }>('coach/cycle/list', { student: targetStudent });
      setCycles(res.cycles);
      setCycleId(res.cycles[0]?.id ?? '');
    } catch {
      setCycles([]);
      setCycleId('');
    }
  }

  async function loadSynthesis(
    targetStudent = studentId,
    targetStart = start,
    targetEnd = end,
    targetCycle = mode === 'cycle' ? cycleId : '',
  ) {
    if (!targetStudent || !targetStart || !targetEnd || targetEnd < targetStart) return;
    setLoading(true);
    setError('');
    setNotice('');
    try {
      const params = new URLSearchParams({
        student: String(targetStudent),
        start: targetStart,
        end: targetEnd,
      });
      if (targetCycle) params.set('cycle', targetCycle);
      const data = await api<TrainingSynthesisResponse>('coach/student/synthesis?' + params.toString());
      setReport(data);
      setRecipient(data.student.defaultRecipient);
      if (data.cycle?.note && !coachNote) setCoachNote(data.cycle.note);
    } catch (err) {
      setReport(null);
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  function applyQuickDays(days: number) {
    const nextEnd = day;
    const nextStart = shiftDate(day, -(days - 1));
    setMode('range');
    setStart(nextStart);
    setEnd(nextEnd);
    void loadSynthesis(studentId, nextStart, nextEnd, '');
  }

  function selectCycle(id: string) {
    setCycleId(id);
    const chosen = cycles.find((c) => c.id === id);
    if (!chosen) return;
    const nextStart = chosen.start_day;
    const nextEnd = shiftDate(chosen.start_day, chosen.weeks * 7 - 1);
    setStart(nextStart);
    setEnd(nextEnd);
    void loadSynthesis(studentId, nextStart, nextEnd, id);
  }

  function exportPdf() {
    if (!report) return;
    const pages = renderReportCanvasPages(report, coachNote, recipient);
    const doc = new jsPDF({ compress: true, unit: 'mm', format: 'a4' });
    pages.forEach((canvas, idx) => {
      if (idx > 0) doc.addPage();
      doc.addImage(canvas.toDataURL('image/png'), 'PNG', 0, 0, 210, 297);
    });
    doc.save(`训练报告-${report.student.name}-${report.endDay}.pdf`);
    setNotice('已导出可视化 PDF 报告');
  }

  function exportPng() {
    if (!report) return;
    const pages = renderReportCanvasPages(report, coachNote, recipient);
    const stitched = document.createElement('canvas');
    stitched.width = pages[0].width;
    stitched.height = pages.reduce((sum, p) => sum + p.height, 0);
    const ctx = stitched.getContext('2d')!;
    let y = 0;
    for (const p of pages) {
      ctx.drawImage(p, 0, y);
      y += p.height;
    }
    downloadBlob(stitched.toDataURL('image/png'), `训练报告-${report.student.name}-${report.endDay}.png`);
    setNotice('已导出高清长图 (PNG)，可直接私发微信');
  }

  async function sendCycleReport() {
    if (!report?.cycle || busy) return;
    setBusy(true);
    setError('');
    try {
      const note = coachNote.trim() || report.cycle.note || report.deduction.headline;
      await api('coach/cycle/confirm-review', {
        student: studentId,
        cycle: report.cycle.id,
        note,
      });
      const refreshed = await api<{ version: string }>('coach/cycle/preview-report', {
        student: studentId,
        cycle: report.cycle.id,
      });
      await api('coach/cycle/send-report', {
        student: studentId,
        cycle: report.cycle.id,
        version: refreshed.version,
      });
      setNotice('已保存教练复盘结论并发送周期报告');
      await loadSynthesis(studentId, start, end, report.cycle.id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        disabled={!sid}
        onClick={() => onOpenChange(true)}
      >
        训练报告与推演
      </button>

      {open && (
        <dialog
          ref={dialog}
          className="desk report-desk"
          aria-label="训练报告与推演"
          onCancel={() => onOpenChange(false)}
        >
          <div className="deskhead">
            <h2>训练报告与体能推演中心</h2>
            <button type="button" className="alt" onClick={() => onOpenChange(false)}>
              关闭
            </button>
          </div>

          <div className="report-controls">
            <label>
              报告学员
              <select
                value={studentId}
                onChange={(e) => {
                  const id = Number(e.target.value);
                  setStudentId(id);
                  setCoachNote('');
                  void loadCycles(id);
                  void loadSynthesis(id, start, end, '');
                }}
              >
                {students.map((student) => (
                  <option key={student.id} value={student.id}>
                    {student.name} · #{student.id}
                  </option>
                ))}
              </select>
            </label>

            <div className="report-quick-btns">
              <button type="button" className="alt" onClick={() => applyQuickDays(7)}>
                近 7 天
              </button>
              <button type="button" className="alt" onClick={() => applyQuickDays(30)}>
                近 30 天
              </button>
              <button type="button" className="alt" onClick={() => applyQuickDays(90)}>
                近 90 天
              </button>
              {cycles.length > 0 && (
                <button
                  type="button"
                  className={mode === 'cycle' ? '' : 'alt'}
                  onClick={() => {
                    setMode('cycle');
                    if (cycles[0]) selectCycle(cycles[0].id);
                  }}
                >
                  按训练周期
                </button>
              )}
            </div>
          </div>

          <div className="editor-row report-date-row">
            {mode === 'cycle' && cycles.length > 0 ? (
              <label>
                选择训练周期
                <select value={cycleId} onChange={(e) => selectCycle(e.target.value)}>
                  {cycles.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.start_day} · {c.goal}（{c.weeks} 周）
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <>
                <label>
                  开始日期
                  <input type="date" value={start} onChange={(e) => setStart(e.target.value)} />
                </label>
                <label>
                  结束日期
                  <input type="date" value={end} onChange={(e) => setEnd(e.target.value)} />
                </label>
                <button
                  type="button"
                  disabled={loading || !start || !end || end < start}
                  onClick={() => void loadSynthesis(studentId, start, end, '')}
                >
                  {loading ? '生成中…' : '刷新图表报告'}
                </button>
              </>
            )}
          </div>

          {error && <aside role="alert">{error}</aside>}
          {notice && (
            <output role="status" className="status-banner">
              {notice}
            </output>
          )}

          {report && (
            <div className="report-visual-body">
              {report.student.isMinor && (
                <aside role="note" className="minor-alert">
                  未成年学员：导出报告默认面向家长/监护人沟通，不自动公开外发。
                </aside>
              )}

              <div className="report-toolbar">
                <div className="report-phase-head">
                  <span
                    className={
                      report.deduction.phaseTone === 'good'
                        ? 'pill good'
                        : report.deduction.phaseTone === 'warn'
                          ? 'pill warn'
                          : 'pill'
                    }
                  >
                    {report.deduction.phaseLabel}
                  </span>
                  <strong>{report.deduction.headline}</strong>
                </div>
                <div className="report-export-actions">
                  <button type="button" onClick={exportPdf}>
                    导出 PDF 报告
                  </button>
                  <button type="button" className="alt" onClick={exportPng}>
                    导出高清长图 (PNG)
                  </button>
                </div>
              </div>

              <div className="synthesis-chips">
                {report.deduction.evidenceTags.map((tag) => (
                  <span key={tag} className="pill neutral">
                    {tag}
                  </span>
                ))}
                {report.deduction.nonStrengthWins.map((win) => (
                  <span key={win} className="pill good">
                    {win}
                  </span>
                ))}
              </div>

              <div className="report-kpi-row">
                <div>
                  <small>完成课次</small>
                  <strong>{report.overview.sessionsCompleted} 场</strong>
                  <small>达标率 {formatMetric(report.overview.adherencePct, 1)}%</small>
                </div>
                <div>
                  <small>有效负荷</small>
                  <strong>
                    {report.overview.totalVolumeKg > 0
                      ? `${Math.round(report.overview.totalVolumeKg).toLocaleString()} kg`
                      : `${report.overview.completedSets} 组`}
                  </strong>
                  <small>
                    {report.overview.volumeDeltaPct != null
                      ? `较上期 ${formatSigned(report.overview.volumeDeltaPct, '%', 1)}`
                      : `共 ${report.overview.completedSets} 组`}
                  </small>
                </div>
                <div>
                  <small>平均 RPE</small>
                  <strong>{formatMetric(report.overview.avgRpe, 1)}</strong>
                  <small>
                    {report.overview.rpeDelta != null
                      ? `较上期 ${formatSigned(report.overview.rpeDelta, '', 1)}`
                      : '主观强度'}
                  </small>
                </div>
                <div>
                  <small>负荷效率指数</small>
                  <strong>{formatMetric(report.overview.efficiencyIndex, 2)}</strong>
                  <small>
                    {report.overview.efficiencyDeltaPct != null
                      ? `较上期 ${formatSigned(report.overview.efficiencyDeltaPct, '%', 1)}`
                      : '单位 RPE 产出'}
                  </small>
                </div>
              </div>

              {report.milestones.length > 0 && (
                <div className="report-milestones" aria-label="核心突破">
                  {report.milestones.map((item) => (
                    <div key={`${item.kind}-${item.name}-${item.day}`} className="report-milestone-card">
                      <div className="report-milestone-top">
                        <strong>{item.name}</strong>
                        <span className="report-milestone-val">
                          {item.value} {item.unit}
                        </span>
                      </div>
                      <small>
                        {item.kind === 'assessment' ? item.condition || '专项测评' : '代表表现'} · {item.day}
                        {item.delta != null && item.delta !== 0 ? ` · ${formatSigned(item.delta, '', 1)}` : ''}
                      </small>
                    </div>
                  ))}
                </div>
              )}

              <div className="report-chart-grid">
                <section className="health-card">
                  <h4>五维体能自比雷达</h4>
                  <RadarComparisonSvg axes={report.radar} />
                </section>
                <section className="health-card">
                  <h4>负荷 × RPE 适应走势</h4>
                  <LoadRpeComboSvg points={report.loadSeries} />
                </section>
                <section className="health-card">
                  <h4>六大肌群结构均衡</h4>
                  <div className="ratio-strip">
                    <span
                      className={
                        report.muscleBalance.ratios.pushPullStatus === '均衡' ? 'pill good' : 'pill warn'
                      }
                    >
                      推/拉 {report.muscleBalance.ratios.pushPullRatio ?? '—'} ·{' '}
                      {report.muscleBalance.ratios.pushPullStatus}
                    </span>
                    <span
                      className={
                        report.muscleBalance.ratios.upperLowerStatus === '均衡' ? 'pill good' : 'pill warn'
                      }
                    >
                      上/下肢 {report.muscleBalance.ratios.upperLowerRatio ?? '—'} ·{' '}
                      {report.muscleBalance.ratios.upperLowerStatus}
                    </span>
                    <span className="pill neutral">核心 {report.muscleBalance.ratios.coreSharePct}%</span>
                  </div>
                  <div className="muscle-bars compact">
                    {report.muscleBalance.groups.map((row) => {
                      const maxSets = Math.max(
                        1,
                        ...report.muscleBalance.groups.map((g) => Math.max(g.sets, g.prevSets)),
                      );
                      return (
                        <div key={row.group} className="report-muscle-line">
                          <span>{row.group}</span>
                          <span className="muscle-bar-track">
                            <span
                              className="muscle-bar-fill"
                              style={{ width: `${Math.round((row.sets / maxSets) * 100)}%` }}
                            />
                          </span>
                          <b>
                            {row.sets} 组 ({row.sharePct}%)
                          </b>
                        </div>
                      );
                    })}
                  </div>
                </section>
                <section className="health-card">
                  <h4>周出勤节律与专项测评</h4>
                  <WeeklyRhythmSvg weeks={report.weeklyRhythm} />
                  <AssessmentCompareChart rows={report.assessments} />
                </section>
              </div>

              <section className="deduction-grid" aria-label="体能推演结论">
                {report.deduction.cards.map((card) => (
                  <article key={card.kind} className="deduction-card">
                    <h4>{card.title}</h4>
                    <p>{card.summary}</p>
                    <small>下阶段：{card.action}</small>
                  </article>
                ))}
              </section>

              <div className="report-note-box">
                <div className="editor-row">
                  <label>
                    接收对象
                    <select
                      value={recipient}
                      onChange={(e) => setRecipient(e.target.value as ReportRecipient)}
                    >
                      <option value="student">学员本人</option>
                      <option value="guardian">家长 / 监护人</option>
                    </select>
                  </label>
                </div>
                <label className="report-note-label">
                  教练复盘寄语（将同步写入导出的 PDF / 长图）
                  <textarea
                    rows={3}
                    maxLength={500}
                    value={coachNote}
                    onChange={(e) => setCoachNote(e.target.value)}
                    placeholder="选填：结合学员近阶段表现补充技术要点或下阶段重点…"
                  />
                </label>
                {report.cycle && (
                  <div className="editor-row">
                    <button type="button" disabled={busy || report.cycle.sent} onClick={() => void sendCycleReport()}>
                      {report.cycle.sent ? '周期报告已发送给学员' : '保存寄语并发送周期报告'}
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </dialog>
      )}
    </>
  );
}
