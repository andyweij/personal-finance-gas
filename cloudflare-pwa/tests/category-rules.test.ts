/**
 * v2.50.0 (Pkg B): 記帳自動分類規則單元、驗證與 Worker + D1 同步測試。
 */
import { describe, expect, it } from 'vitest';
import {
  CATEGORY_RULES_MAX,
  matchCategoryRule,
  normalizeForMatch,
  suggestRuleCandidatesFromLogs,
  suggestRulesFromLogs,
} from '../shared/categoryRules';
import { ALL_CASHFLOW_TYPES, CASHFLOW_TYPES } from '../shared/constants';
import type { CashFlowLog, CategoryRule } from '../shared/types';
import {
  getEffectiveCategoriesForType,
  normalizeCategoryRules,
  validateCategoryRulesInput,
} from '../shared/validation';
import { exportFullSnapshot, importFullSnapshot, processSyncRequest } from '../worker/sync';
import { createTestD1 } from './helpers/mockD1';

const UID = 'u-cat-rules';

function buildCats(custom?: Record<string, string[]>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const t of ALL_CASHFLOW_TYPES) out[t] = getEffectiveCategoriesForType(t, custom);
  return out;
}

function mkRule(overrides: Partial<CategoryRule> = {}): CategoryRule {
  return {
    id: crypto.randomUUID(),
    keyword: '全聯',
    field: 'any',
    type: CASHFLOW_TYPES.DAILY_EXPENSE,
    category: '日用品',
    enabled: true,
    ...overrides,
  };
}

function mkLog(overrides: Partial<CashFlowLog> = {}): CashFlowLog {
  return {
    id: crypto.randomUUID(),
    date: '2026-12-05',
    yearMonth: '2026-12',
    type: CASHFLOW_TYPES.DAILY_EXPENSE,
    category: '日用品',
    itemName: '全聯',
    amount: 250,
    currency: 'TWD',
    fxRate: 1,
    twdAmount: 250,
    source: '手機記帳',
    note: '',
    createdAt: '2026-12-05T00:00:00Z',
    updatedAt: '2026-12-05T00:00:00Z',
    ...overrides,
  };
}

