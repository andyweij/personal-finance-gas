/**
 * v2.51.0 (Pkg C): 電子發票載具 CSV 解析、轉換、跨帳本去重、SyncEngine 批次寫入與 Worker + D1（SL-5）驗證測試。
 */
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ALL_CASHFLOW_TYPES, CASHFLOW_TYPES, DEFAULT_LEDGER_ID } from '../shared/constants';
import {
  EInvoiceFormatError,
  EINVOICE_MAX_BYTES,
  EINVOICE_NOTE_ITEMS_MAX,
  einvoiceRecordId,
  findDuplicates,
  parseEInvoiceCsv,
  parseEinvoiceRecordId,
  simplifySellerName,
  toCashFlowDraft,
  type EInvoiceDraft,
} from '../shared/einvoice';
import type { CashFlowLog, CategoryRule, SyncRequest } from '../shared/types';
import { getEffectiveCategoriesForType } from '../shared/validation';
import { createApp } from '../worker/index';
import { createSession } from '../worker/auth';
import { createSharedLedgerInvite, joinSharedLedgerByCode } from '../worker/sharedLedgers';
import { exportFullSnapshot, processSyncRequest } from '../worker/sync';
import { LocalFinanceDB } from '../web/src/db/localDb';
import { SyncEngine } from '../web/src/sync/syncEngine';
import { createTestD1 } from './helpers/mockD1';

const fixturesDir = resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures/einvoice');

function buildCats(): Record<string, string[]> {
  const map: Record<string, string[]> = {};
  for (const t of ALL_CASHFLOW_TYPES) map[t] = getEffectiveCategoriesForType(t);
  return map;
}

function mkLog(overrides: Partial<CashFlowLog>): CashFlowLog {
  return {
    id: crypto.randomUUID(),
    date: '2026-12-03',
    yearMonth: '2026-12',
    type: CASHFLOW_TYPES.DAILY_EXPENSE,
    category: '日用品',
    itemName: '全聯',
    amount: 1259,
    currency: 'TWD',
    fxRate: 1,
    twdAmount: 1259,
    source: '手機記帳',
    note: '',
    ledgerId: DEFAULT_LEDGER_ID,
    createdAt: '2026-12-03T10:00:00Z',
    updatedAt: '2026-12-03T10:00:00Z',
    ...overrides,
  };
}

async function seedUser(db: D1Database, id: string, username: string, displayName: string): Promise<void> {
  const now = '2026-01-01T00:00:00.000Z';
  await db
    .prepare(
      `INSERT OR IGNORE INTO users (id, username, display_name, role, password_hash, password_salt, created_at, updated_at)
       VALUES (?, ?, ?, 'member', 'hash', 'salt', ?, ?)`
    )
    .bind(id, username, displayName, now, now)
    .run();
}

function createApiFetchAdapter(db: D1Database, userId: string, onSyncReq?: (req: SyncRequest) => void): typeof fetch {
  const app = createApp();
  let cookiePromise: Promise<string> | null = null;
  const getCookie = () => {
    if (!cookiePromise) {
      cookiePromise = createSession(db, userId, 'test-device').then((tok) => `pf_session=${tok}`);
    }
    return cookiePromise;
  };
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? `https://app.test${input}` : String(input);
    if (urlStr.endsWith('/api/sync') && typeof init?.body === 'string' && onSyncReq) {
      onSyncReq(JSON.parse(init.body) as SyncRequest);
    }
    const cookie = await getCookie();
    const headers = new Headers(init?.headers || {});
    headers.set('cookie', cookie);
    headers.set('origin', 'https://app.test');
    const req = new Request(urlStr, { ...init, headers });
    return app.fetch(req, { DB: db } as never);
  }) as typeof fetch;
}

