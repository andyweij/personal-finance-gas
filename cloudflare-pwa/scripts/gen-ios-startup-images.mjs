// Generate iOS apple-touch-startup-image solid-color PNGs from theme-init.js launchPalettes.
// Usage: npm run gen:ios-startup   (no Playwright or build:web required)
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeSolidPng, readLaunchBackgrounds } from './iosStartupColors.mjs';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(scriptDir, '..');
const configPath = resolve(rootDir, 'web/public/ios-startup.json');
const outDir = resolve(rootDir, 'web/public/ios-startup');

const config = JSON.parse(readFileSync(configPath, 'utf8'));
const backgrounds = readLaunchBackgrounds(rootDir);

mkdirSync(outDir, { recursive: true });

const expectedFiles = new Set();
let totalBytes = 0;
let count = 0;

for (const variant of config.variants) {
  const bg = backgrounds[variant];
  for (const { w, h, dpr } of config.devices) {
    const pxW = w * dpr;
    const pxH = h * dpr;
    const filename = `${variant}-${pxW}x${pxH}.png`;
    expectedFiles.add(filename);
    const png = encodeSolidPng(pxW, pxH, bg);
    const target = resolve(outDir, filename);
    writeFileSync(target, png);
    totalBytes += png.length;
    count += 1;
    console.log(`${filename}  ${bg}  ${(png.length / 1024).toFixed(1)} KB`);
  }
}

let removed = 0;
if (existsSync(outDir)) {
  for (const file of readdirSync(outDir)) {
    if (!expectedFiles.has(file)) {
      unlinkSync(resolve(outDir, file));
      removed += 1;
    }
  }
}

console.log(
  `\nGenerated ${count} PNG images, total ${(totalBytes / 1024).toFixed(1)} KB (${(totalBytes / (1024 * 1024)).toFixed(2)} MB)` +
    (removed > 0 ? `, removed ${removed} obsolete file(s)` : '')
);
