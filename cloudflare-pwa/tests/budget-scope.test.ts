/**
 * v2.4.0：預算池 —— 哪些支出類型要從每月預算扣（migration 0027 budget_scope_json）。
 */
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BUDGET_SCOPE,
  computeBudgetUsage,
  describeBudgetUsage,
  estimateScopedMonthlyLoad,
  isDefaultBudgetScope,
  normalizeBudgetScope,
} from '../shared/budget';
import { aggregatePeriodMetrics } from '../shared/calculations';
import type { CashFlowLog } from '../shared/types';
import { exportFullSnapshot, importFullSnapshot, processSyncRequest } from '../worker/sync';
import { LocalFinanceDB } from '../web/src/db/localDb';
import { SyncEngine } from '../web/src/sync/syncEngine';
import { createTestD1 } from './helpers/mockD1';

const UID = 'u-budget';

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
    createdAt: '2026-12-05T00:00:00Z',
    updatedAt: '2026-12-05T00:00:00Z',
  };
}

// 日常 12,520、訂閱 890、固定 18,000、稅金實繳 30,000、投資 8,000、收入 98,000；本月攤提提撥 12,500
const logs = [
  log('日常花費', 12520),
  log('訂閱扣款', 890),
  log('固定支出', 18000),
  log('稅金與大額', 30000),
  log('投資流出', 8000),
  log('固定收入', 98000),
];
const monthly = aggregatePeriodMetrics(logs, 12500, true);

describe('預算池：設定值', () => {
  it('預設只有日常花費；接受物件或 JSON 字串，無效值回預設', () => {
    expect(normalizeBudgetScope(undefined)).toEqual(DEFAULT_BUDGET_SCOPE);
    expect(normalizeBudgetScope('{}')).toEqual(DEFAULT_BUDGET_SCOPE);
    expect(normalizeBudgetScope('not json')).toEqual(DEFAULT_BUDGET_SCOPE);
    expect(normalizeBudgetScope('{"subscription":true,"sinking":"reserve"}')).toEqual({ subscription: true, fixedExpense: false, sinking: 'reserve' });
    expect(normalizeBudgetScope({ subscription: 'yes', fixedExpense: true, sinking: 'weird' })).toEqual({ subscription: false, fixedExpense: true, sinking: 'off' });
    expect(isDefaultBudgetScope(null)).toBe(true);
    expect(isDefaultBudgetScope({ subscription: true, fixedExpense: false, sinking: 'off' })).toBe(false);
  });
});

describe('預算池：扣多少', () => {
  it('預設只扣日常花費（與 v2.3 以前相同）', () => {
    const u = computeBudgetUsage(monthly, undefined);
    expect(u.spent).toBe(12520);
    expect(u.parts.map((p) => p.key)).toEqual(['daily']);
    expect(describeBudgetUsage(u, String)).toBe('');
  });

  it('勾訂閱、固定支出、攤提（每月提撥額）', () => {
    const u = computeBudgetUsage(monthly, { subscription: true, fixedExpense: true, sinking: 'reserve' });
    expect(u.spent).toBe(12520 + 890 + 18000 + 12500);
    expect(describeBudgetUsage(u, String)).toBe('日常 12520 ＋ 訂閱 890 ＋ 固定 18000 ＋ 攤提 12500');
  });

  it('攤提依實際支出：扣本月「稅金與大額」，不扣提撥額', () => {
    const u = computeBudgetUsage(monthly, { subscription: false, fixedExpense: false, sinking: 'actual' });
    expect(u.spent).toBe(12520 + 30000);
    expect(u.parts.map((p) => p.label)).toEqual(['日常', '大額']);
  });

  it('投資流出與收入永遠不影響預算', () => {
    const all = computeBudgetUsage(monthly, { subscription: true, fixedExpense: true, sinking: 'actual' });
    expect(all.spent).toBe(12520 + 890 + 18000 + 30000);
  });

  it('設定畫面的試算只算勾選的類型；「依實際支出」無法事先估計', () => {
    const amounts = { subscriptionMonthly: 890, fixedMonthly: 18000, sinkingMonthly: 12500 };
    expect(estimateScopedMonthlyLoad(DEFAULT_BUDGET_SCOPE, amounts)).toBe(0);
    expect(estimateScopedMonthlyLoad({ subscription: true, fixedExpense: false, sinking: 'reserve' }, amounts)).toBe(13390);
    expect(estimateScopedMonthlyLoad({ subscription: false, fixedExpense: false, sinking: 'actual' }, amounts)).toBe(0);
  });
});

async function seedUser(db: D1Database, userId: string) {
  const now = '2026-01-01T00:00:00.000Z';
  await db
    .prepare(
      `INSERT OR IGNORE INTO users (id, username, display_name, role, password_hash, password_salt, created_at, updated_at)
       VALUES (?, ?, ?, 'member', 'hash', 'salt', ?, ?)`
    )
    .bind(userId, userId, userId, now, now)
    .run();
}

async function settingsRow(db: D1Database) {
  return db.prepare('SELECT * FROM app_settings WHERE user_id = ?').bind(UID).first<Record<string, unknown>>();
}

