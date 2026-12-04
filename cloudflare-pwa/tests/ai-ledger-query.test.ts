// v2.18.0: 問問帳本 —— AI 只給查詢條件，金額由 runLedgerQuery 在本機加總
import { describe, expect, it } from 'vitest';
import {
  buildLedgerQuerySystemPrompt,
  normalizeLedgerQuery,
  parseLedgerQuery,
  runLedgerQuery,
  sanitizeLedgerQuestion,
  type LedgerQuery,
} from '../shared/aiLedgerQuery';
import { CASHFLOW_TYPES } from '../shared/constants';
import type { CashFlowLog } from '../shared/types';

const cats = {
  [CASHFLOW_TYPES.DAILY_EXPENSE]: ['餐飲', '交通', '其他'],
  [CASHFLOW_TYPES.FIXED_INCOME]: ['薪資'],
};
const ctx = { today: '2026-12-04', categoriesByType: cats, accounts: [{ id: 'card-1', name: '中信卡' }] };

let n = 0;
function log(p: Partial<CashFlowLog>): CashFlowLog {
  n++;
  return {
    id: `l${n}`,
    date: '2026-12-01',
    yearMonth: (p.date || '2026-12-01').slice(0, 7),
    type: CASHFLOW_TYPES.DAILY_EXPENSE,
    category: '餐飲',
    itemName: '午餐',
    amount: 100,
    currency: 'TWD',
    fxRate: 1,
    twdAmount: p.amount ?? 100,
    source: '手機記帳',
    note: '',
    linkedAccountId: null,
    ledgerId: 'default',
    createdAt: `2026-12-01T00:00:${String(n).padStart(2, '0')}Z`,
    updatedAt: '2026-12-01T00:00:00Z',
    deletedAt: null,
    ...p,
  } as CashFlowLog;
}

const logs = [
  log({ date: '2025-03-02', category: '交通', itemName: '中油加油', amount: 1500 }),
  log({ date: '2025-07-10', category: '其他', itemName: '汽車保養', amount: 4200, linkedAccountId: 'card-1' }),
  log({ date: '2025-08-01', category: '交通', itemName: '捷運', amount: 30 }),
  log({ date: '2025-09-09', category: '其他', itemName: '繳費', note: '牌照稅', amount: 7120 }),
  log({ date: '2026-12-01', itemName: '午餐', amount: 120 }),
  log({ date: '2026-12-03', itemName: '燒肉', amount: 1200 }),
  log({ date: '2026-11-05', type: CASHFLOW_TYPES.FIXED_INCOME, category: '薪資', itemName: '薪水', amount: 50000 }),
  log({ date: '2026-11-20', itemName: '晚餐', amount: 300 }),
  log({ date: '2026-12-02', itemName: '別本帳', amount: 999, ledgerId: 'other' }),
];
const scope = { ledgerScope: 'default', accountNameById: new Map([['card-1', '中信卡']]) };

const q = (over: Partial<LedgerQuery>): LedgerQuery => ({
  title: 't', dateFrom: null, dateTo: null, types: [], categories: [], keywords: [], accountId: null, accountName: null,
  minAmount: null, maxAmount: null, metric: 'expense', groupBy: 'none', sort: 'date', warnings: [], ...over,
});

