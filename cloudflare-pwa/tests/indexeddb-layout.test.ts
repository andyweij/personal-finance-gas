/**
 * Pkg I1（SDD_indexeddb_record_store.md §2.3）：IndexedDB 降版保護與升級提示。
 * 以手動建立的 `records` store 與 `layout = 'records-v2'` 模擬 I2 的資料庫，
 * 搭配真實的 LocalFinanceDB／SyncEngine 與 fake-indexeddb。
 */
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AUTH_META_FIELDS, LocalFinanceDB, OpenCancelledError, UpgradeFailedError } from '../web/src/db/localDb';
import {
  DB_CLOSED_BY_UPGRADE_MESSAGE,
  MAX_OPEN_ATTEMPTS,
  OPEN_BLOCKED_NOTICE_MS,
  classifyLayout,
  type LayoutProbe,
} from '../web/src/db/dbLayout';
import { SyncEngine } from '../web/src/sync/syncEngine';
import { CASHFLOW_TYPES } from '../shared/constants';
import type { SyncMutation, SyncResponse } from '../shared/types';

/* ------------------------------------------------------------------ raw IndexedDB helpers */

function rawOpen(name: string, version?: number, onUpgrade?: (db: IDBDatabase, tx: IDBTransaction) => void): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = version === undefined ? indexedDB.open(name) : indexedDB.open(name, version);
    req.onupgradeneeded = () => onUpgrade?.(req.result, req.transaction as IDBTransaction);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function reqP<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    tx.onerror = () => reject(tx.error);
  });
}

interface DbDump {
  version: number;
  storeNames: string[];
  kv: Record<string, unknown>;
  outbox: unknown[];
  records: unknown[] | null;
}

async function dump(name: string): Promise<DbDump> {
  const db = await rawOpen(name);
  try {
    const storeNames = Array.from(db.objectStoreNames).sort();
    const kv: Record<string, unknown> = {};
    let outbox: unknown[] = [];
    let records: unknown[] | null = null;
    if (storeNames.length > 0) {
      const tx = db.transaction(storeNames, 'readonly');
      if (storeNames.includes('kv')) {
        const store = tx.objectStore('kv');
        const keys = (await reqP(store.getAllKeys())) as string[];
        const values = await reqP(store.getAll());
        keys.forEach((k, i) => {
          kv[String(k)] = values[i];
        });
      }
      if (storeNames.includes('outbox')) outbox = await reqP(tx.objectStore('outbox').getAll());
      if (storeNames.includes('records')) records = await reqP(tx.objectStore('records').getAll());
    }
    return { version: db.version, storeNames, kv, outbox, records };
  } finally {
    db.close();
  }
}

async function putKv(name: string, entries: Record<string, unknown>, deleteKeys: string[] = []): Promise<void> {
  const db = await rawOpen(name);
  const tx = db.transaction('kv', 'readwrite');
  for (const [k, v] of Object.entries(entries)) tx.objectStore('kv').put(v, k);
  for (const k of deleteKeys) tx.objectStore('kv').delete(k);
  await txDone(tx);
  db.close();
}

async function putOutbox(name: string, mutation: SyncMutation): Promise<void> {
  const db = await rawOpen(name);
  const tx = db.transaction('outbox', 'readwrite');
  tx.objectStore('outbox').put(mutation);
  await txDone(tx);
  db.close();
}

async function currentVersion(name: string): Promise<number> {
  const db = await rawOpen(name);
  const v = db.version;
  db.close();
  return v;
}

/** 模擬 I2 的升級：以「目前版本 + 1」建立 records store、刪除 kv.snapshot、寫入 layout = 'records-v2' */
async function simulateI2Upgrade(name: string, records: Array<{ f: string; k: string; v: unknown }> = []): Promise<void> {
  const v = await currentVersion(name);
  const db = await rawOpen(name, v + 1, (raw, tx) => {
    if (!raw.objectStoreNames.contains('kv')) raw.createObjectStore('kv');
    if (!raw.objectStoreNames.contains('outbox')) {
      raw.createObjectStore('outbox', { keyPath: 'mutationId' }).createIndex('clientTimestamp', 'clientTimestamp');
    }
    if (!raw.objectStoreNames.contains('records')) raw.createObjectStore('records', { keyPath: ['f', 'k'] });
    const store = tx.objectStore('records');
    for (const r of records) store.put(r);
    tx.objectStore('kv').delete('snapshot');
    tx.objectStore('kv').put('records-v2', 'layout');
  });
  db.close();
}

/** 只把版本號往上加（模擬其他分頁完成一次不改結構的轉換） */
async function bumpVersion(name: string, by: number): Promise<void> {
  const v = await currentVersion(name);
  const db = await rawOpen(name, v + by, () => undefined);
  db.close();
}

