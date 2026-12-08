/**
 * v2.50.0: 記帳自動分類規則比對與建議引擎（純函式、100% 離線、確定性、無 RegExp）。
 */
import type { CashFlowLog, CategoryRule, CategoryRuleField } from './types';

export const CATEGORY_RULES_MAX = 100;
export const CATEGORY_RULE_KEYWORD_MAX = 40;
export const CATEGORY_RULE_RENAME_MAX = 40;
export const CATEGORY_RULE_FIELDS: readonly CategoryRuleField[] = ['any', 'itemName', 'note'] as const;

export interface RuleMatchInput {
  itemName: string;
  note?: string;
  storeName?: string;
  type?: string;
}

export interface RuleMatchResult {
  rule: CategoryRule;
  type: string;
  category: string;
  itemName: string;
}

export interface SuggestedRuleCandidate {
  rule: CategoryRule;
  totalCount: number;
  matchedCount: number;
  ratio: number;
}

/** NFKC（全形英數符號轉半形）→ 小寫 → 去除前後空白 */
export function normalizeForMatch(s: string): string {
  return String(s ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .trim();
}

export function isCategoryRuleValid(
  rule: Pick<CategoryRule, 'type' | 'category'>,
  categoriesByType: Record<string, string[]>
): boolean {
  const allowed = categoriesByType[rule.type];
  return Array.isArray(allowed) && allowed.includes(rule.category);
}

/**
 * 依規則順序（由上而下）回傳第一條命中的啟用規則。
 * - 純子字串比對（不使用 RegExp，避免 ReDoS）。
 * - 若 input.type 有值，只套用相同 type 的規則（避免把收入改成支出）。
 * - 若規則引用的分類已被刪除（不在 categoriesByType），自動略過。
 */
export function matchCategoryRule(
  rules: readonly CategoryRule[],
  input: RuleMatchInput,
  categoriesByType: Record<string, string[]>
): RuleMatchResult | null {
  if (!Array.isArray(rules) || rules.length === 0) return null;
  const normItem = normalizeForMatch(input.itemName);
  const normNote = normalizeForMatch(input.note || '');
  const normStore = normalizeForMatch(input.storeName || '');
  const requiredType = (input.type || '').trim();

  for (const rule of rules) {
    if (!rule || !rule.enabled) continue;
    if (requiredType && rule.type !== requiredType) continue;
    if (!isCategoryRuleValid(rule, categoriesByType)) continue;
    const kw = normalizeForMatch(rule.keyword);
    if (!kw) continue;

    let hit = false;
    if (rule.field === 'itemName') {
      hit = Boolean(normItem) && normItem.includes(kw);
    } else if (rule.field === 'note') {
      hit = Boolean(normNote) && normNote.includes(kw);
    } else {
      hit =
        (Boolean(normItem) && normItem.includes(kw)) ||
        (Boolean(normNote) && normNote.includes(kw)) ||
        (Boolean(normStore) && normStore.includes(kw));
    }
    if (!hit) continue;

    const renameTo = rule.renameTo?.trim();
    return {
      rule,
      type: rule.type,
      category: rule.category,
      itemName: renameTo || input.itemName,
    };
  }
  return null;
}

/**
 * 從歷史流水帳找出高一致性的品名 → 分類建議規則（預設出現 ≥ 3 次且 ≥ 80% 歸同一分類）。
 * 回傳含統計資訊的候選清單供 UI 呈現（例如「過去 12 次中 11 次」）。
 */
export function suggestRuleCandidatesFromLogs(
  logs: readonly CashFlowLog[],
  existing: readonly CategoryRule[],
  opts?: {
    minCount?: number;
    minRatio?: number;
    limit?: number;
    categoriesByType?: Record<string, string[]>;
  }
): SuggestedRuleCandidate[] {
  const minCount = opts?.minCount ?? 3;
  const minRatio = opts?.minRatio ?? 0.8;
  const limit = opts?.limit ?? 20;
  const existingKeywords = new Set(
    (existing || []).map((r) => normalizeForMatch(r.keyword)).filter(Boolean)
  );

  interface GroupStat {
    labels: Map<string, number>;
    pairs: Map<string, { type: string; category: string; count: number }>;
    total: number;
  }

  const groups = new Map<string, GroupStat>();
  for (const log of logs) {
    if (!log || log.deletedAt) continue;
    const rawName = String(log.itemName || '').trim();
    const normName = normalizeForMatch(rawName);
    if (!normName || normName.length > CATEGORY_RULE_KEYWORD_MAX) continue;
    // 品名與分類相同多半是「留空則同分類」產生的預設值，不適合當關鍵字規則
    if (normName === normalizeForMatch(log.category)) continue;
    if (existingKeywords.has(normName)) continue;

    let g = groups.get(normName);
    if (!g) {
      g = { labels: new Map(), pairs: new Map(), total: 0 };
      groups.set(normName, g);
    }
    g.total += 1;
    g.labels.set(rawName, (g.labels.get(rawName) || 0) + 1);
    const pairKey = `${log.type}\0${log.category}`;
    const pair = g.pairs.get(pairKey);
    if (pair) {
      pair.count += 1;
    } else {
      g.pairs.set(pairKey, { type: log.type, category: log.category, count: 1 });
    }
  }

  const candidates: SuggestedRuleCandidate[] = [];
  for (const [, g] of groups) {
    if (g.total < minCount) continue;
    let best: { type: string; category: string; count: number } | null = null;
    for (const pair of g.pairs.values()) {
      if (!best || pair.count > best.count) best = pair;
    }
    if (!best) continue;
    const ratio = best.count / g.total;
    if (ratio < minRatio) continue;
    if (opts?.categoriesByType && !isCategoryRuleValid(best, opts.categoriesByType)) continue;

    let bestLabel = '';
    let bestLabelCount = -1;
    for (const [label, cnt] of g.labels) {
      if (cnt > bestLabelCount) {
        bestLabel = label;
        bestLabelCount = cnt;
      }
    }
    const keyword = bestLabel.trim().slice(0, CATEGORY_RULE_KEYWORD_MAX);
    if (!keyword) continue;

    candidates.push({
      rule: {
        id:
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `rule-sug-${candidates.length + 1}`,
        keyword,
        field: 'any',
        type: best.type,
        category: best.category,
        enabled: true,
      },
      totalCount: g.total,
      matchedCount: best.count,
      ratio,
    });
  }

  candidates.sort((a, b) => {
    if (b.totalCount !== a.totalCount) return b.totalCount - a.totalCount;
    if (b.ratio !== a.ratio) return b.ratio - a.ratio;
    return a.rule.keyword.localeCompare(b.rule.keyword, 'zh-Hant');
  });

  return candidates.slice(0, limit);
}

/** 依 SDD §4.4 介面直接回傳建議規則陣列 */
export function suggestRulesFromLogs(
  logs: readonly CashFlowLog[],
  existing: readonly CategoryRule[],
  opts?: { minCount?: number; limit?: number; categoriesByType?: Record<string, string[]> }
): CategoryRule[] {
  return suggestRuleCandidatesFromLogs(logs, existing, opts).map((c) => c.rule);
}
