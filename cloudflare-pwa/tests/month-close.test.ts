/**
 * v2.60.0 (Pkg G §6.5): 月結對帳精靈——目標月份、待確認項目、手動資產篩選、補記差額、月結紀錄、
 * 快照前置條件，以及 month_close_json 的同步、未升級偵測、JSON 備份與快照 API 的 expectedYearMonth。
 */
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computeSavingsAccountSummary } from '../shared/calculations';
import { CASHFLOW_TYPES, DEFAULT_LEDGER_ID } from '../shared/constants';
import { computeCreditCardSummary } from '../shared/creditCard';
import { todayInTimeZone } from '../shared/dates';
import {
  MONTH_CLOSE_DIFF_ITEM_NAME,
  MONTH_CLOSE_KEEP,
  monthCloseMode,
  monthCloseTargetMonth,
  mutationRecordKey,
  normalizeMonthCloseProgress,
  normalizeMonthCloseState,
  upsertMonthClose,
  validateMonthCloseStateInput,
  type MonthCloseRecord,
} from '../shared/monthClose';
import {
  countMonthClosePending,
  evaluateSnapshotReadiness,
  isMonthCloseProgressFresh,
  listStaleManualAssets,
  monthCloseDiffEntry,
  previousMonthClose,
} from '../shared/monthCloseWizard';
import type { AssetItem, CashFlowLog, InsurancePolicy, SyncMutation } from '../shared/types';
import { createApp } from '../worker/index';
import { exportFullSnapshot, importFullSnapshot, processSyncRequest } from '../worker/sync';
import type { WorkerEnv } from '../worker/types';
import { LocalFinanceDB } from '../web/src/db/localDb';
import { SyncEngine } from '../web/src/sync/syncEngine';
import { createTestD1 } from './helpers/mockD1';

function log(overrides: Partial<CashFlowLog> = {}): CashFlowLog {
  return {
    id: crypto.randomUUID(),
    date: '2026-12-10',
    yearMonth: '2026-12',
    type: CASHFLOW_TYPES.DAILY_EXPENSE,
    category: '其他',
    itemName: '雜支',
    amount: 100,
    currency: 'TWD',
    fxRate: 1,
    twdAmount: 100,
    source: '手動輸入',
    note: '',
    createdAt: '2026-12-10T01:00:00.000Z',
    updatedAt: '2026-12-10T01:00:00.000Z',
    ...overrides,
  } as CashFlowLog;
}

function asset(overrides: Partial<AssetItem> = {}): AssetItem {
  return {
    id: crypto.randomUUID(),
    updateMode: '手動快照',
    majorType: '資產',
    subCategory: '定存/現金',
    liquidity: '中流動',
    itemName: '資產',
    ticker: '',
    quantityOrAmount: 1000,
    currency: 'TWD',
    unitPrice: 1,
    note: '',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...overrides,
  };
}

function record(overrides: Partial<MonthCloseRecord> = {}): MonthCloseRecord {
  return { closedAt: '2026-12-28T10:00:00.000Z', reconciledAccounts: 2, diffTwd: 150, updatedAssets: 1, skippedSteps: [], ...overrides };
}

describe('Pkg G 目標月份', () => {
  it('25 日～月底 → 本月；1～5 日 → 上個月；6～24 日不顯示', () => {
    expect(monthCloseTargetMonth('2026-12-25')).toBe('2026-12');
    expect(monthCloseTargetMonth('2026-12-31')).toBe('2026-12');
    expect(monthCloseTargetMonth('2027-02-28')).toBe('2027-02');
    expect(monthCloseTargetMonth('2027-01-01')).toBe('2026-12');
    expect(monthCloseTargetMonth('2027-01-05')).toBe('2026-12');
    expect(monthCloseTargetMonth('2027-01-06')).toBeNull();
    expect(monthCloseTargetMonth('2026-12-24')).toBeNull();
    expect(monthCloseTargetMonth('bad')).toBeNull();
    expect(monthCloseMode('2026-12', '2026-12-31')).toBe('current');
    expect(monthCloseMode('2026-12', '2027-01-01')).toBe('previous');
  });
});