const LOCK_META = {
  pinEnabled: true,
  pinId: 'pin-abc',
  pinCheckedAt: 1_700_000_000_000,
  pinLocal: { v: 1, salt: 'salt-1', hash: 'hash-1', iterations: 100000 },
  offlinePinEnabled: false,
  pinRev: 7,
  legacyPinState: { salt: 'old', failCount: 1, retired: null },
  pinSalt: 'legacy-salt',
  pinHash: 'legacy-hash',
  biometricLockEnabled: true,
  passkeys: [{ credentialId: 'cred-1', name: 'iPhone' }],
};

function mutation(id: string, itemName: string): SyncMutation {
  return {
    mutationId: id,
    entity: 'cashflow',
    op: 'upsert',
    recordId: `rec-${id}`,
    clientTimestamp: '2026-12-01T00:00:00.000Z',
    baseVersion: null,
    isNewRecord: true,
    payload: {
      id: `rec-${id}`,
      date: '2026-12-01',
      yearMonth: '2026-12',
      type: CASHFLOW_TYPES.DAILY_EXPENSE,
      category: '餐飲',
      itemName,
      amount: 100,
      currency: 'TWD',
      fxRate: 1,
      twdAmount: 100,
      source: '手動',
      note: '',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
      deletedAt: null,
    },
  };
}

/**
 * 建立一個模擬 I2 的資料庫：先以 I1 建立整份快照的資料庫並放入 outbox、frozen_outbox、rejections、meta、雜項 key，
 * 再模擬 I2 升級（records store + layout = 'records-v2'）。
 */
async function seedRecordsV2(name: string, opts: { outbox?: SyncMutation[] } = {}): Promise<void> {
  const db = new LocalFinanceDB(name);
  await db.open();
  db.close();
  await putKv(name, {
    meta: {
      lastSyncedAt: '2026-12-01T00:00:00.000Z',
      syncCursor: 42,
      dataEpoch: 3,
      pendingFullResync: false,
      sharedCursors: { 'shared-1': { seq: 9 } },
      sharedLedgers: [{ id: 'shared-1' }],
      ...LOCK_META,
    },
    snapshot_rev: 5,
    frozen_outbox: [mutation('frozen-1', '凍結的異動')],
    rejections: [{ mutationId: 'rej-1', entity: 'cashflow', op: 'upsert', recordId: 'r1', reason: 'x' }],
    conflicts: [],
    einvoice_imports: { '2026-11': ['AB12345678'] },
    insight_dismissed: ['tip-1'],
    upgrade_orphans: [{ f: 'cashflowLogs', v: { note: '缺鍵紀錄' } }],
  });
  for (const m of opts.outbox ?? [mutation('out-1', '待送異動一'), mutation('out-2', '待送異動二')]) {
    await putOutbox(name, m);
  }
  await simulateI2Upgrade(name, [
    { f: 'cashflowLogs', k: 'server-old', v: { id: 'server-old', itemName: '舊的本機副本' } },
    { f: 'settings', k: '_', v: { monthlyDailyBudget: 1 } },
  ]);
}

const names: string[] = [];
function freshName(): string {
  const name = `idb-layout-${crypto.randomUUID()}`;
  names.push(name);
  return name;
}

afterEach(() => {
  vi.restoreAllMocks();
});

/* ------------------------------------------------------------------ detectLayout table */

describe('Pkg I1 classifyLayout (§2.1 判定表)', () => {
  const base: LayoutProbe = { storeNames: ['kv', 'outbox'], hasLayoutKey: false, layoutValue: undefined, hasCrypto: false, hasSnapshot: true };

  it('依判定表回傳結構', () => {
    expect(classifyLayout(base)).toBe('snapshot-v1');
    expect(classifyLayout({ ...base, hasLayoutKey: true, layoutValue: 'snapshot-v1' })).toBe('snapshot-v1');
    expect(classifyLayout({ ...base, storeNames: ['kv', 'outbox', 'records'], hasLayoutKey: true, layoutValue: 'records-v2', hasSnapshot: false })).toBe('records-v2');
    expect(classifyLayout({ ...base, hasLayoutKey: true, layoutValue: 'records-v2' })).toBe('ambiguous');
    expect(classifyLayout({ ...base, storeNames: ['kv', 'outbox', 'records'], hasLayoutKey: true, layoutValue: 'snapshot-v1' })).toBe('ambiguous');
    expect(classifyLayout({ ...base, storeNames: ['kv', 'outbox', 'records'], hasSnapshot: false })).toBe('records-v2');
    expect(classifyLayout({ ...base, storeNames: ['kv', 'outbox', 'records'], hasSnapshot: true })).toBe('ambiguous');
    expect(classifyLayout({ ...base, storeNames: ['kv', 'outbox', 'mystery'] })).toBe('unknown');
  });

  it('kv 有 crypto key 時一律為 unknown，優先於其他列', () => {
    for (const layoutValue of [undefined, 'snapshot-v1', 'records-v2', 'records-v2-enc', 'whatever']) {
      for (const storeNames of [['kv', 'outbox'], ['kv', 'outbox', 'records']]) {
        expect(
          classifyLayout({ storeNames, hasLayoutKey: layoutValue !== undefined, layoutValue, hasCrypto: true, hasSnapshot: false })
        ).toBe('unknown');
      }
    }
  });

  it('標記值不在認得的清單中時為 unknown', () => {
    for (const layoutValue of ['records-v2-enc', 'records-v3', '', null, 2]) {
      expect(
        classifyLayout({ storeNames: ['kv', 'outbox', 'records'], hasLayoutKey: true, layoutValue, hasCrypto: false, hasSnapshot: false })
      ).toBe('unknown');
    }
  });
});

