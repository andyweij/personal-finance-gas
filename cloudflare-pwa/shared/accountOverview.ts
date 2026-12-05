/**
 * v2.35.0 (Pkg B): 現金與活存帳戶詳細頁的純函式。
 * 餘額一律沿用 computeSavingsAccountSummary（連動活存）與 computeAssetEffectiveTwdValue（定存現金），不另寫一套；
 * 外幣帳戶以原幣計算，台幣只用於合計。
 */
import { buildUpcomingObligations, projectAccountLiquidity, type UpcomingObligation } from './cashflowForecast';
import {
  computeAssetEffectiveTwdValue,
  computeSavingsAccountSummary,
  getEffectiveLedgerId,
  isAfterSavingsAnchor,
  isCashFlowIncome,
} from './calculations';
import { listCashAccounts } from './cashAccounts';
import { getCurrencyDecimals, resolveFxRate } from './currency';

export { listCashAccounts, summarizeCashAccounts } from './cashAccounts';
import { roundTo } from './format';
import type { AssetItem, CashFlowLog, FinanceSnapshot, SavingsAdjustment } from './types';

export interface AccountOverviewRow {
  account: AssetItem;
  /** 連動活存 / 定存現金等 */
  kind: 'linked_savings' | 'cash_like';
  balanceNative: number;
  balanceTwd: number;
  /** 本月存入（僅連動活存） */
  monthInNative: number | null;
  /** 本月支出與轉出（僅連動活存，正數） */
  monthOutNative: number | null;
  /** 最後一筆連動流水帳或調整的日期（僅連動活存） */
  lastActivityDate: string | null;
  /** 未來 30 天預計最低餘額（僅連動活存） */
  lowestIn30DaysNative: number | null;
  lowestDate: string | null;
  shortfallNative: number;
}

export interface AccountOverview {
  totalTwd: number;
  byCurrency: Array<{ currency: string; totalNative: number; totalTwd: number }>;
  rows: AccountOverviewRow[];
}

export type AccountActivity =
  | { kind: 'cashflow'; date: string; log: CashFlowLog; signedNative: number }
  | { kind: 'adjustment'; date: string; adjustment: SavingsAdjustment; signedNative: number; isTransfer: boolean };

export type AccountActivityRow = AccountActivity & {
  /** false = 基準生效日之前的紀錄：顯示但不影響目前餘額 */
  affectsBalance: boolean;
  /** 這筆之後的帳戶餘額（原幣）；不影響餘額的紀錄為 null */
  balanceAfterNative: number | null;
};

function isForeign(account: AssetItem): boolean {
  return String(account.currency || 'TWD').toUpperCase() !== 'TWD';
}

/** 與 computeSavingsAccountSummary 相同的口徑換算單筆紀錄的原幣金額。 */
function logSignedNative(account: AssetItem, log: CashFlowLog, rate: number): number {
  const sign = isCashFlowIncome(log.type) ? 1 : -1;
  if (!isForeign(account)) return sign * (Number(log.twdAmount) || 0);
  const native =
    log.currency === account.currency ? Number(log.amount) || 0 : (Number(log.twdAmount) || 0) / (rate || 1);
  return sign * native;
}

function adjustmentSignedNative(account: AssetItem, adj: SavingsAdjustment): number {
  return isForeign(account) ? Number(adj.amount) || 0 : Math.round(Number(adj.twdAmount) || 0);
}

function linkedActivities(snapshot: FinanceSnapshot, account: AssetItem): AccountActivity[] {
  const rate = resolveFxRate(account.currency, snapshot.settings);
  const items: AccountActivity[] = [];
  for (const log of snapshot.cashflowLogs) {
    if (log.deletedAt || log.linkedAccountId !== account.id) continue;
    items.push({ kind: 'cashflow', date: log.date, log, signedNative: logSignedNative(account, log, rate) });
  }
  for (const adj of snapshot.savingsAdjustments || []) {
    if (adj.deletedAt || adj.accountId !== account.id) continue;
    items.push({
      kind: 'adjustment', date: adj.date, adjustment: adj,
      signedNative: adjustmentSignedNative(account, adj), isTransfer: Boolean(adj.transferGroupId),
    });
  }
  return items;
}

function createdAtOf(a: AccountActivity): string {
  return a.kind === 'cashflow' ? a.log.createdAt : a.adjustment.createdAt;
}

/** 新到舊：日期、同日再依建立時間。 */
function newestFirst(a: AccountActivity, b: AccountActivity): number {
  if (a.date !== b.date) return a.date < b.date ? 1 : -1;
  const ca = createdAtOf(a);
  const cb = createdAtOf(b);
  return ca === cb ? 0 : ca < cb ? 1 : -1;
}

/**
 * 連動活存的往來紀錄（流水帳＋存入轉出調整），新到舊，含每筆之後的餘額。
 * 餘額從目前餘額往回推算，只有基準生效日之後的紀錄會影響餘額（與 isAfterSavingsAnchor 一致）。
 * `yearMonth` 為 null 時回傳全部。不是連動活存時回傳空陣列。
 */
