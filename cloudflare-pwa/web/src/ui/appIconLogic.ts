/**
 * v2.48.0 App 圖示：每台裝置可選主畫面圖示（經典／小平安／栗栗／陳平安；v2.48.1 加入三款手繪風）。
 *
 * 主畫面圖示由系統在「加入主畫面」那一刻存下，網頁之後無法改掉已加入的圖示，所以這裡只負責
 * 讓頁面上的 apple-touch-icon、favicon 與 manifest 指向選好的那一款；使用者要刪除捷徑再重新加入才會換。
 * iPhone 上主畫面 App 與 Safari 的儲存空間是分開的，所以也支援用網址 `?app_icon=<id>` 在 Safari 帶入選擇。
 *
 * theme-init.js 在畫面出來前套用同一份對照（CSP 不允許 inline script），tests/app-icon.test.ts 會檢查兩邊一致。
 */
import { readAppearanceValue, writeAppearanceValue } from './themePackLogic';

export const APP_ICON_KEY = 'finance_app_icon';
export const APP_ICON_PARAM = 'app_icon';

export const APP_ICONS = {
  classic: { name: '經典', dir: '/icons', manifest: '/manifest.webmanifest' },
  pug: { name: '小平安', dir: '/icons/app/pug', manifest: '/manifest-pug.webmanifest' },
  shiba: { name: '栗栗', dir: '/icons/app/shiba', manifest: '/manifest-shiba.webmanifest' },
  chen: { name: '陳平安', dir: '/icons/app/chen', manifest: '/manifest-chen.webmanifest' },
  'pug-paint': { name: '小平安・手繪', dir: '/icons/app/pug-paint', manifest: '/manifest-pug-paint.webmanifest' },
  'shiba-paint': { name: '栗栗・手繪', dir: '/icons/app/shiba-paint', manifest: '/manifest-shiba-paint.webmanifest' },
  'chen-paint': { name: '陳平安・手繪', dir: '/icons/app/chen-paint', manifest: '/manifest-chen-paint.webmanifest' },
} as const;

export type AppIcon = keyof typeof APP_ICONS;
export const APP_ICON_IDS = Object.keys(APP_ICONS) as AppIcon[];

export function isAppIcon(raw: unknown): raw is AppIcon {
  return typeof raw === 'string' && Object.hasOwn(APP_ICONS, raw);
}

export function readAppIcon(): AppIcon {
  const value = readAppearanceValue(APP_ICON_KEY);
  return isAppIcon(value) ? value : 'classic';
}

export function writeAppIcon(icon: AppIcon): void {
  writeAppearanceValue(APP_ICON_KEY, icon);
}

export function appIconAssets(icon: AppIcon) {
  const { dir, manifest } = APP_ICONS[icon];
  return {
    appleTouch: `${dir}/apple-touch-icon.png`,
    icon192: `${dir}/icon-192.png`,
    icon512: `${dir}/icon-512.png`,
    manifest,
  };
}

/** 讓頁面上的圖示連結指向選好的圖示（經典款保留原本的 SVG favicon） */
export function applyAppIcon(doc: Document, icon: AppIcon): void {
  const assets = appIconAssets(icon);
  if (icon === 'classic') delete doc.documentElement.dataset.appIcon;
  else doc.documentElement.dataset.appIcon = icon;
  doc.getElementById('appManifestLink')?.setAttribute('href', assets.manifest);
  doc.getElementById('appleTouchIconLink')?.setAttribute('href', assets.appleTouch);
  doc.getElementById('faviconPngLink')?.setAttribute('href', assets.icon192);
  const svg = doc.getElementById('faviconSvgLink');
  if (svg) {
    svg.setAttribute('href', icon === 'classic' ? '/icons/icon.svg' : assets.icon192);
    svg.setAttribute('type', icon === 'classic' ? 'image/svg+xml' : 'image/png');
  }
}

/** Safari 用的「加入主畫面」連結：打開後會先套用這個圖示 */
export function appIconInstallUrl(origin: string, icon: AppIcon): string {
  return `${origin}/?${APP_ICON_PARAM}=${icon}`;
}
