import React, { useEffect, useMemo, useRef, useState } from 'react';
import catalog from '../server/catalog.json';
import { inferExerciseUnit, inferLoadUnit } from '../shared/strength-calc';
import type { ApiClient, CustomExercise } from '../shared/types';

const CATEGORY_LABELS: Record<string, string> = {
  lower_strength: '下肢力量',
  upper_strength: '上肢力量',
  power_conditioning: '爆发与体能',
  prep_recovery: '准备与恢复',
  core: '核心',
  neck_specialty: '颈部专项',
  full_body_strength: '全身力量',
  custom: '自定义专项',
};

export interface LibraryExercise {
  id: string;
  name: string;
  en?: string;
  category: string;
  muscles: string[];
  equipment: string[];
  video?: string;
  poster?: string;
  notes?: string;
  custom?: boolean;
  free?: boolean;
}

const quickSeeds: LibraryExercise[] = [
  { id: 'quick-squat', name: '徒手深蹲', category: 'lower_strength', muscles: ['股四头', '臀'], equipment: ['自重'] },
  { id: 'quick-hip', name: '髋部拉伸', category: 'prep_recovery', muscles: ['臀', '内收肌'], equipment: ['自重'] },
  { id: 'quick-pushup', name: '俯卧撑', category: 'upper_strength', muscles: ['胸', '三头'], equipment: ['自重'] },
  { id: 'quick-plank', name: '平板支撑', category: 'core', muscles: ['腹'], equipment: ['自重'] },
  { id: 'quick-row', name: '弹力带划船', category: 'upper_strength', muscles: ['背阔', '二头'], equipment: ['弹力带'] },
];

const catalogByName = new Map<string, LibraryExercise>(
  (catalog as LibraryExercise[]).map((row) => [row.name, row]),
);

// Pinned quick actions reuse the library cover when the catalog already carries
// the same movement, so the first screen never shows an empty thumbnail hole.
const quickExercises: LibraryExercise[] = quickSeeds.map((seed) => catalogByName.get(seed.name) ?? seed);

const builtins: LibraryExercise[] = [
  ...quickExercises,
  ...(catalog as LibraryExercise[]).filter((row) => !quickSeeds.some((seed) => seed.name === row.name)),
];

export function parseMuscleTags(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[，,、/]+/)
        .map((tag) => tag.trim())
        .filter(Boolean),
    ),
  ).slice(0, 10);
}

export function libraryLoadUnit(row: LibraryExercise) {
  return inferLoadUnit(row.name, row.equipment);
}

export function libraryExerciseUnit(row: LibraryExercise) {
  return inferExerciseUnit(row.name);
}

function freeExercise(name: string, muscles: string): LibraryExercise {
  return {
    id: 'free-' + name,
    name,
    category: 'custom',
    muscles: parseMuscleTags(muscles),
    equipment: [],
    free: true,
  };
}

function MoveThumb({ row, preview }: { row: LibraryExercise; preview?: string }) {
  const src = preview ? preview + '.webp' : row.poster;
  const [failed, setFailed] = useState('');

  useEffect(() => {
    setFailed('');
  }, [src]);

  if (!src || failed === src) {
    return (
      <span className="move-thumb is-placeholder" aria-hidden="true">
        {row.name.slice(0, 1)}
      </span>
    );
  }

  return (
    <img
      className="move-thumb"
      alt=""
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      src={src}
      onError={() => setFailed(src)}
    />
  );
}

function readIds(key: string): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(key) || '[]');
    if (Array.isArray(ids)) return ids.filter((id) => typeof id === 'string');
  } catch (error) {
    console.warn('无法读取动作偏好', error);
  }
  return [];
}

export const lookup = new Map<string, LibraryExercise>(
  builtins.map((row) => [row.name, row]),
);

