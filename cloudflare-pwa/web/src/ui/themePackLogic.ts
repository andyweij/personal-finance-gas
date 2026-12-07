import { applyTheme, readTheme } from './themeLogic';
export { THEME_PACK_BAR_COLORS, barColorsFor } from './themeLogic';

export const THEME_PACKS = {
  classic: { name: '金流嶼經典', mark: '🌊', color: '#4E8FE6', title: '金流嶼已鎖定' },
  pug: { name: '小平安・暖奶咖', mark: '🐾', color: '#C87A41', title: '小平安・守護中' },
  shiba: { name: '栗栗・櫻柴日和', mark: '🌸', color: '#E05A7A', title: '栗栗・守護中' },
  chen: { name: '陳平安・劍來水墨', mark: '⚔️', color: '#1F6E5C', title: '歲歲平、歲歲安、歲歲平安' },
} as const;

export type ThemePack = keyof typeof THEME_PACKS;
export type StickerPack = ThemePack | 'follow';
export const THEME_PACK_IDS = Object.keys(THEME_PACKS) as ThemePack[];
export const THEME_PACK_KEY = 'finance_theme_pack';
export const STICKER_PACK_KEY = 'finance_sticker_pack';

export function isThemePack(raw: unknown): raw is ThemePack {
  return typeof raw === 'string' && Object.hasOwn(THEME_PACKS, raw);
}

export function readAppearanceValue(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

export function writeAppearanceValue(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* device storage is unavailable */ }
}

export function readThemePack(): ThemePack {
  const value = readAppearanceValue(THEME_PACK_KEY);
  return isThemePack(value) ? value : 'classic';
}

export function readStickerPack(): StickerPack {
  const value = readAppearanceValue(STICKER_PACK_KEY);
  return isThemePack(value) ? value : 'follow';
}

export function applyThemePack(doc: Document, pack: ThemePack): void {
  doc.documentElement.dataset.themePack = pack;
  applyTheme(doc, readTheme(doc.defaultView?.localStorage), pack);
}