/* ------------------------------------------------------------------ open() on supported layouts */

describe('Pkg I1 open()：支援的結構', () => {
  it('新資料庫建立本版本的結構並寫入標記', async () => {
    const name = freshName();
    const db = new LocalFinanceDB(name);
    expect(await db.open()).toEqual({ converted: null });
    db.close();
    const d = await dump(name);
    expect(d.version).toBe(1);
    expect(d.storeNames).toEqual(['kv', 'outbox']);
    expect(d.kv.layout).toBe('snapshot-v1');
  });

  it('I1 之前的資料庫（沒有標記）：在一般交易中補寫標記，不動資料也不升版', async () => {
    const name = freshName();
    const raw = await rawOpen(name, 1, (db) => {
      db.createObjectStore('kv');
      db.createObjectStore('outbox', { keyPath: 'mutationId' }).createIndex('clientTimestamp', 'clientTimestamp');
    });
    raw.close();
    await putKv(name, { snapshot: { cashflowLogs: [{ id: 'a', itemName: '舊資料' }] }, snapshot_rev: 3 });
    const before = await dump(name);

    const db = new LocalFinanceDB(name);
    expect(await db.open()).toEqual({ converted: null });
    const snap = await db.getSnapshot();
    expect(snap.cashflowLogs.map((l) => l.id)).toEqual(['a']);
    db.close();

    const after = await dump(name);
    expect(after.version).toBe(1);
    expect(after.kv.layout).toBe('snapshot-v1');
    const { layout: _layout, ...rest } = after.kv;
    expect(rest).toEqual(before.kv);
  });
});

/* ------------------------------------------------------------------ §2.3 降版轉換 */