describe('Pkg G 待確認項目', () => {
  it('只算目標月份、未刪除、分類為「其他」的流水帳（不含月結補記的差額），加上衝突與被拒', () => {
    const logs = [
      log(),
      log({ type: CASHFLOW_TYPES.OTHER_INCOME }),
      log({ category: '餐飲' }),
      log({ yearMonth: '2026-11', date: '2026-11-30' }),
      log({ deletedAt: '2026-12-11T00:00:00.000Z' }),
      log({ itemName: MONTH_CLOSE_DIFF_ITEM_NAME }),
    ];
    expect(countMonthClosePending({ logs, ym: '2026-12', conflictCount: 2, rejectionCount: 1 })).toEqual({
      otherCategory: 2,
      conflicts: 2,
      rejections: 1,
      total: 5,
    });
    expect(countMonthClosePending({ logs: [], ym: '2026-12', conflictCount: -3, rejectionCount: NaN }).total).toBe(0);
  });
});

describe('Pkg G 手動資產「超過 25 天」篩選', () => {
  const today = '2026-12-27';
  it('超過 25 天才列入；活存、信用卡、自動更新與觀察清單不列；自動攤還的貸款列入並標示', () => {
    const exactly25 = asset({ itemName: '剛好 25 天', updatedAt: '2026-12-02T01:00:00.000Z' });
    const day26 = asset({ itemName: '26 天', updatedAt: '2026-12-01T01:00:00.000Z' });
    // 台灣時間 12/02 08:00 → 25 天，不列
    const tzEdge = asset({ itemName: 'UTC 前一天', updatedAt: '2026-12-01T16:30:00.000Z' });
    const reanchored = asset({ itemName: '基準日較新', updatedAt: '2026-10-01T00:00:00.000Z', balanceAnchorDate: '2026-12-20' });
    const savings = asset({ isLinkedSavings: true, subCategory: '活存' });
    const card = asset({ isCreditCard: true, majorType: '負債', subCategory: '信用卡' });
    const auto = asset({ updateMode: '自動更新', ticker: '0050' });
    const watch = asset({ isWatchlist: true });
    const deleted = asset({ deletedAt: '2026-12-01T00:00:00.000Z' });
    const loan = asset({ itemName: '房貸', updateMode: '自動更新', majorType: '負債', subCategory: '房貸餘額', isAmortizingLoan: true, balanceAnchorDate: '2026-10-01', updatedAt: '2026-10-01T00:00:00.000Z' });
    const rows = listStaleManualAssets({ assets: [exactly25, day26, tzEdge, reanchored, savings, card, auto, watch, deleted, loan], todayYmd: today });
    expect(rows.map((r) => r.asset.itemName)).toEqual(['房貸', '26 天']);
    expect(rows[0]).toMatchObject({ isAmortizingLoan: true, daysSinceUpdate: 87, lastUpdatedYmd: '2026-10-01' });
    expect(rows[1]).toMatchObject({ isAmortizingLoan: false, daysSinceUpdate: 26, linkedPolicyNames: [] });
  });

  it('有連結保單的保價金排最前；沒有保單資料時照常運作；include 可過濾', () => {
    const old = asset({ itemName: '結構型商品', updatedAt: '2026-06-01T00:00:00.000Z' });
    const cashValue = asset({ itemName: '儲蓄險保價金', subCategory: '保單(保價金)', updatedAt: '2026-11-20T00:00:00.000Z' });
    cashValue.updatedAt = '2026-11-01T00:00:00.000Z';
    const policies = [{ id: 'p1', name: '六年期儲蓄險', linkedAssetId: cashValue.id } as InsurancePolicy];
    const withPolicy = listStaleManualAssets({ assets: [old, cashValue], todayYmd: today, insurancePolicies: policies });
    expect(withPolicy.map((r) => r.asset.itemName)).toEqual(['儲蓄險保價金', '結構型商品']);
    expect(withPolicy[0].linkedPolicyNames).toEqual(['六年期儲蓄險']);
    const noPolicy = listStaleManualAssets({ assets: [old, cashValue], todayYmd: today, insurancePolicies: undefined });
    expect(noPolicy.map((r) => r.asset.itemName)).toEqual(['結構型商品', '儲蓄險保價金']);
    expect(listStaleManualAssets({ assets: [old, cashValue], todayYmd: today, include: (a) => a.id !== old.id })).toHaveLength(1);
  });
});

