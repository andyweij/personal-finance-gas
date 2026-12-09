/**
 * v2.54.0：每個帳本各自的預算計入範圍（migration 0039 ledgers.budget_scope_json）。
 * null＝沿用主帳本；主帳本一律用 settings.budgetScope。
 */
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import {
  computeBudgetUsage,
  describeBudgetScope,
  normalizeLedgerBudgetScope,
  resolveLedgerBudgetScope,
} from '../shared/budget';
import { aggregatePeriodMetrics } from '../shared/calculations';
import { DEFAULT_LEDGER_ID } from '../shared/constants';
import type { BudgetScope, CashFlowLog } from '../shared/types';
import { validateLedgerInput } from '../shared/validation';
import { exportFullSnapshot, importFullSnapshot, processSyncRequest } from '../worker/sync';
import { LocalFinanceDB } from '../web/src/db/localDb';
import { SyncEngine } from '../web/src/sync/syncEngine';
import { createTestD1 } from './helpers/mockD1';

const UID = 'u-ledger-scope';
const LID = 'side-ledger';
const MAIN: BudgetScope = { subscription: true, fixedExpense: true, sinking: 'reserve' };
const OWN: BudgetScope = { subscription: false, fixedExpense: false, sinking: 'actual' };

function log(type: string, twdAmount: number): CashFlowLog {
  return {
    id: `${type}-${twdAmount}`,
    date: '2026-12-05',
    yearMonth: '2026-12',
    type,
    category: '其他',
    itemName: type,
    amount: twdAmount,
    currency: 'TWD',
    fxRate: 1,
    twdAmount,
    source: '手機記帳',
    note: '',
    ledgerId: LID,
    createdAt: '2026-12-05T00:00:00Z',
    updatedAt: '2026-12-05T00:00:00Z',
  };
}