describe('v2.50.0 自動分類規則比對引擎（shared/categoryRules.ts）', () => {
  const cats = buildCats();

  it('支援大小寫不敏感與全半形正規化（NFKC）', () => {
    expect(normalizeForMatch('  ＵＢＥＲ ＥＡＴＳ  ')).toBe('uber eats');
    expect(normalizeForMatch('７－１１')).toBe('7-11');

    const rules = [mkRule({ keyword: 'Uber Eats', category: '餐飲' })];
    const hit = matchCategoryRule(rules, { itemName: 'ＵＢＥＲ　ＥＡＴＳ 午餐' }, cats);
    expect(hit).not.toBeNull();
    expect(hit!.category).toBe('餐飲');
  });

  it('尊重 field（any / itemName / note）與 storeName，且順序即優先序', () => {
    const r1 = mkRule({ id: 'r1', keyword: '星巴克', field: 'itemName', category: '餐飲' });
    const r2 = mkRule({ id: 'r2', keyword: '星巴克', field: 'any', category: '娛樂' });
    const r3 = mkRule({ id: 'r3', keyword: '捷運', field: 'note', category: '交通' });
    const r4 = mkRule({ id: 'r4', keyword: '全聯', field: 'any', category: '日用品', renameTo: '全聯' });

    // r1 排在 r2 前面 → r1 優先命中
    expect(matchCategoryRule([r1, r2], { itemName: '星巴克拿鐵' }, cats)?.rule.id).toBe('r1');
    // r1 只比對 itemName，出現在 note 時交由 r2 命中
    expect(matchCategoryRule([r1, r2], { itemName: '下午茶', note: '星巴克買一送一' }, cats)?.rule.id).toBe('r2');
    // r3 只比對 note
    expect(matchCategoryRule([r3], { itemName: '捷運儲值', note: '' }, cats)).toBeNull();
    expect(matchCategoryRule([r3], { itemName: '悠遊卡', note: '捷運通勤' }, cats)?.category).toBe('交通');
    // field: 'any' 比對發票 storeName 並套用 renameTo
    const hitStore = matchCategoryRule(
      [r4],
      { itemName: '鮮奶', storeName: '全聯實業股份有限公司台北長安店' },
      cats
    );
    expect(hitStore?.category).toBe('日用品');
    expect(hitStore?.itemName).toBe('全聯');
  });

  it('輸入有 type 時只套用相同 type 的規則；停用或失效分類自動略過', () => {
    const expenseRule = mkRule({ id: 'exp', keyword: '獎金', type: CASHFLOW_TYPES.DAILY_EXPENSE, category: '娛樂' });
    const incomeRule = mkRule({ id: 'inc', keyword: '獎金', type: CASHFLOW_TYPES.OTHER_INCOME, category: '獎金' });
    const disabledRule = mkRule({ id: 'dis', keyword: '星巴克', enabled: false, category: '娛樂' });
    const invalidCatRule = mkRule({ id: 'inv', keyword: '星巴克', category: '已刪除的自訂分類' });
    const fallbackRule = mkRule({ id: 'ok', keyword: '星巴克', category: '餐飲' });

    expect(
      matchCategoryRule([expenseRule, incomeRule], { itemName: '年終獎金', type: CASHFLOW_TYPES.OTHER_INCOME }, cats)?.rule.id
    ).toBe('inc');
    expect(
      matchCategoryRule([expenseRule], { itemName: '年終獎金', type: CASHFLOW_TYPES.OTHER_INCOME }, cats)
    ).toBeNull();

    const hit = matchCategoryRule([disabledRule, invalidCatRule, fallbackRule], { itemName: '星巴克' }, cats);
    expect(hit?.rule.id).toBe('ok');
  });

  it('suggestRulesFromLogs 依 ≥ 3 次與 ≥ 80% 一致性門檻產生建議，排除既有規則與已刪除紀錄', () => {
    const logs: CashFlowLog[] = [
      // 全聯：5 次中 4 次日用品（80%）→ 命中
      mkLog({ itemName: '全聯', category: '日用品' }),
      mkLog({ itemName: '全聯', category: '日用品' }),
      mkLog({ itemName: '全聯', category: '日用品' }),
      mkLog({ itemName: '全聯', category: '日用品' }),
      mkLog({ itemName: '全聯', category: '餐飲' }),
      // 星巴克：4 次中 2 次餐飲、2 次娛樂（50% < 80%）→ 排除
      mkLog({ itemName: '星巴克', category: '餐飲' }),
      mkLog({ itemName: '星巴克', category: '餐飲' }),
      mkLog({ itemName: '星巴克', category: '娛樂' }),
      mkLog({ itemName: '星巴克', category: '娛樂' }),
      // 7-11：僅 2 次（< 3 次）→ 排除
      mkLog({ itemName: '7-11', category: '餐飲' }),
      mkLog({ itemName: '7-11', category: '餐飲' }),
      mkLog({ itemName: '7-11', category: '餐飲', deletedAt: '2026-12-06T00:00:00Z' }),
      // 餐飲：品名與分類相同 → 排除
      mkLog({ itemName: '餐飲', category: '餐飲' }),
      mkLog({ itemName: '餐飲', category: '餐飲' }),
      mkLog({ itemName: '餐飲', category: '餐飲' }),
      // 捷運：已有規則 → 排除
      mkLog({ itemName: '捷運', category: '交通' }),
      mkLog({ itemName: '捷運', category: '交通' }),
      mkLog({ itemName: '捷運', category: '交通' }),
    ];

    const existing = [mkRule({ keyword: '捷運', category: '交通' })];
    const candidates = suggestRuleCandidatesFromLogs(logs, existing, { categoriesByType: cats });
    expect(candidates).toHaveLength(1);
    expect(candidates[0].rule.keyword).toBe('全聯');
    expect(candidates[0].rule.category).toBe('日用品');
    expect(candidates[0].totalCount).toBe(5);
    expect(candidates[0].matchedCount).toBe(4);
    expect(suggestRulesFromLogs(logs, existing, { categoriesByType: cats })).toHaveLength(1);
  });
});