describe('Pkg G 補記差額', () => {
  it('活存：負差額 → 日常花費／其他支出；正差額 → 其他收入／其他；0 → 不需操作', () => {
    expect(monthCloseDiffEntry({ kind: 'savings', computed: 10_000, actual: 9_700 })).toEqual({
      type: CASHFLOW_TYPES.DAILY_EXPENSE, category: '其他', itemName: '月結對帳差額', amount: 300, diff: -300,
    });
    expect(monthCloseDiffEntry({ kind: 'savings', computed: 10_000, actual: 10_250 })).toEqual({
      type: CASHFLOW_TYPES.OTHER_INCOME, category: '其他', itemName: '月結對帳差額', amount: 250, diff: 250,
    });
    expect(monthCloseDiffEntry({ kind: 'savings', computed: 10_000, actual: 10_000 })).toBeNull();
    expect(monthCloseDiffEntry({ kind: 'savings', computed: 100.004, actual: 100, decimals: 2 })).toBeNull();
    expect(monthCloseDiffEntry({ kind: 'savings', computed: 100.5, actual: 100, decimals: 2 })?.amount).toBe(0.5);
    expect(monthCloseDiffEntry({ kind: 'savings', computed: NaN, actual: 1 })).toBeNull();
  });

  it('信用卡未繳：實際比推算多 → 漏記刷卡支出；比推算少 → 其他收入', () => {
    expect(monthCloseDiffEntry({ kind: 'credit_card', computed: 5_000, actual: 5_400 })).toMatchObject({ type: CASHFLOW_TYPES.DAILY_EXPENSE, amount: 400, diff: 400 });
    expect(monthCloseDiffEntry({ kind: 'credit_card', computed: 5_000, actual: 4_900 })).toMatchObject({ type: CASHFLOW_TYPES.OTHER_INCOME, amount: 100, diff: -100 });
  });
});

describe('Pkg G 月結紀錄', () => {
  it('只保留最近 24 個月，同月重做覆蓋', () => {
    let state = normalizeMonthCloseState(null);
    for (let i = 0; i < 30; i++) {
      const y = 2025 + Math.floor(i / 12);
      const m = (i % 12) + 1;
      state = upsertMonthClose(state, `${y}-${String(m).padStart(2, '0')}`, record({ diffTwd: i }));
    }
    const keys = Object.keys(state.closes);
    expect(keys).toHaveLength(MONTH_CLOSE_KEEP);
    expect(keys[0]).toBe('2025-07');
    expect(keys[keys.length - 1]).toBe('2027-06');
    state = upsertMonthClose(state, '2027-06', record({ diffTwd: 999, skippedSteps: [6, 2, 2, 9] }));
    expect(state.closes['2027-06']).toMatchObject({ diffTwd: 999, skippedSteps: [2, 6] });
    expect(Object.keys(state.closes)).toHaveLength(MONTH_CLOSE_KEEP);
    expect(previousMonthClose(state, '2027-06')?.ym).toBe('2027-05');
    expect(previousMonthClose(state, '2020-01')).toBeNull();
  });

  it('讀取容錯與寫入驗證', () => {
    expect(normalizeMonthCloseState('not json')).toEqual({ closes: {} });
    expect(
      normalizeMonthCloseState(JSON.stringify({ closes: { '2026-12': record({ diffTwd: -150 }), '2026-13': record(), bad: 1, '2026-11': { closedAt: 'x' } } }))
    ).toEqual({ closes: { '2026-12': record({ diffTwd: 150 }) } });
    expect(() => validateMonthCloseStateInput(null)).toThrow(/格式/);
    expect(() => validateMonthCloseStateInput({ closes: [] })).toThrow(/格式/);
    expect(() => upsertMonthClose(null, '2026-1', record())).toThrow(/月份/);
  });

  it('中途保留的進度 24 小時內有效', () => {
    const p = normalizeMonthCloseProgress({ ym: '2026-12', step: 4, skippedSteps: [1], mutationIds: ['m1', 'm1', 3], savedAt: '2026-12-27T00:00:00.000Z' });
    expect(p).toMatchObject({ ym: '2026-12', mode: 'current', step: 4, skippedSteps: [1], mutationIds: ['m1'] });
    const t = Date.parse('2026-12-27T00:00:00.000Z');
    expect(isMonthCloseProgressFresh(p, t + 23 * 3600_000)).toBe(true);
    expect(isMonthCloseProgressFresh(p, t + 24 * 3600_000)).toBe(false);
    expect(normalizeMonthCloseProgress({ ym: 'x', savedAt: '2026-12-27T00:00:00.000Z' })).toBeNull();
  });
});

