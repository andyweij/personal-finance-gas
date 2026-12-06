/**
 * v2.39.0 (Pkg 1): 分類子預算（信封預算）單元與 D1 同步測試。
 */
import { describe, expect, it } from 'vitest';
import {
  computeCategoryBudgetStatuses,
  getMissingBudgetCategories,
  MAX_CATEGORY_BUDGETS,
  normalizeCategoryBudgets,
  renameCategoryInBudgets,
  validateCategoryBudgetsInput,
} from '../shared/categoryBudget';
import { CASHFLOW_TYPES } from '../shared/constants';
import type { CashFlowLog, SinkingFundItem } from '../shared/types';
import { exportFullSnapshot, processSyncRequest } from '../worker/sync';
import { createTestD1 } from './helpers/mockD1';

const UID = 'u-cat-budget';

function mkLog(overrides: Partial<CashFlowLog>): CashFlowLog {
  return {
    id: crypto.randomUUID(),
    date: '2026-12-05',
    yearMonth: '2026-12',
    type: CASHFLOW_TYPES.DAILY_EXPENSE,
    category: '餐飲',
    itemName: '午餐',
    amount: 100,
    currency: 'TWD',
    fxRate: 1,
    twdAmount: 100,
    source: '手機記帳',
    note: '',
    createdAt: '2026-12-05T00:00:00Z',
    updatedAt: '2026-12-05T00:00:00Z',
    ...overrides,
  };
}

describe('分類子預算：驗證與正規化', () => {
  it('正規化忽略無效值並截斷至 30 個分類', () => {
    const raw: Record<string, unknown> = { '餐飲': 8000, '無效': -10, '零': 0, '': 500 };
    expect(normalizeCategoryBudgets(raw)).toEqual({ '餐飲': 8000 });

    const many: Record<string, number> = {};
    for (let i = 1; i <= 35; i++) many[`分類${i}`] = 1000;
    expect(Object.keys(normalizeCategoryBudgets(many)).length).toBe(MAX_CATEGORY_BUDGETS);
    expect(() => validateCategoryBudgetsInput(many)).toThrow(/最多可設定 30 個/);
  });

  it('伺服器端驗證拒絕非整數、超量與超長鍵名', () => {
    expect(() => validateCategoryBudgetsInput({ '餐飲': 100.5 })).toThrow();
    expect(() => validateCategoryBudgetsInput({ '餐飲': 0 })).toThrow();
    expect(() => validateCategoryBudgetsInput({ ['a'.repeat(31)]: 1000 })).toThrow();
  });

  it('分類改名與不存在分類偵測', () => {
    const renamed = renameCategoryInBudgets({ '外食': 6000, '娛樂': 3000 }, '外食', '餐飲');
    expect(renamed).toEqual({ '餐飲': 6000, '娛樂': 3000 });
    expect(getMissingBudgetCategories({ '餐飲': 6000, '已刪分類': 2000 }, new Set(['餐飲']))).toEqual(['已刪分類']);
  });
});

describe('分類子預算：計入口徑與準備金一致性', () => {
  it('排除投資與收入，且與總預算卡一致不重複計入已由準備金涵蓋的大額支出', () => {
    const sinking: SinkingFundItem[] = [
      {
        id: 'sink-tax',
        itemName: '綜合所得稅',
        category: '稅金',
        totalAmount: 24000,
        months: 12,
        dueNote: '5月',
        status: '啟用',
        note: '',
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ];
    const logs: CashFlowLog[] = [
      mkLog({ category: '餐飲', twdAmount: 8000 }), // 80% -> warn
      mkLog({ category: '娛樂', twdAmount: 3500 }), // 116.7% -> over
      mkLog({ type: CASHFLOW_TYPES.INVESTMENT, category: '餐飲', twdAmount: 5000 }), // 投資不計入
      mkLog({ type: CASHFLOW_TYPES.OTHER_INCOME, category: '餐飲', twdAmount: 2000 }), // 收入不計入
      mkLog({ type: CASHFLOW_TYPES.TAX_LARGE, category: '稅金', itemName: '綜合所得稅', sinkingItemId: 'sink-tax', twdAmount: 24000 }), // 已由準備金涵蓋，不重複計入
      mkLog({ type: CASHFLOW_TYPES.TAX_LARGE, category: '稅金', itemName: '臨時罰單', sinkingItemId: 'none', twdAmount: 1200 }), // 未對應攤提，當月計入
    ];

    const statuses = computeCategoryBudgetStatuses(
      logs,
      { '餐飲': 10000, '娛樂': 3000, '稅金': 2000, '不存在分類': 1000 },
      { sinkingItems: sinking, useSinkingCoverage: true, validCategories: new Set(['餐飲', '娛樂', '稅金']) }
    );

    expect(statuses.map((s) => s.category)).toEqual(['娛樂', '餐飲', '稅金']);
    expect(statuses[0]).toMatchObject({ category: '娛樂', spentTwd: 3500, remainingTwd: -500, level: 'over' });
    expect(statuses[1]).toMatchObject({ category: '餐飲', spentTwd: 8000, remainingTwd: 2000, usagePct: 80, level: 'warn' });
    expect(statuses[2]).toMatchObject({ category: '稅金', spentTwd: 1200, remainingTwd: 800, usagePct: 60, level: 'ok' });
  });
});

describe('分類子預算：0036 同步 round-trip', () => {
  it('寫入 app_settings.category_budgets_json 後完整匯出還原', async () => {
    const db = createTestD1();
    const initial = await exportFullSnapshot(db, UID);
    const res = await processSyncRequest(db, UID, {
      since: null,
      clientEpoch: 1,
      mutations: [
        {
          mutationId: 'm-cat-1',
          entity: 'settings',
          op: 'upsert',
          recordId: '1',
          clientTimestamp: '2026-12-05T10:00:00Z',
          baseVersion: initial.settings.version,
          payload: {
            ...initial.settings,
            categoryBudgets: { '餐飲': 8000, '娛樂': 3000 },
          },
        },
      ],
    });
    expect(res.ackedMutationIds).toContain('m-cat-1');
    const after = await exportFullSnapshot(db, UID);
    expect(after.settings.categoryBudgets).toEqual({ '餐飲': 8000, '娛樂': 3000 });
  });
});
