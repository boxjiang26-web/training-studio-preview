import React, { useEffect, useRef, useState } from 'react';
import { jsPDF } from 'jspdf';
import type {
  ApiClient,
  ReportRecipient,
  Student,
  SynthesisAssessment,
  TrainingCycle,
  TrainingSynthesisResponse,
} from '../../shared/types';
import { Segments } from './controls';
import { IconArrowRight, IconClose, IconDownload, IconFileText, IconImage } from './icons';

interface TrainingReportModalProps {
  api: ApiClient;
  students: Student[];
  sid: number;
  day: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const MUSCLE_SWATCHES = ['#16A34A', '#1C1C1E', '#475569', '#64748B', '#94A3B8', '#CBD5E1'];

function shiftDate(day: string, delta: number): string {
  const date = new Date(day + 'T12:00:00Z');
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}

function isTimedRace(row: Pick<SynthesisAssessment, 'metric' | 'unit'>): boolean {
  return (
    /^(秒|s|ms|毫秒|分|min)$/i.test(row.unit) &&
    /跑|冲刺|折返|游泳|用时|耗时|反应|\d+\s*(米|m)/i.test(row.metric)
  );
}

function formatNum(value: number | null | undefined, digits = 1): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const rounded = Number(value.toFixed(digits));
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

function formatSignedDelta(value: number | null | undefined, unit = '', digits = 1): string {
  if (value == null || !Number.isFinite(value)) return '';
  let d = digits;
  if (d < 2 && value !== 0 && Math.abs(value) < 0.1) d = 2;
  const rounded = Number(value.toFixed(d));
  if (Object.is(rounded, -0) || rounded === 0) return '';
  const suffix = unit ? ` ${unit}` : '';
  return `${rounded > 0 ? '+' : ''}${rounded}${suffix}`;
}

function formatAssessmentDelta(row: SynthesisAssessment): string {
  if (row.count < 2) return '首次';
  const race = isTimedRace(row);
  const delta = Number(row.delta.toFixed(race ? 2 : 1));
  if (Object.is(delta, -0) || delta === 0) return '持平';
  if (race) {
    return delta < 0 ? `快 ${Math.abs(delta)} ${row.unit}` : `慢 ${delta} ${row.unit}`;
  }
  return `${delta > 0 ? '+' : ''}${delta} ${row.unit}`;
}

function assessmentImproved(row: SynthesisAssessment): boolean {
  if (row.count < 2 || row.delta === 0) return false;
  return isTimedRace(row) ? row.delta < 0 : row.delta > 0;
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

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines = 8): string[] {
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

function renderEditorialSheetCanvas(
  report: TrainingSynthesisResponse,
  coachNote: string,
  recipient: ReportRecipient,
  includeMuscles: boolean,
): HTMLCanvasElement {
  const W = 750;
  const SCALE = 2;
  const pad = 44;
  const innerW = W - pad * 2;
  const note = coachNote.trim();
  const assessments = (report.assessments ?? []).slice(0, 4);
  const lifts = (report.liftHighlights ?? []).slice(0, 4);
  const muscleGroups = includeMuscles
    ? (report.muscleBalance?.groups ?? []).filter((g) => g.sets > 0)
    : [];

  // Pre-measure note lines on scratch canvas
  const scratch = document.createElement('canvas');
  const sctx = scratch.getContext('2d')!;
  sctx.font = '500 26px "PingFang SC", "Microsoft YaHei", sans-serif';
  const noteLines = note ? wrapLines(sctx, note, innerW - 56, 8) : [];

  // Dynamic height calculation for clean editorial breathing room
  let H = pad + 104; // Header
  if (noteLines.length) H += 48 + noteLines.length * 40 + 34 + 24;
  H += 148; // Attendance anchor
  if (assessments.length) H += 44 + assessments.length * 102 + 18;
  if (lifts.length) H += 44 + lifts.length * 102 + 18;
  if (muscleGroups.length) H += 136;
  H += 64; // Footer

  const canvas = document.createElement('canvas');
  canvas.width = W * SCALE;
  canvas.height = H * SCALE;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(SCALE, SCALE);

  // Paper background
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, W, H);

  let y = pad;

  // 1. Editorial Header
  ctx.fillStyle = '#111315';
  ctx.font = '700 38px "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText(`${report.student.name} · 阶段小结`, pad, y + 34);

  // Gym badge on right
  ctx.font = '600 20px "PingFang SC", "Microsoft YaHei", sans-serif';
  const gymText = report.gymBrand.name;
  const gymW = Math.min(260, ctx.measureText(gymText).width + 28);
  roundRectPath(ctx, W - pad - gymW, y + 4, gymW, 38, 19);
  ctx.fillStyle = '#F3F4F6';
  ctx.fill();
  ctx.fillStyle = '#4B5563';
  ctx.textAlign = 'center';
  ctx.fillText(gymText, W - pad - gymW / 2, y + 30);
  ctx.textAlign = 'left';

  ctx.fillStyle = '#6B7280';
  ctx.font = '500 22px "PingFang SC", "Microsoft YaHei", sans-serif';
  const recipientText = recipient === 'guardian' ? '家长阅读版' : '学员阅读版';
  ctx.fillText(`${report.startDay.slice(5)} – ${report.endDay.slice(5)} · ${recipientText}`, pad, y + 72);

  y += 96;
  ctx.strokeStyle = 'rgba(17, 19, 21, 0.10)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(pad, y);
  ctx.lineTo(W - pad, y);
  ctx.stroke();
  y += 26;

  // 2. Coach Handwritten Note on Top (only if written!)
  if (noteLines.length) {
    const noteH = 40 + noteLines.length * 40 + 36;
    roundRectPath(ctx, pad, y, innerW, noteH, 18);
    ctx.fillStyle = '#F6F7F8';
    ctx.fill();
    roundRectPath(ctx, pad, y, 6, noteH, 3);
    ctx.fillStyle = '#16A34A';
    ctx.fill();

    ctx.fillStyle = '#111315';
    ctx.font = '500 26px "PingFang SC", "Microsoft YaHei", sans-serif';
    noteLines.forEach((line, idx) => {
      ctx.fillText(line, pad + 30, y + 42 + idx * 40);
    });
    ctx.fillStyle = '#6B7280';
    ctx.font = '600 20px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText('主责教练手记', pad + 30, y + noteH - 18);
    y += noteH + 28;
  }

  // 3. Single Core Progress Anchor
  const ov = report.overview;
  ctx.fillStyle = '#111315';
  ctx.font = '700 50px "PingFang SC", "Microsoft YaHei", sans-serif';
  const mainCount = `${ov.sessionsCompleted} 练`;
  ctx.fillText(mainCount, pad, y + 46);
  const countW = ctx.measureText(mainCount).width;

  ctx.fillStyle = '#6B7280';
  ctx.font = '500 23px "PingFang SC", "Microsoft YaHei", sans-serif';
  const planMeta = [
    ov.sessionsPlanned > 0 ? `/ 计划 ${ov.sessionsPlanned} 练` : '',
    ov.streakWeeks > 0 ? `连续 ${ov.streakWeeks} 周达标` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  if (planMeta) ctx.fillText(planMeta, pad + countW + 14, y + 44);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#16A34A';
  ctx.font = '700 26px "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText(`${formatNum(ov.adherencePct, 0)}%`, W - pad, y + 44);
  ctx.textAlign = 'left';

  // Progress bar
  const barY = y + 68;
  roundRectPath(ctx, pad, barY, innerW, 12, 6);
  ctx.fillStyle = '#ECEEF1';
  ctx.fill();
  const ratio = Math.max(0.03, Math.min(1, ov.adherencePct / 100));
  roundRectPath(ctx, pad, barY, innerW * ratio, 12, 6);
  ctx.fillStyle = '#16A34A';
  ctx.fill();

  const subFacts = [
    `共完成 ${ov.completedSets} 组`,
    ov.totalVolumeKg > 0 ? `累计负荷 ${Math.round(ov.totalVolumeKg).toLocaleString()} kg` : '',
    ov.avgRpe != null
      ? `课后吃力感 ${formatNum(ov.avgRpe, 1)} 分${ov.rpeDelta != null && ov.rpeDelta !== 0 ? `（较上期 ${formatSignedDelta(ov.rpeDelta, '', 1)}）` : ''}`
      : '',
  ].filter(Boolean);
  ctx.fillStyle = '#6B7280';
  ctx.font = '500 21px "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText(subFacts.join(' · '), pad, barY + 42);
  y += 144;

  // Helper to draw clean Before -> Now contrast card
  function drawCompareCard(
    title: string,
    sub: string,
    before: string | null,
    after: string,
    deltaText: string,
    positive: boolean,
  ) {
    const cardH = 88;
    roundRectPath(ctx, pad, y, innerW, cardH, 16);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.strokeStyle = 'rgba(17, 19, 21, 0.10)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = '#111315';
    ctx.font = '600 24px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText(title, pad + 22, y + 36);
    if (sub) {
      ctx.fillStyle = '#6B7280';
      ctx.font = '500 19px "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.fillText(sub, pad + 22, y + 66);
    }

    let rightX = W - pad - 20;
    if (deltaText) {
      ctx.font = '600 20px "PingFang SC", "Microsoft YaHei", sans-serif';
      const dw = ctx.measureText(deltaText).width + 22;
      roundRectPath(ctx, rightX - dw, y + 26, dw, 36, 10);
      ctx.fillStyle = positive ? 'rgba(22, 163, 74, 0.12)' : '#F3F4F6';
      ctx.fill();
      ctx.fillStyle = positive ? '#15803D' : '#4B5563';
      ctx.textAlign = 'center';
      ctx.fillText(deltaText, rightX - dw / 2, y + 51);
      rightX -= dw + 14;
    }

    ctx.textAlign = 'right';
    ctx.fillStyle = '#111315';
    ctx.font = '700 27px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText(after, rightX, y + 53);
    rightX -= ctx.measureText(after).width + 12;

    if (before) {
      ctx.fillStyle = '#9CA3AF';
      ctx.font = '500 21px "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.fillText(`${before} →`, rightX, y + 52);
    }
    ctx.textAlign = 'left';
    y += cardH + 14;
  }

  // 4. Conditioned Assessments
  if (assessments.length) {
    ctx.fillStyle = '#6B7280';
    ctx.font = '600 21px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText('专项实测对照', pad, y + 18);
    y += 38;
    for (const row of assessments) {
      const race = isTimedRace(row);
      const before = row.count >= 2 ? formatNum(row.firstScore, race ? 2 : 1) : null;
      const after = `${formatNum(row.latestScore, race ? 2 : 1)} ${row.unit}`;
      const sub = [row.condition, row.count >= 2 ? `${row.firstDay.slice(5)} → ${row.latestDay.slice(5)}` : row.latestDay.slice(5)]
        .filter(Boolean)
        .join(' · ');
      drawCompareCard(row.metric, sub, before, after, formatAssessmentDelta(row), assessmentImproved(row));
    }
    y += 12;
  }

  // 5. Representative Lift Highlights
  if (lifts.length) {
    ctx.fillStyle = '#6B7280';
    ctx.font = '600 21px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText('主项训练实绩', pad, y + 18);
    y += 38;
    for (const item of lifts) {
      const before = item.priorValue != null ? formatNum(item.priorValue, 1) : null;
      const after = `${formatNum(item.currentValue, 1)} ${item.unit}`;
      const sub = [
        item.reps != null && item.unit === 'kg' ? `${item.reps} 次组` : '',
        item.priorDay ? `${item.priorDay.slice(5)} → ${item.currentDay.slice(5)}` : item.currentDay.slice(5),
      ]
        .filter(Boolean)
        .join(' · ');
      const deltaText = formatSignedDelta(item.delta, '', 1);
      drawCompareCard(item.name, sub, before, after, deltaText, Boolean(item.delta && item.delta > 0));
    }
    y += 12;
  }

  // 6. Optional Muscle Distribution Bar
  if (muscleGroups.length) {
    ctx.fillStyle = '#6B7280';
    ctx.font = '600 21px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText('训练部位分布', pad, y + 18);
    y += 36;
    const totalSets = muscleGroups.reduce((sum, g) => sum + g.sets, 0) || 1;
    let bx = pad;
    muscleGroups.forEach((g, idx) => {
      const segW = Math.max(8, (g.sets / totalSets) * innerW);
      roundRectPath(ctx, bx, y, Math.max(4, segW - 4), 14, 7);
      ctx.fillStyle = MUSCLE_SWATCHES[idx % MUSCLE_SWATCHES.length];
      ctx.fill();
      bx += segW;
    });
    y += 38;
    const legend = muscleGroups.map((g) => `${g.group} ${g.sharePct}%`).join('   ');
    ctx.fillStyle = '#4B5563';
    ctx.font = '500 20px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText(legend, pad, y);
    y += 38;
  }

  // Footer
  ctx.fillStyle = '#9CA3AF';
  ctx.font = '500 18px "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText(`${report.gymBrand.name} · 客观训练记录汇总`, pad, H - 28);

  return canvas;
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
  const triggerRef = useRef<HTMLElement | null>(null);
  const [studentId, setStudentId] = useState(sid);
  const [mode, setMode] = useState<'range' | 'cycle'>('range');
  const [start, setStart] = useState(() => shiftDate(day, -29));
  const [end, setEnd] = useState(day);
  const [cycles, setCycles] = useState<TrainingCycle[]>([]);
  const [cycleId, setCycleId] = useState('');
  const [report, setReport] = useState<TrainingSynthesisResponse | null>(null);
  const [recipient, setRecipient] = useState<ReportRecipient>('student');
  const [coachNote, setCoachNote] = useState('');
  const [includeMuscles, setIncludeMuscles] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    setStudentId(sid);
  }, [sid]);

