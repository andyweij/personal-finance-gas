// v2.72.0（Pkg AC2）：發票匯入的批次 AI 分類（docs/SDD_ai_category_fallback.md §4）
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AI_CATEGORIZE_MAX_ITEMS,
  type AiCategorizeRequest,
  type AiCategoryPick,
} from '../shared/aiCategorize';
import { CASHFLOW_TYPES } from '../shared/constants';
import {
  EINVOICE_AI_TYPES,
  applyAiPicksToDrafts,
  buildEinvoiceAiItems,
  einvoiceAiKey,
  isEinvoiceAiEligible,
  type EInvoiceAiRow,
  type EInvoiceDraft,
} from '../shared/einvoice';

const DAILY = CASHFLOW_TYPES.DAILY_EXPENSE;
const SUB = CASHFLOW_TYPES.SUBSCRIPTION;

const requests: AiCategorizeRequest[] = [];
let failOn: { call: number; status: number } | null = null;

vi.mock('../web/src/ui/aiUi', () => ({ isAiQuickEntryReady: () => true }));
vi.mock('../web/src/ui/aiClient', () => {
  class AiApiError extends Error {
    constructor(
      message: string,
      readonly status: number
    ) {
      super(message);
    }
  }
  return {
    AiApiError,
    requestAiCategorize: async (req: AiCategorizeRequest) => {
      requests.push(req);
      if (failOn && requests.length === failOn.call) throw new AiApiError('quota', failOn.status);
      // 每筆都很有把握地挑第一個選項
      return { picks: req.items.map((it) => ({ key: it.key, ranked: [{ option: 'c000', p: 0.9 }] })), decisionUsedToday: 1, decisionDailyLimit: 300 };
    },
  };
});

const { AiBatchError, canAiSuggestCategory, categorizeBatchByAi, resetAiCategorizeStateForTest } = await import(
  '../web/src/ui/aiCategorizeUi'
);

function draft(over: Partial<EInvoiceDraft> = {}): EInvoiceDraft {
  return {
    invoiceNo: 'AB12345678',
    date: '2026-12-01',
    type: DAILY,
    category: '其他',
    itemName: '全家',
    amount: 87,
    currency: 'TWD',
    note: '[發票 AB12345678] 御飯糰、拿鐵',
    source: '匯入',
    sellerName: '全家便利商店股份有限公司',
    categorySource: 'unclassified',
    ...over,
  };
}

const row = (over: Partial<EInvoiceDraft> = {}, extra: Partial<EInvoiceAiRow> = {}): EInvoiceAiRow => ({
  draft: draft(over),
  userEditedCategory: false,
  ...extra,
});

const pick = (key: string, level: AiCategoryPick['level'], cands: Array<[string, string, number]>): AiCategoryPick => ({
  key,
  level,
  confidence: cands[0]?.[2] ?? 0,
  candidates: cands.map(([type, category, p]) => ({ type, category, p })),
});

describe('buildEinvoiceAiItems', () => {
  it('sends only unclassified, unedited, non-duplicate rows, keyed by index', () => {
    const rows = [
      row(),
      row({ categorySource: 'rule' }),
      row({}, { userEditedCategory: true }),
      row({}, { dup: { kind: 'possible' } }),
      row({ sellerName: 'Netflix', itemName: 'Netflix' }),
    ];
    expect(rows.map(isEinvoiceAiEligible)).toEqual([true, false, false, false, true]);
    const items = buildEinvoiceAiItems(rows);
    expect(items.map((i) => i.key)).toEqual([einvoiceAiKey(0), einvoiceAiKey(4)]);
    expect(items[0]).toEqual({ key: 'r0', itemName: '全家便利商店', storeName: '全家便利商店股份有限公司' });
  });

  it('never sends the amount, the item list or the invoice number', () => {
    const text = JSON.stringify(buildEinvoiceAiItems([row()]));
    expect(text).not.toContain('87');
    expect(text).not.toContain('御飯糰');
    expect(text).not.toContain('AB12345678');
  });
});