describe('v2.50.0 自動分類規則驗證（shared/validation.ts）', () => {
  it('拒絕超過 100 條、超長關鍵字、非法 type／category、重複 id', () => {
    const overMax = Array.from({ length: CATEGORY_RULES_MAX + 1 }, (_, i) =>
      mkRule({ id: `r-${i}`, keyword: `k${i}` })
    );
    expect(() => validateCategoryRulesInput(overMax)).toThrow(/最多 100 條/);

    expect(() => validateCategoryRulesInput([mkRule({ keyword: '' })])).toThrow(/關鍵字長度/);
    expect(() => validateCategoryRulesInput([mkRule({ keyword: 'a'.repeat(41) })])).toThrow(/關鍵字長度/);
    expect(() => validateCategoryRulesInput([mkRule({ renameTo: 'b'.repeat(41) })])).toThrow(/改名長度/);
    expect(() => validateCategoryRulesInput([mkRule({ type: '不存在類型' })])).toThrow(/交易類型無效/);
    expect(() => validateCategoryRulesInput([mkRule({ category: '不存在分類' })])).toThrow(/不存在於/);
    expect(() =>
      validateCategoryRulesInput([mkRule({ id: 'dup', keyword: 'a' }), mkRule({ id: 'dup', keyword: 'b' })])
    ).toThrow(/ID 重複/);

    // 自訂分類可通過驗證
    const validCustom = validateCategoryRulesInput(
      [mkRule({ id: 'c1', keyword: '貓砂', category: '寵物' })],
      { [CASHFLOW_TYPES.DAILY_EXPENSE]: ['寵物'] }
    );
    expect(validCustom).toHaveLength(1);
    expect(validCustom[0].category).toBe('寵物');
  });

  it('normalizeCategoryRules 對損毀資料容錯丟棄不拋錯', () => {
    expect(normalizeCategoryRules('not-json')).toEqual([]);
    const normalized = normalizeCategoryRules([
      null,
      { id: '', keyword: 'x', type: CASHFLOW_TYPES.DAILY_EXPENSE, category: '餐飲' },
      { id: 'ok1', keyword: '全聯', field: 'any', type: CASHFLOW_TYPES.DAILY_EXPENSE, category: '日用品', enabled: true },
      { id: 'ok1', keyword: '重複id', type: CASHFLOW_TYPES.DAILY_EXPENSE, category: '餐飲' },
      { id: 'badType', keyword: 'x', type: '不存在', category: '餐飲' },
    ]);
    expect(normalized).toHaveLength(1);
    expect(normalized[0].id).toBe('ok1');
  });
});

