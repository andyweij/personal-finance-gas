/**
 * v2.12.0: 外觀（跟隨系統／淺色／深色），只存在這台裝置。
 *
 * 選「淺色」或「深色」時在 <html> 加上 data-theme，styles.css 依此套用或略過深色配色；「跟隨系統」不設定，
 * 沿用 prefers-color-scheme。web/public/theme-init.js 在頁面畫出來之前先套用一次，避免開啟時閃一下另一種顏色
 * （CSP 不允許 inline script，所以是獨立檔案；兩邊的儲存鍵與顏色要一致，tests/theme.test.ts 會檢查）。
 */

import type { ThemePack } from './themePackLogic';

export type ThemePreference = 'system' | 'light' | 'dark';

export const THEME_STORAGE_KEY = 'finance_theme';
/** 瀏覽器／狀態列顏色，與 index.html 的 theme-color meta 相同 */
export const THEME_BAR_COLORS = { light: '#F2F2F7', dark: '#000000' } as const;
export const THEME_PACK_BAR_COLORS = {
  classic: THEME_BAR_COLORS,
  pug: { light: '#F8EFE5', dark: '#201613' },
  shiba: { light: '#FFF0F3', dark: '#24151D' },
  chen: { light: '#EDF4EF', dark: '#101E1C' },
} as const;

export function barColorsFor(pack: ThemePack): Readonly<Record<'light' | 'dark', string>> {
  return THEME_PACK_BAR_COLORS[pack];
}

export const THEME_OPTIONS: Array<[ThemePreference, string]> = [
  ['system', '跟隨系統'],
  ['light', '淺色'],
  ['dark', '深色'],
];

export function normalizeTheme(raw: unknown): ThemePreference {
  return raw === 'light' || raw === 'dark' ? raw : 'system';
}

export function readTheme(storage: Pick<Storage, 'getItem'> | null | undefined): ThemePreference {
  try {
    return normalizeTheme(storage?.getItem(THEME_STORAGE_KEY));
  } catch {
    return 'system';
  }
}

export function writeTheme(storage: Pick<Storage, 'setItem'> | null | undefined, theme: ThemePreference): void {
  try {
    storage?.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // private mode / blocked storage: the choice only lasts for this page view
  }
}

/** 套用到頁面：<html data-theme> 與 theme-color meta（跟隨系統時還原成依系統切換的兩個值） */
export function applyTheme(
  doc: Document,
  theme: ThemePreference,
  pack: ThemePack = 'classic',
): void {
  const root = doc.documentElement;
  const barColors = barColorsFor(pack);
  if (theme === 'system') delete root.dataset.theme;
  else root.dataset.theme = theme;
  const metas = Array.from(doc.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'));
  for (const meta of metas) {
    const media = meta.getAttribute('media') || '';
    const own: keyof typeof THEME_BAR_COLORS = media.includes('dark') ? 'dark' : 'light';
    meta.setAttribute('content', barColors[theme === 'system' ? own : theme]);
  }
}
