/**
 * v2.43.0 (Pkg 5): 年度財務回顧長圖（Yearly Wrapped）純函式測試。
 */
import { describe, expect, it } from 'vitest';
import { CASHFLOW_TYPES, DEFAULT_LEDGER_ID, STOCK_TX_TYPES } from '../shared/constants';
import { buildYearlyWrapped } from '../shared/yearlyWrapped';
import type { CashFlowLog, FinanceSnapshot, Ledger } from '../shared/types';

const defaultLedger: Ledger = {
  id: DEFAULT_LEDGER_ID,
  name: '個人主帳本',
  includeInNetWorth: true,
  monthlyDailyBudget: null,
  note: '',
  createdAt: '2025-01-01T00:00:00Z',
  updatedAt: '2025-01-01T00:00:00Z',
};

function mkLog(overrides: Partial<CashFlowLog>): CashFlowLog {
  return {
    id: crypto.randomUUID(),
    date: '2026-06-10',
    yearMonth: '2026-06',
    type: CASHFLOW_TYPES.DAILY_EXPENSE,
    category: '餐飲',
    itemName: '午餐',
    amount: 150,
    currency: 'TWD',
    fxRate: 1,
    twdAmount: 150,
    source: '手機記帳',
    note: '',
    createdAt: '2026-06-10T00:00:00Z',
    updatedAt: '2026-06-10T00:00:00Z',
    ...overrides,
  };
}

describe('年度財務回顧長圖（Yearly Wrapped）', () => {
  it('計算全年儲蓄率、跨年變化、淨值成長、股息覆蓋天數、無消費日與最大 #專案', () => {
    const snap: Pick<
      FinanceSnapshot,
      'cashflowLogs' | 'sinkingItems' | 'settings' | 'assetItems' | 'savingsAdjustments' | 'stockTransactions' | 'netWorthHistory'
    > = {
      settings: {
        monthlyDailyBudget: 30000,
        emergencyTargetMonths: 6,
        usdTwdRate: 32,
        updatedAt: '2026-12-06T00:00:00Z',
      },
      sinkingItems: [],
      savingsAdjustments: [],
      assetItems: [
        {
          id: 's1',
          updateMode: '自動更新',
          majorType: '資產',
          subCategory: '台股',
          liquidity: '中流動',
          itemName: '0050',
          ticker: '0050',
          quantityOrAmount: 1000,
          currency: 'TWD',
          unitPrice: 200,
          note: '',
          createdAt: '2025-01-01T00:00:00Z',
          updatedAt: '2026-12-06T00:00:00Z',
        },
      ],
      stockTransactions: [
        {
          id: 'div-1',
          assetId: 's1',
          date: '2026-07-15',
          txType: STOCK_TX_TYPES.CASH_DIVIDEND,
          shares: 0,
          totalAmount: 12000,
          fee: 0,
          note: '',
          createdAt: '2026-07-15T00:00:00Z',
          updatedAt: '2026-07-15T00:00:00Z',
        },
      ],
      netWorthHistory: [
        { yearMonth: '2025-12', snapshotDate: '2025-12-31', totalAssets: 1000000, highLiquidityAssets: 200000, investmentAssets: 800000, insuranceAssets: 0, totalLiabilities: 0, netWorth: 1000000, monthlyIncome: 100000, monthlyConsumption: 50000, savingsRate: 0.3, note: '', updatedAt: '2025-12-31T00:00:00Z' },
        { yearMonth: '2026-12', snapshotDate: '2026-12-31', totalAssets: 1250000, highLiquidityAssets: 250000, investmentAssets: 1000000, insuranceAssets: 0, totalLiabilities: 0, netWorth: 1250000, monthlyIncome: 100000, monthlyConsumption: 50000, savingsRate: 0.4, note: '', updatedAt: '2026-12-31T00:00:00Z' },
      ],
      cashflowLogs: [
        // 2025 baseline (50% savings rate)
        mkLog({ date: '2025-06-01', yearMonth: '2025-06', type: CASHFLOW_TYPES.FIXED_INCOME, category: '薪資', itemName: '薪水', twdAmount: 100000, amount: 100000 }),
        mkLog({ date: '2025-06-02', yearMonth: '2025-06', type: CASHFLOW_TYPES.DAILY_EXPENSE, category: '餐飲', itemName: '午餐', twdAmount: 50000, amount: 50000 }),
        // 2026 logs (starts in 2026-11 -> tracked window 2026-11-01..2026-12-06 = 36 days)
        mkLog({ date: '2026-11-05', yearMonth: '2026-11', type: CASHFLOW_TYPES.FIXED_INCOME, category: '薪資', itemName: '薪水', twdAmount: 200000, amount: 200000 }),
        mkLog({ date: '2026-11-10', yearMonth: '2026-11', category: '餐飲', itemName: '午餐', twdAmount: 200, amount: 200 }),
        mkLog({ date: '2026-11-11', yearMonth: '2026-11', category: '餐飲', itemName: '午餐', twdAmount: 200, amount: 200 }),
        mkLog({ date: '2026-11-15', yearMonth: '2026-11', category: '旅遊', itemName: '東京機票', twdAmount: 18000, amount: 18000, note: '#2026東京行' }),
      ],
    };

    const res = buildYearlyWrapped(snap, [defaultLedger], 'net_worth', 2026, '2026-12-06', 'chen_pingan');
    expect(res.hasActivity).toBe(true);
    expect(res.totalIncome).toBe(200000);
    expect(res.totalConsumption).toBe(18400);
    expect(res.savingsRate).toBeCloseTo(90.8, 1);
    expect(res.savingsRateDelta).toBeGreaterThan(0);
    expect(res.netWorthDeltaTwd).toBe(250000);
    expect(res.netWorthGrowthPct).toBe(25);
    expect(res.annualDividendTwd).toBe(12000);
    expect(res.dividendCoveredDays).toBeGreaterThan(0);
    expect(res.trackedDays).toBe(36);
    expect(res.noSpendDays).toBe(33); // 36 - 3 spend dates
    expect(res.topItems[0]).toMatchObject({ itemName: '午餐', count: 2 });
    expect(res.topProject).toEqual({ tag: '2026東京行', netSpentTwd: 18000, txCount: 1 });
    expect(res.remark).toContain('沉心前行');
  });

  it('空年份安全回退，不除以零', () => {
    const emptySnap: Pick<
      FinanceSnapshot,
      'cashflowLogs' | 'sinkingItems' | 'settings' | 'assetItems' | 'savingsAdjustments' | 'stockTransactions' | 'netWorthHistory'
    > = {
      settings: { monthlyDailyBudget: 30000, emergencyTargetMonths: 6, usdTwdRate: 32, updatedAt: '2026-12-06T00:00:00Z' },
      sinkingItems: [],
      savingsAdjustments: [],
      assetItems: [],
      stockTransactions: [],
      netWorthHistory: [],
      cashflowLogs: [],
    };
    const res = buildYearlyWrapped(emptySnap, [defaultLedger], 'net_worth', 2024, '2026-12-06');
    expect(res.hasActivity).toBe(false);
    expect(res.savingsRate).toBeNull();
    expect(res.netWorthDeltaTwd).toBeNull();
    expect(res.noSpendDays).toBe(0);
    expect(res.topProject).toBeNull();
  });
});
