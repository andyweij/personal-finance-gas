/**
 * v2.9.0：共同帳本內的 Memo（docs/SDD_memos.md §4）。
 */
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import type { SyncMutation } from '../shared/types';
import { createSharedLedgerInvite, joinSharedLedgerByCode, removeOrLeaveSharedLedger } from '../worker/sharedLedgers';
import { processSyncRequest } from '../worker/sync';
import { LocalFinanceDB } from '../web/src/db/localDb';
import { SyncEngine } from '../web/src/sync/syncEngine';
import { createTestD1 } from './helpers/mockD1';

async function seedUser(db: D1Database, id: string, name: string): Promise<void> {
  const now = '2026-01-01T00:00:00.000Z';
  await db
    .prepare(
      `INSERT OR IGNORE INTO users (id, username, display_name, role, password_hash, password_salt, created_at, updated_at)
       VALUES (?, ?, ?, 'member', 'hash', 'salt', ?, ?)`
    )
    .bind(id, id, name, now, now)
    .run();
}

function cf(id: string, ledgerId: string, itemName: string): SyncMutation {
  return {
    mutationId: `m_${id}`,
    entity: 'cashflow',
    op: 'upsert',
    recordId: id,
    baseVersion: 0,
    clientTimestamp: '2026-12-01T00:00:00.000Z',
    payload: { date: '2026-12-01', type: '日常花費', category: '日用品', itemName, amount: 500, currency: 'TWD', ledgerId },
  };
}

function memoMutation(id: string, payload: Record<string, unknown>, baseVersion: number | null = null): SyncMutation {
  return {
    mutationId: crypto.randomUUID(),
    entity: 'memo',
    op: 'upsert',
    recordId: id,
    baseVersion,
    isNewRecord: baseVersion === null,
    clientTimestamp: new Date().toISOString(),
    payload,
  };
}

async function setup() {
  const db = createTestD1();
  await seedUser(db, 'alice', 'Alice');
  await seedUser(db, 'bob', 'Bob');
  await seedUser(db, 'carol', 'Carol');
  const init = await processSyncRequest(db, 'alice', { mutations: [] });
  const res = await processSyncRequest(
    db,
    'alice',
    {
      clientEpoch: init.dataEpoch,
      sinceSeq: init.syncCursor,
      refsOrdered: true,
      mutations: [
        {
          mutationId: 'm_led',
          entity: 'ledger',
          op: 'upsert',
          recordId: 'led_home',
          baseVersion: 0,
          clientTimestamp: '2026-12-01T00:00:00.000Z',
          payload: { name: '家用公費', includeInNetWorth: false, note: '', sortOrder: 2 },
        },
        cf('cf_home', 'led_home', '全聯'),
        cf('cf_private', 'default', '私人花費'),
      ],
    },
    { queryBudget: 100 }
  );
  expect(res.rejected).toEqual([]);
  const editor = await createSharedLedgerInvite(db, 'alice', 'led_home', { role: 'editor' });
  await joinSharedLedgerByCode(db, 'bob', editor.code);
  const viewer = await createSharedLedgerInvite(db, 'alice', 'led_home', { role: 'viewer' });
  await joinSharedLedgerByCode(db, 'carol', viewer.code);
  return db;
}

