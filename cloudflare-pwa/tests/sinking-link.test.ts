/**
 * v2.5.0：「稅金與大額」對應攤提（migration 0028 cashflow_logs.sinking_item_id）、
 * 沒有對應攤提的大額支出當月計入，以及攤提進度（已預留／到期、尚未攤完）。
 */
import { describe, expect, it } from 'vitest';
import { computeBudgetUsage } from '../shared/budget';
import {
  aggregatePeriodMetrics,
  computeOverviewBreakdownGroups,
  computeSinkingReserveForMonth,
  resolveSinkingItemForLog,
  SINKING_LINK_NONE,
} from '../shared/calculations';
import { getSinkingProgress } from '../shared/sinkingProgress';
import type { CashFlowLog, SinkingFundItem } from '../shared/types';
import { validateCashFlowInput } from '../shared/validation';
import { runMonthEndSnapshotD1 } from '../worker/automation';
import { exportFullSnapshot, importFullSnapshot, processSyncRequest } from '../worker/sync';
import { createTestD1 } from './helpers/mockD1';

function sinking(extra: Partial<SinkingFundItem> = {}): SinkingFundItem {
  return {
    id: 'sf-tax',
    itemName: '所得稅',
    category: '所得稅',
    totalAmount: 36000,
    months: 12,
    dueNote: '',
    status: '啟用',
    note: '',
    startYm: '2026-06',
    repeatYearly: true,
    fundKind: 'save_first',
    createdAt: '2026-06-01T00:00:00Z',
    updatedAt: '2026-06-01T00:00:00Z',
    ...extra,
  };
}

let seq = 0;
function tax(amount: number, extra: Partial<CashFlowLog> = {}): CashFlowLog {
  seq += 1;
  return {
    id: `cf-${seq}`,
    date: '2026-12-10',
    yearMonth: '2026-12',
    type: '稅金與大額',
    category: '其他',
    itemName: '大額支出',
    amount,
    currency: 'TWD',
    fxRate: 1,
    twdAmount: amount,
    source: '手機記帳',
    note: '',
    createdAt: '2026-12-10T00:00:00Z',
    updatedAt: '2026-12-10T00:00:00Z',
    ...extra,
  };
}

describe('對應攤提的規則', () => {
  const items = [sinking(), sinking({ id: 'sf-car', itemName: '牌照稅', status: '停用' })];

  it('明確連結 > 明確不對應 > 舊紀錄依名稱比對', () => {
    expect(resolveSinkingItemForLog(tax(1, { sinkingItemId: 'sf-tax' }), items)?.id).toBe('sf-tax');
    expect(resolveSinkingItemForLog(tax(1, { sinkingItemId: SINKING_LINK_NONE, itemName: '所得稅' }), items)).toBeNull();
    expect(resolveSinkingItemForLog(tax(1, { itemName: '2026 所得稅補繳' }), items)?.id).toBe('sf-tax');
    expect(resolveSinkingItemForLog(tax(1, { itemName: '筆電' }), items)).toBeNull();
  });

  it('停用或已刪除的攤提不算對應', () => {
    expect(resolveSinkingItemForLog(tax(1, { sinkingItemId: 'sf-car' }), items)).toBeNull();
    expect(resolveSinkingItemForLog(tax(1, { itemName: '牌照稅' }), items)).toBeNull();
    expect(resolveSinkingItemForLog(tax(1, { sinkingItemId: 'sf-tax' }), [sinking({ deletedAt: '2026-12-01' })])).toBeNull();
  });

  it('驗證：只有「稅金與大額」會保留對應', () => {
    const base = { date: '2026-12-10', amount: 100, currency: 'TWD', sinkingItemId: 'sf-tax' };
    expect(validateCashFlowInput({ ...base, type: '稅金與大額' }).sinkingItemId).toBe('sf-tax');
    expect(validateCashFlowInput({ ...base, type: '日常花費' }).sinkingItemId).toBeNull();
    expect(validateCashFlowInput({ ...base, type: '稅金與大額', sinkingItemId: '' }).sinkingItemId).toBeNull();
  });
});

