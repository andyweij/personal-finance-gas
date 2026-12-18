import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { APP_WALLPAPER, LOCK_WALLPAPER, MediaUrls, applyThemeMedia, encodeThemeImage, fitImage, parseStickerBackup, readMedia, saveMedia, stickerKey } from '../web/src/ui/themeMedia';

import { LocalFinanceDB } from '../web/src/db/localDb';
import { SyncEngine } from '../web/src/sync/syncEngine';

afterEach(() => vi.unstubAllGlobals());

it('fits landscape, portrait and small images within their limits', () => {
  expect(fitImage(4000, 3000, 1440)).toEqual([1440, 1080]);
  expect(fitImage(3000, 4000, 1440)).toEqual([1080, 1440]);
  expect(fitImage(1, 100_000, 1440)).toEqual([1, 1440]);
  expect(fitImage(60, 30, 1440)).toEqual([60, 30]);
  expect(fitImage(60, 30, 128, true)).toEqual([128, 64]);
});

it('releases an object URL on change, decode error and cleanup', async () => {
  const revoke = vi.spyOn(URL, 'revokeObjectURL');
  const image = { src: '', decode: vi.fn<() => Promise<void>>().mockResolvedValue(undefined) };
  vi.stubGlobal('Image', function () { return image; });
  try {
    const urls = new MediaUrls();
    const blob = new Blob(['image']);
    const first = await urls.load('a', blob);
    const second = await urls.load('a', blob);
    expect(revoke).toHaveBeenCalledWith(first);
    image.decode.mockRejectedValueOnce(new Error('corrupt'));
    expect(await urls.load('b', blob)).toBeUndefined();
    expect(revoke).toHaveBeenCalledWith(image.src);
    urls.clear();
    expect(revoke).toHaveBeenCalledWith(second);
  } finally {
    revoke.mockRestore();
  }
});

it('reads from device kv and falls back when wallpaper is absent or corrupt', async () => {
  const data = new Map([
    ['finance_wallpaper_cfg', JSON.stringify({ lockEnabled: true, appEnabled: true, sameAsLock: true, dimPct: 150, blurPx: -1 })],
  ]);
  vi.stubGlobal('localStorage', { getItem: (key: string) => data.get(key), setItem: (key: string, value: string) => data.set(key, value) });
  vi.stubGlobal('Image', function () { return { decode: () => Promise.reject(new Error('bad image')) }; });
  const props = new Map<string, string>();
  const dataset: Record<string, string> = { hasLockWallpaper: 'true' };
  const doc = { documentElement: { dataset, style: {
    setProperty: (key: string, value: string) => props.set(key, value),
    removeProperty: (key: string) => props.delete(key),
  } } } as unknown as Document;
  const apply = vi.fn();
  const blob = new Blob(['corrupt'], { type: 'image/webp' });
  await saveMedia(new Map([[LOCK_WALLPAPER, blob], [stickerKey('home'), blob]]));
  try {
    expect((await readMedia([LOCK_WALLPAPER, APP_WALLPAPER])).has(LOCK_WALLPAPER)).toBe(true);
    expect(data.get('finance_custom_sticker_slots')).toBe('["home"]');
    const ledger = new LocalFinanceDB('test-appearance-logout');
    const engine = new SyncEngine(ledger, { isOnline: () => false });
    await engine.init();
    expect(await engine.wipeLocalData()).toBe('deleted');
    expect((await readMedia([LOCK_WALLPAPER])).has(LOCK_WALLPAPER)).toBe(true);

    vi.stubGlobal('Image', function () { return { decode: () => Promise.resolve() }; });
    data.set('finance_custom_sticker_slots', '["list"]');
    await applyThemeMedia(doc, apply);
    expect(apply).toHaveBeenLastCalledWith(new Map([['home', expect.stringMatching(/^blob:/)]]));
    expect(data.get('finance_custom_sticker_slots')).toBe('["home"]');

    vi.stubGlobal('Image', function () { return { decode: () => Promise.reject(new Error('bad image')) }; });
    await applyThemeMedia(doc, apply);
    expect(dataset).toEqual({});
    expect(props.get('--lock-wallpaper-dim')).toBe('0.75');
    expect(props.get('--lock-wallpaper-blur')).toBe('0px');
    expect(props.get('--app-wallpaper-dim')).toBe('0.75');
    expect(props.get('--app-wallpaper-blur')).toBe('0px');
    expect(props.has('--wallpaper-dim')).toBe(false);
    expect(apply).toHaveBeenLastCalledWith(new Map());
    expect(data.get('finance_custom_sticker_slots')).toBe('[]');
  } finally {
    await saveMedia(new Map([[LOCK_WALLPAPER, null], [stickerKey('home'), null]]));
  }
  expect(await readMedia([LOCK_WALLPAPER])).toEqual(new Map());
  expect(data.get('finance_custom_sticker_slots')).toBe('[]');
});

