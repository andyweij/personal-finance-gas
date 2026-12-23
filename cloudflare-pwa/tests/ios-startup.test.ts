import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { inflateSync } from 'node:zlib';
// @ts-expect-error shared ESM JS helper used by scripts/gen-ios-startup-images.mjs
import { encodeSolidPng, readLaunchBackgrounds } from '../scripts/iosStartupColors.mjs';

interface DeviceSpec {
  w: number;
  h: number;
  dpr: number;
}

interface IosStartupConfig {
  version: number;
  variants: string[];
  devices: DeviceSpec[];
}

interface ParsedPng {
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
  plte: Buffer;
  idat: Buffer;
  chunks: string[];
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

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const rootDir = resolve(__dirname, '..');
const publicDir = resolve(rootDir, 'web/public');
const startupDir = resolve(publicDir, 'ios-startup');
const config = JSON.parse(readFileSync(resolve(publicDir, 'ios-startup.json'), 'utf8')) as IosStartupConfig;
const themeInitJs = readFileSync(resolve(publicDir, 'theme-init.js'), 'utf8');
const indexHtml = readFileSync(resolve(rootDir, 'web/index.html'), 'utf8');

function parsePng(buf: Buffer): ParsedPng {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Not a valid PNG file');
  }
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let plte = Buffer.alloc(0);
  const idatParts: Buffer[] = [];
  const chunks: string[] = [];

  while (offset < buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const data = buf.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;
    chunks.push(type);

    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'PLTE') {
      plte = data;
    } else if (type === 'IDAT') {
      idatParts.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }

  return { width, height, bitDepth, colorType, plte, idat: Buffer.concat(idatParts), chunks };
}