describe('月度總支出：沒有對應攤提的大額支出當月計入', () => {
  const items = [sinking()];
  const ym = '2026-12';
  const reserve = computeSinkingReserveForMonth(items, ym); // 3,000
  const logs = [
    tax(30000, { sinkingItemId: 'sf-tax' }), // covered by the reserve
    tax(42000, { itemName: '筆電', sinkingItemId: SINKING_LINK_NONE }), // no 攤提 → this month
    { ...tax(500), type: '日常花費' },
  ];

  it('有傳攤提清單：提撥 ＋ 未對應的大額', () => {
    const m = aggregatePeriodMetrics(logs, reserve, true, items);
    expect(reserve).toBe(3000);
    expect(m.taxLargeUncovered).toBe(42000);
    expect(m.totalConsumption).toBe(500 + 3000 + 42000);
    expect(m.taxLargeActual).toBe(72000);
  });

  it('沒傳攤提清單：維持舊算法（只用提撥）', () => {
    const m = aggregatePeriodMetrics(logs, reserve, true);
    expect(m.totalConsumption).toBe(500 + 3000);
  });

  it('不用攤提的帳本：照實際支出計算', () => {
    expect(aggregatePeriodMetrics(logs, 0, false, items).totalConsumption).toBe(500 + 72000);
  });

  it('預算池「依每月提撥額」：未對應的大額另列一項', () => {
    const m = aggregatePeriodMetrics(logs, reserve, true, items);
    const u = computeBudgetUsage(m, { subscription: false, fixedExpense: false, sinking: 'reserve' });
    expect(u.parts.map((p) => [p.label, p.amount])).toEqual([
      ['日常', 500],
      ['攤提', 3000],
      ['大額', 42000],
    ]);
  });

  it('總覽大項統計：當月金額包含未對應的大額，並列成一個子項', () => {
    const monthly = aggregatePeriodMetrics(logs, reserve, true, items);
    const yearly = aggregatePeriodMetrics(logs, 0, false);
    const group = computeOverviewBreakdownGroups(logs, logs, items, monthly, yearly, ym).find((g) => g.key === 'sinking_tax');
    expect(group?.monthlyAmount).toBe(45000);
    const uncovered = group?.children.find((c) => c.label.includes('未對應攤提'));
    expect(uncovered?.monthlyAmount).toBe(42000);
    expect(group?.children.find((c) => c.label === '所得稅')?.yearlyAmount).toBe(30000);
  });
});

describe('攤提進度', () => {
  it('先存後付：已預留、到期月；到期前不提醒', () => {
    const p = getSinkingProgress(sinking(), '2026-12', []);
    expect(p).toMatchObject({ kind: 'save_first', periodsElapsed: 7, accumulated: 21000, remaining: 15000, cycleEndYm: '2027-05', paymentDue: false });
  });

  it('先存後付：到期月還沒記繳費會提醒；記了（明確或名稱比對）就不提醒', () => {
    expect(getSinkingProgress(sinking(), '2027-05', [])?.paymentDue).toBe(true);
    const paid = tax(36000, { date: '2027-05-30', yearMonth: '2027-05', sinkingItemId: 'sf-tax' });
    expect(getSinkingProgress(sinking(), '2027-05', [paid])).toMatchObject({ paymentDue: false, paidInCycle: 36000, accumulated: 36000 });
    const legacy = tax(36000, { date: '2027-05-30', yearMonth: '2027-05', itemName: '所得稅' });
    expect(getSinkingProgress(sinking(), '2027-05', [legacy])?.paymentDue).toBe(false);
    // a payment from the previous cycle does not count for this one
    const old = tax(36000, { date: '2026-05-30', yearMonth: '2026-05', sinkingItemId: 'sf-tax' });
    expect(getSinkingProgress(sinking(), '2027-05', [old])?.paymentDue).toBe(true);
  });

  it('已付分攤：已攤與尚未攤完；最後一期吸收尾差', () => {
    const item = sinking({ id: 'sf-pc', itemName: '筆電', totalAmount: 10000, months: 3, startYm: '2026-10', repeatYearly: false, fundKind: 'amortize' });
    expect(getSinkingProgress(item, '2026-11', [])).toMatchObject({ kind: 'amortize', accumulated: 6666, remaining: 3334 });
    expect(getSinkingProgress(item, '2026-12', [])).toMatchObject({ accumulated: 10000, remaining: 0 });
    expect(getSinkingProgress(item, '2026-12', [])?.paymentDue).toBe(false);
  });

  it('沒有開始月份或停用：沒有進度', () => {
    expect(getSinkingProgress(sinking({ startYm: null }), '2026-12', [])).toBeNull();
    expect(getSinkingProgress(sinking({ status: '停用' }), '2026-12', [])).toBeNull();
  });
});

const UID = 'u-link';