describe('Pkg G 快照前置條件', () => {
  const refs = (...ids: string[]) => ids.map((mutationId) => ({ mutationId }));
  const base = { mutationIds: ['a', 'b'], syncOk: true, outbox: [], conflicts: [], rejections: [] };
  it('全部確認才可快照；失敗、衝突、拒絕、待處理依序回報原因', () => {
    expect(evaluateSnapshotReadiness(base)).toEqual({ ready: true });
    expect(evaluateSnapshotReadiness({ ...base, syncOk: false, syncError: '離線' })).toMatchObject({ ready: false, reason: 'sync_failed', message: '離線' });
    expect(evaluateSnapshotReadiness({ ...base, conflicts: refs('b'), outbox: refs('a') })).toMatchObject({ reason: 'conflict', count: 1 });
    expect(evaluateSnapshotReadiness({ ...base, rejections: refs('a', 'x') })).toMatchObject({ reason: 'rejected', count: 1 });
    expect(evaluateSnapshotReadiness({ ...base, outbox: refs('a', 'b', 'other') })).toMatchObject({ reason: 'pending', count: 2 });
    // 與本次精靈無關的待處理變更不影響
    expect(evaluateSnapshotReadiness({ ...base, outbox: refs('other'), conflicts: refs('zzz') })).toEqual({ ready: true });
  });

  it('outbox 合併後 mutationId 改變：以紀錄鍵比對，仍判定為待處理、衝突或被拒', () => {
    const tracked = { ...base, mutationIds: ['a'], recordKeys: ['asset:acc-1'] };
    const merged = [{ mutationId: 'b-merged', recordKey: 'asset:acc-1' }];
    expect(evaluateSnapshotReadiness({ ...tracked, outbox: merged })).toMatchObject({ reason: 'pending', count: 1 });
    expect(evaluateSnapshotReadiness({ ...tracked, conflicts: merged })).toMatchObject({ reason: 'conflict' });
    expect(evaluateSnapshotReadiness({ ...tracked, rejections: merged })).toMatchObject({ reason: 'rejected' });
    expect(evaluateSnapshotReadiness({ ...tracked, outbox: [{ mutationId: 'c', recordKey: 'asset:other' }] })).toEqual({ ready: true });
  });
});

/* ------------------------------------------------------------------ SyncEngine 與同步 */

const UID = 'user-month-close';

function makeFetch(db: D1Database, opts: { fail?: () => boolean } = {}): typeof fetch {
  return (async (_i: RequestInfo | URL, init?: RequestInit) => {
    if (opts.fail?.()) throw new TypeError('Failed to fetch');
    const body = JSON.parse(String(init?.body || '{}'));
    return new Response(JSON.stringify(await processSyncRequest(db, UID, body)), { status: 200 });
  }) as typeof fetch;
}

async function newEngine(db: D1Database, opts: { online?: () => boolean; fail?: () => boolean } = {}): Promise<SyncEngine> {
  const engine = new SyncEngine(new LocalFinanceDB(`mc-${crypto.randomUUID()}`), {
    isOnline: opts.online ?? (() => true),
    fetchImpl: makeFetch(db, opts),
    retryBaseDelayMs: 1,
  });
  await engine.init();
  return engine;
}

async function readiness(engine: SyncEngine, mutationIds: string[], recordKeys: string[] | undefined, result: { ok: boolean; error?: string }) {
  return evaluateSnapshotReadiness({
    mutationIds,
    recordKeys,
    syncOk: result.ok,
    syncError: result.error,
    outbox: await engine.getPendingMutationRefs(),
    conflicts: engine.getConflicts().map((c) => ({ mutationId: c.mutationId, recordKey: mutationRecordKey(c) })),
    rejections: engine.getRejections().map((r) => ({ mutationId: r.mutationId, recordKey: mutationRecordKey(r) })),
  });
}

