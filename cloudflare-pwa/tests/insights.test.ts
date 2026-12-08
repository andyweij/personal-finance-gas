/**
 * v2.52.0 (Pkg D): 異常與漲價偵測（D1～D4）單元、邊界、隱私、忽略清單、ids 篩選與 2 萬筆效能測試。
 */
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { CASHFLOW_TYPES, DEFAULT_LEDGER_ID } from '../shared/constants';
import { einvoiceRecordId } from '../shared/einvoice';
import {
  detectInsights,
  filterActiveInsights,
  getInsightTitlesForAiContext,
  INSIGHT_THRESHOLDS,
  normalizeInsightItemName,
  normalizeInsightRulePrefs,
  pruneDismissedInsights,
} from '../shared/insights';
import { isLedgerSearchActive, searchCashFlowLogs } from '../shared/ledgerSearch';
import type { CashFlowLog, Ledger, SplitReceivable } from '../shared/types';
import { LocalFinanceDB } from '../web/src/db/localDb';
import { SyncEngine } from '../web/src/sync/syncEngine';
import { formatInsightSubtext } from '../web/src/ui/insightsUi';

function mkLog(overrides: Partial<CashFlowLog> = {}): CashFlowLog {
  const date = overrides.date || '2026-12-15';
  const amount = overrides.amount ?? overrides.twdAmount ?? 500;
  return {
    id: overrides.id || crypto.randomUUID(),
    date,
    yearMonth: overrides.yearMonth || date.slice(0, 7),
    type: CASHFLOW_TYPES.DAILY_EXPENSE,
    category: '餐飲',
    itemName: '午餐',
    amount,
    currency: 'TWD',
    fxRate: 1,
    twdAmount: overrides.twdAmount ?? amount,
    source: '手機記帳',
    note: '',
    ledgerId: DEFAULT_LEDGER_ID,
    createdAt: `${date}T12:00:00Z`,
    updatedAt: `${date}T12:00:00Z`,
    ...overrides,
  };
}

