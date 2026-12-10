import { describe, expect, it } from 'vitest';
import {
  computeBaselineCost,
  computeDividendInput,
  computeTradeAmounts,
  isUnitPriceSuspicious,
  simulateTrade,
} from '../shared/stockForms';

// Pkg K1（SDD_stocks_tab_split.md §3.3）：鎖定持股頁三個視窗搬出來的試算

describe('isUnitPriceSuspicious', () => {
  it('flags a ratio of 5 or more, or 0.2 or less', () => {
    expect(isUnitPriceSuspicious(500, 100)).toBe(true);
    expect(isUnitPriceSuspicious(499.9, 100)).toBe(false);
    expect(isUnitPriceSuspicious(20, 100)).toBe(true);
    expect(isUnitPriceSuspicious(20.1, 100)).toBe(false);
    expect(isUnitPriceSuspicious(110, 100)).toBe(false);
  });

  it('never flags when either value is 0', () => {
    expect(isUnitPriceSuspicious(0, 100)).toBe(false);
    expect(isUnitPriceSuspicious(100, 0)).toBe(false);
    expect(isUnitPriceSuspicious(0, 0)).toBe(false);
  });
});

describe('computeBaselineCost', () => {
  const base = { shares: 1000, marketPrice: 120 };

  it('per-share mode multiplies by shares', () => {
    expect(computeBaselineCost({ ...base, rawCost: '39', costMode: 'unit' })).toEqual({
      hasCost: true, totalCost: 39000, unitCost: 39,
    });
  });

  it('total mode divides by shares', () => {
    expect(computeBaselineCost({ ...base, rawCost: '39000', costMode: 'total' })).toEqual({
      hasCost: true, totalCost: 39000, unitCost: 39,
    });
    expect(computeBaselineCost({ ...base, shares: 0, rawCost: '39000', costMode: 'total' }).unitCost).toBe(0);
  });

  it('rounds the total cost to 0.01', () => {
    expect(computeBaselineCost({ ...base, shares: 3, rawCost: '10.333', costMode: 'unit' }).totalCost).toBe(31);
    expect(computeBaselineCost({ ...base, shares: 7, rawCost: '1.2345', costMode: 'unit' }).totalCost).toBe(8.64);
    expect(computeBaselineCost({ ...base, rawCost: '100.006', costMode: 'total' }).totalCost).toBe(100.01);
  });

  it('has no cost for blank, negative or non-numeric input', () => {
    for (const rawCost of ['', '   ', '-1', 'abc']) {
      expect(computeBaselineCost({ ...base, rawCost, costMode: 'unit' })).toEqual({
        hasCost: false, totalCost: null, unitCost: 0,
      });
    }
  });

  it('treats a zero cost as a set cost', () => {
    expect(computeBaselineCost({ ...base, rawCost: '0', costMode: 'total' })).toEqual({
      hasCost: true, totalCost: 0, unitCost: 0,
    });
  });
});

describe('computeTradeAmounts', () => {
  it('buy in per-share mode adds the fee', () => {
    expect(computeTradeAmounts({ isBuy: true, shares: 100, rawAmount: 110, fee: 20, inputMode: 'unit' })).toEqual({
      totalAmount: 11020, impliedUnitPrice: 110,
    });
  });

  it('sell in per-share mode subtracts the fee and never goes below 0', () => {
    expect(computeTradeAmounts({ isBuy: false, shares: 100, rawAmount: 130, fee: 50, inputMode: 'unit' })).toEqual({
      totalAmount: 12950, impliedUnitPrice: 130,
    });
    expect(computeTradeAmounts({ isBuy: false, shares: 1, rawAmount: 10, fee: 50, inputMode: 'unit' }).totalAmount).toBe(0);
  });

  it('total mode derives the unit price and ignores the fee', () => {
    expect(computeTradeAmounts({ isBuy: true, shares: 3, rawAmount: 1000, fee: 20, inputMode: 'total' })).toEqual({
      totalAmount: 1000, impliedUnitPrice: 1000 / 3,
    });
    expect(computeTradeAmounts({ isBuy: false, shares: 0, rawAmount: 1000, fee: 0, inputMode: 'total' }).impliedUnitPrice).toBe(0);
  });

  it('rounds the total to 0.01', () => {
    expect(computeTradeAmounts({ isBuy: true, shares: 3, rawAmount: 10.333, fee: 0, inputMode: 'unit' }).totalAmount).toBe(31);
  });
});