async function seedUser(db: D1Database, userId: string) {
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT OR IGNORE INTO users (id, username, display_name, role, password_hash, password_salt, created_at, updated_at)
       VALUES (?, ?, ?, 'member', 'hash', 'salt', ?, ?)`
    )
    .bind(userId, userId, userId, now, now)
    .run();
}

async function ledgerRow(db: D1Database, id = LID) {
  return db.prepare('SELECT * FROM ledgers WHERE user_id = ? AND id = ?').bind(UID, id).first<Record<string, unknown>>();
}

async function saveLedger(db: D1Database, payload: Record<string, unknown>, id = LID) {
  const pull = await processSyncRequest(db, UID, { sinceSeq: 0, clientEpoch: 1, mutations: [] });
  const existing = (pull.delta.ledgers || []).find((l: { id: string }) => l.id === id) as { version?: number } | undefined;
  return processSyncRequest(db, UID, {
    sinceSeq: 0,
    clientEpoch: 1,
    mutations: [
      {
        mutationId: crypto.randomUUID(),
        entity: 'ledger',
        op: 'upsert',
        recordId: id,
        clientTimestamp: new Date().toISOString(),
        baseVersion: existing?.version ?? null,
        isNewRecord: !existing,
        payload: { name: '副業帳本', includeInNetWorth: false, monthlyDailyBudget: 20000, ...payload },
      },
    ] as never,
  });
}

describe('帳本計入範圍：解析', () => {
  it('null／空值＝沿用主帳本；reserve 收斂成 off（非主帳本沒有攤提）', () => {
    expect(normalizeLedgerBudgetScope(null)).toBeNull();
    expect(normalizeLedgerBudgetScope(undefined)).toBeNull();
    expect(normalizeLedgerBudgetScope('')).toBeNull();
    expect(normalizeLedgerBudgetScope('{"fixedExpense":true}')).toEqual({ subscription: false, fixedExpense: true, sinking: 'off' });
    expect(normalizeLedgerBudgetScope({ subscription: true, sinking: 'reserve' })).toEqual({ subscription: true, fixedExpense: false, sinking: 'off' });
  });

  it('主帳本一律用 settings；其他帳本有設定用自己的，否則沿用主帳本', () => {
    expect(resolveLedgerBudgetScope({ id: DEFAULT_LEDGER_ID, budgetScope: OWN }, MAIN)).toEqual(MAIN);
    expect(resolveLedgerBudgetScope({ id: LID, budgetScope: null }, MAIN)).toEqual(MAIN);
    expect(resolveLedgerBudgetScope({ id: LID }, MAIN)).toEqual(MAIN);
    expect(resolveLedgerBudgetScope({ id: LID, budgetScope: OWN }, MAIN)).toEqual(OWN);
  });

  it('主帳本勾了固定支出，副帳本自己不勾就不扣固定支出', () => {
    const monthly = aggregatePeriodMetrics([log('日常花費', 3000), log('固定支出', 15000), log('稅金與大額', 5000)], 0, false);
    expect(computeBudgetUsage(monthly, resolveLedgerBudgetScope({ id: LID, budgetScope: null }, MAIN)).spent).toBe(18000);
    expect(computeBudgetUsage(monthly, resolveLedgerBudgetScope({ id: LID, budgetScope: OWN }, MAIN)).spent).toBe(8000);
  });

  it('描述文字與驗證', () => {
    expect(describeBudgetScope(null)).toBe('沿用主帳本');
    expect(describeBudgetScope({ subscription: true, fixedExpense: true, sinking: 'actual' })).toBe('日常＋訂閱＋固定＋大額');
    expect(validateLedgerInput({ name: 'x' }).budgetScope).toBeNull();
    expect(validateLedgerInput({ name: 'x', budgetScope: { fixedExpense: true } }).budgetScope).toEqual({ subscription: false, fixedExpense: true, sinking: 'off' });
  });
});

describe('帳本計入範圍：同步與備份', () => {
  it('用戶端儲存後同步到伺服器，拉取時帶回；沒帶 budgetScope 的儲存保留原設定', async () => {
    const db = createTestD1();
    await seedUser(db, UID);
    const engine = new SyncEngine(new LocalFinanceDB(`ledger-scope-${crypto.randomUUID()}`), {
      isOnline: () => true,
      fetchImpl: (async (_i: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body || '{}'));
        return new Response(JSON.stringify(await processSyncRequest(db, UID, body)), { status: 200 });
      }) as typeof fetch,
    });
    await engine.init();
    expect((await engine.syncNow(true)).ok).toBe(true);
    const saved = await engine.saveLedger({ name: '副業帳本', includeInNetWorth: false, monthlyDailyBudget: 20000, budgetScope: OWN });
    expect(saved.budgetScope).toEqual(OWN);
    expect((await engine.syncNow(true)).ok).toBe(true);
    const row = await ledgerRow(db, saved.id);
    expect(JSON.parse(String(row?.budget_scope_json))).toEqual(OWN);

    await engine.saveLedger({ id: saved.id, name: '副業帳本 2', includeInNetWorth: false, monthlyDailyBudget: 25000 });
    expect(engine.getSnapshot().ledgers?.find((l) => l.id === saved.id)?.budgetScope).toEqual(OWN);
    expect((await engine.syncNow(true)).ok).toBe(true);
    expect(JSON.parse(String((await ledgerRow(db, saved.id))?.budget_scope_json))).toEqual(OWN);

    await engine.saveLedger({ id: saved.id, name: '副業帳本 2', includeInNetWorth: false, monthlyDailyBudget: 25000, budgetScope: null });
    expect((await engine.syncNow(true)).ok).toBe(true);
    expect((await ledgerRow(db, saved.id))?.budget_scope_json).toBeNull();
  });

  it('舊版用戶端（沒送 budgetScope）改帳本時保留；主帳本一律不存', async () => {
    const db = createTestD1();
    await seedUser(db, UID);
    expect((await saveLedger(db, { budgetScope: OWN })).rejected).toEqual([]);
    expect((await saveLedger(db, { name: '改名' })).rejected).toEqual([]);
    const row = await ledgerRow(db);
    expect(row?.name).toBe('改名');
    expect(JSON.parse(String(row?.budget_scope_json))).toEqual(OWN);
    const pull = await processSyncRequest(db, UID, { sinceSeq: 0, clientEpoch: 1, mutations: [] });
    expect(pull.delta.ledgers?.find((l: { id: string }) => l.id === LID)?.budgetScope).toEqual(OWN);

    expect((await saveLedger(db, { name: '個人主帳本', includeInNetWorth: true, monthlyDailyBudget: null, budgetScope: OWN }, DEFAULT_LEDGER_ID)).rejected).toEqual([]);
    expect((await ledgerRow(db, DEFAULT_LEDGER_ID))?.budget_scope_json ?? null).toBeNull();
  });

  it('備份匯出再匯入保留帳本計入範圍', async () => {
    const db = createTestD1();
    await seedUser(db, UID);
    await saveLedger(db, { budgetScope: OWN });
    const snap = await exportFullSnapshot(db, UID);
    const db2 = createTestD1();
    await seedUser(db2, UID);
    await importFullSnapshot(db2, UID, snap, 'replace');
    expect((await exportFullSnapshot(db2, UID)).ledgers?.find((l) => l.id === LID)?.budgetScope).toEqual(OWN);
  });
});

describe('帳本計入範圍：尚未套用 migration 0039', () => {
  it('有自訂範圍時明確拒絕；沿用主帳本照常寫入', async () => {
    const db = createTestD1({ stopBefore: '0039' });
    await seedUser(db, UID);
    expect((await saveLedger(db, {})).rejected).toEqual([]);
    expect((await saveLedger(db, { budgetScope: null, name: '改名' })).rejected).toEqual([]);
    const res = await saveLedger(db, { budgetScope: OWN });
    expect(res.rejected).toHaveLength(1);
    expect(res.rejected?.[0]?.reason).toMatch(/0039/);
  });

  it('匯入含帳本範圍的備份到舊 schema 時略過該欄位，不讓匯入失敗', async () => {
    const src = createTestD1();
    await seedUser(src, UID);
    await saveLedger(src, { budgetScope: OWN });
    const snap = await exportFullSnapshot(src, UID);
    const old = createTestD1({ stopBefore: '0039' });
    await seedUser(old, UID);
    await importFullSnapshot(old, UID, snap, 'replace');
    const lg = (await exportFullSnapshot(old, UID)).ledgers?.find((l) => l.id === LID);
    expect(lg?.name).toBe('副業帳本');
    expect(lg?.budgetScope).toBeNull();
  });
});
