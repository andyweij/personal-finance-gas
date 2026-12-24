import { describe, expect, it } from 'vitest';
import {
  checkNetWorthItems,
  chunkRowsByBytesAndCount,
  NET_WORTH_HISTORY_D1_CHUNK_BYTES,
  parseNetWorthItems,
  parseNetWorthItemsWithStats,
  planBackupRestore,
  utf8ByteLength,
} from '../shared/netWorthItems';
import type { NetWorthHistory, NetWorthSnapshotItem } from '../shared/types';
import { runMonthEndSnapshotD1 } from '../worker/automation';
import { createApp } from '../worker/index';
import { exportFullSnapshot, importFullSnapshot, IMPORT_CHUNK_ROWS } from '../worker/sync';
import {
  BACKUP_ITEMS_RESUME_KEY,
  createJsonBackupRestoreContext,
} from '../web/src/ui/securityUi';
import { createTestD1 } from './helpers/mockD1';

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  key(index: number) {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
}

async function seedBaseSettings(db: D1Database, userId = 'u1') {
  const nowIso = '2026-12-31T10:00:00.000Z';
  await db
    .prepare(
      `INSERT INTO app_settings (user_id, monthly_daily_budget, emergency_target_months, usd_twd_rate, fx_rates_json, updated_at)
       VALUES (?, 45000, 6, 32.0, '{"USD":32.0,"JPY":0.21}', ?)`
    )
    .bind(userId, nowIso)
    .run();
  return nowIso;
}

