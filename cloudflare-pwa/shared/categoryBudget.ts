/**
 * v2.39.0: 分類子預算（信封預算）。
 *
 * 針對容易超支的分類設定選填月度軟上限（TWD 正整數）。
 * 計入口徑與總預算卡（aggregatePeriodMetrics）一致：
 * - 計入消費性支出（日常花費、固定支出、訂閱扣款、未對應攤提的大額支出）
 * - 排除投資流出、收入、帳戶互轉與已由大額準備金（sinkingItems）涵蓋的「稅金與大額」
 */
import { isCashFlowConsumption, resolveSinkingItemForLog } from './calculations';
import { CASHFLOW_TYPES } from './constants';
import type { CashFlowLog, CategoryBudgetsMap, SinkingFundItem } from './types';

export const MAX_CATEGORY_BUDGETS = 30;
export const MAX_CATEGORY_BUDGET_KEY_LEN = 30;
export const MAX_CATEGORY_BUDGET_AMOUNT = 10_000_000;
export const MAX_CATEGORY_BUDGET_JSON_BYTES = 16_384;

export type CategoryBudgetLevel = 'ok' | 'warn' | 'over';

export interface CategoryBudgetStatus {
  category: string;
  limitTwd: number;
  spentTwd: number;
  remainingTwd: number;
  usagePct: number;
  level: CategoryBudgetLevel;
}

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

function parseRawMap(raw: unknown): Record<string, unknown> | null {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }
  return null;
}

/** 讀取／反序列化用：寬容忽略無效項目，保證回傳合法結構 */
export function normalizeCategoryBudgets(raw: unknown): CategoryBudgetsMap {
  const obj = parseRawMap(raw);
  if (!obj) return {};
  const out: CategoryBudgetsMap = {};
  let count = 0;
  for (const [rawKey, rawVal] of Object.entries(obj)) {
    const key = String(rawKey || '').trim().slice(0, MAX_CATEGORY_BUDGET_KEY_LEN);
    if (!key) continue;
    const num = Math.round(Number(rawVal));
    if (!Number.isFinite(num) || num <= 0 || num > MAX_CATEGORY_BUDGET_AMOUNT) continue;
    if (!(key in out)) {
      if (count >= MAX_CATEGORY_BUDGETS) break;
      count++;
    }
    out[key] = num;
  }
  return out;
}

/** 伺服器與儲存前嚴格驗證：超出上限或格式不合法直接拋錯 */
export function validateCategoryBudgetsInput(raw: unknown): CategoryBudgetsMap {
  if (raw === undefined || raw === null || raw === '') return {};
  const obj = parseRawMap(raw);
  if (!obj) throw new Error('分類子預算格式不正確。');
  const entries = Object.entries(obj);
  if (entries.length > MAX_CATEGORY_BUDGETS) {
    throw new Error(`分類子預算最多可設定 ${MAX_CATEGORY_BUDGETS} 個分類。`);
  }
  const out: CategoryBudgetsMap = {};
  for (const [rawKey, rawVal] of entries) {
    const key = String(rawKey || '').trim();
    if (!key || key.length > MAX_CATEGORY_BUDGET_KEY_LEN) {
      throw new Error(`分類名稱長度需為 1～${MAX_CATEGORY_BUDGET_KEY_LEN} 字。`);
    }
    const num = Number(rawVal);
    if (!Number.isFinite(num) || !Number.isInteger(num) || num < 1 || num > MAX_CATEGORY_BUDGET_AMOUNT) {
      throw new Error(`分類「${key}」的月預算上限需為 1～${MAX_CATEGORY_BUDGET_AMOUNT.toLocaleString('en-US')} 的整數。`);
    }
    out[key] = num;
  }
  if (utf8ByteLength(JSON.stringify(out)) > MAX_CATEGORY_BUDGET_JSON_BYTES) {
    throw new Error('分類子預算資料大小超過 16 KB 上限。');
  }
  return out;
}