describe('Pkg G SyncEngine', () => {
  it('精靈外對同一筆紀錄再寫一次（outbox 合併、mutationId 改變）且尚未同步：判定為待處理，不是已確認', async () => {
    const db = createTestD1();
    let offline = false;
    const engine = await newEngine(db, { online: () => !offline, fail: () => offline });
    expect((await engine.syncNow(true)).ok).toBe(true);
    const account = await engine.saveAsset({
      itemName: '中信活存', majorType: '資產', updateMode: '手動快照', subCategory: '活存', liquidity: '高流動',
      quantityOrAmount: 10_000, currency: 'TWD', unitPrice: 1, isLinkedSavings: true,
    });
    expect((await engine.syncNow()).ok).toBe(true);

    offline = true;
    const { mutationIds, recordKeys } = await engine.trackMutations(() => engine.reconcileSavingsAccount(account.id, 9_000, todayInTimeZone()));
    expect(recordKeys).toEqual([`asset:${account.id}`]);
    // 精靈外（不追蹤）改同一個帳戶：outbox 合併成一筆，保留新的 mutationId
    await engine.saveAsset({ ...engine.getSnapshot().assetItems.find((a) => a.id === account.id)!, itemName: '中信活存（改名）' });
    const pending = await engine.getPendingMutationRefs();
    expect(pending.map((m) => m.mutationId)).not.toEqual(expect.arrayContaining(mutationIds));
    expect(pending.map((m) => m.recordKey)).toContain(`asset:${account.id}`);

    // 模擬「syncNow 回 ok，但合併後的變更還沒送出」：只比對 mutationId 會誤判為已確認
    expect(await readiness(engine, mutationIds, undefined, { ok: true })).toEqual({ ready: true });
    expect(await readiness(engine, mutationIds, recordKeys, { ok: true })).toMatchObject({ ready: false, reason: 'pending' });

    offline = false;
    expect((await engine.syncNow()).ok).toBe(true);
    expect(await readiness(engine, mutationIds, recordKeys, { ok: true })).toEqual({ ready: true });
  });

  it('補記差額後推算餘額等於輸入值；直接校準與既有行為一致；信用卡補記後未繳等於輸入值', async () => {
    const db = createTestD1();
    const engine = await newEngine(db);
    expect((await engine.syncNow(true)).ok).toBe(true);
    const account = await engine.saveAsset({
      itemName: '中信活存', majorType: '資產', updateMode: '手動快照', subCategory: '活存', liquidity: '高流動',
      quantityOrAmount: 10_000, currency: 'TWD', unitPrice: 1, isLinkedSavings: true,
      balanceAnchorDate: '2026-11-01', balanceAnchorAt: '2026-11-01T00:00:00.000Z',
    });
    await engine.addCashFlow({ date: '2026-12-05', type: CASHFLOW_TYPES.DAILY_EXPENSE, category: '餐飲', itemName: '午餐', amount: 500, linkedAccountId: account.id, ledgerId: DEFAULT_LEDGER_ID });
    const summaryOf = () => {
      const snap = engine.getSnapshot();
      const acc = snap.assetItems.find((a) => a.id === account.id)!;
      return computeSavingsAccountSummary(acc, snap.cashflowLogs, snap.savingsAdjustments || [], snap.settings);
    };
    expect(summaryOf().currentBalanceNative).toBe(9_500);

    const actual = 9_120;
    const entry = monthCloseDiffEntry({ kind: 'savings', computed: summaryOf().currentBalanceNative, actual })!;
    const { mutationIds } = await engine.trackMutations(() =>
      engine.addCashFlow({ date: todayInTimeZone(), type: entry.type, category: entry.category, itemName: entry.itemName, amount: entry.amount, currency: 'TWD', linkedAccountId: account.id, ledgerId: DEFAULT_LEDGER_ID })
    );
    expect(mutationIds).toHaveLength(1);
    expect(summaryOf().currentBalanceNative).toBe(actual);

    // 直接校準：與既有的 reconcileSavingsAccount 完全相同（基準重設、差額不留紀錄）
    const logsBefore = engine.getSnapshot().cashflowLogs.length;
    await new Promise((r) => setTimeout(r, 5)); // 同一毫秒建立的紀錄會被視為校準後的紀錄
    await engine.reconcileSavingsAccount(account.id, 8_888, todayInTimeZone());
    expect(summaryOf().currentBalanceNative).toBe(8_888);
    expect(engine.getSnapshot().cashflowLogs.length).toBe(logsBefore);

    const card = await engine.saveAsset({
      updateMode: '手動快照', majorType: '負債', subCategory: '信用卡', liquidity: '負債', itemName: '國泰 CUBE',
      quantityOrAmount: 1_000, currency: 'TWD', unitPrice: 1, isCreditCard: true, creditBillingDay: 15, creditDueDay: 1,
      balanceAnchorDate: '2026-12-01', ledgerId: DEFAULT_LEDGER_ID,
    });
    const cardSummary = () => {
      const snap = engine.getSnapshot();
      return computeCreditCardSummary(snap.assetItems.find((a) => a.id === card.id)!, snap.cashflowLogs, snap.savingsAdjustments || [], snap.installmentPlans || [], snap.settings, '2026-12-27');
    };
    const cardEntry = monthCloseDiffEntry({ kind: 'credit_card', computed: cardSummary().currentBalanceNative, actual: 1_350 })!;
    expect(cardEntry.type).toBe(CASHFLOW_TYPES.DAILY_EXPENSE);
    await engine.addCashFlow({ date: '2026-12-27', type: cardEntry.type, category: '其他', itemName: cardEntry.itemName, amount: cardEntry.amount, linkedAccountId: card.id, ledgerId: DEFAULT_LEDGER_ID });
    expect(cardSummary().currentBalanceNative).toBe(1_350);
  });

  it('離線時追蹤的變更尚待處理；同步成功後全部確認；月結紀錄同步到另一台裝置；進度存在本機 kv', async () => {
    const db = createTestD1();
    let offline = false;
    const engineA = await newEngine(db, { online: () => !offline, fail: () => offline });
    expect((await engineA.syncNow(true)).ok).toBe(true);
    offline = true;
    const { mutationIds, recordKeys } = await engineA.trackMutations(async () => {
      await engineA.saveMonthCloseRecord('2026-12', record());
    });
    expect(mutationIds).toHaveLength(1);
    expect(recordKeys).toEqual(['settings:1']);
    const offlineResult = await engineA.syncNow();
    expect((await readiness(engineA, mutationIds, recordKeys, offlineResult)).ready).toBe(false);
    expect((await engineA.getPendingMutationRefs()).map((m) => m.mutationId)).toEqual(expect.arrayContaining(mutationIds));

    offline = false;
    const res = await engineA.syncNow();
    expect(res.ok).toBe(true);
    expect(await readiness(engineA, mutationIds, recordKeys, res)).toEqual({ ready: true });

    const engineB = await newEngine(db);
    expect((await engineB.syncNow(true)).ok).toBe(true);
    expect(engineB.getSnapshot().settings.monthClose).toEqual({ closes: { '2026-12': record() } });

    // 重做同一個月：覆蓋
    await engineB.saveMonthCloseRecord('2026-12', record({ diffTwd: 0, skippedSteps: [6] }));
    expect((await engineB.syncNow()).ok).toBe(true);
    expect((await exportFullSnapshot(db, UID)).settings.monthClose?.closes['2026-12']).toMatchObject({ diffTwd: 0, skippedSteps: [6] });

    // 進度：本機 kv，不同步
    expect(await engineA.getMonthCloseProgress()).toBeNull();
    await engineA.saveMonthCloseProgress({ ym: '2026-12', mode: 'current', step: 3, skippedSteps: [1], reconciledAccountIds: ['a'], diffTwd: 10, updatedAssetIds: [], mutationIds, recordKeys, savedAt: new Date().toISOString() });
    expect((await engineA.getMonthCloseProgress())?.step).toBe(3);
    expect(await engineB.getMonthCloseProgress()).toBeNull();
    await engineA.clearMonthCloseProgress();
    expect(await engineA.getMonthCloseProgress()).toBeNull();
  });
});

