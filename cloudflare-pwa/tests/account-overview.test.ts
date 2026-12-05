/**
 * v2.35.0 (Pkg B)：現金與活存帳戶詳細頁的純函式。
 */
import { describe, expect, it } from 'vitest';
import { buildAccountOverview, listAccountActivity, listCashAccounts, summarizeCashAccounts, upcomingForAccount } from '../shared/accountOverview';
import { computeAssetEffectiveTwdValue, computeSavingsAccountSummary } from '../shared/calculations';
import type { AssetItem, CashFlowLog, Ledger, SavingsAdjustment } from '../shared/types';
import { createDefaultLedger, createEmptySnapshot } from '../web/src/db/localDb';

const TODAY = '2026-12-15';
const stamp = '2026-11-01T00:00:00.000Z';

function asset(over: Partial<AssetItem>): AssetItem {
  return {
    id: 'x', itemName: '帳戶', updateMode: '手動快照', majorType: '資產', subCategory: '活存', liquidity: '高流動',
    ticker: '', quantityOrAmount: 0, currency: 'TWD', unitPrice: 1, note: '', createdAt: stamp, updatedAt: stamp, ...over,
  };
}

function log(over: Partial<CashFlowLog>): CashFlowLog {
  return {
    id: `log-${Math.random()}`, date: '2026-12-10', yearMonth: '2026-12', type: '日常花費', category: '餐飲', itemName: '午餐',
    amount: 100, currency: 'TWD', fxRate: 1, twdAmount: 100, source: '手機記帳', note: '',
    createdAt: '2026-12-10T04:00:00.000Z', updatedAt: stamp, ...over,
  };
}

function adj(over: Partial<SavingsAdjustment>): SavingsAdjustment {
  return {
    id: `adj-${Math.random()}`, accountId: 'twd', date: '2026-12-05', amount: 1000, twdAmount: 1000, note: '',
    createdAt: '2026-12-05T04:00:00.000Z', updatedAt: stamp, ...over,
  };
}

function fixture() {
  const snap = createEmptySnapshot();
  snap.settings.usdTwdRate = 32;
  snap.settings.fxRates = { ...(snap.settings.fxRates || {}), JPY: 0.215 };
  const indep: Ledger = { ...createDefaultLedger(), id: 'trip', name: '旅遊', includeInNetWorth: false };
  snap.ledgers = [createDefaultLedger(), indep];
  snap.assetItems = [
    asset({ id: 'twd', itemName: '中信活存', isLinkedSavings: true, isDefaultSavings: true, quantityOrAmount: 10000,
      balanceAnchorDate: '2026-12-01', balanceAnchorAt: '2026-12-01T00:00:00.000Z', sortOrder: 2 }),
    asset({ id: 'jpy', itemName: '日幣活存', isLinkedSavings: true, currency: 'JPY', quantityOrAmount: 100000,
      balanceAnchorDate: '2026-12-01', balanceAnchorAt: '2026-12-01T00:00:00.000Z', sortOrder: 1 }),
    asset({ id: 'td', itemName: '台銀定存', subCategory: '定存/現金', quantityOrAmount: 300000, sortOrder: 0 }),
    asset({ id: 'trip-cash', itemName: '旅費', subCategory: '定存/現金', quantityOrAmount: 5000, ledgerId: 'trip' }),
    asset({ id: 'stock', itemName: '0050', subCategory: '台股', ticker: '0050', unitPrice: 180, quantityOrAmount: 10 }),
    asset({ id: 'card', itemName: '卡', majorType: '負債', subCategory: '信用卡', isCreditCard: true, quantityOrAmount: 0 }),
  ];
  snap.cashflowLogs = [
    log({ id: 'lunch', linkedAccountId: 'twd', twdAmount: 300, amount: 300 }),
    log({ id: 'salary', linkedAccountId: 'twd', type: '其他收入', category: '獎金', itemName: '獎金', amount: 5000, twdAmount: 5000,
      date: '2026-12-12', createdAt: '2026-12-12T04:00:00.000Z' }),
    log({ id: 'old', linkedAccountId: 'twd', date: '2026-11-20', yearMonth: '2026-11', twdAmount: 999, amount: 999,
      createdAt: '2026-11-20T04:00:00.000Z' }),
    log({ id: 'ramen', linkedAccountId: 'jpy', currency: 'JPY', amount: 1200, twdAmount: 258 }),
  ];
  snap.savingsAdjustments = [
    adj({ id: 'dep', accountId: 'twd', amount: 2000, twdAmount: 2000 }),
    adj({ id: 'xfer', accountId: 'twd', amount: -1500, twdAmount: -1500, transferGroupId: 'g1', date: '2026-12-08',
      createdAt: '2026-12-08T04:00:00.000Z' }),
  ];
  return snap;
}