describe('Pkg I1 §2.3 降版轉換', () => {
  it('records-v2 → snapshot-v1：版本 + 1、保留待送與雜項、清除游標；同步後恢復伺服器資料與待送異動', async () => {
    const name = freshName();
    await seedRecordsV2(name);
    const before = await dump(name);
    expect(before.storeNames).toContain('records');

    const db = new LocalFinanceDB(name);
    const requests: Array<Record<string, unknown>> = [];
    // a minimal server: keeps every record it has applied and returns all of them on each pull
    const serverLogs = new Map<string, Record<string, unknown>>([
      [
        'server-1',
        {
          id: 'server-1',
          date: '2026-12-02',
          yearMonth: '2026-12',
          type: CASHFLOW_TYPES.FIXED_INCOME,
          category: '薪資',
          itemName: '伺服器上的資料',
          amount: 1000,
          currency: 'TWD',
          fxRate: 1,
          twdAmount: 1000,
          source: '手動',
          note: '',
          createdAt: '2026-12-02T00:00:00.000Z',
          updatedAt: '2026-12-02T00:00:00.000Z',
          deletedAt: null,
          version: 1,
        },
      ],
    ]);
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}'));
      requests.push(body);
      const muts = (body.mutations || []) as SyncMutation[];
      for (const m of muts) serverLogs.set(m.recordId, { ...(m.payload as Record<string, unknown>), version: 1 });
      const response = {
        ok: true,
        serverTime: '2026-12-10T00:00:00.000Z',
        ackedMutationIds: muts.map((m) => m.mutationId),
        rejected: [],
        delta: {
          cashflowLogs: Array.from(serverLogs.values()),
          recurringItems: [],
          sinkingItems: [],
          assetItems: [],
          netWorthHistory: [],
          rentUtilityRecords: [],
          rentUtilityRents: null,
        },
      } as unknown as SyncResponse;
      return new Response(JSON.stringify(response), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const engine = new SyncEngine(db, { fetchImpl: fetchImpl as unknown as typeof fetch, isOnline: () => true });
    const outcome = await engine.init();
    expect(outcome.converted).toBe('records-v2-to-snapshot-v1');

    const after = await dump(name);
    expect(after.version).toBe(before.version + 1);
    expect(after.storeNames).toEqual(['kv', 'outbox']);
    expect(after.kv.layout).toBe('snapshot-v1');
    expect(after.outbox).toEqual(before.outbox);
    for (const key of ['frozen_outbox', 'rejections', 'conflicts', 'einvoice_imports', 'insight_dismissed', 'upgrade_orphans']) {
      expect(after.kv[key]).toEqual(before.kv[key]);
    }
    const metaBefore = before.kv.meta as Record<string, unknown>;
    const metaAfter = after.kv.meta as Record<string, unknown>;
    for (const field of AUTH_META_FIELDS) expect(metaAfter[field]).toEqual(metaBefore[field]);
    expect(metaAfter.syncCursor).toBeNull();
    expect(metaAfter.lastSyncedAt).toBeNull();
    expect(metaAfter.pendingFullResync).toBe(true);
    expect(metaAfter.sharedCursors).toBeUndefined();
    expect(metaAfter.dataEpoch).toBe(3);
    expect(metaAfter.sharedLedgers).toEqual(metaBefore.sharedLedgers);
    expect(after.kv.snapshot).toBeUndefined();
    expect(after.kv.snapshot_rev).toBe(6);

    // the snapshot starts empty
    expect(engine.getSnapshot().cashflowLogs).toEqual([]);

    const res = await engine.syncNow();
    expect(res.error ?? null).toBeNull();
    expect(res.ok).toBe(true);
    expect(requests[0].sinceSeq).toBeNull();
    const sent = requests.flatMap((r) => ((r.mutations || []) as SyncMutation[]).map((m) => m.mutationId));
    expect(sent.sort()).toEqual(['out-1', 'out-2']);
    expect(await db.getOutbox()).toHaveLength(0);
    const ids = engine.getSnapshot().cashflowLogs.map((l) => l.id).sort();
    expect(ids).toEqual(['rec-out-1', 'rec-out-2', 'server-1']);
    await engine.destroy();
    db.close();
  });

  it('kv 殘留 snapshot 時原樣搬到 cleared_snapshot_backups，不刪除', async () => {
    const name = freshName();
    await seedRecordsV2(name);
    await putKv(name, { snapshot: { cashflowLogs: [{ id: 'left-over' }] } });
    const db = new LocalFinanceDB(name);
    expect((await db.open()).converted).toBe('records-v2-to-snapshot-v1');
    db.close();
    const after = await dump(name);
    expect(after.kv.snapshot).toBeUndefined();
    expect(after.kv.cleared_snapshot_backups).toEqual([
      { clearedAt: expect.any(String), snapshot: { cashflowLogs: [{ id: 'left-over' }] } },
    ]);
  });
});

/* ------------------------------------------------------------------ §2.3 轉換失敗 */

describe('Pkg I1 §2.3 轉換失敗', () => {
  it('版本變更交易中發生錯誤：版本、layout 與所有 store 都不變；重試後成功', async () => {
    const name = freshName();
    await seedRecordsV2(name);
    const before = await dump(name);

    const proto = IDBDatabase.prototype as unknown as { deleteObjectStore: (n: string) => void };
    const original = proto.deleteObjectStore;
    let failNext = true;
    proto.deleteObjectStore = function (this: IDBDatabase, storeName: string) {
      if (failNext) {
        failNext = false;
        throw new Error('simulated failure');
      }
      return original.call(this, storeName);
    };
    try {
      const db = new LocalFinanceDB(name);
      const err = await db.open().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(UpgradeFailedError);
      expect((err as UpgradeFailedError).reason).toBe('conversion_failed');
      expect((err as UpgradeFailedError).message).toBe('本機資料轉換失敗，資料未受影響。');
      expect(await dump(name)).toEqual(before);

      // retry succeeds
      expect((await db.open()).converted).toBe('records-v2-to-snapshot-v1');
      db.close();
      const after = await dump(name);
      expect(after.version).toBe(before.version + 1);
      expect(after.kv.layout).toBe('snapshot-v1');
    } finally {
      proto.deleteObjectStore = original;
    }
  });
});

/* ------------------------------------------------------------------ §2.3 其他分頁交錯寫入 */

