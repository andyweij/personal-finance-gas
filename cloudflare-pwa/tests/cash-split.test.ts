import { describe, expect, it } from 'vitest';
import {
  computeCashSplit,
  formatCashSplitText,
  normalizeCashSplitState,
  removeCashSplitPerson,
  type CashSplitState,
} from '../shared/cashSplit';

function makeState(partial: Partial<CashSplitState> = {}): CashSplitState {
  return {
    version: 1,
    total: 0,
    persons: ['A', 'B', 'C', 'D'].map((n) => ({ id: n, name: n, included: true })),
    items: [],
    ...partial,
  };
}

const payout = (r: ReturnType<typeof computeCashSplit>) => Object.fromEntries(r.persons.map((p) => [p.personId, p.payout]));

describe('現金分配計算機', () => {
  it('沒有項目時主金額直接平分', () => {
    const r = computeCashSplit(makeState({ total: 10000 }));
    expect(payout(r)).toEqual({ A: 2500, B: 2500, C: 2500, D: 2500 });
    expect(r.payoutSum).toBe(10000);
  });

  it('項目只由勾選的人分擔', () => {
    const r = computeCashSplit(
      makeState({
        total: 10000,
        items: [
          { id: 'i1', name: '清潔費', amount: 400, bearerIds: ['A', 'B'], enabled: true },
          { id: 'i2', name: '油錢', amount: 300, bearerIds: ['C'], enabled: true },
          { id: 'i3', name: '餐費', amount: 800, bearerIds: ['A', 'B', 'C', 'D'], enabled: true },
        ],
      })
    );
    expect(payout(r)).toEqual({ A: 2100, B: 2100, C: 2000, D: 2300 });
    expect(r.appliedItemsTotal).toBe(1500);
    expect(r.payoutSum).toBe(8500);
  });

  it('未參與的人不分錢也不分擔，項目改由其餘勾選者分擔', () => {
    const s = makeState({
      total: 9000,
      items: [{ id: 'i1', name: '雜支', amount: 600, bearerIds: ['A', 'D'], enabled: true }],
    });
    s.persons[3].included = false; // D
    const r = computeCashSplit(s);
    expect(r.participantCount).toBe(3);
    expect(payout(r)).toEqual({ A: 2400, B: 3000, C: 3000 });
  });

  it('停用的項目不扣除；沒有分擔者的項目列為未指定且不扣除', () => {
    const r = computeCashSplit(
      makeState({
        total: 4000,
        items: [
          { id: 'i1', name: '停用', amount: 999, bearerIds: ['A'], enabled: false },
          { id: 'i2', name: '沒人分', amount: 200, bearerIds: [], enabled: true },
        ],
      })
    );
    expect(payout(r)).toEqual({ A: 1000, B: 1000, C: 1000, D: 1000 });
    expect(r.unassignedItems).toEqual([{ itemId: 'i2', itemName: '沒人分', amount: 200 }]);
  });

  it('除不盡時用最大餘數法分配尾差，合計剛好等於主金額扣掉費用', () => {
    const s = makeState({
      total: 10000,
      persons: ['A', 'B', 'C'].map((n) => ({ id: n, name: n, included: true })),
      items: [{ id: 'i1', name: '費用', amount: 100, bearerIds: ['A', 'B', 'C'], enabled: true }],
    });
    const r = computeCashSplit(s);
    expect(r.payoutSum).toBe(9900);
    expect(r.persons.map((p) => p.payout).sort()).toEqual([3300, 3300, 3300]);

    const r2 = computeCashSplit({ ...s, total: 10001, items: [] });
    expect(r2.payoutSum).toBe(10001);
    expect(r2.persons.map((p) => p.payout)).toEqual([3334, 3334, 3333]);
    expect(r2.persons.filter((p) => p.adjustment !== 0)).toHaveLength(1);
  });

  it('扣除超過可分得金額時為負數（代表要補錢）', () => {
    const r = computeCashSplit(
      makeState({
        total: 1000,
        items: [{ id: 'i1', name: '大額', amount: 600, bearerIds: ['A'], enabled: true }],
      })
    );
    expect(payout(r).A).toBe(-350);
    expect(r.payoutSum).toBe(400);
  });

  it('沒有參與者時不會出錯', () => {
    const s = makeState({ total: 1000 });
    s.persons.forEach((p) => (p.included = false));
    const r = computeCashSplit(s);
    expect(r.participantCount).toBe(0);
    expect(r.persons).toEqual([]);
  });

  it('刪除人員會一併移出分擔名單', () => {
    const s = removeCashSplitPerson(
      makeState({ items: [{ id: 'i1', name: 'x', amount: 1, bearerIds: ['A', 'B'], enabled: true }] }),
      'A'
    );
    expect(s.persons.map((p) => p.id)).toEqual(['B', 'C', 'D']);
    expect(s.items[0].bearerIds).toEqual(['B']);
  });

  it('壞掉的儲存資料會被整理成合法狀態', () => {
    expect(normalizeCashSplitState(null).persons).toEqual([]);
    const s = normalizeCashSplitState({
      total: '1500',
      persons: [{ id: 'A', name: ' 小明 ' }, { id: 'A', name: '重複' }, { name: '沒 id' }, 'x'],
      items: [{ id: 'i1', name: '費用', amount: 'abc', bearerIds: ['A', 'ghost', 'A'] }],
    });
    expect(s.total).toBe(1500);
    expect(s.persons).toEqual([{ id: 'A', name: '小明', included: true }]);
    expect(s.items[0]).toEqual({ id: 'i1', name: '費用', amount: 0, bearerIds: ['A'], enabled: true });
  });

  it('結算文字包含每人實得與扣除明細', () => {
    const txt = formatCashSplitText(
      computeCashSplit(
        makeState({ total: 10000, items: [{ id: 'i1', name: '清潔費', amount: 400, bearerIds: ['A', 'B'], enabled: true }] })
      )
    );
    expect(txt).toContain('▸ A：2,300 元');
    expect(txt).toContain('− 清潔費 200');
    expect(txt).toContain('合計發出：9,600 元');
  });
});

