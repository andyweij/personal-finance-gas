import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { relative, resolve } from 'node:path';

function walkSorted(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = resolve(dir, name);
    if (statSync(full).isDirectory()) {
      out.push(...walkSorted(full));
    } else {
      out.push(full);
    }
  }
  return out.sort((a, b) => a.localeCompare(b));
}

export function extractLaunchSplashStyle(indexHtml) {
  const match = indexHtml.match(/<style id="launchSplashStyle">[\s\S]*?<\/style>/);
  if (!match) throw new Error('web/index.html: <style id="launchSplashStyle"> not found');
  return match[0];
}

export function extractLaunchSplashHtml(indexHtml) {
  const start = indexHtml.indexOf('<div id="launchSplash"');
  const end = indexHtml.indexOf('<div id="themeBgLayer"');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error('web/index.html: #launchSplash block not found');
  }
  return indexHtml.slice(start, end);
}

export function extractLaunchPalettes(themeInitJs) {
  const match = themeInitJs.match(/var launchPalettes = \{[\s\S]*?\n  \};/);
  if (!match) throw new Error('web/public/theme-init.js: launchPalettes not found');
  return match[0];
}

/**
 * SDD_ios_startup_image.md §4.4:
 * SHA-256 (first 16 hex chars) of:
 *  - <style id="launchSplashStyle">…</style>
 *  - <div id="launchSplash"…>…</div> (up to <div id="themeBgLayer")
 *  - launchPalettes in theme-init.js
 *  - all files under web/public/splash/** sorted by relative POSIX path
 *  - devices array from ios-startup.json
 */
export function computeIosStartupSourceHash(rootDir, devices) {
  const webDir = resolve(rootDir, 'web');
  const indexHtml = readFileSync(resolve(webDir, 'index.html'), 'utf8');
  const themeInitJs = readFileSync(resolve(webDir, 'public/theme-init.js'), 'utf8');
  const splashDir = resolve(webDir, 'public/splash');

  const hash = createHash('sha256');
  hash.update('style\n');
  hash.update(extractLaunchSplashStyle(indexHtml));
  hash.update('\nhtml\n');
  hash.update(extractLaunchSplashHtml(indexHtml));
  hash.update('\npalettes\n');
  hash.update(extractLaunchPalettes(themeInitJs));
  hash.update('\nsplash-assets\n');
  const files = walkSorted(splashDir);
  const relFiles = files
    .map((full) => ({ full, rel: relative(splashDir, full).split('\\').join('/') }))
    .sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  for (const { full, rel } of relFiles) {
    hash.update(rel);
    hash.update('\0');
    hash.update(readFileSync(full));
    hash.update('\0');
  }
  hash.update('\ndevices\n');
  hash.update(JSON.stringify(devices));
  return hash.digest('hex').slice(0, 16);
}
