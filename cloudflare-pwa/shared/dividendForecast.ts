import { getEffectiveLedgerId, isStockAsset } from './calculations';
import { STOCK_TX_TYPES } from './constants';
import { getCurrencyDecimals, resolveFxRate, type FxRateSource } from './currency';
import { addDaysYmd } from './dates';
import { roundTo } from './format';
import type { AssetItem, CashFlowLog, StockTransaction } from './types';

/** Pkg J1: 預估股利入帳（過去 12 個月逐筆平移一年）。純函式、完全離線。 */

const MATCH_WINDOW_DAYS = 20;
const YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export interface ProjectedDividend {
  assetId: string;
  sourceTxId: string;
  date: string;
  currency: string;
  amountNative: number;
  twdAmount: number;
  perShareNative: number;
  shares: number;
  accountId: string | null;
}

export interface ProjectDividendsParams {
  assets: AssetItem[];
  transactions: StockTransaction[];
  cashflowLogs: CashFlowLog[];
  fx: FxRateSource;
  fromYmd: string;
  throughYmd: string;
  /** 只納入該帳本的股票資產（§1.3） */
  ledgerId?: string;
}

/** 加一年；2 月 29 日遇到非閏年改為 2 月 28 日。輸入不合法時回傳 null。 */
export function addYearsYmd(ymd: string, years: number): string | null {
  const match = YMD_RE.exec(ymd);
  if (!match) return null;
  const year = Number(match[1]) + years;
  const month = Number(match[2]);
  let day = Number(match[3]);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > lastDay) day = lastDay;
  return `${String(year).padStart(4, '0')}-${match[2]}-${String(day).padStart(2, '0')}`;
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000);
}

function compareTx(a: StockTransaction, b: StockTransaction): number {
  return a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
}

/** 與 computeStockPositionSummary 相同的持股演算，但只算到 beforeYmd 之前（不含當天）。 */
function sharesBefore(asset: AssetItem, sortedTxs: StockTransaction[], beforeYmd: string): number {
  let shares = Math.max(0, Number(asset.quantityOrAmount || 0));
  for (const tx of sortedTxs) {
    if (tx.date >= beforeYmd) break;
    if (tx.txType === STOCK_TX_TYPES.BUY || tx.txType === STOCK_TX_TYPES.STOCK_DIVIDEND) shares += tx.shares;
    else if (tx.txType === STOCK_TX_TYPES.SELL) shares = Math.max(0, shares - Math.min(tx.shares, shares));
  }
  return shares;
}

interface RawProjection {
  asset: AssetItem;
  sourceTxId: string;
  date: string;
  amountNative: number;
  perShareNative: number;
  accountId: string | null;
}

export function projectDividends(params: ProjectDividendsParams): ProjectedDividend[] {
  const { assets, transactions, cashflowLogs, fx, fromYmd, throughYmd, ledgerId } = params;
  if (!YMD_RE.test(fromYmd) || !YMD_RE.test(throughYmd) || fromYmd > throughYmd) return [];

  const candidateFrom = addDaysYmd(fromYmd, -MATCH_WINDOW_DAYS);
  const candidateThrough = addDaysYmd(throughYmd, MATCH_WINDOW_DAYS);
  const liveAssets = new Map(assets.filter((a) => a && !a.deletedAt).map((a) => [a.id, a]));
  const logById = new Map((cashflowLogs || []).filter((l) => l && !l.deletedAt).map((l) => [l.id, l]));
  const txsByAsset = new Map<string, StockTransaction[]>();
  for (const tx of transactions || []) {
    if (!tx || tx.deletedAt || !YMD_RE.test(String(tx.date || ''))) continue;
    const list = txsByAsset.get(tx.assetId) || [];
    list.push(tx);
    txsByAsset.set(tx.assetId, list);
  }

  const resolveAccount = (asset: AssetItem, tx: StockTransaction): string | null => {
    const log = tx.linkedCashflowId ? logById.get(tx.linkedCashflowId) : undefined;
    const account = log?.linkedAccountId ? liveAssets.get(log.linkedAccountId) : undefined;
    if (!account || !account.isLinkedSavings || account.isCreditCard || account.isWatchlist) return null;
    return getEffectiveLedgerId(account) === getEffectiveLedgerId(asset) ? account.id : null;
  };

  const results: ProjectedDividend[] = [];
  for (const asset of liveAssets.values()) {
    if (!isStockAsset(asset)) continue;
    if (ledgerId && getEffectiveLedgerId(asset) !== ledgerId) continue;
    const txs = (txsByAsset.get(asset.id) || []).slice().sort(compareTx);
    const currentShares = sharesBefore(asset, txs, '9999-12-31');
    if (!(currentShares > 0)) continue;

    const dividends = txs.filter((tx) => tx.txType === STOCK_TX_TYPES.CASH_DIVIDEND && Number(tx.totalAmount) > 0);
    const currency = String(asset.currency || 'TWD').toUpperCase();
    const decimals = getCurrencyDecimals(currency);

    // 第 2～6 步：平移、換算、同日合併
    const merged = new Map<string, RawProjection>();
    for (const tx of dividends) {
      const date = addYearsYmd(tx.date, 1);
      if (!date || date < candidateFrom || date > candidateThrough) continue;
      const shares = sharesBefore(asset, txs, tx.date);
      if (!(shares > 0)) continue;
      const perShare = Number(tx.totalAmount) / shares;
      const amount = roundTo(perShare * currentShares, decimals);
      if (!(amount > 0)) continue;
      const existing = merged.get(date);
      if (existing) {
        existing.amountNative = roundTo(existing.amountNative + amount, decimals);
        existing.perShareNative += perShare;
        existing.accountId = existing.accountId || resolveAccount(asset, tx);
      } else {
        merged.set(date, {
          asset, sourceTxId: tx.id, date, amountNative: amount, perShareNative: perShare,
          accountId: resolveAccount(asset, tx),
        });
      }
    }
    if (!merged.size) continue;

    // 第 7 步：與實際入帳一對一配對（同日實際入帳先合併）
    const actualDates = Array.from(new Set(dividends.map((tx) => tx.date)));
    const pairs: Array<{ diff: number; projected: string; actual: string }> = [];
    for (const projected of merged.keys()) {
      for (const actual of actualDates) {
        const diff = Math.abs(daysBetween(projected, actual));
        if (diff <= MATCH_WINDOW_DAYS) pairs.push({ diff, projected, actual });
      }
    }
    pairs.sort((a, b) => a.diff - b.diff || a.projected.localeCompare(b.projected) || a.actual.localeCompare(b.actual));
    const usedProjected = new Set<string>();
    const usedActual = new Set<string>();
    for (const pair of pairs) {
      if (usedProjected.has(pair.projected) || usedActual.has(pair.actual)) continue;
      usedProjected.add(pair.projected);
      usedActual.add(pair.actual);
    }

    // 第 8 步：限制範圍
    const rate = resolveFxRate(currency, fx);
    for (const [date, p] of merged) {
      if (usedProjected.has(date) || date < fromYmd || date > throughYmd) continue;
      results.push({
        assetId: asset.id, sourceTxId: p.sourceTxId, date, currency, amountNative: p.amountNative,
        twdAmount: roundTo(p.amountNative * rate, 0), perShareNative: p.perShareNative,
        shares: currentShares, accountId: p.accountId,
      });
    }
  }
  return results.sort((a, b) => a.date.localeCompare(b.date) || b.twdAmount - a.twdAmount);
}