describe('applyAiPicksToDrafts', () => {
  it('auto sets type and category; suggest only keeps candidates; none and unknown keys change nothing', () => {
    const rows = [row(), row(), row(), row()];
    const out = applyAiPicksToDrafts(rows, [
      pick('r0', 'auto', [[SUB, '影音串流', 0.92], [DAILY, '娛樂', 0.05]]),
      pick('r1', 'suggest', [[DAILY, '餐飲', 0.5], [DAILY, '日用品', 0.3]]),
      pick('r2', 'none', []),
      pick('r9', 'auto', [[DAILY, '餐飲', 0.99]]),
    ]);
    expect(out[0].draft).toMatchObject({ type: SUB, category: '影音串流', categorySource: 'ai' });
    expect(out[0].draft.aiCandidates).toHaveLength(2);
    expect(out[1].draft).toMatchObject({ type: DAILY, category: '其他', categorySource: 'unclassified' });
    expect(out[1].draft.aiCandidates?.map((c) => c.category)).toEqual(['餐飲', '日用品']);
    expect(out[2]).toBe(rows[2]);
    expect(out[3]).toBe(rows[3]);
    expect(rows[0].draft.categorySource).toBe('unclassified'); // 不改原本的物件
  });

  it('does not overwrite rows the user changed, rule hits or duplicates', () => {
    const rows = [row({}, { userEditedCategory: true }), row({ categorySource: 'rule', category: '交通' }), row({}, { dup: { kind: 'exact' } })];
    const out = applyAiPicksToDrafts(rows, ['r0', 'r1', 'r2'].map((k) => pick(k, 'auto', [[DAILY, '餐飲', 0.95]])));
    expect(out).toEqual(rows);
  });
});

describe('categorizeBatchByAi', () => {
  beforeEach(() => {
    requests.length = 0;
    failOn = null;
    resetAiCategorizeStateForTest();
  });

  const cats = { [DAILY]: ['餐飲', '交通'], [CASHFLOW_TYPES.FIXED_EXPENSE]: ['保險'], [SUB]: [], [CASHFLOW_TYPES.TAX_LARGE]: ['稅金'] };
  const items = (n: number) => Array.from({ length: n }, (_, i) => ({ key: `r${i}`, itemName: `店家${i}` }));

  it('sends all items in one request when they fit, with the import types that have categories', async () => {
    const picks = await categorizeBatchByAi(items(12), EINVOICE_AI_TYPES, cats);
    expect(requests).toHaveLength(1);
    expect(requests[0].types).toEqual([DAILY, CASHFLOW_TYPES.FIXED_EXPENSE, CASHFLOW_TYPES.TAX_LARGE]);
    expect(picks).toHaveLength(12);
    expect(picks[0]).toMatchObject({ level: 'auto', candidates: [{ type: DAILY, category: '餐飲' }] });
  });

  it(`splits more than ${AI_CATEGORIZE_MAX_ITEMS} items into several requests`, async () => {
    const picks = await categorizeBatchByAi(items(AI_CATEGORIZE_MAX_ITEMS + 5), EINVOICE_AI_TYPES, cats);
    expect(requests.map((r) => r.items.length)).toEqual([AI_CATEGORIZE_MAX_ITEMS, 5]);
    expect(picks).toHaveLength(AI_CATEGORIZE_MAX_ITEMS + 5);
  });

  it('on quota errors keeps the finished batches and stops later automatic suggestions', async () => {
    failOn = { call: 2, status: 429 };
    const err = await categorizeBatchByAi(items(AI_CATEGORIZE_MAX_ITEMS + 5), EINVOICE_AI_TYPES, cats).catch((e) => e);
    expect(err).toBeInstanceOf(AiBatchError);
    expect(err.quota).toBe(true);
    expect(err.partial).toHaveLength(AI_CATEGORIZE_MAX_ITEMS);
    expect(canAiSuggestCategory()).toBe(false);
  });
});
