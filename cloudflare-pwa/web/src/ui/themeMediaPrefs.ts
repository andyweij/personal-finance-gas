import { isStickerTab, type StickerTab } from './navStickerLogic';
import { readAppearanceValue, writeAppearanceValue } from './themePackLogic';

export const WALLPAPER_CONFIG_KEY = 'finance_wallpaper_cfg';
export const CUSTOM_STICKER_SLOTS_KEY = 'finance_custom_sticker_slots';
export const MEDIA_REVISION_KEY = 'finance_theme_media_revision';

/** 主畫面桌布上的文字顏色：auto 依桌布亮度自動判斷（docs/SDD_wallpaper_readability.md §4.2） */
export type WallpaperInkPref = 'auto' | 'light' | 'dark';
export type WallpaperInk = 'light' | 'dark';

export interface WallpaperConfig {
  lockEnabled: boolean;
  appEnabled: boolean;
  sameAsLock: boolean;
  /** 舊欄位：保留讀寫給舊版 App（rollback）用，值等於鎖屏那組 */
  dimPct: number;
  blurPx: number;
  /** 鎖屏密碼區背景透明度 0..100（0=實底毛玻璃，100=全透明只留透光按鍵，預設 75%） */
  lockPanelTransparency: number;
  /** v2.74.0（Pkg W1）：鎖屏與主畫面的遮罩、模糊分開調 */
  lockDimPct: number;
  lockBlurPx: number;
  appDimPct: number;
  appBlurPx: number;
  /** v2.74.0（Pkg W2）：主畫面桌布上的文字 */
  appInk: WallpaperInkPref;
}

export const DIM_MAX = 75;
export const BLUR_MAX = 12;

export const DEFAULT_WALLPAPER_CONFIG: Readonly<WallpaperConfig> = {
  lockEnabled: false,
  appEnabled: false,
  sameAsLock: true,
  dimPct: 35,
  blurPx: 2,
  lockPanelTransparency: 75,
  lockDimPct: 35,
  lockBlurPx: 2,
  appDimPct: 35,
  appBlurPx: 2,
  appInk: 'auto',
};

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;
}

function isInkPref(value: unknown): value is WallpaperInkPref {
  return value === 'auto' || value === 'light' || value === 'dark';
}

export function readWallpaperConfig(): WallpaperConfig {
  try {
    const value = JSON.parse(readAppearanceValue(WALLPAPER_CONFIG_KEY) ?? 'null');
    if (value && typeof value === 'object') {
      // 舊版只有 dimPct／blurPx：兩組都沿用，升級後畫面不變（§3.1）
      const dimPct = clampInt(value.dimPct, 0, DIM_MAX, DEFAULT_WALLPAPER_CONFIG.dimPct);
      const blurPx = clampInt(value.blurPx, 0, BLUR_MAX, DEFAULT_WALLPAPER_CONFIG.blurPx);
      const lockDimPct = clampInt(value.lockDimPct, 0, DIM_MAX, dimPct);
      const lockBlurPx = clampInt(value.lockBlurPx, 0, BLUR_MAX, blurPx);
      return {
        lockEnabled: value.lockEnabled === true,
        appEnabled: value.appEnabled === true,
        sameAsLock: value.sameAsLock !== false,
        dimPct: lockDimPct,
        blurPx: lockBlurPx,
        lockPanelTransparency: clampInt(value.lockPanelTransparency, 0, 100, DEFAULT_WALLPAPER_CONFIG.lockPanelTransparency),
        lockDimPct,
        lockBlurPx,
        appDimPct: clampInt(value.appDimPct, 0, DIM_MAX, dimPct),
        appBlurPx: clampInt(value.appBlurPx, 0, BLUR_MAX, blurPx),
        appInk: isInkPref(value.appInk) ? value.appInk : 'auto',
      };
    }
  } catch { /* invalid preference */ }
  return { ...DEFAULT_WALLPAPER_CONFIG };
}