describe('runLedgerQuery', () => {
  it('adds up keyword matches (any keyword) in a date range, in the active ledger only', () => {
    const r = runLedgerQuery(logs, q({ dateFrom: '2025-01-01', dateTo: '2025-12-31', keywords: ['加油', '保養', '牌照稅'] }), scope);
    expect(r.count).toBe(3);
    expect(r.value).toBe(1500 + 4200 + 7120);
  });

  it('filters by category and month, and groups', () => {
    const r = runLedgerQuery(logs, q({ dateFrom: '2026-12-01', dateTo: '2026-12-04', categories: ['餐飲'] }), scope);
    expect(r.value).toBe(1320);
    const g = runLedgerQuery(logs, q({ groupBy: 'month', categories: ['餐飲'] }), scope);
    expect(g.groups.map((x) => x.key)).toEqual(['2026-12', '2026-11']);
  });

  it('computes net (income − spending) and counts', () => {
    const net = runLedgerQuery(logs, q({ dateFrom: '2026-11-01', dateTo: '2026-12-31', metric: 'net' }), scope);
    expect(net.value).toBe(50000 - 300 - 120 - 1200);
    expect(runLedgerQuery(logs, q({ metric: 'count', categories: ['交通'] }), scope).value).toBe(2);
    expect(runLedgerQuery(logs, q({ metric: 'income' }), scope).value).toBe(50000);
  });

  it('sorts by amount for "the biggest", and filters by account and amount range', () => {
    const big = runLedgerQuery(logs, q({ sort: 'amount' }), scope);
    expect(big.items[0].itemName).toBe('繳費');
    expect(runLedgerQuery(logs, q({ accountId: 'card-1', groupBy: 'account' }), scope).groups).toEqual([
      { key: '中信卡', total: 4200, count: 1 },
    ]);
    expect(runLedgerQuery(logs, q({ minAmount: 1000, maxAmount: 5000 }), scope).count).toBe(3);
  });
});

describe('normalizeLedgerQuery', () => {
  it('keeps only real categories, accounts and types; fixes dates and ranges', () => {
    const r = normalizeLedgerQuery(
      {
        title: '去年車子相關支出',
        dateFrom: '2025-12-31',
        dateTo: '2025-01-01',
        types: ['日常花費', '亂寫'],
        categories: ['交通', '汽車'],
        keywords: ['加油', '加油', ' 保養 '],
        account: '玉山卡',
        minAmount: 500,
        maxAmount: 100,
        metric: 'oops',
        groupBy: 'category',
        sort: 'amount',
      },
      ctx
    );
    expect(r).toMatchObject({
      dateFrom: '2025-01-01',
      dateTo: '2025-12-31',
      types: ['日常花費'],
      categories: ['交通'],
      keywords: ['加油', '保養'],
      accountId: null,
      minAmount: 100,
      maxAmount: 500,
      metric: 'expense',
      groupBy: 'category',
      sort: 'amount',
    });
    expect(r.warnings.join()).toMatch(/汽車.*玉山卡|玉山卡/);
    expect(normalizeLedgerQuery({ account: '中信卡', dateFrom: '2025-02-30' }, ctx)).toMatchObject({ accountId: 'card-1', dateFrom: null });
  });
});

describe('request, prompt and parsing', () => {
  it('validates the question and reuses the quick-entry context checks', () => {
    expect(() => sanitizeLedgerQuestion({ question: '', context: { today: '2026-12-04' } })).toThrow('請輸入');
    expect(() => sanitizeLedgerQuestion({ question: 'x'.repeat(201), context: { today: '2026-12-04' } })).toThrow('太長');
    expect(() => sanitizeLedgerQuestion({ question: '花多少', context: { today: 'bad' } })).toThrow('日期');
    expect(sanitizeLedgerQuestion({ question: ' 這個月吃飯花多少 ', context: { today: '2026-12-04', categoriesByType: cats } }).question).toBe(
      '這個月吃飯花多少'
    );
  });

  it('tells the model not to do the math, and lists the categories', () => {
    const p = buildLedgerQuerySystemPrompt({ today: '2026-12-04', categoriesByType: cats, accounts: [{ name: '中信卡', kind: '信用卡' }] });
    expect(p).toContain('不要計算');
    expect(p).toContain('餐飲、交通、其他');
    expect(p).toContain('中信卡（信用卡）');
  });

  it('parses defensively', () => {
    expect(() => parseLedgerQuery('nope')).toThrow('無法解讀');
    const r = parseLedgerQuery(JSON.stringify({ title: 'x', keywords: Array.from({ length: 40 }, (_, i) => `k${i}`), metric: 'expense' }));
    expect(r.keywords).toHaveLength(20);
    expect(r.dateFrom).toBeNull();
  });
});
