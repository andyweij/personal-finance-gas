// v2.71.0 (Pkg R1)：找功能的目錄與本機搜尋（docs/SDD_feature_finder.md §3.5）
import { describe, expect, it } from 'vitest';
import { FEATURE_ACTIONS, FEATURE_ENTRIES, type FeatureEntry } from '../web/src/ui/featureEntries';
import {
  FINDER_RESULT_LIMIT,
  buildFinderCatalog,
  groupFinderItems,
  searchFeatures,
  type FinderItem,
} from '../web/src/ui/featureFinder';

const catalog = buildFinderCatalog();
const top = (q: string) => searchFeatures(catalog, q)[0]?.item.id;
const ids = (q: string) => searchFeatures(catalog, q).map((h) => h.item.id);

const item = (over: Partial<FinderItem> & { id: string }): FinderItem => ({
  label: over.id,
  area: 'tools',
  summary: '一個測試用的功能說明',
  keywords: ['測試'],
  kind: 'entry',
  needsAi: false,
  ...over,
});

describe('buildFinderCatalog', () => {
  it('includes every visible entry and every action, in catalog order, without hidden ones', () => {
    const visible = (FEATURE_ENTRIES as readonly FeatureEntry[]).filter((e) => !e.hiddenInFinder);
    expect(catalog.map((i) => i.id)).toEqual([...visible.map((e) => e.id), ...FEATURE_ACTIONS.map((a) => a.id)]);
    for (const hidden of ['month_close_home', 'more_page', 'asset_sections', 'feature_finder']) {
      expect(catalog.some((i) => i.id === hidden), hidden).toBe(false);
    }
    expect(catalog.find((i) => i.id === 'ai_ask')).toMatchObject({ kind: 'action', needsAi: true });
  });

  it('groups by area in the fixed order, skipping empty areas', () => {
    const groups = groupFinderItems(catalog);
    expect(groups.map((g) => g.area)).toEqual(['record', 'review', 'assets', 'invest', 'plan', 'tools', 'system']);
    expect(groups.reduce((n, g) => n + g.items.length, 0)).toBe(catalog.length);
  });
});

describe('searchFeatures', () => {
  it('finds features by the words people type', () => {
    // 「訂閱雷達」名稱以「訂閱」開頭（80）排在關鍵字完全相同的「固定收支與訂閱」（70）前面
    expect(ids('訂閱').slice(0, 2)).toEqual(['subscription_radar', 'recurring']);
    expect(top('美金')).toBe('fx');
    expect(top('AA')).toBe('splits');
    expect(top('aa')).toBe('splits');
    expect(top('發票')).toBe('einvoice_import');
    expect(top('保險')).toBe('insurance');
    expect(top('Memo')).toBe('memo');
  });

  it('a sentence that contains a keyword or a name still finds it', () => {
    expect(top('怎麼記訂閱')).toBe('recurring');
    expect(top('計算機在哪')).toBe('calculator');
  });

  it('ranks exact name > name prefix > exact keyword > name contains > keyword > summary', () => {
    const cat = [
      item({ id: 'summary', summary: '可以整理行李清單喔' }),
      item({ id: 'kwpart', keywords: ['行李清單'] }),
      item({ id: 'contains', label: '我的行李' }),
      item({ id: 'kwexact', keywords: ['行李'] }),
      item({ id: 'prefix', label: '行李箱' }),
      item({ id: 'exact', label: '行李' }),
    ];
    expect(searchFeatures(cat, '行李').map((h) => [h.item.id, h.score])).toEqual([
      ['exact', 100],
      ['prefix', 80],
      ['kwexact', 70],
      ['contains', 60],
      ['kwpart', 45],
      ['summary', 25],
    ]);
  });

  it('needs every word (AND) and adds the scores', () => {
    const cat = [item({ id: 'a', label: '信用卡帳單', keywords: ['分期'] }), item({ id: 'b', label: '信用卡回饋' })];
    expect(searchFeatures(cat, '信用卡 分期').map((h) => h.item.id)).toEqual(['a']);
    expect(searchFeatures(cat, '信用卡 分期')[0].score).toBe(80 + 70);
  });

  it('does not match a one-character keyword inside a longer query', () => {
    const cat = [item({ id: 'x', label: '某功能', keywords: ['卡', '測試'] })];
    expect(searchFeatures(cat, '信用卡回饋')).toEqual([]);
    expect(searchFeatures(cat, '卡').map((h) => h.item.id)).toEqual(['x']);
  });

  it('ties keep catalog order; at most 12 results; empty query gives nothing', () => {
    const cat = Array.from({ length: 20 }, (_, i) => item({ id: `t${i}`, keywords: ['共同'] }));
    const hits = searchFeatures(cat, '共同');
    expect(hits).toHaveLength(FINDER_RESULT_LIMIT);
    expect(hits.map((h) => h.item.id)).toEqual(cat.slice(0, FINDER_RESULT_LIMIT).map((c) => c.id));
    expect(searchFeatures(cat, '   ')).toEqual([]);
    expect(ids('完全不相關的字串xyz')).toEqual([]);
  });

  it('matches English letters from the start of a word, Chinese anywhere', () => {
    // 回報：輸入「as」列出了「帳號、安全…」，因為關鍵字 Passkey 中間有 as
    expect(ids('as')).not.toContain('settings');
    expect(ids('pass')).toContain('settings');
    expect(ids('pin')).toContain('settings');
    const cat = [item({ id: 'x', label: '某功能', keywords: ['MCP 權杖', 'myETF'] })];
    expect(searchFeatures(cat, 'cp')).toEqual([]);
    expect(searchFeatures(cat, '權杖').map((h) => h.item.id)).toEqual(['x']);
    expect(searchFeatures(cat, 'mcp').map((h) => h.item.id)).toEqual(['x']);
    expect(searchFeatures(cat, 'etf')).toEqual([]);
  });

  it('matches full-width and half-width letters alike', () => {
    expect(top('ＥＴＦ')).toBe('stocks');
  });
});