it('validates the backup envelope, tab keys, encoding, MIME and size', () => {
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  const backup = { version: 1, mode: 'dark', theme: 'chen', stickers: 'pug', images: { add: png } };
  expect(parseStickerBackup(JSON.stringify(backup)).images.get('add')?.type).toBe('image/png');
  for (const invalid of [
    '{',
    JSON.stringify({ ...backup, version: 2 }),
    JSON.stringify({ ...backup, theme: '__proto__' }),
    JSON.stringify({ ...backup, images: { unrelated: png } }),
    JSON.stringify({ ...backup, images: { add: 'data:image/webp;base64,iVBORw0KGgo=' } }),
    JSON.stringify({ ...backup, images: { add: 'data:image/svg+xml;base64,PHN2Zz4=' } }),
    JSON.stringify({ ...backup, images: { add: 'data:image/png;base64,' + 'A'.repeat(82_000) } }),
    ' '.repeat(512_001),
  ]) expect(() => parseStickerBackup(invalid)).toThrow();
});

it('uses JPEG for wallpaper and keeps PNG alpha for stickers when WebP silently falls back', async () => {
  const encode = vi.fn((cb: BlobCallback, mime: string) => {
    cb(new Blob(['sample'], { type: mime === 'image/webp' ? 'image/png' : mime }));
  });
  const canvas = { toBlob: encode } as unknown as HTMLCanvasElement;
  expect((await encodeThemeImage(canvas, 'wallpaper', 0)).type).toBe('image/jpeg');
  expect(encode).toHaveBeenNthCalledWith(2, expect.any(Function), 'image/jpeg', 0.82);
  encode.mockClear();
  expect((await encodeThemeImage(canvas, 'sticker', 0)).type).toBe('image/png');
  expect(encode).toHaveBeenCalledTimes(1);
});

it('clamps lockPanelTransparency and dimPct and applies lock-panel glass variables', async () => {
  const { applyWallpaperAdjustments, readWallpaperConfig } = await import('../web/src/ui/themeMediaPrefs');
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
  });

  // Defaults when unset
  const def = readWallpaperConfig();
  expect(def.lockPanelTransparency).toBe(75);

  // Full transparency (100%) + 0% dim
  data.set('finance_wallpaper_cfg', JSON.stringify({
    lockEnabled: true, appEnabled: false, sameAsLock: true, dimPct: -5, blurPx: 0, lockPanelTransparency: 140,
  }));
  const full = readWallpaperConfig();
  expect(full.dimPct).toBe(0);
  expect(full.lockPanelTransparency).toBe(100);

  const props = new Map<string, string>();
  const doc = {
    documentElement: {
      style: { setProperty: (k: string, v: string) => props.set(k, v) },
    },
  } as unknown as Document;

  applyWallpaperAdjustments(doc, full);
  expect(props.get('--lock-wallpaper-dim')).toBe('0');
  expect(props.get('--lock-panel-alpha')).toBe('0.000');
  expect(props.get('--lock-panel-blur')).toBe('0px');
  expect(props.get('--lock-key-alpha')).toBe('0.260');

  // Opaque card (0% transparency)
  applyWallpaperAdjustments(doc, { ...full, lockPanelTransparency: 0 });
  expect(props.get('--lock-panel-alpha')).toBe('0.880');
  expect(props.get('--lock-panel-blur')).toBe('14px');
  expect(props.get('--lock-key-alpha')).toBe('0.620');
});

// v2.74.0（Pkg W1/W2）：docs/SDD_wallpaper_readability.md
function stubDeviceStorage(): Map<string, string> {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
  });
  return data;
}