function Player({ row, preview }: { row: LibraryExercise; preview?: string }) {
  const [original, setOriginal] = useState(false);
  const local = !original && preview;
  const [mode, setMode] = useState<'video' | 'gif'>('video');
  const [failed, setFailed] = useState(false);

  function switchMode(next: 'video' | 'gif') {
    setFailed(false);
    setMode(next);
  }

  if (!row.video && !local) return <p>{row.notes ? row.notes : '此动作暂无演示媒体。'}</p>;

  return (
    <>
      <div className="playbox">
        {failed ? (
          <p>
            演示暂时无法加载。
            <button onClick={() => setFailed(false)}>重试</button>
          </p>
        ) : mode === 'gif' ? (
          <img
            alt={row.name + ' 循环 GIF'}
            src={'/exercise-preview/' + row.id + '.gif'}
            onError={() => setFailed(true)}
          />
        ) : (
          <video
            controls
            autoPlay
            muted
            loop
            playsInline
            poster={local ? local + '.webp' : row.poster}
            src={local ? local + '.mp4' : row.video}
            onError={() => {
              if (local && row.video) setOriginal(true);
              else setFailed(true);
            }}
          />
        )}
      </div>
      {row.muscles.length > 0 && (
        <div className="muscle-highlights" aria-label="重点锻炼部位">
          <span>重点部位</span>
          {row.muscles.map(muscle => <strong key={muscle}>{muscle}</strong>)}
        </div>
      )}
      <div className="switcher">
        <button aria-pressed={mode === 'video'} onClick={() => switchMode('video')}>
          {local ? '动作演示' : '完整视频'}
        </button>
        {row.video && <button aria-pressed={mode === 'gif'} onClick={() => switchMode('gif')}>
          循环 GIF · 前 5 秒
        </button>}
      </div>
    </>
  );
}

interface LibraryProps {
  initial?: string;
  onClose: () => void;
  onPick?: (exercises: LibraryExercise[]) => void;
  replace?: boolean;
  capacity?: number;
  scope?: string;
  customExercises?: CustomExercise[];
  api?: ApiClient;
  coach?: boolean;
  onCustomChanged?: () => Promise<void> | void;
  allowFreeName?: boolean;
  confirmLabel?: string;
}

