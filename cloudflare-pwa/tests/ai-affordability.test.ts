import { describe, expect, it } from 'vitest';
import {
  buildAffordabilityAdviceRequest, computeAffordability, parseAffordabilityAdvice, sanitizeAffordabilityAdviceRequest,
} from '../shared/aiAffordability';
import type { AssetItem, FinancialGoal } from '../shared/types';
import { createDefaultLedger, createEmptySnapshot } from '../web/src/db/localDb';

const date = '2026-12-01';
const stamp = '2026-11-01T00:00:00Z';
const ledger = createDefaultLedger();
const bank: AssetItem = {
  id: 'a', itemName: '測試銀行帳戶', updateMode: '手動快照', majorType: '資產', subCategory: '活存', liquidity: '高流動',
  ticker: '', quantityOrAmount: 12000, currency: 'TWD', unitPrice: 1, note: '', isLinkedSavings: true,
  createdAt: stamp, updatedAt: stamp,
};
const goal: FinancialGoal = {
  id: 'goal', name: '私密目標', goalType: 'manual', targetAmount: 5000, currency: 'TWD', linkedAssetIds: [],
  currentManualAmount: 2000, expectedAnnualReturnPct: 0, monthlyContributionOverride: 1000,
  note: '', createdAt: stamp, updatedAt: stamp,
};

function fixture() {
  const snapshot = createEmptySnapshot();
  snapshot.settings.monthlyDailyBudget = 10000;
  snapshot.assetItems = [bank];
  snapshot.financialGoals = [goal];
  snapshot.cashflowLogs = [{
    id: 'spend', date, yearMonth: '2026-12', type: '日常花費', category: '其他', itemName: '原本支出',
    amount: 4000, currency: 'TWD', twdAmount: 4000, fxRate: 1, source: '手機記帳', note: '',
    createdAt: stamp, updatedAt: stamp,
  }];
  snapshot.recurringItems = [{
    id: 'charge', itemName: '固定支出', category: '其他', type: '固定支出', amount: 1000, currency: 'TWD',
    cycle: '月繳', billingSpec: '', status: '啟用', postDay: 3, linkedAccountId: bank.id,
    note: '', createdAt: stamp, updatedAt: stamp,
  }];
  return snapshot;
}

describe('買前問問試算', () => {
  it('compares payment plans against the same budget, cash trough, reserves and active goals', () => {
    const snapshot = fixture();
    const result = computeAffordability(snapshot, ledger, date, { amount: 3600, currency: 'TWD', terms: [1, 3, 6, 12] });
    expect(result.before).toEqual({
      budgetRemainingTwd: 6000, dailyAvailableTwd: 193, lowestSavingsNative: 11000, emergencyMonths: 3, goalMonths: [3],
    });
    expect(result.scenarios.slice(0, 2)).toEqual([
      { term: 1, firstPaymentNative: 3600, budgetRemainingTwd: 2400, dailyAvailableTwd: 77,
        lowestSavingsNative: 7400, emergencyMonths: 2.1, goalMonths: [7] },
      { term: 3, firstPaymentNative: 1200, budgetRemainingTwd: 4800, dailyAvailableTwd: 154,
        lowestSavingsNative: 9800, emergencyMonths: 2.7, goalMonths: [7] },
    ]);
    expect(result.scenarios.slice(2).map(({ firstPaymentNative }) => firstPaymentNative)).toEqual([600, 300]);
    expect(snapshot.cashflowLogs).toHaveLength(1);
  });

  it('includes a second payment inside the horizon even when the next month has fewer days', () => {
    const snapshot = fixture();
    snapshot.recurringItems = [];
    snapshot.settings.fxRates = { USD: 30 };
    snapshot.assetItems = [{ ...bank, quantityOrAmount: 200, currency: 'USD' }];
    const result = computeAffordability(snapshot, ledger, '2027-01-31', { amount: 3000, currency: 'TWD', terms: [3] });
    expect(result.savingsCurrency).toBe('USD');
    expect(result.scenarios[0]).toMatchObject({
      firstPaymentNative: 1000, lowestSavingsNative: 133.34, budgetRemainingTwd: 9000,
    });
  });

  it('keeps missing budgets, liquid accounts and prior spending undefined and rejects invalid amounts', () => {
    const snapshot = createEmptySnapshot();
    const other = { ...ledger, id: 'shared', monthlyDailyBudget: null };
    const result = computeAffordability(snapshot, other, date, { amount: 500, currency: 'TWD', terms: [1] });
    expect(result.before).toMatchObject({ budgetRemainingTwd: null, lowestSavingsNative: null, emergencyMonths: null });
    expect(() => computeAffordability(snapshot, other, date, { amount: 0.01, currency: 'TWD', terms: [1] })).toThrow();
    expect(() => computeAffordability(snapshot, other, date, { amount: 10, currency: 'TWD', terms: [] })).toThrow();
  });

  it('keeps names and absolute amounts out of the advice request', () => {
    const result = computeAffordability(fixture(), ledger, date, { amount: 3600, currency: 'TWD', terms: [1] });
    const req = buildAffordabilityAdviceRequest(result, '日用品', 'gentle', 'pug');
    expect(req).toEqual({
      category: '日用品', style: 'gentle', pet: 'pug',
      scenarios: [{ term: 1, budgetPctChange: -60, dailyPctChange: -60.1, liquidityPctChange: -32.7,
        emergencyMonthsChange: -0.9, maxGoalDelayMonths: 4 }],
    });
    const sanitized = sanitizeAffordabilityAdviceRequest({ ...req, category: '某品牌',
      scenarios: [{ ...req.scenarios[0], account: bank.itemName, amount: 3600 }] });
    expect(JSON.stringify(sanitized)).not.toMatch(/某品牌|測試銀行|私密目標|3600/);
    expect(parseAffordabilityAdvice({ recommendation: 'next_month', comment: '省下三千元。還差五萬。先等等再買。' }))
      .toEqual({ recommendation: 'next_month', comment: '先等等再買。' });
    // Ordinary words built from numeral characters are kept; quantities with units are still removed.
    expect(parseAffordabilityAdvice({ recommendation: 'next_month', comment: '先忍一下，千萬別衝動。分三期也不輕鬆。下個月再買一定更安心。萬一有急用呢？' }))
      .toEqual({ recommendation: 'next_month', comment: '先忍一下，千萬別衝動。下個月再買一定更安心。萬一有急用呢？' });
    expect(parseAffordabilityAdvice({ recommendation: 'buy_now', comment: '只用掉兩成預算。百分之十而已。十分划算！' }))
      .toEqual({ recommendation: 'buy_now', comment: '十分划算！' });
    expect(() => parseAffordabilityAdvice({ recommendation: 'buy_stocks' })).toThrow();
  });
});
