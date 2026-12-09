import { describe, expect, it } from 'vitest';
import { addYearsYmd, projectDividends } from '../shared/dividendForecast';
import type { AssetItem, CashFlowLog, StockTransaction } from '../shared/types';

const stamp = '2024-01-01T00:00:00Z';
const fx = { fxRates: { USD: 32 } };
const stock = (o: Partial<AssetItem> = {}): AssetItem => ({
  id: 's1', itemName: '元大台灣50', updateMode: '自動報價', majorType: '資產', subCategory: '台股', liquidity: '中',
  ticker: '0050', quantityOrAmount: 0, currency: 'TWD', unitPrice: 100, note: '', createdAt: stamp, updatedAt: stamp, ...o,
});
const account = (o: Partial<AssetItem> = {}): AssetItem => stock({
  id: 'bank', itemName: '交割戶', subCategory: '活存', ticker: '', quantityOrAmount: 1000, unitPrice: 1, isLinkedSavings: true, ...o,
});
let seq = 0;
const tx = (o: Partial<StockTransaction>): StockTransaction => ({
  id: `t${++seq}`, assetId: 's1', date: '2025-01-01', txType: 'cash_dividend', shares: 0, totalAmount: 0, fee: 0,
  note: '', createdAt: stamp, updatedAt: stamp, ...o,
});
const buy = (date: string, shares: number) => tx({ txType: 'buy', date, shares, totalAmount: shares * 100 });
const div = (date: string, totalAmount: number, o: Partial<StockTransaction> = {}) => tx({ date, totalAmount, ...o });
const run = (o: Partial<Parameters<typeof projectDividends>[0]>) => projectDividends({
  assets: [stock()], transactions: [], cashflowLogs: [], fx, fromYmd: '2026-01-01', throughYmd: '2026-12-31', ...o,
});

describe('addYearsYmd', () => {
  it('2/29 遇到非閏年改為 2/28', () => {
    expect(addYearsYmd('2024-02-29', 1)).toBe('2025-02-28');
    expect(addYearsYmd('2024-02-29', 4)).toBe('2028-02-29');
    expect(addYearsYmd('bad', 1)).toBeNull();
  });
});