export function listAccountActivity(
  snapshot: FinanceSnapshot, accountId: string, yearMonth: string | null
): AccountActivityRow[] {
  const account = snapshot.assetItems.find((a) => a.id === accountId && !a.deletedAt);
  if (!account || !account.isLinkedSavings) return [];
  const summary = computeSavingsAccountSummary(
    account, snapshot.cashflowLogs, snapshot.savingsAdjustments || [], snapshot.settings
  );
  const decimals = getCurrencyDecimals(account.currency || 'TWD');
  let running = summary.currentBalanceNative;
  const rows: AccountActivityRow[] = [];
  for (const item of linkedActivities(snapshot, account).sort(newestFirst)) {
    const affectsBalance = isAfterSavingsAnchor(
      item.date, createdAtOf(item), account.balanceAnchorDate, account.balanceAnchorAt
    );
    rows.push({ ...item, affectsBalance, balanceAfterNative: affectsBalance ? roundTo(running, decimals) : null });
    if (affectsBalance) running -= item.signedNative;
  }
  return yearMonth ? rows.filter((r) => r.date.slice(0, 7) === yearMonth) : rows;
}

/** 此帳戶未來 30 天的預計收支（沿用 Pkg 3 現金流預測，只留此帳戶）。 */
export function upcomingForAccount(snapshot: FinanceSnapshot, account: AssetItem, todayYmd: string): UpcomingObligation[] {
  if (!account.isLinkedSavings) return [];
  return buildUpcomingObligations({ ...snapshot, ledgerId: getEffectiveLedgerId(account) }, todayYmd).filter(
    (item) => item.accountId === account.id
  );
}

export function buildAccountOverview(snapshot: FinanceSnapshot, ledgerScope: string, todayYmd: string): AccountOverview {
  const accounts = listCashAccounts(snapshot, ledgerScope);
  const adjustments = snapshot.savingsAdjustments || [];
  const month = todayYmd.slice(0, 7);

  // 現金流預測依帳本計算（預設活存是各帳本自己的）
  const linked = accounts.filter((a) => a.isLinkedSavings);
  const summaries = new Map(
    linked.map((a) => [a.id, computeSavingsAccountSummary(a, snapshot.cashflowLogs, adjustments, snapshot.settings)])
  );
  const ledgerIds = [...new Set(linked.map(getEffectiveLedgerId))];
  const liquidity = new Map(
    ledgerIds.flatMap((ledgerId) => {
      const obligations = buildUpcomingObligations({ ...snapshot, ledgerId }, todayYmd);
      const inLedger = linked.filter((a) => getEffectiveLedgerId(a) === ledgerId).map((a) => summaries.get(a.id)!);
      return projectAccountLiquidity(obligations, inLedger, snapshot.settings).map((s) => [s.accountId, s] as const);
    })
  );

  const rows: AccountOverviewRow[] = accounts.map((account) => {
    const currency = account.currency || 'TWD';
    const decimals = getCurrencyDecimals(currency);
    if (!account.isLinkedSavings) {
      return {
        account, kind: 'cash_like',
        balanceNative: account.quantityOrAmount,
        balanceTwd: Math.round(computeAssetEffectiveTwdValue(account, snapshot.settings, snapshot.cashflowLogs, adjustments)),
        monthInNative: null, monthOutNative: null, lastActivityDate: null,
        lowestIn30DaysNative: null, lowestDate: null, shortfallNative: 0,
      };
    }
    const summary = summaries.get(account.id)!;
    const activities = linkedActivities(snapshot, account);
    let monthIn = 0;
    let monthOut = 0;
    let last: string | null = null;
    for (const item of activities) {
      if (!last || item.date > last) last = item.date;
      if (item.date.slice(0, 7) !== month) continue;
      if (item.signedNative >= 0) monthIn += item.signedNative;
      else monthOut -= item.signedNative;
    }
    const liq = liquidity.get(account.id);
    return {
      account, kind: 'linked_savings',
      balanceNative: summary.currentBalanceNative,
      balanceTwd: summary.currentBalanceTwd,
      monthInNative: roundTo(monthIn, decimals),
      monthOutNative: roundTo(monthOut, decimals),
      lastActivityDate: last,
      lowestIn30DaysNative: liq ? liq.lowestProjectedBalanceNative : null,
      lowestDate: liq ? liq.lowestBalanceDate : null,
      shortfallNative: liq ? liq.shortfallNative : 0,
    };
  });

  const byCurrencyMap = new Map<string, { currency: string; totalNative: number; totalTwd: number }>();
  for (const row of rows) {
    const currency = row.account.currency || 'TWD';
    const entry = byCurrencyMap.get(currency) || { currency, totalNative: 0, totalTwd: 0 };
    entry.totalNative = roundTo(entry.totalNative + row.balanceNative, getCurrencyDecimals(currency));
    entry.totalTwd += row.balanceTwd;
    byCurrencyMap.set(currency, entry);
  }
  const byCurrency = [...byCurrencyMap.values()].sort((a, b) =>
    a.currency === 'TWD' ? -1 : b.currency === 'TWD' ? 1 : b.totalTwd - a.totalTwd
  );
  return { totalTwd: rows.reduce((sum, r) => sum + r.balanceTwd, 0), byCurrency, rows };
}
