import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
// @ts-expect-error shared ESM JS helper used by scripts/gen-ios-startup-images.mjs
import { computeIosStartupSourceHash } from '../scripts/iosStartupHash.mjs';

interface DeviceSpec {
  w: number;
  h: number;
  dpr: number;
}

interface IosStartupConfig {
  version: number;
  sourceHash: string;
  variants: string[];
  devices: DeviceSpec[];
}

const EXPECTED_DEVICES: DeviceSpec[] = [
  { w: 375, h: 667, dpr: 2 },
  { w: 414, h: 736, dpr: 3 },
  { w: 375, h: 812, dpr: 3 },
  { w: 414, h: 896, dpr: 2 },
  { w: 414, h: 896, dpr: 3 },
  { w: 390, h: 844, dpr: 3 },
  { w: 428, h: 926, dpr: 3 },
  { w: 393, h: 852, dpr: 3 },
  { w: 430, h: 932, dpr: 3 },
  { w: 402, h: 874, dpr: 3 },
  { w: 440, h: 956, dpr: 3 },
  { w: 420, h: 912, dpr: 3 },
];

const EXPECTED_VARIANTS = [
  'classic-light',
  'classic-dark',
  'pug-light',
  'pug-dark',
  'shiba-light',
  'shiba-dark',
  'chen',
];

const rootDir = resolve(__dirname, '..');
const publicDir = resolve(rootDir, 'web/public');
const startupDir = resolve(publicDir, 'ios-startup');
const config = JSON.parse(readFileSync(resolve(publicDir, 'ios-startup.json'), 'utf8')) as IosStartupConfig;
const themeInitJs = readFileSync(resolve(publicDir, 'theme-init.js'), 'utf8');

