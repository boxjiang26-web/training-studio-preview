import React, { useEffect, useState } from 'react';
import type {
  ApiClient,
  CustomExercise,
  ExerciseItem,
  LoadUnit,
  PreviousPerformance,
  SetTarget,
  TrainingMethod,
} from '../../shared/types';
import {
  calculateSuggestedLoadFrom1RM,
  resolveDefaultBodyweightLoad,
} from '../../shared/strength-calc';
import { Library, lookup, libraryExerciseUnit, libraryLoadUnit, type LibraryExercise } from '../library';
import { identify, keyOf } from './draft-session';

const methods: Record<TrainingMethod, string> = {
  normal: '普通组',
  superset: '超级组',
  compound: '复合组',
  progression: '递进组',
  drop: '递减组',
};

function getTargets(item: ExerciseItem, sets = item.sets): SetTarget[] {
  return Array.from({ length: sets }, (_, index) => item.setTargets?.[index] ?? {
    qty: item.qty,
    load: item.load ?? null,
    targetRpe: item.targetRpe ?? null,
  });
}

function withoutGroup(item: ExerciseItem): ExerciseItem {
  return { ...item, method: 'normal', groupId: undefined };
}

function ungroupSingletons(items: ExerciseItem[]): ExerciseItem[] {
  return items.map((item, index) => {
    if (!item.groupId || [items[index - 1], items[index + 1]].some((other) => other?.groupId === item.groupId)) {
      return item;
    }
    return withoutGroup(item);
  });
}

function changeMethod(items: ExerciseItem[], index: number, method: TrainingMethod): ExerciseItem[] {
  const current = items[index];
  if (method === 'compound' || method === 'superset') {
    const sibling = items[index + 1] && !items[index + 1].groupId ? index + 1 : index - 1;
    const groupId = current.groupId || 'group-' + Date.now() + '-' + keyOf(current);
    return items.map((item, i) => {
      const included = current.groupId ? item.groupId === groupId : i === index || i === sibling;
      return included ? { ...item, method, groupId } : item;
    });
  }

  // When leaving a group from the middle, keep the two runs independent.
  const nextGroup = 'group-' + Date.now() + '-' + keyOf(current);
  return ungroupSingletons(items.map((item, i) => {
    if (i === index) return { ...item, method, groupId: undefined };
    if (i > index && current.groupId && item.groupId === current.groupId) {
      return { ...item, groupId: nextGroup };
    }
    return item;
  }));
}

function move(items: ExerciseItem[], index: number, step: number): ExerciseItem[] {
  const next = [...items];
  const from = items[index].groupId;
  const to = items[index + step].groupId;
  if (from === to) {
    [next[index], next[index + step]] = [next[index + step], next[index]];
    return next;
  }
  // Crossing a group boundary moves the entire block and never splits it.
  const count = (id: string) => id ? items.filter((item) => item.groupId === id).length : 1;
  const start = step < 0 ? index : index + 1 - count(from);
  const block = next.splice(start, count(from));
  next.splice(start + step * count(to), 0, ...block);
  return next;
}

interface TargetFieldsProps {
  target: SetTarget;
  unit: LoadUnit;
  prefix?: string;
  update: (patch: Partial<SetTarget>) => void;
}

function parseLoadInput(raw: string, unit: LoadUnit): number | null {
  if (raw === '') return null;
  const num = Number(raw);
  if (!Number.isFinite(num)) return null;
  const factor = unit === 'kg' ? 10 : 100;
  return Math.round(num * factor) / factor;
}

function loadStep(unit: LoadUnit): number {
  return unit === 'kg' ? 0.1 : 0.01;
}

function TargetFields({ target, unit, prefix = '', update }: TargetFieldsProps) {
  const [qtyDraft, setQtyDraft] = useState<string | null>(null);
  const [loadDraft, setLoadDraft] = useState<string | null>(null);
  return (
    <>
      <label>
        {prefix ? '数量' : '每组'}
        <input
          aria-label={prefix + '每组'}
          type="number"
          min={1}
          max={3600}
          value={qtyDraft ?? (target.qty || '')}
          onChange={(event) => {
            const raw = event.target.value;
            setQtyDraft(raw);
            const parsed = Number(raw);
            if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 3600) {
              update({ qty: parsed });
            }
          }}
          onBlur={() => setQtyDraft(null)}
        />
      </label>
      {unit !== '自重' && (
        <label>
          负荷
          <input
            aria-label={prefix + '负荷'}
            type="number"
            min={unit === '%1RM' ? 1 : 0}
            max={unit === '%1RM' ? 200 : 2000}
            step={loadStep(unit)}
            placeholder={unit}
            value={loadDraft ?? (target.load ?? '')}
            onChange={(event) => {
              const raw = event.target.value;
              setLoadDraft(raw);
              const parsed = parseLoadInput(raw, unit);
              if (raw === '' || parsed !== null) update({ load: parsed });
            }}
            onBlur={() => setLoadDraft(null)}
          />
        </label>
      )}
      <label>
        目标 RPE
        <input
          aria-label={prefix + '目标 RPE'}
          type="number"
          min={1}
          max={10}
          step="0.5"
          placeholder="选填"
          value={target.targetRpe ?? ''}
          onChange={(event) => update({
            targetRpe: event.target.value === '' ? null : Number(event.target.value),
          })}
        />
      </label>
    </>
  );
}