export function Library({
  initial,
  onClose,
  onPick,
  replace = false,
  capacity = 50,
  scope,
  customExercises = [],
  api,
  coach = false,
  onCustomChanged,
  allowFreeName = false,
  confirmLabel = '加入计划',
}: LibraryProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [previews, setPreviews] = useState<Record<string, string> | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/exercise-media/index.json', { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(1500)]) })
      .then(response => {
        if (!response.ok) throw Error(String(response.status));
        return response.json();
      })
      .then(setPreviews)
      .catch(error => {
        if (controller.signal.aborted) return;
        console.warn('本地演示索引不可用，使用原素材', error);
        setPreviews({});
      });
    return () => controller.abort();
  }, []);
  const [muscle, setMuscle] = useState('');
  const [equipment, setEquipment] = useState('');
  const [tab, setTab] = useState('全部');
  const [selected, setSelected] = useState<LibraryExercise[]>([]);
  const favoriteKey = 'bodywork:favorites:' + scope;
  const recentKey = 'bodywork:recent:' + scope;
  const [favorites, setFavorites] = useState<string[]>(() => scope ? readIds(favoriteKey) : []);
  const [recent] = useState<string[]>(() => scope ? readIds(recentKey) : []);
  const [term, setTerm] = useState('');
  const [group, setGroup] = useState('');
  const [videoOnly, setVideoOnly] = useState(false);
  const [page, setPage] = useState(0);

  const [newName, setNewName] = useState('');
  const [newCategory, setNewCategory] = useState('lower_strength');
  const [newMuscles, setNewMuscles] = useState('');
  const [newEquipment, setNewEquipment] = useState('');
  const [newNotes, setNewNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [freeMuscles, setFreeMuscles] = useState('');

  const allExercises = useMemo<LibraryExercise[]>(
    () => [...customExercises, ...builtins],
    [customExercises],
  );

  const byName = useMemo(() => new Map(allExercises.map((row) => [row.name, row])), [allExercises]);

  const [detail, setDetail] = useState<LibraryExercise | undefined>(
    initial ? byName.get(initial) || lookup.get(initial) : undefined,
  );

  useEffect(() => {
    const el = dialog.current;
    el?.showModal();
    return () => el?.close();
  }, []);

  function remember(key: string, ids: string[]) {
    if (!scope) return;
    try {
      localStorage.setItem(key, JSON.stringify(ids));
    } catch (error) {
      console.warn('无法保存动作偏好', error);
      setStatusMsg('浏览器无法保存收藏或最近使用记录');
    }
  }

  function toggleFavorite(id: string) {
    const next = favorites.includes(id) ? favorites.filter((item) => item !== id) : [id, ...favorites];
    setFavorites(next);
    remember(favoriteKey, next);
  }

  function accept(rows: LibraryExercise[]) {
    remember(recentKey, Array.from(new Set([...rows.map((row) => row.id), ...recent])).slice(0, 30));
    onPick(rows);
    onClose();
  }

  function pickButton(row: LibraryExercise) {
    if (!onPick) return null;
    const position = selected.findIndex((item) => item.id === row.id);
    if (replace) {
      return <button onClick={() => accept([row])} aria-label={'替换为' + row.name}>替换</button>;
    }
    return (
      <button
        aria-label={'选择' + row.name}
        aria-pressed={position >= 0}
        disabled={position < 0 && selected.length >= capacity}
        className={position >= 0 ? '' : 'alt'}
        onClick={() => setSelected(position < 0
          ? [...selected, row]
          : selected.filter((item) => item.id !== row.id))}
      >
        {position < 0 ? '选择' : '已选 ' + (position + 1)}
      </button>
    );
  }

  const { muscles, equipmentOptions, searchText } = useMemo(() => {
    const tags = (key: 'muscles' | 'equipment') =>
      Array.from(new Set(allExercises.flatMap(row => row[key]))).sort((a, b) => a.localeCompare(b, 'zh'));
    const searchText = allExercises.map(row =>
      [row.name, row.en, row.notes, ...row.muscles, ...row.equipment].join(' ').toLowerCase());
    return { muscles: tags('muscles'), equipmentOptions: tags('equipment'), searchText };
  }, [allExercises]);
  const tokens = term.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const found = allExercises.filter(
    (row, index) =>
      (tab !== '常用收藏' || favorites.includes(row.id)) &&
      (tab !== '最近使用' || recent.includes(row.id)) &&
      (tab !== '本馆自定义' || row.custom) &&
      (!muscle || row.muscles.includes(muscle)) &&
      (!equipment || row.equipment.includes(equipment)) &&
      (!group || row.category === group) &&
      (!videoOnly || Boolean(row.video || previews?.[row.id])) &&
      tokens.every(token => searchText[index].includes(token)),
  );

  if (tab === '最近使用') found.sort((a, b) => recent.indexOf(a.id) - recent.indexOf(b.id));
  const currentPage = Math.max(0, Math.min(page, Math.ceil(found.length / 12) - 1));

  const freeName = term.trim().slice(0, 60);
  const freeCandidate = allowFreeName && Boolean(onPick) && freeName.length > 0 &&
    !allExercises.some((row) => row.name.toLowerCase() === freeName.toLowerCase());

  function pickFreeName() {
    const row = freeExercise(freeName, freeMuscles);
    setFreeMuscles('');
    if (replace) {
      accept([row]);
      return;
    }
    if (selected.some((item) => item.id === row.id) || selected.length >= capacity) return;
    setSelected([...selected, row]);
  }

  async function createCustomExercise(event: React.FormEvent) {
    event.preventDefault();
    if (!api) return;
    setBusy(true);
    setStatusMsg('');
    try {
      const result = await api<{ exercise: CustomExercise }>('coach/exercises', {
        name: newName,
        category: newCategory,
        muscles: newMuscles,
        equipment: newEquipment,
        notes: newNotes,
      });
      await onCustomChanged?.();
      setNewName('');
      setNewMuscles('');
      setNewEquipment('');
      setNewNotes('');
      setStatusMsg('自定义动作已创建：' + result.exercise.name);
      setDetail(result.exercise);
    } catch (error) {
      setStatusMsg((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function deleteCustomExercise(exercise: LibraryExercise) {
    if (!api || !confirm('确定从本馆动作库删除「' + exercise.name + '」？')) return;
    setBusy(true);
    setStatusMsg('');
    try {
      await api('coach/exercises/delete', { id: exercise.id });
      await onCustomChanged?.();
      setSelected((items) => items.filter((item) => item.id !== exercise.id));
      setDetail(undefined);
      setStatusMsg('已删除自定义动作：' + exercise.name);
    } catch (error) {
      setStatusMsg((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog ref={dialog} className="lib" onCancel={onClose} aria-label="动作资料库">
      <div className="libbar">
        <div>
          <small>{detail?.custom ? '本馆自定义动作' : replace ? '替换动作' : '训练动作'}</small>
          <h2>{detail ? detail.name : '动作资料库'}</h2>
        </div>
        <button autoFocus onClick={onClose}>
          关闭
        </button>
      </div>

      {statusMsg && <output role="status">{statusMsg}</output>}

      {detail ? (
        <div className="detail">
          {detail.en && <p>{detail.en}</p>}
          {previews ? <Player key={detail.id} row={detail} preview={previews[detail.id]} /> : <p>加载演示…</p>}
          <p>
            {[
              CATEGORY_LABELS[detail.category] || detail.category,
              detail.muscles.join('、'),
              detail.equipment.join('、'),
            ]
              .filter(Boolean)
              .join(' ／ ')}
          </p>
          {pickButton(detail)}
          {coach && detail.custom && api && (
            <button disabled={busy} className="alt" onClick={() => deleteCustomExercise(detail)}>
              删除自定义动作
            </button>
          )}
          {!initial && <button onClick={() => setDetail(undefined)}>返回动作列表</button>}
        </div>
      ) : (
        <>
          {coach && api && (
            <details className="custom-ex-box">
              <summary>新建自定义动作</summary>
              <form onSubmit={createCustomExercise} className="custom-ex-form">
                <label>
                  自定义动作名称
                  <input
                    required
                    maxLength={60}
                    placeholder="例如：箱式深蹲 / 壶铃摆荡"
                    value={newName}
                    onChange={(event) => setNewName(event.target.value)}
                  />
                </label>
                <label>
                  动作分类
                  <select value={newCategory} onChange={(event) => setNewCategory(event.target.value)}>
                    {Object.entries(CATEGORY_LABELS).map(([key, label]) => (
                      <option key={key} value={key}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  目标肌群（逗号分隔）
                  <input
                    placeholder="股四头肌、臀大肌"
                    value={newMuscles}
                    onChange={(event) => setNewMuscles(event.target.value)}
                  />
                </label>
                <label>
                  使用器械（逗号分隔）
                  <input
                    placeholder="杠铃、深蹲箱"
                    value={newEquipment}
                    onChange={(event) => setNewEquipment(event.target.value)}
                  />
                </label>
                <label style={{ display: 'grid' }}>
                  动作说明
                  <textarea
                    maxLength={300}
                    placeholder="要领或适用场景（选填）"
                    value={newNotes}
                    onChange={(event) => setNewNotes(event.target.value)}
                  />
                </label>
                <button disabled={busy || !newName.trim()}>保存自定义动作</button>
              </form>
            </details>
          )}

          <div className="library-tabs">
            {(scope ? ['全部', '常用收藏', '最近使用', '本馆自定义'] : ['全部', '本馆自定义']).map((label) => (
              <button
                key={label}
                className={tab === label ? '' : 'alt'}
                aria-pressed={tab === label}
                onClick={() => {
                  setTab(label);
                  setPage(0);
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="libfilters">
            <label>
              搜索动作
              <input
                type="search"
                placeholder="动作、器械或肌群"
                value={term}
                onChange={(event) => {
                  setTerm(event.target.value);
                  setPage(0);
                }}
              />
            </label>
            <label>
              训练类别
              <select
                value={group}
                onChange={(event) => {
                  setGroup(event.target.value);
                  setPage(0);
                }}
              >
                <option value="">全部类别</option>
                {Object.entries(CATEGORY_LABELS).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              目标肌群
              <select
                value={muscle}
                onChange={(event) => {
                  setMuscle(event.target.value);
                  setPage(0);
                }}
              >
                <option value="">全部肌群</option>
                {muscles.map((name) => <option key={name}>{name}</option>)}
              </select>
            </label>
            <label>
              使用器械
              <select
                value={equipment}
                onChange={(event) => {
                  setEquipment(event.target.value);
                  setPage(0);
                }}
              >
                <option value="">全部器械</option>
                {equipmentOptions.map((name) => <option key={name}>{name}</option>)}
              </select>
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={videoOnly}
                onChange={(event) => {
                  setVideoOnly(event.target.checked);
                  setPage(0);
                }}
              />
              有视频
            </label>
          </div>

          <small>符合条件的动作 {found.length} 个</small>
          {freeCandidate && (
            <div className="free-name-box">
              <label>
                目标肌群（逗号分隔，选填）
                <input
                  maxLength={120}
                  placeholder="股四头、臀"
                  value={freeMuscles}
                  onChange={(event) => setFreeMuscles(event.target.value)}
                />
              </label>
              <button
                type="button"
                className="alt"
                disabled={!replace && selected.length >= capacity}
                onClick={pickFreeName}
              >
                {replace ? `替换为自由名称「${freeName}」` : `同时加入自由名称「${freeName}」`}
              </button>
            </div>
          )}
          <div className="move-results">
            {found.slice(currentPage * 12, currentPage * 12 + 12).map((row) => (
              <div key={row.id} className="move-result">
                {scope && (
                  <button
                    className="favorite"
                    aria-label={'收藏' + row.name}
                    aria-pressed={favorites.includes(row.id)}
                    onClick={() => toggleFavorite(row.id)}
                  >
                    {favorites.includes(row.id) ? '★' : '☆'}
                  </button>
                )}
                <button className="move-preview" onClick={() => setDetail(row)} aria-label={'预览' + row.name}>
                  <MoveThumb row={row} preview={previews?.[row.id]} />
                  <b>{row.name}</b>
                  <small>
                    {[row.custom && '本馆', row.muscles.join('、'), row.equipment.join('、'), (row.video || previews?.[row.id]) && '▶ 演示']
                      .filter(Boolean).join(' · ')}
                  </small>
                </button>
                {pickButton(row)}
              </div>
            ))}
          </div>
          {found.length === 0 ? (
            <p>暂无匹配动作，可切换分类或调整筛选条件。</p>
          ) : found.length > 12 && (
            <nav>
              <button disabled={!currentPage} onClick={() => setPage(currentPage - 1)}>上一页</button>
              {currentPage + 1} / {Math.ceil(found.length / 12)}
              <button disabled={(currentPage + 1) * 12 >= found.length} onClick={() => setPage(currentPage + 1)}>
                下一页
              </button>
            </nav>
          )}
        </>
      )}
      {onPick && !replace && (
        <div className="pick-footer">
          <div>
            {selected.length === 0 && <small>按选择顺序加入，还可选 {capacity} 个动作</small>}
            {selected.map((row, index) => (
              <button
                key={row.id}
                className="alt"
                aria-label={'取消选择' + row.name}
                onClick={() => setSelected(selected.filter((item) => item.id !== row.id))}
              >
                {index + 1} · {row.name} ×
              </button>
            ))}
          </div>
          <button disabled={!selected.length || busy} onClick={() => accept(selected)}>
            {confirmLabel}（{selected.length}）
          </button>
        </div>
      )}
    </dialog>
  );
}