describe('Pkg G month_close_json 同步與備份', () => {
  const settingsMutation = (id: string, baseVersion: number | undefined, payload: Record<string, unknown>): SyncMutation => ({
    mutationId: id, entity: 'settings', op: 'upsert', recordId: '1', clientTimestamp: '2026-12-27T10:00:00Z', baseVersion, payload,
  });

  it('同步往返、舊版客戶端不覆蓋、格式錯誤拒絕、JSON 備份 merge/replace', async () => {
    const db = createTestD1();
    const initial = await exportFullSnapshot(db, UID);
    expect(initial.settings.monthClose).toEqual({ closes: {} });
    const saved = { closes: { '2026-12': record() } };
    const r1 = await processSyncRequest(db, UID, { clientEpoch: 1, mutations: [settingsMutation('m1', initial.settings.version, { ...initial.settings, monthClose: saved })] });
    expect(r1.ackedMutationIds).toContain('m1');
    const afterSave = await exportFullSnapshot(db, UID);
    expect(afterSave.settings.monthClose).toEqual(saved);

    const { monthClose: _omit, ...legacy } = afterSave.settings;
    const r2 = await processSyncRequest(db, UID, { clientEpoch: 1, mutations: [settingsMutation('m2', afterSave.settings.version, { ...legacy, monthlyDailyBudget: 41_000 })] });
    expect(r2.ackedMutationIds).toContain('m2');
    const afterLegacy = await exportFullSnapshot(db, UID);
    expect(afterLegacy.settings.monthClose).toEqual(saved);

    const r3 = await processSyncRequest(db, UID, { clientEpoch: 1, mutations: [settingsMutation('m3', afterLegacy.settings.version, { ...afterLegacy.settings, monthClose: [] })] });
    expect(r3.ackedMutationIds).not.toContain('m3');
    expect(r3.rejected[0].reason).toContain('月結');

    await importFullSnapshot(db, UID, { settings: { ...afterLegacy.settings, monthClose: undefined } }, 'merge');
    expect((await exportFullSnapshot(db, UID)).settings.monthClose).toEqual(saved);
    await importFullSnapshot(db, UID, { settings: { ...afterLegacy.settings, monthClose: { closes: {} } } }, 'replace');
    expect((await exportFullSnapshot(db, UID)).settings.monthClose).toEqual({ closes: {} });
  });

  it('未套用 0040 的資料庫：寫入月結紀錄時提示升級，未帶紀錄仍可更新其他設定', async () => {
    const db = createTestD1({ stopBefore: '0040' });
    const initial = await exportFullSnapshot(db, UID);
    const rFail = await processSyncRequest(db, UID, {
      clientEpoch: 1,
      mutations: [settingsMutation('m-unmigrated', initial.settings.version, { ...initial.settings, taxProfile: {}, insurancePolicies: [], monthClose: { closes: { '2026-12': record() } } })],
    });
    expect(rFail.rejected[0]?.reason).toContain('月結紀錄');
    const rOk = await processSyncRequest(db, UID, {
      clientEpoch: 1,
      mutations: [settingsMutation('m-ok', initial.settings.version, { ...initial.settings, taxProfile: {}, insurancePolicies: [], monthClose: { closes: {} }, monthlyDailyBudget: 47_000 })],
    });
    expect(rOk.ackedMutationIds).toContain('m-ok');
  });
});

