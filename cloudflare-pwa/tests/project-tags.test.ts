/**
 * v2.40.0 (Pkg 2): 跨分類 #專案標籤 與旅遊／事件預算測試。
 */
import { describe, expect, it } from 'vitest';
import { CASHFLOW_TYPES } from '../shared/constants';
import {
  buildProjectSummaries,
  extractProjectTags,
  validateProjectBudgetsInput,
} from '../shared/projectTags';
import type { CashFlowLog } from '../shared/types';
import { exportFullSnapshot, processSyncRequest } from '../worker/sync';
import { createTestD1 } from './helpers/mockD1';

const UID = 'u-proj-tags';

function mkLog(overrides: Partial<CashFlowLog>): CashFlowLog {
  return {
    id: crypto.randomUUID(),
    date: '2026-11-15',
    yearMonth: '2026-11',
    type: CASHFLOW_TYPES.DAILY_EXPENSE,
    category: '旅遊',
    itemName: '機票',
    amount: 1000,
    currency: 'TWD',
    fxRate: 1,
    twdAmount: 1000,
    source: '手機記帳',
    note: '',
    createdAt: '2026-11-15T00:00:00Z',
    updatedAt: '2026-11-15T00:00:00Z',
    ...overrides,
  };
}

describe('#專案標籤：擷取邊界條件', () => {
  it('正確排除純數字、URL anchor、CSS 色碼與獨立色碼，並對大小寫去重', () => {
    expect(extractProjectTags('訂單 #1024 參考 https://a.com#top color:#fff 顏色 #fff 和 #a1b2c3')).toEqual([]);
    expect(extractProjectTags('#2026東京行 吃拉麵 #Tokyo #tokyo (#露營)')).toEqual(['2026東京行', 'Tokyo', '露營']);
    expect(extractProjectTags('備註，#新家裝潢；尾端 #婚禮！')).toEqual(['新家裝潢', '婚禮']);
    expect(extractProjectTags('#000 #cccccc #A1B2C3')).toEqual([]);
  });

  it('恰好由 a–f 組成的英文單字不被誤判為色碼，且長度以 code point 計算', () => {
    expect(extractProjectTags('#bad 心情 #facade 工程 #decade')).toEqual(['bad', 'facade', 'decade']);
    const emojiTag = '🎉'.repeat(20);
    expect(extractProjectTags(`派對 #${emojiTag}`)).toEqual([emojiTag]);
    expect(validateProjectBudgetsInput([{ tag: emojiTag, budgetTwd: 1000, archived: false, note: '' }])).toHaveLength(1);
    expect(validateProjectBudgetsInput([{ tag: 'facade', budgetTwd: 1000, archived: false, note: '' }])).toHaveLength(1);
  });

  it('伺服器驗證拒絕純數字、色碼與超量專案', () => {
    expect(() => validateProjectBudgetsInput([{ tag: '1024', budgetTwd: 1000, archived: false, note: '' }])).toThrow();
    expect(() => validateProjectBudgetsInput([{ tag: 'a1b2c3', budgetTwd: 1000, archived: false, note: '' }])).toThrow();
    const tooMany = Array.from({ length: 51 }, (_, i) => ({ tag: `專案${i}`, budgetTwd: null, archived: false, note: '' }));
    expect(() => validateProjectBudgetsInput(tooMany)).toThrow(/最多 50 筆/);
  });
});

describe('#專案標籤：跨月多幣別與退費沖減', () => {
  it('跨月跨分類彙總、多幣別合計並沖減同標籤其他收入', () => {
    const logs: CashFlowLog[] = [
      mkLog({ date: '2026-09-10', yearMonth: '2026-09', category: '交通', amount: 15000, currency: 'TWD', twdAmount: 15000, note: '#2026東京行 機票' }),
      mkLog({ date: '2026-11-12', yearMonth: '2026-11', category: '餐飲', amount: 10000, currency: 'JPY', fxRate: 0.21, twdAmount: 2100, note: '一蘭 #2026東京行' }),
      mkLog({ date: '2026-11-14', yearMonth: '2026-11', type: CASHFLOW_TYPES.OTHER_INCOME, category: '其他', amount: 2000, currency: 'TWD', twdAmount: 2000, note: '旅伴退費 #2026東京行' }),
      mkLog({ date: '2026-10-01', yearMonth: '2026-10', category: '購物', amount: 3000, currency: 'TWD', twdAmount: 3000, note: '#未設定預算自動歸納' }),
    ];

    const summaries = buildProjectSummaries(logs, [
      { tag: '2026東京行', budgetTwd: 30000, archived: false, note: '五天四夜' },
    ]);

    const tokyo = summaries.find((s) => s.tag === '2026東京行')!;
    expect(tokyo.totalExpenseTwd).toBe(17100);
    expect(tokyo.refundIncomeTwd).toBe(2000);
    expect(tokyo.netSpentTwd).toBe(15100);
    expect(tokyo.remainingTwd).toBe(14900);
    expect(tokyo.dateRange).toEqual({ firstDate: '2026-09-10', lastDate: '2026-11-14' });
    expect(tokyo.byCurrency.map((c) => c.currency)).toEqual(['TWD', 'JPY']);
    expect(summaries.some((s) => s.tag === '未設定預算自動歸納')).toBe(true);
  });

  it('0036 同步 round-trip 正常保存 project_budgets_json', async () => {
    const db = createTestD1();
    const initial = await exportFullSnapshot(db, UID);
    const res = await processSyncRequest(db, UID, {
      since: null,
      clientEpoch: 1,
      mutations: [
        {
          mutationId: 'm-proj-1',
          entity: 'settings',
          op: 'upsert',
          recordId: '1',
          clientTimestamp: '2026-12-05T10:00:00Z',
          baseVersion: initial.settings.version,
          payload: {
            ...initial.settings,
            projectBudgets: [{ tag: '2026東京行', budgetTwd: 50000, archived: false, note: '賞楓' }],
          },
        },
      ],
    });
    expect(res.ackedMutationIds).toContain('m-proj-1');
    const after = await exportFullSnapshot(db, UID);
    expect(after.settings.projectBudgets).toEqual([{ tag: '2026東京行', budgetTwd: 50000, archived: false, note: '賞楓' }]);
  });
});
