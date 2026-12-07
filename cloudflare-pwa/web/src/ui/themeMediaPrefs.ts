import { isStickerTab, type StickerTab } from './navStickerLogic';
import { readAppearanceValue, writeAppearanceValue } from './themePackLogic';

export const WALLPAPER_CONFIG_KEY = 'finance_wallpaper_cfg';
export const CUSTOM_STICKER_SLOTS_KEY = 'finance_custom_sticker_slots';
export const MEDIA_REVISION_KEY = 'finance_theme_media_revision';

export interface WallpaperConfig {
  lockEnabled: boolean;
  appEnabled: boolean;
  sameAsLock: boolean;
  dimPct: number;
  blurPx: number;
  /** 鎖屏密碼區背景透明度 0..100（0=實底毛玻璃，100=全透明只留透光按鍵，預設 75%） */
  lockPanelTransparency: number;
}

export const DEFAULT_WALLPAPER_CONFIG: Readonly<WallpaperConfig> = {
  lockEnabled: false,
  appEnabled: false,
  sameAsLock: true,
  dimPct: 35,
  blurPx: 2,
  lockPanelTransparency: 75,
};

export function readWallpaperConfig(): WallpaperConfig {
  try {
    const value = JSON.parse(readAppearanceValue(WALLPAPER_CONFIG_KEY) ?? 'null');
    if (value && typeof value === 'object') {
      return {
        lockEnabled: value.lockEnabled === true,
        appEnabled: value.appEnabled === true,
        sameAsLock: value.sameAsLock !== false,
        dimPct: typeof value.dimPct === 'number' && Number.isFinite(value.dimPct)
          ? Math.min(75, Math.max(0, Math.round(value.dimPct)))
          : 35,
        blurPx: typeof value.blurPx === 'number' && Number.isFinite(value.blurPx)
          ? Math.min(12, Math.max(0, Math.round(value.blurPx)))
          : 2,
        lockPanelTransparency:
          typeof value.lockPanelTransparency === 'number' && Number.isFinite(value.lockPanelTransparency)
            ? Math.min(100, Math.max(0, Math.round(value.lockPanelTransparency)))
            : DEFAULT_WALLPAPER_CONFIG.lockPanelTransparency,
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
  writeAppearanceValue(WALLPAPER_CONFIG_KEY, JSON.stringify(config));
}

export function applyWallpaperAdjustments(doc: Document, config: WallpaperConfig): void {
  const style = doc.documentElement.style;
  style.setProperty('--wallpaper-dim', String(config.dimPct / 100));
  style.setProperty('--wallpaper-blur', `${config.blurPx}px`);
  const opacityFactor = (100 - config.lockPanelTransparency) / 100;
  style.setProperty('--lock-panel-alpha', (opacityFactor * 0.88).toFixed(3));
  style.setProperty('--lock-panel-blur', `${Math.round(opacityFactor * 14)}px`);
  style.setProperty('--lock-key-alpha', (0.26 + opacityFactor * 0.36).toFixed(3));
}

export function hasConfiguredMedia(): boolean {
  const config = readWallpaperConfig();
  return config.lockEnabled || config.appEnabled || readCustomStickerSlots().length > 0 || readAppearanceValue(MEDIA_REVISION_KEY) !== null;
}