describe('Pkg G 快照 API 的 expectedYearMonth', () => {
  const BASE = 'https://finance.example.com';
  const app = createApp();
  let db: D1Database;
  let env: WorkerEnv;
  let cookie = '';

  const call = (body?: unknown) =>
    app.request(
      BASE + '/api/automation/snapshot',
      { method: 'POST', headers: { 'content-type': 'application/json', cookie, origin: BASE }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) },
      env
    );
  const rows = async () => (await db.prepare('SELECT year_month FROM networth_history ORDER BY year_month').all<{ year_month: string }>()).results.map((r) => r.year_month);

  beforeEach(async () => {
    db = createTestD1();
    env = { DB: db, SETUP_SECRET: 'test-bootstrap-secret-123', APP_TIMEZONE: 'Asia/Taipei' } as WorkerEnv;
    const res = await app.request(
      BASE + '/api/auth/setup',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ setupSecret: 'test-bootstrap-secret-123', password: 'StrongPassword!2026' }) },
      env
    );
    expect(res.status).toBe(200);
    cookie = `pf_session=${/pf_session=([^;]+)/.exec(res.headers.get('set-cookie') || '')![1]}`;
    // 台灣時間 2027-01-01 00:30（UTC 2026-12-31 16:30）：已跨月底
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-31T16:30:00.000Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('原入口省略月份時行為不變', async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, yearMonth: '2027-01' });
    expect(await rows()).toEqual(['2027-01']);
  });

  it('精靈傳入的月份與伺服器的台灣時間月份不符：回報月份不符且不寫入快照', async () => {
    const res = await call({ expectedYearMonth: '2026-12' });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ ok: false, code: 'month_mismatch', yearMonth: '2027-01', expectedYearMonth: '2026-12' });
    expect(await rows()).toEqual([]);
  });

  it('月份相符時寫入；格式錯誤時拒絕', async () => {
    expect((await call({ expectedYearMonth: '2027-1' })).status).toBe(400);
    expect(await rows()).toEqual([]);
    const ok = await call({ expectedYearMonth: '2027-01' });
    expect(ok.status).toBe(200);
    expect(await rows()).toEqual(['2027-01']);
  });
});
