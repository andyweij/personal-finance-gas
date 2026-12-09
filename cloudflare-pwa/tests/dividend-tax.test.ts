/**
 * v2.56.0 (Pkg E §4.5): 股利二代健保補充保費、綜所稅試算與 0040 同步遷移測試。
 */
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { CASHFLOW_TYPES, DEFAULT_LEDGER_ID, STOCK_TX_TYPES } from '../shared/constants';
import {
  computeDividendTaxReport,
  isEmptyTaxProfile,
  normalizeTaxProfile,
  resolveInitialTaxIncomeYear,
  shouldShowTaxSeasonBanner,
  validateTaxProfileInput,
} from '../shared/dividendTax';
import type { AssetItem, CashFlowLog, Ledger, StockTransaction, TaxProfile } from '../shared/types';
import { LocalFinanceDB } from '../web/src/db/localDb';
import { SyncEngine } from '../web/src/sync/syncEngine';
import { exportFullSnapshot, importFullSnapshot, processSyncRequest } from '../worker/sync';
import { createTestD1 } from './helpers/mockD1';

const FX = { usdTwdRate: 32, fxRates: { USD: 32 } };
const DEFAULT_LEDGER: Ledger = {
  id: DEFAULT_LEDGER_ID,
  name: '個人主帳本',
  includeInNetWorth: true,
  note: '',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

function mkAsset(overrides: Partial<AssetItem> & { id: string }): AssetItem {
  return {
    updateMode: '自動更新',
    majorType: '資產',
    subCategory: '台股',
    liquidity: '中流動',
    itemName: '台積電',
    ticker: '2330',
    quantityOrAmount: 1000,
    currency: 'TWD',
    unitPrice: 1000,
    note: '',
    ledgerId: DEFAULT_LEDGER_ID,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function mkDivTx(overrides: Partial<StockTransaction> & { id: string; assetId: string }): StockTransaction {
  return {
    date: '2026-06-15',
    txType: STOCK_TX_TYPES.CASH_DIVIDEND,
    shares: 0,
    totalAmount: 10_000,
    fee: 0,
    note: '',
    createdAt: '2026-06-15T00:00:00Z',
    updatedAt: '2026-06-15T00:00:00Z',
    ...overrides,
  };
}

function mkDivLog(overrides: Partial<CashFlowLog> & { id: string }): CashFlowLog {
  return {
    date: '2026-07-01',
    yearMonth: '2026-07',
    type: CASHFLOW_TYPES.OTHER_INCOME,
    category: '股息/配息',
    itemName: '配息入帳',
    amount: 5000,
    currency: 'TWD',
    fxRate: 1,
    twdAmount: 5000,
    source: '手動輸入',
    note: '',
    ledgerId: DEFAULT_LEDGER_ID,
    createdAt: '2026-07-01T00:00:00Z',
    updatedAt: '2026-07-01T00:00:00Z',
    ...overrides,
  };
}

describe('股利二代健保補充保費計算與門檻邊界（Pkg E §4.2）', () => {
  it('單次給付 19,999 元免扣、20,000 元扣 422 元、超過 1,000 萬上限以 1,000 萬計費', () => {
    const a = mkAsset({ id: 'a-tsmc', itemName: '台積電', ticker: '2330' });
    const report = computeDividendTaxReport({
      assets: [a],
      stockTransactions: [
        // 19,999 元（低於門檻，fee = 10 視為匯費）
        mkDivTx({ id: 'tx-below', assetId: a.id, date: '2026-03-10', totalAmount: 19_989, fee: 10 }),
        // 剛好 20,000 元（淨額 19,578 + fee 422 = 毛額 20,000，預估補充保費 = 422）
        mkDivTx({ id: 'tx-at', assetId: a.id, date: '2026-06-10', totalAmount: 19_578, fee: 422 }),
        // 超過 1,000 萬上限（毛額 12,000,000，上限 10,000,000 × 2.11% = 211,000）
        mkDivTx({ id: 'tx-cap', assetId: a.id, date: '2026-09-10', totalAmount: 11_789_000, fee: 211_000 }),
      ],
      cashflowLogs: [],
      ledgers: [DEFAULT_LEDGER],
      fxSource: FX,
      incomeYear: 2026,
      referenceDateYmd: '2026-12-31',
    });

    const byId = new Map(report.domestic.items.map((i) => [i.id, i]));
    expect(byId.get('tx-below')).toMatchObject({
      grossTwd: 19_999,
      estimatedNhiTwd: 0,
      deductedNhiStatus: 'below_threshold',
    });
    expect(byId.get('tx-at')).toMatchObject({
      grossTwd: 20_000,
      estimatedNhiTwd: 422,
      deductedNhiTwd: 422,
      deductedNhiStatus: 'matched',
    });
    expect(byId.get('tx-cap')).toMatchObject({
      grossTwd: 12_000_000,
      estimatedNhiTwd: 211_000,
      deductedNhiTwd: 211_000,
      deductedNhiStatus: 'matched',
    });
    expect(report.domestic.totalEstimatedNhiTwd).toBe(211_422);
    expect(report.domestic.totalConfirmedNhiTwd).toBe(211_422);
    expect(report.domestic.feeCheckCount).toBe(0);
  });

  it('nhiExempt = true 時預估補充保費一律為 0', () => {
    const a = mkAsset({ id: 'a-1' });
    const report = computeDividendTaxReport({
      assets: [a],
      stockTransactions: [mkDivTx({ id: 'tx-1', assetId: a.id, totalAmount: 50_000, fee: 10 })],
      cashflowLogs: [],
      ledgers: [DEFAULT_LEDGER],
      fxSource: FX,
      incomeYear: 2026,
      referenceDateYmd: '2026-12-31',
      taxProfile: { nhiExempt: true },
    });

    expect(report.nhiExempt).toBe(true);
    expect(report.domestic.totalEstimatedNhiTwd).toBe(0);
    expect(report.domestic.items[0].deductedNhiStatus).toBe('exempt');
    expect(report.domestic.feeCheckCount).toBe(0);
  });

  it('fee 與預估補充保費相差 ±1 元內視為已扣，否則標示已扣金額待確認', () => {
    const a = mkAsset({ id: 'a-1' });
    const report = computeDividendTaxReport({
      assets: [a],
      stockTransactions: [
        // 毛額 20,000，預估 422；紀錄 fee = 423（差 +1）→ matched
        mkDivTx({ id: 'tx-plus1', assetId: a.id, date: '2026-04-01', totalAmount: 19_577, fee: 423 }),
        // 毛額 20,000，預估 422；紀錄 fee = 432（混入 10 元匯費，差 10）→ needs_check
        mkDivTx({ id: 'tx-mixed', assetId: a.id, date: '2026-05-01', totalAmount: 19_568, fee: 432 }),
        // 毛額 30,000，預估 633；紀錄 fee = 0 → needs_check
        mkDivTx({ id: 'tx-zero', assetId: a.id, date: '2026-06-01', totalAmount: 30_000, fee: 0 }),
      ],
      cashflowLogs: [],
      ledgers: [DEFAULT_LEDGER],
      fxSource: FX,
      incomeYear: 2026,
      referenceDateYmd: '2026-12-31',
    });

    const byId = new Map(report.domestic.items.map((i) => [i.id, i]));
    expect(byId.get('tx-plus1')?.deductedNhiStatus).toBe('matched');
    expect(byId.get('tx-mixed')?.deductedNhiStatus).toBe('needs_check');
    expect(byId.get('tx-mixed')?.deductedNhiTwd).toBeNull();
    expect(byId.get('tx-mixed')?.feeTwd).toBe(432);
    expect(byId.get('tx-mixed')?.estimatedNhiTwd).toBe(422);
    expect(byId.get('tx-zero')?.deductedNhiStatus).toBe('needs_check');
    expect(report.domestic.feeCheckCount).toBe(2);
    expect(report.domestic.totalConfirmedNhiTwd).toBe(423);
  });
});

describe('資料去重、所得來源分流、跨幣別與未來給付日排除（Pkg E §4.2–§4.3）', () => {
  it('排除已被 stock_tx.linkedCashflowId 連結的流水帳，避免重複計算', () => {
    const a = mkAsset({ id: 'a-1', itemName: '元大台灣50', ticker: '0050', stockCategory: 'ETF' });
    const report = computeDividendTaxReport({
      assets: [a],
      stockTransactions: [
        mkDivTx({ id: 'tx-1', assetId: a.id, date: '2026-07-15', totalAmount: 12_000, fee: 0, linkedCashflowId: 'cf-linked' }),
      ],
      cashflowLogs: [
        mkDivLog({ id: 'cf-linked', date: '2026-07-15', itemName: '0050 台股配息', twdAmount: 12_000, amount: 12_000 }),
        mkDivLog({ id: 'cf-unlinked-dom', date: '2026-08-01', itemName: '2330 台股股利', twdAmount: 4_000, amount: 4_000 }),
      ],
      ledgers: [DEFAULT_LEDGER],
      fxSource: FX,
      incomeYear: 2026,
      referenceDateYmd: '2026-12-31',
    });

    expect(report.domestic.totalCount).toBe(2);
    expect(report.domestic.totalGrossTwd).toBe(16_000);
    expect(report.domestic.netOnlyCount).toBe(1);
    expect(report.hasDomesticEtf).toBe(true);
  });

  it('所得來源判定：台股/美股跨幣別不誤判、給付明細優先、矛盾/無法辨識/未註明來源流水帳歸待確認、未來給付日排除', () => {
    const twUsd = mkAsset({ id: 'a-tw-usd', subCategory: '台股', itemName: '台股美元計價標', ticker: '2330', currency: 'USD' });
    const usTwd = mkAsset({ id: 'a-us-twd', subCategory: '美股/ETF', itemName: 'VTI', ticker: 'VTI', currency: 'TWD' });
    const twBondNoteOverride = mkAsset({ id: 'a-tw-bond', subCategory: '台股', itemName: '美債ETF', ticker: '00679B', stockCategory: 'ETF' });
    const kyAsset = mkAsset({ id: 'a-ky', subCategory: '台股', itemName: '世芯-KY', ticker: '3661' });
    const contradictAsset = mkAsset({ id: 'a-bad', subCategory: '台股', itemName: '錯分類美股', ticker: 'AAPL' });
    const unknownAsset = mkAsset({ id: 'a-other', subCategory: '其他資產', itemName: '神秘商品', ticker: '' });

    const report = computeDividendTaxReport({
      assets: [twUsd, usTwd, twBondNoteOverride, kyAsset, contradictAsset, unknownAsset],
      stockTransactions: [
        // 台股但用 USD 計價 → 仍屬國內股利（幣別僅供換算：100 USD × 32 = 3,200 TWD）
        mkDivTx({ id: 'tx-tw-usd', assetId: twUsd.id, date: '2026-03-01', totalAmount: 100, fee: 0 }),
        // 美股但用 TWD 計價 → 仍屬海外所得（fee 3,000 視為美國預扣）
        mkDivTx({ id: 'tx-us-twd', assetId: usTwd.id, date: '2026-04-01', totalAmount: 7_000, fee: 3_000 }),
        // 台股資產但給付明細註明「海外所得」→ 明細優先，歸海外所得
        mkDivTx({ id: 'tx-override', assetId: twBondNoteOverride.id, date: '2026-05-01', totalAmount: 5_000, fee: 0, note: '海外所得（免二代健保）' }),
        // KY 股未註明來源 → 來源待確認
        mkDivTx({ id: 'tx-ky', assetId: kyAsset.id, date: '2026-05-10', totalAmount: 8_000, fee: 0 }),
        // subCategory=台股 但 ticker=AAPL → 矛盾，來源待確認
        mkDivTx({ id: 'tx-contradict', assetId: contradictAsset.id, date: '2026-05-15', totalAmount: 6_000, fee: 0 }),
        // 資產無法辨識 → 來源待確認
        mkDivTx({ id: 'tx-unknown', assetId: unknownAsset.id, date: '2026-05-20', totalAmount: 2_000, fee: 0 }),
        // 備註同時出現國內與海外標記 → 矛盾，來源待確認
        mkDivTx({ id: 'tx-both', assetId: twUsd.id, date: '2026-05-25', totalAmount: 10, fee: 0, note: '國內股利 海外所得' }),
        // 未來給付日（referenceDateYmd 為 2026-08-01）→ 排除！
        mkDivTx({ id: 'tx-future', assetId: twUsd.id, date: '2026-09-01', totalAmount: 500, fee: 0 }),
      ],
      cashflowLogs: [
        // 未連動、未註明來源的流水帳 → 來源待確認
        mkDivLog({ id: 'cf-ambig', date: '2026-06-01', itemName: '現金股利', twdAmount: 1_500, amount: 1_500 }),
      ],
      ledgers: [DEFAULT_LEDGER],
      fxSource: FX,
      incomeYear: 2026,
      referenceDateYmd: '2026-08-01',
    });

    expect(report.excludedFutureCount).toBe(1);
    expect(report.hasEstimatedFx).toBe(true);

    // 國內只有 tx-tw-usd（3,200 TWD）
    expect(report.domestic.items.map((i) => i.id)).toEqual(['tx-tw-usd']);
    expect(report.domestic.totalGrossTwd).toBe(3_200);

    // 海外有 tx-us-twd (gross 10,000, withholding 3,000) 與 tx-override (net 5,000, unknown withholding)
    expect(report.overseas.items.map((i) => i.id).sort()).toEqual(['tx-override', 'tx-us-twd']);
    expect(report.overseas.totalGrossTwd).toBe(15_000);
    expect(report.overseas.totalWithholdingTwd).toBe(3_000);
    expect(report.overseas.unknownWithholdingCount).toBe(1);

    // 待確認有 5 筆（ky, contradict, unknown, both, cf-ambig），全部不計入國內或海外合計
    expect(report.unconfirmed.totalCount).toBe(5);
    expect(report.overall.totalCount).toBe(1 + 2 + 5);
  });

  it('海外所得接近（>=80 萬）與超過（>=100 萬）最低稅負制門檻提示', () => {
    const us = mkAsset({ id: 'a-us', subCategory: '美股/ETF', itemName: 'VOO', ticker: 'VOO', currency: 'TWD' });

    const approaching = computeDividendTaxReport({
      assets: [us],
      stockTransactions: [mkDivTx({ id: 'tx-1', assetId: us.id, totalAmount: 850_000, fee: 0 })],
      cashflowLogs: [],
      ledgers: [DEFAULT_LEDGER],
      fxSource: FX,
      incomeYear: 2026,
      referenceDateYmd: '2026-12-31',
    });
    expect(approaching.overseas.amtAlert).toBe('approaching');

    const exceeded = computeDividendTaxReport({
      assets: [us],
      stockTransactions: [mkDivTx({ id: 'tx-2', assetId: us.id, totalAmount: 1_050_000, fee: 0 })],
      cashflowLogs: [],
      ledgers: [DEFAULT_LEDGER],
      fxSource: FX,
      incomeYear: 2026,
      referenceDateYmd: '2026-12-31',
    });
    expect(exceeded.overseas.amtAlert).toBe('exceeded');
  });
});

describe('綜所稅合併計稅 vs 分開計稅手算對照（Pkg E §4.3）', () => {
  const tw = mkAsset({ id: 'a-tw', subCategory: '台股', itemName: '中華電', ticker: '2412' });

  it('未填所得淨額時 incomeTax 為 null', () => {
    const report = computeDividendTaxReport({
      assets: [tw],
      stockTransactions: [mkDivTx({ id: 'tx-1', assetId: tw.id, totalAmount: 100_000, fee: 0 })],
      cashflowLogs: [],
      ledgers: [DEFAULT_LEDGER],
      fxSource: FX,
      incomeYear: 2026,
      referenceDateYmd: '2026-12-31',
    });
    expect(report.incomeTax).toBeNull();
  });

  it('低所得情境：合併計稅可退稅（負數）且大幅勝過分開計稅', () => {
    // 2026（115年度）：淨額 100,000 + 股利 200,000 = 300,000 → 5% 級距，累進稅 15,000
    // 抵減稅額 = 200,000 × 8.5% = 17,000 → 合併應納 = 15,000 - 17,000 = -2,000（可退稅 2,000）
    // 分開計稅 = 100,000 × 5% + 200,000 × 28% = 5,000 + 56,000 = 61,000
    const report = computeDividendTaxReport({
      assets: [tw],
      stockTransactions: [mkDivTx({ id: 'tx-1', assetId: tw.id, totalAmount: 200_000, fee: 0 })],
      cashflowLogs: [],
      ledgers: [DEFAULT_LEDGER],
      fxSource: FX,
      incomeYear: 2026,
      referenceDateYmd: '2026-12-31',
      taxProfile: { netIncomeExDividendTwd: 100_000 },
    });

    expect(report.incomeTax).not.toBeNull();
    expect(report.incomeTax!.combined).toMatchObject({
      taxableIncomeTwd: 300_000,
      progressiveTaxTwd: 15_000,
      dividendCreditTwd: 17_000,
      creditCapped: false,
      taxPayableTwd: -2_000,
      isRefund: true,
    });
    expect(report.incomeTax!.separate).toMatchObject({
      baseTaxTwd: 5_000,
      dividendTaxTwd: 56_000,
      taxPayableTwd: 61_000,
    });
    expect(report.incomeTax!.recommended).toBe('combined');
    expect(report.incomeTax!.savingsTwd).toBe(63_000);
  });

  it('高股利觸及 80,000 可抵減上限，且高所得（40% 級距）分開計稅 28% 較划算', () => {
    // 2026（115年度）：不含股利淨額 5,500,000（40% 級距），股利 1,200,000
    // 原所得稅 = 5,500,000 × 40% - 949,100 = 1,250,900
    // 合併淨額 = 6,700,000 → 累進稅 = 6,700,000 × 40% - 949,100 = 1,730,900
    // 原始抵減 = 1,200,000 × 8.5% = 102,000 → 鎖上限 80,000
    // 合併應納 = 1,730,900 - 80,000 = 1,650,900
    // 分開應納 = 1,250,900 + 1,200,000 × 28% (336,000) = 1,586,900
    const report = computeDividendTaxReport({
      assets: [tw],
      stockTransactions: [mkDivTx({ id: 'tx-1', assetId: tw.id, totalAmount: 1_200_000, fee: 0 })],
      cashflowLogs: [],
      ledgers: [DEFAULT_LEDGER],
      fxSource: FX,
      incomeYear: 2026,
      referenceDateYmd: '2026-12-31',
      taxProfile: { netIncomeExDividendTwd: 5_500_000 },
    });

    expect(report.incomeTax!.combined).toMatchObject({
      progressiveTaxTwd: 1_730_900,
      rawDividendCreditTwd: 102_000,
      dividendCreditTwd: 80_000,
      creditCapped: true,
      taxPayableTwd: 1_650_900,
      isRefund: false,
    });
    expect(report.incomeTax!.separate).toMatchObject({
      baseTaxTwd: 1_250_900,
      dividendTaxTwd: 336_000,
      taxPayableTwd: 1_586_900,
    });
    expect(report.incomeTax!.recommended).toBe('separate');
    expect(report.incomeTax!.savingsTwd).toBe(64_000);
  });

  it('缺少年度設定時退回最近已核對年度並標示 isFallbackRules = true', () => {
    const report = computeDividendTaxReport({
      assets: [tw],
      stockTransactions: [],
      cashflowLogs: [],
      ledgers: [DEFAULT_LEDGER],
      fxSource: FX,
      incomeYear: 2031,
      referenceDateYmd: '2031-12-31',
    });
    expect(report.isFallbackRules).toBe(true);
    expect(report.rules.incomeYear).toBe(2027);
  });
});

describe('TaxProfile 驗證與報稅季提示判斷', () => {
  it('normalizeTaxProfile 容錯處理壞資料、validateTaxProfileInput 嚴格檢查', () => {
    expect(normalizeTaxProfile('not-json')).toEqual({});
    expect(normalizeTaxProfile({ incomeYear: 1990, netIncomeExDividendTwd: -5, nhiExempt: 'yes' })).toEqual({});
    expect(isEmptyTaxProfile({})).toBe(true);
    expect(isEmptyTaxProfile({ nhiExempt: true })).toBe(false);

    expect(() => validateTaxProfileInput({ netIncomeExDividendTwd: -1 })).toThrow();
    expect(() => validateTaxProfileInput({ incomeYear: 1999 })).toThrow();
    expect(() => validateTaxProfileInput({ householdNote: 'a'.repeat(101) })).toThrow();
    expect(
      validateTaxProfileInput({
        incomeYear: 2026,
        netIncomeExDividendTwd: 850_000.4,
        householdNote: ' 與配偶合併申報 ',
        nhiExempt: true,
        includeLedgerIds: ['default', 'default'],
      })
    ).toEqual({
      incomeYear: 2026,
      netIncomeExDividendTwd: 850_000,
      householdNote: '與配偶合併申報',
      nhiExempt: true,
      includeLedgerIds: ['default'],
    });
  });

  it('每年 4–5 月顯示報稅季提示（對應上一所得年度），關閉後該年度不再顯示', () => {
    expect(shouldShowTaxSeasonBanner('2026-03-31', null).show).toBe(false);
    expect(shouldShowTaxSeasonBanner('2026-04-01', null)).toEqual({
      show: true,
      calendarYear: 2026,
      filingIncomeYear: 2025,
    });
    expect(shouldShowTaxSeasonBanner('2026-05-31', null)).toEqual({
      show: true,
      calendarYear: 2026,
      filingIncomeYear: 2025,
    });
    expect(shouldShowTaxSeasonBanner('2026-05-15', 2026).show).toBe(false);
    expect(shouldShowTaxSeasonBanner('2027-04-01', 2026).show).toBe(true);
    expect(shouldShowTaxSeasonBanner('2026-06-01', null).show).toBe(false);
  });
});

describe('PR 97 審查修正回歸測試（已刪除持股、共同帳本預設排除、空自訂範圍、跨年預設、小寫代碼）', () => {
  it('真實執行 SyncEngine.deleteAsset() 刪除持股後，本裝置、重開 DB 與同步收到刪除 delta 的另一台裝置皆仍可正確辨識歷史配息', async () => {
    const db = createTestD1();
    const uid = 'user-deleted-stock';
    const fetchImpl = (async (_i: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}'));
      return new Response(JSON.stringify(await processSyncRequest(db, uid, body)), { status: 200 });
    }) as typeof fetch;

    const dbNameA = `div-del-a-${crypto.randomUUID()}`;
    const engineA = new SyncEngine(new LocalFinanceDB(dbNameA), { isOnline: () => true, fetchImpl });
    engineA.setExpectedUserId(uid);
    await engineA.init();
    expect((await engineA.syncNow(true)).ok).toBe(true);

    // 1. 裝置 A 建立台積電持股並登錄 2025 現金股利 20,000（淨額 19,578 + 補充保費 422）
    const asset = await engineA.saveAsset({
      updateMode: '自動更新',
      majorType: '資產',
      subCategory: '台股',
      liquidity: '中流動',
      itemName: '台積電',
      ticker: '2330',
      quantityOrAmount: 1000,
      currency: 'TWD',
      unitPrice: 1000,
      note: '',
      ledgerId: DEFAULT_LEDGER_ID,
    });
    await engineA.addStockTransaction({
      assetId: asset.id,
      date: '2025-06-15',
      txType: STOCK_TX_TYPES.CASH_DIVIDEND,
      shares: 0,
      totalAmount: 19_578,
      fee: 422,
      note: '',
    });
    expect((await engineA.syncNow(true)).ok).toBe(true);

    // 2. 裝置 B 同步取得持股與配息
    const engineB = new SyncEngine(new LocalFinanceDB(`div-del-b-${crypto.randomUUID()}`), {
      isOnline: () => true,
      fetchImpl,
    });
    engineB.setExpectedUserId(uid);
    await engineB.init();
    expect((await engineB.syncNow(true)).ok).toBe(true);
    expect(engineB.getSnapshot().assetItems.some((a) => a.id === asset.id)).toBe(true);

    // 3. 裝置 A 真實呼叫 deleteAsset() 刪除持股並同步
    await engineA.deleteAsset(asset.id);
    expect((await engineA.syncNow(true)).ok).toBe(true);

    // 驗證真實快照中已無該持股，但試算搭配 engineA.getDeletedStockMeta() 仍能正確歸入國內股利
    const snapA = engineA.getSnapshot();
    expect(snapA.assetItems.some((a) => a.id === asset.id)).toBe(false);
    const reportA = computeDividendTaxReport({
      assets: snapA.assetItems,
      stockTransactions: snapA.stockTransactions || [],
      cashflowLogs: snapA.cashflowLogs,
      ledgers: snapA.ledgers,
      fxSource: snapA.settings,
      incomeYear: 2025,
      referenceDateYmd: '2026-05-01',
      taxProfile: { netIncomeExDividendTwd: 500_000 },
      archivedAssets: engineA.getDeletedStockMeta(),
    });
    expect(reportA.unconfirmed.totalCount).toBe(0);
    expect(reportA.domestic.totalCount).toBe(1);
    expect(reportA.domestic.totalGrossTwd).toBe(20_000);
    expect(reportA.domestic.totalEstimatedNhiTwd).toBe(422);
    expect(reportA.incomeTax?.combined.dividendCreditTwd).toBe(1_700);

    // 4. 裝置 A 重新開啟同一個 IndexedDB，確認封存資料持久存在
    await engineA.destroy();
    const engineAReloaded = new SyncEngine(new LocalFinanceDB(dbNameA), { isOnline: () => false, fetchImpl });
    engineAReloaded.setExpectedUserId(uid);
    await engineAReloaded.init();
    const snapAReloaded = engineAReloaded.getSnapshot();
    expect(snapAReloaded.assetItems.some((a) => a.id === asset.id)).toBe(false);
    const reportAReloaded = computeDividendTaxReport({
      assets: snapAReloaded.assetItems,
      stockTransactions: snapAReloaded.stockTransactions || [],
      cashflowLogs: snapAReloaded.cashflowLogs,
      ledgers: snapAReloaded.ledgers,
      fxSource: snapAReloaded.settings,
      incomeYear: 2025,
      referenceDateYmd: '2026-05-01',
      archivedAssets: engineAReloaded.getDeletedStockMeta(),
    });
    expect(reportAReloaded.unconfirmed.totalCount).toBe(0);
    expect(reportAReloaded.domestic.totalGrossTwd).toBe(20_000);

    // 5. 裝置 B 同步收到刪除 delta，快照移除該持股，但封存生效仍歸國內股利
    expect((await engineB.syncNow(true)).ok).toBe(true);
    const snapB = engineB.getSnapshot();
    expect(snapB.assetItems.some((a) => a.id === asset.id)).toBe(false);
    const reportB = computeDividendTaxReport({
      assets: snapB.assetItems,
      stockTransactions: snapB.stockTransactions || [],
      cashflowLogs: snapB.cashflowLogs,
      ledgers: snapB.ledgers,
      fxSource: snapB.settings,
      incomeYear: 2025,
      referenceDateYmd: '2026-05-01',
      archivedAssets: engineB.getDeletedStockMeta(),
    });
    expect(reportB.unconfirmed.totalCount).toBe(0);
    expect(reportB.domestic.totalGrossTwd).toBe(20_000);
  });

  it('同裝置多分頁並發刪除不同持股時，本機封存會原子重讀合併而不互相覆寫', async () => {
    const dbName = `div-del-multitab-${crypto.randomUUID()}`;
    const noFetch = (async () => {
      throw new Error('offline');
    }) as typeof fetch;

    const tab1 = new SyncEngine(new LocalFinanceDB(dbName), {
      isOnline: () => false,
      fetchImpl: noFetch,
      requestLock: async (_n, fn) => fn(),
    });
    const tab2 = new SyncEngine(new LocalFinanceDB(dbName), {
      isOnline: () => false,
      fetchImpl: noFetch,
      requestLock: async (_n, fn) => fn(),
    });

    await tab1.init();
    const asset1 = await tab1.saveAsset({
      updateMode: '自動更新',
      majorType: '資產',
      subCategory: '台股',
      liquidity: '中流動',
      itemName: '台積電',
      ticker: '2330',
      quantityOrAmount: 1000,
      currency: 'TWD',
      unitPrice: 1000,
      note: '',
      ledgerId: DEFAULT_LEDGER_ID,
    });
    const asset2 = await tab1.saveAsset({
      updateMode: '自動更新',
      majorType: '資產',
      subCategory: '台股',
      liquidity: '中流動',
      itemName: '元大台灣50',
      ticker: '0050',
      quantityOrAmount: 500,
      currency: 'TWD',
      unitPrice: 180,
      note: '',
      ledgerId: DEFAULT_LEDGER_ID,
    });
    await tab1.addStockTransaction({
      assetId: asset1.id,
      date: '2025-06-15',
      txType: STOCK_TX_TYPES.CASH_DIVIDEND,
      shares: 0,
      totalAmount: 10_000,
      fee: 0,
      note: '',
    });
    await tab1.addStockTransaction({
      assetId: asset2.id,
      date: '2025-07-15',
      txType: STOCK_TX_TYPES.CASH_DIVIDEND,
      shares: 0,
      totalAmount: 8_000,
      fee: 0,
      note: '',
    });

    // tab2 在尚未有封存紀錄時初始化，使兩分頁記憶體中皆持有空的 deletedStockMeta
    await tab2.init();

    // 模擬第三個分頁已先寫入一筆封存紀錄到 kv（而 tab1 / tab2 記憶體中皆仍為空）
    const siblingDb = new LocalFinanceDB(dbName);
    await siblingDb.open();
    await siblingDb.setKv('deleted_stock_meta', {
      'sibling-stock-1': {
        id: 'sibling-stock-1',
        itemName: '中華電',
        ticker: '2412',
        subCategory: '台股',
        currency: 'TWD',
        note: '',
        ledgerId: DEFAULT_LEDGER_ID,
      },
    });
    siblingDb.close();

    // 並發刪除不同持股
    await Promise.all([tab1.deleteAsset(asset1.id), tab2.deleteAsset(asset2.id)]);

    // 驗證 IndexedDB 中的封存同時保留先前分頁與兩筆並發刪除的持股，沒有後寫蓋掉先寫
    await tab1.destroy();
    await tab2.destroy();
    const tabFresh = new SyncEngine(new LocalFinanceDB(dbName), {
      isOnline: () => false,
      fetchImpl: noFetch,
      requestLock: async (_n, fn) => fn(),
    });
    await tabFresh.init();
    const archived = tabFresh.getDeletedStockMeta();
    expect(archived['sibling-stock-1']?.ticker).toBe('2412');
    expect(archived[asset1.id]?.ticker).toBe('2330');
    expect(archived[asset2.id]?.ticker).toBe('0050');

    const snap = tabFresh.getSnapshot();
    expect(snap.assetItems.some((a) => a.id === asset1.id || a.id === asset2.id)).toBe(false);
    const report = computeDividendTaxReport({
      assets: snap.assetItems,
      stockTransactions: snap.stockTransactions || [],
      cashflowLogs: snap.cashflowLogs,
      ledgers: snap.ledgers,
      fxSource: snap.settings,
      incomeYear: 2025,
      referenceDateYmd: '2026-05-01',
      archivedAssets: archived,
    });
    expect(report.unconfirmed.totalCount).toBe(0);
    expect(report.domestic.totalCount).toBe(2);
    expect(report.domestic.totalGrossTwd).toBe(18_000);
    await tabFresh.destroy();
  });

  it('預設範圍排除他人擁有的共同帳本（即使 includeInNetWorth 為 true），保留本人擁有帳本；自訂勾選時才計入', () => {
    const othersShared: Ledger = {
      ...DEFAULT_LEDGER,
      id: 'ledger-others-shared',
      name: '家庭公帳',
      includeInNetWorth: true,
      isShared: true,
      ownerUserId: 'partner-uid',
      myRole: 'editor',
    };
    const myShared: Ledger = {
      ...DEFAULT_LEDGER,
      id: 'ledger-my-shared',
      name: '我的共同帳本',
      includeInNetWorth: true,
      isShared: true,
      ownerUserId: 'me-uid',
      myRole: 'owner',
    };
    const aMine = mkAsset({ id: 'a-mine', ledgerId: DEFAULT_LEDGER_ID });
    const aMyShared = mkAsset({ id: 'a-my-sh', ledgerId: myShared.id, itemName: '中華電', ticker: '2412' });
    const aOthers = mkAsset({ id: 'a-others', ledgerId: othersShared.id, itemName: '聯發科', ticker: '2454' });

    const baseInput = {
      assets: [aMine, aMyShared, aOthers],
      stockTransactions: [
        mkDivTx({ id: 'tx-1', assetId: aMine.id, totalAmount: 10_000 }),
        mkDivTx({ id: 'tx-2', assetId: aMyShared.id, totalAmount: 20_000 }),
        mkDivTx({ id: 'tx-3', assetId: aOthers.id, totalAmount: 50_000 }),
      ],
      cashflowLogs: [],
      ledgers: [DEFAULT_LEDGER, myShared, othersShared],
      fxSource: FX,
      incomeYear: 2026,
      referenceDateYmd: '2026-12-31',
    };

    const defaultReport = computeDividendTaxReport(baseInput);
    expect(defaultReport.includedLedgerIds).toEqual([DEFAULT_LEDGER_ID, myShared.id]);
    expect(defaultReport.domestic.totalGrossTwd).toBe(30_000);

    const explicitReport = computeDividendTaxReport({
      ...baseInput,
      taxProfile: { includeLedgerIds: [DEFAULT_LEDGER_ID, othersShared.id] },
    });
    expect(explicitReport.includedLedgerIds).toEqual([DEFAULT_LEDGER_ID, othersShared.id]);
    expect(explicitReport.domestic.totalGrossTwd).toBe(60_000);
  });

  it('自訂帳本清單傳入空陣列（全部取消勾選）時回傳 0 筆，不默默退回預設範圍', () => {
    const a = mkAsset({ id: 'a-1', ledgerId: DEFAULT_LEDGER_ID });
    const report = computeDividendTaxReport({
      assets: [a],
      stockTransactions: [mkDivTx({ id: 'tx-1', assetId: a.id, totalAmount: 10_000 })],
      cashflowLogs: [],
      ledgers: [DEFAULT_LEDGER],
      fxSource: FX,
      incomeYear: 2026,
      referenceDateYmd: '2026-12-31',
      selectedLedgerIds: [],
    });

    expect(report.includedLedgerIds).toEqual([]);
    expect(report.overall.totalCount).toBe(0);
    expect(report.domestic.totalGrossTwd).toBe(0);
  });

  it('resolveInitialTaxIncomeYear：跨年時舊的 savedIncomeYear 不會鎖死在過期年度', () => {
    expect(resolveInitialTaxIncomeYear(2027, undefined, 2025)).toBe(2027);
    expect(resolveInitialTaxIncomeYear(2027, undefined, 2026)).toBe(2026);
    expect(resolveInitialTaxIncomeYear(2027, undefined, 2027)).toBe(2027);
    expect(resolveInitialTaxIncomeYear(2027, undefined, undefined)).toBe(2027);
    expect(resolveInitialTaxIncomeYear(2027, 2025, 2026)).toBe(2025);
  });

  it('小寫美股代碼（如 aapl）搭配台股分類仍正確偵測為分類矛盾（所得來源待確認）', () => {
    const lowerUs = mkAsset({ id: 'a-lower', subCategory: '台股', itemName: '錯分類美股', ticker: 'aapl' });
    const report = computeDividendTaxReport({
      assets: [lowerUs],
      stockTransactions: [mkDivTx({ id: 'tx-lower', assetId: lowerUs.id, totalAmount: 5_000 })],
      cashflowLogs: [],
      ledgers: [DEFAULT_LEDGER],
      fxSource: FX,
      incomeYear: 2026,
      referenceDateYmd: '2026-12-31',
    });

    expect(report.domestic.totalCount).toBe(0);
    expect(report.unconfirmed.totalCount).toBe(1);
    expect(report.unconfirmed.items[0].reason).toBe('contradictory_asset');
  });
});

describe('0040 同步、未升級資料庫偵測與備份還原（Pkg E §4.5）', () => {
  const UID = 'user-tax-1';

  it('tax_profile_json 同步 round-trip、舊版客戶端不覆蓋、JSON 備份 merge/replace 還原', async () => {
    const db = createTestD1();
    const initial = await exportFullSnapshot(db, UID);

    const profile: TaxProfile = {
      incomeYear: 2026,
      netIncomeExDividendTwd: 920_000,
      householdNote: '與配偶合併申報',
      nhiExempt: true,
      includeLedgerIds: ['default'],
    };

    const r1 = await processSyncRequest(db, UID, {
      since: null,
      clientEpoch: 1,
      mutations: [
        {
          mutationId: 'm-tax-1',
          entity: 'settings',
          op: 'upsert',
          recordId: '1',
          clientTimestamp: '2026-12-09T10:00:00Z',
          baseVersion: initial.settings.version,
          payload: { ...initial.settings, taxProfile: profile },
        },
      ],
    });
    expect(r1.ackedMutationIds).toContain('m-tax-1');
    const afterSave = await exportFullSnapshot(db, UID);
    expect(afterSave.settings.taxProfile).toEqual(profile);

    // 舊版客戶端未帶 taxProfile 欄位更新預算 → 保留伺服器上的 taxProfile
    const { taxProfile: _omit, ...legacySettings } = afterSave.settings;
    const rLegacy = await processSyncRequest(db, UID, {
      since: null,
      clientEpoch: 1,
      mutations: [
        {
          mutationId: 'm-tax-legacy',
          entity: 'settings',
          op: 'upsert',
          recordId: '1',
          clientTimestamp: '2026-12-09T10:05:00Z',
          baseVersion: afterSave.settings.version,
          payload: { ...legacySettings, monthlyDailyBudget: 50_000 },
        },
      ],
    });
    expect(rLegacy.ackedMutationIds).toContain('m-tax-legacy');
    const afterLegacy = await exportFullSnapshot(db, UID);
    expect(afterLegacy.settings.monthlyDailyBudget).toBe(50_000);
    expect(afterLegacy.settings.taxProfile).toEqual(profile);

    // JSON 備份還原：merge 未帶 taxProfile 保留現有設定
    await importFullSnapshot(
      db,
      UID,
      { settings: { ...afterLegacy.settings, monthlyDailyBudget: 52_000, taxProfile: undefined } },
      'merge'
    );
    expect((await exportFullSnapshot(db, UID)).settings.taxProfile).toEqual(profile);

    // JSON 備份還原：replace 覆蓋為新設定
    const nextProfile: TaxProfile = { incomeYear: 2025, netIncomeExDividendTwd: 600_000 };
    await importFullSnapshot(
      db,
      UID,
      { settings: { ...afterLegacy.settings, taxProfile: nextProfile } },
      'replace'
    );
    expect((await exportFullSnapshot(db, UID)).settings.taxProfile).toEqual(nextProfile);
  });

  it('未套用 0040 遷移的資料庫：寫入非空 taxProfile 會被拒絕並提示升級；未帶 taxProfile 仍可正常更新其他設定', async () => {
    const db = createTestD1({ stopBefore: '0040' });
    const initial = await exportFullSnapshot(db, UID);

    // 1. 寫入非空 taxProfile → rejected（缺少欄位，提示執行資料庫遷移）
    const rFail = await processSyncRequest(db, UID, {
      since: null,
      clientEpoch: 1,
      mutations: [
        {
          mutationId: 'm-unmigrated-tax',
          entity: 'settings',
          op: 'upsert',
          recordId: '1',
          clientTimestamp: '2026-12-09T10:00:00Z',
          baseVersion: initial.settings.version,
          payload: { ...initial.settings, taxProfile: { netIncomeExDividendTwd: 500_000 } },
        },
      ],
    });
    expect(rFail.ackedMutationIds).not.toContain('m-unmigrated-tax');
    expect(rFail.rejected).toHaveLength(1);
    expect(rFail.rejected[0].reason).toContain('股利稅務設定');

    // 2. 更新其他設定且 taxProfile 為空 → 正常成功
    const rOk = await processSyncRequest(db, UID, {
      since: null,
      clientEpoch: 1,
      mutations: [
        {
          mutationId: 'm-unmigrated-budget',
          entity: 'settings',
          op: 'upsert',
          recordId: '1',
          clientTimestamp: '2026-12-09T10:01:00Z',
          baseVersion: initial.settings.version,
          payload: { ...initial.settings, monthlyDailyBudget: 48_000, taxProfile: {} },
        },
      ],
    });
    expect(rOk.ackedMutationIds).toContain('m-unmigrated-budget');
    const after = await exportFullSnapshot(db, UID);
    expect(after.settings.monthlyDailyBudget).toBe(48_000);
  });

  it('SyncEngine.saveTaxProfile 儲存至 IndexedDB、同步至 D1 並由另一台裝置完整拉回', async () => {
    const db = createTestD1();
    const fetchImpl = (async (_i: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || '{}'));
      return new Response(JSON.stringify(await processSyncRequest(db, UID, body)), { status: 200 });
    }) as typeof fetch;

    const engineA = new SyncEngine(new LocalFinanceDB(`div-tax-a-${crypto.randomUUID()}`), {
      isOnline: () => true,
      fetchImpl,
    });
    await engineA.init();
    expect((await engineA.syncNow(true)).ok).toBe(true);

    const saved = await engineA.saveTaxProfile({
      incomeYear: 2026,
      netIncomeExDividendTwd: 1_200_000,
      householdNote: '單身申報',
      nhiExempt: false,
    });
    expect(saved).toEqual({
      incomeYear: 2026,
      netIncomeExDividendTwd: 1_200_000,
      householdNote: '單身申報',
    });
    expect((await engineA.syncNow(true)).ok).toBe(true);

    const engineB = new SyncEngine(new LocalFinanceDB(`div-tax-b-${crypto.randomUUID()}`), {
      isOnline: () => true,
      fetchImpl,
    });
    await engineB.init();
    expect((await engineB.syncNow(true)).ok).toBe(true);
    expect(engineB.getSnapshot().settings.taxProfile).toEqual(saved);
  });
});