describe('projectDividends', () => {
  it('季配：4 筆各平移一年，依目前持股換算', () => {
    // 股利當時持股 1,000，之後加碼到 2,000
    const history = [buy('2025-01-01', 1000), div('2025-03-15', 500), div('2025-06-15', 500), div('2025-09-15', 500), div('2025-12-15', 500), buy('2025-12-20', 1000)];
    const result = run({ transactions: history, throughYmd: '2026-12-31' });
    expect(result.map((r) => r.date)).toEqual(['2026-03-15', '2026-06-15', '2026-09-15', '2026-12-15']);
    expect(result.every((r) => r.amountNative === 500 * 2 && r.shares === 2000)).toBe(true);
  });

  it('2/29 的股利平移到 2/28', () => {
    const result = run({
      assets: [stock({ quantityOrAmount: 1000 })], transactions: [div('2024-02-29', 1000)],
      fromYmd: '2025-01-01', throughYmd: '2025-12-31',
    });
    expect(result.map((r) => r.date)).toEqual(['2025-02-28']);
  });

  it('目前持股為 0 或當時持股為 0 時不預估', () => {
    const sold = [buy('2025-01-01', 1000), div('2025-03-15', 500), tx({ txType: 'sell', date: '2025-06-01', shares: 1000, totalAmount: 100000 })];
    expect(run({ transactions: sold })).toEqual([]);
    // 當時沒有持股紀錄（期初 0、之後才買進）
    expect(run({ transactions: [div('2025-03-15', 500), buy('2025-06-01', 1000)] })).toEqual([]);
  });

  it('期初股數：只有期初與股利紀錄也能預估', () => {
    const result = run({ assets: [stock({ quantityOrAmount: 1000 })], transactions: [div('2025-03-15', 400)] });
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ date: '2026-03-15', amountNative: 400, perShareNative: 0.4, shares: 1000 });
  });

  it('已入帳去重：10 天前已有實際入帳則不列出；25 天前才有仍列出', () => {
    const base = [buy('2024-01-01', 1000), div('2025-03-15', 500)];
    expect(run({ transactions: [...base, div('2026-03-05', 500)] })).toEqual([]);
    expect(run({ transactions: [...base, div('2026-02-18', 500)] })).toHaveLength(1);
  });

  it('一對一配對：2/15 一筆實際入帳只抵銷 2/1，3/1 照常列出', () => {
    const history = [buy('2024-01-01', 1000), div('2025-02-01', 100), div('2025-03-01', 100)];
    const one = run({ transactions: [...history, div('2026-02-15', 100)] });
    expect(one.map((r) => r.date)).toEqual(['2026-03-01']);
    const two = run({ transactions: [...history, div('2026-02-15', 100), div('2026-03-03', 100)] });
    expect(two).toEqual([]);
  });

  it('範圍邊緣：範圍外 10 天的預估與範圍內的實際入帳配對，不誤抵銷範圍內另一筆', () => {
    // 預估 2025-12-22（範圍外）與 2026-01-20；實際入帳 2026-01-02 離 12/22 較近（11 天）
    const history = [buy('2023-01-01', 1000), div('2024-12-22', 100), div('2025-01-20', 100)];
    const result = run({
      transactions: [...history, div('2026-01-02', 100)], fromYmd: '2026-01-01', throughYmd: '2026-12-31',
    });
    expect(result).toHaveLength(1);
    expect(result[0].date).toBe('2026-01-20');
  });

  it('同日合併', () => {
    const result = run({ transactions: [buy('2024-01-01', 1000), div('2025-03-15', 300), div('2025-03-15', 200)] });
    expect(result).toHaveLength(1);
    expect(result[0].amountNative).toBe(500);
  });

  it('外幣以目前匯率換算 twdAmount', () => {
    const usd = stock({ id: 'us', itemName: 'VTI', ticker: 'VTI', subCategory: '美股/ETF', currency: 'USD', quantityOrAmount: 10 });
    const result = run({ assets: [usd], transactions: [div('2025-03-15', 5, { assetId: 'us' })] });
    expect(result[0]).toMatchObject({ currency: 'USD', amountNative: 5, twdAmount: 160 });
  });

  it('帳本範圍：只納入指定帳本的資產', () => {
    const other = stock({ id: 's2', ledgerId: 'other', quantityOrAmount: 1000 });
    const mine = stock({ quantityOrAmount: 1000 });
    const transactions = [div('2025-03-15', 100), div('2025-03-15', 100, { assetId: 's2' })];
    expect(run({ assets: [mine, other], transactions, ledgerId: 'default' }).map((r) => r.assetId)).toEqual(['s1']);
    expect(run({ assets: [mine, other], transactions, ledgerId: 'other' }).map((r) => r.assetId)).toEqual(['s2']);
  });

  it('入帳帳戶：同帳本活存為該帳戶，已刪除或其他帳本為 null', () => {
    const log = (id: string, linkedAccountId: string): CashFlowLog => ({
      id, source: '手機記帳', type: '被動收入', category: '股利', itemName: '股利', date: '2025-03-15', yearMonth: '2025-03',
      amount: 100, currency: 'TWD', twdAmount: 100, fxRate: 1, note: '', createdAt: stamp, updatedAt: stamp, linkedAccountId,
    });
    const assets = [stock({ quantityOrAmount: 1000 }), account(), account({ id: 'gone', deletedAt: stamp }), account({ id: 'foreign', ledgerId: 'other' })];
    const cases: Array<[string, string | null]> = [['bank', 'bank'], ['gone', null], ['foreign', null]];
    for (const [accountId, expected] of cases) {
      const result = run({
        assets, cashflowLogs: [log('cf', accountId)], transactions: [div('2025-03-15', 100, { linkedCashflowId: 'cf' })],
      });
      expect(result[0].accountId).toBe(expected);
    }
  });

  it('排除已刪除資產、觀察清單與非股票資產', () => {
    const txs = [div('2025-03-15', 100)];
    expect(run({ assets: [stock({ quantityOrAmount: 1000, deletedAt: stamp })], transactions: txs })).toEqual([]);
    expect(run({ assets: [stock({ quantityOrAmount: 1000, isWatchlist: true })], transactions: txs })).toEqual([]);
    expect(run({ assets: [stock({ quantityOrAmount: 1000, subCategory: '活存', ticker: '' })], transactions: txs })).toEqual([]);
  });
});