describe('simulateTrade', () => {
  const held = { currentShares: 1000, costBasis: 100000, avgCostPerShare: 100, hasCostBasis: true };
  const noCost = { currentShares: 1000, costBasis: 0, avgCostPerShare: 0, hasCostBasis: false };

  it('buy with a cost basis gives the new average', () => {
    const sim = simulateTrade(held, { isBuy: true, shares: 100, totalAmount: 11000 });
    expect(sim).toEqual({ nextShares: 1100, nextAvgCost: 111000 / 1100, realizedPnl: null, oversell: false });
  });

  it('buy without a cost basis has no average, unless starting from 0 shares', () => {
    expect(simulateTrade(noCost, { isBuy: true, shares: 100, totalAmount: 11000 }).nextAvgCost).toBeNull();
    expect(simulateTrade({ ...noCost, currentShares: 0 }, { isBuy: true, shares: 100, totalAmount: 11000 }).nextAvgCost).toBe(110);
  });

  it('sell gives the remaining shares and realized P&L', () => {
    expect(simulateTrade(held, { isBuy: false, shares: 100, totalAmount: 13000 })).toEqual({
      nextShares: 900, nextAvgCost: 100, realizedPnl: 3000, oversell: false,
    });
    expect(simulateTrade(noCost, { isBuy: false, shares: 100, totalAmount: 13000 })).toEqual({
      nextShares: 900, nextAvgCost: null, realizedPnl: null, oversell: false,
    });
  });

  it('overselling keeps the current preview: cost of the shares held, full proceeds', () => {
    const sim = simulateTrade(
      { currentShares: 100, costBasis: 10000, avgCostPerShare: 100, hasCostBasis: true },
      { isBuy: false, shares: 200, totalAmount: 24000 },
    );
    expect(sim).toEqual({ nextShares: 0, nextAvgCost: 100, realizedPnl: 14000, oversell: true });
  });
});

describe('computeDividendInput', () => {
  it('cash dividend: total and per-share modes, net of the fee', () => {
    expect(computeDividendInput({ kind: 'cash', mode: 'total', raw: 5000, fee: 10, currentShares: 1000 })).toEqual({
      netCash: 4990, fee: 10, stockShares: 0,
    });
    expect(computeDividendInput({ kind: 'cash', mode: 'per_share', raw: 0.4, fee: 10, currentShares: 1000 })).toEqual({
      netCash: 390, fee: 10, stockShares: 0,
    });
    expect(computeDividendInput({ kind: 'cash', mode: 'per_share', raw: 0.333, fee: 0, currentShares: 7 }).netCash).toBe(2.33);
  });

  it('cash dividend never goes below 0', () => {
    expect(computeDividendInput({ kind: 'cash', mode: 'total', raw: 5, fee: 10, currentShares: 1000 }).netCash).toBe(0);
  });

  it('stock dividend in 元 mode floors shares × 元 ÷ 10', () => {
    expect(computeDividendInput({ kind: 'stock', mode: 'yuan', raw: 1, currentShares: 1000 })).toEqual({
      netCash: 0, fee: 0, stockShares: 100,
    });
    expect(computeDividendInput({ kind: 'stock', mode: 'yuan', raw: 0.5, currentShares: 1555 }).stockShares).toBe(77);
  });

  it('stock dividend in shares mode keeps 4 decimals and never goes below 0', () => {
    expect(computeDividendInput({ kind: 'stock', mode: 'shares', raw: 12.345678, currentShares: 1000 }).stockShares).toBe(12.3457);
    expect(computeDividendInput({ kind: 'stock', mode: 'shares', raw: -5, currentShares: 1000 }).stockShares).toBe(0);
  });
});
