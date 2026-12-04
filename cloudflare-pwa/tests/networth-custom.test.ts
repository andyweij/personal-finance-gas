import { describe, expect, it } from 'vitest';
import { computeNetWorthTrendSeries } from '../shared/analytics';
import {
  DEFAULT_NET_WORTH_CUSTOM_SELECTION,
  computeCustomNetWorth,
  describeNetWorthCustomSelection,
  listNetWorthCustomCategories,
  normalizeNetWorthCustomSelection,
  parseNetWorthBreakdown,
} from '../shared/netWorthCustom';
import type { NetWorthHistory } from '../shared/types';
import { runMonthEndSnapshotD1 } from '../worker/automation';
import { exportFullSnapshot, importFullSnapshot } from '../worker/sync';
import { createTestD1 } from './helpers/mockD1';

function makeHistory(ym: string, partial: Partial<NetWorthHistory> = {}): NetWorthHistory {
  return {
    yearMonth: ym,
    snapshotDate: `${ym}-28`,
    totalAssets: 1_000_000,
    totalLiabilities: 200_000,
    netWorth: 800_000,
    highLiquidityAssets: 600_000,
    investmentAssets: 500_000,
    insuranceAssets: 100_000,
    monthlyIncome: 0,
    monthlyConsumption: 0,
    savingsRate: 0,
    note: '',
    updatedAt: `${ym}-28T15:00:00.000Z`,
    ...partial,
  };
}

const sel = (excludedAssets: string[], excludedLiabilities: string[] = []) => ({ excludedAssets, excludedLiabilities });

