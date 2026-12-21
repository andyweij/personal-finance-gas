import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { applyTheme } from '../web/src/ui/themeLogic';
import { THEME_PACK_BAR_COLORS, THEME_PACK_IDS, THEME_PACK_KEY, applyThemePack, readThemePack } from '../web/src/ui/themePackLogic';

const init = readFileSync(new URL('../web/public/theme-init.js', import.meta.url), 'utf8');

function fixture(pack: string, mode: string) {
  const values: Record<string, string> = { [THEME_PACK_KEY]: pack, finance_theme: mode };
  const dataset: Record<string, string> = { pnlScheme: 'tw_stocks' };
  const metas = ['light', 'dark'].map((color) => ({
    color: '',
    getAttribute: () => `(prefers-color-scheme: ${color})`,
    setAttribute(_name: string, value: string) { this.color = value; },
  }));
  const localStorage = { getItem: (key: string) => values[key] ?? null };
  const document = {
    defaultView: { localStorage },
    documentElement: {
      dataset,
      setAttribute: (key: string, value: string) => {
        if (key === 'data-theme-pack') dataset.themePack = value;
        else if (key === 'data-theme') dataset.theme = value;
      },
    },
    querySelectorAll: () => metas,
  };
  return { localStorage, document, dataset, metas };
}

describe('personal theme packs', () => {
  it.each(THEME_PACK_IDS)('keeps first paint and runtime in sync for %s in all appearance modes', (pack) => {
    for (const mode of ['system', 'light', 'dark'] as const) {
      const boot = fixture(pack, mode);
      const runtime = fixture(pack, mode);
      runInNewContext(init, { localStorage: boot.localStorage, document: boot.document });
      applyThemePack(runtime.document as unknown as Document, pack);
      const colors = THEME_PACK_BAR_COLORS[pack];
      expect(boot.metas.map(({ color }) => color)).toEqual(mode === 'system' ? [colors.light, colors.dark] : [colors[mode], colors[mode]]);
      expect(boot.dataset).toEqual({ pnlScheme: 'tw_stocks', themePack: pack, ...(mode !== 'system' && { theme: mode }) });
      expect(runtime.dataset).toEqual(boot.dataset);
      expect(runtime.metas).toMatchObject(boot.metas.map(({ color }) => ({ color })));
      applyTheme(runtime.document as unknown as Document, mode, pack);
      expect(runtime.metas.map(({ color }) => color)).toEqual(boot.metas.map(({ color }) => color));
    }
  });

  it('uses classic for malformed or unavailable preferences', () => {
    const boot = fixture('__proto__', 'unknown');
    runInNewContext(init, { localStorage: boot.localStorage, document: boot.document });
    vi.stubGlobal('localStorage', boot.localStorage);
    try {
      expect(boot.dataset.themePack).toBe('classic');
      expect(readThemePack()).toBe('classic');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

it('uses matching appearance tokens in all modes and leaves financial colors alone', () => {
  const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8');
  for (const pack of THEME_PACK_IDS.filter((id) => id !== 'classic')) {
    const selectors = [
      `:root[data-theme-pack="${pack}"]`,
      `:root:not([data-theme="light"])[data-theme-pack="${pack}"]`,
      `:root[data-theme="dark"][data-theme-pack="${pack}"]`,
    ];
    const tokens = selectors.map((selector) => {
      const start = css.indexOf(selector + ' {');
      expect(start).toBeGreaterThan(-1);
      const block = css.slice(start, css.indexOf('}', start));
      return [...block.matchAll(/(--[\w-]+):/g)].map((entry) => entry[1]).sort();
    });
    expect(tokens[0]).toEqual(tokens[1]);
    expect(tokens[0]).toEqual(tokens[2]);
    expect(tokens[0].some((token) => /^--(pos|neg|stock|danger)(-|$)/.test(token))).toBe(false);
  }
});
