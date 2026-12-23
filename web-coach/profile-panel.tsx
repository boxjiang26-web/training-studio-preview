import React, { useEffect, useRef, useState } from 'react';
import type { ApiClient, StudentProfile } from '../shared/types';

export const PAIN_AREA_LIST = [
  '颈部',
  '左肩',
  '右肩',
  '肘/腕',
  '上背/胸椎',
  '下背/腰部',
  '髋/臀',
  '左膝',
  '右膝',
  '大腿/腘绳肌',
  '小腿/跟腱',
  '踝/足',
];

const GENDER_LIST = ['', '男', '女', '其他'];
const LEVEL_LIST = ['', '新手', '进阶', '高阶', '竞技'];

interface ProfileSummaryBadgeProps {
  profile?: StudentProfile | null;
}

export function ProfileSummaryBadge({ profile }: ProfileSummaryBadgeProps) {
  if (!profile) return null;

  const metaParts: string[] = [];
  if (profile?.gender) metaParts.push(profile.gender);
  if (profile?.birthYear) metaParts.push(`${new Date().getFullYear() - profile.birthYear}岁`);
  if (profile?.heightCm) metaParts.push(`${profile.heightCm}cm`);
  if (profile?.weightKg) metaParts.push(`${profile.weightKg}kg`);
  if (profile?.trainingLevel) metaParts.push(profile.trainingLevel);
  if (profile?.isMinor) metaParts.push('未成年');

  return (
    <div className="profile-summary" aria-label="学员档案摘要">
      <div className="profile-summary-head">
        {metaParts.length > 0 && <small>{metaParts.join(' · ')}</small>}
      </div>
      {profile?.primaryGoal && <small className="profile-goal">目标：{profile.primaryGoal}</small>}
      {profile?.injuryTags && profile.injuryTags.length > 0 && (
        <div className="injury-tag-row">
          <small>伤病禁忌：</small>
          {profile.injuryTags.map((tag) => (
            <span key={tag} className="injury-chip">
              {tag}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

interface StudentProfilePanelProps {
  api: ApiClient;
  studentId: number;
  profileRev?: string;
  studentName?: string;
  profile?: StudentProfile | null;
  onSaved: () => Promise<void> | void;
}

export function StudentProfilePanel({
  api,
  studentId,
  studentName,
  profile,
  profileRev,
  onSaved,
}: StudentProfilePanelProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [gender, setGender] = useState('');
  const [birthYear, setBirthYear] = useState('');
  const [heightCm, setHeightCm] = useState('');
  const [weightKg, setWeightKg] = useState('');
  const [trainingLevel, setTrainingLevel] = useState('');
  const [primaryGoal, setPrimaryGoal] = useState('');
  const [injuryTags, setInjuryTags] = useState<string[]>([]);
  const [injuryNotes, setInjuryNotes] = useState('');
  const [isMinor, setIsMinor] = useState(false);
  const [reportRecipient, setReportRecipient] = useState<'' | 'student' | 'guardian'>('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  useEffect(() => {
    setGender(profile?.gender || '');
    setBirthYear(profile?.birthYear != null ? String(profile.birthYear) : '');
    setHeightCm(profile?.heightCm != null ? String(profile.heightCm) : '');
    setWeightKg(profile?.weightKg != null ? String(profile.weightKg) : '');
    setTrainingLevel(profile?.trainingLevel || '');
    setPrimaryGoal(profile?.primaryGoal || '');
    setInjuryTags(profile?.injuryTags || []);
    setInjuryNotes(profile?.injuryNotes || '');
    setIsMinor(Boolean(profile?.isMinor));
    setReportRecipient(profile?.reportRecipient || '');
  }, [studentId, profile, open]);

  useEffect(() => {
    setMsg('');
    setErr('');
  }, [studentId, open]);

  useEffect(() => {
    if (open) dialog.current?.showModal();
  }, [open]);

  function toggleInjury(area: string) {
    setInjuryTags((prev) => (prev.includes(area) ? prev.filter((item) => item !== area) : [...prev, area]));
  }

  async function saveProfile(event: React.FormEvent) {
    event.preventDefault();
    if (!studentId || busy) return;
    setBusy(true);
    setErr('');
    setMsg('');
    try {
      await api('coach/profile', {
        student: studentId,
        profileRev,
        profile: {
          gender,
          birthYear: birthYear === '' ? null : Number(birthYear),
          heightCm: heightCm === '' ? null : Number(heightCm),
          weightKg: weightKg === '' ? null : Number(weightKg),
          trainingLevel,
          primaryGoal,
          injuryTags,
          injuryNotes,
          isMinor,
          reportRecipient,
        },
      });
      await onSaved();
      setMsg('学员体征与伤病档案已保存');
    } catch (error) {
      setErr((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" disabled={!studentId} onClick={() => setOpen(true)}>
        体征与伤病档案
      </button>

      {open && (
        <dialog
          ref={dialog}
          className="desk"
          aria-label="学员体征与伤病档案"
          onCancel={() => {
            if (!busy) setOpen(false);
          }}
        >
          <div className="deskhead">
            <h2>{studentName} · 体征与伤病档案</h2>
            <button type="button" disabled={busy} onClick={() => setOpen(false)}>
              关闭
            </button>
          </div>

          <form onSubmit={saveProfile}>
            <div className="editor-row">
              <label>
                性别
                <select aria-label="性别" value={gender} onChange={(e) => setGender(e.target.value)}>
                  {GENDER_LIST.map((g) => (
                    <option key={g || 'none'} value={g}>
                      {g || '未设置'}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                出生年份
                <input
                  aria-label="出生年份"
                  type="number"
                  min={1930}
                  max={2026}
                  placeholder="如 1998"
                  value={birthYear}
                  onChange={(e) => setBirthYear(e.target.value)}
                />
              </label>
              <label>
                身高 (cm)
                <input
                  aria-label="身高"
                  type="number"
                  step="0.5"
                  min={80}
                  max={250}
                  placeholder="如 175"
                  value={heightCm}
                  onChange={(e) => setHeightCm(e.target.value)}
                />
              </label>
              <label>
                体重 (kg)
                <input
                  aria-label="体重"
                  type="number"
                  step="0.1"
                  min={20}
                  max={300}
                  placeholder="如 70.5"
                  value={weightKg}
                  onChange={(e) => setWeightKg(e.target.value)}
                />
              </label>
              <label>
                训练水平
                <select
                  aria-label="训练水平"
                  value={trainingLevel}
                  onChange={(e) => setTrainingLevel(e.target.value)}
                >
                  {LEVEL_LIST.map((lv) => (
                    <option key={lv || 'none'} value={lv}>
                      {lv || '未设置'}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label style={{ display: 'grid', marginTop: 8 }}>
              核心训练目标
              <input
                aria-label="核心训练目标"
                maxLength={200}
                placeholder="如：12 周深蹲突破 140kg / 提升纵跳并保护右膝"
                value={primaryGoal}
                onChange={(e) => setPrimaryGoal(e.target.value)}
              />
            </label>

            <div style={{ marginTop: 10 }}>
              <small>伤病 / 禁忌重点关注部位（点击多选）</small>
              <div className="pain-chip-grid">
                {PAIN_AREA_LIST.map((area) => {
                  const active = injuryTags.includes(area);
                  return (
                    <button
                      key={area}
                      type="button"
                      aria-pressed={active}
                      className={`pain-chip ${active ? 'is-active' : ''}`}
                      onClick={() => toggleInjury(area)}
                    >
                      {area}
                    </button>
                  );
                })}
              </div>
            </div>

            <label style={{ display: 'grid', marginTop: 10 }}>
              伤病史与编排注意事项
              <textarea
                aria-label="伤病史与编排注意事项"
                maxLength={500}
                placeholder="例如：既往右膝髌腱炎，连续高冲击跳深易引发不适"
                value={injuryNotes}
                onChange={(e) => setInjuryNotes(e.target.value)}
              />
            </label>

            <div className="editor-row" style={{ marginTop: 10 }}>
              <label className="check">
                <input
                  type="checkbox"
                  aria-label="未成年学员"
                  checked={isMinor}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setIsMinor(checked);
                    if (checked && !reportRecipient) setReportRecipient('guardian');
                  }}
                />
                未成年学员（默认关闭对外记录卡分享，不自动外发）
              </label>
              <label>
                摘要默认接收对象
                <select
                  aria-label="摘要默认接收对象"
                  value={reportRecipient}
                  onChange={(e) => setReportRecipient(e.target.value as '' | 'student' | 'guardian')}
                >
                  <option value="">自动（未成年默认监护人）</option>
                  <option value="guardian">家长 / 监护人</option>
                  <option value="student">学员本人</option>
                </select>
              </label>
            </div>

            <div className="editor-row" style={{ marginTop: 10 }}>
              <button disabled={busy}>{busy ? '保存中…' : '保存体征档案'}</button>
            </div>
          </form>

          {msg && <p role="status">{msg}</p>}
          {err && <aside role="alert">{err}</aside>}
        </dialog>
      )}
    </>
  );
}
