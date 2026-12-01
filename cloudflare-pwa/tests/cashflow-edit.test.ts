/**
 * v2.3.0：流水帳編輯。一般紀錄可以改所有欄位；分期與拆帳產生的紀錄鎖住金額相關欄位；
 * 自動入帳的紀錄改了之後不會被重新入帳；唯讀帳本不能改。
 */
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { getCashFlowEditPolicy } from '../shared/cashflowEdit';
import type { CashFlowLog, SplitReceivable } from '../shared/types';
import { runMonthlyRecurringD1 } from '../worker/automation';
import { processSyncRequest } from '../worker/sync';
import { LocalFinanceDB } from '../web/src/db/localDb';
import { SyncEngine } from '../web/src/sync/syncEngine';
import { createTestD1 } from './helpers/mockD1';

const UID = 'owner';

function log(extra: Partial<CashFlowLog> = {}): CashFlowLog {
  return {
    id: 'cf-1',
    date: '2026-11-27',
    yearMonth: '2026-11',
    type: '日常花費',
    category: '餐飲',
    itemName: '午餐',
    amount: 180,
    currency: 'TWD',
    fxRate: 1,
    twdAmount: 180,
    source: '手機記帳',
    note: '',
    createdAt: '2026-11-27T04:00:00.000Z',
    updatedAt: '2026-11-27T04:00:00.000Z',
    ...extra,
  };
}

describe('編輯規則', () => {
  it('一般紀錄：全部欄位可改', () => {
    expect(getCashFlowEditPolicy(log())).toEqual({ editable: true, locked: [], notice: null });
  });

  it('唯讀帳本或已刪除：不能改', () => {
    expect(getCashFlowEditPolicy(log(), { readOnly: true }).editable).toBe(false);
    expect(getCashFlowEditPolicy(log({ deletedAt: '2026-11-28T00:00:00Z' })).editable).toBe(false);
  });

  it('分期的一期：鎖住日期、類型、金額、幣別與刷卡帳戶', () => {
    const p = getCashFlowEditPolicy(log({ installmentPlanId: 'plan-1', installmentSeq: 2 }));
    expect(p.editable).toBe(true);
    expect(p.locked.sort()).toEqual(['amount', 'currency', 'date', 'linkedAccountId', 'type']);
  });

  it('拆帳的個人分攤額：鎖住金額相關欄位，日期可改；已刪除的應收款不算', () => {
    const split = { id: 's1', sourceCashflowId: 'cf-1', deletedAt: null } as unknown as SplitReceivable;
    const p = getCashFlowEditPolicy(log(), { splitReceivables: [split] });
    expect(p.locked.sort()).toEqual(['amount', 'currency', 'linkedAccountId', 'type']);
    expect(getCashFlowEditPolicy(log(), { splitReceivables: [{ ...split, deletedAt: '2026-11-28' }] }).locked).toEqual([]);
  });

  it('自動入帳：可改，附說明', () => {
    const p = getCashFlowEditPolicy(log({ source: '自動入帳' }));
    expect(p.locked).toEqual([]);
    expect(p.notice).toMatch(/只影響這一筆/);
  });
});