export function isEmptyCategoryBudgets(map: CategoryBudgetsMap | null | undefined): boolean {
  return !map || Object.keys(map).length === 0;
}

/** 自訂分類改名時，同步搬移對應的子預算鍵（目標若已存在則保留較新的或覆蓋為原上限） */
export function renameCategoryInBudgets(
  budgets: CategoryBudgetsMap | null | undefined,
  oldName: string,
  newName: string
): CategoryBudgetsMap {
  const normalized = normalizeCategoryBudgets(budgets);
  const from = oldName.trim();
  const to = newName.trim().slice(0, MAX_CATEGORY_BUDGET_KEY_LEN);
  if (!from || !to || from === to || !(from in normalized)) return normalized;
  const next: CategoryBudgetsMap = { ...normalized };
  const limit = next[from];
  delete next[from];
  if (!(to in next)) next[to] = limit;
  return next;
}

/** 找出已設定子預算但目前不在可用分類清單中的孤兒分類 */
export function getMissingBudgetCategories(
  budgets: CategoryBudgetsMap | null | undefined,
  validCategories: ReadonlySet<string>
): string[] {
  const normalized = normalizeCategoryBudgets(budgets);
  return Object.keys(normalized).filter((cat) => !validCategories.has(cat));
}

/**
 * 計算當月各設定子預算之分類使用狀態。
 * 與 aggregatePeriodMetrics 保持相同口徑：
 * - 傳入 `sinkingItems` 時，已對應到任一攤提的「稅金與大額」不計入（由攤提平滑）；未對應的大額計入。
 * - 若有傳入 `validCategories`，不存在的分類略過不報錯（由設定畫面提示一鍵移除）。
 */
export function computeCategoryBudgetStatuses(
  monthLogs: CashFlowLog[],
  categoryBudgets: CategoryBudgetsMap | null | undefined,
  options?: {
    sinkingItems?: SinkingFundItem[];
    useSinkingCoverage?: boolean;
    validCategories?: ReadonlySet<string>;
  }
): CategoryBudgetStatus[] {
  const budgets = normalizeCategoryBudgets(categoryBudgets);
  const keys = Object.keys(budgets);
  if (!keys.length) return [];

  const validSet = options?.validCategories;
  const useSinking = Boolean(options?.useSinkingCoverage && options?.sinkingItems);
  const sinkingItems = options?.sinkingItems;
  const spentByCategory = new Map<string, number>();

  for (const log of monthLogs) {
    if (log.deletedAt) continue;
    if (!isCashFlowConsumption(log.type)) continue;
    if (log.type === CASHFLOW_TYPES.TAX_LARGE) {
      if (useSinking && sinkingItems && resolveSinkingItemForLog(log, sinkingItems)) {
        continue;
      }
      if (options?.useSinkingCoverage && !sinkingItems) {
        continue;
      }
    }
    const cat = String(log.category || '').trim();
    if (!cat || !(cat in budgets)) continue;
    if (validSet && !validSet.has(cat)) continue;
    spentByCategory.set(cat, (spentByCategory.get(cat) || 0) + Number(log.twdAmount || 0));
  }

  const statuses: CategoryBudgetStatus[] = [];
  for (const cat of keys) {
    if (validSet && !validSet.has(cat)) continue;
    const limitTwd = budgets[cat];
    const spentTwd = Math.round(spentByCategory.get(cat) || 0);
    const remainingTwd = limitTwd - spentTwd;
    const usagePct = limitTwd > 0 ? Math.round((spentTwd / limitTwd) * 1000) / 10 : 0;
    const level: CategoryBudgetLevel = usagePct >= 100 ? 'over' : usagePct >= 80 ? 'warn' : 'ok';
    statuses.push({ category: cat, limitTwd, spentTwd, remainingTwd, usagePct, level });
  }

  statuses.sort((a, b) => b.usagePct - a.usagePct || b.spentTwd - a.spentTwd || a.category.localeCompare(b.category, 'zh-Hant'));
  return statuses;
}
