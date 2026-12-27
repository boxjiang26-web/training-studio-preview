import { MACRO_MUSCLE_GROUPS, muscleGroupFor } from '../../utils/muscle-groups';
import type { MuscleGroup } from '../../utils/muscle-groups';
import type { CoachCatalogItem, CustomExercise, ExerciseUnit, LoadUnit } from '../../utils/types';

export const PICKER_GROUPS = ['全部', '常用', ...MACRO_MUSCLE_GROUPS, '本馆'] as const;
export type PickerGroup = typeof PICKER_GROUPS[number];
export const MUSCLE_TAG_CHOICES = [...MACRO_MUSCLE_GROUPS] as MuscleGroup[];

export interface PickerExerciseItem {
  name: string;
  group: MuscleGroup;
  muscles: string[];
  equipment: string[];
  custom: boolean;
  recent: boolean;
  defaultLoadUnit: Exclude<LoadUnit, '%1RM'>;
  defaultUnit: ExerciseUnit;
  metaText: string;
}

export interface PickerOptionView extends PickerExerciseItem {
  selected: boolean;
}

const WEIGHTED_EQUIPMENT_RE = /杠铃|哑铃|壶铃|龙门架|绳索|史密斯|机|推胸|下拉|药球|雪橇|杠片|负重|地雷杠/;
const WEIGHTED_NAME_RE = /杠铃|哑铃|壶铃|史密斯|龙门架|绳索|器械|倒蹬|腿举|坐姿推|高位下拉|哈克|负重|蝴蝶机|推胸机|弯举|划船|卧推|深蹲|硬拉|推举|飞鸟|提踵/;
const BODYWEIGHT_OVERRIDE_RE = /徒手|俯卧撑|引体向上|平板支撑|侧支撑|拉伸|放松|卷腹|跳箱|跳深|波比|开合跳|慢跑|跑步|跳绳|熊爬|爬行|靠墙/;
const TIMED_NAME_RE = /平板支撑|侧支撑|支撑(?!划船)|静态|等长|保持|拉伸|放松|挂杠|慢跑|跑步|骑行|行走|跳绳|爬行|熊爬|椭圆机|靠墙静蹲|静蹲|桥\(等长\)/;

export function inferLoadUnit(name: string, equipment: readonly string[] = []): Exclude<LoadUnit, '%1RM'> {
  if (equipment.length) {
    if (equipment.some(item => WEIGHTED_EQUIPMENT_RE.test(item))) return 'kg';
    if (equipment.some(item => /自重/.test(item))) return '自重';
  }
  if (BODYWEIGHT_OVERRIDE_RE.test(name) && !/杠铃|哑铃|壶铃|负重|器械|龙门架|史密斯/.test(name)) {
    return '自重';
  }
  if (WEIGHTED_NAME_RE.test(name)) return 'kg';
  return '自重';
}

export function inferExerciseUnit(name: string): ExerciseUnit {
  return TIMED_NAME_RE.test(name) ? '秒' : '次';
}

export function buildCatalogIndex(
  catalog: readonly CoachCatalogItem[],
  customExercises: readonly CustomExercise[],
  fallbackMoves: readonly string[],
  recentNames: readonly string[],
): PickerExerciseItem[] {
  const recentSet = new Set(recentNames);
  const byName = new Map<string, PickerExerciseItem>();

  const register = (
    name: string,
    muscles: readonly string[],
    equipment: readonly string[],
    custom: boolean,
  ) => {
    const clean = name.trim();
    if (!clean) return;
    const group = muscleGroupFor(clean, muscles);
    const defaultLoadUnit = inferLoadUnit(clean, equipment);
    const defaultUnit = inferExerciseUnit(clean);
    const metaParts = [
      custom ? '本馆' : group,
      defaultLoadUnit === '自重' ? '自重' : '负重',
      defaultUnit === '秒' ? '计时' : '',
    ].filter(Boolean);
    byName.set(clean, {
      name: clean,
      group,
      muscles: [...muscles],
      equipment: [...equipment],
      custom,
      recent: recentSet.has(clean),
      defaultLoadUnit,
      defaultUnit,
      metaText: metaParts.join(' · '),
    });
  };

  for (const row of catalog) {
    register(row.name, row.muscles ?? [], row.equipment ?? [], false);
  }
  for (const row of customExercises) {
    register(row.name, row.muscles ?? [], row.equipment ?? [], true);
  }
  for (const move of fallbackMoves) {
    if (!byName.has(move)) {
      register(move, [], [], false);
    }
  }
  for (const name of recentNames) {
    if (!byName.has(name)) {
      register(name, [], [], false);
    }
  }

  // Sort: recent first, then custom, then built-in order
  const list = Array.from(byName.values());
  const recentOrder = new Map(recentNames.map((n, idx) => [n, idx]));
  list.sort((a, b) => {
    const ra = recentOrder.has(a.name) ? recentOrder.get(a.name)! : 9999;
    const rb = recentOrder.has(b.name) ? recentOrder.get(b.name)! : 9999;
    if (ra !== rb) return ra - rb;
    if (a.custom !== b.custom) return a.custom ? -1 : 1;
    return 0;
  });
  return list;
}

export function filterPickerItems(
  index: readonly PickerExerciseItem[],
  options: {
    query: string;
    group: PickerGroup;
    selectedNames: readonly string[];
    limit?: number;
  },
): { matches: PickerOptionView[]; canUseFreeText: boolean } {
  const term = options.query.trim();
  const lower = term.toLowerCase();
  const selectedSet = new Set(options.selectedNames);
  const limit = options.limit ?? 24;

  let exact = false;
  const filtered: PickerOptionView[] = [];

  for (const item of index) {
    if (term && item.name === term) exact = true;
    if (options.group === '常用' && !item.recent) continue;
    if (options.group === '本馆' && !item.custom) continue;
    if (options.group !== '全部' && options.group !== '常用' && options.group !== '本馆' && item.group !== options.group) {
      continue;
    }
    if (term) {
      const hitName = item.name.toLowerCase().includes(lower);
      const hitMuscle = item.muscles.some(m => m.toLowerCase().includes(lower)) || item.group.includes(term);
      if (!hitName && !hitMuscle) continue;
    }
    filtered.push({ ...item, selected: selectedSet.has(item.name) });
    if (filtered.length >= limit) break;
  }

  // Also check exact match across whole index even when filtered by a specific group
  if (term && !exact) {
    exact = index.some(item => item.name === term);
  }

  return {
    matches: filtered,
    canUseFreeText: Boolean(term && !exact),
  };
}

export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const min = Math.floor(s / 60);
  const rem = s % 60;
  return min > 0 ? `${min}:${String(rem).padStart(2, '0')}` : `${rem}s`;
}