describe('Pkg I1 §2.3 其他分頁交錯寫入', () => {
  it('B 在 A 開始轉換前送出的寫入交易，轉換後仍存在', async () => {
    const name = freshName();
    await seedRecordsV2(name);
    const b = await rawOpen(name);
    b.onversionchange = () => b.close();
    const tx = b.transaction('outbox', 'readwrite');
    tx.objectStore('outbox').put(mutation('from-b', '分頁 B 的異動'));
    const bDone = txDone(tx);

    const a = new LocalFinanceDB(name);
    expect((await a.open()).converted).toBe('records-v2-to-snapshot-v1');
    await bDone;
    expect((await a.getOutbox()).map((m) => m.mutationId).sort()).toEqual(['from-b', 'out-1', 'out-2']);
    a.close();
  });

  it('B 收到 versionchange（數字）後才寫入：寫入失敗、記憶體快照不變、同步排程停止、顯示重新整理', async () => {
    const name = freshName();
    const bDb = new LocalFinanceDB(name);
    const onDbClosedByUpgrade = vi.fn();
    const fetchImpl = vi.fn();
    const engine = new SyncEngine(bDb, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      isOnline: () => false,
      onDbClosedByUpgrade,
    });
    await engine.init();
    await engine.addCashFlow({
      date: '2026-12-01',
      type: CASHFLOW_TYPES.DAILY_EXPENSE,
      category: '餐飲',
      itemName: '轉換前的帳',
      amount: 50,
      currency: 'TWD',
    });
    const snapBefore = engine.getSnapshot();

    // another tab (I2) converts the database
    await simulateI2Upgrade(name);
    expect(onDbClosedByUpgrade).toHaveBeenCalledTimes(1);
    expect(engine.isDbClosedByUpgrade()).toBe(true);
    expect(bDb.isClosedByUpgrade()).toBe(true);

    await expect(
      engine.addCashFlow({
        date: '2026-12-02',
        type: CASHFLOW_TYPES.DAILY_EXPENSE,
        category: '餐飲',
        itemName: '轉換後才寫',
        amount: 60,
        currency: 'TWD',
      })
    ).rejects.toThrow(DB_CLOSED_BY_UPGRADE_MESSAGE);
    expect(engine.getSnapshot()).toBe(snapBefore);
    expect(engine.getSnapshot().cashflowLogs).toHaveLength(1);

    const res = await engine.syncNow();
    expect(res.ok).toBe(false);
    expect(res.error).toBe(DB_CLOSED_BY_UPGRADE_MESSAGE);
    expect(fetchImpl).not.toHaveBeenCalled();
    // direct database calls also report the reload message instead of "LocalFinanceDB is not open"
    await expect(bDb.getOutbox()).rejects.toThrow(DB_CLOSED_BY_UPGRADE_MESSAGE);

    // the write never reached the database
    const d = await dump(name);
    expect(d.outbox).toHaveLength(1);
    await engine.destroy();
  });
});

/* ------------------------------------------------------------------ §2.3 被擋住 */

describe('Pkg I1 §2.3 被擋住', () => {
  it('預設 3 秒後提示', () => {
    expect(OPEN_BLOCKED_NOTICE_MS).toBe(3000);
    expect(MAX_OPEN_ATTEMPTS).toBe(5);
  });

  it('B 不關閉連線：提示關閉其他分頁、資料庫不變；B 關閉後轉換完成且資料完整', async () => {
    const name = freshName();
    await seedRecordsV2(name);
    const before = await dump(name);
    const b = await rawOpen(name); // an old tab without the versionchange handler

    const onOpenBlocked = vi.fn();
    const a = new LocalFinanceDB(name, { onOpenBlocked, openBlockedNoticeMs: 30 });
    let settled = false;
    const opening = a.open().finally(() => {
      settled = true;
    });
    await new Promise((r) => setTimeout(r, 120));
    expect(onOpenBlocked).toHaveBeenCalledWith(true);
    expect(settled).toBe(false);
    // the database is untouched while blocked: B still reads its records
    const tx = b.transaction(['records', 'kv'], 'readonly');
    expect(await reqP(tx.objectStore('records').count())).toBe(2);
    expect(await reqP(tx.objectStore('kv').get('layout'))).toBe('records-v2');
    expect(b.version).toBe(before.version);

    b.close();
    expect((await opening).converted).toBe('records-v2-to-snapshot-v1');
    expect(onOpenBlocked).toHaveBeenLastCalledWith(false);
    a.close();
    const after = await dump(name);
    expect(after.version).toBe(before.version + 1);
    expect(after.outbox).toEqual(before.outbox);
    expect(after.kv.frozen_outbox).toEqual(before.kv.frozen_outbox);
  });

  it('A 在 B 關閉前就關閉：資料庫不變', async () => {
    const name = freshName();
    await seedRecordsV2(name);
    const before = await dump(name);
    const b = await rawOpen(name);

    const a = new LocalFinanceDB(name, { openBlockedNoticeMs: 30 });
    const opening = a.open().catch((e: unknown) => e);
    await new Promise((r) => setTimeout(r, 60));
    a.close(); // the tab running A is closed; its pending request is cancelled
    b.close();
    expect(await opening).toBeInstanceOf(OpenCancelledError);
    expect(await dump(name)).toEqual(before);
  });
});

