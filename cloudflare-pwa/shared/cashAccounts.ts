/**
 * v2.35.0 (Pkg B): 現金與活存帳戶清單與合計（不含現金流預測，首屏可用）。
 */
import {
  compareBySortOrder,
  computeAssetEffectiveTwdValue,
  computeSavingsAccountSummary,
  filterAssetsByLedgerScope,
  isTransferableAccount,
} from './calculations';
import type { AssetItem, FinanceSnapshot } from './types';

/** 帳本範圍內的現金與活存帳戶：連動活存在前、定存現金在後，各自依 sortOrder。 */
export function listCashAccounts(snapshot: FinanceSnapshot, ledgerScope: string): AssetItem[] {
  const scoped = filterAssetsByLedgerScope(snapshot.assetItems, ledgerScope, snapshot.ledgers).filter(
    (a) => isTransferableAccount(a)
  );
  const linked = scoped.filter((a) => a.isLinkedSavings).sort(compareBySortOrder);
  const others = scoped.filter((a) => !a.isLinkedSavings).sort(compareBySortOrder);
  return [...linked, ...others];
}

/** 資產頁入口列用的輕量合計（不算現金流預測）。 */
export function summarizeCashAccounts(snapshot: FinanceSnapshot, ledgerScope: string): { count: number; totalTwd: number } {
  const accounts = listCashAccounts(snapshot, ledgerScope);
  const adjustments = snapshot.savingsAdjustments || [];
  const totalTwd = accounts.reduce(
    (sum, a) =>
      sum +
      (a.isLinkedSavings
        ? computeSavingsAccountSummary(a, snapshot.cashflowLogs, adjustments, snapshot.settings).currentBalanceTwd
        : Math.round(computeAssetEffectiveTwdValue(a, snapshot.settings, snapshot.cashflowLogs, adjustments))),
    0
  );
  return { count: accounts.length, totalTwd };
}