async function saveSettings(db: D1Database, payload: Record<string, unknown>) {
  const pull = await processSyncRequest(db, UID, { sinceSeq: 0, clientEpoch: 1, mutations: [] });
  const version = Number(pull.delta.settings?.version ?? 1);
  return processSyncRequest(db, UID, {
    sinceSeq: 0,
    clientEpoch: 1,
    mutations: [
      { mutationId: crypto.randomUUID(), entity: 'settings', op: 'upsert', recordId: '1', clientTimestamp: new Date().toISOString(), baseVersion: version, payload },
    ] as never,
  });
}

describe('預算池：同步與備份', () => {
  it('用戶端儲存後同步到伺服器，拉取時帶回', async () => {
    const db = createTestD1();
    await seedUser(db, UID);
    const engine = new SyncEngine(new LocalFinanceDB(`budget-${crypto.randomUUID()}`), {
      isOnline: () => true,
      fetchImpl: (async (_i: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body || '{}'));
        return new Response(JSON.stringify(await processSyncRequest(db, UID, body)), { status: 200 });
      }) as typeof fetch,
    });
    await engine.init();
    // like the app: the first sync brings the server's settings version before anything is edited
    expect((await engine.syncNow(true)).ok).toBe(true);
    await engine.saveBudgetSettings(60000, 6, { subscription: true, fixedExpense: false, sinking: 'reserve' });
    expect(engine.getSnapshot().settings.budgetScope).toEqual({ subscription: true, fixedExpense: false, sinking: 'reserve' });
    expect((await engine.syncNow(true)).ok).toBe(true);
    const row = await settingsRow(db);
    expect(Number(row?.monthly_daily_budget)).toBe(60000);
    expect(JSON.parse(String(row?.budget_scope_json))).toEqual({ subscription: true, fixedExpense: false, sinking: 'reserve' });
    const pull = await processSyncRequest(db, UID, { sinceSeq: 0, clientEpoch: 1, mutations: [] });
    expect(pull.delta.settings?.budgetScope).toEqual({ subscription: true, fixedExpense: false, sinking: 'reserve' });
  });

  it('舊版用戶端（沒送 budgetScope）改預算時保留預算池', async () => {
    const db = createTestD1();
    await seedUser(db, UID);
    expect((await saveSettings(db, { monthlyDailyBudget: 60000, budgetScope: { subscription: true, fixedExpense: true, sinking: 'actual' } })).rejected).toEqual([]);
    expect((await saveSettings(db, { monthlyDailyBudget: 70000 })).rejected).toEqual([]);
    const row = await settingsRow(db);
    expect(Number(row?.monthly_daily_budget)).toBe(70000);
    expect(JSON.parse(String(row?.budget_scope_json))).toEqual({ subscription: true, fixedExpense: true, sinking: 'actual' });
  });

  it('備份匯出再匯入保留預算池', async () => {
    const db = createTestD1();
    await seedUser(db, UID);
    await saveSettings(db, { monthlyDailyBudget: 60000, budgetScope: { subscription: true, fixedExpense: false, sinking: 'reserve' } });
    const snap = await exportFullSnapshot(db, UID);
    const db2 = createTestD1();
    await seedUser(db2, UID);
    await importFullSnapshot(db2, UID, snap, 'replace');
    expect((await exportFullSnapshot(db2, UID)).settings.budgetScope).toEqual({ subscription: true, fixedExpense: false, sinking: 'reserve' });
  });
});

describe('預算池：尚未套用 migration 0027', () => {
  it('非預設的預算池明確拒絕；只改預算金額照常寫入', async () => {
    const db = createTestD1({ stopBefore: '0027' });
    await seedUser(db, UID);
    expect((await saveSettings(db, { monthlyDailyBudget: 50000 })).rejected).toEqual([]);
    expect((await saveSettings(db, { monthlyDailyBudget: 50000, budgetScope: DEFAULT_BUDGET_SCOPE })).rejected).toEqual([]);
    const res = await saveSettings(db, { monthlyDailyBudget: 50000, budgetScope: { subscription: true, fixedExpense: false, sinking: 'off' } });
    expect(res.rejected).toHaveLength(1);
    expect(res.rejected?.[0]?.reason).toMatch(/預算計入範圍/);
    const pull = await processSyncRequest(db, UID, { sinceSeq: 0, clientEpoch: 1, mutations: [] });
    expect(pull.delta.settings?.budgetScope).toEqual(DEFAULT_BUDGET_SCOPE);
  });

  it('匯入含預算池的備份時失敗並提示遷移', async () => {
    const src = createTestD1();
    await seedUser(src, UID);
    await saveSettings(src, { monthlyDailyBudget: 60000, budgetScope: { subscription: true, fixedExpense: false, sinking: 'off' } });
    const snap = await exportFullSnapshot(src, UID);
    const old = createTestD1({ stopBefore: '0027' });
    await seedUser(old, UID);
    await expect(importFullSnapshot(old, UID, snap, 'replace')).rejects.toThrow(/預算計入範圍/);
  });
});
