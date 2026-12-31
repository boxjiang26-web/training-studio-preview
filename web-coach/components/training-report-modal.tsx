import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { jsPDF } from 'jspdf';
import type {
  ApiClient,
  ReportRecipient,
  Student,
  SynthesisAssessment,
  TrainingCycle,
  TrainingSynthesisResponse,
} from '../../shared/types';
import { ActivityRingSvg } from './health-charts';
import { Segments } from './controls';
import { IconArrowRight, IconClose, IconDownload, IconFileText, IconImage } from './icons';

interface TrainingReportModalProps {
  gymId: number;
  userId: number;
  api: ApiClient;
  students: Student[];
  sid: number;
  day: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

type PaperMode = 'light' | 'dark';

function muscleOpacity(index: number): number {
  return Math.max(0.3, 1 - index * 0.13);
}

function reportFacts(report: TrainingSynthesisResponse) {
  const { startDay, endDay, overview: ov } = report;
  const cutoff = shiftDate(endDay, -27);
  const windowStart = startDay > cutoff ? startDay : cutoff;
  const trained = new Set(report.trainedDays);
  const days: Array<{ day: string; active: boolean }> = [];
  for (let day = windowStart; day <= endDay; day = shiftDate(day, 1)) {
    days.push({ day, active: trained.has(day) });
  }
  const outer = Math.round(ov.adherencePct);
  const inner = ov.plannedSets > 0 ? Math.round(ov.setCompletionPct) : null;
  return {
    days,
    outer,
    inner,
    anchorHeight: 272 + 40 * Math.ceil(days.length / 14),
    calendarTitle: startDay < cutoff ? '最近 28 天打卡' : '本期打卡',
    plan: [
      ov.sessionsPlanned > 0 ? `计划 ${ov.sessionsPlanned} 练` : '',
      ov.streakWeeks > 0 ? `连续 ${ov.streakWeeks} 周达标` : '',
    ].filter(Boolean).join(' · '),
    rates: [`课次目标达成率 ${outer}%`, inner == null ? '' : `计划组完成率 ${inner}%`].filter(Boolean).join(' · '),
    summary: [
      `共 ${ov.completedSets} 组`,
      ov.totalVolumeKg > 0 ? `负荷 ${Math.round(ov.totalVolumeKg).toLocaleString()} kg` : '',
      ov.avgRpe != null
        ? `课后吃力感 ${formatNum(ov.avgRpe)} 分${ov.rpeDelta ? '（较上期 ' + formatSignedDelta(ov.rpeDelta) + '）' : ''}`
        : '',
    ].filter(Boolean).join(' · '),
  };
}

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

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const para of text.split(/\r?\n/)) {
    let line = '';
    for (const ch of para) {
      if (ctx.measureText(line + ch).width > maxWidth && line) {
        lines.push(line);
        line = ch;
      } else {
        line += ch;
      }
    }
    lines.push(line);
  }
  return lines;
}

