import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  LAUNCH_SPLASH_CAP_ANIMATION,
  LAUNCH_SPLASH_FADE_MS,
  LAUNCH_SPLASH_LATEST_FADE_START_MS,
  LAUNCH_SPLASH_MAX_MS,
  LAUNCH_SPLASH_MIN_MS,
  LAUNCH_SPLASH_PREF_KEY,
  isLaunchSplashEnabled,
  launchSplashDelay,
  setLaunchSplashEnabled,
} from '../web/src/ui/launchSplash';

const rootDir = resolve(__dirname, '..');
const webDir = resolve(rootDir, 'web');
const indexHtml = readFileSync(resolve(webDir, 'index.html'), 'utf8');
const themeInitJs = readFileSync(resolve(webDir, 'public/theme-init.js'), 'utf8');
const stylesCss = readFileSync(resolve(webDir, 'src/styles.css'), 'utf8');

describe('launchSplashDelay (SDD §7.1 #1–#5)', () => {
  it('returns null when app is not ready yet', () => {
    expect(launchSplashDelay(100, null)).toBeNull();
  });

  it('waits until MIN_MS when app is ready early', () => {
    expect(launchSplashDelay(200, 200)).toBe(LAUNCH_SPLASH_MIN_MS - 200);
  });

  it('returns 0 when app is ready after MIN_MS', () => {
    expect(launchSplashDelay(900, 900)).toBe(0);
  });

  it('returns 0 when app is ready after LATEST_FADE_START_MS', () => {
    expect(launchSplashDelay(3000, 3000)).toBe(0);
  });

  it('caps delay by opts.latest', () => {
    expect(launchSplashDelay(1000, 1000, { latest: 800 })).toBe(0);
  });
});

describe('launchSplash preference helper', () => {
  it('defaults to enabled and toggles via localStorage key', () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { map.set(k, v); },
      removeItem: (k: string) => { map.delete(k); },
    };
    expect(isLaunchSplashEnabled(storage)).toBe(true);
    setLaunchSplashEnabled(false, storage);
    expect(map.get(LAUNCH_SPLASH_PREF_KEY)).toBe('0');
    expect(isLaunchSplashEnabled(storage)).toBe(false);
    setLaunchSplashEnabled(true, storage);
    expect(map.has(LAUNCH_SPLASH_PREF_KEY)).toBe(false);
    expect(isLaunchSplashEnabled(storage)).toBe(true);
  });
});

