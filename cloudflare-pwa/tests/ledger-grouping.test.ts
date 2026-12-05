import { describe, expect, it } from 'vitest';
import { CASHFLOW_TYPES } from '../shared/constants';
import { computeMonthDailyCalendar, computeTopExpenseCategories, groupLogsByDate } from '../shared/ledgerGrouping';
import type { CashFlowLog } from '../shared/types';

function log(id: string, date: string, twdAmount: number, type: string = CASHFLOW_TYPES.DAILY_EXPENSE, category = '餐飲'): CashFlowLog {
  return {
    id, date, yearMonth: date.slice(0, 7), type, twdAmount, category,
    itemName: id, amount: twdAmount, currency: 'TWD', fxRate: 1, source: '手機記帳',
    note: '', createdAt: date, updatedAt: date,
  };
}

describe('流水帳日期分組', () => {
  it('保留分組與組內順序，分頁後仍可由完整結果顯示整日小計', () => {
    const first = log('a', '2024-12-05', 90);
    const second = log('b', '2024-12-05', 110);
    const third = log('c', '2024-12-04', 300, CASHFLOW_TYPES.FIXED_INCOME);
    expect(groupLogsByDate([first, second, third])).toEqual([
      { date: first.date, logs: [first, second], dayExpenseTwd: 200, dayIncomeTwd: 0 },
      { date: third.date, logs: [third], dayExpenseTwd: 0, dayIncomeTwd: 300 },
    ]);
    expect(groupLogsByDate([first])[0].date).toBe(groupLogsByDate([second])[0].date);
  });

  it('月曆排滿週格，只有今天以前且沒有消費的日子有綠芽', () => {
    const cells = computeMonthDailyCalendar('2024-02', [
      log('a', '2024-02-02', 100),
      log('b', '2024-02-03', 200, CASHFLOW_TYPES.INVESTMENT),
    ], '2024-02-04');
    expect(cells).toHaveLength(35);
    expect(cells[0]).toMatchObject({ date: '2024-01-28', inMonth: false, isNoSpendDay: false });
    expect(cells.at(-1)).toMatchObject({ date: '2024-03-02', inMonth: false, isNoSpendDay: false });
    const find = (date: string) => cells.find((cell) => cell.date === date);
    expect(find('2024-02-02')).toMatchObject({ dayExpenseTwd: 100, count: 1, isNoSpendDay: false });
    expect(find('2024-02-03')).toMatchObject({ dayExpenseTwd: 0, count: 1, isNoSpendDay: true });
    expect(find('2024-02-04')?.isNoSpendDay).toBe(true);
    expect(find('2024-02-05')?.isNoSpendDay).toBe(false);
    expect(computeMonthDailyCalendar('2025-02', [], '2025-02-28').filter((day) => day.isNoSpendDay)).toHaveLength(28);
    expect(computeMonthDailyCalendar('2026-02', [], '2026-02-28')).toHaveLength(28);
  });

  it('分類佔比以全部消費為分母，忽略互轉、拆帳回收、投資和刪除紀錄', () => {
    const date = '2024-12-05';
    const logs = [
      log('a', date, 400),
      log('b', date, 300, CASHFLOW_TYPES.FIXED_EXPENSE, '房貸'),
      log('c', date, 200, CASHFLOW_TYPES.SUBSCRIPTION, '影音'),
      log('d', date, 100, CASHFLOW_TYPES.TAX_LARGE, '保費'),
      log('e', date, 500, '轉帳'),
      log('f', date, 500, '拆帳收回'),
      log('g', date, 500, CASHFLOW_TYPES.INVESTMENT),
      { ...log('h', date, 500), deletedAt: date },
    ];
    expect(groupLogsByDate(logs)[0]).toMatchObject({ dayExpenseTwd: 1000, dayIncomeTwd: 0 });
    expect(computeTopExpenseCategories(logs)).toEqual([
      { category: '餐飲', amountTwd: 400, percent: 40 },
      { category: '房貸', amountTwd: 300, percent: 30 },
      { category: '影音', amountTwd: 200, percent: 20 },
    ]);
    expect(computeTopExpenseCategories(logs.slice(4))).toEqual([]);
  });
});
