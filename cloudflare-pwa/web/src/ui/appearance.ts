import { applyThemePack, readStickerPack, readThemePack, STICKER_PACK_KEY, THEME_PACK_KEY } from './themePackLogic';
import { applyNavStickers, resolveStickerPack, type StickerTab } from './navStickerLogic';
import { renderLockTheme, renderThemedPinDots, warmLockAvatar } from './lockTheme';
import { THEME_STORAGE_KEY } from './themeLogic';
import { APP_ICON_KEY, applyAppIcon, readAppIcon } from './appIconLogic';
import {
  applyWallpaperAdjustments, hasConfiguredMedia, MEDIA_REVISION_KEY, readWallpaperConfig, WALLPAPER_CONFIG_KEY,
} from './themeMediaPrefs';

let customStickers: ReadonlyMap<StickerTab, string> = new Map();
let mediaRequested = false;
let warmedPack = '';
let previousSource = '';

export function applyAppearance(): void {
  const pack = readThemePack();
  applyThemePack(document, pack);
  applyNavStickers(document, resolveStickerPack(pack, readStickerPack()), customStickers);
  if (document.getElementById('lockScreen')?.classList.contains('open')) {
    renderLockTheme(document, pack);
    const dots = document.getElementById('pinDots');
    if (dots) renderThemedPinDots(dots, pack, dots.querySelectorAll('.filled').length);
  }
  if (warmedPack !== pack) {
    warmedPack = pack;
    warmLockAvatar(pack);
  }
}

function wallpaperSource(): string {
  const { lockEnabled, appEnabled, sameAsLock } = readWallpaperConfig();
  return `${lockEnabled}:${appEnabled}:${sameAsLock}`;
}

export async function refreshAppearanceMedia(): Promise<void> {
  previousSource = wallpaperSource();
  if (!mediaRequested && !hasConfiguredMedia()) return;
  mediaRequested = true;
  const { applyThemeMedia } = await import('./themeMedia');
  await applyThemeMedia(document, (stickers) => {
    customStickers = stickers;
    applyNavStickers(document, resolveStickerPack(readThemePack(), readStickerPack()), stickers);
  });
}

export function bindAppearance(): void {
  applyAppearance();
  applyAppIcon(document, readAppIcon());
  const refresh = () => { void refreshAppearanceMedia().catch(() => undefined); };
  refresh();
  navigator.serviceWorker?.addEventListener('controllerchange', () => warmLockAvatar(readThemePack()));
  window.addEventListener('storage', (event) => {
    const key = event.key;
    if (key === null || key === THEME_STORAGE_KEY || key === THEME_PACK_KEY || key === STICKER_PACK_KEY) applyAppearance();
    if (key === null || key === APP_ICON_KEY) applyAppIcon(document, readAppIcon());
    if (key === null || key === MEDIA_REVISION_KEY) refresh();
    if (key === null || key === WALLPAPER_CONFIG_KEY) {
      applyWallpaperAdjustments(document, readWallpaperConfig());
      const nextSource = wallpaperSource();
      if (key !== null && nextSource !== previousSource) refresh();
      previousSource = nextSource;
    }
  });
}
