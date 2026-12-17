/**
 * v2.2.1：功能入口清單（web/src/ui/featureEntries.ts）對照 web/index.html，
 * 確保每個功能在經典版與簡潔版都找得到入口，新增功能時不會只做一邊。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  FEATURE_ACTIONS,
  FEATURE_AREA_ORDER,
  FEATURE_AREA_TITLES,
  FEATURE_ENTRIES,
  FINDER_KEYWORDS_MAX,
  FINDER_KEYWORDS_MIN,
  FINDER_KEYWORD_MAX_LEN,
  FINDER_SUMMARY_MAX,
  FINDER_SUMMARY_MIN,
  MORE_GROUP_ORDER,
  MORE_LAYOUT,
  getMoreEntries,
  getMoreGroups,
  type FeatureAction,
  type FeatureEntry,
  type FinderInfo,
} from '../web/src/ui/featureEntries';
import { CLASSIC_TABS, SIMPLE_NAV_TABS, SIMPLE_PRIMARY_TABS } from '../web/src/ui/uiVariant';

const html = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../web/index.html'), 'utf8');
const entries = FEATURE_ENTRIES as readonly FeatureEntry[];

/** The HTML of `<section id="tab-…">`, or null when the tab section does not exist */
function tabSection(tab: string): string | null {
  const open = html.search(new RegExp(`<section[^>]*\\bid="tab-${tab}"`));
  if (open < 0) return null;
  const close = html.indexOf('</section>', open);
  return html.slice(open, close);
}

function hasId(fragment: string, id: string): boolean {
  return new RegExp(`\\bid="${id}"`).test(fragment);
}