/* ------------------------------------------------------------------ §2.3 重複轉換 */

describe('Pkg I1 §2.3 重複轉換', () => {
  it('兩個 I1 連線同時開啟：只有一個執行轉換，另一個不做任何事', async () => {
    const name = freshName();
    await seedRecordsV2(name);
    const before = await dump(name);
    const proto = IDBDatabase.prototype as unknown as { deleteObjectStore: (n: string) => void };
    const spy = vi.spyOn(proto, 'deleteObjectStore');

    const a = new LocalFinanceDB(name);
    const b = new LocalFinanceDB(name);
    const [ra, rb] = await Promise.all([a.open(), b.open()]);
    expect([ra.converted, rb.converted].filter(Boolean)).toEqual(['records-v2-to-snapshot-v1']);
    expect(spy).toHaveBeenCalledTimes(1);
    a.close();
    b.close();

    const after = await dump(name);
    expect(after.version).toBe(before.version + 1);
    expect(after.kv.layout).toBe('snapshot-v1');
    expect(after.kv.snapshot_rev).toBe(6); // incremented exactly once
    expect(after.outbox).toEqual(before.outbox);
  });
});

/* ------------------------------------------------------------------ §2.3 交錯轉換造成 VersionError */

describe('Pkg I1 §2.3 交錯轉換造成 VersionError', () => {
  it('A 讀到 N 後，其他連線完成兩次轉換（N+2）：A 收到 VersionError，重新探查後以 N+3 完成', async () => {
    const name = freshName();
    await seedRecordsV2(name);
    const n = await currentVersion(name);
    const versions: number[] = [];
    const a = new LocalFinanceDB(name, {
      beforeUpgradeOpen: async ({ currentVersion: v, attempt }) => {
        versions.push(v);
        if (attempt !== 1) return;
        // another I1 tab downgrades (N+1), then an I2 tab upgrades again (N+2)
        const other = new LocalFinanceDB(name);
        expect((await other.open()).converted).toBe('records-v2-to-snapshot-v1');
        other.close();
        await simulateI2Upgrade(name);
      },
    });
    expect((await a.open()).converted).toBe('records-v2-to-snapshot-v1');
    a.close();
    expect(versions).toEqual([n, n + 2]);
    const after = await dump(name);
    expect(after.version).toBe(n + 3);
    expect(after.kv.layout).toBe('snapshot-v1');
    expect(after.storeNames).toEqual(['kv', 'outbox']);
    expect(after.outbox.map((m) => (m as SyncMutation).mutationId).sort()).toEqual(['out-1', 'out-2']);
  });

  it('連續 5 次都收到 VersionError：回傳 UpgradeFailedError，資料不變', async () => {
    const name = freshName();
    await seedRecordsV2(name);
    let calls = 0;
    const a = new LocalFinanceDB(name, {
      beforeUpgradeOpen: async () => {
        calls += 1;
        await bumpVersion(name, 2);
      },
    });
    const err = await a.open().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UpgradeFailedError);
    expect((err as UpgradeFailedError).reason).toBe('version_retries_exhausted');
    expect(calls).toBe(5);
    const after = await dump(name);
    expect(after.kv.layout).toBe('records-v2');
    expect(after.storeNames).toContain('records');
  });
});

/* ------------------------------------------------------------------ §2.3 轉換期間的開啟請求 */

describe('Pkg I1 §2.3 轉換期間的開啟請求', () => {
  it('第三個連線等到轉換完成才開啟，並讀到新的 layout', async () => {
    const name = freshName();
    await seedRecordsV2(name);
    const proto = IDBDatabase.prototype as unknown as { deleteObjectStore: (n: string) => void };
    const original = proto.deleteObjectStore;
    let third: Promise<{ stores: string[]; layout: unknown }> | null = null;
    proto.deleteObjectStore = function (this: IDBDatabase, storeName: string) {
      if (!third) {
        // issued while the version-change transaction is running
        third = rawOpen(name).then(async (db) => {
          const layout = await reqP(db.transaction('kv', 'readonly').objectStore('kv').get('layout'));
          const stores = Array.from(db.objectStoreNames).sort();
          db.close();
          return { stores, layout };
        });
      }
      return original.call(this, storeName);
    };
    try {
      const a = new LocalFinanceDB(name);
      expect((await a.open()).converted).toBe('records-v2-to-snapshot-v1');
      expect(third).not.toBeNull();
      expect(await third).toEqual({ stores: ['kv', 'outbox'], layout: 'snapshot-v1' });
      a.close();
    } finally {
      proto.deleteObjectStore = original;
    }
  });
});

