import type { StockPositionSummary } from './types';

/*
 * Pkg K1（SDD_stocks_tab_split.md §3.1）：持股頁建倉、交易、股利三個視窗的試算。
 * 原本寫在視窗的閉包裡，搬出來成為純函式；數值與四捨五入方式必須和搬移前完全相同。
 * 欄位讀取（`parseFloat(...) || 0`）與試算文字的組字仍留在視窗端。
 */

/** 反推單價與市價相差 5 倍以上（或 1/5 以下）時視為可能輸入錯單位。 */
export function isUnitPriceSuspicious(impliedUnitPrice: number, marketPrice: number): boolean {
  if (!(impliedUnitPrice > 0) || !(marketPrice > 0)) return false;
  const ratio = impliedUnitPrice / marketPrice;
  return ratio >= 5 || ratio <= 0.2;
}

/** 建倉視窗：依「每股均價／總投入成本」模式換算。 */
export function computeBaselineCost(input: {
  shares: number;
  marketPrice: number;
  rawCost: string;
  costMode: 'unit' | 'total';
}): { hasCost: boolean; totalCost: number | null; unitCost: number } {
  const { shares, costMode } = input;
  const rawStr = input.rawCost.trim();
  if (!rawStr) {
    return { hasCost: false, totalCost: null, unitCost: 0 };
  }
  const raw = parseFloat(rawStr);
  if (Number.isNaN(raw) || raw < 0) {
    return { hasCost: false, totalCost: null, unitCost: 0 };
  }
  if (costMode === 'unit') {
    const totalCost = Math.round(raw * shares * 100) / 100;
    return { hasCost: true, totalCost, unitCost: raw };
  }
  const unitCost = shares > 0 ? raw / shares : 0;
  return { hasCost: true, totalCost: Math.round(raw * 100) / 100, unitCost };
}

/** 交易視窗：依「單價／總額」模式換算總額與反推單價（買進加手續費、賣出扣手續費）。 */
export function computeTradeAmounts(input: {
  isBuy: boolean;
  shares: number;
  rawAmount: number;
  fee: number;
  inputMode: 'unit' | 'total';
}): { totalAmount: number; impliedUnitPrice: number } {
  const { isBuy, shares, rawAmount, fee, inputMode } = input;
  let totalAmount = 0;
  let impliedUnitPrice = 0;
  if (inputMode === 'unit') {
    impliedUnitPrice = rawAmount;
    totalAmount = isBuy ? shares * rawAmount + fee : Math.max(0, shares * rawAmount - fee);
  } else {
    totalAmount = rawAmount;
    impliedUnitPrice = shares > 0 ? rawAmount / shares : 0;
  }
  return { totalAmount: Math.round(totalAmount * 100) / 100, impliedUnitPrice };
}

/**
 * 交易視窗試算：買後股數與均價，或賣後剩餘股數與預估已實現損益。
 * - `nextAvgCost`：買進時，有成本或原本 0 股才有意義；賣出時為維持不變的均價；其餘為 null。
 * - `realizedPnl`：只有賣出且有成本時才有值。
 * - 超賣時扣除的成本只算實際可賣的股數，但收入用表單填的完整 `totalAmount`（§3.3 鎖定的預覽算法）。
 */
export function simulateTrade(
  pos: Pick<StockPositionSummary, 'currentShares' | 'costBasis' | 'avgCostPerShare' | 'hasCostBasis'>,
  trade: { isBuy: boolean; shares: number; totalAmount: number },
): { nextShares: number; nextAvgCost: number | null; realizedPnl: number | null; oversell: boolean } {
  const { isBuy, shares, totalAmount } = trade;
  if (isBuy) {
    const nextShares = pos.currentShares + shares;
    const nextCost = (pos.hasCostBasis ? pos.costBasis : 0) + totalAmount;
    const nextAvg = nextShares > 0 ? nextCost / nextShares : 0;
    return {
      nextShares,
      nextAvgCost: pos.hasCostBasis || pos.currentShares === 0 ? nextAvg : null,
      realizedPnl: null,
      oversell: false,
    };
  }
  const sold = Math.min(shares, pos.currentShares);
  const removedCost = pos.hasCostBasis ? pos.avgCostPerShare * sold : 0;
  const nextShares = Math.max(0, pos.currentShares - sold);
  return {
    nextShares,
    nextAvgCost: pos.hasCostBasis ? pos.avgCostPerShare : null,
    realizedPnl: pos.hasCostBasis ? totalAmount - removedCost : null,
    oversell: shares > pos.currentShares,
  };
}

/** 股利視窗：現金股利實領淨額，或股票股利配股股數（「元」模式以每 10 元面額換算）。 */
export function computeDividendInput(
  input:
    | { kind: 'cash'; mode: 'per_share' | 'total'; raw: number; fee: number; currentShares: number }
    | { kind: 'stock'; mode: 'yuan' | 'shares'; raw: number; currentShares: number },
): { netCash: number; fee: number; stockShares: number } {
  if (input.kind === 'cash') {
    const { raw, fee } = input;
    const gross = input.mode === 'per_share' ? raw * input.currentShares : raw;
    const net = Math.max(0, Math.round((input.mode === 'per_share' ? gross - fee : raw - fee) * 100) / 100);
    return { netCash: net, fee, stockShares: 0 };
  }
  const stockShares = input.mode === 'yuan' ? Math.floor((input.currentShares * input.raw) / 10) : input.raw;
  return { netCash: 0, fee: 0, stockShares: Math.max(0, Math.round(stockShares * 10000) / 10000) };
}
