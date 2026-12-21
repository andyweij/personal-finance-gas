/**
 * v2.48.0: App 圖示可選（經典／小平安／栗栗／陳平安）。
 */
import { existsSync, readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { APP_ICONS, APP_ICON_IDS, APP_ICON_KEY, appIconAssets, appIconInstallUrl, applyAppIcon } from '../web/src/ui/appIconLogic';

const init = readFileSync(new URL('../web/public/theme-init.js', import.meta.url), 'utf8');
const publicDir = new URL('../web/public/', import.meta.url);
const LINK_IDS = ['appManifestLink', 'appleTouchIconLink', 'faviconPngLink', 'faviconSvgLink'];

function fixture(stored: Record<string, string>, search = '') {
  const values = { ...stored };
  const dataset: Record<string, string> = {};
  const links = Object.fromEntries(LINK_IDS.map((id) => [id, { attrs: {} as Record<string, string> }]));
  const link = (id: string) => {
    const entry = links[id];
    return entry && {
      setAttribute: (name: string, value: string) => { entry.attrs[name] = value; },
      getAttribute: (name: string) => entry.attrs[name] ?? null,
    };
  };
  const document = {
    documentElement: {
      dataset,
      setAttribute: (key: string, value: string) => {
        dataset[key.replace(/^data-/, '').replace(/-(\w)/g, (_m, c: string) => c.toUpperCase())] = value;
      },
    },
    querySelectorAll: () => [],
    getElementById: link,
  };
  const replaced: string[] = [];
  const context = {
    localStorage: {
      getItem: (key: string) => values[key] ?? null,
      setItem: (key: string, value: string) => { values[key] = value; },
    },
    document,
    location: { search, pathname: '/', hash: '' },
    history: { state: null, replaceState: (_s: unknown, _t: string, url: string) => replaced.push(url) },
    URLSearchParams,
  };
  return { context, document, dataset, links, values, replaced };
}

describe('App 圖示', () => {
  it.each(APP_ICON_IDS)('theme-init.js 與執行期對 %s 套用相同的圖示連結', (icon) => {
    const boot = fixture({ [APP_ICON_KEY]: icon });
    runInNewContext(init, boot.context);
    const runtime = fixture({});
    // the runtime starts from index.html's defaults
    for (const [id, href, type] of [
      ['appManifestLink', '/manifest.webmanifest'],
      ['appleTouchIconLink', '/icons/apple-touch-icon.png'],
      ['faviconPngLink', '/icons/icon-192.png'],
      ['faviconSvgLink', '/icons/icon.svg', 'image/svg+xml'],
    ] as const) {
      runtime.links[id].attrs.href = href;
      if (type) runtime.links[id].attrs.type = type;
      if (!boot.links[id].attrs.href) boot.links[id].attrs.href = href;
      if (type && !boot.links[id].attrs.type) boot.links[id].attrs.type = type;
    }
    applyAppIcon(runtime.document as unknown as Document, icon);
    expect(runtime.links).toEqual(boot.links);
    expect(runtime.dataset.appIcon).toBe(boot.dataset.appIcon);
    expect(runtime.links.appleTouchIconLink.attrs.href).toBe(appIconAssets(icon).appleTouch);
  });

  it('網址 ?app_icon= 會記住選擇並從網址移除；不認得的值忽略', () => {
    const ok = fixture({}, '?app_icon=chen&x=1');
    runInNewContext(init, ok.context);
    expect(ok.values[APP_ICON_KEY]).toBe('chen');
    expect(ok.links.appleTouchIconLink.attrs.href).toBe('/icons/app/chen/apple-touch-icon.png');
    expect(ok.replaced).toEqual(['/?x=1']);

    const bad = fixture({ [APP_ICON_KEY]: 'pug' }, '?app_icon=__proto__');
    runInNewContext(init, bad.context);
    expect(bad.values[APP_ICON_KEY]).toBe('pug');
    expect(bad.links.appleTouchIconLink.attrs.href).toBe('/icons/app/pug/apple-touch-icon.png');
    expect(bad.replaced).toEqual(['/']);
  });

  it('每款圖示都有 PNG 檔與 manifest，且 manifest 與主 manifest 同一個 App 身分', () => {
    const base = JSON.parse(readFileSync(new URL('manifest.webmanifest', publicDir), 'utf8'));
    expect(base.id).toBe('/');
    for (const icon of APP_ICON_IDS) {
      const assets = appIconAssets(icon);
      for (const path of [assets.appleTouch, assets.icon192, assets.icon512]) {
        const file = new URL(path.slice(1), publicDir);
        expect(existsSync(file)).toBe(true);
        expect(readFileSync(file).subarray(1, 4).toString()).toBe('PNG');
      }
      const manifest = JSON.parse(readFileSync(new URL(APP_ICONS[icon].manifest.slice(1), publicDir), 'utf8'));
      const { icons, background_color: _bg, ...rest } = manifest;
      const { icons: _baseIcons, background_color: _baseBg, ...baseRest } = base;
      expect(rest).toEqual(baseRest);
      if (icon !== 'classic') {
        expect(icons.map((i: { src: string }) => i.src)).toEqual(expect.arrayContaining([assets.icon192, assets.icon512]));
      }
    }
  });

  it('加入主畫面連結', () => {
    expect(appIconInstallUrl('https://app.test', 'shiba')).toBe('https://app.test/?app_icon=shiba');
  });
});