describe('v2.51.0 電子發票 CSV 解析（UTF-8 / BOM / Big5 / | / , / 民國年 / 邊界）', () => {
  it('解析 UTF-8（含 BOM）直線分隔主檔＋明細，略過作廢／折讓／壞列並回報行號，且不留存載具號碼', () => {
    const raw = readFileSync(resolve(fixturesDir, 'mof-pipe-utf8.csv'));
    const withBom = new Uint8Array(3 + raw.byteLength);
    withBom.set([0xef, 0xbb, 0xbf], 0);
    withBom.set(raw, 3);

    const parsed = parseEInvoiceCsv(withBom);
    expect(parsed.format).toBe('mof-md-pipe-utf-8');
    expect(parsed.records).toHaveLength(2);
    expect(parsed.records[0]).toMatchObject({
      invoiceNo: 'AB12345678',
      date: '2026-12-03',
      amount: 1259,
      sellerName: '全聯實業股份有限公司',
      sellerTaxId: '12345678',
      status: 'issued',
    });
    expect(parsed.records[0].items).toHaveLength(3);
    expect(parsed.records[1]).toMatchObject({
      invoiceNo: 'CD23456789',
      date: '2026-12-04',
      amount: 155,
      sellerName: '星巴克股份有限公司',
    });

    // QC-8: 載具條碼絕不可出現在解析結果裡
    expect(JSON.stringify(parsed.records)).not.toContain('/ABC1234');

    // 4 筆略過：作廢、折讓、壞號碼、零元，且各自帶行號
    expect(parsed.skipped).toHaveLength(4);
    expect(parsed.skipped.map((s) => s.reason)).toEqual([
      '發票已作廢',
      '發票含折讓',
      '發票號碼格式無效',
      '發票金額須為正數',
    ]);
    expect(parsed.skipped.every((s) => s.line > 0)).toBe(true);
  });

  it('解析逗號分隔 CSV 與民國日期（1151203 / 115/12/04）', () => {
    const raw = new Uint8Array(readFileSync(resolve(fixturesDir, 'mof-comma-roc.csv')));
    const parsed = parseEInvoiceCsv(raw);
    expect(parsed.format).toBe('flat-csv-utf-8');
    expect(parsed.records).toHaveLength(2);
    expect(parsed.records[0]).toMatchObject({
      invoiceNo: 'KL11223344',
      date: '2026-12-03',
      amount: 1280,
      sellerName: '台灣中油股份有限公司',
    });
    expect(parsed.records[1]).toMatchObject({
      invoiceNo: 'MN55667788',
      date: '2026-12-04',
      amount: 95,
    });
    expect(parsed.skipped).toHaveLength(1);
    expect(parsed.skipped[0].reason).toBe('發票已作廢');
  });

  it('自動偵測 Big5 編碼並正確解碼中文店名與品項', () => {
    const raw = new Uint8Array(readFileSync(resolve(fixturesDir, 'mof-pipe-big5.csv')));
    const parsed = parseEInvoiceCsv(raw);
    expect(parsed.format).toBe('mof-md-pipe-big5');
    expect(parsed.records).toHaveLength(1);
    expect(parsed.records[0]).toMatchObject({
      invoiceNo: 'QR12345678',
      date: '2026-12-08',
      amount: 240,
      sellerName: '全家便利商店股份有限公司',
    });
    expect(parsed.records[0].items[0].name).toBe('拿鐵咖啡');
  });

  it('無法辨識的檔案拋出 EInvoiceFormatError 並附帶前 3 列欄位預覽；超過 2 MB 直接拒絕', () => {
    const bad = new TextEncoder().encode('foo,bar,baz\n1,2,3\n4,5,6\n');
    let caught: unknown;
    try {
      parseEInvoiceCsv(bad);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(EInvoiceFormatError);
    expect((caught as EInvoiceFormatError).message).toContain('看起來不是電子發票載具明細');
    expect((caught as EInvoiceFormatError).detectedPreview).toHaveLength(3);

    const huge = new Uint8Array(EINVOICE_MAX_BYTES + 1);
    expect(() => parseEInvoiceCsv(huge)).toThrow(/2 MB/);
  });
});

describe('v2.51.0 草稿轉換與確定性 ID 往返', () => {
  it('規則優先於歷史推測、支援 renameTo、店名精簡、note 截斷上限與發票標記格式', () => {
    const raw = new Uint8Array(readFileSync(resolve(fixturesDir, 'mof-pipe-utf8.csv')));
    const { records } = parseEInvoiceCsv(raw);
    const cats = buildCats();

    expect(simplifySellerName('全聯實業股份有限公司')).toBe('全聯');
    expect(simplifySellerName('統一超商股份有限公司台北第一分公司')).toBe('統一超商');
    expect(simplifySellerName('台灣中油股份有限公司')).toBe('台灣中油');

    const rules: CategoryRule[] = [
      {
        id: 'r-px',
        keyword: '全聯',
        field: 'any',
        type: CASHFLOW_TYPES.DAILY_EXPENSE,
        category: '日用品',
        renameTo: '全聯超市',
        enabled: true,
      },
    ];
    // 歷史流水帳把全聯歸為「餐飲」，把星巴克歸為「餐飲」
    const historyLogs: CashFlowLog[] = [
      mkLog({ itemName: '全聯', category: '餐飲' }),
      mkLog({ itemName: '全聯', category: '餐飲' }),
      mkLog({ itemName: '星巴克', category: '餐飲' }),
      mkLog({ itemName: '星巴克', category: '餐飲' }),
    ];

    const ctx = {
      categoriesByType: cats,
      historyLogs,
      activeLedgerId: DEFAULT_LEDGER_ID,
      todayYmd: '2026-12-08',
    };

    // 全聯命中規則 → 規則優先於歷史推測，且套用 renameTo
    const d1 = toCashFlowDraft(records[0], rules, ctx);
    expect(d1.category).toBe('日用品');
    expect(d1.itemName).toBe('全聯超市');
    expect(d1.categorySource).toBe('rule');
    expect(d1.source).toBe('匯入');
    const [itemsLine, tagLine] = d1.note.split('\n');
    expect(itemsLine.length).toBeLessThanOrEqual(EINVOICE_NOTE_ITEMS_MAX);
    expect(itemsLine.endsWith('…')).toBe(true);
    expect(tagLine).toBe('[發票 AB12345678]');

    // 星巴克未命中規則 → 退回歷史推測
    const d2 = toCashFlowDraft(records[1], rules, ctx);
    expect(d2.category).toBe('餐飲');
    expect(d2.itemName).toBe('星巴克');
    expect(d2.categorySource).toBe('history');
  });

  it("field 為 'itemName' 的規則能依精簡店名命中發票（即使第一個品項是商品名稱），且 renameTo 仍生效", () => {
    const raw = new Uint8Array(readFileSync(resolve(fixturesDir, 'mof-pipe-utf8.csv')));
    const { records } = parseEInvoiceCsv(raw);
    const cats = buildCats();

    // records[0] 賣方為「全聯實業股份有限公司」，第一筆明細是商品名稱而非「全聯」
    expect(records[0].sellerName).toBe('全聯實業股份有限公司');
    expect(records[0].items[0]?.name).not.toContain('全聯');

    const itemNameRules: CategoryRule[] = [
      {
        id: 'r-px-item',
        keyword: '全聯',
        field: 'itemName',
        type: CASHFLOW_TYPES.DAILY_EXPENSE,
        category: '日用品',
        renameTo: '全聯超市',
        enabled: true,
      },
    ];

    const draft = toCashFlowDraft(records[0], itemNameRules, {
      categoriesByType: cats,
      historyLogs: [],
      activeLedgerId: DEFAULT_LEDGER_ID,
      todayYmd: '2026-12-08',
    });
    expect(draft.categorySource).toBe('rule');
    expect(draft.matchedRuleId).toBe('r-px-item');
    expect(draft.category).toBe('日用品');
    expect(draft.itemName).toBe('全聯超市');
  });

  it('einvoiceRecordId 與 parseEinvoiceRecordId 往返一致（含 default 與 UUID 帳本，長度 ≤ 64）', () => {
    const idDefault = einvoiceRecordId('default', 'ab12345678');
    expect(idDefault).toBe('einv-default-AB12345678');
    expect(parseEinvoiceRecordId(idDefault)).toEqual({ ledgerId: 'default', invoiceNo: 'AB12345678' });

    const uuidLedger = '550e8400-e29b-41d4-a716-446655440000';
    const idUuid = einvoiceRecordId(uuidLedger, 'CD98765432');
    expect(idUuid.length).toBeLessThanOrEqual(64);
    expect(parseEinvoiceRecordId(idUuid)).toEqual({ ledgerId: uuidLedger, invoiceNo: 'CD98765432' });

    expect(parseEinvoiceRecordId('random-uuid-123')).toBeNull();
  });
});

describe('v2.51.0 兩層重複比對（跨帳本確定重複 ＋ 目標帳本可能重複）', () => {
  const mkDraft = (overrides: Partial<EInvoiceDraft> = {}): EInvoiceDraft => ({
    invoiceNo: 'AB12345678',
    date: '2026-12-03',
    type: CASHFLOW_TYPES.DAILY_EXPENSE,
    category: '日用品',
    itemName: '全聯',
    amount: 159,
    currency: 'TWD',
    note: '品項：鮮奶\n[發票 AB12345678]',
    source: '匯入',
    sellerName: '全聯實業股份有限公司',
    categorySource: 'rule',
    ...overrides,
  });

  it('確定重複（ID 與 note 標記）跨所有帳本生效並回傳既有紀錄所在帳本；可能重複僅比對目標帳本', () => {
    const ledgerNames = new Map([
      ['default', '個人主帳本'],
      ['led-family', '家庭共同帳本'],
      ['led-other-owner', '他人共享帳本'],
    ]);

    const existingLogs: CashFlowLog[] = [
      // 1. 同一使用者已在家庭共同帳本匯入 AB12345678（以 ID 命中）
      mkLog({ id: einvoiceRecordId('led-family', 'AB12345678'), ledgerId: 'led-family', note: '無標記' }),
      // 2. 他人擁有的共同帳本已有 CD23456789（以 note 標記命中）
      mkLog({ id: 'other-id', ledgerId: 'led-other-owner', note: '買菜\n[發票 CD23456789]' }),
      // 3. 目標帳本（default）有一筆 ±1 天同金額且店名重疊的紀錄 → 可能重複
      mkLog({ id: 'm1', ledgerId: 'default', date: '2026-12-04', itemName: '全聯買菜', twdAmount: 300, amount: 300 }),
      // 4. 另一個帳本有同天同金額同店名 → 不應誤報為目標帳本的可能重複
      mkLog({ id: 'm2', ledgerId: 'led-family', date: '2026-12-05', itemName: '星巴克', twdAmount: 155, amount: 155 }),
    ];

    const drafts = [
      mkDraft({ invoiceNo: 'AB12345678', amount: 159 }),
      mkDraft({ invoiceNo: 'CD23456789', amount: 220 }),
      mkDraft({ invoiceNo: 'EF34567890', date: '2026-12-03', itemName: '全聯', amount: 300 }),
      mkDraft({ invoiceNo: 'GH45678901', date: '2026-12-05', itemName: '星巴克', sellerName: '星巴克', amount: 155 }),
      mkDraft({ invoiceNo: 'IJ56789012', date: '2026-12-06', itemName: '中油', sellerName: '中油', amount: 500 }),
    ];

    const dups = findDuplicates(drafts, existingLogs, {
      targetLedgerId: 'default',
      ledgerNameById: ledgerNames,
      importedHistory: {
        IJ56789012: { invoiceNo: 'IJ56789012', ledgerId: 'led-family', importedAt: '2026-12-06T09:00:00Z' },
      },
    });

    // AB12345678：跨帳本確定重複，回傳「家庭共同帳本」
    expect(dups.get('AB12345678')).toMatchObject({
      kind: 'exact',
      existingLedgerId: 'led-family',
      existingLedgerName: '家庭共同帳本',
    });
    // CD23456789：匯入他人擁有的共同帳本後，再試圖匯入個人帳本同樣被擋下
    expect(dups.get('CD23456789')).toMatchObject({
      kind: 'exact',
      existingLedgerId: 'led-other-owner',
      existingLedgerName: '他人共享帳本',
    });
    // EF34567890：目標帳本 ±1 天同金額店名重疊 → 可能重複
    expect(dups.get('EF34567890')?.kind).toBe('possible');
    // GH45678901：另一帳本有同金額同店名，目標帳本沒有 → 不誤報（新項目）
    expect(dups.has('GH45678901')).toBe(false);
    // IJ56789012：本機歷史命中但紀錄已刪 → deleted_previously
    expect(dups.get('IJ56789012')).toMatchObject({
      kind: 'deleted_previously',
      existingLedgerId: 'led-family',
      existingLedgerName: '家庭共同帳本',
    });
  });
});

describe('v2.51.0 SyncEngine 批次寫入、分批同步、刪除後重匯與並發衝突', () => {
  it('addCashFlowBatch 全有或全無；60 筆分 3 次同步送完；重複匯入全為確定重複；刪除後同裝置預設排除', async () => {
    const db = createTestD1();
    await seedUser(db, 'u-batch', 'batchuser', 'Batch User');

    const syncBatchSizes: number[] = [];
    const fetchImpl = createApiFetchAdapter(db, 'u-batch', (req) => {
      if (req.mutations && req.mutations.length > 0) syncBatchSizes.push(req.mutations.length);
    });

    const localDb = new LocalFinanceDB(`test-einv-batch-${crypto.randomUUID()}`);
    const engine = new SyncEngine(localDb, { fetchImpl, expectedUserId: 'u-batch' });
    await engine.init();
    await engine.syncNow(true);

    // 1. 全有或全無：第 2 筆金額無效時整批不寫
    await expect(
      engine.addCashFlowBatch([
        { date: '2026-12-01', type: CASHFLOW_TYPES.DAILY_EXPENSE, category: '餐飲', itemName: 'OK', amount: 100, source: '匯入' },
        { date: '2026-12-01', type: CASHFLOW_TYPES.DAILY_EXPENSE, category: '餐飲', itemName: 'BAD', amount: -5, source: '匯入' },
      ])
    ).rejects.toThrow(/第 2 筆/);
    expect(engine.getSnapshot().cashflowLogs).toHaveLength(0);

    // 2. 寫入 60 筆發票 → 分 3 次（每次 20 筆）送完
    const payloads = Array.from({ length: 60 }, (_, i) => ({
      date: '2026-12-03',
      type: CASHFLOW_TYPES.DAILY_EXPENSE,
      category: '日用品',
      itemName: `商店${i + 1}`,
      amount: 100 + i,
      currency: 'TWD',
      note: `[發票 AA${String(10000000 + i)}]`,
      source: '匯入',
      ledgerId: DEFAULT_LEDGER_ID,
    }));
    const created = await engine.addCashFlowBatch(payloads, {
      idFor: (_p, i) => einvoiceRecordId(DEFAULT_LEDGER_ID, `AA${String(10000000 + i)}`),
    });
    expect(created).toHaveLength(60);

    await engine.recordEinvoiceImported(
      created.map((_, i) => ({
        invoiceNo: `AA${String(10000000 + i)}`,
        ledgerId: DEFAULT_LEDGER_ID,
        importedAt: '2026-12-03T12:00:00Z',
      }))
    );

    await engine.syncNow();
    expect(syncBatchSizes).toEqual([20, 20, 20]);
    expect(engine.getStatus().pendingCount).toBe(0);

    const serverSnap = await exportFullSnapshot(db, 'u-batch');
    expect(serverSnap.cashflowLogs).toHaveLength(60);

    // 3. 同一檔案再比對 → 全部 60 筆都歸為確定重複
    const drafts: EInvoiceDraft[] = created.map((c, i) => ({
      invoiceNo: `AA${String(10000000 + i)}`,
      date: c.date,
      type: c.type,
      category: c.category,
      itemName: c.itemName,
      amount: c.amount,
      currency: 'TWD',
      note: c.note,
      source: '匯入',
      sellerName: c.itemName,
      categorySource: 'unclassified',
    }));
    const hist = await engine.getEinvoiceImportedHistory();
    const dupsAll = findDuplicates(drafts, engine.getSnapshot().cashflowLogs, {
      targetLedgerId: DEFAULT_LEDGER_ID,
      importedHistory: hist,
    });
    expect(Array.from(dupsAll.values()).every((d) => d.kind === 'exact')).toBe(true);

    // 4. 刪除第 1 筆發票 → 同一裝置再比對歸為 deleted_previously（預設排除）
    await engine.deleteCashFlow(created[0].id);
    await engine.syncNow();
    const dupsAfterDel = findDuplicates([drafts[0]], engine.getSnapshot().cashflowLogs, {
      targetLedgerId: DEFAULT_LEDGER_ID,
      importedHistory: await engine.getEinvoiceImportedHistory(),
    });
    expect(dupsAfterDel.get('AA10000000')?.kind).toBe('deleted_previously');

    engine.destroy();
  });

  it('兩台裝置同時把同一張發票匯入同一帳本：後到者收到衝突而非重複紀錄', async () => {
    const db = createTestD1();
    await seedUser(db, 'u-conc', 'conc', 'Conc');

    const init = await processSyncRequest(db, 'u-conc', { mutations: [] });
    const recId = einvoiceRecordId(DEFAULT_LEDGER_ID, 'ZZ12345678');
    const payload = {
      date: '2026-12-03',
      type: CASHFLOW_TYPES.DAILY_EXPENSE,
      category: '日用品',
      itemName: '全聯',
      amount: 159,
      currency: 'TWD',
      source: '匯入',
      note: '[發票 ZZ12345678]',
      ledgerId: DEFAULT_LEDGER_ID,
    };

    // 裝置 A 先送出
    const resA = await processSyncRequest(db, 'u-conc', {
      clientEpoch: init.dataEpoch,
      sinceSeq: init.syncCursor,
      mutations: [
        {
          mutationId: 'devA-1',
          entity: 'cashflow',
          op: 'upsert',
          recordId: recId,
          baseVersion: null,
          isNewRecord: true,
          clientTimestamp: '2026-12-03T12:00:00Z',
          payload,
        },
      ],
    });
    expect(resA.ackedMutationIds).toContain('devA-1');

    // 裝置 B 在不知道裝置 A 匯入的情況下同時送出同 id、baseVersion: null
    const resB = await processSyncRequest(db, 'u-conc', {
      clientEpoch: init.dataEpoch,
      sinceSeq: init.syncCursor,
      mutations: [
        {
          mutationId: 'devB-1',
          entity: 'cashflow',
          op: 'upsert',
          recordId: recId,
          baseVersion: null,
          isNewRecord: true,
          clientTimestamp: '2026-12-03T12:00:05Z',
          payload,
        },
      ],
    });
    expect(resB.conflicts).toHaveLength(1);
    expect(resB.conflicts?.[0].recordId).toBe(recId);

    const snap = await exportFullSnapshot(db, 'u-conc');
    expect(snap.cashflowLogs).toHaveLength(1);
  });
});

describe('v2.51.0 Worker + D1 伺服器同步與 SL-5 帳本邊界驗證（PR 85 複審必測）', () => {
  async function setupOwnerWithTwoSharedLedgers() {
    const db = createTestD1();
    await seedUser(db, 'owner1', 'owner1', 'Owner');
    await seedUser(db, 'viewer1', 'viewer1', 'Viewer');

    const init = await processSyncRequest(db, 'owner1', { mutations: [] });
    const epoch = init.dataEpoch!;
    const createLedgers = await processSyncRequest(db, 'owner1', {
      clientEpoch: epoch,
      sinceSeq: init.syncCursor,
      mutations: [
        {
          mutationId: 'led-a',
          entity: 'ledger',
          op: 'upsert',
          recordId: 'led-shared-a',
          baseVersion: null,
          isNewRecord: true,
          clientTimestamp: '2026-12-01T00:00:00Z',
          payload: { name: '共同帳本A', includeInNetWorth: true, note: '' },
        },
        {
          mutationId: 'led-b',
          entity: 'ledger',
          op: 'upsert',
          recordId: 'led-shared-b',
          baseVersion: null,
          isNewRecord: true,
          clientTimestamp: '2026-12-01T00:00:01Z',
          payload: { name: '共同帳本B', includeInNetWorth: true, note: '' },
        },
      ],
    });
    expect(createLedgers.ackedMutationIds).toEqual(['led-a', 'led-b']);

    // 把兩個帳本都設為共同帳本（邀請 viewer1 加入）
    const invA = await createSharedLedgerInvite(db, 'owner1', 'led-shared-a', { role: 'viewer', expiresInDays: 7, note: '' });
    await joinSharedLedgerByCode(db, 'viewer1', invA.code);
    const invB = await createSharedLedgerInvite(db, 'owner1', 'led-shared-b', { role: 'viewer', expiresInDays: 7, note: '' });
    await joinSharedLedgerByCode(db, 'viewer1', invB.code);

    return { db, epoch };
  }

  function invPayload(ledgerId: string, invoiceNo: string) {
    return {
      date: '2026-12-03',
      type: CASHFLOW_TYPES.DAILY_EXPENSE,
      category: '日用品',
      itemName: '全聯',
      amount: 159,
      currency: 'TWD',
      source: '匯入',
      note: `[發票 ${invoiceNo}]`,
      ledgerId,
    };
  }

  it('① 共同帳本 → 刪除 → 重匯個人帳本；② 反向；③ 共同帳本 A → 刪除 → 共同帳本 B；④ 同帳本復活；⑤ 舊格式對照組被 SL-5 拒；⑥ viewer 被拒', async () => {
    const { db, epoch } = await setupOwnerWithTwoSharedLedgers();

    // ① 擁有者匯入共同帳本 A → 刪除 → 重新匯入個人帳本（新 id）
    const idSharedA = einvoiceRecordId('led-shared-a', 'AB11111111');
    const idPersonal = einvoiceRecordId(DEFAULT_LEDGER_ID, 'AB11111111');

    const r1 = await processSyncRequest(db, 'owner1', {
      clientEpoch: epoch,
      mutations: [
        {
          mutationId: 'm1-add',
          entity: 'cashflow',
          op: 'upsert',
          recordId: idSharedA,
          baseVersion: null,
          isNewRecord: true,
          sharedLedgerId: 'led-shared-a',
          clientTimestamp: '2026-12-03T01:00:00Z',
          payload: invPayload('led-shared-a', 'AB11111111'),
        },
      ],
    });
    expect(r1.ackedMutationIds).toContain('m1-add');
    expect(r1.rejected).toHaveLength(0);

    const r1Del = await processSyncRequest(db, 'owner1', {
      clientEpoch: epoch,
      mutations: [
        {
          mutationId: 'm1-del',
          entity: 'cashflow',
          op: 'delete',
          recordId: idSharedA,
          baseVersion: 1,
          sharedLedgerId: 'led-shared-a',
          clientTimestamp: '2026-12-03T01:01:00Z',
        },
      ],
    });
    expect(r1Del.ackedMutationIds).toContain('m1-del');

    const r1Reimport = await processSyncRequest(db, 'owner1', {
      clientEpoch: epoch,
      mutations: [
        {
          mutationId: 'm1-re',
          entity: 'cashflow',
          op: 'upsert',
          recordId: idPersonal,
          baseVersion: null,
          isNewRecord: true,
          clientTimestamp: '2026-12-03T01:02:00Z',
          payload: invPayload(DEFAULT_LEDGER_ID, 'AB11111111'),
        },
      ],
    });
    expect(r1Reimport.ackedMutationIds).toContain('m1-re');
    expect(r1Reimport.rejected).toHaveLength(0);

    // 確認 D1 狀態：共同帳本 A 維持 tombstone，個人帳本為新紀錄
    const rowOld = await db
      .prepare('SELECT ledger_id, deleted_at FROM cashflow_logs WHERE user_id = ? AND id = ?')
      .bind('owner1', idSharedA)
      .first<{ ledger_id: string; deleted_at: string | null }>();
    const rowNew = await db
      .prepare('SELECT ledger_id, deleted_at FROM cashflow_logs WHERE user_id = ? AND id = ?')
      .bind('owner1', idPersonal)
      .first<{ ledger_id: string; deleted_at: string | null }>();
    expect(rowOld?.deleted_at).not.toBeNull();
    expect(rowNew).toEqual({ ledger_id: DEFAULT_LEDGER_ID, deleted_at: null });

    // ② 反向：個人帳本 → 刪除 → 重新匯入共同帳本 A
    const idP2 = einvoiceRecordId(DEFAULT_LEDGER_ID, 'CD22222222');
    const idSA2 = einvoiceRecordId('led-shared-a', 'CD22222222');
    const r2Add = await processSyncRequest(db, 'owner1', {
      clientEpoch: epoch,
      mutations: [
        {
          mutationId: 'm2-add',
          entity: 'cashflow',
          op: 'upsert',
          recordId: idP2,
          baseVersion: null,
          isNewRecord: true,
          clientTimestamp: '2026-12-03T02:00:00Z',
          payload: invPayload(DEFAULT_LEDGER_ID, 'CD22222222'),
        },
      ],
    });
    expect(r2Add.ackedMutationIds).toContain('m2-add');
    await processSyncRequest(db, 'owner1', {
      clientEpoch: epoch,
      mutations: [
        {
          mutationId: 'm2-del',
          entity: 'cashflow',
          op: 'delete',
          recordId: idP2,
          baseVersion: 1,
          clientTimestamp: '2026-12-03T02:01:00Z',
        },
      ],
    });
    const r2Re = await processSyncRequest(db, 'owner1', {
      clientEpoch: epoch,
      mutations: [
        {
          mutationId: 'm2-re',
          entity: 'cashflow',
          op: 'upsert',
          recordId: idSA2,
          baseVersion: null,
          isNewRecord: true,
          sharedLedgerId: 'led-shared-a',
          clientTimestamp: '2026-12-03T02:02:00Z',
          payload: invPayload('led-shared-a', 'CD22222222'),
        },
      ],
    });
    expect(r2Re.ackedMutationIds).toContain('m2-re');
    expect(r2Re.rejected).toHaveLength(0);

    // ③ 共同帳本 A → 刪除 → 共同帳本 B
    const idSB2 = einvoiceRecordId('led-shared-b', 'CD22222222');
    await processSyncRequest(db, 'owner1', {
      clientEpoch: epoch,
      mutations: [
        {
          mutationId: 'm3-del',
          entity: 'cashflow',
          op: 'delete',
          recordId: idSA2,
          baseVersion: 1,
          sharedLedgerId: 'led-shared-a',
          clientTimestamp: '2026-12-03T03:00:00Z',
        },
      ],
    });
    const r3Re = await processSyncRequest(db, 'owner1', {
      clientEpoch: epoch,
      mutations: [
        {
          mutationId: 'm3-re',
          entity: 'cashflow',
          op: 'upsert',
          recordId: idSB2,
          baseVersion: null,
          isNewRecord: true,
          sharedLedgerId: 'led-shared-b',
          clientTimestamp: '2026-12-03T03:01:00Z',
          payload: invPayload('led-shared-b', 'CD22222222'),
        },
      ],
    });
    expect(r3Re.ackedMutationIds).toContain('m3-re');
    expect(r3Re.rejected).toHaveLength(0);

    // ④ 同一帳本刪除後重新匯入：同一個 id 復活（SL-5 允許）
    const r4Revive = await processSyncRequest(db, 'owner1', {
      clientEpoch: epoch,
      mutations: [
        {
          mutationId: 'm4-revive',
          entity: 'cashflow',
          op: 'upsert',
          recordId: idSharedA,
          baseVersion: null,
          isNewRecord: true,
          sharedLedgerId: 'led-shared-a',
          clientTimestamp: '2026-12-03T04:00:00Z',
          payload: invPayload('led-shared-a', 'AB11111111'),
        },
      ],
    });
    expect(r4Revive.ackedMutationIds).toContain('m4-revive');
    expect(r4Revive.rejected).toHaveLength(0);
    const revivedRow = await db
      .prepare('SELECT ledger_id, deleted_at, version FROM cashflow_logs WHERE user_id = ? AND id = ?')
      .bind('owner1', idSharedA)
      .first<{ ledger_id: string; deleted_at: string | null; version: number }>();
    expect(revivedRow?.deleted_at).toBeNull();
    expect(revivedRow?.ledger_id).toBe('led-shared-a');

    // ⑤ 對照組：舊格式 `einv-<invoiceNo>`（不含帳本）從共同帳本復活到個人帳本必須被 SL-5 拒絕
    const legacyId = 'einv-EF99999999';
    const r5Add = await processSyncRequest(db, 'owner1', {
      clientEpoch: epoch,
      mutations: [
        {
          mutationId: 'm5-add',
          entity: 'cashflow',
          op: 'upsert',
          recordId: legacyId,
          baseVersion: null,
          isNewRecord: true,
          sharedLedgerId: 'led-shared-a',
          clientTimestamp: '2026-12-03T05:00:00Z',
          payload: invPayload('led-shared-a', 'EF99999999'),
        },
      ],
    });
    expect(r5Add.ackedMutationIds).toContain('m5-add');
    await processSyncRequest(db, 'owner1', {
      clientEpoch: epoch,
      mutations: [
        {
          mutationId: 'm5-del',
          entity: 'cashflow',
          op: 'delete',
          recordId: legacyId,
          baseVersion: 1,
          sharedLedgerId: 'led-shared-a',
          clientTimestamp: '2026-12-03T05:01:00Z',
        },
      ],
    });
    const r5CrossMove = await processSyncRequest(db, 'owner1', {
      clientEpoch: epoch,
      mutations: [
        {
          mutationId: 'm5-cross',
          entity: 'cashflow',
          op: 'upsert',
          recordId: legacyId,
          baseVersion: null,
          isNewRecord: true,
          clientTimestamp: '2026-12-03T05:02:00Z',
          payload: invPayload(DEFAULT_LEDGER_ID, 'EF99999999'),
        },
      ],
    });
    expect(r5CrossMove.rejected).toHaveLength(1);
    expect(r5CrossMove.ackedMutationIds).not.toContain('m5-cross');

    // ⑥ viewer 嘗試匯入共同帳本被拒絕
    const viewerInit = await processSyncRequest(db, 'viewer1', { mutations: [] });
    const r6Viewer = await processSyncRequest(db, 'viewer1', {
      clientEpoch: viewerInit.dataEpoch,
      mutations: [
        {
          mutationId: 'm6-viewer',
          entity: 'cashflow',
          op: 'upsert',
          recordId: einvoiceRecordId('led-shared-a', 'GH88888888'),
          baseVersion: null,
          isNewRecord: true,
          sharedLedgerId: 'led-shared-a',
          clientTimestamp: '2026-12-03T06:00:00Z',
          payload: invPayload('led-shared-a', 'GH88888888'),
        },
      ],
    });
    expect(r6Viewer.rejected).toHaveLength(1);
    expect(r6Viewer.ackedMutationIds).not.toContain('m6-viewer');
  });
});
