import { STICKER_TAB_IDS, isStickerTab, type StickerTab } from './navStickerLogic';
import { isThemePack, readAppearanceValue, type StickerPack, type ThemePack, writeAppearanceValue } from './themePackLogic';
import { normalizeTheme, type ThemePreference } from './themeLogic';
import {
  applyWallpaperAdjustments, CUSTOM_STICKER_SLOTS_KEY, MEDIA_REVISION_KEY, meanRelativeLuminance, readWallpaperConfig,
  setAppWallpaperLuminance,
} from './themeMediaPrefs';
import {
  computeCanvasDrawParams, computeCropOutputSize, type CropGeometry, type CropTransform,
} from './imageCropLogic';

const MEDIA_DB_NAME = 'finance-appearance';
const MEDIA_STORE = 'media';
export const LOCK_WALLPAPER = 'theme_wallpaper_lock';
export const APP_WALLPAPER = 'theme_wallpaper_app';
export function stickerKey(tab: StickerTab): string { return `theme_custom_sticker_${tab}`; }

export const MAX_IMAGE_FILE = 15 * 1024 * 1024;
const MAX_STICKER_BYTES = 60_000;
const MAX_BACKUP_BYTES = 512_000;

export function fitImage(width: number, height: number, limit: number, enlarge = false): [number, number] {
  const scale = Math.min(enlarge ? Infinity : 1, limit / Math.max(width, height));
  return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
}

export class MediaUrls {
  private urls = new Map<string, string>();

  async load(key: string, blob: Blob): Promise<string | undefined> {
    this.remove(key);
    const url = URL.createObjectURL(blob);
    this.urls.set(key, url);
    const image = new Image();
    image.src = url;
    try {
      await image.decode();
      return this.urls.get(key) === url ? url : undefined;
    } catch {
      if (this.urls.get(key) === url) this.remove(key);
      return undefined;
    }
  }

  remove(key: string): void {
    const url = this.urls.get(key);
    if (url) URL.revokeObjectURL(url);
    this.urls.delete(key);
  }

  clear(): void {
    for (const key of this.urls.keys()) this.remove(key);
  }
}

function encodeImage(canvas: HTMLCanvasElement, mime: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('無法壓縮圖片，請換一張試試'));
    }, mime, quality);
  });
}

export async function encodeThemeImage(canvas: HTMLCanvasElement, kind: 'wallpaper' | 'sticker', retry: number): Promise<Blob> {
  const sticker = kind === 'sticker';
  const quality = (sticker ? 0.86 : 0.80) - retry * 0.06;
  const preferred = await encodeImage(canvas, 'image/webp', quality).catch(() => null);
  if (preferred?.type === 'image/webp') return preferred;
  if (sticker) return preferred?.type === 'image/png' ? preferred : encodeImage(canvas, 'image/png');
  return encodeImage(canvas, 'image/jpeg', 0.82 - retry * 0.06);
}

export async function compressCroppedImage(
  image: HTMLImageElement,
  kind: 'wallpaper' | 'sticker',
  geo: CropGeometry,
  transform: CropTransform,
  stickerLimit = MAX_STICKER_BYTES,
): Promise<Blob> {
  const canvas = document.createElement('canvas');
  try {
    const sticker = kind === 'sticker';
    let maxEdge = sticker ? 128 : 1440;
    const context = canvas.getContext('2d', { alpha: sticker });
    if (!context) throw new Error('這台裝置無法處理圖片');
    for (let retry = 0; retry <= 3; retry++) {
      const [outW, outH] = sticker
        ? [128, 128]
        : computeCropOutputSize(geo.frameWidth, geo.frameHeight, maxEdge);
      const draw = computeCanvasDrawParams(
        { ...geo, imageWidth: image.naturalWidth, imageHeight: image.naturalHeight },
        transform,
        outW,
        outH,
      );
      canvas.width = outW;
      canvas.height = outH;
      if (sticker) {
        context.clearRect(0, 0, outW, outH);
      } else {
        context.fillStyle = '#000';
        context.fillRect(0, 0, outW, outH);
      }
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = 'high';
      context.drawImage(image, draw.sx, draw.sy, draw.sw, draw.sh, draw.dx, draw.dy, draw.dw, draw.dh);
      const blob = await encodeThemeImage(canvas, kind, retry);
      const target = sticker ? (blob.type === 'image/png' ? 30_000 : 20_000) : 250_000;
      const cap = sticker ? stickerLimit : 600_000;
      if (blob.size <= cap && (blob.size < target || retry === 3)) return blob;
      maxEdge = Math.floor(maxEdge * 0.8);
    }
    throw new Error('圖片壓縮後仍過大，請換一張試試');
  } finally {
    canvas.width = canvas.height = 0;
  }
}