  // P0-5 Fix: Sync dates, preserve cycle mode properly, and reset note on student/open change
  useEffect(() => {
    if (!open) {
      const trigger = triggerRef.current;
      if (trigger && trigger.isConnected) {
        triggerRef.current = null;
        requestAnimationFrame(() => trigger.focus());
      }
      return;
    }
    triggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!dialog.current?.open) dialog.current?.showModal();
    const target = sid || studentId;
    if (!target) return;
    setStudentId(target);
    setNotice('');
    setError('');
    const nextEnd = day;
    const nextStart = shiftDate(day, -29);

    void (async () => {
      let list: TrainingCycle[] = [];
      try {
        const res = await api<{ cycles: TrainingCycle[] }>('coach/cycle/list', { student: target });
        list = res.cycles;
      } catch {
        list = [];
      }
      setCycles(list);
      if (mode === 'cycle' && list.length > 0) {
        const chosen = list.find((c) => c.id === cycleId) ?? list[0];
        const cStart = chosen.start_day;
        const cEnd = shiftDate(chosen.start_day, chosen.weeks * 7 - 1);
        setCycleId(chosen.id);
        setStart(cStart);
        setEnd(cEnd);
        await loadSynthesis(target, cStart, cEnd, chosen.id, true);
      } else {
        setMode('range');
        setCycleId(list[0]?.id ?? '');
        setStart(nextStart);
        setEnd(nextEnd);
        await loadSynthesis(target, nextStart, nextEnd, '', true);
      }
    })();
  }, [open, sid, day]);

  async function loadSynthesis(
    targetStudent = studentId,
    targetStart = start,
    targetEnd = end,
    targetCycle = mode === 'cycle' ? cycleId : '',
    resetNote = false,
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
      if (!data || !data.overview || !Array.isArray(data.liftHighlights)) {
        setReport(null);
        setError('后端服务版本较旧（缺少新版阶段小结数据），请重启本地工作台服务或等待云端更新完成后重试。');
        return;
      }
      setReport(data);
      setRecipient(data.student.defaultRecipient);
      if (resetNote) {
        setCoachNote(data.cycle?.note ?? '');
      }
    } catch (err) {
      setReport(null);
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  function switchStudent(nextId: number) {
    setStudentId(nextId);
    setMode('range');
    const nextEnd = day;
    const nextStart = shiftDate(day, -29);
    setStart(nextStart);
    setEnd(nextEnd);
    setCoachNote('');
    void (async () => {
      try {
        const res = await api<{ cycles: TrainingCycle[] }>('coach/cycle/list', { student: nextId });
        setCycles(res.cycles);
        setCycleId(res.cycles[0]?.id ?? '');
      } catch {
        setCycles([]);
        setCycleId('');
      }
      await loadSynthesis(nextId, nextStart, nextEnd, '', true);
    })();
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
    void loadSynthesis(studentId, nextStart, nextEnd, id, true);
  }

  function exportPng() {
    if (!report) return;
    const canvas = renderEditorialSheetCanvas(report, coachNote, recipient, includeMuscles);
    downloadBlob(canvas.toDataURL('image/png'), `阶段小结-${report.student.name}-${report.endDay}.png`);
    setNotice(coachNote.trim() ? '已导出长图，可直接发微信' : '已导出纯数据长图（未附教练手记）');
  }

  function exportPdf() {
    if (!report) return;
    const canvas = renderEditorialSheetCanvas(report, coachNote, recipient, includeMuscles);
    const ratio = canvas.height / canvas.width;
    const pdfW = 190;
    const pdfH = Math.min(277, pdfW * ratio);
    const drawW = pdfH === 277 ? 277 / ratio : pdfW;
    const x = (210 - drawW) / 2;
    const doc = new jsPDF({ compress: true, unit: 'mm', format: 'a4' });
    doc.addImage(canvas.toDataURL('image/png'), 'PNG', x, 10, drawW, pdfH);
    doc.save(`阶段小结-${report.student.name}-${report.endDay}.pdf`);
    setNotice('已导出 PDF 报告');
  }

  async function sendCycleReport() {
    if (!report?.cycle || busy) return;
    setBusy(true);
    setError('');
    try {
      const note = coachNote.trim() || report.cycle.note || `${report.startDay} 至 ${report.endDay} 阶段训练小结`;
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
      setNotice('已保存手记并发送周期报告');
      await loadSynthesis(studentId, start, end, report.cycle.id, false);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const visibleMuscles = report && includeMuscles
    ? (report.muscleBalance?.groups ?? []).filter((g) => g.sets > 0)
    : [];
  const reportAssessments = report?.assessments ?? [];
  const reportLifts = report?.liftHighlights ?? [];
  const totalMuscleSets = visibleMuscles.reduce((sum, g) => sum + g.sets, 0) || 1;

  return (
    <>
      <button
        type="button"
        className="btn-with-icon full-width-btn"
        disabled={!sid}
        onClick={() => onOpenChange(true)}
      >
        <IconFileText size={16} />
        <span>阶段训练报告</span>
      </button>

      {open && (
        <dialog
          ref={dialog}
          className="desk report-desk"
          aria-label="阶段训练报告"
          onClose={() => onOpenChange(false)}
          onCancel={() => onOpenChange(false)}
        >
          <div className="deskhead">
            <div>
              <h2>阶段训练报告</h2>
              <small>右侧即发给学员/家长的最终画面</small>
            </div>
            <button
              type="button"
              className="alt icon-only-btn"
              aria-label="关闭"
              onClick={() => {
                dialog.current?.close();
                onOpenChange(false);
              }}
            >
              <IconClose size={16} />
              <span>关闭</span>
            </button>
          </div>

          {error && <aside role="alert">{error}</aside>}
          {notice && (
            <output role="status" className="status-banner">
              {notice}
            </output>
          )}

          <div className="report-split-layout">
            {/* Left: Compact Controls */}
            <div className="report-editor-col">
              <label>
                学员
                <select value={studentId} onChange={(e) => switchStudent(Number(e.target.value))}>
                  {students.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>

              <Segments<'range' | 'cycle'>
                label="报告模式"
                value={mode}
                onChange={(next) => {
                  setMode(next);
                  if (next === 'cycle' && cycles.length) {
                    selectCycle(cycleId || cycles[0].id);
                  } else {
                    void loadSynthesis(studentId, start, end, '', true);
                  }
                }}
                options={[
                  ['range', '按日期'],
                  ['cycle', `按周期 (${cycles.length})`],
                ]}
              />

              {mode === 'cycle' ? (
                cycles.length ? (
                  <label>
                    训练周期
                    <select value={cycleId} onChange={(e) => selectCycle(e.target.value)}>
                      {cycles.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.start_day} · {c.goal}（{c.weeks} 周）
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <small>该学员暂无多周周期。</small>
                )
              ) : (
                <>
                  <div className="report-quick-btns">
                    <button type="button" className="alt" onClick={() => applyQuickDays(7)}>
                      近 7 天
                    </button>
                    <button type="button" className="alt" onClick={() => applyQuickDays(14)}>
                      近 14 天
                    </button>
                    <button type="button" className="alt" onClick={() => applyQuickDays(30)}>
                      近 30 天
                    </button>
                  </div>
                  <div className="report-date-pair">
                    <label>
                      开始
                      <input type="date" value={start} onChange={(e) => setStart(e.target.value)} />
                    </label>
                    <label>
                      结束
                      <input type="date" value={end} onChange={(e) => setEnd(e.target.value)} />
                    </label>
                  </div>
                  <button
                    type="button"
                    className="alt full-width-btn"
                    disabled={loading || !start || !end || end < start}
                    onClick={() => void loadSynthesis(studentId, start, end, '')}
                  >
                    {loading ? '刷新中…' : '按所选日期刷新'}
                  </button>
                </>
              )}

              <Segments<ReportRecipient>
                label="阅读对象"
                value={recipient}
                onChange={setRecipient}
                options={[
                  ['guardian', '面向家长'],
                  ['student', '面向学员'],
                ]}
              />

              <label className="check">
                <input
                  type="checkbox"
                  checked={includeMuscles}
                  onChange={(e) => setIncludeMuscles(e.target.checked)}
                />
                附带训练部位分布条
              </label>

              <label className="report-note-label">
                主责教练手记（置顶展示）
                <textarea
                  rows={4}
                  maxLength={500}
                  value={coachNote}
                  onChange={(e) => setCoachNote(e.target.value)}
                  placeholder="写两句人话：动作稳了多少、体感变化、下阶段重点。留空则不显示手记块。"
                />
              </label>
              {!coachNote.trim() && (
                <small>未填手记时将隐藏手记区，仅保留客观对比数据。</small>
              )}

              <div className="report-export-stack">
                <button
                  type="button"
                  className="btn-with-icon full-width-btn"
                  disabled={!report || loading}
                  onClick={exportPng}
                >
                  <IconImage size={16} />
                  <span>导出微信长图 (PNG)</span>
                </button>
                <button
                  type="button"
                  className="alt btn-with-icon full-width-btn"
                  disabled={!report || loading}
                  onClick={exportPdf}
                >
                  <IconDownload size={16} />
                  <span>导出 PDF 报告</span>
                </button>
                {report?.cycle && (
                  <button
                    type="button"
                    className="alt full-width-btn"
                    disabled={busy}
                    onClick={() => void sendCycleReport()}
                  >
                    {report.cycle.sent ? '更新并重发周期报告' : '发送周期报告给学员'}
                  </button>
                )}
              </div>
            </div>

            {/* Right: Exact WYSIWYG Preview of What Student/Parent Receives */}
            <div className="report-preview-col" aria-label="报告预览">
              {loading && !report ? (
                <p role="status">正在汇总训练记录…</p>
              ) : report ? (
                <article className="editorial-sheet">
                  <div className="editorial-head">
                    <div>
                      <h3>{report.student.name} · 阶段小结</h3>
                      <small>
                        {report.startDay.slice(5)} – {report.endDay.slice(5)} ·{' '}
                        {recipient === 'guardian' ? '家长阅读版' : '学员阅读版'}
                      </small>
                    </div>
                    <span className="pill neutral">{report.gymBrand.name}</span>
                  </div>

                  {coachNote.trim() && (
                    <blockquote className="editorial-voice">
                      <p>{coachNote.trim()}</p>
                      <small>主责教练手记</small>
                    </blockquote>
                  )}

                  <div className="editorial-anchor">
                    <div className="editorial-anchor-nums">
                      <div>
                        <strong>{report.overview.sessionsCompleted} 练</strong>
                        <span>
                          {report.overview.sessionsPlanned > 0
                            ? ` / 计划 ${report.overview.sessionsPlanned} 练`
                            : ''}
                          {report.overview.streakWeeks > 0
                            ? ` · 连续 ${report.overview.streakWeeks} 周达标`
                            : ''}
                        </span>
                      </div>
                      <b className="editorial-pct">{formatNum(report.overview.adherencePct, 0)}%</b>
                    </div>
                    <div className="editorial-bar-rail">
                      <div
                        className="editorial-bar-fill"
                        style={{ width: `${Math.min(100, Math.max(2, report.overview.adherencePct))}%` }}
                      />
                    </div>
                    <small className="editorial-subfacts">
                      {[
                        `共 ${report.overview.completedSets} 组`,
                        report.overview.totalVolumeKg > 0
                          ? `负荷 ${Math.round(report.overview.totalVolumeKg).toLocaleString()} kg`
                          : '',
                        report.overview.avgRpe != null
                          ? `课后吃力感 ${formatNum(report.overview.avgRpe, 1)} 分${
                              report.overview.rpeDelta != null && report.overview.rpeDelta !== 0
                                ? `（较上期 ${formatSignedDelta(report.overview.rpeDelta, '', 1)}）`
                                : ''
                            }`
                          : '',
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </small>
                  </div>

                  {reportAssessments.length > 0 && (
                    <div className="editorial-group">
                      <small className="editorial-group-title">专项实测对照</small>
                      {reportAssessments.slice(0, 4).map((row) => {
                        const race = isTimedRace(row);
                        const improved = assessmentImproved(row);
                        const deltaText = formatAssessmentDelta(row);
                        return (
                          <div key={`${row.metric}-${row.condition}-${row.unit}`} className="editorial-split-card">
                            <div>
                              <strong>{row.metric}</strong>
                              <small>
                                {[
                                  row.condition,
                                  row.count >= 2
                                    ? `${row.firstDay.slice(5)} → ${row.latestDay.slice(5)}`
                                    : row.latestDay.slice(5),
                                ]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </small>
                            </div>
                            <div className="editorial-split-nums">
                              {row.count >= 2 && (
                                <>
                                  <span className="editorial-old">{formatNum(row.firstScore, race ? 2 : 1)}</span>
                                  <IconArrowRight size={13} />
                                </>
                              )}
                              <b className="editorial-new">
                                {formatNum(row.latestScore, race ? 2 : 1)} {row.unit}
                              </b>
                              {deltaText && (
                                <span className={improved ? 'editorial-gain' : 'pill neutral'}>
                                  {deltaText}
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {reportLifts.length > 0 && (
                    <div className="editorial-group">
                      <small className="editorial-group-title">主项训练实绩</small>
                      {reportLifts.slice(0, 4).map((item) => {
                        const deltaText = formatSignedDelta(item.delta, '', 1);
                        return (
                          <div key={`${item.name}-${item.kind}`} className="editorial-split-card">
                            <div>
                              <strong>{item.name}</strong>
                              <small>
                                {[
                                  item.reps != null && item.unit === 'kg' ? `${item.reps} 次组` : '',
                                  item.priorDay
                                    ? `${item.priorDay.slice(5)} → ${item.currentDay.slice(5)}`
                                    : item.currentDay.slice(5),
                                ]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </small>
                            </div>
                            <div className="editorial-split-nums">
                              {item.priorValue != null && (
                                <>
                                  <span className="editorial-old">{formatNum(item.priorValue, 1)}</span>
                                  <IconArrowRight size={13} />
                                </>
                              )}
                              <b className="editorial-new">
                                {formatNum(item.currentValue, 1)} {item.unit}
                              </b>
                              {deltaText && (
                                <span className={item.delta && item.delta > 0 ? 'editorial-gain' : 'pill neutral'}>
                                  {deltaText}
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {visibleMuscles.length > 0 && (
                    <div className="editorial-group">
                      <small className="editorial-group-title">训练部位分布</small>
                      <div className="editorial-muscle-stack">
                        {visibleMuscles.map((g, idx) => (
                          <span
                            key={g.group}
                            style={{
                              width: `${(g.sets / totalMuscleSets) * 100}%`,
                              background: MUSCLE_SWATCHES[idx % MUSCLE_SWATCHES.length],
                            }}
                          />
                        ))}
                      </div>
                      <small className="editorial-subfacts">
                        {visibleMuscles.map((g) => `${g.group} ${g.sharePct}%`).join(' · ')}
                      </small>
                    </div>
                  )}
                </article>
              ) : null}
            </div>
          </div>
        </dialog>
      )}
    </>
  );
}