function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (n: number) => n.toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`.toUpperCase();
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

describe('iOS startup images (SDD_ios_startup_solid.md §5.1)', () => {
  it('#1: ios-startup.json has version 2, no sourceHash, exact 12 devices and 7 variants', () => {
    expect(config.version).toBe(2);
    expect('sourceHash' in config).toBe(false);
    expect(config.devices).toEqual(EXPECTED_DEVICES);
    expect(config.variants).toEqual(EXPECTED_VARIANTS);
  });

  it('#2: theme-init.js iosStartupDevices matches ios-startup.json', () => {
    const match = themeInitJs.match(/var iosStartupDevices = (\[[\s\S]*?\n  \]);/);
    expect(match).not.toBeNull();
    const parsed = JSON.parse(match![1].replace(/,\s*\]/g, ']')) as [number, number, number][];
    expect(parsed).toEqual(config.devices.map((d) => [d.w, d.h, d.dpr]));
  });

  it('#3 & #4: all 84 indexed PNG images exist with exact dimensions, no extras, and fit size budgets', () => {
    const expectedFiles = new Set<string>();
    let totalBytes = 0;

    for (const variant of config.variants) {
      for (const dev of config.devices) {
        const pxW = dev.w * dev.dpr;
        const pxH = dev.h * dev.dpr;
        const filename = `${variant}-${pxW}x${pxH}.png`;
        expectedFiles.add(filename);
        const full = resolve(startupDir, filename);
        expect(existsSync(full), `missing ${filename}`).toBe(true);
        const buf = readFileSync(full);
        const size = buf.length;
        totalBytes += size;
        expect(size, `${filename} exceeds 30 KB`).toBeLessThanOrEqual(30 * 1024);
        const png = parsePng(buf);
        expect({ width: png.width, height: png.height }, filename).toEqual({ width: pxW, height: pxH });
        expect(png.colorType, `${filename} colorType`).toBe(3);
        expect(png.bitDepth, `${filename} bitDepth`).toBe(8);
        expect(png.chunks, `${filename} chunks`).toEqual(['IHDR', 'PLTE', 'IDAT', 'IEND']);
      }
    }

    const actualFiles = readdirSync(startupDir).sort();
    expect(actualFiles).toEqual([...expectedFiles].sort());
    expect(totalBytes).toBeLessThanOrEqual(1024 * 1024);
  });

  it('#5: every PNG has a single-color PLTE matching theme-init.js launchPalettes and all-zero IDAT scanlines', () => {
    const backgrounds = readLaunchBackgrounds(rootDir) as Record<string, string>;

    for (const variant of config.variants) {
      const expectedHex = backgrounds[variant].toUpperCase();
      for (const dev of config.devices) {
        const pxW = dev.w * dev.dpr;
        const pxH = dev.h * dev.dpr;
        const filename = `${variant}-${pxW}x${pxH}.png`;
        const buf = readFileSync(resolve(startupDir, filename));
        const png = parsePng(buf);

        expect(png.plte.length, `${filename} PLTE must contain exactly 1 color`).toBe(3);
        const actualHex = rgbToHex(png.plte[0], png.plte[1], png.plte[2]);
        expect(actualHex, `開場底色已變更，請執行 npm run gen:ios-startup（${filename}）`).toBe(expectedHex);

        const raw = inflateSync(png.idat);
        expect(raw.length, `${filename} inflated length`).toBe((1 + pxW) * pxH);
        const expectedZero = Buffer.alloc(raw.length);
        expect(raw.equals(expectedZero), `${filename} scanlines must all be 0`).toBe(true);
      }
    }
  });

  it('chen first frame stays solid #080F17 (.chen-scrim uses only 8,15,23 and chen-bg-in starts at opacity: 0)', () => {
    const scrimMatch = indexHtml.match(/\.chen-scrim\s*\{([^}]*)\}/);
    expect(scrimMatch, 'web/index.html: .chen-scrim rule not found').not.toBeNull();
    const rgbaMatches = [...scrimMatch![1].matchAll(/rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,/g)];
    expect(rgbaMatches.length, '.chen-scrim 應包含 rgba() 漸層').toBeGreaterThan(0);
    for (const m of rgbaMatches) {
      expect(
        `${m[1]},${m[2]},${m[3]}`,
        '陳平安 .chen-scrim 顏色已變更，請重新確認 SDD_ios_startup_solid.md §2.1 第一格是否仍是純色'
      ).toBe('8,15,23');
    }

    const backdropMatch = indexHtml.match(/\.chen-backdrop-img\s*\{([^}]*)\}/);
    expect(backdropMatch, 'web/index.html: .chen-backdrop-img rule not found').not.toBeNull();
    expect(
      backdropMatch![1],
      '.chen-backdrop-img 動畫已變更，請重新確認 SDD_ios_startup_solid.md §2.1 第一格是否仍是純色'
    ).toMatch(/animation\s*:[^;]*\bchen-bg-in\b/);

    const kfMatch = indexHtml.match(/@keyframes\s+chen-bg-in\s*\{\s*0%\s*\{([^}]*)\}/);
    expect(
      kfMatch,
      'chen-bg-in 的 0% keyframe 已變更，請重新確認 SDD_ios_startup_solid.md §2.1 第一格是否仍是純色'
    ).not.toBeNull();
    expect(
      kfMatch![1],
      'chen-bg-in 不再從 opacity: 0 開始，請重新確認 SDD_ios_startup_solid.md §2.1 第一格是否仍是純色'
    ).toMatch(/opacity\s*:\s*0(?:\s*;|\s*$)/);
  });

  it('encodeSolidPng is deterministic (reproducible bytes)', () => {
    const a = encodeSolidPng(129, 279, '#080F17');
    const b = encodeSolidPng(129, 279, '#080F17');
    expect(Buffer.compare(a, b)).toBe(0);
  });

  it('#6: theme-init.js injects apple-touch-startup-image PNG links strictly per SDD §4 & LS2 §5.2', () => {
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
      expect(link.href).toMatch(/\.png$/);
      expect(existsSync(resolve(publicDir, link.href.slice(1))), link.href).toBe(true);
    }

    // iOS, pug, fixed dark → 12 links, all pug-dark, no prefers-color-scheme
    const pugDark = runThemeInit({ isIos: true, pack: 'pug', theme: 'dark' });
    expect(pugDark).toHaveLength(12);
    for (const link of pugDark) {
      expect(link.href).toMatch(/^\/ios-startup\/pug-dark-\d+x\d+\.png$/);
      expect(link.media).not.toContain('prefers-color-scheme');
      expect(existsSync(resolve(publicDir, link.href.slice(1))), link.href).toBe(true);
    }

    // iOS, chen → 12 links, all chen
    const chen = runThemeInit({ isIos: true, pack: 'chen', theme: 'system' });
    expect(chen).toHaveLength(12);
    for (const link of chen) {
      expect(link.href).toMatch(/^\/ios-startup\/chen-\d+x\d+\.png$/);
      expect(link.media).not.toContain('prefers-color-scheme');
      expect(existsSync(resolve(publicDir, link.href.slice(1))), link.href).toBe(true);
    }

    // iOS, launch splash OFF but iOS startup ON → still injects 24 links (independent switches)
    const independent = runThemeInit({ isIos: true, pack: 'classic', theme: 'system', launchSplash: '0' });
    expect(independent).toHaveLength(24);
    for (const link of independent) {
      expect(link.href).toMatch(/\.png$/);
      expect(existsSync(resolve(publicDir, link.href.slice(1))), link.href).toBe(true);
    }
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
