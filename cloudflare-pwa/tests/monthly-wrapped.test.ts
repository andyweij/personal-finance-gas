import { describe, expect, it } from 'vitest';
import { buildMonthlyWrapped } from '../shared/monthlyWrapped';
import { CASHFLOW_TYPES } from '../shared/constants';
import type { CashFlowLog } from '../shared/types';
import { createDefaultLedger, createEmptySnapshot } from '../web/src/db/localDb';

function log(date: string, amount: number, type: string, category: string, ledgerId?: string): CashFlowLog {
  return {
    id: `${date}-${category}`, date, yearMonth: date.slice(0, 7), amount, type, category, ledgerId,
    twdAmount: amount, currency: 'TWD', fxRate: 1, itemName: category, source: '手機記帳',
    note: '', createdAt: date, updatedAt: date,
  };
}

describe('monthly review card', () => {
  it('uses the selected month, configured budget and actual consumption across top categories', () => {
    const snapshot = createEmptySnapshot();
    snapshot.settings.monthlyDailyBudget = 500;
    snapshot.settings.budgetScope = { subscription: true, fixedExpense: false, sinking: 'off' };
    snapshot.cashflowLogs = [
      log('2024-12-01', 1000, CASHFLOW_TYPES.FIXED_INCOME, '薪資'),
      log('2024-12-02', 600, CASHFLOW_TYPES.DAILY_EXPENSE, '餐飲'),
      log('2025-01-01', 1000, CASHFLOW_TYPES.FIXED_INCOME, '薪資'),
      log('2025-01-02', 200, CASHFLOW_TYPES.SUBSCRIPTION, '影片'),
      log('2025-01-02', 150, CASHFLOW_TYPES.DAILY_EXPENSE, '餐飲'),
      log('2025-01-03', 100, CASHFLOW_TYPES.FIXED_EXPENSE, '房租'),
      log('2025-01-03', 50, CASHFLOW_TYPES.DAILY_EXPENSE, '交通'),
      log('2025-01-04', 300, CASHFLOW_TYPES.INVESTMENT, '台股投資'),
      { ...log('2025-01-05', 20, CASHFLOW_TYPES.DAILY_EXPENSE, '服飾'), deletedAt: '2025-01-05' },
    ];
    const card = buildMonthlyWrapped(snapshot, [createDefaultLedger()], 'net_worth', '2025-01', '2025-01-05');
    expect(card).toMatchObject({
      yearMonth: '2025-01', savingsRate: 50, savingsTrend: 1, income: 1000, consumption: 500, noSpendDays: 3,
      budget: { status: 'within', percent: 80 }, companionPose: 'waving',
      categories: [{ category: '影片', percent: 40 }, { category: '餐飲', percent: 30 }, { category: '房租', percent: 20 }],
    });
  });

  it('keeps a non-net-worth ledger scoped and handles zero income or budget', () => {
    const snapshot = createEmptySnapshot();
    const personal = createDefaultLedger();
    const travel = { ...personal, id: 'travel', monthlyDailyBudget: 100, includeInNetWorth: false };
    const noBudget = { ...travel, id: 'none', monthlyDailyBudget: null };
    snapshot.cashflowLogs = [
      log('2025-02-01', 500, CASHFLOW_TYPES.FIXED_INCOME, '薪資'),
      log('2025-02-02', 125, CASHFLOW_TYPES.DAILY_EXPENSE, '交通', travel.id),
    ];
    const make = (scope: string) => buildMonthlyWrapped(snapshot, [personal, travel, noBudget], scope, '2025-02', '2025-02-02');
    expect(make(travel.id)).toMatchObject({
      savingsRate: null, savingsTrend: null, income: 0, consumption: 125, noSpendDays: 1,
      budget: { status: 'over', percent: 125 }, companionPose: 'review',
    });
    expect(make('net_worth')).toMatchObject({ income: 500, consumption: 0, noSpendDays: 2 });
    expect(make(noBudget.id)).toMatchObject({ budget: null, companionPose: 'review', categories: [] });
  });
});