describe('編輯紀錄：用戶端與伺服器', () => {
  function createEngine(db: D1Database): SyncEngine {
    return new SyncEngine(new LocalFinanceDB(`cf-edit-${crypto.randomUUID()}`), {
      isOnline: () => true,
      fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body || '{}'));
        return new Response(JSON.stringify(await processSyncRequest(db, UID, body)), { status: 200 });
      }) as typeof fetch,
    });
  }

  async function serverRow(db: D1Database, id: string) {
    return db
      .prepare('SELECT * FROM cashflow_logs WHERE user_id = ? AND id = ?')
      .bind(UID, id)
      .first<Record<string, unknown>>();
  }

  it('修改金額、分類、日期與備註後同步到伺服器，版本遞增，建立時間不變', async () => {
    const db = createTestD1();
    const engine = createEngine(db);
    await engine.init();
    const created = await engine.addCashFlow({ date: '2026-11-27', type: '日常花費', category: '餐飲', itemName: '午餐', amount: 180, currency: 'TWD' } as never);
    expect((await engine.syncNow(true)).ok).toBe(true);
    const before = await serverRow(db, created.id);

    const updated = await engine.updateCashFlow(created.id, {
      amount: 220,
      category: '交通',
      date: '2026-11-26',
      note: '改錯了',
    });
    expect(updated).toMatchObject({ amount: 220, twdAmount: 220, category: '交通', date: '2026-11-26', yearMonth: '2026-11', note: '改錯了', createdAt: created.createdAt });
    expect(engine.getSnapshot().cashflowLogs.filter((l) => l.id === created.id)).toHaveLength(1);

    expect((await engine.syncNow(true)).ok).toBe(true);
    const after = await serverRow(db, created.id);
    expect(after).toMatchObject({ amount: 220, category: '交通', date: '2026-11-26', note: '改錯了' });
    expect(Number(after?.version)).toBe(Number(before?.version) + 1);
  });

  it('外幣：幣別不變時保留原匯率；換幣別時用目前匯率', async () => {
    const db = createTestD1();
    const engine = createEngine(db);
    await engine.init();
    const created = await engine.addCashFlow({ date: '2026-11-27', type: '日常花費', category: '餐飲', amount: 10, currency: 'USD', fxRate: 30 } as never);
    const sameCurr = await engine.updateCashFlow(created.id, { amount: 20 });
    expect(sameCurr).toMatchObject({ currency: 'USD', fxRate: 30, twdAmount: 600 });
    const twd = await engine.updateCashFlow(created.id, { currency: 'TWD', amount: 500 });
    expect(twd).toMatchObject({ currency: 'TWD', fxRate: 1, twdAmount: 500 });
  });

  it('分期的一期：金額與日期維持原值，只改到備註', async () => {
    const db = createTestD1();
    const engine = createEngine(db);
    await engine.init();
    const created = await engine.addCashFlow({
      date: '2026-11-15',
      type: '日常花費',
      category: '3C',
      itemName: '手機分期 2/12',
      amount: 2000,
      currency: 'TWD',
      installmentPlanId: 'plan-1',
      installmentSeq: 2,
    } as never);
    const updated = await engine.updateCashFlow(created.id, { amount: 1, date: '2026-11-01', note: '分期' });
    expect(updated).toMatchObject({ amount: 2000, date: '2026-11-15', note: '分期', installmentPlanId: 'plan-1', installmentSeq: 2 });
  });

  it('自動入帳的紀錄：修改後保留去重鍵，再跑一次自動入帳不會重複', async () => {
    const db = createTestD1();
    await processSyncRequest(db, UID, {
      sinceSeq: 0,
      clientEpoch: 1,
      refsOrdered: true,
      mutations: [
        {
          mutationId: crypto.randomUUID(),
          entity: 'recurring',
          op: 'upsert',
          recordId: 'rc-1',
          clientTimestamp: new Date().toISOString(),
          baseVersion: null,
          payload: { itemName: '房租', category: '居住', type: '固定支出', amount: 18000, currency: 'TWD', cycle: '月繳', billingSpec: '', status: '啟用', note: '', ledgerId: 'default' },
        },
      ] as never,
    });
    expect((await runMonthlyRecurringD1(db, UID, 2026, 11)).insertedCount).toBe(1);

    const engine = createEngine(db);
    await engine.init();
    expect((await engine.syncNow(true)).ok).toBe(true);
    const auto = engine.getSnapshot().cashflowLogs.find((l) => l.source === '自動入帳');
    expect(auto).toBeTruthy();
    await engine.updateCashFlow(auto!.id, { amount: 17500, note: '本月少收' });
    expect((await engine.syncNow(true)).ok).toBe(true);

    const row = await serverRow(db, auto!.id);
    expect(row).toMatchObject({ amount: 17500, source: '自動入帳' });
    expect(row?.recurring_dedup_key).toBeTruthy();
    expect((await runMonthlyRecurringD1(db, UID, 2026, 11)).insertedCount).toBe(0);
  });

  it('找不到或已刪除的紀錄：明確報錯', async () => {
    const db = createTestD1();
    const engine = createEngine(db);
    await engine.init();
    await expect(engine.updateCashFlow('nope', { amount: 1 })).rejects.toThrow(/找不到/);
  });
});
