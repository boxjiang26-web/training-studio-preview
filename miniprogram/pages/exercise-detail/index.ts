import {
  applyPageChrome, getAppearancePref, watchPageAppearance, themeClassFor,
} from '../../utils/theme';
import type { AppearancePref } from '../../utils/theme';
import { getExercises } from '../../utils/api';
import type { Exercise } from '../../utils/api';
import { getApiBaseUrl } from '../../utils/config';
import { errorText } from '../../utils/format';
import { requireMembership } from '../../utils/navigation';

const categories: Record<string, string> = {
  lower_strength: '下肢力量',
  upper_strength: '上肢力量',
  power_conditioning: '爆发与体能',
  prep_recovery: '准备与恢复',
  core: '核心',
  neck_specialty: '颈部专项',
  full_body_strength: '全身力量',
  custom: '本馆自定义',
  basic: '基础动作',
};

function actionName(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch (error) {
    if (error instanceof URIError) return value;
    throw error;
  }
}

function describe(row: Exercise, base: string) {
  const category = categories[row.category] || row.category;
  const muscles = row.muscles.join('、');
  const equipment = row.equipment.join('、');
  return {
    ...row, category, muscles, equipment,
    original: row.video,
    originalPoster: row.poster,
    video: row.preview ? base + row.preview + '.mp4' : row.video,
    poster: row.preview ? base + row.preview + '.webp' : row.poster,
    search: [row.name, row.en, category, muscles, equipment].join(' ').toLowerCase(),
    gif: row.video ? base + '/exercise-preview/' + row.id + '.gif' : '',
  };
}

type Detail = ReturnType<typeof describe>;
const pageSize = 30;

Page({
  data: {
    themeClass: themeClassFor(getAppearancePref()),
    loading: true,
    error: '',
    keyword: '',
    groups: ['全部'],
    group: 0,
    rows: [] as Pick<Detail, 'name' | 'category' | 'id'>[],
    count: 0,
    detail: null as Detail | null,
    gif: false,
    failed: false,
  },
  catalog: [] as Detail[],
  initialName: '',

  onLoad(query: WechatMiniprogram.Query) {
    if (!requireMembership()) return;
    this.initialName = query.name || '';
    void this.load();
  },

  async load(): Promise<void> {
    this.setData({ loading: true, error: '' });
    try {
      const name = actionName(this.initialName);
      const { catalog, customExercises, moves } = await getExercises(name);
      const base = getApiBaseUrl();
      const rows: Exercise[] = [...customExercises, ...catalog];
      for (const name of moves) {
        if (!rows.some(row => row.name === name)) {
          rows.push({ id: 'basic-' + name, name, category: 'basic', muscles: [], equipment: [] });
        }
      }
      this.catalog = rows.map(row => describe(row, base));
      if (name && !this.catalog.some(row => row.name === name)) {
        this.initialName = '';
        return await this.load();
      }
      const groups = ['全部', ...new Set(this.catalog.map(row => row.category))];
      const detail = this.catalog.find(row => row.name === name);
      this.setData({ groups, loading: false, detail: detail ?? null });
      this.filter();
    } catch (error) {
      this.setData({ loading: false, error: errorText(error) });
    }
  },

  filter(limit: number = pageSize) {
    const { keyword, group, groups } = this.data;
    const term = keyword.trim().toLowerCase();
    const matches = this.catalog.filter(row =>
      (!group || row.category === groups[group]) && row.search.includes(term));
    const rows = matches.slice(0, limit).map(({ name, category, id }) => ({ name, category, id }));
    this.setData({ count: matches.length, rows });
  },

  search(event: WechatMiniprogram.Input) {
    this.setData({ keyword: event.detail.value });
    this.filter();
  },

  chooseGroup(event: WechatMiniprogram.Input) {
    this.setData({ group: Number(event.detail.value) });
    this.filter();
  },

  more() {
    this.filter(this.data.rows.length + pageSize);
  },

  select(event: WechatMiniprogram.Tap) {
    const detail = this.catalog.find(row => row.id === event.currentTarget.dataset.id);
    if (detail) this.setData({ detail, failed: false, gif: false });
  },

  browse() {
    this.setData({ detail: null, failed: false, gif: false });
    if (this.initialName) {
      this.initialName = '';
      void this.load();
    }
  },

  switchMedia(event: WechatMiniprogram.Tap) {
    this.setData({ gif: event.currentTarget.dataset.mode === 'gif', failed: false });
  },

  mediaError() {
    const { detail, gif } = this.data;
    if (!gif && detail?.original && detail.video !== detail.original) {
      this.setData({ detail: { ...detail, video: detail.original, poster: detail.originalPoster } });
      return;
    }
    this.setData({ failed: true });
  },

  stopAppearance: null as (() => void) | null,

  onShow() {
    this.stopAppearance?.();
    const refreshAppearance = (pref: AppearancePref): void => {
      this.setData({ themeClass: themeClassFor(pref) });
      applyPageChrome(pref, { isTabPage: false });
    };
    this.stopAppearance = watchPageAppearance(this, refreshAppearance);
  },

  onHide() {
    this.stopAppearance?.();
    this.stopAppearance = null;
  },

  onUnload() {
    this.stopAppearance?.();
    this.stopAppearance = null;
  },
});