describe('功能入口清單', () => {
  it('id 不重複，每筆都有名稱', () => {
    const ids = entries.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const e of entries) expect(e.label.trim()).not.toBe('');
  });

  it.each(entries.map((e) => [e.id, e] as const))('經典版入口存在：%s', (_id, e) => {
    if (e.classic.tab) {
      expect(CLASSIC_TABS).toContain(e.classic.tab);
      const section = tabSection(e.classic.tab);
      expect(section, `tab-${e.classic.tab} 不存在`).not.toBeNull();
      expect(hasId(section!, e.classic.elementId), `#${e.classic.elementId} 不在 tab-${e.classic.tab}`).toBe(true);
    } else {
      expect(hasId(html, e.classic.elementId), `#${e.classic.elementId} 不存在`).toBe(true);
    }
  });

  it.each(entries.map((e) => [e.id, e] as const))('簡潔版入口存在：%s', (_id, e) => {
    const s = e.simple;
    switch (s.kind) {
      case 'nav':
        expect(SIMPLE_NAV_TABS).toContain(s.tab);
        expect(SIMPLE_PRIMARY_TABS).toContain(s.tab);
        expect(html).toContain(`data-simple-tab="${s.tab}"`);
        expect(tabSection(s.tab)).not.toBeNull();
        break;
      case 'quickadd':
        expect(hasId(html, 'simpleAddBtn')).toBe(true);
        expect(hasId(html, 'quickAddBody')).toBe(true);
        break;
      case 'element': {
        const section = tabSection(s.tab);
        expect(section, `tab-${s.tab} 不存在`).not.toBeNull();
        expect(hasId(section!, s.elementId), `#${s.elementId} 不在 tab-${s.tab}`).toBe(true);
        break;
      }
      case 'more': {
        expect(hasId(tabSection('more') || '', 'moreEntries')).toBe(true);
        expect(s.icon).toMatch(/^<(path|circle|rect)/);
        if (s.outcome.kind === 'tab') {
          const section = tabSection(s.outcome.tab);
          expect(section, `tab-${s.outcome.tab} 不存在`).not.toBeNull();
          if (s.outcome.elementId) expect(hasId(section!, s.outcome.elementId)).toBe(true);
        }
        break;
      }
    }
  });

  it('兩個版本的底部導覽分頁都在清單裡', () => {
    const classicTabs = new Set(entries.map((e) => e.classic.tab).filter(Boolean));
    for (const tab of CLASSIC_TABS) expect(classicTabs.has(tab), `經典版分頁 ${tab} 沒有任何功能`).toBe(true);
    const simpleNav = new Set(entries.map((e) => (e.simple.kind === 'nav' ? e.simple.tab : null)).filter(Boolean));
    for (const tab of SIMPLE_NAV_TABS) {
      expect(simpleNav.has(tab), `簡潔版導覽 ${tab} 沒有對應功能`).toBe(true);
    }
  });

  it('簡潔版的「更多」頁有入口（右上角按鈕）', () => {
    expect(hasId(html, 'simpleMoreBtn')).toBe(true);
  });

  it('簡潔版的次要分頁（總覽、持股、工具）都有入口', () => {
    const reachable = new Set<string>();
    for (const e of entries) {
      if (e.simple.kind === 'nav') reachable.add(e.simple.tab);
      if (e.simple.kind === 'element') reachable.add(e.classic.tab || '');
      if (e.simple.kind === 'more' && e.simple.outcome.kind === 'tab') reachable.add(e.simple.outcome.tab);
    }
    for (const tab of ['overview', 'stocks', 'tools']) expect(reachable.has(tab), `${tab} 在簡潔版沒有入口`).toBe(true);
  });

  it('v2.62.0「更多」依頻率分 4 組，MORE_LAYOUT 與每筆入口的 group 一致、不漏不重複', () => {
    expect(MORE_GROUP_ORDER).toEqual(['frequent', 'monthly', 'account', 'low_freq']);
    const laid = MORE_GROUP_ORDER.flatMap((g) => MORE_LAYOUT[g].map((id) => [id, g] as const));
    const ids = laid.map(([id]) => id);
    expect(new Set(ids).size).toBe(ids.length);
    const more = getMoreEntries();
    expect(new Set(ids)).toEqual(new Set(more.map((e) => e.id)));
    for (const [id, g] of laid) expect(more.find((e) => e.id === id)?.simple.group, id).toBe(g);
    expect(getMoreGroups().map((x) => x.entries.length)).toEqual([5, 5, 5, 7]);
  });

  it('v2.62.0 訂閱雷達不再另佔「更多」一列，簡潔版入口是固定收支頁上的卡片', () => {
    const radar = entries.find((e) => e.id === 'subscription_radar')!;
    expect(radar.simple).toEqual({ kind: 'element', tab: 'tools', elementId: 'subscriptionRadarCard' });
  });

  // v2.71.0 (Pkg R1)：找功能的資料（docs/SDD_feature_finder.md §3.1）
  const actions = FEATURE_ACTIONS as readonly FeatureAction[];
  const finderItems: Array<[string, string, FinderInfo]> = [
    ...entries.map((e) => [e.id, e.label, e] as [string, string, FinderInfo]),
    ...actions.map((a) => [a.id, a.label, a] as [string, string, FinderInfo]),
  ];

  it.each(finderItems)('找功能的分類、簡介與關鍵字：%s', (_id, label, info) => {
    expect(FEATURE_AREA_ORDER).toContain(info.area);
    if (info.hiddenInFinder) return;
    const summary = info.summary.trim();
    expect(summary.length, `簡介「${summary}」`).toBeGreaterThanOrEqual(FINDER_SUMMARY_MIN);
    expect(summary.length, `簡介「${summary}」`).toBeLessThanOrEqual(FINDER_SUMMARY_MAX);
    expect(info.keywords.length).toBeGreaterThanOrEqual(FINDER_KEYWORDS_MIN);
    expect(info.keywords.length).toBeLessThanOrEqual(FINDER_KEYWORDS_MAX);
    expect(new Set(info.keywords).size, '關鍵字重複').toBe(info.keywords.length);
    for (const k of info.keywords) {
      expect(k.trim(), '關鍵字前後有空白').toBe(k);
      expect(k.length).toBeGreaterThanOrEqual(1);
      expect(k.length, `關鍵字「${k}」太長`).toBeLessThanOrEqual(FINDER_KEYWORD_MAX_LEN);
      expect(k, '關鍵字和名稱相同，沒有幫助').not.toBe(label);
    }
  });

  it('找功能：動作型條目的 id 不和入口重複；每個分類至少 2 個功能', () => {
    const entryIds = new Set(entries.map((e) => e.id));
    for (const a of actions) expect(entryIds.has(a.id), a.id).toBe(false);
    expect(Object.keys(FEATURE_AREA_TITLES).sort()).toEqual([...FEATURE_AREA_ORDER].sort());
    for (const area of FEATURE_AREA_ORDER) {
      const n = finderItems.filter(([, , i]) => i.area === area && !i.hiddenInFinder).length;
      expect(n, `${area} 只有 ${n} 個功能`).toBeGreaterThanOrEqual(2);
    }
  });

  it('找功能：finderVia 指向存在、而且不會再轉一次的條目', () => {
    for (const e of entries) {
      if (!e.finderVia) continue;
      const via = entries.find((x) => x.id === e.finderVia);
      expect(via, `${e.id} → ${e.finderVia}`).toBeDefined();
      expect(via!.finderVia).toBeUndefined();
    }
  });

  it('找功能：help 都是使用說明裡真的有的段落', () => {
    const helpSrc = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../web/src/ui/helpGuideUi.ts'), 'utf8');
    const sections = new Set([...helpSrc.matchAll(/^\s{4}id: '([a-z_]+)',$/gm)].map((m) => m[1]));
    expect(sections.size).toBeGreaterThan(10);
    for (const [id, , info] of finderItems) if (info.help) expect(sections.has(info.help), `${id} → ${info.help}`).toBe(true);
  });

  it('v2.71.0 找功能兩個版本都有入口：經典版頂列、簡潔版「更多」頁頂端', () => {
    const finder = entries.find((e) => e.id === 'feature_finder')!;
    expect(finder.classic).toEqual({ elementId: 'featureFinderBtn' });
    expect(finder.simple).toEqual({ kind: 'element', tab: 'more', elementId: 'moreFeatureSearch' });
  });
});