/* ------------------------------------------------------------------ §2.3 versionchange 分流 */

describe('Pkg I1 §2.3 versionchange 分流', () => {
  it('newVersion === null（其他分頁登出刪除資料庫）：行為與現在相同，不進入已停用狀態', async () => {
    const name = freshName();
    const db = new LocalFinanceDB(name);
    const onDbClosedByUpgrade = vi.fn();
    const engine = new SyncEngine(db, { fetchImpl: vi.fn() as unknown as typeof fetch, isOnline: () => false, onDbClosedByUpgrade });
    await engine.init();

    const other = new LocalFinanceDB(name);
    expect(await other.deleteDatabase()).toBe('deleted');
    expect(onDbClosedByUpgrade).not.toHaveBeenCalled();
    expect(engine.isDbClosedByUpgrade()).toBe(false);
    expect(db.isClosedByUpgrade()).toBe(false);
    await expect(db.getOutbox()).rejects.toThrow('LocalFinanceDB is not open');
    await engine.destroy();
  });
});

/* ------------------------------------------------------------------ unknown / ambiguous (§2.1 第 6 點) */

describe('Pkg I1 不認得的結構（unknown）', () => {
  async function expectUnknownUntouched(name: string): Promise<void> {
    const before = await dump(name);
    const db = new LocalFinanceDB(name);
    const err = await db.open().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UpgradeFailedError);
    expect((err as UpgradeFailedError).reason).toBe('unknown');
    expect((err as UpgradeFailedError).layout).toBe('unknown');
    expect((err as UpgradeFailedError).canClearCache).toBe(false);
    expect(await dump(name)).toEqual(before);
    // the clear path refuses too: it re-detects and falls back to a normal open, which fails the same way
    const err2 = await db.clearAmbiguousCache().catch((e: unknown) => e);
    expect((err2 as UpgradeFailedError).reason).toBe('unknown');
    expect(await dump(name)).toEqual(before);
  }

  it('kv 有 crypto key：不論標記是否存在、值是什麼，都判定為 unknown，所有 store 與 key 不變、不出現清除選項', async () => {
    const markers: Array<string | undefined> = [undefined, 'snapshot-v1', 'records-v2', 'records-v2-enc', 'something-else'];
    for (const marker of markers) {
      for (const withRecords of [false, true]) {
        const name = freshName();
        const db = new LocalFinanceDB(name);
        await db.open();
        db.close();
        if (withRecords) await simulateI2Upgrade(name, [{ f: 'cashflowLogs', k: 'x', v: 'ciphertext' }]);
        await putKv(
          name,
          { crypto: { v: 1, wrapped: 'opaque' }, ...(marker !== undefined ? { layout: marker } : {}), snapshot: 'ciphertext' },
          marker === undefined ? ['layout'] : []
        );
        await expectUnknownUntouched(name);
      }
    }
  });

  it("layout = 'records-v2-enc'（沒有 crypto）：判定為 unknown", async () => {
    const name = freshName();
    await seedRecordsV2(name, { outbox: [] });
    await putKv(name, { layout: 'records-v2-enc', frozen_outbox: [] });
    await expectUnknownUntouched(name);
  });

  it('有不認得的 store：判定為 unknown', async () => {
    const name = freshName();
    const db = new LocalFinanceDB(name);
    await db.open();
    db.close();
    const v = await currentVersion(name);
    (await rawOpen(name, v + 1, (raw) => raw.createObjectStore('future_store'))).close();
    await expectUnknownUntouched(name);
  });
});