describe('共同帳本 Memo：伺服器', () => {
  it('擁有者的共同帳本 memo 會同步給成員並標示編輯者；私人 memo 不會', async () => {
    const db = await setup();
    const a = await processSyncRequest(db, 'alice', {
      mutations: [
        memoMutation('memo_home', { ledgerId: 'led_home', title: '採買清單', body: '- [ ] 衛生紙', linkedCashflowIds: ['cf_home'] }),
        memoMutation('memo_private', { title: '私人', body: '秘密' }),
      ],
    });
    expect(a.rejected).toEqual([]);

    const bob = await processSyncRequest(db, 'bob', { mutations: [] });
    expect(bob.delta.memos?.map((m) => m.id)).toEqual(['memo_home']);
    expect(bob.delta.memos?.[0]).toMatchObject({ ledgerId: 'led_home', linkedCashflowIds: ['cf_home'], updatedByName: 'Alice' });
  });

  it('editor 可以新增與修改，擁有者看到編輯者是誰', async () => {
    const db = await setup();
    const bobInit = await processSyncRequest(db, 'bob', { mutations: [] });
    const created = await processSyncRequest(db, 'bob', {
      sharedCursors: { led_home: { sinceSeq: 0, clientEpoch: bobInit.sharedLedgers![0].dataEpoch } },
      mutations: [memoMutation('memo_bob', { ledgerId: 'led_home', title: '旅行', body: '## 行程', linkedCashflowIds: ['cf_home'] })],
    });
    expect(created.rejected).toEqual([]);
    const alice = await processSyncRequest(db, 'alice', { mutations: [] });
    const seen = alice.delta.memos?.find((m) => m.id === 'memo_bob');
    expect(seen).toMatchObject({ title: '旅行', updatedByName: 'Bob' });

    const edited = await processSyncRequest(db, 'bob', {
      mutations: [memoMutation('memo_bob', { ledgerId: 'led_home', title: '旅行', body: '## 行程\n- 東京', linkedCashflowIds: ['cf_home'] }, seen!.version!)],
    });
    expect(edited.rejected).toEqual([]);
    const again = await processSyncRequest(db, 'alice', { mutations: [] });
    expect(again.delta.memos?.find((m) => m.id === 'memo_bob')?.body).toBe('## 行程\n- 東京');
  });

  it('共同帳本的 memo 只能連結同帳本的帳（擁有者的私人帳也不行）', async () => {
    const db = await setup();
    const bob = await processSyncRequest(db, 'bob', {
      mutations: [memoMutation('memo_x', { ledgerId: 'led_home', body: 'x', linkedCashflowIds: ['cf_private'] })],
    });
    expect(bob.rejected).toHaveLength(1);
    expect(bob.rejected[0].reason).toMatch(/同一個帳本/);
    const alice = await processSyncRequest(db, 'alice', {
      mutations: [memoMutation('memo_y', { ledgerId: 'led_home', body: 'y', linkedCashflowIds: ['cf_private'] })],
    });
    expect(alice.rejected).toHaveLength(1);
    // 主帳本的私人 memo 不受此限制
    const priv = await processSyncRequest(db, 'alice', {
      mutations: [memoMutation('memo_z', { body: 'z', linkedCashflowIds: ['cf_private', 'cf_home'] })],
    });
    expect(priv.rejected).toEqual([]);
  });

  it('viewer 不能寫入；成員不能改擁有者的私人 memo', async () => {
    const db = await setup();
    await processSyncRequest(db, 'alice', { mutations: [memoMutation('memo_private', { body: '秘密' })] });
    const carol = await processSyncRequest(db, 'carol', {
      mutations: [memoMutation('memo_c', { ledgerId: 'led_home', body: 'c' })],
    });
    expect(carol.rejected).toHaveLength(1);
    expect(carol.rejected[0].reason).toMatch(/僅檢視/);
    // Bob 猜 id 想把 Alice 的私人 memo 搬進共同帳本 → 存在 Bob 自己名下，不會碰到 Alice 的資料
    await processSyncRequest(db, 'bob', {
      mutations: [memoMutation('memo_private', { ledgerId: 'led_home', body: '竄改' }, 1)],
    });
    const alice = await processSyncRequest(db, 'alice', { mutations: [] });
    expect(alice.delta.memos?.find((m) => m.id === 'memo_private')?.body).toBe('秘密');
  });
});

describe('共同帳本 Memo：用戶端', () => {
  it('成員用 SyncEngine 新增共同帳本 memo，被移除後本機快取一併清除', async () => {
    const db = await setup();
    const fetchFor = (uid: string) =>
      (async (_i: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body || '{}'));
        return new Response(JSON.stringify(await processSyncRequest(db, uid, body)), { status: 200 });
      }) as typeof fetch;
    const bob = new SyncEngine(new LocalFinanceDB(`memo-bob-${crypto.randomUUID()}`), {
      isOnline: () => true,
      fetchImpl: fetchFor('bob'),
      expectedUserId: 'bob',
    });
    await bob.init();
    expect((await bob.syncNow(true)).ok).toBe(true);
    expect(bob.isLedgerReadOnly('led_home')).toBe(false);
    await bob.saveMemo({ ledgerId: 'led_home', title: 'Bob 的清單', body: '- [ ] 牛奶', linkedCashflowIds: ['cf_home'] });
    await bob.saveMemo({ title: 'Bob 私人', body: 'x' });
    expect((await bob.syncNow()).ok).toBe(true);
    expect(bob.getRejections()).toEqual([]);

    const alice = await processSyncRequest(db, 'alice', { mutations: [] });
    expect(alice.delta.memos?.map((m) => m.title)).toEqual(['Bob 的清單']);

    await removeOrLeaveSharedLedger(db, 'alice', 'led_home', 'bob');
    expect((await bob.syncNow(true)).ok).toBe(true);
    expect(bob.getSnapshot().memos?.map((m) => m.title)).toEqual(['Bob 私人']);
  });
});

