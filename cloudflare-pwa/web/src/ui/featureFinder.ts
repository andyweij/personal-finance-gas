/**
 * v2.71.0 (Pkg R1)：找功能的目錄與本機搜尋（純函式，不碰畫面；tests/feature-finder.test.ts 直接測）。
 * 規格：docs/SDD_feature_finder.md §3.5
 */
import { normalizeForMatch } from '../../../shared/categoryRules';
import {
  FEATURE_ACTIONS,
  FEATURE_AREA_ORDER,
  FEATURE_ENTRIES,
  type FeatureAction,
  type FeatureArea,
  type FeatureEntry,
} from './featureEntries';
import type { HelpSectionId } from './helpSections';

export interface FinderItem {
  id: string;
  label: string;
  area: FeatureArea;
  summary: string;
  keywords: readonly string[];
  help?: HelpSectionId;
  kind: 'entry' | 'action';
  needsAi: boolean;
}

export const FINDER_RESULT_LIMIT = 12;
const MIN_SCORE = 25;
/** 「查詢包含關鍵字」只用在至少這麼長的關鍵字，避免「卡」這種單字到處命中 */
const MIN_REVERSE_KEYWORD_LEN = 2;

/** 依目錄順序列出所有會出現在找功能的條目 */
export function buildFinderCatalog(): FinderItem[] {
  const items: FinderItem[] = [];
  for (const e of FEATURE_ENTRIES as readonly FeatureEntry[]) {
    if (e.hiddenInFinder) continue;
    items.push({
      id: e.id,
      label: e.label,
      area: e.area,
      summary: e.summary,
      keywords: e.keywords,
      ...(e.help ? { help: e.help } : {}),
      kind: 'entry',
      needsAi: false,
    });
  }
  for (const a of FEATURE_ACTIONS as readonly FeatureAction[]) {
    if (a.hiddenInFinder) continue;
    items.push({
      id: a.id,
      label: a.label,
      area: a.area,
      summary: a.summary,
      keywords: a.keywords,
      ...(a.help ? { help: a.help } : {}),
      kind: 'action',
      needsAi: Boolean(a.needsAi),
    });
  }
  return items;
}

/** 依分類分組（只列有條目的分類，順序依 FEATURE_AREA_ORDER） */
export function groupFinderItems(items: readonly FinderItem[]): Array<{ area: FeatureArea; items: FinderItem[] }> {
  return FEATURE_AREA_ORDER.map((area) => ({ area, items: items.filter((i) => i.area === area) })).filter(
    (g) => g.items.length > 0
  );
}

const ASCII_TERM = /^[a-z0-9]+$/;
const ASCII_CHAR = /[a-z0-9]/;

/**
 * 包含比對。英數字的詞只從字首開始比（「as」不會命中「Passkey」，
 * 「pin」仍會命中「PIN」、「mcp」仍會命中「MCP 權杖」）；中文照樣任意位置。
 */
function containsTerm(hay: string, term: string): boolean {
  if (!ASCII_TERM.test(term)) return hay.includes(term);
  let from = hay.indexOf(term);
  while (from !== -1) {
    if (from === 0 || !ASCII_CHAR.test(hay[from - 1])) return true;
    from = hay.indexOf(term, from + 1);
  }
  return false;
}

/** 一個詞對一個條目的分數（0 表示沒命中） */
function scoreTerm(item: FinderItem, term: string): number {
  const label = normalizeForMatch(item.label);
  const keywords = item.keywords.map(normalizeForMatch);
  let best = 0;
  const take = (n: number) => {
    if (n > best) best = n;
  };
  if (label === term) take(100);
  else if (label.startsWith(term)) take(80);
  if (keywords.includes(term)) take(70);
  if (containsTerm(label, term)) take(60);
  if (keywords.some((k) => containsTerm(k, term) || (k.length >= MIN_REVERSE_KEYWORD_LEN && term.includes(k)))) take(45);
  if (label.length >= MIN_REVERSE_KEYWORD_LEN && term.includes(label)) take(45);
  if (containsTerm(normalizeForMatch(item.summary), term)) take(25);
  return best;
}

/**
 * 本機搜尋：查詢用空白拆成多個詞，每個詞都要命中（AND），分數相加。
 * 依分數由高到低、同分依目錄順序，最多 FINDER_RESULT_LIMIT 筆；分數低於 25 不列。
 */
export function searchFeatures(
  catalog: readonly FinderItem[],
  query: string
): Array<{ item: FinderItem; score: number }> {
  const terms = normalizeForMatch(query).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];
  const scored: Array<{ item: FinderItem; score: number; order: number }> = [];
  catalog.forEach((item, order) => {
    let total = 0;
    for (const term of terms) {
      const s = scoreTerm(item, term);
      if (s === 0) return;
      total += s;
    }
    if (total >= MIN_SCORE) scored.push({ item, score: total, order });
  });
  scored.sort((a, b) => b.score - a.score || a.order - b.order);
  return scored.slice(0, FINDER_RESULT_LIMIT).map(({ item, score }) => ({ item, score }));
}