describe('v2.79.0 (Pkg NS1) 淨資產快照明細', () => {
  it('1. records all asset/liability types and satisfies all 3 invariants across stock transaction modes', async () => {
    const db = createTestD1();
    const nowIso = await seedBaseSettings(db, 'u1');

    await db
      .prepare(
        `INSERT INTO asset_items (
          user_id, id, ledger_id, update_mode, major_type, sub_category, liquidity,
          item_name, ticker, quantity_or_amount, currency, unit_price, cost_basis, note,
          is_linked_savings, balance_anchor_date, balance_anchor_at,
          is_credit_card, is_amortizing_loan, loan_annual_rate, loan_monthly_payment, loan_billing_day,
          bank_code, bank_account_no, created_at, updated_at
        ) VALUES
          ('u1', 'sav-twd', 'default', '手動快照', '資產', '活存', '高流動', '台幣活存', '', 100000, 'TWD', 1, NULL, '銀行密碼備註', 1, '2026-12-01', '2026-12-01T00:00:00.000Z', 0, 0, NULL, NULL, NULL, '004', '1234567890', ?, ?),
          ('u1', 'sav-usd', 'default', '手動快照', '資產', '活存', '高流動', '美元活存', '', 1000, 'USD', 1, NULL, '', 1, '2026-12-01', '2026-12-01T00:00:00.000Z', 0, 0, NULL, NULL, NULL, '013', '9998887776', ?, ?),
          ('u1', 'cc-1', 'default', '手動快照', '負債', '信用卡', '負債', '主力信用卡', '', 5000, 'TWD', 1, NULL, '', 0, '2026-12-01', '2026-12-01T00:00:00.000Z', 1, 0, NULL, NULL, NULL, NULL, NULL, ?, ?),
          ('u1', 'loan-1', 'default', '手動快照', '負債', '房貸餘額', '負債', '房貸', '', 1000000, 'TWD', 1, NULL, '', 0, '2026-11-01', '2026-11-01T00:00:00.000Z', 0, 1, 2.4, 20000, 15, NULL, NULL, ?, ?),
          ('u1', 'stk-tw', 'default', '自動更新', '資產', '台股', '高流動', '0050', 'TPE:0050', 1000, 'TWD', 180, 150000, '', 0, NULL, NULL, 0, 0, NULL, NULL, NULL, NULL, NULL, ?, ?),
          ('u1', 'stk-us', 'default', '自動更新', '資產', '美股/ETF', '高流動', 'VOO', 'VOO', 0.1234, 'USD', 100.15, NULL, '', 0, NULL, NULL, 0, 0, NULL, NULL, NULL, NULL, NULL, ?, ?),
          ('u1', 'man-1', 'default', '手動快照', '資產', '保單(保價金)', '低流動', '儲蓄險', '', 250000, 'TWD', 0, NULL, '', 0, NULL, NULL, 0, 0, NULL, NULL, NULL, NULL, NULL, ?, ?)`
      )
      .bind(nowIso, nowIso, nowIso, nowIso, nowIso, nowIso, nowIso, nowIso, nowIso, nowIso, nowIso, nowIso, nowIso, nowIso)
      .run();

    // Case A: zero stock transactions in the whole snapshot -> computeAssetTwdValue path (0.1234 * 100.15 * 32 = 395)
    await runMonthEndSnapshotD1(db, 'u1', new Date('2026-12-31T15:00:00.000Z'));
    let h = (await exportFullSnapshot(db, 'u1')).netWorthHistory.find((x) => x.yearMonth === '2026-12')!;
    expect(checkNetWorthItems(h)).toBe('ok');
    expect(h.items!.find((i) => i.assetId === 'stk-us')!.twdValue).toBe(395);
    expect(h.items!.find((i) => i.assetId === 'stk-tw')!.costBasis).toBe(150000);
    expect(h.items!.find((i) => i.assetId === 'stk-us')!.costBasis).toBeNull();
    expect(h.items!.find((i) => i.assetId === 'man-1')!.twdValue).toBe(250000);
    expect(h.items!.find((i) => i.assetId === 'man-1')!.amount).toBe(250000);

    // 13. Ensure sensitive bank info and notes are never saved in items
    const rawItemsStr = JSON.stringify(h.items);
    expect(rawItemsStr).not.toContain('bankCode');
    expect(rawItemsStr).not.toContain('bankAccountNo');
    expect(rawItemsStr).not.toContain('1234567890');
    expect(rawItemsStr).not.toContain('銀行密碼備註');
    expect(rawItemsStr).not.toContain('"note"');

    // Case B: only ONE stock (stk-tw) has a transaction -> ALL stocks (including stk-us!) use computeStockPositionSummary (396)
    await db
      .prepare(
        `INSERT INTO stock_transactions (user_id, id, asset_id, date, tx_type, shares, total_amount, fee, note, created_at, updated_at)
         VALUES ('u1', 'stx-1', 'stk-tw', '2026-12-10', 'buy', 100, 18000, 20, '', '2026-12-10T01:00:00.000Z', ?)`
      )
      .bind(nowIso)
      .run();
    await runMonthEndSnapshotD1(db, 'u1', new Date('2026-12-31T15:00:00.000Z'));
    h = (await exportFullSnapshot(db, 'u1')).netWorthHistory.find((x) => x.yearMonth === '2026-12')!;
    expect(checkNetWorthItems(h)).toBe('ok');
    expect(h.items!.find((i) => i.assetId === 'stk-us')!.twdValue).toBe(396);
    expect(h.items!.find((i) => i.assetId === 'stk-tw')!.shares).toBe(1100);
    expect(h.items!.find((i) => i.assetId === 'stk-tw')!.costBasis).toBe(168000);

    // Case C: both stocks have transactions
    await db
      .prepare(
        `INSERT INTO stock_transactions (user_id, id, asset_id, date, tx_type, shares, total_amount, fee, note, created_at, updated_at)
         VALUES ('u1', 'stx-2', 'stk-us', '2026-12-15', 'buy', 1, 100, 0, '', '2026-12-15T01:00:00.000Z', ?)`
      )
      .bind(nowIso)
      .run();
    await runMonthEndSnapshotD1(db, 'u1', new Date('2026-12-31T15:00:00.000Z'));
    h = (await exportFullSnapshot(db, 'u1')).netWorthHistory.find((x) => x.yearMonth === '2026-12')!;
    expect(checkNetWorthItems(h)).toBe('ok');
    const voo = h.items!.find((i) => i.assetId === 'stk-us')!;
    expect(voo.shares).toBeCloseTo(1.1234, 4);
    // baselineShares (0.1234) > 0 with baseline costBasis=null => hasCostBasis is false
    expect(voo.costBasis).toBeNull();
  });

  it('2 & 3. includes excluded items as included=false, skips watchlist/deleted, keeps 0-price holdings with shares>0', async () => {
    const db = createTestD1();
    const nowIso = await seedBaseSettings(db, 'u1');

    await db
      .prepare(
        `INSERT INTO ledgers (user_id, id, name, include_in_net_worth, created_at, updated_at)
         VALUES ('u1', 'biz', '公司帳', 0, ?, ?)`
      )
      .bind(nowIso, nowIso)
      .run();

    await db
      .prepare(
        `INSERT INTO asset_items (
          user_id, id, ledger_id, update_mode, major_type, sub_category, liquidity,
          item_name, ticker, quantity_or_amount, currency, unit_price, note,
          exclude_from_net_worth, is_watchlist, created_at, updated_at, deleted_at
        ) VALUES
          ('u1', 'inc-1', 'default', '手動快照', '資產', '活存', '高流動', '主帳戶', '', 50000, 'TWD', 1, '', 0, 0, ?, ?, NULL),
          ('u1', 'exc-item', 'default', '手動快照', '資產', '定存/現金', '高流動', '代管款', '', 20000, 'TWD', 1, '', 1, 0, ?, ?, NULL),
          ('u1', 'exc-ledger', 'biz', '手動快照', '資產', '活存', '高流動', '公司戶頭', '', 80000, 'TWD', 1, '', 0, 0, ?, ?, NULL),
          ('u1', 'watch-1', 'default', '自動更新', '資產', '台股', '高流動', '觀察股', 'TPE:2330', 100, 'TWD', 1000, '', 0, 1, ?, ?, NULL),
          ('u1', 'del-1', 'default', '手動快照', '資產', '活存', '高流動', '已刪戶', '', 30000, 'TWD', 1, '', 0, 0, ?, ?, ?),
          ('u1', 'zero-price', 'default', '自動更新', '資產', '台股', '高流動', '無報價股', 'TPE:9999', 500, 'TWD', 0, '', 0, 0, ?, ?, NULL)`
      )
      .bind(
        nowIso, nowIso,
        nowIso, nowIso,
        nowIso, nowIso,
        nowIso, nowIso,
        nowIso, nowIso, nowIso,
        nowIso, nowIso
      )
      .run();

    await runMonthEndSnapshotD1(db, 'u1', new Date('2026-12-31T15:00:00.000Z'));
    const h = (await exportFullSnapshot(db, 'u1')).netWorthHistory.find((x) => x.yearMonth === '2026-12')!;
    expect(h.totalAssets).toBe(50000);
    expect(checkNetWorthItems(h)).toBe('ok');

    const ids = h.items!.map((i) => i.assetId);
    expect(ids).toContain('inc-1');
    expect(ids).toContain('exc-item');
    expect(ids).toContain('exc-ledger');
    expect(ids).toContain('zero-price');
    expect(ids).not.toContain('watch-1');
    expect(ids).not.toContain('del-1');

    expect(h.items!.find((i) => i.assetId === 'exc-item')!.included).toBe(false);
    expect(h.items!.find((i) => i.assetId === 'exc-ledger')!.included).toBe(false);
    expect(h.items!.find((i) => i.assetId === 'exc-ledger')!.ledgerName).toBe('公司帳');

    const zp = h.items!.find((i) => i.assetId === 'zero-price')!;
    expect(zp.shares).toBe(500);
    expect(zp.price).toBe(0);
    expect(zp.twdValue).toBe(0);
  });

  it('4. backs out savings balance (both native and TWD) when anchor date is after snapshot date', async () => {
    const db = createTestD1();
    const nowIso = await seedBaseSettings(db, 'u1');

    await db
      .prepare(
        `INSERT INTO asset_items (
          user_id, id, ledger_id, update_mode, major_type, sub_category, liquidity,
          item_name, ticker, quantity_or_amount, currency, unit_price, note,
          is_linked_savings, balance_anchor_date, balance_anchor_at, created_at, updated_at
        ) VALUES
          ('u1', 'usd-sav', 'default', '手動快照', '資產', '活存', '高流動', '美金活存', '', 1500, 'USD', 1, '', 1, '2027-01-05', '2027-01-05T00:00:00.000Z', ?, ?)`
      )
      .bind(nowIso, nowIso)
      .run();

    // Entry on 2027-01-03 (between snapshot 2026-12-31 and anchor 2027-01-05): +200 USD income
    await db
      .prepare(
        `INSERT INTO cashflow_logs (
          user_id, id, date, year_month, type, category, item_name, amount, currency, fx_rate, twd_amount, source, note, linked_account_id, ledger_id, created_at, updated_at
        ) VALUES ('u1', 'cf-1', '2027-01-03', '2027-01', '其他收入', '利息', '利息', 200, 'USD', 32, 6400, '手動記帳', '', 'usd-sav', 'default', '2027-01-03T01:00:00.000Z', ?)`
      )
      .bind(nowIso)
      .run();

    await runMonthEndSnapshotD1(db, 'u1', new Date('2026-12-31T15:00:00.000Z'));
    const h = (await exportFullSnapshot(db, 'u1')).netWorthHistory.find((x) => x.yearMonth === '2026-12')!;
    const item = h.items!.find((i) => i.assetId === 'usd-sav')!;
    expect(item.amount).toBe(1300);
    expect(item.twdValue).toBe(Math.round(1300 * 32));
    expect(h.totalAssets).toBe(Math.round(1300 * 32));
    expect(checkNetWorthItems(h)).toBe('ok');
  });

  it('5. overwrites same month snapshot and preserves old item names after rename/delete', async () => {
    const db = createTestD1();
    const nowIso = await seedBaseSettings(db, 'u1');

    await db
      .prepare(
        `INSERT INTO asset_items (
          user_id, id, ledger_id, update_mode, major_type, sub_category, liquidity,
          item_name, ticker, quantity_or_amount, currency, unit_price, note, created_at, updated_at
        ) VALUES ('u1', 'a1', 'default', '手動快照', '資產', '活存', '高流動', '舊名稱', '', 10000, 'TWD', 1, '', ?, ?)`
      )
      .bind(nowIso, nowIso)
      .run();

    await runMonthEndSnapshotD1(db, 'u1', new Date('2026-11-30T15:00:00.000Z'));
    await db
      .prepare(`UPDATE asset_items SET item_name = '新名稱', quantity_or_amount = 20000 WHERE user_id = 'u1' AND id = 'a1'`)
      .run();
    await runMonthEndSnapshotD1(db, 'u1', new Date('2026-12-31T15:00:00.000Z'));

    // Re-running 2026-12 overwrites 2026-12, while 2026-11 keeps '舊名稱'
    await db
      .prepare(`UPDATE asset_items SET deleted_at = ? WHERE user_id = 'u1' AND id = 'a1'`)
      .bind(nowIso)
      .run();
    const exp = await exportFullSnapshot(db, 'u1');
    const nov = exp.netWorthHistory.find((x) => x.yearMonth === '2026-11')!;
    const dec = exp.netWorthHistory.find((x) => x.yearMonth === '2026-12')!;
    expect(nov.items![0].name).toBe('舊名稱');
    expect(dec.items![0].name).toBe('新名稱');

    // Overwrite 2026-12 after deletion
    await runMonthEndSnapshotD1(db, 'u1', new Date('2026-12-31T15:00:00.000Z'));
    const exp2 = await exportFullSnapshot(db, 'u1');
    expect(exp2.netWorthHistory.find((x) => x.yearMonth === '2026-11')!.items![0].name).toBe('舊名稱');
    expect(exp2.netWorthHistory.find((x) => x.yearMonth === '2026-12')!.items).toBeNull();
  });

  it('6. export → import preserves items and allows importing old backups without items', async () => {
    const db = createTestD1();
    const nowIso = await seedBaseSettings(db, 'u1');
    await db
      .prepare(
        `INSERT INTO asset_items (
          user_id, id, ledger_id, update_mode, major_type, sub_category, liquidity,
          item_name, ticker, quantity_or_amount, currency, unit_price, note, created_at, updated_at
        ) VALUES ('u1', 'a1', 'default', '手動快照', '資產', '活存', '高流動', '活存A', '', 50000, 'TWD', 1, '', ?, ?)`
      )
      .bind(nowIso, nowIso)
      .run();
    await runMonthEndSnapshotD1(db, 'u1', new Date('2026-12-31T15:00:00.000Z'));
    const exported = await exportFullSnapshot(db, 'u1');
    const dec = exported.netWorthHistory.find((x) => x.yearMonth === '2026-12')!;

    const db2 = createTestD1();
    const res = await importFullSnapshot(db2, 'u1', exported);
    expect(res.itemsIssueMonths).toEqual([]);
    const again = (await exportFullSnapshot(db2, 'u1')).netWorthHistory.find((x) => x.yearMonth === '2026-12')!;
    expect(again.items).toEqual(dec.items);

    // Old backup without items
    const oldData = {
      netWorthHistory: [{ ...dec, yearMonth: '2026-10', items: undefined }],
    };
    const db3 = createTestD1();
    const resOld = await importFullSnapshot(db3, 'u1', oldData);
    expect(resOld.itemsIssueMonths).toEqual([]);
    expect((await exportFullSnapshot(db3, 'u1')).netWorthHistory[0].items).toBeNull();
  });

  it('7. retries missing optional columns independently of error order, and does not retry other errors', async () => {
    const makeFakeDbWrapper = (inner: D1Database, missingCols: Set<string>, reverseOrder = false) => {
      const wrapBatch = async (stmts: D1PreparedStatement[]) => {
        const sqls = (stmts as unknown as Array<{ __sql?: string }>);
        const last = sqls[sqls.length - 1];
        const sql = String(last?.__sql || '');
        const checkOrder = reverseOrder ? ['items_json', 'breakdown_json'] : ['breakdown_json', 'items_json'];
        for (const col of checkOrder) {
          if (missingCols.has(col) && new RegExp(`\\b${col}\\b`, 'i').test(sql)) {
            throw new Error(`table networth_history has no column named ${col}`);
          }
        }
        return inner.batch(stmts);
      };
      const wrapPrepare = (sql: string) => {
        const stmt = inner.prepare(sql);
        const originalBind = stmt.bind.bind(stmt);
        const attach = (s: D1PreparedStatement) => {
          (s as unknown as { __sql?: string }).__sql = sql;
          return s;
        };
        attach(stmt);
        stmt.bind = (...args: unknown[]) => attach(originalBind(...args));
        return stmt;
      };
      return {
        prepare: wrapPrepare,
        batch: wrapBatch,
      } as unknown as D1Database;
    };

    const seedAsset = async (db: D1Database) => {
      const nowIso = await seedBaseSettings(db, 'u1');
      await db
        .prepare(
          `INSERT INTO asset_items (
            user_id, id, ledger_id, update_mode, major_type, sub_category, liquidity,
            item_name, ticker, quantity_or_amount, currency, unit_price, note, created_at, updated_at
          ) VALUES ('u1', 'a1', 'default', '手動快照', '資產', '活存', '高流動', '活存', '', 12345, 'TWD', 1, '', ?, ?)`
        )
        .bind(nowIso, nowIso)
        .run();
    };

    // Only missing items_json -> breakdown_json is still written!
    {
      const inner = createTestD1({ stopBefore: '0044' });
      await seedAsset(inner);
      const snap = await runMonthEndSnapshotD1(inner, 'u1', new Date('2026-12-31T15:00:00.000Z'));
      expect(snap.totalAssets).toBe(12345);
      const row = (await exportFullSnapshot(inner, 'u1')).netWorthHistory[0];
      expect(row.breakdown).toEqual({ assets: { 活存: 12345 }, liabilities: {} });
      expect(row.items).toBeNull();
    }

    // Only missing breakdown_json -> items_json is still written!
    {
      const inner = createTestD1();
      await seedAsset(inner);
      const wrapped = makeFakeDbWrapper(inner, new Set(['breakdown_json']));
      const snap = await runMonthEndSnapshotD1(wrapped, 'u1', new Date('2026-12-31T15:00:00.000Z'));
      expect(snap.totalAssets).toBe(12345);
      const row = (await exportFullSnapshot(inner, 'u1')).netWorthHistory[0];
      expect(row.breakdown).toBeNull();
      expect(row.items).toHaveLength(1);
      expect(row.items![0].twdValue).toBe(12345);
    }

    // Missing BOTH columns in BOTH error orders
    for (const reverse of [false, true]) {
      const inner = createTestD1();
      await seedAsset(inner);
      const wrapped = makeFakeDbWrapper(inner, new Set(['breakdown_json', 'items_json']), reverse);
      const snap = await runMonthEndSnapshotD1(wrapped, 'u1', new Date('2026-12-31T15:00:00.000Z'));
      expect(snap.totalAssets).toBe(12345);
      const row = (await exportFullSnapshot(inner, 'u1')).netWorthHistory[0];
      expect(row.breakdown).toBeNull();
      expect(row.items).toBeNull();
    }

    // Unrelated error mentioning items_json must NOT retry
    {
      const inner = createTestD1();
      await seedAsset(inner);
      let calls = 0;
      const badDb = {
        prepare: (sql: string) => inner.prepare(sql),
        batch: async () => {
          calls++;
          throw new Error('disk full while writing items_json');
        },
      } as unknown as D1Database;
      await expect(runMonthEndSnapshotD1(badDb, 'u1', new Date('2026-12-31T15:00:00.000Z'))).rejects.toThrow('disk full');
      expect(calls).toBe(1);
    }
  });

  it('8. parses bad inputs safely and caps >500 items while preserving sub-category totals & idempotency', () => {
    expect(parseNetWorthItems('not json')).toBeNull();
    expect(parseNetWorthItems('{"a":1}')).toBeNull();
    expect(parseNetWorthItems('[]')).toBeNull();
    expect(parseNetWorthItems([{ name: '缺id', side: 'asset', twdValue: 100 }])).toBeNull();

    const many: NetWorthSnapshotItem[] = [];
    for (let i = 0; i < 300; i++) {
      many.push({
        assetId: `sav-${i}`,
        name: `活存-${i}`,
        side: 'asset',
        subCategory: '活存',
        ledgerId: 'default',
        ledgerName: '個人主帳本',
        included: true,
        currency: 'TWD',
        fxRate: 1,
        amount: i + 100,
        twdValue: i + 100,
      });
    }
    for (let i = 0; i < 300; i++) {
      many.push({
        assetId: `stk-${i}`,
        name: `股票-${i}`,
        side: 'asset',
        subCategory: '台股',
        ledgerId: 'default',
        ledgerName: '個人主帳本',
        included: true,
        currency: 'TWD',
        fxRate: 1,
        amount: (i + 1) * 10,
        twdValue: (i + 1) * 10,
      });
    }

    const savSum = many.filter((m) => m.subCategory === '活存').reduce((s, m) => s + m.twdValue, 0);
    const stkSum = many.filter((m) => m.subCategory === '台股').reduce((s, m) => s + m.twdValue, 0);
    const capped = parseNetWorthItems(many)!;
    expect(capped.length).toBeLessThanOrEqual(500);
    expect(capped.some((i) => i.assetId === 'merged:true:asset:活存')).toBe(true);
    expect(capped.some((i) => i.assetId === 'merged:true:asset:台股')).toBe(true);

    const h: NetWorthHistory = {
      yearMonth: '2026-12',
      snapshotDate: '2026-12-31',
      totalAssets: savSum + stkSum,
      totalLiabilities: 0,
      netWorth: savSum + stkSum,
      highLiquidityAssets: savSum + stkSum,
      investmentAssets: stkSum,
      insuranceAssets: 0,
      monthlyIncome: 0,
      monthlyConsumption: 0,
      savingsRate: 0,
      note: '',
      updatedAt: '2026-12-31T15:00:00.000Z',
      breakdown: { assets: { 活存: savSum, 台股: stkSum }, liabilities: {} },
      items: capped,
    };
    expect(checkNetWorthItems(h)).toBe('ok');

    // Re-parsing is idempotent
    expect(parseNetWorthItems(JSON.stringify(capped))).toEqual(capped);
  });

  it('9. keeps valid items on partial loss, marks mismatch, and reports itemsIssueMonths (incl. excluded items)', async () => {
    const db = createTestD1();
    const res = await importFullSnapshot(db, 'u1', {
      netWorthHistory: [
        {
          yearMonth: '2026-12',
          snapshotDate: '2026-12-31',
          totalAssets: 1000,
          totalLiabilities: 0,
          netWorth: 1000,
          highLiquidityAssets: 1000,
          investmentAssets: 0,
          insuranceAssets: 0,
          monthlyIncome: 0,
          monthlyConsumption: 0,
          savingsRate: 0,
          note: '',
          updatedAt: '2026-12-31T15:00:00.000Z',
          breakdown: { assets: { 活存: 1000 }, liabilities: {} },
          items: [
            {
              assetId: 'ok-1',
              name: '正常',
              side: 'asset',
              subCategory: '活存',
              ledgerId: 'default',
              ledgerName: '個人主帳本',
              included: true,
              currency: 'TWD',
              fxRate: 1,
              amount: 600,
              twdValue: 600,
            },
            {
              // Missing assetId
              assetId: '',
              name: '壞資料',
              side: 'asset',
              subCategory: '活存',
              ledgerId: 'default',
              ledgerName: '個人主帳本',
              included: true,
              currency: 'TWD',
              fxRate: 1,
              amount: 400,
              twdValue: 400,
            },
          ],
        },
        {
          yearMonth: '2026-11',
          snapshotDate: '2026-11-30',
          totalAssets: 500,
          totalLiabilities: 0,
          netWorth: 500,
          highLiquidityAssets: 500,
          investmentAssets: 0,
          insuranceAssets: 0,
          monthlyIncome: 0,
          monthlyConsumption: 0,
          savingsRate: 0,
          note: '',
          updatedAt: '2026-11-30T15:00:00.000Z',
          breakdown: { assets: { 活存: 500 }, liabilities: {} },
          items: [
            {
              assetId: 'ok-2',
              name: '正常',
              side: 'asset',
              subCategory: '活存',
              ledgerId: 'default',
              ledgerName: '個人主帳本',
              included: true,
              currency: 'TWD',
              fxRate: 1,
              amount: 500,
              twdValue: 500,
            },
            {
              // Excluded item missing assetId -> totals still match, MUST still appear in itemsIssueMonths
              assetId: '',
              name: '壞排除項',
              side: 'asset',
              subCategory: '活存',
              ledgerId: 'biz',
              ledgerName: '獨立帳本',
              included: false,
              currency: 'TWD',
              fxRate: 1,
              amount: 999,
              twdValue: 999,
            },
          ],
        },
      ],
    });

    expect(res.itemsIssueMonths.sort()).toEqual(['2026-11', '2026-12']);
    const exp = await exportFullSnapshot(db, 'u1');
    const dec = exp.netWorthHistory.find((x) => x.yearMonth === '2026-12')!;
    expect(dec.totalAssets).toBe(1000);
    expect(dec.breakdown).toEqual({ assets: { 活存: 1000 }, liabilities: {} });
    expect(dec.items).toHaveLength(1);
    expect(dec.items![0].twdValue).toBe(600);
    expect(checkNetWorthItems(dec)).toBe('mismatch');
    expect(parseNetWorthItemsWithStats(dec.items).skippedCount).toBe(0);
  });

  it('10. chunks large backups (60 months × 200 items > 2 MiB) within request and D1 parameter limits, supports resume', async () => {
    const history: NetWorthHistory[] = [];
    for (let m = 0; m < 60; m++) {
      const year = 2021 + Math.floor(m / 12);
      const month = (m % 12) + 1;
      const ym = `${year}-${String(month).padStart(2, '0')}`;
      const items: NetWorthSnapshotItem[] = [];
      let total = 0;
      for (let i = 0; i < 200; i++) {
        const val = 1000 + i;
        total += val;
        items.push({
          assetId: `a-${m}-${i}`,
          name: `帳戶名稱測試項目編號${i}-${ym}`,
          side: 'asset',
          subCategory: '活存',
          ledgerId: 'default',
          ledgerName: '個人主帳本',
          included: true,
          currency: 'TWD',
          fxRate: 1,
          amount: val,
          twdValue: val,
        });
      }
      history.push({
        yearMonth: ym,
        snapshotDate: `${ym}-28`,
        totalAssets: total,
        totalLiabilities: 0,
        netWorth: total,
        highLiquidityAssets: total,
        investmentAssets: 0,
        insuranceAssets: 0,
        monthlyIncome: 50000,
        monthlyConsumption: 30000,
        savingsRate: 0.4,
        note: '',
        updatedAt: `${ym}-28T15:00:00.000Z`,
        breakdown: { assets: { 活存: total }, liabilities: {} },
        items,
      });
    }

    const fullData = { netWorthHistory: history };
    const plan = planBackupRestore(fullData);
    expect(plan.kind).toBe('chunked');
    if (plan.kind !== 'chunked') return;
    expect(utf8ByteLength(plan.baseBody)).toBeLessThanOrEqual(2 * 1024 * 1024);
    expect(plan.itemBatches.length).toBeGreaterThan(1);
    for (const b of plan.itemBatches) {
      expect(utf8ByteLength(b.body)).toBeLessThanOrEqual(Math.floor(1.5 * 1024 * 1024));
    }

    // Verify D1 chunk helper caps at 500 KB
    const d1Rows = history.map((h) => [h.yearMonth, JSON.stringify(h.items)]);
    const d1Chunks = chunkRowsByBytesAndCount(d1Rows, IMPORT_CHUNK_ROWS, NET_WORTH_HISTORY_D1_CHUNK_BYTES);
    expect(d1Chunks.length).toBeGreaterThan(1);
    for (const ch of d1Chunks) {
      expect(utf8ByteLength(JSON.stringify(ch))).toBeLessThanOrEqual(NET_WORTH_HISTORY_D1_CHUNK_BYTES);
    }

    const db = createTestD1();
    const storage = new MemoryStorage();
    let reqIndex = 0;
    const failAtReq = 2; // fail on second item batch (0=base, 1=batch0, 2=batch1)
    let failedOnce = false;

    const mockFetch: typeof fetch = async (_url, init) => {
      const idx = reqIndex++;
      if (!failedOnce && idx === failAtReq) {
        failedOnce = true;
        return new Response(JSON.stringify({ error: 'simulated outage' }), { status: 503 });
      }
      const parsed = JSON.parse(String(init?.body || '{}')) as {
        mode?: 'merge' | 'replace';
        data?: Record<string, unknown>;
        requiresNetWorthItems?: boolean;
      };
      const summary = await importFullSnapshot(db, 'u1', (parsed.data || {}) as never, parsed.mode || 'merge', {
        requiresNetWorthItems: parsed.requiresNetWorthItems === true,
      });
      return new Response(JSON.stringify({ ok: true, ...summary }), { status: 200 });
    };

    const restoreCtx = createJsonBackupRestoreContext({
      userId: 'u1',
      rawText: JSON.stringify({ data: fullData }),
      rawData: fullData as unknown as Record<string, unknown>,
      syncNow: async () => ({ ok: true }),
      fetchFn: mockFetch,
      storage,
    });

    const partial = await restoreCtx.run();
    expect(partial.status).toBe('partial');
    // Totals are already restored for all 60 months
    expect((await exportFullSnapshot(db, 'u1')).netWorthHistory).toHaveLength(60);

    // Retry restores the rest cleanly
    const done = await restoreCtx.retryPending();
    expect(done.status).toBe('done');
    expect(storage.getItem(BACKUP_ITEMS_RESUME_KEY)).toBeNull();

    const exported = await exportFullSnapshot(db, 'u1');
    for (const orig of history) {
      const got = exported.netWorthHistory.find((x) => x.yearMonth === orig.yearMonth)!;
      expect(got.totalAssets).toBe(orig.totalAssets);
      expect(got.breakdown).toEqual(orig.breakdown);
      expect(got.items).toEqual(orig.items);
    }
  });

  it('11. retry and post-reload resume never re-send full backup or duplicate recovered ledgers', async () => {
    const db = createTestD1();
    const nowIso = await seedBaseSettings(db, 'u1');
    // Soft-deleted ledger on server not present in backup
    await db
      .prepare(
        `INSERT INTO ledgers (user_id, id, name, include_in_net_worth, created_at, updated_at, deleted_at)
         VALUES ('u1', 'old-ledger', '已刪除舊帳本', 1, ?, ?, ?)`
      )
      .bind(nowIso, nowIso, nowIso)
      .run();

    const mkItems = (ym: string) => [
      {
        assetId: `a-${ym}`,
        name: `帳戶-${ym}`,
        side: 'asset' as const,
        subCategory: '活存',
        ledgerId: 'default',
        ledgerName: '個人主帳本',
        included: true,
        currency: 'TWD',
        fxRate: 1,
        amount: 1000,
        twdValue: 1000,
      },
    ];
    const fullData = {
      cashflowLogs: [
        {
          id: 'cf-orphan',
          date: '2026-12-01',
          yearMonth: '2026-12',
          type: '日常花費',
          category: '餐飲',
          itemName: '午餐',
          amount: 100,
          currency: 'TWD',
          fxRate: 1,
          twdAmount: 100,
          source: '手動記帳',
          note: '',
          ledgerId: 'old-ledger',
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      ],
      netWorthHistory: ['2026-10', '2026-11', '2026-12'].map((ym) => ({
        yearMonth: ym,
        snapshotDate: `${ym}-28`,
        totalAssets: 1000,
        totalLiabilities: 0,
        netWorth: 1000,
        highLiquidityAssets: 1000,
        investmentAssets: 0,
        insuranceAssets: 0,
        monthlyIncome: 0,
        monthlyConsumption: 0,
        savingsRate: 0,
        note: '',
        updatedAt: `${ym}-28T15:00:00.000Z`,
        breakdown: { assets: { 活存: 1000 }, liabilities: {} },
        items: mkItems(ym),
      })),
    };
    const rawText = JSON.stringify({ data: fullData });
    const storage = new MemoryStorage();
    let failOnCall = 2;
    let calls = 0;

    const makeMockFetch = () =>
      (async (_url, init) => {
        calls++;
        if (calls === failOnCall) {
          failOnCall = -1;
          return new Response(JSON.stringify({ error: 'boom' }), { status: 500 });
        }
        const parsed = JSON.parse(String(init?.body || '{}')) as {
          mode?: 'merge' | 'replace';
          data?: Record<string, unknown>;
          requiresNetWorthItems?: boolean;
        };
        const summary = await importFullSnapshot(db, 'u1', (parsed.data || {}) as never, parsed.mode || 'merge', {
          requiresNetWorthItems: parsed.requiresNetWorthItems === true,
        });
        return new Response(JSON.stringify({ ok: true, ...summary }), { status: 200 });
      }) as typeof fetch;

    // Scenario A: in-memory retry after step 3 failure
    const ctx1 = createJsonBackupRestoreContext({
      userId: 'u1',
      rawText,
      rawData: fullData as unknown as Record<string, unknown>,
      syncNow: async () => ({ ok: true }),
      fetchFn: makeMockFetch(),
      storage,
      singleLimitBytes: 100, // force chunked
      batchLimitBytes: 450, // 1 month per batch
    });
    const res1 = await ctx1.run();
    expect(res1.status).toBe('partial');
    const res1Retry = await ctx1.retryPending();
    expect(res1Retry.status).toBe('done');
    const recoveredAfterRetry = await db
      .prepare("SELECT id, name FROM ledgers WHERE user_id = 'u1' AND deleted_at IS NULL AND name LIKE '復原的帳本%'")
      .all<{ id: string; name: string }>();
    expect(recoveredAfterRetry.results).toHaveLength(1);

    // Scenario B: simulate page reload picking the exact same file after a fresh partial restore
    const dbB = createTestD1();
    await seedBaseSettings(dbB, 'u1');
    await dbB
      .prepare(
        `INSERT INTO ledgers (user_id, id, name, include_in_net_worth, created_at, updated_at, deleted_at)
         VALUES ('u1', 'old-ledger', '已刪除舊帳本', 1, ?, ?, ?)`
      )
      .bind(nowIso, nowIso, nowIso)
      .run();
    const storageB = new MemoryStorage();
    let callsB = 0;
    let failAtB = 2;
    const makeMockFetchB = () =>
      (async (_url, init) => {
        callsB++;
        if (callsB === failAtB) {
          failAtB = -1;
          return new Response(JSON.stringify({ error: 'boom' }), { status: 500 });
        }
        const parsed = JSON.parse(String(init?.body || '{}')) as {
          mode?: 'merge' | 'replace';
          data?: Record<string, unknown>;
          requiresNetWorthItems?: boolean;
        };
        const summary = await importFullSnapshot(dbB, 'u1', (parsed.data || {}) as never, parsed.mode || 'merge', {
          requiresNetWorthItems: parsed.requiresNetWorthItems === true,
        });
        return new Response(JSON.stringify({ ok: true, ...summary }), { status: 200 });
      }) as typeof fetch;

    const ctxB1 = createJsonBackupRestoreContext({
      userId: 'u1',
      rawText,
      rawData: fullData as unknown as Record<string, unknown>,
      syncNow: async () => ({ ok: true }),
      fetchFn: makeMockFetchB(),
      storage: storageB,
      singleLimitBytes: 100,
      batchLimitBytes: 450,
    });
    expect((await ctxB1.run()).status).toBe('partial');

    const ctxB2 = createJsonBackupRestoreContext({
      userId: 'u1',
      rawText,
      rawData: fullData as unknown as Record<string, unknown>,
      syncNow: async () => ({ ok: true }),
      fetchFn: makeMockFetchB(),
      storage: storageB,
      confirmResume: () => 'resume',
      singleLimitBytes: 100,
      batchLimitBytes: 450,
    });
    expect((await ctxB2.run()).status).toBe('done');

    const recoveredRows = await dbB
      .prepare("SELECT id, name FROM ledgers WHERE user_id = 'u1' AND deleted_at IS NULL AND name LIKE '復原的帳本%'")
      .all<{ id: string; name: string }>();
    expect(recoveredRows.results).toHaveLength(1);

    const exported = await exportFullSnapshot(dbB, 'u1');
    expect(exported.netWorthHistory.every((h) => h.items && h.items.length === 1)).toBe(true);
  });

  it('12. aborts import with 0044 error when items_json is missing (single and chunked flag), without mutating data or change_seq', async () => {
    const db = createTestD1({ stopBefore: '0044' });
    await seedBaseSettings(db, 'u1');
    await db
      .prepare("INSERT INTO user_sync_state (user_id, change_seq, data_epoch, updated_at) VALUES ('u1', 7, 1, '2026-12-01T00:00:00.000Z')")
      .run();

    // Direct import with items
    await expect(
      importFullSnapshot(db, 'u1', {
        netWorthHistory: [
          {
            yearMonth: '2026-12',
            snapshotDate: '2026-12-31',
            totalAssets: 100,
            totalLiabilities: 0,
            netWorth: 100,
            highLiquidityAssets: 100,
            investmentAssets: 0,
            insuranceAssets: 0,
            monthlyIncome: 0,
            monthlyConsumption: 0,
            savingsRate: 0,
            note: '',
            updatedAt: '2026-12-31T15:00:00.000Z',
            items: [
              {
                assetId: 'a1',
                name: '活存',
                side: 'asset',
                subCategory: '活存',
                ledgerId: 'default',
                ledgerName: '個人主帳本',
                included: true,
                currency: 'TWD',
                fxRate: 1,
                amount: 100,
                twdValue: 100,
              },
            ],
          },
        ],
      })
    ).rejects.toThrow('0044');

    // Chunked base backup with requiresNetWorthItems: true (no items inline)
    await expect(
      importFullSnapshot(
        db,
        'u1',
        {
          netWorthHistory: [
            {
              yearMonth: '2026-12',
              snapshotDate: '2026-12-31',
              totalAssets: 100,
              totalLiabilities: 0,
              netWorth: 100,
              highLiquidityAssets: 100,
              investmentAssets: 0,
              insuranceAssets: 0,
              monthlyIncome: 0,
              monthlyConsumption: 0,
              savingsRate: 0,
              note: '',
              updatedAt: '2026-12-31T15:00:00.000Z',
            },
          ],
        },
        'merge',
        { requiresNetWorthItems: true }
      )
    ).rejects.toThrow('0044');

    // Verify change_seq and networth_history untouched
    const seq = await db.prepare("SELECT change_seq FROM user_sync_state WHERE user_id = 'u1'").first<{ change_seq: number }>();
    expect(seq!.change_seq).toBe(7);
    const cnt = await db.prepare("SELECT COUNT(*) AS n FROM networth_history WHERE user_id = 'u1'").first<{ n: number }>();
    expect(cnt!.n).toBe(0);

    // Old backup WITHOUT items still imports cleanly
    const oldRes = await importFullSnapshot(db, 'u1', {
      netWorthHistory: [
        {
          yearMonth: '2026-10',
          snapshotDate: '2026-10-31',
          totalAssets: 500,
          totalLiabilities: 0,
          netWorth: 500,
          highLiquidityAssets: 500,
          investmentAssets: 0,
          insuranceAssets: 0,
          monthlyIncome: 0,
          monthlyConsumption: 0,
          savingsRate: 0,
          note: '',
          updatedAt: '2026-10-31T15:00:00.000Z',
        },
      ],
    });
    expect(oldRes.itemsIssueMonths).toEqual([]);

    // Response missing itemsIssueMonths (rolled-back worker) must NOT report full success
    const rollbackCtx = createJsonBackupRestoreContext({
      userId: 'u1',
      rawText: '{}',
      rawData: {
        netWorthHistory: [
          {
            yearMonth: '2026-12',
            items: [{ assetId: 'a1', side: 'asset', twdValue: 100 }],
          },
        ],
      },
      syncNow: async () => ({ ok: true }),
      fetchFn: (async () =>
        new Response(JSON.stringify({ ok: true, recoveredLedgers: 0 }), { status: 200 })) as typeof fetch,
      storage: new MemoryStorage(),
    });
    const rollbackOutcome = await rollbackCtx.run();
    expect(rollbackOutcome.status).toBe('missing_items_support');
  });

  it('HTTP /api/import/json forwards requiresNetWorthItems and returns itemsIssueMonths', async () => {
    const db = createTestD1({ stopBefore: '0044' });
    const app = createApp();
    // Create a user & session directly
    const { createSession, hashSecretPbkdf2 } = await import('../worker/auth');
    const salt = '0123456789abcdef0123456789abcdef';
    const hash = await hashSecretPbkdf2('pw-123456', salt);
    const nowIso = new Date().toISOString();
    await db
      .prepare(
        `INSERT INTO users (id, username, display_name, role, password_hash, password_salt, is_active, created_at, updated_at)
         VALUES ('u1', 'owner', 'Owner', 'admin', ?, ?, 1, ?, ?)`
      )
      .bind(hash, salt, nowIso, nowIso)
      .run();
    const token = await createSession(db, 'u1');

    const res = await app.request(
      '/api/import/json',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: `pf_session=${token}`,
        },
        body: JSON.stringify({
          mode: 'merge',
          requiresNetWorthItems: true,
          data: { netWorthHistory: [] },
        }),
      },
      { DB: db } as never
    );
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error?: string };
    expect(json.error).toContain('0044');
  });

  it('PR154 review #1: preserves recoveredLedgers and issueMonths across partial interruption and reload resume', async () => {
    const db = createTestD1();
    const nowIso = await seedBaseSettings(db, 'u1');
    await db
      .prepare(
        `INSERT INTO ledgers (user_id, id, name, include_in_net_worth, created_at, updated_at, deleted_at)
         VALUES ('u1', 'old-ledger', '已刪舊帳本', 1, ?, ?, ?)`
      )
      .bind(nowIso, nowIso, nowIso)
      .run();

    const fullData = {
      cashflowLogs: [
        {
          id: 'cf-1',
          date: '2026-10-01',
          yearMonth: '2026-10',
          type: '日常花費',
          category: '餐飲',
          itemName: '午餐',
          amount: 100,
          currency: 'TWD',
          fxRate: 1,
          twdAmount: 100,
          source: '手動記帳',
          note: '',
          ledgerId: 'old-ledger',
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      ],
      netWorthHistory: [
        {
          yearMonth: '2026-10',
          snapshotDate: '2026-10-31',
          totalAssets: 1000,
          totalLiabilities: 0,
          netWorth: 1000,
          highLiquidityAssets: 1000,
          investmentAssets: 0,
          insuranceAssets: 0,
          monthlyIncome: 0,
          monthlyConsumption: 0,
          savingsRate: 0,
          note: '',
          updatedAt: nowIso,
          breakdown: { assets: { 活存: 1000 }, liabilities: {} },
          items: [
            { assetId: 'ok-10', name: 'A', side: 'asset', subCategory: '活存', ledgerId: 'default', ledgerName: '個人主帳本', included: true, currency: 'TWD', fxRate: 1, amount: 1000, twdValue: 1000 },
            { assetId: '', name: 'BAD', side: 'asset', subCategory: '活存', ledgerId: 'default', ledgerName: '個人主帳本', included: true, currency: 'TWD', fxRate: 1, amount: 0, twdValue: 0 },
          ],
        },
        {
          yearMonth: '2026-11',
          snapshotDate: '2026-11-30',
          totalAssets: 1000,
          totalLiabilities: 0,
          netWorth: 1000,
          highLiquidityAssets: 1000,
          investmentAssets: 0,
          insuranceAssets: 0,
          monthlyIncome: 0,
          monthlyConsumption: 0,
          savingsRate: 0,
          note: '',
          updatedAt: nowIso,
          breakdown: { assets: { 活存: 1000 }, liabilities: {} },
          items: [
            { assetId: 'ok-11', name: 'B', side: 'asset', subCategory: '活存', ledgerId: 'default', ledgerName: '個人主帳本', included: true, currency: 'TWD', fxRate: 1, amount: 500, twdValue: 500 },
          ],
        },
      ],
    };

    const storage = new MemoryStorage();
    const rawText = JSON.stringify({ data: fullData });
    let callCount = 0;
    const mockFetch: typeof fetch = async (_url, init) => {
      callCount++;
      if (callCount === 3) {
        return new Response(JSON.stringify({ error: 'network lost' }), { status: 503 });
      }
      const parsed = JSON.parse(String(init?.body || '{}')) as {
        mode?: 'merge' | 'replace';
        data?: Record<string, unknown>;
        requiresNetWorthItems?: boolean;
      };
      const summary = await importFullSnapshot(db, 'u1', (parsed.data || {}) as never, parsed.mode || 'merge', {
        requiresNetWorthItems: parsed.requiresNetWorthItems === true,
      });
      return new Response(JSON.stringify({ ok: true, ...summary }), { status: 200 });
    };

    const ctx1 = createJsonBackupRestoreContext({
      userId: 'u1',
      rawText,
      rawData: fullData as unknown as Record<string, unknown>,
      syncNow: async () => ({ ok: true }),
      fetchFn: mockFetch,
      storage,
      singleLimitBytes: 100,
      batchLimitBytes: 450,
    });
    const partial = await ctx1.run();
    expect(partial.status).toBe('partial');
    expect(partial.recoveredLedgers).toBe(1);
    expect(partial.issueMonths).toEqual(['2026-10']);

    const saved = JSON.parse(storage.getItem(BACKUP_ITEMS_RESUME_KEY) || '{}');
    expect(saved.recoveredLedgers).toBe(1);
    expect(saved.issueMonths).toEqual(['2026-10']);
    expect(typeof saved.savedAt).toBe('string');

    // Simulate reload and resume
    const ctx2 = createJsonBackupRestoreContext({
      userId: 'u1',
      rawText,
      rawData: fullData as unknown as Record<string, unknown>,
      syncNow: async () => ({ ok: true }),
      fetchFn: mockFetch,
      storage,
      confirmResume: (info) => {
        expect(info.recoveredLedgers).toBe(1);
        expect(typeof info.savedAt).toBe('string');
        return 'resume';
      },
      singleLimitBytes: 100,
      batchLimitBytes: 450,
    });
    const done = await ctx2.run();
    expect(done.status).toBe('done');
    expect(done.recoveredLedgers).toBe(1);
    expect(done.issueMonths.sort()).toEqual(['2026-10', '2026-11']);
  });

  it('PR154 review #2: tickerless stock with unitPrice 0 uses price=1 to match computeAssetTwdValue', async () => {
    const db = createTestD1();
    const nowIso = await seedBaseSettings(db, 'u1');
    await db
      .prepare(
        `INSERT INTO asset_items (
          user_id, id, ledger_id, update_mode, major_type, sub_category, liquidity,
          item_name, ticker, quantity_or_amount, currency, unit_price, cost_basis, note,
          created_at, updated_at
        ) VALUES ('u1', 'no-ticker-stk', 'default', '手動快照', '資產', '台股', '高流動', '未上市股', '', 1000, 'TWD', 0, 50000, '', ?, ?)`
      )
      .bind(nowIso, nowIso)
      .run();

    await runMonthEndSnapshotD1(db, 'u1', new Date('2026-12-31T15:00:00.000Z'));
    const h = (await exportFullSnapshot(db, 'u1')).netWorthHistory.find((x) => x.yearMonth === '2026-12')!;
    const item = h.items!.find((i) => i.assetId === 'no-ticker-stk')!;
    expect(item.twdValue).toBe(1000);
    expect(item.price).toBe(1);
    expect(item.amount).toBe(1000);
    expect(item.costBasis).toBe(50000);
    expect((item.amount ?? 0) - (item.costBasis ?? 0)).toBe(-49000);
    expect(checkNetWorthItems(h)).toBe('ok');
  });

  it('PR154 review #3 & #4: skips newer server snapshots on resume, and cancel sends zero requests', async () => {
    const db = createTestD1();
    const nowIso = await seedBaseSettings(db, 'u1');
    const storage = new MemoryStorage();
    const fullData = {
      netWorthHistory: [
        {
          yearMonth: '2026-11',
          snapshotDate: '2026-11-30',
          totalAssets: 1000,
          totalLiabilities: 0,
          netWorth: 1000,
          highLiquidityAssets: 1000,
          investmentAssets: 0,
          insuranceAssets: 0,
          monthlyIncome: 0,
          monthlyConsumption: 0,
          savingsRate: 0,
          note: '',
          updatedAt: nowIso,
          breakdown: { assets: { 活存: 1000 }, liabilities: {} },
          items: [
            { assetId: 'a11', name: 'A11', side: 'asset', subCategory: '活存', ledgerId: 'default', ledgerName: '個人主帳本', included: true, currency: 'TWD', fxRate: 1, amount: 1000, twdValue: 1000 },
          ],
        },
        {
          yearMonth: '2026-12',
          snapshotDate: '2026-12-24',
          totalAssets: 2000,
          totalLiabilities: 0,
          netWorth: 2000,
          highLiquidityAssets: 2000,
          investmentAssets: 0,
          insuranceAssets: 0,
          monthlyIncome: 0,
          monthlyConsumption: 0,
          savingsRate: 0,
          note: '舊備份快照',
          updatedAt: nowIso,
          breakdown: { assets: { 活存: 2000 }, liabilities: {} },
          items: [
            { assetId: 'a12-old', name: '舊項目', side: 'asset', subCategory: '活存', ledgerId: 'default', ledgerName: '個人主帳本', included: true, currency: 'TWD', fxRate: 1, amount: 2000, twdValue: 2000 },
          ],
        },
      ],
    };
    const rawText = JSON.stringify({ data: fullData });

    // Interrupt immediately after base backup (call 2 fails)
    let call = 0;
    const mockFetch1: typeof fetch = async (_url, init) => {
      call++;
      if (call === 2) return new Response(JSON.stringify({ error: 'offline' }), { status: 503 });
      const parsed = JSON.parse(String(init?.body || '{}')) as {
        mode?: 'merge' | 'replace';
        data?: Record<string, unknown>;
        requiresNetWorthItems?: boolean;
      };
      const summary = await importFullSnapshot(db, 'u1', (parsed.data || {}) as never, parsed.mode || 'merge', {
        requiresNetWorthItems: parsed.requiresNetWorthItems === true,
      });
      return new Response(JSON.stringify({ ok: true, ...summary }), { status: 200 });
    };
    const ctx1 = createJsonBackupRestoreContext({
      userId: 'u1',
      rawText,
      rawData: fullData as unknown as Record<string, unknown>,
      syncNow: async () => ({ ok: true }),
      fetchFn: mockFetch1,
      storage,
      singleLimitBytes: 100,
      batchLimitBytes: 450,
    });
    expect((await ctx1.run()).status).toBe('partial');

    // #4: Cancel sends zero requests and keeps resume state
    let cancelCalls = 0;
    const ctxCancel = createJsonBackupRestoreContext({
      userId: 'u1',
      rawText,
      rawData: fullData as unknown as Record<string, unknown>,
      syncNow: async () => ({ ok: true }),
      fetchFn: (async () => {
        cancelCalls++;
        return new Response('{}', { status: 200 });
      }) as typeof fetch,
      storage,
      confirmResume: () => 'cancel',
      singleLimitBytes: 100,
      batchLimitBytes: 450,
    });
    const cancelled = await ctxCancel.run();
    expect(cancelled.status).toBe('cancelled');
    expect(cancelCalls).toBe(0);
    expect(storage.getItem(BACKUP_ITEMS_RESUME_KEY)).not.toBeNull();

    // #3 (re-review): if syncNow returns { ok: false } (without throwing), resume MUST abort and send zero requests
    let blockedResumeCalls = 0;
    const ctxSyncFalse = createJsonBackupRestoreContext({
      userId: 'u1',
      rawText,
      rawData: fullData as unknown as Record<string, unknown>,
      syncNow: async () => ({ ok: false, error: '另一個分頁正在同步' }),
      getCurrentHistory: () => [
        { yearMonth: '2026-11', snapshotDate: '2026-11-30' },
        { yearMonth: '2026-12', snapshotDate: '2026-12-24' }, // stale local date
      ],
      fetchFn: (async () => {
        blockedResumeCalls++;
        return new Response('{}', { status: 200 });
      }) as typeof fetch,
      storage,
      confirmResume: () => 'resume',
      singleLimitBytes: 100,
      batchLimitBytes: 450,
    });
    const blockedRes = await ctxSyncFalse.run();
    expect(blockedRes.status).toBe('partial');
    if (blockedRes.status === 'partial') {
      expect(blockedRes.error).toBe('另一個分頁正在同步');
    }
    expect(blockedResumeCalls).toBe(0);
    expect(storage.getItem(BACKUP_ITEMS_RESUME_KEY)).not.toBeNull();

    // #3: On 12/31 a newer formal snapshot was written to server for 2026-12
    await db
      .prepare(
        `INSERT OR REPLACE INTO networth_history
          (user_id, year_month, snapshot_date, total_assets, total_liabilities, net_worth, high_liquidity_assets, investment_assets, insurance_assets, monthly_income, monthly_consumption, savings_rate, note, updated_at, breakdown_json, items_json, change_seq)
         VALUES ('u1', '2026-12', '2026-12-31', 9999, 0, 9999, 9999, 0, 0, 0, 0, 0, '正式月底快照', ?, '{}', '[{"assetId":"a12-new","name":"新項目","side":"asset","subCategory":"活存","ledgerId":"default","ledgerName":"個人主帳本","included":true,"currency":"TWD","fxRate":1,"amount":9999,"twdValue":9999}]', 99)`
      )
      .bind('2026-12-31T15:00:00.000Z')
      .run();

    const ctxResume = createJsonBackupRestoreContext({
      userId: 'u1',
      rawText,
      rawData: fullData as unknown as Record<string, unknown>,
      syncNow: async () => ({ ok: true }),
      getCurrentHistory: () => [
        { yearMonth: '2026-11', snapshotDate: '2026-11-30' },
        { yearMonth: '2026-12', snapshotDate: '2026-12-31' },
      ],
      fetchFn: async (_url, init) => {
        const parsed = JSON.parse(String(init?.body || '{}')) as {
          mode?: 'merge' | 'replace';
          data?: Record<string, unknown>;
          requiresNetWorthItems?: boolean;
        };
        const summary = await importFullSnapshot(db, 'u1', (parsed.data || {}) as never, parsed.mode || 'merge', {
          requiresNetWorthItems: parsed.requiresNetWorthItems === true,
        });
        return new Response(JSON.stringify({ ok: true, ...summary }), { status: 200 });
      },
      storage,
      confirmResume: () => 'resume',
      singleLimitBytes: 100,
      batchLimitBytes: 450,
    });
    const resumed = await ctxResume.run();
    expect(resumed.status).toBe('done');
    expect(resumed.skippedNewerMonths).toEqual(['2026-12']);

    const exp = await exportFullSnapshot(db, 'u1');
    const nov = exp.netWorthHistory.find((h) => h.yearMonth === '2026-11')!;
    const dec = exp.netWorthHistory.find((h) => h.yearMonth === '2026-12')!;
    expect(nov.items![0].assetId).toBe('a11');
    expect(dec.snapshotDate).toBe('2026-12-31');
    expect(dec.totalAssets).toBe(9999);
    expect(dec.items![0].assetId).toBe('a12-new');
  });
});