export function readCustomStickerSlots(): StickerTab[] {
  try {
    const value = JSON.parse(readAppearanceValue(CUSTOM_STICKER_SLOTS_KEY) ?? 'null');
    if (Array.isArray(value)) return [...new Set(value.filter(isStickerTab))];
  } catch { /* invalid preference */ }
  return [];
}

export function storeWallpaperConfig(config: WallpaperConfig): void {
  // 舊欄位寫鎖屏那組，舊版 App 讀到的值才合理（§2.2）
  writeAppearanceValue(WALLPAPER_CONFIG_KEY, JSON.stringify({ ...config, dimPct: config.lockDimPct, blurPx: config.lockBlurPx }));
}

/** sRGB 0..255 → 線性亮度 0..1 */
function channelToLinear(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

/** RGBA 像素的平均相對亮度（WCAG 定義），透明像素略過 */
export function meanRelativeLuminance(pixels: ArrayLike<number>): number | undefined {
  let sum = 0;
  let count = 0;
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    if (pixels[i + 3] < 16) continue;
    sum += 0.2126 * channelToLinear(pixels[i]) + 0.7152 * channelToLinear(pixels[i + 1]) + 0.0722 * channelToLinear(pixels[i + 2]);
    count += 1;
  }
  return count ? sum / count : undefined;
}

/** 深色字 #1C1C1E 的相對亮度 */
const DARK_INK_LUMINANCE = 0.0116;

/** 依桌布平均亮度與黑色遮罩濃度，選對比較高的字色（§4.2） */
export function pickWallpaperInk(luminance: number, dimPct: number): WallpaperInk {
  const effective = Math.min(1, Math.max(0, luminance)) * (1 - Math.min(100, Math.max(0, dimPct)) / 100);
  const lightContrast = 1.05 / (effective + 0.05);
  const darkContrast = (effective + 0.05) / (DARK_INK_LUMINANCE + 0.05);
  return darkContrast > lightContrast ? 'dark' : 'light';
}

let appWallpaperLuminance: number | undefined;

/** 主畫面桌布解碼後由 themeMedia.ts 設定；沒有桌布時傳 undefined */
export function setAppWallpaperLuminance(value: number | undefined): void {
  appWallpaperLuminance = value;
}

/** 目前實際套用的字色；沒有主畫面桌布或還在判斷時回傳 undefined */
export function resolveWallpaperInk(config: WallpaperConfig, luminance = appWallpaperLuminance): WallpaperInk | undefined {
  if (config.appInk !== 'auto') return config.appInk;
  return luminance === undefined ? undefined : pickWallpaperInk(luminance, config.appDimPct);
}

export function applyWallpaperAdjustments(doc: Document, config: WallpaperConfig): void {
  const root = doc.documentElement;
  const style = root.style;
  style.setProperty('--lock-wallpaper-dim', String(config.lockDimPct / 100));
  style.setProperty('--lock-wallpaper-blur', `${config.lockBlurPx}px`);
  style.setProperty('--app-wallpaper-dim', String(config.appDimPct / 100));
  style.setProperty('--app-wallpaper-blur', `${config.appBlurPx}px`);
  const opacityFactor = (100 - config.lockPanelTransparency) / 100;
  style.setProperty('--lock-panel-alpha', (opacityFactor * 0.88).toFixed(3));
  style.setProperty('--lock-panel-blur', `${Math.round(opacityFactor * 14)}px`);
  style.setProperty('--lock-key-alpha', (0.26 + opacityFactor * 0.36).toFixed(3));
  const dataset = root.dataset;
  if (!dataset) return;
  const ink = dataset.hasAppWallpaper === 'true' ? resolveWallpaperInk(config) : undefined;
  if (ink) dataset.wallpaperInk = ink;
  else delete dataset.wallpaperInk;
}

export function hasConfiguredMedia(): boolean {
  const config = readWallpaperConfig();
  return config.lockEnabled || config.appEnabled || readCustomStickerSlots().length > 0 || readAppearanceValue(MEDIA_REVISION_KEY) !== null;
}