interface FieldsProps {
  item: ExerciseItem;
  e1rm?: number;
  locked: boolean;
  update: (patch: Partial<ExerciseItem>) => void;
}

function Fields({ item, e1rm, locked, update }: FieldsProps) {
  const [expanded, setExpanded] = useState(Boolean(item.setTargets));
  useEffect(() => {
    if (item.method === 'progression' || item.method === 'drop') setExpanded(true);
  }, [item.method]);
  const unit = item.loadUnit ?? (item.load != null ? 'kg' : '自重');
  const targets = getTargets(item);
  const percent = unit === '%1RM' && (item.load > 0 || targets.some((target) => target.load > 0));
  const convert = (value?: number) => value == null ? null : calculateSuggestedLoadFrom1RM(e1rm, value);

  function setUnit(loadUnit: LoadUnit) {
    if (loadUnit === '自重') {
      update({
        loadUnit,
        load: null,
        setTargets: item.setTargets?.map((target): SetTarget => ({ ...target, load: null })),
      });
    } else {
      update({ loadUnit });
    }
  }

  function updateTarget(index: number, patch: Partial<SetTarget>) {
    update({
      setTargets: targets.map((target, i) => i === index ? { ...target, ...patch } : target),
    });
  }

  return (
    <>
      <fieldset className="rx-grid" disabled={locked}>
        <label>
          组数
          <select
            aria-label="组数"
            value={item.sets}
            onChange={(event) => {
              const sets = Number(event.target.value);
              update({ sets, setTargets: item.setTargets ? getTargets(item, sets) : undefined });
            }}
          >
            {Array.from({ length: 30 }, (_, index) => <option key={index}>{index + 1}</option>)}
          </select>
        </label>
        <label>
          单位
          <select
            aria-label="单位"
            value={item.unit}
            onChange={(event) => update({ unit: event.target.value as ExerciseItem['unit'] })}
          >
            <option>次</option>
            <option>秒</option>
          </select>
        </label>
        <label>
          负荷类型
          <select aria-label="负荷类型" value={unit} onChange={(event) => setUnit(event.target.value as LoadUnit)}>
            <option>自重</option>
            <option>kg</option>
            <option>lb</option>
            <option>%1RM</option>
          </select>
        </label>
        <TargetFields
          target={item}
          unit={unit}
          update={(patch) => update({
            ...patch,
            setTargets: item.setTargets?.map((target) => ({ ...target, ...patch })),
          })}
        />
        <label>
          间歇(秒)
          <input
            type="number"
            min={0}
            max={1800}
            placeholder="选填"
            value={item.restSec ?? ''}
            onChange={(event) => update({
              restSec: event.target.value === '' ? null : Number(event.target.value),
            })}
          />
        </label>
      </fieldset>

      <div className="rx-options">
        <button className="alt" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? '收起逐组' : item.setTargets ? '查看逐组目标' : '逐组设置'}
        </button>
        <details open={Boolean(item.tempo || item.cue) || undefined}>
          <summary>节奏与提示</summary>
          <label>
            节奏 Tempo
            <input
              disabled={locked}
              maxLength={16}
              placeholder="3-1-1-0"
              value={item.tempo ?? ''}
              onChange={(event) => update({ tempo: event.target.value })}
            />
          </label>
          <label>
            提示备注
            <input
              disabled={locked}
              maxLength={120}
              placeholder="要点或注意事项"
              value={item.cue ?? ''}
              onChange={(event) => update({ cue: event.target.value })}
            />
          </label>
        </details>
        {item.setTargets && <small>已逐组设置，修改上方每组、负荷或 RPE 将同步该列</small>}
      </div>

      {expanded && (
        <fieldset disabled={locked} className="rx-targets">
          {targets.map((target, index) => {
            const prefix = '第 ' + (index + 1) + ' 组';
            return (
              <div key={index} className="rx-target">
                <b>{index + 1}</b>
                <TargetFields
                  target={target}
                  unit={unit}
                  prefix={prefix}
                  update={(patch) => updateTarget(index, patch)}
                />
                <label className="check">
                  <input
                    type="checkbox"
                    aria-label={prefix + '热身'}
                    checked={Boolean(target.warmup)}
                    onChange={(event) => updateTarget(index, { warmup: event.target.checked })}
                  />
                  热身
                </label>
              </div>
            );
          })}
          {item.setTargets && !locked && (
            <button
              className="alt"
              onClick={() => {
                if (confirm('用整动作目标重置全部组，并取消热身标记？')) update({ setTargets: undefined });
              }}
            >
              恢复统一目标
            </button>
          )}
        </fieldset>
      )}

      {percent && (
        <div className="rx-convert">
          {!e1rm ? <small>暂无该动作 1RM 记录</small> : (
            <>
              <span>
                最新 1RM {e1rm} kg → 建议 {item.setTargets
                  ? targets.map((target) => convert(target.load) ?? '—').join(' / ')
                  : convert(item.load)} kg
              </span>
              {!locked && (
                <button onClick={() => update({
                  loadUnit: 'kg',
                  load: convert(item.load),
                  setTargets: item.setTargets?.map((target) => ({ ...target, load: convert(target.load) })),
                })}>
                  套用为 kg
                </button>
              )}
            </>
          )}
        </div>
      )}
    </>
  );
}

