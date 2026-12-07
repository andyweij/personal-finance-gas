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
}

export const DEFAULT_WALLPAPER_CONFIG: Readonly<WallpaperConfig> = {
  lockEnabled: false, appEnabled: false, sameAsLock: true, dimPct: 35, blurPx: 2,
};

export function readWallpaperConfig(): WallpaperConfig {
  try {
    const value = JSON.parse(readAppearanceValue(WALLPAPER_CONFIG_KEY) ?? 'null');
    if (value && typeof value === 'object') {
      return {
        lockEnabled: value.lockEnabled === true,
        appEnabled: value.appEnabled === true,
        sameAsLock: value.sameAsLock !== false,
        dimPct: typeof value.dimPct === 'number' ? Math.min(75, Math.max(10, value.dimPct)) : 35,
        blurPx: typeof value.blurPx === 'number' ? Math.min(12, Math.max(0, value.blurPx)) : 2,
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
}

export function hasConfiguredMedia(): boolean {
  const config = readWallpaperConfig();
  return config.lockEnabled || config.appEnabled || readCustomStickerSlots().length > 0 || readAppearanceValue(MEDIA_REVISION_KEY) !== null;
}
