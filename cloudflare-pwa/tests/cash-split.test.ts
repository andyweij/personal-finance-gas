import { describe, expect, it } from 'vitest';
import {
  cashSplitComputeInput,
  cashSplitSheetTotal,
  computeCashSplit,
  createCashSplitSheet,
  formatCashSplitText,
  isEmptyCashSplitState,
  normalizeCashSplitState,
  removeCashSplitPerson,
  sortedCashSplitSheets,
  type CashSplitComputeInput,
  type CashSplitState,
} from '../shared/cashSplit';

function makeInput(partial: Partial<CashSplitComputeInput> = {}): CashSplitComputeInput {
  return {
    total: 0,
    persons: ['A', 'B', 'C', 'D'].map((n) => ({ id: n, name: n, included: true })),
    items: [],
    ...partial,
  };
}

const payout = (r: ReturnType<typeof computeCashSplit>) => Object.fromEntries(r.persons.map((p) => [p.personId, p.payout]));

describe('現金分配計算機：計算', () => {
  it('沒有項目時主金額直接平分', () => {
    const r = computeCashSplit(makeInput({ total: 10000 }));
    expect(payout(r)).toEqual({ A: 2500, B: 2500, C: 2500, D: 2500 });
    expect(r.payoutSum).toBe(10000);
  });

  it('項目只由勾選的人分擔', () => {
    const r = computeCashSplit(
      makeInput({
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

  it('未參與的人不分錢也不分擔', () => {
    const s = makeInput({ total: 9000, items: [{ id: 'i1', name: '雜支', amount: 600, bearerIds: ['A', 'D'], enabled: true }] });
    s.persons[3].included = false;
    const r = computeCashSplit(s);
    expect(r.participantCount).toBe(3);
    expect(payout(r)).toEqual({ A: 2400, B: 3000, C: 3000 });
  });

  it('停用的項目不扣除；沒有分擔者的項目列為未指定且不扣除', () => {
    const r = computeCashSplit(
      makeInput({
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
    const persons = ['A', 'B', 'C'].map((n) => ({ id: n, name: n, included: true }));
    const r = computeCashSplit({ total: 10000, persons, items: [{ id: 'i1', name: '費用', amount: 100, bearerIds: ['A', 'B', 'C'], enabled: true }] });
    expect(r.payoutSum).toBe(9900);
    const r2 = computeCashSplit({ total: 10001, persons, items: [] });
    expect(r2.persons.map((p) => p.payout)).toEqual([3334, 3334, 3333]);
    expect(r2.persons.filter((p) => p.adjustment !== 0)).toHaveLength(1);
  });

  it('扣除超過可分得金額時為負數（代表要補錢）', () => {
    const r = computeCashSplit(makeInput({ total: 1000, items: [{ id: 'i1', name: '大額', amount: 600, bearerIds: ['A'], enabled: true }] }));
    expect(payout(r).A).toBe(-350);
    expect(r.payoutSum).toBe(400);
  });

  it('沒有參與者時不會出錯', () => {
    const s = makeInput({ total: 1000 });
    s.persons.forEach((p) => (p.included = false));
    expect(computeCashSplit(s).persons).toEqual([]);
  });
});

describe('現金分配計算機：多份分配單與多筆收入（v2.10.0）', () => {
  const base: CashSplitState = {
    version: 2,
    persons: [
      { id: 'A', name: '小明' },
      { id: 'B', name: '小華' },
      { id: 'C', name: '阿美' },
    ],
    sheets: [
      {
        id: 's1',
        name: '11 月租金',
        date: '2026-11-30',
        incomes: [
          { id: 'x1', label: '房客 A', amount: 8000 },
          { id: 'x2', label: '房客 B', amount: 12000 },
        ],
        excludedPersonIds: ['C'],
        items: [{ id: 'i1', name: '清潔費', amount: 400, bearerIds: ['A', 'B', 'C'], enabled: true }],
        createdAt: '2026-11-30T00:00:00Z',
        updatedAt: '2026-11-30T00:00:00Z',
      },
    ],
    activeSheetId: 's1',
  };

  it('主金額是多筆收入的合計；不參與的人不分錢，也不分擔項目', () => {
    expect(cashSplitSheetTotal(base.sheets[0])).toBe(20000);
    const r = computeCashSplit(cashSplitComputeInput(base, base.sheets[0]));
    expect(r.participantCount).toBe(2);
    expect(Object.fromEntries(r.persons.map((p) => [p.name, p.payout]))).toEqual({ 小明: 9800, 小華: 9800 });
  });

  it('新增沿用項目與分擔人但金額清空；複製則整份照抄', () => {
    const tpl = createCashSplitSheet(base.sheets[0], 'template', '12 月租金', '2026-12-31');
    expect(tpl).toMatchObject({ name: '12 月租金', date: '2026-12-31', excludedPersonIds: ['C'] });
    expect(tpl.incomes).toHaveLength(1);
    expect(tpl.incomes[0].amount).toBe(0);
    expect(tpl.items.map((i) => [i.name, i.amount, i.bearerIds])).toEqual([['清潔費', 0, ['A', 'B', 'C']]]);
    expect(tpl.items[0].id).not.toBe('i1');
    const copy = createCashSplitSheet(base.sheets[0], 'copy', '副本');
    expect(cashSplitSheetTotal(copy)).toBe(20000);
    expect(copy.items[0].amount).toBe(400);
    expect(createCashSplitSheet(base.sheets[0], 'blank', '空白').items).toEqual([]);
  });

  it('分配單依日期新到舊排序；刪除人員會從所有分配單移除', () => {
    const s2 = createCashSplitSheet(base.sheets[0], 'copy', '12 月', '2026-12-31');
    const state: CashSplitState = { ...base, sheets: [...base.sheets, s2] };
    expect(sortedCashSplitSheets(state).map((s) => s.name)).toEqual(['12 月', '11 月租金']);
    const removed = removeCashSplitPerson(state, 'C');
    expect(removed.persons.map((p) => p.id)).toEqual(['A', 'B']);
    for (const sh of removed.sheets) {
      expect(sh.excludedPersonIds).toEqual([]);
      expect(sh.items[0].bearerIds).toEqual(['A', 'B']);
    }
  });

  it('v2.6.0～v2.9.x 的單一分配自動轉成一份分配單', () => {
    const s = normalizeCashSplitState({
      version: 1,
      total: 1500,
      persons: [
        { id: 'A', name: ' 小明 ', included: true },
        { id: 'B', name: '小華', included: false },
        { id: 'A', name: '重複' },
      ],
      items: [{ id: 'i1', name: '費用', amount: 'abc', bearerIds: ['A', 'ghost', 'A'] }],
    });
    expect(s.version).toBe(2);
    expect(s.persons).toEqual([
      { id: 'A', name: '小明' },
      { id: 'B', name: '小華' },
    ]);
    expect(s.sheets).toHaveLength(1);
    expect(s.sheets[0]).toMatchObject({ incomes: [{ label: '', amount: 1500 }], excludedPersonIds: ['B'] });
    expect(s.sheets[0].items[0]).toEqual({ id: 'i1', name: '費用', amount: 0, bearerIds: ['A'], enabled: true });
    expect(s.activeSheetId).toBe(s.sheets[0].id);
    expect(normalizeCashSplitState(null)).toEqual({ version: 2, persons: [], sheets: [], activeSheetId: null });
    expect(normalizeCashSplitState('not json').sheets).toEqual([]);
  });

  it('壞掉的 version 2 資料會被整理；空白狀態判斷', () => {
    const s = normalizeCashSplitState({
      version: 2,
      persons: [{ id: 'A', name: 'A' }],
      sheets: [{ id: 's', name: '', date: 'bad', incomes: [{ id: 'x', amount: '5' }], excludedPersonIds: ['A', 'ghost'], items: [] }, 'x'],
      activeSheetId: 'missing',
    });
    expect(s.sheets[0]).toMatchObject({ name: '分配單', incomes: [{ id: 'x', label: '', amount: 5 }], excludedPersonIds: ['A'] });
    expect(s.sheets[0].date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(s.activeSheetId).toBe('s');
    expect(isEmptyCashSplitState(normalizeCashSplitState(null))).toBe(true);
    expect(isEmptyCashSplitState(s)).toBe(false);
  });

  it('結算文字包含分配單名稱、每筆收入與每人實得', () => {
    const txt = formatCashSplitText(computeCashSplit(cashSplitComputeInput(base, base.sheets[0])), base.sheets[0]);
    expect(txt).toContain('💰 11 月租金（2026/11/30）');
    expect(txt).toContain('＋ 房客 A 8,000');
    expect(txt).toContain('▸ 小明：9,800 元');
    expect(txt).toContain('− 清潔費 200');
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
  version: 2,
  persons: [
    { id: 'a', name: '小明' },
    { id: 'b', name: '小華' },
  ],
  sheets: [
    {
      id: 's1',
      name: '12 月租金',
      date: '2026-12-01',
      incomes: [{ id: 'x1', label: '房客 A', amount: 20000 }],
      excludedPersonIds: ['b'],
      items: [{ id: 'i1', name: '清潔費', amount: 400, bearerIds: ['a', 'b'], enabled: true }],
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    },
  ],
  activeSheetId: 's1',
};
const EMPTY: CashSplitState = { version: 2, persons: [], sheets: [], activeSheetId: null };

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

    await laptop.saveCashSplit(EMPTY);
    expect((await laptop.syncNow(true)).ok).toBe(true);
    expect((await phone.syncNow(true)).ok).toBe(true);
    expect(phone.getSnapshot().settings.cashSplit).toEqual(EMPTY);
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
    expect((await saveSettings(db, { monthlyDailyBudget: 50000, cashSplit: EMPTY })).rejected).toEqual([]);
    const res = await saveSettings(db, { monthlyDailyBudget: 50000, cashSplit: SAMPLE });
    expect(res.rejected).toHaveLength(1);
    expect(res.rejected?.[0]?.reason).toMatch(/現金分配/);
  });
});
