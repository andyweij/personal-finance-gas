/**
 * v2.8.0：Memo 同步、備份與連結流水帳（migration 0030 memos）。
 */
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import {
  MEMO_BODY_MAX,
  buildCashflowMemoIndex,
  memoCopyText,
  memoDisplayTitle,
  memoPreviewLines,
  memosForCashflow,
  validateMemoInput,
} from '../shared/memo';
import type { Memo } from '../shared/types';
import { exportFullSnapshot, importFullSnapshot, processSyncRequest } from '../worker/sync';
import { saveWarrantyMemo } from '../web/src/ui/warrantyEntry';
import { LocalFinanceDB } from '../web/src/db/localDb';
import { SyncEngine } from '../web/src/sync/syncEngine';
import { createTestD1 } from './helpers/mockD1';

const UID = 'u-memo';

async function seedUser(db: D1Database, userId = UID) {
  const now = '2026-01-01T00:00:00.000Z';
  await db
    .prepare(
      `INSERT OR IGNORE INTO users (id, username, display_name, role, password_hash, password_salt, created_at, updated_at)
       VALUES (?, ?, ?, 'member', 'hash', 'salt', ?, ?)`
    )
    .bind(userId, userId, userId, now, now)
    .run();
}

function makeEngine(db: D1Database) {
  return new SyncEngine(new LocalFinanceDB(`memo-${crypto.randomUUID()}`), {
    isOnline: () => true,
    fetchImpl: (async (_i: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}'));
      return new Response(JSON.stringify(await processSyncRequest(db, UID, body)), { status: 200 });
    }) as typeof fetch,
  });
}

it('syncs a warranty Memo and its new cashflow together in a non-default ledger', async () => {
  const db = createTestD1();
  await seedUser(db);
  const engine = makeEngine(db);
  await engine.init();
  const ledger = await engine.saveLedger({ name: '採購', includeInNetWorth: false });
  const cashflow = await engine.addCashFlow({
    date: '2026-11-30', type: '日常花費', category: '其他', itemName: '螢幕',
    amount: 10000, currency: 'TWD', ledgerId: ledger.id,
  });
  expect(await saveWarrantyMemo(engine, cashflow, {
    title: '螢幕保固', modelOrSpec: 'Panel X', warrantyMonths: 3, serialOrOrderNo: 'MS1', checklistItems: [],
  })).toBeUndefined();
  await engine.syncNow();
  const row = await db.prepare('SELECT ledger_id, linked_cashflow_ids_json, body FROM memos WHERE user_id = ?')
    .bind(UID).first<{ ledger_id: string; linked_cashflow_ids_json: string; body: string }>();
  expect(row).toMatchObject({
    ledger_id: ledger.id,
    linked_cashflow_ids_json: JSON.stringify([cashflow.id]),
    body: expect.stringContaining('保固到期日：2027-02-28'),
  });
  await engine.destroy();
});

function upsertMemo(db: D1Database, id: string, payload: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return processSyncRequest(db, UID, {
    sinceSeq: 0,
    clientEpoch: 1,
    mutations: [
      {
        mutationId: crypto.randomUUID(),
        entity: 'memo',
        op: 'upsert',
        recordId: id,
        clientTimestamp: new Date().toISOString(),
        isNewRecord: true,
        baseVersion: null,
        payload,
        ...extra,
      },
    ] as never,
  });
}

function memo(partial: Partial<Memo>): Memo {
  return {
    id: 'm1',
    ledgerId: 'default',
    title: '',
    body: '',
    pinned: false,
    color: '',
    tags: [],
    linkedCashflowIds: [],
    sortOrder: 0,
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    ...partial,
  };
}

describe('Memo：輸入驗證與輔助函式', () => {
  it('v2.61.0 一鍵複製：有標題時以「# 標題」開頭，沒有標題時只複製內文', () => {
    expect(memoCopyText({ title: ' 採買 ', body: '- [ ] 牛奶\n- [x] 雞蛋' })).toBe('# 採買\n\n- [ ] 牛奶\n- [x] 雞蛋');
    expect(memoCopyText({ title: '  ', body: '統編 12345678' })).toBe('統編 12345678');
    expect(memoCopyText({ title: '', body: '' })).toBe('');
  });

  it('整理標題、顏色、標籤與連結；超過內文上限丟出錯誤', () => {
    const v = validateMemoInput({
      title: ' 電腦\n規格 ',
      body: 'a\r\nb',
      color: 'red',
      tags: ['#3C', '3C', ' 保固 '],
      linkedCashflowIds: ['cf1', 'cf1', 3, 'cf2'],
      pinned: 1,
    });
    expect(v).toMatchObject({
      ledgerId: 'default',
      title: '電腦 規格',
      body: 'a\nb',
      color: '',
      tags: ['3C', '保固'],
      linkedCashflowIds: ['cf1', 'cf2'],
      pinned: true,
    });
    expect(validateMemoInput({ linkedCashflowIds: Array.from({ length: 30 }, (_, i) => `c${i}`) }).linkedCashflowIds).toHaveLength(20);
    expect(() => validateMemoInput({ body: 'x'.repeat(MEMO_BODY_MAX + 1) })).toThrow(/20,000/);
  });

  it('沒有標題時用內文第一行；摘要略過標題行並保留待辦行號', () => {
    const m = memo({ body: '# 日本行程\n\n- [x] 訂機票\n- [ ] 買 Suica\n1. 江之電\n2. 長谷寺' });
    expect(memoDisplayTitle(m)).toBe('日本行程');
    expect(memoPreviewLines(m)).toEqual([
      { kind: 'task', text: '訂機票', done: true, lineIndex: 2 },
      { kind: 'task', text: '買 Suica', done: false, lineIndex: 3 },
      { kind: 'bullet', text: '江之電' },
    ]);
    expect(memoDisplayTitle(memo({}))).toBe('未命名 Memo');
  });

  it('反查某筆流水帳連結的 memo（略過已刪除）', () => {
    const memos = [
      memo({ id: 'a', linkedCashflowIds: ['cf1', 'cf2'], updatedAt: '2026-12-02T00:00:00Z' }),
      memo({ id: 'b', linkedCashflowIds: ['cf1'], updatedAt: '2026-12-03T00:00:00Z' }),
      memo({ id: 'c', linkedCashflowIds: ['cf1'], deletedAt: '2026-12-04T00:00:00Z' }),
    ];
    expect(memosForCashflow(memos, 'cf1').map((m) => m.id)).toEqual(['b', 'a']);
    const index = buildCashflowMemoIndex(memos);
    expect(index.get('cf2')?.map((m) => m.id)).toEqual(['a']);
    expect(index.has('cf3')).toBe(false);
  });
});