// ---------- v2.9.0：衝突處理 ----------
import { mergeTaskToggles } from '../shared/memoMarkdown';

describe('Memo 衝突：只勾選待辦的自動合併', () => {
  it('mergeTaskToggles 依待辦文字找回對應行；找不到就交給使用者', () => {
    const server = '新增的一行\n- [ ] 牛奶\n- [x] 雞蛋';
    const client = '- [x] 牛奶\n- [x] 雞蛋';
    expect(mergeTaskToggles(server, client, [0])).toBe('新增的一行\n- [x] 牛奶\n- [x] 雞蛋');
    expect(mergeTaskToggles('- [ ] 牛奶\n- [ ] 牛奶', '- [x] 牛奶', [0])).toBe('- [x] 牛奶\n- [ ] 牛奶');
    expect(mergeTaskToggles('- [ ] 豆漿', '- [x] 牛奶', [0])).toBeNull();
    expect(mergeTaskToggles('a', 'b', [0])).toBeNull();
  });
});

describe('Memo 衝突：兩台裝置', () => {
  async function twoDevices() {
    const db = createTestD1();
    await seedUser(db, 'u1', 'U1');
    const fetchImpl = (async (_i: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}'));
      return new Response(JSON.stringify(await processSyncRequest(db, 'u1', body)), { status: 200 });
    }) as typeof fetch;
    let phoneOnline = true;
    const phone = new SyncEngine(new LocalFinanceDB(`memo-phone-${crypto.randomUUID()}`), { isOnline: () => phoneOnline, fetchImpl });
    const laptop = new SyncEngine(new LocalFinanceDB(`memo-laptop-${crypto.randomUUID()}`), { isOnline: () => true, fetchImpl });
    await phone.init();
    await laptop.init();
    await phone.syncNow(true);
    const memo = await phone.saveMemo({ title: '採買', body: '- [ ] 牛奶\n- [ ] 雞蛋' });
    await phone.syncNow();
    await laptop.syncNow(true);
    return { db, phone, laptop, memo, setPhoneOnline: (v: boolean) => (phoneOnline = v) };
  }
  const settle = () => new Promise((r) => setTimeout(r, 30));

  it('離線勾選待辦、另一台改了內文：自動合併，兩邊的修改都保留', async () => {
    const { phone, laptop, memo, setPhoneOnline } = await twoDevices();
    setPhoneOnline(false);
    const ticked = phone.getSnapshot().memos![0];
    await phone.saveMemo({ id: memo.id, body: ticked.body.replace('- [ ] 牛奶', '- [x] 牛奶') }, { taskOnlyLines: [0] });
    await laptop.saveMemo({ id: memo.id, body: '全聯\n- [ ] 牛奶\n- [ ] 雞蛋\n- [ ] 衛生紙' });
    await laptop.syncNow();
    setPhoneOnline(true);
    await phone.syncNow();
    await settle();
    await phone.syncNow();
    expect(phone.getConflicts()).toEqual([]);
    await laptop.syncNow();
    expect(laptop.getSnapshot().memos![0].body).toBe('全聯\n- [x] 牛奶\n- [ ] 雞蛋\n- [ ] 衛生紙');
    expect(phone.getSnapshot().memos![0].body).toBe('全聯\n- [x] 牛奶\n- [ ] 雞蛋\n- [ ] 衛生紙');
  });

  it('兩邊都改了內文：留給使用者；「保留兩份」後雲端版本不動，自己的版本另存副本', async () => {
    const { phone, laptop, memo, setPhoneOnline } = await twoDevices();
    setPhoneOnline(false);
    await phone.saveMemo({ id: memo.id, body: '手機改的' });
    await laptop.saveMemo({ id: memo.id, body: '電腦改的' });
    await laptop.syncNow();
    setPhoneOnline(true);
    await phone.syncNow();
    await settle();
    const conflicts = phone.getConflicts();
    expect(conflicts).toHaveLength(1);
    await phone.resolveMemoConflictKeepBoth(conflicts[0].mutationId);
    await phone.syncNow();
    expect(phone.getConflicts()).toEqual([]);
    await laptop.syncNow();
    const bodies = laptop.getSnapshot().memos!.map((m) => [m.title, m.body]);
    expect(bodies).toContainEqual(['採買', '電腦改的']);
    expect(bodies).toContainEqual(['（衝突副本）採買', '手機改的']);
  });
});
