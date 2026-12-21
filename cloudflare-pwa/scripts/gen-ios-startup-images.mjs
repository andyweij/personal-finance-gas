// Generate iOS apple-touch-startup-image JPEGs from the reduced-motion launch splash screen.
// Usage: npm run gen:ios-startup   (runs locally with Playwright, outputs committed to web/public/ios-startup/)
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { computeIosStartupSourceHash } from './iosStartupHash.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const scriptDir = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(scriptDir, '..');
const distDir = resolve(rootDir, 'dist/web');
const configPath = resolve(rootDir, 'web/public/ios-startup.json');
const outDir = resolve(rootDir, 'web/public/ios-startup');

if (!existsSync(resolve(distDir, 'index.html'))) {
  throw new Error('dist/web/index.html not found — run `npm run build:web` first');
}

const config = JSON.parse(readFileSync(configPath, 'utf8'));
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
};

const ALLOWED_FONT_RE = /(Noto Serif TC|Noto Serif CJK TC|Songti TC)/i;
const FONT_ALIAS_CSS = [
  '@font-face { font-family: "Noto Serif TC"; font-weight: 400; src: local("Noto Serif CJK TC Regular"), local("Noto Serif CJK TC"); }',
  '@font-face { font-family: "Noto Serif TC"; font-weight: 700; src: local("Noto Serif CJK TC Bold"), local("Noto Serif CJK TC"); }',
].join('\n');

function parseVariant(variant) {
  if (variant === 'chen') return { pack: 'chen', colorScheme: 'light' };
  const [pack, mode] = variant.split('-');
  return { pack, colorScheme: mode === 'dark' ? 'dark' : 'light' };
}

const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname.startsWith('/api/')) {
    res.writeHead(503, { 'content-type': 'application/json' });
    return res.end('{"error":"generator"}');
  }
  let file = resolve(distDir, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
  if (!file.startsWith(distDir) || !existsSync(file) || statSync(file).isDirectory()) {
    file = resolve(distDir, 'index.html');
  }
  res.writeHead(200, {
    'content-type': TYPES[extname(file)] || 'application/octet-stream',
    'cache-control': 'no-store',
  });
  res.end(readFileSync(file));
});

await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();

try {
  mkdirSync(outDir, { recursive: true });

  // Verify required serif CJK font is available before generating any images
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    await page.setContent('<p id="probe" style="font-family: \'Noto Serif TC\', \'Songti TC\', Georgia, serif; font-size: 25px; font-weight: 700;">金流嶼</p>');
    await page.evaluate(() => document.fonts.ready);
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('DOM.enable');
    await cdp.send('CSS.enable');
    const getFonts = async () => {
      const doc = await cdp.send('DOM.getDocument');
      const node = await cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#probe' });
      const info = await cdp.send('CSS.getPlatformFontsForNode', { nodeId: node.nodeId });
      return info.fonts || [];
    };
    let fonts = await getFonts();
    let hasSerifFont = fonts.some((f) => ALLOWED_FONT_RE.test(f.familyName || ''));
    let needsAlias = false;
    if (!hasSerifFont) {
      await page.addStyleTag({ content: FONT_ALIAS_CSS });
      await page.evaluate(() => document.fonts.ready);
      fonts = await getFonts();
      hasSerifFont = fonts.some((f) => ALLOWED_FONT_RE.test(f.familyName || ''));
      needsAlias = hasSerifFont;
    }
    await ctx.close();
    if (!hasSerifFont) {
      throw new Error('請在已安裝 Noto Serif TC 的環境（或 macOS）執行');
    }
    globalThis.__needsNotoAlias = needsAlias;
    console.log(`Font verified: ${fonts.map((f) => f.familyName).join(', ')}${needsAlias ? ' (via Noto Serif CJK TC alias)' : ''}`);
  }

  let totalBytes = 0;
  let count = 0;
  for (const variant of config.variants) {
    const { pack, colorScheme } = parseVariant(variant);
    for (const { w, h, dpr } of config.devices) {
      const context = await browser.newContext({
        viewport: { width: w, height: h },
        deviceScaleFactor: dpr,
        reducedMotion: 'reduce',
        colorScheme,
        serviceWorkers: 'block',
      });
      await context.addInitScript((p) => {
        localStorage.setItem('finance_theme_pack', p);
        localStorage.removeItem('finance_launch_splash');
      }, pack);
      const page = await context.newPage();
      await page.route('**/assets/*.js', (route) => route.fulfill({ status: 404, body: '' }));
      try {
        await page.goto(base + '/', { waitUntil: 'load' });
        await page.addStyleTag({
          content: [
            globalThis.__needsNotoAlias ? FONT_ALIAS_CSS : '',
            '.launch-splash { animation: none !important; opacity: 1 !important; visibility: visible !important; }',
            'body > :not(#launchSplash) { display: none !important; }',
          ].join('\n'),
        });
        await page.evaluate(async (p) => {
          await document.fonts.ready;
          const imgs = Array.from(document.querySelectorAll(`[data-splash-pack="${p}"] img[data-splash-src]`));
          await Promise.all(
            imgs.map(
              (img) =>
                new Promise((res, rej) => {
                  const expected = img.getAttribute('data-splash-src');
                  const verify = () => {
                    const actual = img.getAttribute('src');
                    if (actual !== expected) {
                      return rej(new Error(`unexpected fallback src: expected ${expected}, got ${actual}`));
                    }
                    return img.naturalWidth > 0 ? res() : rej(new Error(`failed to load ${actual}`));
                  };
                  if (img.complete) return verify();
                  img.addEventListener('load', verify, { once: true });
                  img.addEventListener('error', () => rej(new Error(`error loading ${img.getAttribute('src')}`)), { once: true });
                })
            )
          );
        }, pack);

        const pxW = w * dpr;
        const pxH = h * dpr;
        const filename = `${variant}-${pxW}x${pxH}.jpg`;
        const target = resolve(outDir, filename);
        await page.screenshot({ path: target, type: 'jpeg', quality: 82 });
        const size = statSync(target).size;
        totalBytes += size;
        count += 1;
        console.log(`${filename}  ${(size / 1024).toFixed(1)} KB`);
      } finally {
        await context.close();
      }
    }
  }

  config.sourceHash = computeIosStartupSourceHash(rootDir, config.devices);
  writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n');
  console.log(`\nGenerated ${count} images, total ${(totalBytes / (1024 * 1024)).toFixed(2)} MB, sourceHash=${config.sourceHash}`);
} finally {
  await browser.close();
  server.close();
}