describe('v2.11.0 自訂淨資產統計', () => {
  it('uses the per-category breakdown when the snapshot has one', () => {
    const h = makeHistory('2026-12', {
      breakdown: {
        assets: { 活存: 300_000, 台股: 400_000, '美股/ETF': 100_000, 中信基金: 50_000, '保單(保價金)': 150_000 },
        liabilities: { 房貸餘額: 180_000, 信用卡: 20_000 },
      },
    });
    expect(computeCustomNetWorth(h, sel([]))).toBe(1_000_000 - 200_000);
    expect(computeCustomNetWorth(h, sel(['台股', '美股/ETF']))).toBe(500_000 - 200_000);
    expect(computeCustomNetWorth(h, DEFAULT_NET_WORTH_CUSTOM_SELECTION)).toBe(450_000 - 200_000);
    expect(computeCustomNetWorth(h, sel(['台股'], ['房貸餘額']))).toBe(600_000 - 20_000);
  });

  it('falls back to the stored totals for older snapshots, and returns null when it cannot', () => {
    const h = makeHistory('2026-01');
    // 投資類整組不計入、負債全扣
    expect(computeCustomNetWorth(h, DEFAULT_NET_WORTH_CUSTOM_SELECTION)).toBe(1_000_000 - 500_000 - 200_000);
    // 加上不計保單
    expect(
      computeCustomNetWorth(h, sel(['台股', '美股/ETF', '中信基金', '結構性商品', '保單(保價金)']))
    ).toBe(1_000_000 - 500_000 - 100_000 - 200_000);
    // 負債全部不扣
    expect(computeCustomNetWorth(h, sel([], ['房貸餘額', '車貸餘額', '信用卡', '其他負債']))).toBe(1_000_000);
    // 只扣股票：舊快照的投資合計含基金，算不出來
    expect(computeCustomNetWorth(h, sel(['台股', '美股/ETF']))).toBeNull();
    // 只不扣房貸：舊快照沒有負債明細
    expect(computeCustomNetWorth(h, sel([], ['房貸餘額']))).toBeNull();
    // 不計活存：舊快照沒有活存合計
    expect(computeCustomNetWorth(h, sel(['活存']))).toBeNull();
  });

  it('adds the custom line to the trend series, skipping months that cannot be computed', () => {
    const history = [
      makeHistory('2026-10'),
      makeHistory('2026-11', { totalAssets: 1_100_000, netWorth: 900_000, investmentAssets: 600_000 }),
      makeHistory('2026-12', {
        totalAssets: 1_200_000,
        netWorth: 1_000_000,
        investmentAssets: 650_000,
        breakdown: {
          assets: { 活存: 450_000, 台股: 600_000, 中信基金: 50_000, '保單(保價金)': 100_000 },
          liabilities: { 房貸餘額: 200_000 },
        },
      }),
    ];
    const def = computeNetWorthTrendSeries(history, 'all', DEFAULT_NET_WORTH_CUSTOM_SELECTION);
    expect(def.points.map((p) => p.customNetWorth)).toEqual([300_000, 300_000, 350_000]);
    expect(def.customDeltaAmount).toBe(50_000);
    expect(def.customDeltaPct).toBe(16.7);
    expect(def.customPointCount).toBe(3);

    const stocksOnly = computeNetWorthTrendSeries(history, 'all', sel(['台股', '美股/ETF']));
    expect(stocksOnly.points.map((p) => p.customNetWorth)).toEqual([null, null, 400_000]);
    expect(stocksOnly.customDeltaAmount).toBeNull();
    expect(stocksOnly.customPointCount).toBe(1);

    const none = computeNetWorthTrendSeries(history, 'all');
    expect(none.points.every((p) => p.customNetWorth === null)).toBe(true);
    // the regular series is unchanged
    expect(none.deltaAmount).toBe(200_000);
  });

  it('normalizes selections, parses breakdowns and labels presets', () => {
    expect(normalizeNetWorthCustomSelection(null)).toEqual(DEFAULT_NET_WORTH_CUSTOM_SELECTION);
    expect(normalizeNetWorthCustomSelection({ excludedAssets: ['台股', '台股', 3, ''], excludedLiabilities: 'x' })).toEqual(
      sel(['台股'])
    );
    expect(parseNetWorthBreakdown('{}')).toBeNull();
    expect(parseNetWorthBreakdown('not json')).toBeNull();
    expect(parseNetWorthBreakdown('{"assets":{"台股":"12.6","x":"abc"},"liabilities":{}}')).toEqual({
      assets: { 台股: 13 },
      liabilities: {},
    });
    expect(describeNetWorthCustomSelection(DEFAULT_NET_WORTH_CUSTOM_SELECTION)).toBe('不含投資');
    expect(describeNetWorthCustomSelection(sel(['美股/ETF', '台股']))).toBe('不含股票');
    expect(describeNetWorthCustomSelection(sel(['活存']))).toBe('自訂淨資產');
    const cats = listNetWorthCustomCategories([
      makeHistory('2026-12', { breakdown: { assets: { 加密貨幣: 1 }, liabilities: { 學貸: 1 } } }),
    ]);
    expect(cats.assets).toContain('加密貨幣');
    expect(cats.assets).not.toContain('房貸餘額');
    expect(cats.liabilities).toEqual(['房貸餘額', '車貸餘額', '信用卡', '其他負債', '學貸']);
  });

  async function seedAssets(db: D1Database) {
    const nowIso = '2026-11-30T15:00:00.000Z';
    await db
      .prepare(
        `INSERT INTO app_settings (user_id, monthly_daily_budget, emergency_target_months, usd_twd_rate, updated_at)
         VALUES ('owner', 45000, 6, 32.0, ?)`
      )
      .bind(nowIso)
      .run();
    await db
      .prepare(
        `INSERT INTO asset_items (user_id, id, update_mode, major_type, sub_category, liquidity, item_name, ticker, quantity_or_amount, currency, unit_price, note, created_at, updated_at)
         VALUES
           ('owner', 'a1', '自動更新', '資產', '台股', '高流動', '0050', 'TPE:0050', 1000, 'TWD', 200, '', ?, ?),
           ('owner', 'a2', '手動快照', '資產', '定存/現金', '高流動', '定存', '', 100000, 'TWD', 1, '', ?, ?),
           ('owner', 'l1', '手動快照', '負債', '房貸餘額', '負債', '房貸', '', 50000, 'TWD', 1, '', ?, ?)`
      )
      .bind(nowIso, nowIso, nowIso, nowIso, nowIso, nowIso)
      .run();
  }

  it('month-end snapshot stores the breakdown, and it survives export → import', async () => {
    const db = createTestD1();
    await seedAssets(db);
    await runMonthEndSnapshotD1(db, 'owner', new Date('2026-11-30T15:00:00.000Z'));
    const exported = await exportFullSnapshot(db, 'owner');
    const h = exported.netWorthHistory.find((x) => x.yearMonth === '2026-11')!;
    expect(h.breakdown).toEqual({ assets: { 台股: 200_000, '定存/現金': 100_000 }, liabilities: { 房貸餘額: 50_000 } });
    expect(computeCustomNetWorth(h, sel(['台股']))).toBe(50_000);

    const db2 = createTestD1();
    await importFullSnapshot(db2, 'owner', exported);
    const again = await exportFullSnapshot(db2, 'owner');
    expect(again.netWorthHistory.find((x) => x.yearMonth === '2026-11')!.breakdown).toEqual(h.breakdown);
  });

  it('still writes the snapshot totals on a database without migration 0031', async () => {
    const db = createTestD1({ stopBefore: '0031' });
    await seedAssets(db);
    const snap = await runMonthEndSnapshotD1(db, 'owner', new Date('2026-11-30T15:00:00.000Z'));
    expect(snap.netWorth).toBe(250_000);
    const exported = await exportFullSnapshot(db, 'owner');
    const h = exported.netWorthHistory.find((x) => x.yearMonth === '2026-11')!;
    expect(h.netWorth).toBe(250_000);
    expect(h.breakdown).toBeNull();
  });
});