// ---------- v2.7.0：同步到雲端（migration 0029 app_settings.cash_split_json） ----------
import 'fake-indexeddb/auto';
import { exportFullSnapshot, importFullSnapshot, processSyncRequest } from '../worker/sync';
import { LocalFinanceDB } from '../web/src/db/localDb';
import { SyncEngine } from '../web/src/sync/syncEngine';
import { createTestD1 } from './helpers/mockD1';

const UID = 'u-cash-split';
const SAMPLE: CashSplitState = {
  version: 1,
  total: 20000,
  persons: [
    { id: 'a', name: '小明', included: true },
    { id: 'b', name: '小華', included: false },
  ],
  items: [{ id: 'i1', name: '清潔費', amount: 400, bearerIds: ['a', 'b'], enabled: true }],
};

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

function makeEngine(db: D1Database) {
  return new SyncEngine(new LocalFinanceDB(`cash-split-${crypto.randomUUID()}`), {
    isOnline: () => true,
    fetchImpl: (async (_i: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}'));
      return new Response(JSON.stringify(await processSyncRequest(db, UID, body)), { status: 200 });
    }) as typeof fetch,
  });
}

describe('現金分配：同步與備份', () => {
  it('一台裝置儲存後，另一台裝置同步取得；刪除全部資料也會同步', async () => {
    const db = createTestD1();
    await seedUser(db, UID);
    const phone = makeEngine(db);
    await phone.init();
    expect((await phone.syncNow(true)).ok).toBe(true);
    await phone.saveCashSplit(SAMPLE);
    expect((await phone.syncNow(true)).ok).toBe(true);
    expect(normalizeCashSplitState(String((await settingsRow(db))?.cash_split_json))).toEqual(SAMPLE);

    const laptop = makeEngine(db);
    await laptop.init();
    expect((await laptop.syncNow(true)).ok).toBe(true);
    expect(laptop.getSnapshot().settings.cashSplit).toEqual(SAMPLE);

    await laptop.saveCashSplit({ version: 1, total: 0, persons: [], items: [] });
    expect((await laptop.syncNow(true)).ok).toBe(true);
    expect((await phone.syncNow(true)).ok).toBe(true);
    expect(phone.getSnapshot().settings.cashSplit).toEqual({ version: 1, total: 0, persons: [], items: [] });
  });

  it('舊版用戶端（沒送 cashSplit）改其他設定時保留現金分配', async () => {
    const db = createTestD1();
    await seedUser(db, UID);
    expect((await saveSettings(db, { monthlyDailyBudget: 60000, cashSplit: SAMPLE })).rejected).toEqual([]);
    expect((await saveSettings(db, { monthlyDailyBudget: 70000 })).rejected).toEqual([]);
    expect(normalizeCashSplitState(String((await settingsRow(db))?.cash_split_json))).toEqual(SAMPLE);
  });

  it('備份匯出再匯入保留現金分配', async () => {
    const db = createTestD1();
    await seedUser(db, UID);
    await saveSettings(db, { monthlyDailyBudget: 60000, cashSplit: SAMPLE });
    const snap = await exportFullSnapshot(db, UID);
    const db2 = createTestD1();
    await seedUser(db2, UID);
    await importFullSnapshot(db2, UID, snap, 'replace');
    expect((await exportFullSnapshot(db2, UID)).settings.cashSplit).toEqual(SAMPLE);
  });

  it('尚未套用 0029：有資料時明確拒絕，空白照常寫入', async () => {
    const db = createTestD1({ stopBefore: '0029' });
    await seedUser(db, UID);
    expect((await saveSettings(db, { monthlyDailyBudget: 50000 })).rejected).toEqual([]);
    expect((await saveSettings(db, { monthlyDailyBudget: 50000, cashSplit: { version: 1, total: 0, persons: [], items: [] } })).rejected).toEqual([]);
    const res = await saveSettings(db, { monthlyDailyBudget: 50000, cashSplit: SAMPLE });
    expect(res.rejected).toHaveLength(1);
    expect(res.rejected?.[0]?.reason).toMatch(/現金分配/);
  });
});