export async function compressImage(file: Blob, kind: 'wallpaper' | 'sticker', stickerLimit = MAX_STICKER_BYTES): Promise<Blob> {
  if (!file.size || file.size > MAX_IMAGE_FILE) throw new Error('請選擇 15 MB 以下的圖片');
  const url = URL.createObjectURL(file);
  const canvas = document.createElement('canvas');
  try {
    const image = new Image();
    image.src = url;
    await image.decode().catch(() => { throw new Error('無法讀取圖片，請改選 JPG、PNG 或 WebP'); });
    const sticker = kind === 'sticker';
    let innerLimit = sticker ? 128 : 1440;
    const context = canvas.getContext('2d', { alpha: sticker });
    if (!context) throw new Error('這台裝置無法處理圖片');
    for (let retry = 0; retry <= 3; retry++) {
      const [w, h] = fitImage(image.naturalWidth, image.naturalHeight, innerLimit, sticker);
      canvas.width = sticker ? 128 : w;
      canvas.height = sticker ? 128 : h;
      if (!sticker) {
        context.fillStyle = '#fff';
        context.fillRect(0, 0, w, h);
      }
      context.drawImage(image, Math.floor((canvas.width - w) / 2), Math.floor((canvas.height - h) / 2), w, h);
      const blob = await encodeThemeImage(canvas, kind, retry);
      const target = sticker ? (blob.type === 'image/png' ? 30_000 : 20_000) : 250_000;
      const cap = sticker ? stickerLimit : 600_000;
      if (blob.size <= cap && (blob.size < target || retry === 3)) return blob;
      innerLimit = Math.floor(innerLimit * 0.8);
    }
    throw new Error('圖片壓縮後仍過大，請換一張試試');
  } finally {
    URL.revokeObjectURL(url);
    canvas.width = canvas.height = 0;
  }
}

async function withMediaStore<T>(
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => T,
): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(MEDIA_DB_NAME, 1);
    let blocked = false;
    request.onupgradeneeded = () => request.result.createObjectStore(MEDIA_STORE);
    request.onblocked = () => {
      blocked = true;
      reject(new Error('外觀儲存空間暫時無法開啟，請稍後再試'));
    };
    request.onsuccess = () => {
      if (blocked) request.result.close();
      else resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(MEDIA_STORE, mode);
      tx.onabort = () => reject(tx.error ?? new Error('無法存取外觀素材'));
      const result = operation(tx.objectStore(MEDIA_STORE));
      tx.oncomplete = () => resolve(result);
    });
  } finally {
    db.close();
  }
}

export function readMedia(keys: readonly string[]): Promise<Map<string, Blob>> {
  if (!keys.length) return Promise.resolve(new Map());
  return withMediaStore('readonly', (store) => {
    const blobs = new Map<string, Blob>();
    for (const key of keys) {
      const request = store.get(key);
      request.onsuccess = () => {
        if (request.result instanceof Blob) blobs.set(key, request.result);
      };
    }
    return blobs;
  });
}

function syncStickerIndex(slots: readonly StickerTab[]): void {
  const value = JSON.stringify(slots);
  if (readAppearanceValue(CUSTOM_STICKER_SLOTS_KEY) !== value) writeAppearanceValue(CUSTOM_STICKER_SLOTS_KEY, value);
}

export async function saveMedia(changes: ReadonlyMap<string, Blob | null>): Promise<void> {
  const stickers = await withMediaStore('readwrite', (store) => {
    for (const [key, blob] of changes) {
      if (blob) store.put(blob, key);
      else store.delete(key);
    }
    const saved = new Set<StickerTab>();
    if (STICKER_TAB_IDS.some((tab) => changes.has(stickerKey(tab)))) {
      for (const tab of STICKER_TAB_IDS) {
        const request = store.get(stickerKey(tab));
        request.onsuccess = () => { if (request.result instanceof Blob) saved.add(tab); };
      }
      return saved;
    }
    return undefined;
  });
  if (stickers) syncStickerIndex(STICKER_TAB_IDS.filter((tab) => stickers.has(tab)));
  writeAppearanceValue(MEDIA_REVISION_KEY, `${Date.now()}-${Math.random()}`);
}

let activeUrls = new MediaUrls();

/**
 * 把桌布縮成 32×32 取平均亮度，給「桌布上的文字：自動」用（docs/SDD_wallpaper_readability.md §4.2）。
 * 只在桌布載入或更換時跑一次；拖動遮罩滑桿只用已算好的亮度重算字色。
 */
async function sampleLuminance(url: string): Promise<number | undefined> {
  let value: number | undefined;
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = 32;
    canvas.height = 32;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (ctx) {
      ctx.drawImage(image, 0, 0, 32, 32);
      value = meanRelativeLuminance(ctx.getImageData(0, 0, 32, 32).data);
    }
  } catch {
    value = undefined;
  }
  return value;
}
let refreshId = 0;

