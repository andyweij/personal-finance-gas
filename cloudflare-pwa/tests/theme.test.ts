/**
 * v2.12.0：外觀（跟隨系統／淺色／深色）。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  THEME_BAR_COLORS,
  THEME_STORAGE_KEY,
  applyTheme,
  normalizeTheme,
  readTheme,
  writeTheme,
} from '../web/src/ui/themeLogic';

const webDir = resolve(__dirname, '../web');

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => (data.has(k) ? data.get(k)! : null),
    setItem: (k: string, v: string) => void data.set(k, v),
    data,
  };
}

/** a tiny stand-in for the parts of Document that applyTheme touches */
function fakeDocument() {
  const dataset: Record<string, string> = {};
  const metas = ['(prefers-color-scheme: light)', '(prefers-color-scheme: dark)'].map((media) => {
    const attrs: Record<string, string> = { media, content: '' };
    return { getAttribute: (k: string) => attrs[k] ?? null, setAttribute: (k: string, v: string) => void (attrs[k] = v), attrs };
  });
  const doc = { documentElement: { dataset }, querySelectorAll: () => metas } as unknown as Document;
  return { doc, dataset, metas };
}

describe('theme preference', () => {
  it('defaults to following the system and ignores unknown values', () => {
    expect(readTheme(memoryStorage())).toBe('system');
    expect(readTheme(memoryStorage({ [THEME_STORAGE_KEY]: 'purple' }))).toBe('system');
    expect(normalizeTheme('dark')).toBe('dark');
    const s = memoryStorage();
    writeTheme(s, 'light');
    expect(readTheme(s)).toBe('light');
    const broken = { getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('x'); } };
    expect(readTheme(broken)).toBe('system');
    expect(() => writeTheme(broken, 'dark')).not.toThrow();
  });

  it('sets data-theme and the browser bar colour', () => {
    const { doc, dataset, metas } = fakeDocument();
    applyTheme(doc, 'dark');
    expect(dataset.theme).toBe('dark');
    expect(metas.map((m) => m.attrs.content)).toEqual([THEME_BAR_COLORS.dark, THEME_BAR_COLORS.dark]);
    applyTheme(doc, 'light');
    expect(dataset.theme).toBe('light');
    expect(metas.map((m) => m.attrs.content)).toEqual([THEME_BAR_COLORS.light, THEME_BAR_COLORS.light]);
    applyTheme(doc, 'system');
    expect(dataset.theme).toBeUndefined();
    expect(metas.map((m) => m.attrs.content)).toEqual([THEME_BAR_COLORS.light, THEME_BAR_COLORS.dark]);
  });
});

describe('theme files stay in step', () => {
  const css = readFileSync(resolve(webDir, 'src/styles.css'), 'utf8');
  const init = readFileSync(resolve(webDir, 'public/theme-init.js'), 'utf8');
  const html = readFileSync(resolve(webDir, 'index.html'), 'utf8');

  it('theme-init.js uses the same key and colours, and is loaded from <head>', () => {
    expect(init).toContain(`'${THEME_STORAGE_KEY}'`);
    expect(init).toContain(THEME_BAR_COLORS.dark);
    expect(init).toContain(THEME_BAR_COLORS.light);
    const head = html.slice(0, html.indexOf('</head>'));
    expect(head).toContain('<script src="/theme-init.js"></script>');
    expect(head).toContain(`content="${THEME_BAR_COLORS.light}"`);
    expect(head).toContain(`content="${THEME_BAR_COLORS.dark}"`);
  });

  it('every system dark rule can be turned off by 淺色 and has a 深色 copy', () => {
    const blocks: string[] = [];
    const re = /@media \(prefers-color-scheme: dark\) \{/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(css))) {
      let depth = 0;
      let end = m.index;
      for (let i = css.indexOf('{', m.index); i < css.length; i++) {
        if (css[i] === '{') depth++;
        else if (css[i] === '}' && --depth === 0) {
          end = i + 1;
          break;
        }
      }
      blocks.push(css.slice(m.index, end));
    }
    expect(blocks.length).toBeGreaterThan(0);
    for (const block of blocks) {
      const inner = block.slice(block.indexOf('{') + 1, block.lastIndexOf('}'));
      const selectors = inner
        .replace(/\{[^{}]*\}/g, '\n')
        .split(/[,\n]/)
        .map((x) => x.trim())
        .filter(Boolean);
      for (const sel of selectors) {
        expect(sel, 'dark rule must skip data-theme="light"').toContain(':not([data-theme="light"])');
        const forced = sel
          .replace(':not([data-theme="light"])', '')
          .replace(/^:root/, ':root[data-theme="dark"]')
          .replace(/^html/, 'html[data-theme="dark"]');
        expect(css.replace(/\s+/g, ' '), `missing 深色 copy of ${sel}`).toContain(forced);
      }
    }
  });
});