function readJpegSize(buf: Buffer): { width: number; height: number } {
  if (buf[0] !== 0xff || buf[1] !== 0xd8) {
    throw new Error('Not a valid JPEG file');
  }
  let offset = 2;
  while (offset < buf.length) {
    if (buf[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = buf[offset + 1];
    offset += 2;
    if (marker === 0xd8 || marker === 0xd9) continue;
    const len = buf.readUInt16BE(offset);
    // Baseline/progressive/etc. SOF markers (skip DHT=0xC4, JPG=0xC8, DAC=0xCC)
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      const height = buf.readUInt16BE(offset + 3);
      const width = buf.readUInt16BE(offset + 5);
      return { width, height };
    }
    offset += len;
  }
  throw new Error('JPEG SOF marker not found');
}

function runThemeInit(opts: {
  pack?: string;
  theme?: string;
  iosStartup?: string;
  launchSplash?: string;
  isIos?: boolean;
}) {
  const storageMap: Record<string, string> = {};
  if (opts.pack) storageMap.finance_theme_pack = opts.pack;
  if (opts.theme) storageMap.finance_theme = opts.theme;
  if (opts.iosStartup !== undefined) storageMap.finance_ios_startup_image = opts.iosStartup;
  if (opts.launchSplash !== undefined) storageMap.finance_launch_splash = opts.launchSplash;

  const createdLinks: Array<Record<string, string>> = [];
  const doc = {
    documentElement: {
      setAttribute() {},
      style: { setProperty() {} },
    },
    head: {
      appendChild(node: { attrs: Record<string, string> }) {
        createdLinks.push(node.attrs);
      },
    },
    createElement() {
      const attrs: Record<string, string> = {};
      return {
        attrs,
        setAttribute(k: string, v: string) {
          attrs[k] = v;
        },
        getAttribute(k: string) {
          return attrs[k] ?? null;
        },
      };
    },
    getElementById() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    addEventListener() {},
  };

  const nav = opts.isIos ? { standalone: false, userAgent: 'Mozilla/5.0 (iPhone)' } : { userAgent: 'Mozilla/5.0 (Linux; Android 14)' };
  runInNewContext(themeInitJs, {
    document: doc,
    navigator: nav,
    localStorage: { getItem: (k: string) => storageMap[k] ?? null },
  });
  return createdLinks;
}

describe('iOS startup images (SDD_ios_startup_image.md §7.1)', () => {
  it('#1: ios-startup.json has exact 12 devices and 7 variants', () => {
    expect(config.devices).toEqual(EXPECTED_DEVICES);
    expect(config.variants).toEqual(EXPECTED_VARIANTS);
  });

  it('#2: theme-init.js iosStartupDevices matches ios-startup.json', () => {
    const match = themeInitJs.match(/var iosStartupDevices = (\[[\s\S]*?\n  \]);/);
    expect(match).not.toBeNull();
    const parsed = JSON.parse(match![1].replace(/,\s*\]/g, ']')) as [number, number, number][];
    expect(parsed).toEqual(config.devices.map((d) => [d.w, d.h, d.dpr]));
  });

  it('#3 & #4: all 84 JPEG images exist with exact dimensions, no extras, and fit size budgets', () => {
    const expectedFiles = new Set<string>();
    let totalBytes = 0;

    for (const variant of config.variants) {
      for (const dev of config.devices) {
        const pxW = dev.w * dev.dpr;
        const pxH = dev.h * dev.dpr;
        const filename = `${variant}-${pxW}x${pxH}.jpg`;
        expectedFiles.add(filename);
        const full = resolve(startupDir, filename);
        expect(existsSync(full), `missing ${filename}`).toBe(true);
        const buf = readFileSync(full);
        const size = buf.length;
        totalBytes += size;
        expect(size, `${filename} exceeds 400 KB`).toBeLessThanOrEqual(400 * 1024);
        const dims = readJpegSize(buf);
        expect(dims, filename).toEqual({ width: pxW, height: pxH });
      }
    }

    const actualFiles = readdirSync(startupDir).sort();
    expect(actualFiles).toEqual([...expectedFiles].sort());
    expect(totalBytes).toBeLessThanOrEqual(12 * 1024 * 1024);
  });

  it('#5: sourceHash matches current splash HTML, CSS, palettes, assets, and devices', () => {
    const actual = computeIosStartupSourceHash(rootDir, config.devices);
    expect(config.sourceHash, '開場畫面或素材已變更，請執行 npm run gen:ios-startup').toBe(actual);
  });

  it('#6: theme-init.js injects apple-touch-startup-image links strictly per SDD §5.2', () => {
    // Non-iOS → 0 links
    expect(runThemeInit({ isIos: false, pack: 'pug', theme: 'system' })).toHaveLength(0);

    // iOS with toggle off → 0 links
    expect(runThemeInit({ isIos: true, pack: 'pug', theme: 'system', iosStartup: '0' })).toHaveLength(0);

    // iOS, pug, follow system → 24 links (12 × light/dark) with prefers-color-scheme
    const pugSystem = runThemeInit({ isIos: true, pack: 'pug', theme: 'system' });
    expect(pugSystem).toHaveLength(24);
    expect(pugSystem.filter((l) => l.media.includes('(prefers-color-scheme: light)'))).toHaveLength(12);
    expect(pugSystem.filter((l) => l.media.includes('(prefers-color-scheme: dark)'))).toHaveLength(12);
    for (const link of pugSystem) {
      expect(link.rel).toBe('apple-touch-startup-image');
      expect(existsSync(resolve(publicDir, link.href.slice(1))), link.href).toBe(true);
    }

    // iOS, pug, fixed dark → 12 links, all pug-dark, no prefers-color-scheme
    const pugDark = runThemeInit({ isIos: true, pack: 'pug', theme: 'dark' });
    expect(pugDark).toHaveLength(12);
    for (const link of pugDark) {
      expect(link.href).toMatch(/^\/ios-startup\/pug-dark-\d+x\d+\.jpg$/);
      expect(link.media).not.toContain('prefers-color-scheme');
      expect(existsSync(resolve(publicDir, link.href.slice(1))), link.href).toBe(true);
    }

    // iOS, chen → 12 links, all chen
    const chen = runThemeInit({ isIos: true, pack: 'chen', theme: 'system' });
    expect(chen).toHaveLength(12);
    for (const link of chen) {
      expect(link.href).toMatch(/^\/ios-startup\/chen-\d+x\d+\.jpg$/);
      expect(link.media).not.toContain('prefers-color-scheme');
      expect(existsSync(resolve(publicDir, link.href.slice(1))), link.href).toBe(true);
    }

    // iOS, launch splash OFF but iOS startup ON → still injects 24 links (independent switches)
    const independent = runThemeInit({ isIos: true, pack: 'classic', theme: 'system', launchSplash: '0' });
    expect(independent).toHaveLength(24);
  });

  it('#7: vite.config.ts excludes ios-startup/ and ios-startup.json from sw-precache', () => {
    const viteConfig = readFileSync(resolve(rootDir, 'vite.config.ts'), 'utf8');
    expect(viteConfig).toContain('ios-startup\\/');
    expect(viteConfig).toContain("'ios-startup.json'");
    const distSwPath = resolve(rootDir, 'dist/web/sw.js');
    if (existsSync(distSwPath) && statSync(distSwPath).size > 0) {
      const sw = readFileSync(distSwPath, 'utf8');
      const m = sw.match(/self\.__PRECACHE_MANIFEST__ = (\[.*?\]);/);
      if (m) {
        const list = JSON.parse(m[1]) as string[];
        expect(list.some((u) => u.startsWith('/ios-startup/'))).toBe(false);
        expect(list.includes('/ios-startup.json')).toBe(false);
      }
    }
  });
});