function renderEditorialSheetCanvas(
  report: TrainingSynthesisResponse,
  coachNote: string,
  recipient: ReportRecipient,
  includeMuscles: boolean,
  sheet: HTMLElement,
  hero: HTMLImageElement | null,
): HTMLCanvasElement {
  const W = 750;
  const style = getComputedStyle(sheet);
  const color = (name: string): string => style.getPropertyValue('--' + name).trim();
  const facts = reportFacts(report);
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
  const noteLines = note ? wrapLines(sctx, note, innerW - 60) : [];

  const noteHeight = noteLines.length ? 104 + noteLines.length * 40 : 0;
  const sectionHeight = (count: number) => count ? 50 + count * 102 : 0;
  const H = 180 + noteHeight + facts.anchorHeight + sectionHeight(assessments.length)
    + sectionHeight(lifts.length) + (muscleGroups.length ? 112 : 0) + 70;
  const SCALE = Math.min(2, 30000 / H);

  const canvas = document.createElement('canvas');
  canvas.width = W * SCALE;
  canvas.height = H * SCALE;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(SCALE, SCALE);

  ctx.fillStyle = color('bg-card');
  ctx.fillRect(0, 0, W, H);
  if (hero) ctx.drawImage(hero, 0, 0, W, 150);
  const wash = ctx.createLinearGradient(0, 0, W, 0);
  wash.addColorStop(0, color('bg-elevated'));
  wash.addColorStop(1, color('bg-card'));
  ctx.globalAlpha = hero ? 0.85 : 1;
  ctx.fillStyle = wash;
  ctx.fillRect(0, 0, W, 150);
  ctx.globalAlpha = 1;
  ctx.fillStyle = color('text-primary');
  ctx.font = '700 38px "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText(`${report.student.name} · 阶段小结`, pad, 68, innerW - 210);
  ctx.fillStyle = color('text-secondary');
  ctx.font = '600 20px "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText(report.gymBrand.name, W - pad, 64, 190);
  ctx.textAlign = 'left';
  const recipientText = recipient === 'guardian' ? '家长阅读版' : '学员阅读版';
  ctx.fillText(`${report.startDay} – ${report.endDay} · ${recipientText}`, pad, 110);
  let y = 180;

  if (noteLines.length) {
    const noteH = 40 + noteLines.length * 40 + 36;
    roundRectPath(ctx, pad, y, innerW, noteH, 18);
    ctx.fillStyle = color('bg-elevated');
    ctx.fill();
    roundRectPath(ctx, pad, y, 6, noteH, 3);
    ctx.fillStyle = color('accent');
    ctx.fill();

    ctx.fillStyle = color('text-primary');
    ctx.font = '500 26px "PingFang SC", "Microsoft YaHei", sans-serif';
    noteLines.forEach((line, idx) => {
      ctx.fillText(line, pad + 30, y + 42 + idx * 40);
    });
    ctx.fillStyle = color('text-secondary');
    ctx.font = '600 20px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText('主责教练手记', pad + 30, y + noteH - 18);
    y += noteH + 28;
  }

  ctx.fillStyle = color('text-primary');
  ctx.font = '700 48px "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText(`${report.overview.sessionsCompleted} 练`, pad, y + 52);
  ctx.font = '500 22px "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillStyle = color('text-secondary');
  ctx.fillText(facts.plan, pad, y + 92, innerW - 180);
  ctx.fillStyle = color('accent-text');
  ctx.fillText(facts.rates, pad, y + 132, innerW - 180);
  ctx.save();
  ctx.translate(W - pad - 78, y + 76);
  ctx.scale(1.26, 1.26);
  ctx.lineWidth = 3;
  ctx.lineCap = 'round';
  function ticks(radius: number, percent: number, token: string) {
    ctx.save();
    ctx.strokeStyle = color(token);
    for (let index = 0; index < 60; index++) {
      ctx.globalAlpha = index < Math.round(percent * 0.6) ? 1 : 0.17;
      ctx.beginPath();
      ctx.moveTo(0, -radius - 4);
      ctx.lineTo(0, -radius + 4);
      ctx.stroke();
      ctx.rotate(Math.PI / 30);
    }
    ctx.restore();
  }
  ticks(54, facts.outer, 'accent');
  if (facts.inner != null) ticks(42, facts.inner, 'accent-strength');
  ctx.textAlign = 'center';
  ctx.fillStyle = color('text-primary');
  ctx.font = '700 21px sans-serif';
  ctx.fillText(facts.outer + '%', 0, 7, 68);
  ctx.restore();
  ctx.fillStyle = color('text-secondary');
  ctx.fillText(facts.summary, pad, y + 183, innerW);
  ctx.fillText(facts.calendarTitle, pad, y + 227);
  ctx.textAlign = 'right';
  ctx.fillText(facts.days[0].day.slice(5) + ' – ' + report.endDay.slice(5), W - pad, y + 227);
  ctx.textAlign = 'left';
  facts.days.forEach(({ active }, index) => {
    ctx.fillStyle = color(active ? 'accent' : 'rail-bg');
    ctx.beginPath();
    ctx.arc(pad + (index % 14 + 0.5) * innerW / 14, y + 260 + Math.floor(index / 14) * 40, 11, 0, Math.PI * 2);
    ctx.fill();
  });
  y += facts.anchorHeight;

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
    ctx.fillStyle = color('bg-card');
    ctx.fill();
    ctx.strokeStyle = color('border-strong');
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = color('text-primary');
    ctx.font = '600 24px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText(title, pad + 22, y + 36, 250);
    if (sub) {
      ctx.fillStyle = color('text-secondary');
      ctx.font = '500 19px "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.fillText(sub, pad + 22, y + 66, 250);
    }

    let rightX = W - pad - 20;
    if (deltaText) {
      ctx.font = '600 20px "PingFang SC", "Microsoft YaHei", sans-serif';
      const dw = Math.min(120, ctx.measureText(deltaText).width + 22);
      roundRectPath(ctx, rightX - dw, y + 26, dw, 36, 10);
      ctx.fillStyle = positive ? color('success-bg') : color('bg-elevated');
      ctx.fill();
      ctx.fillStyle = positive ? color('success') : color('text-secondary');
      ctx.textAlign = 'center';
      ctx.fillText(deltaText, rightX - dw / 2, y + 51, dw - 16);
      rightX -= dw + 14;
    }

    ctx.textAlign = 'right';
    ctx.fillStyle = color('text-primary');
    ctx.font = '700 27px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText(after, rightX, y + 53, 120);
    rightX -= Math.min(120, ctx.measureText(after).width) + 12;

    if (before) {
      ctx.fillStyle = color('text-secondary');
      ctx.font = '500 21px "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.fillText(`${before} →`, rightX, y + 52, rightX - pad - 280);
    }
    ctx.textAlign = 'left';
    y += cardH + 14;
  }

  // 4. Conditioned Assessments
  if (assessments.length) {
    ctx.fillStyle = color('text-secondary');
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
    ctx.fillStyle = color('text-secondary');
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
    ctx.fillStyle = color('text-secondary');
    ctx.font = '600 21px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText('训练部位分布', pad, y + 18);
    y += 36;
    const totalSets = muscleGroups.reduce((sum, g) => sum + g.sets, 0) || 1;
    let bx = pad;
    muscleGroups.forEach((g, idx) => {
      const segW = (g.sets / totalSets) * innerW;
      roundRectPath(ctx, bx, y, Math.max(1, segW - 3), 14, 7);
      ctx.fillStyle = color('accent');
      ctx.globalAlpha = muscleOpacity(idx);
      ctx.fill();
      ctx.globalAlpha = 1;
      bx += segW;
    });
    y += 38;
    const legend = muscleGroups.map((g) => `${g.group} ${g.sharePct}%`).join('   ');
    ctx.fillStyle = color('text-secondary');
    ctx.font = '500 20px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText(legend, pad, y, innerW);
    y += 38;
  }

  // Footer
  ctx.fillStyle = color('text-secondary');
  ctx.font = '500 18px "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText(`${report.gymBrand.name} · 客观训练记录汇总`, pad, H - 28, innerW);

  return canvas;
}