export async function applyThemeMedia(doc: Document, applyStickers: (custom: ReadonlyMap<StickerTab, string>) => void): Promise<void> {
  const refresh = ++refreshId;
  const config = readWallpaperConfig();
  // Once the device index indicates custom media, look up the known slot keys so
  // IndexedDB can repair stale hints from another tab or a cleared database.
  const slots = STICKER_TAB_IDS;
  applyWallpaperAdjustments(doc, config);
  const lock = config.lockEnabled ? LOCK_WALLPAPER : undefined;
  const app = config.appEnabled ? (config.sameAsLock ? LOCK_WALLPAPER : APP_WALLPAPER) : undefined;
  const keys = [...new Set([lock, app, ...slots.map(stickerKey)].filter((key): key is string => key !== undefined))];
  const blobs = await readMedia(keys).catch(() => undefined);
  if (refresh !== refreshId) return;
  const urls = new MediaUrls();
  const decoded = new Map(await Promise.all(Array.from(blobs ?? [], async ([key, blob]) => [key, await urls.load(key, blob)] as const)));
  // 取樣要在改 <html> 之前做：被新的 refresh 取代時，畫面還指著舊的網址，不會出現破圖
  const appUrl = app ? decoded.get(app) : undefined;
  const luminance = appUrl ? await sampleLuminance(appUrl) : undefined;
  if (refresh !== refreshId) {
    urls.clear();
    return;
  }
  const root = doc.documentElement;
  for (const [surface, key] of [['App', app], ['Lock', lock]] as const) {
    const url = key && decoded.get(key);
    const token = `--${surface.toLowerCase()}-wallpaper`;
    const flag = `has${surface}Wallpaper`;
    if (url) {
      root.dataset[flag] = 'true';
      root.style.setProperty(token, `url("${url}")`);
    } else {
      delete root.dataset[flag];
      root.style.removeProperty(token);
    }
  }
  setAppWallpaperLuminance(luminance);
  applyWallpaperAdjustments(doc, config);
  const stickers = new Map<StickerTab, string>();
  for (const tab of slots) {
    const url = decoded.get(stickerKey(tab));
    if (url) stickers.set(tab, url);
  }
  if (blobs) syncStickerIndex([...stickers.keys()]);
  applyStickers(stickers);
  activeUrls.clear();
  activeUrls = urls;
}

export type StickerBackup = {
  mode: ThemePreference;
  theme: ThemePack;
  stickers: StickerPack;
  images: Map<StickerTab, Blob>;
};

export function parseStickerBackup(json: string): StickerBackup {
  const invalid = () => new Error('貼圖備份格式不正確或檔案過大');
  if (json.length > MAX_BACKUP_BYTES) throw invalid();
  let value;
  try { value = JSON.parse(json); } catch { throw invalid(); }
  if (value?.version !== 1 || !isThemePack(value.theme) ||
      (value.stickers !== 'follow' && !isThemePack(value.stickers)) ||
      !['light', 'dark', 'system'].includes(value.mode) ||
      !value.images || typeof value.images !== 'object' || Array.isArray(value.images)) throw invalid();
  const images = new Map<StickerTab, Blob>();
  for (const [tab, entry] of Object.entries(value.images)) {
    if (!isStickerTab(tab) || typeof entry !== 'string') throw invalid();
    const match = /^data:(image\/(?:png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(entry);
    if (!match || match[2].length > Math.ceil(MAX_STICKER_BYTES / 3) * 4) throw invalid();
    let raw: string;
    try { raw = atob(match[2]); } catch { throw invalid(); }
    if (raw.length > MAX_STICKER_BYTES) throw invalid();
    const bytes = Uint8Array.from(raw, (char) => char.charCodeAt(0));
    const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];
    const fourCC = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
    const matchesMime = match[1] === 'image/png'
      ? pngSignature.every((byte, index) => bytes[index] === byte)
      : fourCC(0) === 'RIFF' && fourCC(8) === 'WEBP';
    if (!matchesMime) throw invalid();
    images.set(tab, new Blob([bytes], { type: match[1] }));
  }
  return { mode: normalizeTheme(value.mode), theme: value.theme, stickers: value.stickers, images };
}

function readDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export async function exportStickerBackup(preferences: Omit<StickerBackup, 'images'>): Promise<string> {
  const blobs = await readMedia(STICKER_TAB_IDS.map(stickerKey));
  const images: Partial<Record<StickerTab, string>> = {};
  for (const tab of STICKER_TAB_IDS) {
    const blob = blobs.get(stickerKey(tab));
    if (blob) images[tab] = await readDataUrl(blob.size > 45_000 ? await compressImage(blob, 'sticker', 45_000) : blob);
  }
  const json = JSON.stringify({ version: 1, ...preferences, images });
  if (json.length > MAX_BACKUP_BYTES) throw new Error('貼圖備份超過 512 KB');
  return json;
}

export async function importStickerBackup(file: File): Promise<Omit<StickerBackup, 'images'>> {
  if (file.size > MAX_BACKUP_BYTES) throw new Error('貼圖備份超過 512 KB');
  const { images, ...preferences } = parseStickerBackup(await file.text());
  const changes = new Map<string, Blob | null>();
  for (const tab of STICKER_TAB_IDS) {
    const image = images.get(tab);
    changes.set(stickerKey(tab), image ? await compressImage(image, 'sticker') : null);
  }
  await saveMedia(changes);
  return preferences;
}