describe('buildAccountOverview', () => {
  it('lists only cash accounts in scope: linked savings first, then cash-like, each by sort order', () => {
    const snap = fixture();
    expect(listCashAccounts(snap, 'net_worth').map((a) => a.id)).toEqual(['jpy', 'twd', 'td']);
    expect(listCashAccounts(snap, 'all').map((a) => a.id)).toEqual(['jpy', 'twd', 'td', 'trip-cash']);
    expect(listCashAccounts(snap, 'trip').map((a) => a.id)).toEqual(['trip-cash']);
  });

  it('uses the existing balance calculations', () => {
    const snap = fixture();
    const overview = buildAccountOverview(snap, 'net_worth', TODAY);
    const twd = overview.rows.find((r) => r.account.id === 'twd')!;
    const twdSummary = computeSavingsAccountSummary(snap.assetItems[0], snap.cashflowLogs, snap.savingsAdjustments, snap.settings);
    expect(twd.balanceNative).toBe(twdSummary.currentBalanceNative);
    expect(twd.balanceNative).toBe(10000 - 300 + 5000 + 2000 - 1500);
    const jpy = overview.rows.find((r) => r.account.id === 'jpy')!;
    expect(jpy.balanceNative).toBe(98800);
    expect(jpy.balanceTwd).toBe(Math.round(98800 * 0.215));
    const td = overview.rows.find((r) => r.account.id === 'td')!;
    expect(td.kind).toBe('cash_like');
    expect(td.balanceNative).toBe(300000);
    expect(td.balanceTwd).toBe(computeAssetEffectiveTwdValue(snap.assetItems[2], snap.settings));
    expect(td.monthInNative).toBeNull();
  });

  it('sums by currency and in TWD', () => {
    const overview = buildAccountOverview(fixture(), 'net_worth', TODAY);
    expect(overview.byCurrency).toEqual([
      { currency: 'TWD', totalNative: 315200, totalTwd: 315200 },
      { currency: 'JPY', totalNative: 98800, totalTwd: 21242 },
    ]);
    expect(overview.totalTwd).toBe(315200 + 21242);
    expect(summarizeCashAccounts(fixture(), 'net_worth')).toEqual({ count: 3, totalTwd: overview.totalTwd });
  });

  it('counts this month in and out (including transfers) and the last activity date', () => {
    const row = buildAccountOverview(fixture(), 'net_worth', TODAY).rows.find((r) => r.account.id === 'twd')!;
    expect(row.monthInNative).toBe(5000 + 2000);
    expect(row.monthOutNative).toBe(300 + 1500);
    expect(row.lastActivityDate).toBe('2026-12-12');
  });

  it('flags a projected shortfall from the 30-day forecast', () => {
    const snap = fixture();
    snap.recurringItems = [{
      id: 'rent', itemName: '房租', category: '居住', type: '固定支出', amount: 20000, currency: 'TWD',
      cycle: '月繳', billingSpec: '', status: '啟用', postDay: 20, linkedAccountId: 'twd', note: '', createdAt: stamp, updatedAt: stamp,
    }];
    const row = buildAccountOverview(snap, 'net_worth', TODAY).rows.find((r) => r.account.id === 'twd')!;
    expect(row.lowestIn30DaysNative).toBe(15200 - 20000);
    expect(row.lowestDate).toBe('2026-12-20');
    expect(row.shortfallNative).toBe(4800);
    expect(upcomingForAccount(snap, snap.assetItems[0], TODAY).map((u) => u.date)).toEqual(['2026-12-20']);
    expect(upcomingForAccount(snap, snap.assetItems[2], TODAY)).toEqual([]);
  });
});

describe('listAccountActivity', () => {
  it('lists cash flows and adjustments newest first with the balance after each', () => {
    const rows = listAccountActivity(fixture(), 'twd', null);
    expect(rows.map((r) => [r.kind === 'cashflow' ? r.log.id : r.adjustment.id, r.signedNative, r.balanceAfterNative])).toEqual([
      ['salary', 5000, 15200],
      ['lunch', -300, 10200],
      ['xfer', -1500, 10500],
      ['dep', 2000, 12000],
      ['old', -999, null],
    ]);
    const xfer = rows.find((r) => r.kind === 'adjustment' && r.adjustment.id === 'xfer');
    expect(xfer && xfer.kind === 'adjustment' && xfer.isTransfer).toBe(true);
    expect(rows.find((r) => r.kind === 'cashflow' && r.log.id === 'old')?.affectsBalance).toBe(false);
  });

  it('walking back from the oldest affecting entry reaches the anchor balance', () => {
    const rows = listAccountActivity(fixture(), 'twd', null).filter((r) => r.affectsBalance);
    const oldest = rows[rows.length - 1];
    expect((oldest.balanceAfterNative ?? 0) - oldest.signedNative).toBe(10000);
  });

  it('respects the same-day anchor time', () => {
    const snap = fixture();
    snap.cashflowLogs.push(
      log({ id: 'before-anchor', linkedAccountId: 'twd', date: '2026-12-01', createdAt: '2026-11-30T20:00:00.000Z' }),
      log({ id: 'after-anchor', linkedAccountId: 'twd', date: '2026-12-01', createdAt: '2026-12-01T08:00:00.000Z' }),
    );
    const rows = listAccountActivity(snap, 'twd', '2026-12');
    expect(rows.find((r) => r.kind === 'cashflow' && r.log.id === 'after-anchor')?.affectsBalance).toBe(true);
    expect(rows.find((r) => r.kind === 'cashflow' && r.log.id === 'before-anchor')?.affectsBalance).toBe(false);
  });

  it('filters by month without changing balances, uses native amounts for foreign accounts, and ignores non-linked accounts', () => {
    const snap = fixture();
    expect(listAccountActivity(snap, 'twd', '2026-11').map((r) => r.balanceAfterNative)).toEqual([null]);
    expect(listAccountActivity(snap, 'twd', '2026-12')[0].balanceAfterNative).toBe(15200);
    expect(listAccountActivity(snap, 'jpy', '2026-12')).toMatchObject([{ signedNative: -1200, balanceAfterNative: 98800 }]);
    expect(listAccountActivity(snap, 'td', null)).toEqual([]);
    expect(listAccountActivity(snap, 'missing', null)).toEqual([]);
  });
});