function downloadBlob(url: string, filename: string) {
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
}

export function TrainingReportModal(props: TrainingReportModalProps) {
  const { gymId, userId, sid, day, open, onOpenChange } = props;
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
      {open && <ReportEditor key={JSON.stringify([gymId, userId, sid, day])} {...props} />}
    </>
  );
}

function ReportEditor({
  gymId,
  userId,
  api,
  students,
  sid,
  day,
  onOpenChange,
}: TrainingReportModalProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const [studentId, setStudentId] = useState(sid);
  const [mode, setMode] = useState<'range' | 'cycle'>('range');
  const [start, setStart] = useState(() => shiftDate(day, -29));
  const [end, setEnd] = useState(day);
  const [cycleList, setCycleList] = useState<TrainingCycle[] | null>(null);
  const cycles = cycleList ?? [];
  const [cycleId, setCycleId] = useState('');
  const [recipient, setRecipient] = useState<ReportRecipient>('student');
  const [coachNote, setCoachNote] = useState('');
  const [includeMuscles, setIncludeMuscles] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const sheet = useRef<HTMLElement>(null);
  const hero = useRef<HTMLImageElement | null>(null);
  const [paperMode, setPaperMode] = useState<PaperMode>('light');
  const [accent, setAccent] = useState(document.documentElement.dataset.accent);
  const openGen = useRef(0);
  const [request, setRequest] = useState(0);
  const [manual, setManual] = useState(false);
  const [loaded, setLoaded] = useState<{ key: string; data: TrainingSynthesisResponse } | null>(null);
  const noteEdited = useRef(false);
  const targetCycle = mode === 'cycle' ? cycleId : '';
  const key = JSON.stringify([gymId, userId, studentId, mode, start, end, targetCycle, request]);
  const report = loaded?.key === key ? loaded.data : null;
  const facts = report && reportFacts(report);

  useLayoutEffect(() => {
    triggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog.current?.showModal();
    const root = document.documentElement;
    const sync = () => setAccent(root.dataset.accent);
    root.addEventListener('studio-theme', sync);
    return () => {
      root.removeEventListener('studio-theme', sync);
      const trigger = triggerRef.current;
      requestAnimationFrame(() => {
        if (trigger?.isConnected && !document.querySelector('dialog[open]')) trigger.focus();
      });
    };
  }, []);

  useEffect(() => {
    let active = true;
    const image = new Image();
    image.src = '/hero-atmosphere.jpg';
    if (typeof image.decode !== 'function') return;
    image.decode().then(() => {
      if (active && image.naturalWidth) hero.current = image;
    }).catch(() => {
      if (active) hero.current = null;
    });
    return () => {
      active = false;
      hero.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    const generation = ++openGen.current;
    const current = () => generation === openGen.current;
    setLoaded(null);
    setBusy(false);
    setLoading(false);
    setError('');
    setNotice('');
    if (!studentId) return;
    const invalidate = () => {
      openGen.current++;
    };
    if (!cycleList) {
      api<{ cycles: TrainingCycle[] }>('coach/cycle/list', { student: studentId })
        .then((result) => {
          if (!current()) return;
          setCycleList(result.cycles);
          const first = result.cycles[0];
          if (mode === 'cycle' && !targetCycle && first) {
            setCycleId(first.id);
            setStart(first.start_day);
            setEnd(shiftDate(first.start_day, first.weeks * 7 - 1));
          }
        })
        .catch((err: Error) => {
          if (current()) {
            setCycleList([]);
            setError('周期读取失败，' + err.message);
          }
        });
    }
    if (manual || !start || !end || end < start || (mode === 'cycle' && !targetCycle)) return invalidate;
    setLoading(true);
    const params = new URLSearchParams({ student: String(studentId), start, end });
    if (targetCycle) params.set('cycle', targetCycle);
    api<TrainingSynthesisResponse>('coach/student/synthesis?' + params.toString())
      .then((data) => {
        if (!current()) return;
        if (data?.student?.id !== studentId || data.startDay !== start || data.endDay !== end ||
            (data.cycle?.id ?? '') !== targetCycle || !data.overview || !Array.isArray(data.trainedDays) ||
            !Array.isArray(data.liftHighlights)) {
          throw new Error('报告与当前学员或区间不匹配，请刷新后重试。');
        }
        setLoaded({ key, data });
        setRecipient(data.student.defaultRecipient);
        if (!noteEdited.current) setCoachNote(data.cycle?.note ?? '');
      })
      .catch((err: Error) => {
        if (current()) setError(err.message);
      })
      .finally(() => {
        if (current()) setLoading(false);
      });
    return invalidate;
  }, [api, key, manual]);

  function refreshReport() {
    setManual(false);
    setRequest((value) => value + 1);
  }

  function resetNote() {
    noteEdited.current = false;
    setCoachNote('');
  }

  function switchStudent(nextId: number) {
    setStudentId(nextId);
    setMode('range');
    setStart(shiftDate(day, -29));
    setEnd(day);
    setCycleList(null);
    setCycleId('');
    resetNote();
    refreshReport();
  }

  function applyQuickDays(days: number) {
    setMode('range');
    setStart(shiftDate(day, -(days - 1)));
    setEnd(day);
    refreshReport();
  }

  function selectCycle(id: string) {
    const chosen = cycles.find((cycle) => cycle.id === id);
    if (!chosen) return;
    setCycleId(id);
    setStart(chosen.start_day);
    setEnd(shiftDate(chosen.start_day, chosen.weeks * 7 - 1));
    resetNote();
    refreshReport();
  }

  function exportReport(format: 'png' | 'pdf') {
    if (!report || !sheet.current || loading) return;
    const paper = sheet.current;
    const encode = (image: HTMLImageElement | null) => {
      const canvas = renderEditorialSheetCanvas(report, coachNote, recipient, includeMuscles, paper, image);
      return { url: canvas.toDataURL('image/png'), ratio: canvas.height / canvas.width };
    };
    try {
      let image: ReturnType<typeof encode>;
      try {
        image = encode(hero.current);
      } catch (err) {
        if (!hero.current) throw err;
        image = encode(null);
      }
      const filename = `阶段小结-${report.student.name}-${report.endDay}.${format}`;
      if (format === 'png') {
        downloadBlob(image.url, filename);
        setNotice(coachNote.trim() ? '已导出长图，可直接发微信' : '已导出纯数据长图（未附教练手记）');
      } else {
        const width = Math.min(190, 277 / image.ratio);
        const doc = new jsPDF({ compress: true, unit: 'mm', format: 'a4' });
        doc.addImage(image.url, 'PNG', (210 - width) / 2, 10, width, width * image.ratio);
        doc.save(filename);
        setNotice('已导出 PDF 报告');
      }
    } catch (err) {
      setError('导出失败，' + (err as Error).message);
    }
  }

  async function sendCycleReport() {
    if (!report?.cycle || busy) return;
    const generation = openGen.current;
    setBusy(true);
    setError('');
    try {
      const note = coachNote.trim() || report.cycle.note || `${report.startDay} 至 ${report.endDay} 阶段训练小结`;
      await api('coach/cycle/confirm-review', {
        student: studentId,
        cycle: report.cycle.id,
        note,
      });
      if (generation !== openGen.current) return;
      const refreshed = await api<{ version: string }>('coach/cycle/preview-report', {
        student: studentId,
        cycle: report.cycle.id,
      });
      if (generation !== openGen.current) return;
      await api('coach/cycle/send-report', {
        student: studentId,
        cycle: report.cycle.id,
        version: refreshed.version,
      });
      if (generation !== openGen.current) return;
      setNotice('已保存手记并发送周期报告');
      setLoaded({ key, data: { ...report, cycle: { ...report.cycle, sent: true, note } } });
    } catch (err) {
      if (generation === openGen.current) setError((err as Error).message);
    } finally {
      if (generation === openGen.current) setBusy(false);
    }
  }

  const visibleMuscles = report && includeMuscles
    ? (report.muscleBalance?.groups ?? []).filter((g) => g.sets > 0)
    : [];
  const reportAssessments = report?.assessments ?? [];
  const reportLifts = report?.liftHighlights ?? [];
  const totalMuscleSets = visibleMuscles.reduce((sum, g) => sum + g.sets, 0) || 1;

  return (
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
              if (next === mode) return;
              setMode(next);
              if (next === 'cycle' && cycles.length) {
                selectCycle(cycleId || cycles[0].id);
              } else {
                resetNote();
                refreshReport();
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
              <small>{cycleList ? '该学员暂无多周周期。' : '正在读取周期…'}</small>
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
                  <input type="date" value={start} onChange={(e) => {
                    setStart(e.target.value);
                    setManual(true);
                  }} />
                </label>
                <label>
                  结束
                  <input type="date" value={end} onChange={(e) => {
                    setEnd(e.target.value);
                    setManual(true);
                  }} />
                </label>
              </div>
              <button
                type="button"
                className="alt full-width-btn"
                disabled={loading || !start || !end || end < start}
                onClick={refreshReport}
              >
                {loading ? '刷新中…' : '按所选日期刷新'}
              </button>
            </>
          )}

          <Segments<PaperMode>
            label="报告纸面"
            value={paperMode}
            onChange={setPaperMode}
            options={[['light', '浅色纸面'], ['dark', '深色纸面']]}
          />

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
              onChange={(e) => {
                noteEdited.current = true;
                setCoachNote(e.target.value);
              }}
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
              onClick={() => exportReport('png')}
            >
              <IconImage size={16} />
              <span>导出微信长图 (PNG)</span>
            </button>
            <button
              type="button"
              className="alt btn-with-icon full-width-btn"
              disabled={!report || loading}
              onClick={() => exportReport('pdf')}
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
          ) : manual ? (
            <p role="status">请按所选日期刷新报告。</p>
          ) : report && facts ? (
            <article ref={sheet} className="editorial-sheet" data-theme={paperMode} data-accent={accent}>
              <div className="editorial-head">
                <div>
                  <h3>{report.student.name} · 阶段小结</h3>
                  <small>
                    {report.startDay} – {report.endDay} ·{' '}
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
                    <span>{facts.plan}</span>
                    <p className="editorial-pct">{facts.rates}</p>
                  </div>
                  <ActivityRingSvg
                    dualTicks
                    label="课次目标达成率"
                    percent={facts.outer}
                    innerPercent={facts.inner}
                    centerValue={facts.outer + '%'}
                  />
                </div>
                <small className="editorial-subfacts">{facts.summary}</small>
                <div className="calendar-caption">
                  <small>{facts.calendarTitle}</small>
                  <small>{facts.days[0].day.slice(5)} – {report.endDay.slice(5)}</small>
                </div>
                <div className="report-checkins">
                  {facts.days.map(({ day, active }) => (
                    <span
                      key={day}
                      role="img"
                      aria-label={day + (active ? ' 已打卡' : ' 未打卡')}
                      title={day}
                      className={active ? 'trained' : ''}
                    />
                  ))}
                </div>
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
                          background: 'var(--accent)',
                          opacity: muscleOpacity(idx),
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
  );
}
