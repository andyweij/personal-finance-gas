// v2.19.0: AI 月度財務健檢 —— 統計由程式計算，AI 只拿到整數統計
import { describe, expect, it } from 'vitest';
import {
  buildHealthCheckSystemPrompt,
  buildHealthCheckUserText,
  computeHealthStats,
  parseHealthReport,
  sanitizeHealthStats,
  shiftYm,
} from '../shared/aiHealthCheck';
import { CASHFLOW_TYPES } from '../shared/constants';
import type { CashFlowLog } from '../shared/types';

let n = 0;
function log(date: string, type: string, category: string, amount: number, itemName = 'x'): CashFlowLog {
  n++;
  return {
    id: `h${n}`, date, yearMonth: date.slice(0, 7), type, category, itemName, amount, currency: 'TWD', fxRate: 1,
    twdAmount: amount, source: '手機記帳', note: '', ledgerId: 'default', createdAt: '', updatedAt: '', deletedAt: null,
  } as CashFlowLog;
}
const D = CASHFLOW_TYPES.DAILY_EXPENSE;
const logs = [
  // three earlier months: 餐飲 6000, 交通 1000, salary 50000, Netflix
  ...['2026-08', '2026-09', '2026-10'].flatMap((ym) => [
    log(`${ym}-05`, CASHFLOW_TYPES.FIXED_INCOME, '薪資', 50000),
    log(`${ym}-10`, D, '餐飲', 6000),
    log(`${ym}-11`, D, '交通', 1000),
    log(`${ym}-15`, CASHFLOW_TYPES.SUBSCRIPTION, '其他', 390, 'Netflix'),
  ]),
  // November: food up 50%, new Spotify
  log('2026-11-05', CASHFLOW_TYPES.FIXED_INCOME, '薪資', 50000),
  log('2026-11-10', D, '餐飲', 9000),
  log('2026-11-11', D, '交通', 500),
  log('2026-11-15', CASHFLOW_TYPES.SUBSCRIPTION, '其他', 390, 'Netflix'),
  log('2026-11-16', CASHFLOW_TYPES.SUBSCRIPTION, '其他', 149, 'Spotify'),
];

describe('computeHealthStats', () => {
  const stats = computeHealthStats({
    logs,
    month: '2026-11',
    today: '2026-12-04',
    includeSinking: false,
    sinkingItems: [],
    budget: { limit: 12000, scope: null },
  });

  it('compares the month with the average of the 3 months before', () => {
    expect(stats).toMatchObject({ month: '2026-11', partial: false, daysElapsed: 30, entryCount: 5, income: 50000 });
    expect(stats.prev).toMatchObject({ months: 3, income: 50000 });
    expect(stats.categories[0]).toEqual({ name: '餐飲', thisMonth: 9000, avg3m: 6000, changePct: 50 });
    expect(stats.categories.find((c) => c.name === '交通')?.changePct).toBe(-50);
  });

  it('spots a new subscription and the budget use', () => {
    expect(stats.subscription).toMatchObject({ total: 539, count: 2, newItems: ['Spotify'] });
    expect(stats.budget?.limit).toBe(12000);
    expect(stats.budget!.usedPct).toBeGreaterThan(0);
  });

  it('marks the current month as partial, and has no comparison without history', () => {
    const now = computeHealthStats({ logs: [log('2026-12-02', D, '餐飲', 100)], month: '2026-12', today: '2026-12-04', includeSinking: false, sinkingItems: [] });
    expect(now).toMatchObject({ partial: true, daysElapsed: 4, daysInMonth: 31, prev: null, budget: null });
    expect(now.subscription.newItems).toEqual([]);
    expect(shiftYm('2026-01', -1)).toBe('2025-12');
  });
});

describe('server side', () => {
  it('rebuilds the stats from known fields only, and refuses an empty month', () => {
    const s = sanitizeHealthStats({
      month: '2026-11', entryCount: 3, income: 1e20, savingsRate: 33.33, secret: 'drop me',
      categories: [{ name: '餐飲\u0000', thisMonth: 10, avg3m: 5, changePct: 100, extra: 1 }],
      subscription: { newItems: ['A', 5, ''] },
    });
    expect(s).not.toHaveProperty('secret');
    expect(s.income).toBe(1e12);
    expect(s.categories[0]).toEqual({ name: '餐飲', thisMonth: 10, avg3m: 5, changePct: 100 });
    expect(s.subscription.newItems).toEqual(['A', '5']);
    expect(() => sanitizeHealthStats({ month: '2026-13', entryCount: 1 })).toThrow('月份');
    expect(() => sanitizeHealthStats({ month: '2026-11', entryCount: 0 })).toThrow('還沒有任何帳目');
  });

  it('asks the model to quote only the given numbers', () => {
    expect(buildHealthCheckSystemPrompt()).toContain('只能引用統計資料裡出現的數字');
    expect(buildHealthCheckUserText(sanitizeHealthStats({ month: '2026-11', entryCount: 1 }))).toContain('"month":"2026-11"');
  });

  it('parses the report defensively', () => {
    const r = parseHealthReport(JSON.stringify({ headline: '不錯', insights: [{ tone: 'bad', title: 'a', detail: 'b' }, {}, { tone: 'good', title: 'c', detail: 'd' }, { tone: 'warn', title: 'e', detail: 'f' }] }));
    expect(r.insights.map((i) => i.tone)).toEqual(['tip', 'good']);
    expect(() => parseHealthReport('x')).toThrow('無法解讀');
    expect(() => parseHealthReport({ headline: '', insights: [] })).toThrow('沒有寫出');
  });
});