describe('Memo：同步', () => {
  it('一台裝置新增、修改、刪除，另一台同步取得', async () => {
    const db = createTestD1();
    await seedUser(db);
    const phone = makeEngine(db);
    await phone.init();
    expect((await phone.syncNow(true)).ok).toBe(true);
    const saved = await phone.saveMemo({ title: 'MacBook 規格', body: '## 規格\n- 24GB', linkedCashflowIds: ['cf-mac'], pinned: true });
    expect((await phone.syncNow(true)).ok).toBe(true);

    const laptop = makeEngine(db);
    await laptop.init();
    expect((await laptop.syncNow(true)).ok).toBe(true);
    expect(laptop.getSnapshot().memos).toHaveLength(1);
    expect(laptop.getSnapshot().memos?.[0]).toMatchObject({ title: 'MacBook 規格', pinned: true, linkedCashflowIds: ['cf-mac'] });

    await laptop.saveMemo({ id: saved.id, body: '## 規格\n- 24GB\n- 1TB' });
    expect((await laptop.syncNow(true)).ok).toBe(true);
    expect((await phone.syncNow(true)).ok).toBe(true);
    expect(phone.getSnapshot().memos?.[0].body).toBe('## 規格\n- 24GB\n- 1TB');
    expect(phone.getSnapshot().memos?.[0].title).toBe('MacBook 規格');

    await phone.deleteMemo(saved.id);
    expect((await phone.syncNow(true)).ok).toBe(true);
    expect((await laptop.syncNow(true)).ok).toBe(true);
    expect(laptop.getSnapshot().memos).toEqual([]);
  });

  it('伺服器拒絕超過上限的內文', async () => {
    const db = createTestD1();
    await seedUser(db);
    const res = await upsertMemo(db, 'm-big', { body: 'x'.repeat(MEMO_BODY_MAX + 1) });
    expect(res.rejected).toHaveLength(1);
    expect(res.rejected[0].reason).toMatch(/20,000/);
  });

  it('memo 不能放進共同帳本（v2.9.0 才支援共用）', async () => {
    const db = createTestD1();
    await seedUser(db);
    const res = await upsertMemo(db, 'm-shared', { body: 'x', ledgerId: 'led_home' }, { sharedLedgerId: 'led_home' });
    expect(res.rejected).toHaveLength(1);
  });

  it('尚未套用 0030：寫入時明確提示遷移，同步其他資料不受影響', async () => {
    const db = createTestD1({ stopBefore: '0030' });
    await seedUser(db);
    const pull = await processSyncRequest(db, UID, { sinceSeq: 0, clientEpoch: 1, mutations: [] });
    expect(pull.ok).toBe(true);
    expect(pull.delta.memos).toEqual([]);
    const res = await upsertMemo(db, 'm1', { body: 'hello' });
    expect(res.rejected).toHaveLength(1);
    expect(res.rejected[0].reason).toMatch(/0030/);
  });
});

describe('Memo：備份', () => {
  it('匯出再匯入保留 memo 與連結', async () => {
    const db = createTestD1();
    await seedUser(db);
    expect((await upsertMemo(db, 'm1', { title: '保固', body: '- 到 2027', linkedCashflowIds: ['cf1'], tags: ['3C'] })).rejected).toEqual([]);
    const snap = await exportFullSnapshot(db, UID);
    expect(snap.memos).toHaveLength(1);
    const db2 = createTestD1();
    await seedUser(db2);
    await importFullSnapshot(db2, UID, snap, 'replace');
    const back = await exportFullSnapshot(db2, UID);
    expect(back.memos?.[0]).toMatchObject({ id: 'm1', title: '保固', body: '- 到 2027', linkedCashflowIds: ['cf1'], tags: ['3C'] });
  });

  it('匯入含 memo 的備份到未遷移的資料庫時失敗並提示', async () => {
    const db = createTestD1();
    await seedUser(db);
    await upsertMemo(db, 'm1', { body: 'x' });
    const snap = await exportFullSnapshot(db, UID);
    const old = createTestD1({ stopBefore: '0030' });
    await seedUser(old);
    await expect(importFullSnapshot(old, UID, snap, 'replace')).rejects.toThrow(/0030/);
  });
});