it('upgrades an old wallpaper config so both lock and home screen keep the old dim and blur (W1)', async () => {
  const { readWallpaperConfig, storeWallpaperConfig } = await import('../web/src/ui/themeMediaPrefs');
  const data = stubDeviceStorage();
  data.set('finance_wallpaper_cfg', JSON.stringify({ lockEnabled: true, appEnabled: true, sameAsLock: true, dimPct: 50, blurPx: 6 }));
  const old = readWallpaperConfig();
  expect(old).toMatchObject({ lockDimPct: 50, lockBlurPx: 6, appDimPct: 50, appBlurPx: 6, appInk: 'auto' });

  // 分開調之後存檔：舊欄位寫鎖屏那組，給 rollback 後的舊版 App 讀
  storeWallpaperConfig({ ...old, lockDimPct: 20, lockBlurPx: 0, appDimPct: 60, appBlurPx: 10, appInk: 'light' });
  const stored = JSON.parse(data.get('finance_wallpaper_cfg')!);
  expect(stored).toMatchObject({ dimPct: 20, blurPx: 0, lockDimPct: 20, lockBlurPx: 0, appDimPct: 60, appBlurPx: 10, appInk: 'light' });
  expect(readWallpaperConfig()).toMatchObject({ dimPct: 20, blurPx: 0, appDimPct: 60, appBlurPx: 10, appInk: 'light' });

  // 超出範圍會夾住；不認得的字色退回自動
  data.set('finance_wallpaper_cfg', JSON.stringify({ lockDimPct: 99, lockBlurPx: -3, appDimPct: -1, appBlurPx: 40, appInk: 'purple' }));
  expect(readWallpaperConfig()).toMatchObject({ lockDimPct: 75, lockBlurPx: 0, appDimPct: 0, appBlurPx: 12, appInk: 'auto', dimPct: 75, blurPx: 0 });
});

it('picks the wallpaper text colour with the higher contrast (W2)', async () => {
  const { meanRelativeLuminance, pickWallpaperInk } = await import('../web/src/ui/themeMediaPrefs');
  const pixels = (r: number, g: number, b: number, a = 255) => Uint8ClampedArray.from({ length: 16 }, (_, i) => [r, g, b, a][i % 4]);
  const white = meanRelativeLuminance(pixels(255, 255, 255))!;
  const black = meanRelativeLuminance(pixels(0, 0, 0))!;
  const gray = meanRelativeLuminance(pixels(128, 128, 128))!;
  expect(white).toBeCloseTo(1, 5);
  expect(black).toBe(0);
  expect(gray).toBeCloseTo(0.2159, 3);
  expect(meanRelativeLuminance(pixels(255, 255, 255, 0))).toBeUndefined();

  expect(pickWallpaperInk(white, 0)).toBe('dark');
  expect(pickWallpaperInk(black, 0)).toBe('light');
  // 中灰剛好略高於分界：沒遮罩用深色字，遮罩 30% 以上改用淺色字
  expect(pickWallpaperInk(gray, 0)).toBe('dark');
  expect(pickWallpaperInk(gray, 30)).toBe('light');
  // 很亮的桌布要很濃的遮罩才會換成淺色字
  expect(pickWallpaperInk(white, 75)).toBe('dark');
  expect(pickWallpaperInk(white, 85)).toBe('light');
});

it('sets data-wallpaper-ink only while a home-screen wallpaper is shown (W2)', async () => {
  const { applyWallpaperAdjustments, readWallpaperConfig, resolveWallpaperInk, setAppWallpaperLuminance } = await import('../web/src/ui/themeMediaPrefs');
  stubDeviceStorage();
  const dataset: Record<string, string> = {};
  const props = new Map<string, string>();
  const doc = { documentElement: { dataset, style: { setProperty: (k: string, v: string) => props.set(k, v) } } } as unknown as Document;
  const config = { ...readWallpaperConfig(), appEnabled: true, appDimPct: 0 };

  setAppWallpaperLuminance(1);
  applyWallpaperAdjustments(doc, config);
  expect(dataset.wallpaperInk).toBeUndefined(); // 桌布還沒顯示

  dataset.hasAppWallpaper = 'true';
  applyWallpaperAdjustments(doc, config);
  expect(dataset.wallpaperInk).toBe('dark');
  applyWallpaperAdjustments(doc, { ...config, appInk: 'light' });
  expect(dataset.wallpaperInk).toBe('light');

  // 自動但亮度還沒算出來：先不指定，只靠光暈
  setAppWallpaperLuminance(undefined);
  expect(resolveWallpaperInk(config)).toBeUndefined();
  applyWallpaperAdjustments(doc, config);
  expect(dataset.wallpaperInk).toBeUndefined();

  delete dataset.hasAppWallpaper;
  applyWallpaperAdjustments(doc, { ...config, appInk: 'dark' });
  expect(dataset.wallpaperInk).toBeUndefined();
  expect(props.get('--app-wallpaper-dim')).toBe('0');
});