describe('v2.50.0 Worker + D1 同步與 0037 向後相容', () => {
  it('未升級資料庫（缺少 0037）：沒有規則時同步成功，有規則時回傳友善錯誤', async () => {
    const oldDb = createTestD1({ stopBefore: '0037' });
    const initial = await exportFullSnapshot(oldDb, UID);

    // 沒有規則 → 靜默略過欄位，同步成功
    const okRes = await processSyncRequest(oldDb, UID, {
      since: null,
      clientEpoch: 1,
      mutations: [
        {
          mutationId: 'm-empty-rules',
          entity: 'settings',
          op: 'upsert',
          recordId: '1',
          clientTimestamp: '2026-12-05T10:00:00Z',
          baseVersion: initial.settings.version,
          payload: { ...initial.settings, monthlyDailyBudget: 25000, categoryRules: [] },
        },
      ],
    });
    expect(okRes.ackedMutationIds).toContain('m-empty-rules');
    expect(okRes.rejected).toHaveLength(0);

    // 有規則 → 友善拒絕訊息
    const latest = await exportFullSnapshot(oldDb, UID);
    const failRes = await processSyncRequest(oldDb, UID, {
      since: null,
      clientEpoch: 1,
      mutations: [
        {
          mutationId: 'm-has-rules',
          entity: 'settings',
          op: 'upsert',
          recordId: '1',
          clientTimestamp: '2026-12-05T10:01:00Z',
          baseVersion: latest.settings.version,
          payload: {
            ...latest.settings,
            categoryRules: [mkRule({ id: 'r-old', keyword: '全聯', category: '日用品' })],
          },
        },
      ],
    });
    expect(failRes.rejected).toHaveLength(1);
    expect(failRes.rejected[0].reason).toContain('自動分類規則');
  });

  it('已升級資料庫（0037）：讀寫往返一致、舊版客戶端不送欄位保留伺服器資料、並發修改產生衝突', async () => {
    const db = createTestD1();
    const initial = await exportFullSnapshot(db, UID);
    const rule = mkRule({ id: 'r-px', keyword: '全聯', category: '日用品', renameTo: '全聯' });

    // 裝置 A 寫入規則
    const r1 = await processSyncRequest(db, UID, {
      since: null,
      clientEpoch: 1,
      mutations: [
        {
          mutationId: 'm-a1',
          entity: 'settings',
          op: 'upsert',
          recordId: '1',
          clientTimestamp: '2026-12-05T10:00:00Z',
          baseVersion: initial.settings.version,
          payload: { ...initial.settings, categoryRules: [rule] },
        },
      ],
    });
    expect(r1.ackedMutationIds).toContain('m-a1');
    const afterA = await exportFullSnapshot(db, UID);
    expect(afterA.settings.categoryRules).toEqual([rule]);

    // 裝置 B 使用過期 baseVersion 同時修改規則 → 產生樂觀鎖衝突
    const conflictRes = await processSyncRequest(db, UID, {
      since: null,
      clientEpoch: 1,
      mutations: [
        {
          mutationId: 'm-b-conflict',
          entity: 'settings',
          op: 'upsert',
          recordId: '1',
          clientTimestamp: '2026-12-05T10:00:30Z',
          baseVersion: initial.settings.version,
          payload: { ...initial.settings, categoryRules: [mkRule({ id: 'r-sb', keyword: '星巴克', category: '餐飲' })] },
        },
      ],
    });
    expect(conflictRes.conflicts).toHaveLength(1);
    expect(conflictRes.conflicts?.[0].entity).toBe('settings');

    // 舊版客戶端更新預算但未帶 categoryRules 欄位 → 保留伺服器上的規則
    const { categoryRules: _omit, ...legacyPayload } = afterA.settings;
    const legacyRes = await processSyncRequest(db, UID, {
      since: null,
      clientEpoch: 1,
      mutations: [
        {
          mutationId: 'm-legacy',
          entity: 'settings',
          op: 'upsert',
          recordId: '1',
          clientTimestamp: '2026-12-05T10:02:00Z',
          baseVersion: afterA.settings.version,
          payload: { ...legacyPayload, monthlyDailyBudget: 30000 },
        },
      ],
    });
    expect(legacyRes.ackedMutationIds).toContain('m-legacy');
    const afterLegacy = await exportFullSnapshot(db, UID);
    expect(afterLegacy.settings.categoryRules).toEqual([rule]);

    // JSON 備份還原（merge 保留、replace 覆蓋）
    await importFullSnapshot(db, UID, { settings: { ...afterLegacy.settings, monthlyDailyBudget: 32000, categoryRules: undefined } }, 'merge');
    expect((await exportFullSnapshot(db, UID)).settings.categoryRules).toEqual([rule]);

    const importedRule = mkRule({ id: 'r-imp', keyword: '屈臣氏', category: '日用品' });
    await importFullSnapshot(db, UID, { settings: { ...afterLegacy.settings, categoryRules: [importedRule] } }, 'replace');
    expect((await exportFullSnapshot(db, UID)).settings.categoryRules).toEqual([importedRule]);
  });

  it('JSON 備份還原遇到分類已被刪除的失效規則時，replace 與 merge 模式皆可成功還原並保留規則', async () => {
    const db = createTestD1();
    const initial = await exportFullSnapshot(db, UID);

    // 先建立自訂分類「寵物」與對應規則，之後備份檔裡「寵物」分類已被移除
    const invalidatedRule = mkRule({
      id: 'r-pet-invalidated',
      keyword: '寵物店',
      type: CASHFLOW_TYPES.DAILY_EXPENSE,
      category: '寵物',
    });
    const validRule = mkRule({
      id: 'r-valid',
      keyword: '全聯',
      type: CASHFLOW_TYPES.DAILY_EXPENSE,
      category: '日用品',
    });

    // 1. replace 模式：customCategories 為 {}，但仍含指向「寵物」的失效規則 → 不得拋錯，完整還原
    await importFullSnapshot(
      db,
      UID,
      {
        settings: {
          ...initial.settings,
          customCategories: {},
          categoryRules: [invalidatedRule, validRule],
        },
      },
      'replace'
    );
    const afterReplace = await exportFullSnapshot(db, UID);
    expect(afterReplace.settings.categoryRules).toEqual([invalidatedRule, validRule]);

    // 2. merge 模式：同樣不得拋錯，且規則完整保留
    await importFullSnapshot(
      db,
      UID,
      {
        settings: {
          ...afterReplace.settings,
          customCategories: {},
          categoryRules: [invalidatedRule],
        },
      },
      'merge'
    );
    const afterMerge = await exportFullSnapshot(db, UID);
    expect(afterMerge.settings.categoryRules).toEqual([invalidatedRule]);
  });
});