async function upsert(db: D1Database, entity: string, recordId: string, payload: Record<string, unknown>, baseVersion: number | null = null) {
  return processSyncRequest(db, UID, {
    sinceSeq: 0,
    clientEpoch: 1,
    refsOrdered: true,
    mutations: [{ mutationId: crypto.randomUUID(), entity, op: 'upsert', recordId, clientTimestamp: new Date().toISOString(), baseVersion, payload }] as never,
  });
}

const taxPayload = (extra: Record<string, unknown> = {}) => ({
  date: '2026-12-10',
  type: '稅金與大額',
  category: '所得稅',
  itemName: '所得稅',
  amount: 30000,
  currency: 'TWD',
  ledgerId: 'default',
  ...extra,
});

async function cfRow(db: D1Database, id: string) {
  return db.prepare('SELECT * FROM cashflow_logs WHERE user_id = ? AND id = ?').bind(UID, id).first<Record<string, unknown>>();
}

describe('對應攤提：伺服器同步與備份', () => {
  it('寫入並在拉取時帶回；舊版用戶端編輯時保留', async () => {
    const db = createTestD1();
    expect((await upsert(db, 'cashflow', 'cf-a', taxPayload({ sinkingItemId: 'sf-tax' }))).rejected || []).toEqual([]);
    expect((await cfRow(db, 'cf-a'))?.sinking_item_id).toBe('sf-tax');
    const pull = await processSyncRequest(db, UID, { sinceSeq: 0, clientEpoch: 1, mutations: [] });
    expect(pull.delta.cashflowLogs?.find((l) => l.id === 'cf-a')?.sinkingItemId).toBe('sf-tax');

    expect((await upsert(db, 'cashflow', 'cf-a', taxPayload({ note: '舊版改備註' }), 1)).rejected || []).toEqual([]);
    expect(await cfRow(db, 'cf-a')).toMatchObject({ sinking_item_id: 'sf-tax', note: '舊版改備註' });
  });

  it('備份匯出再匯入保留對應', async () => {
    const db = createTestD1();
    await upsert(db, 'cashflow', 'cf-a', taxPayload({ sinkingItemId: SINKING_LINK_NONE }));
    const snap = await exportFullSnapshot(db, UID);
    const db2 = createTestD1();
    await importFullSnapshot(db2, UID, snap, 'replace');
    expect((await cfRow(db2, 'cf-a'))?.sinking_item_id).toBe(SINKING_LINK_NONE);
  });

  it('月底快照：未對應攤提的大額支出計入當月消費', async () => {
    const db = createTestD1();
    await upsert(db, 'sinking', 'sf-tax', { itemName: '所得稅', category: '所得稅', totalAmount: 36000, months: 12, status: '啟用', startYm: '2026-06', repeatYearly: true });
    await upsert(db, 'cashflow', 'cf-a', taxPayload({ date: '2026-11-10', sinkingItemId: 'sf-tax' }));
    await upsert(db, 'cashflow', 'cf-b', taxPayload({ date: '2026-11-12', itemName: '筆電', category: '3C', amount: 42000, sinkingItemId: SINKING_LINK_NONE }));
    await runMonthEndSnapshotD1(db, UID, new Date('2026-11-30T15:00:00Z'));
    const row = await db
      .prepare('SELECT monthly_consumption FROM networth_history WHERE user_id = ? AND year_month = ?')
      .bind(UID, '2026-11')
      .first<{ monthly_consumption: number }>();
    expect(row?.monthly_consumption).toBe(3000 + 42000);
  });
});

describe('對應攤提：尚未套用 migration 0028', () => {
  it('有對應的寫入明確拒絕；沒有對應的照常寫入', async () => {
    const db = createTestD1({ stopBefore: '0028' });
    const rejected = await upsert(db, 'cashflow', 'cf-a', taxPayload({ sinkingItemId: 'sf-tax' }));
    expect(rejected.rejected?.[0]?.reason).toMatch(/對應攤提/);
    expect((await upsert(db, 'cashflow', 'cf-b', taxPayload())).rejected || []).toEqual([]);
  });

  it('匯入含對應的備份時失敗並提示遷移', async () => {
    const src = createTestD1();
    await upsert(src, 'cashflow', 'cf-a', taxPayload({ sinkingItemId: 'sf-tax' }));
    const snap = await exportFullSnapshot(src, UID);
    await expect(importFullSnapshot(createTestD1({ stopBefore: '0028' }), UID, snap, 'replace')).rejects.toThrow(/0028/);
  });
});
