/**
 * v2.4.0: 預算池 —— 哪些支出類型要從「每月預算」扣。
 *
 * 日常花費一定在池子裡；訂閱扣款、固定支出可以勾選加入；大額攤提可選「不計入／依每月提撥額／依實際支出」。
 * 投資流出是儲蓄，不能放進預算池。沒有設定時（舊資料）只有日常花費，數字與 v2.3 以前相同。
 */
import { DEFAULT_LEDGER_ID } from './constants';
import type { BudgetScope, BudgetSinkingMode, Ledger, PeriodMetrics } from './types';

export const BUDGET_SINKING_MODES: readonly BudgetSinkingMode[] = ['off', 'reserve', 'actual'];

export const DEFAULT_BUDGET_SCOPE: BudgetScope = { subscription: false, fixedExpense: false, sinking: 'off' };

/** 接受物件或 JSON 字串；缺少或無效的欄位回到預設值 */
export function normalizeBudgetScope(raw: unknown): BudgetScope {
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw);
    } catch {
      obj = null;
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ...DEFAULT_BUDGET_SCOPE };
  const o = obj as Record<string, unknown>;
  const sinking = BUDGET_SINKING_MODES.includes(o.sinking as BudgetSinkingMode)
    ? (o.sinking as BudgetSinkingMode)
    : DEFAULT_BUDGET_SCOPE.sinking;
  return { subscription: o.subscription === true, fixedExpense: o.fixedExpense === true, sinking };
}

/**
 * v2.54.0: 帳本自己的計入範圍。null／undefined／空字串／'null'＝沿用主帳本，其餘一律正規化成 BudgetScope。
 * 非主帳本沒有攤提，'reserve' 不會扣到任何金額，所以收斂成 'off'。
 */
export function normalizeLedgerBudgetScope(raw: unknown): BudgetScope | null {
  if (raw === null || raw === undefined || raw === '' || raw === 'null') return null;
  const scope = normalizeBudgetScope(raw);
  return scope.sinking === 'reserve' ? { ...scope, sinking: 'off' } : scope;
}

/** v2.54.0: 某個帳本實際使用的計入範圍：主帳本用 settings.budgetScope，其他帳本有自己的設定就用自己的，否則沿用主帳本 */
export function resolveLedgerBudgetScope(
  ledger: Pick<Ledger, 'id' | 'budgetScope'> | null | undefined,
  mainScope: BudgetScope | null | undefined
): BudgetScope {
  if (!ledger || ledger.id === DEFAULT_LEDGER_ID) return normalizeBudgetScope(mainScope);
  const own = normalizeLedgerBudgetScope(ledger.budgetScope);
  return own ?? normalizeBudgetScope(mainScope);
}

/** v2.54.0: 「日常＋訂閱＋固定」這類簡短描述；null＝沿用主帳本 */
export function describeBudgetScope(raw: unknown): string {
  if (raw === null || raw === undefined || raw === '') return '沿用主帳本';
  const s = normalizeBudgetScope(raw);
  const parts = ['日常'];
  if (s.subscription) parts.push('訂閱');
  if (s.fixedExpense) parts.push('固定');
  if (s.sinking === 'reserve') parts.push('攤提');
  if (s.sinking === 'actual') parts.push('大額');
  return parts.join('＋');
}

export function isDefaultBudgetScope(scope: BudgetScope | null | undefined): boolean {
  const s = normalizeBudgetScope(scope);
  return !s.subscription && !s.fixedExpense && s.sinking === 'off';
}

export interface BudgetUsagePart {
  key: 'daily' | 'subscription' | 'fixedExpense' | 'sinking' | 'sinkingUncovered';
  label: string;
  amount: number;
}

export interface BudgetUsage {
  /** 從預算扣掉的合計 */
  spent: number;
  /** 預算池裡每一類的金額（日常花費一定在第一個） */
  parts: BudgetUsagePart[];
}

/**
 * 某個月從預算扣掉多少。`monthly` 是 aggregatePeriodMetrics 的結果（sinkingReserve 已依該月期間計算）。
 */
export function computeBudgetUsage(monthly: PeriodMetrics, scopeRaw: BudgetScope | null | undefined): BudgetUsage {
  const scope = normalizeBudgetScope(scopeRaw);
  const parts: BudgetUsagePart[] = [{ key: 'daily', label: '日常', amount: Math.round(monthly.dailyExpense) }];
  if (scope.subscription) parts.push({ key: 'subscription', label: '訂閱', amount: Math.round(monthly.subscription) });
  if (scope.fixedExpense) parts.push({ key: 'fixedExpense', label: '固定', amount: Math.round(monthly.fixedExpense) });
  if (scope.sinking === 'reserve') {
    parts.push({ key: 'sinking', label: '攤提', amount: Math.round(monthly.sinkingReserve) });
    // v2.5.0: a 大額 entry that belongs to no 攤提 has no reserve to smooth it, so it counts when it happens
    const uncovered = Math.round(monthly.taxLargeUncovered || 0);
    if (uncovered > 0) parts.push({ key: 'sinkingUncovered', label: '大額', amount: uncovered });
  }
  if (scope.sinking === 'actual') parts.push({ key: 'sinking', label: '大額', amount: Math.round(monthly.taxLargeActual) });
  return { spent: parts.reduce((s, p) => s + p.amount, 0), parts };
}

/** 「已花 25,910 ＝ 日常 12,520 ＋ 訂閱 890 ＋ 攤提 12,500」的組成文字；只有日常一類時回傳空字串 */
export function describeBudgetUsage(usage: BudgetUsage, fmt: (n: number) => string): string {
  if (usage.parts.length <= 1) return '';
  return usage.parts.map((p) => `${p.label} ${fmt(p.amount)}`).join(' ＋ ');
}

/**
 * 依目前的固定收支與攤提設定，估計預算池裡「日常以外」每月大約會扣多少，供設定畫面提示調整預算。
 * `subscriptionMonthly`、`fixedMonthly` 是啟用中固定收支換算成每月的台幣金額；`sinkingMonthly` 是本月的攤提提撥。
 * 「依實際支出」沒辦法事先估計，不計入。
 */
export function estimateScopedMonthlyLoad(
  scopeRaw: BudgetScope | null | undefined,
  amounts: { subscriptionMonthly: number; fixedMonthly: number; sinkingMonthly: number }
): number {
  const scope = normalizeBudgetScope(scopeRaw);
  let total = 0;
  if (scope.subscription) total += amounts.subscriptionMonthly;
  if (scope.fixedExpense) total += amounts.fixedMonthly;
  if (scope.sinking === 'reserve') total += amounts.sinkingMonthly;
  return Math.round(total);
}