describe('launchSplash constants & markup consistency (SDD §7.1 #6–#12)', () => {
  it('#6: inline CSS timing matches TypeScript constants and disables cap animation when leaving', () => {
    const styleMatch = indexHtml.match(/<style id="launchSplashStyle">([\s\S]*?)<\/style>/);
    expect(styleMatch).not.toBeNull();
    const css = styleMatch![1];
    expect(css).toContain(`@keyframes ${LAUNCH_SPLASH_CAP_ANIMATION}`);
    expect(css).toContain(`animation: ${LAUNCH_SPLASH_CAP_ANIMATION} ${LAUNCH_SPLASH_FADE_MS}ms ease ${LAUNCH_SPLASH_LATEST_FADE_START_MS}ms forwards;`);
    expect(css).toMatch(new RegExp(`\\.launch-splash--leaving\\s*\\{[^}]*animation:\\s*none;`));
    expect(css).toMatch(new RegExp(`\\.launch-splash--leaving\\s*\\{[^}]*transition:\\s*opacity ${LAUNCH_SPLASH_FADE_MS}ms ease;`));
    expect(css.length).toBeLessThanOrEqual(15 * 1024);
  });

  it('#7: timing constants satisfy MIN < LATEST and LATEST + FADE === MAX', () => {
    expect(LAUNCH_SPLASH_MIN_MS).toBeLessThan(LAUNCH_SPLASH_LATEST_FADE_START_MS);
    expect(LAUNCH_SPLASH_LATEST_FADE_START_MS + LAUNCH_SPLASH_FADE_MS).toBe(LAUNCH_SPLASH_MAX_MS);
  });

  it('#8: manifest background_color matches theme-init.js launchPalettes light/default colors', () => {
    const match = themeInitJs.match(/var launchPalettes = (\{[\s\S]*?\n  \});/);
    expect(match).not.toBeNull();
    const parseBg = (theme: string): string => {
      const section = match![1].match(new RegExp(`${theme}:\\s*(?:isDark[\\s\\S]*?:\\s*)?\\{\\s*bg:\\s*'([^']+)'`));
      expect(section, theme).not.toBeNull();
      return section![1];
    };
    const themeBg: Record<string, string> = {
      classic: parseBg('classic'),
      pug: parseBg('pug'),
      shiba: parseBg('shiba'),
      chen: parseBg('chen'),
    };
    const manifestThemes: Record<string, string> = {
      'manifest.webmanifest': 'classic',
      'manifest-pug.webmanifest': 'pug',
      'manifest-pug-paint.webmanifest': 'pug',
      'manifest-shiba.webmanifest': 'shiba',
      'manifest-shiba-paint.webmanifest': 'shiba',
      'manifest-chen.webmanifest': 'chen',
      'manifest-chen-paint.webmanifest': 'chen',
    };
    for (const [file, theme] of Object.entries(manifestThemes)) {
      const json = JSON.parse(readFileSync(resolve(webDir, 'public', file), 'utf8')) as { background_color: string };
      expect(json.background_color, file).toBe(themeBg[theme]);
    }
  });

  it('#9: #launchSplash is first child of <body>, aria-hidden, no src on splash imgs, and no blocking script in <body>', () => {
    const bodyMatch = indexHtml.match(/<body>([\s\S]*?)<\/body>/);
    expect(bodyMatch).not.toBeNull();
    const body = bodyMatch![1].trimStart();
    expect(body.startsWith('<div id="launchSplash" class="launch-splash" aria-hidden="true">')).toBe(true);

    // No src attribute on any img inside #launchSplash
    const splashBlock = body.slice(0, body.indexOf('<div id="themeBgLayer"'));
    expect(splashBlock).not.toMatch(/<img\b[^>]*\s+src=/i);

    // No inline scripts or inline event handlers anywhere in index.html
    expect(indexHtml).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i);
    expect(indexHtml).not.toMatch(/\son[a-z]+=/i);

    // No synchronous external scripts in <body> (only existing module script allowed)
    const bodyScripts = [...body.matchAll(/<script\b([^>]*)>/gi)].map((m) => m[1]);
    for (const attrs of bodyScripts) {
      expect(attrs).toMatch(/\b(type="module"|defer\b|async\b)/i);
    }
  });

  it('#12: theme-init.js binds unbound imgs with error fallback before setting src and only disconnects after #launchSplash finishes parsing', () => {
    expect(themeInitJs).toContain('MutationObserver');
    expect(themeInitJs).toContain('/icons/icon-192.png');
    expect(themeInitJs).toContain('DOMContentLoaded');
    expect(themeInitJs).toContain('data-splash-bound');
    expect(themeInitJs).toContain('nextElementSibling');
    const boundIdx = themeInitJs.indexOf("setAttribute('data-splash-bound', '1')");
    const errorIdx = themeInitJs.indexOf("addEventListener('error'");
    const setSrcIdx = themeInitJs.indexOf('img.src = targetSrc;');
    const nextSibIdx = themeInitJs.indexOf('splash.nextElementSibling');
    const disconnectIdx = themeInitJs.indexOf('splashObserver.disconnect();');
    expect(boundIdx).toBeGreaterThan(-1);
    expect(errorIdx).toBeGreaterThan(boundIdx);
    expect(setSrcIdx).toBeGreaterThan(errorIdx);
    expect(nextSibIdx).toBeGreaterThan(setSrcIdx);
    expect(disconnectIdx).toBeGreaterThan(nextSibIdx);
  });

  it('#10: styles.css excludes #launchSplash from app-concealed but NOT from app-backgrounded', () => {
    const concealedMatch = stylesCss.match(/body\.app-concealed\s*>\s*([^,{]+)/);
    const backgroundedMatch = stylesCss.match(/body\.app-backgrounded\s*>\s*([^,{]+)/);
    expect(concealedMatch).not.toBeNull();
    expect(backgroundedMatch).not.toBeNull();
    expect(concealedMatch![1]).toContain(':not(#launchSplash)');
    expect(backgroundedMatch![1]).not.toContain(':not(#launchSplash)');
  });

  it('#11: splash slot contains no SVG SMIL animations', () => {
    const stageStart = indexHtml.indexOf('id="launchSplashStage"');
    const stageEnd = indexHtml.indexOf('<div id="themeBgLayer"');
    const stageHtml = indexHtml.slice(stageStart, stageEnd);
    expect(stageHtml).not.toMatch(/<(animate|animateTransform|animateMotion|set)\b/i);
  });
});
