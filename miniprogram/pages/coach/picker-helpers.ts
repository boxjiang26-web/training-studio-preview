import { getApiBaseUrl } from '../../utils/config';
import { inferExerciseUnit, inferLoadUnit } from '../../utils/strength-calc';
import { MACRO_MUSCLE_GROUPS, muscleGroupFor } from '../../utils/muscle-groups';
import type { MuscleGroup } from '../../utils/muscle-groups';
import type { CoachCatalogItem, CustomExercise, ExerciseUnit, LoadUnit } from '../../utils/types';

export const PICKER_PAGE_SIZE = 30;
export const PICKER_GROUPS = ['全部', '常用', ...MACRO_MUSCLE_GROUPS, '本馆'] as const;
export type PickerGroup = typeof PICKER_GROUPS[number];
export const MUSCLE_TAG_CHOICES = [...MACRO_MUSCLE_GROUPS] as MuscleGroup[];

export interface PickerExerciseItem {
  name: string;
  en: string;
  poster: string;
  thumbnail: string;
  previewVideo: string;
  video: string;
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

function mediaUrl(path?: string): string {
  if (!path) return '';
  return /^https?:\/\//i.test(path) ? path : getApiBaseUrl() + '/' + path.replace(/^\//, '');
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
    source?: CoachCatalogItem,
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
    const original = byName.get(clean);
    const prefix = mediaUrl(source?.preview);
    const poster = mediaUrl(source?.poster) || original?.poster || '';
    const video = mediaUrl(source?.video) || original?.video || '';
    byName.set(clean, {
      en: source?.en || original?.en || '',
      poster,
      video,
      thumbnail: prefix ? prefix + '.webp' : original?.thumbnail || poster,
      previewVideo: prefix ? prefix + '.mp4' : original?.previewVideo || video,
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
    register(row.name, row.muscles ?? [], row.equipment ?? [], false, row);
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
): { matches: PickerOptionView[]; canUseFreeText: boolean; total: number } {
  const term = options.query.trim();
  const lower = term.toLowerCase();
  const selectedSet = new Set(options.selectedNames);
  const limit = options.limit ?? PICKER_PAGE_SIZE;

  let total = 0;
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
      const values = [item.name, item.en, item.group, ...item.muscles, ...item.equipment];
      if (!values.some(value => value.toLowerCase().includes(lower))) continue;
    }
    total++;
    if (total <= limit) filtered.push({ ...item, selected: selectedSet.has(item.name) });
  }

  return {
    total,
    matches: filtered,
    canUseFreeText: Boolean(term && !exact && !selectedSet.has(term)),
  };
}

export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const min = Math.floor(s / 60);
  const rem = s % 60;
  return min > 0 ? `${min}:${String(rem).padStart(2, '0')}` : `${rem}s`;
}