function mkLedger(overrides: Partial<Ledger> = {}): Ledger {
  return {
    id: DEFAULT_LEDGER_ID,
    name: '個人主帳本',
    includeInNetWorth: true,
    note: '',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

describe('v2.52.0 Pkg D — D1 疑似重複記帳與跨帳本發票精確比對', () => {
  const today = '2026-12-15';

  it('同帳本同日同金額同品名（NFKC/大小寫/去空白）觸發 D1，空品名改比對分類', () => {
    const a = mkLog({ id: 'log-a', date: '2026-12-10', itemName: 'ＵＢＥＲ  ＥＡＴＳ', twdAmount: 320 });
    const b = mkLog({ id: 'log-b', date: '2026-12-10', itemName: 'uber eats', twdAmount: 320 });
    const c = mkLog({ id: 'log-c', date: '2026-12-11', itemName: '', category: '交通', twdAmount: 100 });
    const d = mkLog({ id: 'log-d', date: '2026-12-11', itemName: '  ', category: '交通', twdAmount: 100 });

    expect(normalizeInsightItemName('ＵＢＥＲ　ＥＡＴＳ')).toBe('ubereats');

    const res = detectInsights({
      cashflowLogs: [b, a, d, c],
      ledgerScope: DEFAULT_LEDGER_ID,
      todayYmd: today,
    });

    const dups = res.filter((i) => i.kind === 'duplicate');
    expect(dups).toHaveLength(2);
    expect(dups[0].id).toBe('dup:log-a:log-b');
    expect(dups[0].level).toBe('warn');
    expect(dups[0].logIds).toEqual(['log-a', 'log-b']);
    expect(dups[0].title).not.toContain('320');
    expect(dups[1].id).toBe('dup:log-c:log-d');
  });

  it('35 天回顧邊界（±1 天）與排除條件（自動入帳、同分期、拆帳來源、不同發票號碼、不同帳本一般交易）', () => {
    const ledgers = [mkLedger(), mkLedger({ id: 'led-b', name: '旅遊帳本', includeInNetWorth: true })];

    const logs: CashFlowLog[] = [
      // 剛好 35 天前（2026-11-10）→ 觸發
      mkLog({ id: 'in-1', date: '2026-11-10', itemName: '咖啡', twdAmount: 150 }),
      mkLog({ id: 'in-2', date: '2026-11-10', itemName: '咖啡', twdAmount: 150 }),
      // 36 天前（2026-11-09）→ 超過回顧視窗，排除
      mkLog({ id: 'out-1', date: '2026-11-09', itemName: '舊咖啡', twdAmount: 150 }),
      mkLog({ id: 'out-2', date: '2026-11-09', itemName: '舊咖啡', twdAmount: 150 }),
      // 自動入帳（recurringDedupKey）→ 排除
      mkLog({ id: 'rec-1', date: '2026-12-01', itemName: '房租', twdAmount: 15000, recurringDedupKey: 'rec:2026-12:1' }),
      mkLog({ id: 'rec-2', date: '2026-12-01', itemName: '房租', twdAmount: 15000, recurringDedupKey: 'rec:2026-12:2' }),
      // 同一分期計畫 → 排除
      mkLog({ id: 'inst-1', date: '2026-12-02', itemName: '手機分期', twdAmount: 2000, installmentPlanId: 'plan-1' }),
      mkLog({ id: 'inst-2', date: '2026-12-02', itemName: '手機分期', twdAmount: 2000, installmentPlanId: 'plan-1' }),
      // 被 SplitReceivable.sourceCashflowId 引用 → 排除
      mkLog({ id: 'sp-1', date: '2026-12-03', itemName: '聚餐', twdAmount: 600 }),
      mkLog({ id: 'sp-2', date: '2026-12-03', itemName: '聚餐', twdAmount: 600 }),
      // 兩筆都是電子發票匯入且發票號碼不同 → 排除
      mkLog({ id: einvoiceRecordId(DEFAULT_LEDGER_ID, 'AA11111111'), date: '2026-12-04', itemName: '7-11', twdAmount: 65 }),
      mkLog({ id: einvoiceRecordId(DEFAULT_LEDGER_ID, 'BB22222222'), date: '2026-12-04', itemName: '7-11', twdAmount: 65 }),
      // 一般交易在不同帳本（即使 scope 是 all）→ 帳本隔離，不觸發一般 D1
      mkLog({ id: 'cross-a', date: '2026-12-05', itemName: '早餐', twdAmount: 80, ledgerId: DEFAULT_LEDGER_ID }),
      mkLog({ id: 'cross-b', date: '2026-12-05', itemName: '早餐', twdAmount: 80, ledgerId: 'led-b' }),
    ];

    const splitReceivables: SplitReceivable[] = [
      {
        id: 'sr-1',
        ledgerId: DEFAULT_LEDGER_ID,
        splitGroupId: 'grp-1',
        date: '2026-12-03',
        counterparty: '小明',
        itemName: '聚餐',
        category: '餐飲',
        amount: 600,
        settledAmount: 0,
        currency: 'TWD',
        fxRate: 1,
        twdAmount: 600,
        status: 'open',
        sourceCashflowId: 'sp-1',
        note: '',
        createdAt: '2026-12-03T12:00:00Z',
        updatedAt: '2026-12-03T12:00:00Z',
      },
    ];

    const res = detectInsights({
      cashflowLogs: logs,
      splitReceivables,
      ledgers,
      ledgerScope: 'all',
      todayYmd: today,
    });

    const dups = res.filter((i) => i.kind === 'duplicate');
    expect(dups.map((d) => d.id)).toEqual(['dup:in-1:in-2']);
  });

  it('跨可見帳本同發票號碼精確比對（含它帳本較早紀錄、排除已刪除或無權查看的帳本）', () => {
    const visibleLedgers = [
      mkLedger(),
      mkLedger({ id: 'led-family', name: '家庭共同帳本', includeInNetWorth: false }),
      mkLedger({ id: 'led-removed', name: '已退出帳本', deletedAt: '2026-12-01T00:00:00Z' }),
    ];

    const logs: CashFlowLog[] = [
      // 1. 同一張發票 AB12345678：個人帳本本月匯入，家庭共同帳本 2 個月前已匯入（超過 35 天仍可命中）
      mkLog({
        id: einvoiceRecordId(DEFAULT_LEDGER_ID, 'AB12345678'),
        date: '2026-12-12',
        itemName: '全聯',
        twdAmount: 850,
        ledgerId: DEFAULT_LEDGER_ID,
      }),
      mkLog({
        id: einvoiceRecordId('led-family', 'AB12345678'),
        date: '2026-10-01',
        itemName: '全聯',
        twdAmount: 850,
        ledgerId: 'led-family',
      }),
      // 2. 透過備註標記 [發票 CD23456789] 跨帳本重複 → 同樣命中
      mkLog({
        id: 'note-1',
        date: '2026-12-10',
        itemName: '星巴克',
        twdAmount: 160,
        note: '買咖啡\n[發票 CD23456789]',
        ledgerId: DEFAULT_LEDGER_ID,
      }),
      mkLog({
        id: einvoiceRecordId('led-family', 'CD23456789'),
        date: '2026-12-10',
        itemName: '星巴克',
        twdAmount: 160,
        ledgerId: 'led-family',
      }),
      // 3. 另一帳本紀錄已被刪除 → 不提示
      mkLog({
        id: einvoiceRecordId(DEFAULT_LEDGER_ID, 'EF34567890'),
        date: '2026-12-11',
        twdAmount: 300,
        ledgerId: DEFAULT_LEDGER_ID,
      }),
      mkLog({
        id: einvoiceRecordId('led-family', 'EF34567890'),
        date: '2026-12-11',
        twdAmount: 300,
        ledgerId: 'led-family',
        deletedAt: '2026-12-12T00:00:00Z',
      }),
      // 4. 另一筆在已退出（不可見）帳本 → 不提示
      mkLog({
        id: einvoiceRecordId(DEFAULT_LEDGER_ID, 'GH45678901'),
        date: '2026-12-11',
        twdAmount: 400,
        ledgerId: DEFAULT_LEDGER_ID,
      }),
      mkLog({
        id: einvoiceRecordId('led-removed', 'GH45678901'),
        date: '2026-12-11',
        twdAmount: 400,
        ledgerId: 'led-removed',
      }),
    ];

    const res = detectInsights({
      cashflowLogs: logs,
      ledgers: visibleLedgers,
      ledgerScope: DEFAULT_LEDGER_ID,
      todayYmd: today,
    });

    const dups = res.filter((i) => i.kind === 'duplicate');
    expect(dups.map((d) => d.id)).toEqual(['dup-invoice:AB12345678', 'dup-invoice:CD23456789']);
    expect(dups[0].ledgerIds).toEqual([DEFAULT_LEDGER_ID, 'led-family']);
    expect(dups[0].logIds).toHaveLength(2);
    expect(dups[0].title).not.toContain('850');
  });
});

describe('v2.52.0 Pkg D — D2 固定費用變動（漲價／降價）', () => {
  const today = '2026-12-15';

  it('門檻邊界（≥ 10% 且 ≥ NT$50）、CV ≤ 5%、至少 3/4 個完整月、排除自動入帳', () => {
    const logs: CashFlowLog[] = [
      // 電信費（平均 1000）：本月 1100（剛好 +10%、+100）→ 觸發
      mkLog({ id: 'tel-1', date: '2026-09-05', itemName: '中華電信', type: CASHFLOW_TYPES.FIXED_EXPENSE, twdAmount: 1000 }),
      mkLog({ id: 'tel-2', date: '2026-10-05', itemName: '中華電信', type: CASHFLOW_TYPES.FIXED_EXPENSE, twdAmount: 1000 }),
      mkLog({ id: 'tel-3', date: '2026-11-05', itemName: '中華電信', type: CASHFLOW_TYPES.FIXED_EXPENSE, twdAmount: 1000 }),
      mkLog({ id: 'tel-4', date: '2026-12-05', itemName: '中華電信', type: CASHFLOW_TYPES.FIXED_EXPENSE, twdAmount: 1100 }),

      // 邊界：平均 1000，本月 1099（+9.9% < 10%）→ 不觸發
      mkLog({ id: 'b1-1', date: '2026-09-05', itemName: '邊界未滿十趴', twdAmount: 1000 }),
      mkLog({ id: 'b1-2', date: '2026-10-05', itemName: '邊界未滿十趴', twdAmount: 1000 }),
      mkLog({ id: 'b1-3', date: '2026-11-05', itemName: '邊界未滿十趴', twdAmount: 1000 }),
      mkLog({ id: 'b1-4', date: '2026-12-05', itemName: '邊界未滿十趴', twdAmount: 1099 }),

      // 邊界：平均 300，本月 349（+16.3% 但差額 49 < 50）→ 不觸發
      mkLog({ id: 'b2-1', date: '2026-09-05', itemName: '小額未滿五十', twdAmount: 300 }),
      mkLog({ id: 'b2-2', date: '2026-10-05', itemName: '小額未滿五十', twdAmount: 300 }),
      mkLog({ id: 'b2-3', date: '2026-11-05', itemName: '小額未滿五十', twdAmount: 300 }),
      mkLog({ id: 'b2-4', date: '2026-12-05', itemName: '小額未滿五十', twdAmount: 349 }),

      // 邊界：平均 300，本月 350（+16.7% 且差額剛好 50）→ 觸發
      mkLog({ id: 'b3-1', date: '2026-09-05', itemName: '串流方案', twdAmount: 300 }),
      mkLog({ id: 'b3-2', date: '2026-10-05', itemName: '串流方案', twdAmount: 300 }),
      mkLog({ id: 'b3-3', date: '2026-11-05', itemName: '串流方案', twdAmount: 300 }),
      mkLog({ id: 'b3-4', date: '2026-12-05', itemName: '串流方案', twdAmount: 350 }),

      // 過去金額波動大（CV > 5%）→ 不觸發
      mkLog({ id: 'cv-1', date: '2026-09-05', itemName: '波動電費', twdAmount: 1000 }),
      mkLog({ id: 'cv-2', date: '2026-10-05', itemName: '波動電費', twdAmount: 1300 }),
      mkLog({ id: 'cv-3', date: '2026-11-05', itemName: '波動電費', twdAmount: 900 }),
      mkLog({ id: 'cv-4', date: '2026-12-05', itemName: '波動電費', twdAmount: 1800 }),

      // 自動入帳 → 排除
      mkLog({ id: 'auto-1', date: '2026-09-01', itemName: '自動訂閱', twdAmount: 500, recurringDedupKey: 'k1' }),
      mkLog({ id: 'auto-2', date: '2026-10-01', itemName: '自動訂閱', twdAmount: 500, recurringDedupKey: 'k2' }),
      mkLog({ id: 'auto-3', date: '2026-11-01', itemName: '自動訂閱', twdAmount: 500, recurringDedupKey: 'k3' }),
      mkLog({ id: 'auto-4', date: '2026-12-01', itemName: '自動訂閱', twdAmount: 800, recurringDedupKey: 'k4' }),
    ];

    const res = detectInsights({
      cashflowLogs: logs,
      ledgerScope: DEFAULT_LEDGER_ID,
      todayYmd: today,
    }).filter((i) => i.kind === 'recurring_change');

    expect(res.map((r) => r.id)).toEqual(['rec-change:2026-12:中華電信', 'rec-change:2026-12:串流方案']);
    expect(res[0].title).toContain('10%');
    expect(res[0].title).not.toContain('1100');
    expect(res[0].detail.amountTwd).toBe(1100);
    expect(res[0].detail.baselineTwd).toBe(1000);
  });
});

describe('v2.52.0 Pkg D — D3 分類花費暴增', () => {
  it('門檻邊界（> 1.5x 且差額 ≥ 3,000）、已設子預算讓位、缺月份跳過、月初 10 天保護與 > 2x 豁免', () => {
    const baseLogs = (cat: string, prevAmt: number, currAmt: number): CashFlowLog[] => [
      mkLog({ id: `${cat}-9`, date: '2026-09-10', category: cat, itemName: `${cat}9`, twdAmount: prevAmt }),
      mkLog({ id: `${cat}-10`, date: '2026-10-10', category: cat, itemName: `${cat}10`, twdAmount: prevAmt }),
      mkLog({ id: `${cat}-11`, date: '2026-11-10', category: cat, itemName: `${cat}11`, twdAmount: prevAmt }),
      mkLog({ id: `${cat}-12`, date: '2026-12-08', category: cat, itemName: `${cat}12`, twdAmount: currAmt }),
    ];

    const logs: CashFlowLog[] = [
      // 餐飲：平均 6000，本月 9001（> 1.5x 且差額 3001）→ 第 11 天觸發，第 10 天被月初保護擋下
      ...baseLogs('餐飲', 6000, 9001),
      // 交通：平均 6000，本月剛好 9000（= 1.5x，未超過）→ 不觸發
      ...baseLogs('交通', 6000, 9000),
      // 娛樂：平均 4000，本月 6999（1.75x 但差額 2999 < 3000）→ 不觸發
      ...baseLogs('娛樂', 4000, 6999),
      // 服飾：平均 4000，本月 7000（1.75x 且差額剛好 3000）→ 第 11 天觸發
      ...baseLogs('服飾', 4000, 7000),
      // 醫療：平均 5000，本月 10001（> 2x）→ 即使第 10 天也突破月初保護觸發
      ...baseLogs('醫療', 5000, 10001),
      // 日用品：已設子預算 → 讓位跳過
      ...baseLogs('日用品', 5000, 12000),
      // 交際：缺 9 月資料（過去 3 月有空月）→ 跳過
      mkLog({ id: 'soc-10', date: '2026-10-10', category: '交際', twdAmount: 4000 }),
      mkLog({ id: 'soc-11', date: '2026-11-10', category: '交際', twdAmount: 4000 }),
      mkLog({ id: 'soc-12', date: '2026-12-08', category: '交際', twdAmount: 15000 }),
    ];

    // 月初第 10 天：只有超過 2 倍的「醫療」觸發
    const day10 = detectInsights({
      cashflowLogs: logs,
      settings: { categoryBudgets: { 日用品: 8000 } },
      ledgerScope: DEFAULT_LEDGER_ID,
      todayYmd: '2026-12-10',
    }).filter((i) => i.kind === 'category_spike');
    expect(day10.map((i) => i.id)).toEqual(['spike:2026-12:醫療']);

    // 第 11 天：餐飲、服飾、醫療皆觸發；交通/娛樂/日用品/交際皆不觸發
    const day11 = detectInsights({
      cashflowLogs: logs,
      settings: { categoryBudgets: { 日用品: 8000 } },
      ledgerScope: DEFAULT_LEDGER_ID,
      todayYmd: '2026-12-11',
    }).filter((i) => i.kind === 'category_spike');
    expect(day11.map((i) => i.id)).toEqual([
      'spike:2026-12:服飾',
      'spike:2026-12:醫療',
      'spike:2026-12:餐飲',
    ]);
    for (const item of day11) {
      expect(item.title).not.toMatch(/\d{4,}/);
    }
  });
});

describe('v2.52.0 Pkg D — D4 大額單筆', () => {
  const today = '2026-12-15';

  it('門檻邊界（> 中位數×5 且 ≥ 5,000）、樣本數 ≥ 5、排除稅金與大額／投資流出／sinkingItemId／收入', () => {
    const history5 = (cat: string, amt: number, count = 5): CashFlowLog[] =>
      Array.from({ length: count }, (_, idx) =>
        mkLog({
          id: `${cat}-h-${idx}`,
          date: `2026-${String(6 + (idx % 6)).padStart(2, '0')}-10`,
          category: cat,
          itemName: `${cat}平常`,
          twdAmount: amt,
        })
      );

    const logs: CashFlowLog[] = [
      // 餐飲（中位數 1000，5 筆）：5000（= 5x）不觸發，5001（> 5x）觸發
      ...history5('餐飲', 1000, 5),
      mkLog({ id: 'food-eq', date: '2026-12-05', category: '餐飲', itemName: '剛好五倍', twdAmount: 5000 }),
      mkLog({ id: 'food-hit', date: '2026-12-06', category: '餐飲', itemName: '高級餐廳', twdAmount: 5001 }),

      // 交通（中位數 500，5 筆）：4999（< 5000）不觸發，5000（≥ 5000 且 > 2500）觸發
      ...history5('交通', 500, 5),
      mkLog({ id: 'tr-low', date: '2026-12-05', category: '交通', itemName: '未滿五千', twdAmount: 4999 }),
      mkLog({ id: 'tr-hit', date: '2026-12-06', category: '交通', itemName: '高鐵年票', twdAmount: 5000 }),

      // 娛樂：只有 4 筆歷史（< 5 筆）→ 不觸發
      ...history5('娛樂', 500, 4),
      mkLog({ id: 'ent-big', date: '2026-12-06', category: '娛樂', itemName: '演唱會', twdAmount: 9000 }),

      // 排除：稅金與大額、投資流出、有 sinkingItemId、收入
      mkLog({ id: 'tax-big', date: '2026-12-06', type: CASHFLOW_TYPES.TAX_LARGE, category: '餐飲', twdAmount: 20000 }),
      mkLog({ id: 'inv-big', date: '2026-12-06', type: CASHFLOW_TYPES.INVESTMENT, category: '餐飲', twdAmount: 30000 }),
      mkLog({ id: 'sink-big', date: '2026-12-06', category: '餐飲', sinkingItemId: 'sink-1', twdAmount: 20000 }),
      mkLog({ id: 'inc-big', date: '2026-12-06', type: CASHFLOW_TYPES.OTHER_INCOME, category: '餐飲', twdAmount: 50000 }),
    ];

    const res = detectInsights({
      cashflowLogs: logs,
      ledgerScope: DEFAULT_LEDGER_ID,
      todayYmd: today,
    }).filter((i) => i.kind === 'large_single');

    expect(res.map((r) => r.id)).toEqual(['large:food-hit', 'large:tr-hit']);
    expect(res[0].title).not.toContain('5001');
    expect(res[1].title).not.toContain('5000');
  });

  it('不同類型的同名分類各自計算中位數，不會互相觸發誤報', () => {
    const logs: CashFlowLog[] = [
      // 日常花費／其他：過去 6 個月 5 筆各 NT$200（中位數 200）
      ...Array.from({ length: 5 }, (_, idx) =>
        mkLog({
          id: `daily-other-${idx}`,
          date: `2026-${String(7 + idx).padStart(2, '0')}-10`,
          type: CASHFLOW_TYPES.DAILY_EXPENSE,
          category: '其他',
          itemName: '雜項',
          twdAmount: 200,
        })
      ),
      // 固定支出／其他：過去 6 個月 5 筆各 NT$3,000（中位數 3,000）
      ...Array.from({ length: 5 }, (_, idx) =>
        mkLog({
          id: `fixed-other-${idx}`,
          date: `2026-${String(7 + idx).padStart(2, '0')}-05`,
          type: CASHFLOW_TYPES.FIXED_EXPENSE,
          category: '其他',
          itemName: '管理費',
          twdAmount: 3000,
        })
      ),
      // 本月固定支出／其他 NT$8,000（< 3,000 × 5 = 15,000）→ 不應拿日常花費中位數 200 比較而誤報
      mkLog({
        id: 'fixed-other-annual',
        date: '2026-12-06',
        type: CASHFLOW_TYPES.FIXED_EXPENSE,
        category: '其他',
        itemName: '大樓管理費年繳',
        twdAmount: 8000,
      }),
      // 本月日常花費／其他 NT$5,000（> 200 × 5 且 ≥ 5,000）→ 仍正確觸發
      mkLog({
        id: 'daily-other-big',
        date: '2026-12-07',
        type: CASHFLOW_TYPES.DAILY_EXPENSE,
        category: '其他',
        itemName: '突發大額雜支',
        twdAmount: 5000,
      }),
    ];

    const res = detectInsights({
      cashflowLogs: logs,
      ledgerScope: DEFAULT_LEDGER_ID,
      todayYmd: today,
    }).filter((i) => i.kind === 'large_single');

    expect(res.map((r) => r.id)).toEqual(['large:daily-other-big']);
  });

  it('自動入帳（recurringDedupKey）不觸發 D4，但仍計入該組中位數樣本供手動大額單筆比對', () => {
    const logs: CashFlowLog[] = [
      // 訂閱扣款／其他：過去 6 個月每月自動入帳 NT$390（計入中位數樣本 → 中位數 390）
      ...Array.from({ length: 6 }, (_, idx) =>
        mkLog({
          id: `sub-auto-${idx}`,
          date: `2026-${String(6 + idx).padStart(2, '0')}-01`,
          type: CASHFLOW_TYPES.SUBSCRIPTION,
          category: '其他',
          itemName: '月費訂閱',
          twdAmount: 390,
          recurringDedupKey: `sub:2026-${String(6 + idx).padStart(2, '0')}:1`,
        })
      ),
      // 本月年繳自動入帳 NT$6,000 → 排除，不應觸發 D4
      mkLog({
        id: 'sub-annual-auto',
        date: '2026-12-01',
        type: CASHFLOW_TYPES.SUBSCRIPTION,
        category: '其他',
        itemName: '雲端硬碟年費',
        twdAmount: 6000,
        recurringDedupKey: 'sub:2026-12:annual',
      }),
      // 同組本月手動記錄大額單筆 NT$6,000 → 以前述自動入帳中位數 390 為基準，正常觸發 D4
      mkLog({
        id: 'sub-manual-big',
        date: '2026-12-08',
        type: CASHFLOW_TYPES.SUBSCRIPTION,
        category: '其他',
        itemName: '手動購買年度軟體',
        twdAmount: 6000,
      }),
    ];

    const res = detectInsights({
      cashflowLogs: logs,
      ledgerScope: DEFAULT_LEDGER_ID,
      todayYmd: today,
    }).filter((i) => i.kind === 'large_single');

    expect(res.map((r) => r.id)).toEqual(['large:sub-manual-big']);
    expect(res[0].detail.baselineTwd).toBe(390);
  });
});

describe('v2.52.0 Pkg D — 穩定 ID、忽略 90 天清除、隱私遮罩、ids 篩選與 2 萬筆效能', () => {
  it('相同資料不同順序計算得到完全相同的 id 與排序，且 AI 預留介面不含金額', () => {
    const logs = [
      mkLog({ id: 'z-1', date: '2026-12-12', itemName: '手搖飲', twdAmount: 75 }),
      mkLog({ id: 'a-1', date: '2026-12-12', itemName: '手搖飲', twdAmount: 75 }),
    ];
    const r1 = detectInsights({ cashflowLogs: logs, ledgerScope: DEFAULT_LEDGER_ID, todayYmd: '2026-12-15' });
    const r2 = detectInsights({
      cashflowLogs: [...logs].reverse(),
      ledgerScope: DEFAULT_LEDGER_ID,
      todayYmd: '2026-12-15',
    });
    expect(r1).toEqual(r2);
    expect(r1[0].id).toBe('dup:a-1:z-1');
    const aiTitles = getInsightTitlesForAiContext(r1);
    expect(aiTitles).toHaveLength(1);
    expect(aiTitles[0]).not.toContain('75');
  });

  it('忽略清單 90 天後自動清除、SyncEngine 本機 kv 持久化且不產生同步 mutation', async () => {
    const today = '2026-12-15';
    const raw = {
      'keep-90': '2026-09-16', // 剛好 90 天前 → 保留
      'drop-91': '2026-09-15', // 91 天前 → 清除
    };
    const pruned = pruneDismissedInsights(raw, today, INSIGHT_THRESHOLDS.dismissTtlDays);
    expect(Object.keys(pruned)).toEqual(['keep-90']);

    const localDb = new LocalFinanceDB(`test-insights-${crypto.randomUUID()}`);
    const engine = new SyncEngine(localDb, { expectedUserId: 'u-ins' });
    await engine.init();

    const beforePending = engine.getStatus().pendingCount;
    await engine.dismissInsight('dup:a:b', '2026-09-15');
    expect(engine.getStatus().pendingCount).toBe(beforePending); // 刻意不同步
    expect(await engine.getDismissedInsights('2026-12-14')).toHaveProperty('dup:a:b');
    // 超過 90 天（2026-12-15 為第 91 天）自動清除
    expect(await engine.getDismissedInsights('2026-12-15')).toEqual({});

    await engine.dismissInsight('spike:2026-12:餐飲', today);
    const active = filterActiveInsights(
      [
        {
          id: 'spike:2026-12:餐飲',
          kind: 'category_spike',
          level: 'info',
          title: '「餐飲」本月花費比近 3 月平均多 60%',
          detail: { amountTwd: 9600, baselineTwd: 6000, pct: 60 },
          logIds: ['l1'],
          ledgerIds: [DEFAULT_LEDGER_ID],
          detectedFor: '2026-12',
        },
      ],
      await engine.getDismissedInsights(today),
      today
    );
    expect(active).toHaveLength(0);

    await engine.clearDismissedInsights();
    expect(await engine.getDismissedInsights(today)).toEqual({});
    engine.destroy();
  });

  it('隱私遮罩開啟時 formatInsightSubtext 不顯示任何金額數字', () => {
    const ledgerNames = new Map([
      [DEFAULT_LEDGER_ID, '個人主帳本'],
      ['led-f', '家庭共同帳本'],
    ]);
    const sampleInsights = [
      {
        id: 'dup:a:b',
        kind: 'duplicate' as const,
        level: 'warn' as const,
        title: '疑似重複記帳：「咖啡」（2 筆）',
        detail: { amountTwd: 185, count: 2 },
        logIds: ['a', 'b'],
        ledgerIds: [DEFAULT_LEDGER_ID, 'led-f'],
        detectedFor: '2026-12',
      },
      {
        id: 'rec-change:2026-12:電信費',
        kind: 'recurring_change' as const,
        level: 'info' as const,
        title: '電信費 本月比過去平均多 30%',
        detail: { amountTwd: 1300, baselineTwd: 1000, pct: 30, count: 4 },
        logIds: ['c'],
        ledgerIds: [DEFAULT_LEDGER_ID],
        detectedFor: '2026-12',
      },
      {
        id: 'spike:2026-12:餐飲',
        kind: 'category_spike' as const,
        level: 'info' as const,
        title: '「餐飲」本月花費比近 3 月平均多 60%',
        detail: { amountTwd: 9600, baselineTwd: 6000, pct: 60, count: 12 },
        logIds: ['d'],
        ledgerIds: [DEFAULT_LEDGER_ID],
        detectedFor: '2026-12',
      },
      {
        id: 'large:e',
        kind: 'large_single' as const,
        level: 'info' as const,
        title: '大額單筆：「高級餐廳」約為同分類中位數的 6 倍',
        detail: { amountTwd: 6543, baselineTwd: 1090, pct: 500 },
        logIds: ['e'],
        ledgerIds: [DEFAULT_LEDGER_ID],
        detectedFor: '2026-12',
      },
    ];

    for (const ins of sampleInsights) {
      const maskedSub = formatInsightSubtext(ins, true, ledgerNames);
      expect(maskedSub).not.toContain('NT$');
      if (ins.detail.amountTwd) expect(maskedSub).not.toContain(String(ins.detail.amountTwd));
      if (ins.detail.baselineTwd) expect(maskedSub).not.toContain(String(ins.detail.baselineTwd));

      const unmaskedSub = formatInsightSubtext(ins, false, ledgerNames);
      expect(unmaskedSub).toContain('NT$');
    }
  });

  it('ledgerSearch 支援 ids 篩選，只回傳指定紀錄並標記 hasActiveFilter', () => {
    const logs = [
      mkLog({ id: 'keep-1', date: '2026-11-15', itemName: 'A', twdAmount: 100 }),
      mkLog({ id: 'keep-2', date: '2026-12-10', itemName: 'B', twdAmount: 200 }),
      mkLog({ id: 'drop-3', date: '2026-12-10', itemName: 'C', twdAmount: 300 }),
    ];
    const filter = {
      query: '',
      datePreset: 'all' as const,
      ids: ['keep-1', 'keep-2'],
      ledgerScope: DEFAULT_LEDGER_ID,
    };
    expect(isLedgerSearchActive(filter, DEFAULT_LEDGER_ID)).toBe(true);
    const res = searchCashFlowLogs(logs, filter, [], DEFAULT_LEDGER_ID);
    expect(res.items.map((l) => l.id)).toEqual(['keep-2', 'keep-1']);
    expect(res.summary.hasActiveFilter).toBe(true);
  });

  it('normalizeInsightRulePrefs 容錯處理非物件與缺漏欄位', () => {
    expect(normalizeInsightRulePrefs(null)).toEqual({
      duplicate: true,
      recurring_change: true,
      category_spike: true,
      large_single: true,
    });
    expect(normalizeInsightRulePrefs({ duplicate: false, large_single: 'invalid' })).toEqual({
      duplicate: false,
      recurring_change: true,
      category_spike: true,
      large_single: true,
    });
  });

  it('2 萬筆流水帳效能測試：一次掃描於合理時間內完成', () => {
    const categories = ['餐飲', '交通', '日用品', '娛樂', '醫療', '服飾'];
    const logs: CashFlowLog[] = [];
    for (let i = 0; i < 20_000; i++) {
      const m = 1 + (i % 12);
      const d = 1 + (i % 28);
      const ym = `2026-${String(m).padStart(2, '0')}`;
      const date = `${ym}-${String(d).padStart(2, '0')}`;
      logs.push(
        mkLog({
          id: `perf-${i}`,
          date,
          yearMonth: ym,
          category: categories[i % categories.length],
          itemName: `商品${i % 400}`,
          twdAmount: 100 + (i % 900),
        })
      );
    }
    const t0 = performance.now();
    const res = detectInsights({
      cashflowLogs: logs,
      ledgerScope: DEFAULT_LEDGER_ID,
      todayYmd: '2026-12-20',
    });
    const elapsedMs = performance.now() - t0;
    expect(Array.isArray(res)).toBe(true);
    expect(elapsedMs).toBeLessThan(250);
  });
});