describe('Pkg I1 無法判定的結構（ambiguous）與清除', () => {
  /** records store 與 kv.snapshot 同時存在、沒有標記 */
  async function seedAmbiguous(name: string, outbox: SyncMutation[] = []): Promise<void> {
    await seedRecordsV2(name, { outbox });
    await putKv(
      name,
      {
        snapshot: { cashflowLogs: [{ id: 'old', itemName: '舊快照', extra: '多餘欄位' }] },
        frozen_outbox: [],
        cleared_snapshot_backups: [{ clearedAt: '2026-01-01T00:00:00.000Z', snapshot: { prior: true } }],
      },
      ['layout']
    );
  }

  it('待送佇列都是空的：提供清除；清除後 snapshot 原樣搬到備份、records 刪除、其他 key 保留', async () => {
    const name = freshName();
    await seedAmbiguous(name);
    const before = await dump(name);
    const db = new LocalFinanceDB(name);
    const err = await db.open().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UpgradeFailedError);
    expect((err as UpgradeFailedError).reason).toBe('ambiguous');
    expect((err as UpgradeFailedError).message).toBe('本機資料結構無法判定，資料未受影響。');
    expect((err as UpgradeFailedError).canClearCache).toBe(true);
    expect(await dump(name)).toEqual(before);

    expect(await db.clearAmbiguousCache()).toEqual({ converted: 'cleared-ambiguous' });
    db.close();
    const after = await dump(name);
    expect(after.version).toBe(before.version + 1);
    expect(after.storeNames).toEqual(['kv', 'outbox']);
    expect(after.kv.layout).toBe('snapshot-v1');
    expect(after.kv.snapshot).toBeUndefined();
    expect(after.kv.cleared_snapshot_backups).toEqual([
      { clearedAt: '2026-01-01T00:00:00.000Z', snapshot: { prior: true } },
      { clearedAt: expect.any(String), snapshot: before.kv.snapshot },
    ]);
    for (const key of ['upgrade_orphans', 'rejections', 'einvoice_imports', 'insight_dismissed', 'frozen_outbox']) {
      expect(after.kv[key]).toEqual(before.kv[key]);
    }
    const meta = after.kv.meta as Record<string, unknown>;
    expect(meta.syncCursor).toBeNull();
    expect(meta.pendingFullResync).toBe(true);
    for (const field of AUTH_META_FIELDS) expect(meta[field]).toEqual((before.kv.meta as Record<string, unknown>)[field]);
    expect(after.kv.snapshot_rev).toBe((before.kv.snapshot_rev as number) + 1);
  });

  it('有待送異動：不提供清除', async () => {
    const name = freshName();
    await seedAmbiguous(name, [mutation('pending', '未同步')]);
    const err = await new LocalFinanceDB(name).open().catch((e: unknown) => e);
    expect((err as UpgradeFailedError).reason).toBe('ambiguous');
    expect((err as UpgradeFailedError).canClearCache).toBe(false);

    const name2 = freshName();
    await seedAmbiguous(name2);
    await putKv(name2, { frozen_outbox: [mutation('frozen', '凍結')] });
    const err2 = await new LocalFinanceDB(name2).open().catch((e: unknown) => e);
    expect((err2 as UpgradeFailedError).canClearCache).toBe(false);
  });

  it('確認後其他分頁新增了待送異動：在版本變更交易中重新檢查，取消清除、資料庫不變', async () => {
    const name = freshName();
    await seedAmbiguous(name);
    const db = new LocalFinanceDB(name, {
      beforeUpgradeOpen: async () => {
        await putOutbox(name, mutation('late', '其他分頁剛新增'));
      },
    });
    const err = await db.open().catch((e: unknown) => e);
    expect((err as UpgradeFailedError).canClearCache).toBe(true);
    const before = await dump(name);
    const err2 = await db.clearAmbiguousCache().catch((e: unknown) => e);
    expect(err2).toBeInstanceOf(UpgradeFailedError);
    expect((err2 as UpgradeFailedError).reason).toBe('clear_cancelled_pending');
    expect((err2 as UpgradeFailedError).message).toBe('其他分頁剛新增了尚未同步的資料，已取消清除。');
    const after = await dump(name);
    expect(after.version).toBe(before.version);
    expect(after.kv).toEqual(before.kv);
    expect(after.storeNames).toEqual(before.storeNames);
    expect(after.outbox.map((m) => (m as SyncMutation).mutationId)).toEqual(['late']);
  });

  it('確認後其他分頁已修復資料庫：重新判定不再是 ambiguous，取消清除並重新開啟', async () => {
    const name = freshName();
    await seedAmbiguous(name);
    const db = new LocalFinanceDB(name, {
      beforeUpgradeOpen: async ({ attempt }) => {
        // another tab removes the stray snapshot: the database is a plain records-v2 one again
        if (attempt === 1) await putKv(name, {}, ['snapshot']);
      },
    });
    const outcome = await db.clearAmbiguousCache();
    // the clear was cancelled; the normal open converted the (now well-formed) records-v2 database instead
    expect(outcome.converted).toBe('records-v2-to-snapshot-v1');
    db.close();
    const after = await dump(name);
    expect(after.kv.cleared_snapshot_backups).toEqual([{ clearedAt: '2026-01-01T00:00:00.000Z', snapshot: { prior: true } }]);
  });
});
