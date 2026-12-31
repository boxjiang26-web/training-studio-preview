import { accentPalette, resolveSystemTheme } from './canvas-charts';
import type { AccentKey } from './canvas-charts';

export type { AccentKey };
export type ThemeMode = 'system' | 'light' | 'dark';
export interface AppearancePref {
  mode: ThemeMode;
  accent: AccentKey;
}

export const appearanceModes = [
  { key: 'system', label: '跟随系统' },
  { key: 'light', label: '浅色' },
  { key: 'dark', label: '深色' },
] as const;

export const appearanceAccents = [
  { key: 'emerald', label: '翠绿' },
  { key: 'cyan', label: '青蓝' },
  { key: 'indigo', label: '靛紫' },
  { key: 'amber', label: '琥珀橙' },
  { key: 'coral', label: '活力玫红' },
] as const;

export function appearanceSummary(pref: AppearancePref): string {
  const mode = appearanceModes.find(item => item.key === pref.mode);
  const accent = appearanceAccents.find(item => item.key === pref.accent);
  return mode?.label + ' · ' + accent?.label;
}

type Theme = WechatMiniprogram.Theme;
type Listener = (pref: AppearancePref, theme: Theme) => void;

const storageKey = 'bodywork_appearance_v1';
const defaults: AppearancePref = { mode: 'system', accent: 'emerald' };
const listeners = new Set<Listener>();
let listening = false;
let systemTheme: Theme | undefined;

function validated(value: unknown): AppearancePref {
  if (value && typeof value === 'object') {
    const { mode, accent } = value as Partial<AppearancePref>;
    if ((mode === 'system' || mode === 'light' || mode === 'dark')
      && (accent === 'emerald' || accent === 'cyan' || accent === 'indigo'
        || accent === 'amber' || accent === 'coral')) {
      return { mode, accent };
    }
  }
  return { ...defaults };
}

export function getAppearancePref(): AppearancePref {
  try {
    return validated(wx.getStorageSync(storageKey));
  } catch {
    return { ...defaults };
  }
}

export function resolveEffectiveTheme(pref: AppearancePref = getAppearancePref()): Theme {
  if (pref.mode !== 'system') return pref.mode;
  return systemTheme ?? resolveSystemTheme();
}

export function themeClassFor(pref: AppearancePref = getAppearancePref()): string {
  return 'theme-' + resolveEffectiveTheme(pref) + ' accent-' + pref.accent;
}

export function accentPaletteFor(pref: AppearancePref = getAppearancePref()) {
  return accentPalette(resolveEffectiveTheme(pref), pref.accent);
}

function dispatch(pref: AppearancePref): void {
  const theme = resolveEffectiveTheme(pref);
  for (const listener of [...listeners]) listener(pref, theme);
}

export function setAppearancePref(patch: Partial<AppearancePref>): AppearancePref {
  let pref = validated({ ...getAppearancePref(), ...patch });
  try {
    wx.setStorageSync(storageKey, pref);
  } catch {
    pref = { ...defaults };
  }
  dispatch(pref);
  return pref;
}

const handleSystemChange: WechatMiniprogram.ThemeListener = ({ theme }) => {
  systemTheme = theme;
  const pref = getAppearancePref();
  if (pref.mode === 'system') dispatch(pref);
};

export function onAppearanceChange(listener: Listener): () => void {
  listeners.add(listener);
  if (!listening && wx.onThemeChange) {
    wx.onThemeChange(handleSystemChange);
    listening = true;
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size && listening && wx.offThemeChange) {
      wx.offThemeChange(handleSystemChange);
      listening = false;
      systemTheme = undefined;
    }
  };
}

export function isTopPage(page: object): boolean {
  if (typeof getCurrentPages !== 'function') return false;
  const stack = getCurrentPages();
  return stack[stack.length - 1] === page;
}

// A redirect can change the stack before onShow or before the outgoing page receives onHide.
export function watchPageAppearance(page: object, refresh: Listener): (() => void) | null {
  if (!isTopPage(page)) return null;
  const pref = getAppearancePref();
  refresh(pref, resolveEffectiveTheme(pref));
  const stop = onAppearanceChange((next, theme) => {
    if (!isTopPage(page)) {
      stop();
      return;
    }
    refresh(next, theme);
  });
  return stop;
}

// Some base libraries reject native updates while the page is switching.
function updateChrome(update: (fail: () => void) => void): void {
  try {
    update(() => undefined);
  } catch {
    return; // Keep the native fallback. The next onShow reapplies all colors.
  }
}

export function applyPageChrome(pref: AppearancePref, { isTabPage }: { isTabPage: boolean }): void {
  const dark = resolveEffectiveTheme(pref) === 'dark';
  const backgroundColor = dark ? '#0D0F12' : '#F2F2F7';
  updateChrome(fail => wx.setNavigationBarColor?.({
    backgroundColor,
    frontColor: dark ? '#ffffff' : '#000000',
    fail,
  }));
  updateChrome(fail => wx.setBackgroundColor?.({
    backgroundColor,
    backgroundColorTop: backgroundColor,
    backgroundColorBottom: backgroundColor,
    fail,
  }));
  if (!isTabPage || typeof getCurrentPages !== 'function') return;
  const pages = getCurrentPages();
  const route = pages[pages.length - 1]?.route;
  if (route !== 'pages/progress/index' && route !== 'pages/profile/index') return;
  updateChrome(fail => wx.setTabBarStyle?.({
    color: dark ? '#8E95A2' : '#636872',
    selectedColor: accentPaletteFor(pref).text,
    backgroundColor: dark ? '#12151A' : '#FFFFFF',
    borderStyle: dark ? 'white' : 'black',
    fail,
  }));
  ['progress', 'profile'].forEach((page, index) => {
    updateChrome(fail => wx.setTabBarItem?.({
      index,
      selectedIconPath: 'assets/tab-' + page + (dark ? '-active-dark.png' : '-active.png'),
      fail,
    }));
  });
}