interface PrescriptionProps {
  api: ApiClient;
  scope: string;
  items: ExerciseItem[];
  exercises: CustomExercise[];
  latestE1rms: Record<string, number>;
  previousPerformances?: Record<string, PreviousPerformance>;
  bodyWeightKg?: number | null;
  onCustomChanged: () => Promise<void>;
  onChange: (items: ExerciseItem[]) => void;
  onEmpty?: () => void;
  library?: boolean;
  closeLibrary?: () => void;
  readOnly?: boolean;
  startedItems?: boolean[];
  structureLocked?: boolean;
  onReplace?: (index: number, row: LibraryExercise) => void;
}

export function PrescriptionEditor({
  api,
  scope,
  items,
  exercises,
  latestE1rms,
  previousPerformances,
  bodyWeightKg,
  onCustomChanged,
  onChange,
  onEmpty,
  library,
  closeLibrary,
  readOnly,
  startedItems,
  structureLocked,
  onReplace,
}: PrescriptionProps) {
  const [picker, setPicker] = useState<'add' | number | null>(null);
  const [preview, setPreview] = useState('');
  const locked = readOnly || Boolean(startedItems) || Boolean(structureLocked);
  const replacing = typeof picker === 'number';

  function update(index: number, patch: Partial<ExerciseItem>) {
    onChange(items.map((item, i) => i === index ? { ...item, ...patch } : item));
  }

  function applyPrevious(index: number, prev: PreviousPerformance) {
    const item = items[index];
    const doneSets = prev.sets.filter((entry) => entry.done);
    const source = doneSets.length ? doneSets : prev.sets;
    if (!source.length) return;
    const sets = Math.min(30, Math.max(1, source.length));
    const weightedSets = source.filter((entry) => entry.weight != null && entry.weight > 0);
    const hasWeight = weightedSets.length > 0;
    const first = source[0];
    const unit: LoadUnit = hasWeight ? first.unit : '自重';
    const firstQty = Math.min(3600, Math.max(1, Math.round(first.reps ?? item.qty)));
    const firstLoad = hasWeight ? (first.weight ?? null) : null;
    const uniform = source.every((entry) =>
      Math.round(entry.reps ?? item.qty) === firstQty &&
      (hasWeight ? (entry.weight ?? null) === firstLoad : true),
    );
    update(index, {
      sets,
      qty: firstQty,
      loadUnit: unit,
      load: firstLoad,
      setTargets: uniform
        ? undefined
        : source.slice(0, sets).map((entry): SetTarget => ({
            qty: Math.min(3600, Math.max(1, Math.round(entry.reps ?? firstQty))),
            load: hasWeight ? (entry.weight ?? null) : null,
          })),
    });
  }

  function choose(rows: LibraryExercise[]) {
    if (replacing) {
      if (startedItems?.[picker]) return;
      const row = rows[0];
      const item = items[picker];
      if (item.name === row.name) return;
      if (onReplace) {
        onReplace(picker, row);
        return;
      }
      const autoBw = resolveDefaultBodyweightLoad(row.name, bodyWeightKg);
      update(picker, {
        name: row.name,
        loadUnit: autoBw != null ? 'kg' : libraryLoadUnit(row),
        load: autoBw,
        setTargets: item.setTargets?.map((target): SetTarget => ({ ...target, load: autoBw })),
      });
    } else if (!locked) {
      onChange([...items, ...rows.map((row) => {
        const autoBw = resolveDefaultBodyweightLoad(row.name, bodyWeightKg);
        const unit = libraryExerciseUnit(row);
        return identify({
          name: row.name,
          sets: 3,
          qty: unit === '秒' ? 30 : 10,
          unit,
          loadUnit: autoBw != null ? 'kg' : libraryLoadUnit(row),
          ...(autoBw != null ? { load: autoBw } : {}),
        });
      })]);
    }
  }

  return (
    <div className="prescriptions">
      {(library || picker !== null) && (
        <Library
          scope={scope}
          coach
          api={api}
          customExercises={exercises}
          onCustomChanged={onCustomChanged}
          replace={replacing}
          capacity={50 - items.length}
          onPick={readOnly || (startedItems && !replacing) ? undefined : choose}
          onClose={() => {
            setPicker(null);
            closeLibrary?.();
          }}
        />
      )}
      {preview && (
        <Library initial={preview} customExercises={exercises} onClose={() => setPreview('')} />
      )}
      {items.map((item, index) => {
        const group = item.groupId;
        const previous = items[index - 1];
        const next = items[index + 1];
        const partner = next && !next.groupId ? next : previous && !previous.groupId ? previous : null;
        const groupStart = group && previous?.groupId !== group;
        const groupEnd = group && next?.groupId !== group;
        const started = startedItems?.[index];
        const canPreview = lookup.has(item.name) || exercises.some((exercise) => exercise.name === item.name);
        const updateItem = (patch: Partial<ExerciseItem>) => update(index, patch);
        return (
          <article
            className="plan-editor-item"
            key={keyOf(item)}
            data-grouped={Boolean(group)}
            data-start={Boolean(groupStart)}
            data-end={Boolean(groupEnd)}
          >
            {groupStart && (
              <div className="group-title">
                {methods[item.method]} · {items.filter((other) => other.groupId === group).length} 个动作轮流执行
              </div>
            )}
            <div className="rx-heading">
              <span className="rx-order">{index + 1}</span>
              <strong className="rx-name">{item.name}</strong>
              {canPreview && <button className="alt" onClick={() => setPreview(item.name)}>预览</button>}
              {!readOnly && !started && <button className="alt" onClick={() => setPicker(index)}>换动作</button>}
              {started && <small>已开始</small>}
              {locked ? <small>{methods[item.method ?? 'normal']}</small> : (
                <>
                  <select
                    aria-label="训练方式"
                    value={item.method ?? 'normal'}
                    title={partner && !group ? '组合时与「' + partner.name + '」轮流执行' : undefined}
                    onChange={(event) => onChange(changeMethod(items, index, event.target.value as TrainingMethod))}
                  >
                    {Object.entries(methods).map(([value, label]) => (
                      <option
                        key={value}
                        value={value}
                        disabled={(value === 'superset' || value === 'compound') && !group && !partner}
                      >
                        {label}
                      </option>
                    ))}
                  </select>
                  <button className="alt" disabled={!previous} onClick={() => onChange(move(items, index, -1))}>
                    上移
                  </button>
                  <button className="alt" disabled={!next} onClick={() => onChange(move(items, index, 1))}>
                    下移
                  </button>
                  <button
                    className="rx-remove"
                    onClick={() => {
                      if (items.length === 1 && onEmpty) onEmpty();
                      else onChange(ungroupSingletons(items.filter((_, i) => i !== index)));
                    }}
                  >
                    移除
                  </button>
                </>
              )}
            </div>
            <Fields item={item} e1rm={latestE1rms[item.name]} locked={locked} update={updateItem} />
            {previousPerformances?.[item.name] && (
              <div className="rx-prev">
                <small>
                  上次 {previousPerformances[item.name].day.slice(5)}：{previousPerformances[item.name].summary}
                </small>
                {!locked && (
                  <button
                    type="button"
                    className="alt"
                    onClick={() => applyPrevious(index, previousPerformances[item.name])}
                  >
                    沿用上次
                  </button>
                )}
              </div>
            )}
            {!locked && groupEnd && next && !next.groupId && (
              <button className="alt" onClick={() => update(index + 1, { method: item.method, groupId: group })}>
                将「{next.name}」加入本组
              </button>
            )}
          </article>
        );
      })}
      {!locked && (
        <button className="alt add-move" disabled={items.length >= 50} onClick={() => setPicker('add')}>
          {items.length >= 50 ? '已达 50 个动作上限' : '添加动作'}
        </button>
      )}
    </div>
  );
}
