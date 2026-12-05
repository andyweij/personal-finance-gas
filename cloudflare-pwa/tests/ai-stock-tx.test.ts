import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import {
  computeStockScreenshotAmounts, matchStockScreenshotHoldings, normalizeBrokerDate, parseStockScreenshot,
  stockScreenshotCurrency, tickerForNewHolding,
} from '../shared/aiStockTx';
import type { AssetItem, StockTransactionType } from '../shared/types';
import { LocalFinanceDB } from '../web/src/db/localDb';
import { SyncEngine } from '../web/src/sync/syncEngine';
import { normalizeMarketTicker } from '../worker/market';
import { processSyncRequest } from '../worker/sync';
import { createTestD1 } from './helpers/mockD1';

const stamp = '2026-01-01T00:00:00Z';
const asset = (id: string, ticker: string, currency: string): AssetItem => ({
  id, ticker, itemName: ticker, currency, quantityOrAmount: 0, unitPrice: 0, updateMode: '自動更新',
  majorType: '資產', subCategory: '其他資產', liquidity: '高流動', note: '', createdAt: stamp, updatedAt: stamp,
});

describe('券商截圖草稿', () => {
  it.each([
    ['113/12/04', '2024-12-04'], ['民國 113年2月29日', '2024-02-29'],
    ['2025.2.9', '2025-02-09'], ['114/02/29', ''], ['12/04', ''], ['24/12/04', ''],
  ])('normalizes %s without guessing missing dates', (raw, expected) => {
    expect(normalizeBrokerDate(raw)).toBe(expected);
  });

  it.each([
    ['buy', 100, 10000, 20, 30, 10020, 100],
    ['sell', 100, 10000, 20, 30, 9950, 100],
    ['cash_dividend', 25, 5000, 10, 50, 4940, 0],
    ['stock_dividend', 25, null, 0, 0, 0, 25],
  ] as const)('computes %s and stores combined fee and tax', (txType, shares, grossAmount, fee, tax, totalAmount, finalShares) => {
    expect(computeStockScreenshotAmounts({ txType, shares, grossAmount, fee, tax })).toEqual({
      txType, shares: finalShares, totalAmount, fee: fee + tax,
    });
  });

  it('rejects an unknown gross or costs exceeding a cash payout', () => {
    expect(() => computeStockScreenshotAmounts({ txType: 'sell', shares: 1, grossAmount: null, fee: 2, tax: 0 })).toThrow();
    expect(() => computeStockScreenshotAmounts({ txType: 'cash_dividend', shares: null, grossAmount: 10, fee: 4, tax: 8 })).toThrow();
  });

  it('matches ticker formats without crossing markets and preserves UK and JP quote symbols', () => {
    const holdings = [asset('tw', '2330.TWO', 'TWD'), asset('jp', '2330.T', 'JPY'), asset('us', 'brk.b', 'USD'),
      asset('uk', 'VOD.L', 'GBP'), { ...asset('watch', '2330', 'TWD'), isWatchlist: true }];
    expect(matchStockScreenshotHoldings('2330', 'TW', holdings).map((a) => a.id)).toEqual(['tw']);
    expect(matchStockScreenshotHoldings('NYSE:BRK-B', 'US', holdings).map((a) => a.id)).toEqual(['us']);
    expect(matchStockScreenshotHoldings('VOD.L', 'UK', holdings).map((a) => a.id)).toEqual(['uk']);
    expect(matchStockScreenshotHoldings('2330.T', 'JP', holdings).map((a) => a.id)).toEqual(['jp']);
    expect(tickerForNewHolding('vod', 'UK')).toBe('VOD.L');
    expect(stockScreenshotCurrency('JP')).toBe('JPY');
    expect(normalizeMarketTicker('VOD.L', { currency: 'GBP' })?.yahooSymbol).toBe('VOD.L');
    expect(normalizeMarketTicker('7203.T', { currency: 'JPY' })?.yahooSymbol).toBe('7203.T');
  });

  it('keeps only raw transaction fields and normalizes Taiwan lots deterministically', () => {
    const result = parseStockScreenshot(JSON.stringify({ transactions: [
      { ticker: '００５０', market: 'TW', txType: 'buy', shares: 2, shareUnit: 'tw_lot', grossAmount: 88000, date: '113/12/04',
        currency: 'TWD', holderName: 'private', totalAmount: 100000 },
      { ticker: 'AAPL', market: 'US', txType: 'cash_dividend', grossAmount: null, accountNumber: '0001' },
      {},
    ] }));
    expect(result).toEqual([
      { ticker: '0050', market: 'TW', txType: 'buy', shares: 2000, grossAmount: 88000, date: '113/12/04', currency: 'TWD', fee: null, tax: null },
      { ticker: 'AAPL', market: 'US', txType: 'cash_dividend', shares: null, grossAmount: null, date: '', currency: null, fee: null, tax: null },
    ]);
  });
});

describe('券商截圖入帳', () => {
  it('saves a new holding, stock transaction and optional savings entry as one synced group', async () => {
    const db = createTestD1();
    await db.prepare(`INSERT INTO users (id, username, password_hash, password_salt, created_at, updated_at)
      VALUES ('broker', 'broker', '', '', ?, ?)`).bind(stamp, stamp).run();
    const engine = new SyncEngine(new LocalFinanceDB(`brokerage-${crypto.randomUUID()}`), {
      isOnline: () => true,
      fetchImpl: (async (_url: RequestInfo | URL, init?: RequestInit) => new Response(JSON.stringify(
        await processSyncRequest(db, 'broker', JSON.parse(String(init?.body || '{}')))
      ), { status: 200 })) as typeof fetch,
    });
    await engine.init();
    const bank = await engine.saveAsset({
      itemName: '股票活存', isLinkedSavings: true, quantityOrAmount: 100000, currency: 'TWD',
    });
    await engine.syncNow();
    const add = (txType: StockTransactionType) => engine.addStockTransaction({
      assetId: '', date: '2026-12-04', txType, shares: 10, totalAmount: 10020, fee: 20,
      syncToCashflow: true, linkedAccountId: bank.id,
      screenshot: { currency: 'TWD', newHolding: { ticker: '2330.TW', name: '台積電', market: 'TW' } },
    });
    await expect(add('sell')).rejects.toThrow('超過目前持有股數');
    expect(engine.getSnapshot().assetItems.filter((item) => item.ticker)).toHaveLength(0);
    const result = await add('buy');
    const created = engine.getSnapshot().assetItems.find((item) => item.id === result.tx.assetId);
    expect(created).toMatchObject({ ticker: '2330.TW', currency: 'TWD', quantityOrAmount: 0 });
    expect(result.cashflow).toMatchObject({ linkedAccountId: bank.id, amount: 10020 });
    expect(result.tx.linkedCashflowId).toBe(result.cashflow?.id);
    await expect(add('buy')).rejects.toThrow('同代號');
    await engine.syncNow();
    expect(await db.prepare('SELECT COUNT(*) AS n FROM asset_items WHERE ticker = ?').bind('2330.TW').first())
      .toEqual({ n: 1 });
    expect(await db.prepare('SELECT asset_id, linked_cashflow_id, total_amount FROM stock_transactions').first())
      .toEqual({ asset_id: result.tx.assetId, linked_cashflow_id: result.cashflow?.id, total_amount: 10020 });
    expect(await db.prepare('SELECT amount FROM cashflow_logs WHERE id = ?').bind(result.cashflow?.id).first())
      .toEqual({ amount: 10020 });
    await engine.destroy();
  });
});
