// Read launch splash background colors from theme-init.js and encode reproducible solid indexed PNGs.
// Shared by scripts/gen-ios-startup-images.mjs and tests/ios-startup.test.ts (SDD_ios_startup_solid.md §3.1, §3.2).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { deflateSync } from 'node:zlib';

const HEX_COLOR_RE = /^#([0-9a-fA-F]{2})([0-9a-fA-F]{2})([0-9a-fA-F]{2})$/;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.allocUnsafe(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function parseVariant(variant) {
  if (variant === 'chen') return { pack: 'chen', theme: 'light' };
  const [pack, mode] = variant.split('-');
  if (!pack || (mode !== 'light' && mode !== 'dark')) {
    throw new Error(`Invalid iOS startup variant: ${variant}`);
  }
  return { pack, theme: mode };
}

/**
 * Execute web/public/theme-init.js in a minimal VM context for each variant
 * and read the resulting `--launch-bg` CSS custom property.
 *
 * @param {string} rootDir Path to cloudflare-pwa/
 * @returns {Record<string, string>} Map of variant name to `#RRGGBB`
 */
export function readLaunchBackgrounds(rootDir) {
  const publicDir = resolve(rootDir, 'web/public');
  const config = JSON.parse(readFileSync(resolve(publicDir, 'ios-startup.json'), 'utf8'));
  const themeInitJs = readFileSync(resolve(publicDir, 'theme-init.js'), 'utf8');

  const backgrounds = {};
  for (const variant of config.variants) {
    const { pack, theme } = parseVariant(variant);
    const storageMap = {
      finance_theme_pack: pack,
      finance_theme: theme,
    };
    const styleProps = {};
    const matchMedia = () => ({ matches: theme === 'dark' });
    const doc = {
      documentElement: {
        setAttribute() {},
        style: {
          setProperty(name, value) {
            styleProps[name] = value;
          },
          getPropertyValue(name) {
            return styleProps[name] ?? '';
          },
        },
      },
      head: { appendChild() {} },
      createElement() {
        return { setAttribute() {}, getAttribute() { return null; } };
      },
      getElementById() { return null; },
      querySelectorAll() { return []; },
      addEventListener() {},
    };

    runInNewContext(themeInitJs, {
      document: doc,
      window: { matchMedia },
      matchMedia,
      navigator: { userAgent: 'Mozilla/5.0 (Linux; Android 14)' },
      localStorage: { getItem: (key) => storageMap[key] ?? null },
    });

    const bg = styleProps['--launch-bg'];
    if (typeof bg !== 'string' || !HEX_COLOR_RE.test(bg)) {
      throw new Error(`Invalid or missing --launch-bg for variant "${variant}": ${String(bg)}`);
    }
    backgrounds[variant] = bg;
  }

  return backgrounds;
}

/**
 * Encode a reproducible solid-color indexed PNG (color type 3, bit depth 8, 1-color PLTE, filter 0).
 * Only IHDR, PLTE, IDAT, IEND chunks are written.
 *
 * @param {number} width
 * @param {number} height
 * @param {string} hexColor `#RRGGBB`
 * @returns {Buffer}
 */
export function encodeSolidPng(width, height, hexColor) {
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new Error(`Invalid PNG dimensions: ${width}x${height}`);
  }
  const match = HEX_COLOR_RE.exec(hexColor);
  if (!match) {
    throw new Error(`Invalid hex color for PNG: ${String(hexColor)}`);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 3; // color type: indexed-color
  ihdr[10] = 0; // compression method
  ihdr[11] = 0; // filter method
  ihdr[12] = 0; // interlace method

  const plte = Buffer.from([
    parseInt(match[1], 16),
    parseInt(match[2], 16),
    parseInt(match[3], 16),
  ]);

  // Every row starts with filter byte 0, followed by `width` palette index 0 bytes.
  const raw = Buffer.alloc((1 + width) * height);
  const idat = deflateSync(raw, { level: 9 });

  return Buffer.concat([
    PNG_SIGNATURE,
    makeChunk('IHDR', ihdr),
    makeChunk('PLTE', plte),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}
