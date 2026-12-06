/**
 * v2.42.0 (Pkg 4): 刷卡選卡小幫手與回饋上限追蹤測試。
 */
import { describe, expect, it } from 'vitest';
import {
  computeCardRuleUsage,
  computeRuleSpendCap,
  recommendCreditCards,
  validateCardPerksInput,
} from '../shared/cardPerks';
import { CASHFLOW_TYPES } from '../shared/constants';
import type { AssetItem, CardPerkRule, CashFlowLog } from '../shared/types';
import { exportFullSnapshot, processSyncRequest } from '../worker/sync';
import { createTestD1 } from './helpers/mockD1';

const UID = 'u-card-perks';

function mkCard(id: string, name: string, billingDay: number, dueDay: number, cardPerks: CardPerkRule[] | null): AssetItem {
  return {
    id,
    updateMode: '手動快照',
    majorType: '負債',
    subCategory: '信用卡',
    liquidity: '負債',
    itemName: name,
    ticker: '',
    quantityOrAmount: 0,
    currency: 'TWD',
    unitPrice: 1,
    note: '',
    isCreditCard: true,
    creditBillingDay: billingDay,
    creditDueDay: dueDay,
    cardPerks,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  };
}

function mkLog(cardId: string, date: string, category: string, itemName: string, amount: number): CashFlowLog {
  return {
    id: crypto.randomUUID(),
    date,
    yearMonth: date.slice(0, 7),
    type: CASHFLOW_TYPES.DAILY_EXPENSE,
    category,
    itemName,
    amount,
    currency: 'TWD',
    fxRate: 1,
    twdAmount: amount,
    source: '手機記帳',
    note: '',
    linkedAccountId: cardId,
    createdAt: `${date}T00:00:00Z`,
    updatedAt: `${date}T00:00:00Z`,
  };
}

describe('刷卡選卡小幫手：上限反推與週期切分', () => {
  it('reward 上限自動反推刷卡封頂額，並支援結帳週期與日曆月切分', () => {
    const rule: CardPerkRule = {
      id: 'r1',
      label: '網購',
      ratePct: 3,
      matchCategories: ['購物'],
      matchKeywords: ['蝦皮'],
      capMode: 'reward',
      capAmount: 300, // 300 / 0.03 = 10,000
      periodMode: 'statement',
    };
    expect(computeRuleSpendCap(rule)).toBe(10000);

    const card = mkCard('c1', '玉山卡', 10, 25, [
      rule,
      { id: 'r2', label: '餐飲日曆月', ratePct: 5, matchCategories: ['餐飲'], matchKeywords: [], capMode: 'spend', capAmount: 2000, periodMode: 'calendar_month' },
    ]);
    // today = 2026-12-06 -> statement unbilled window is 2026-11-11 .. 2026-12-10; calendar month is 2026-12-01 .. 2026-12-31
    const logs = [
      mkLog('c1', '2026-11-20', '購物', '蝦皮', 4000), // 落在結帳週期內
      mkLog('c1', '2026-11-25', '餐飲', '聚餐', 1500), // 上個月，不計入 12 月日曆月
      mkLog('c1', '2026-12-02', '餐飲', '拉麵', 500),  // 落在 12 月日曆月內
    ];
    const usage = computeCardRuleUsage(card, logs, '2026-12-06', { usdTwdRate: 32 });
    expect(usage.rules[0].usedSpendNative).toBe(4000);
    expect(usage.rules[0].remainingSpendNative).toBe(6000);
    expect(usage.rules[1].usedSpendNative).toBe(500);
    expect(usage.rules[1].remainingSpendNative).toBe(1500);
  });

  it('部分超額計算混合回饋、滿額退回保底、平手時以免息期最長優先', () => {
    const cardA = mkCard('cA', '高回饋快滿卡', 15, 1, [
      { id: 'a1', label: '網購', ratePct: 5, matchCategories: ['購物'], matchKeywords: [], capMode: 'spend', capAmount: 1000, periodMode: 'calendar_month' },
      { id: 'a0', label: '保底', ratePct: 1, matchCategories: [], matchKeywords: [], capMode: 'none', capAmount: null, periodMode: 'calendar_month' },
    ]);
    const cardB = mkCard('cB', '穩定3%卡', 5, 20, [
      { id: 'b1', label: '網購', ratePct: 3, matchCategories: ['購物'], matchKeywords: [], capMode: 'none', capAmount: null, periodMode: 'calendar_month' },
    ]);
    // cardA 已刷 800（剩 200 享 5%，超過 800 享 1% -> 200*5% + 800*1% = 18元 = 1.8%）；cardB 全額 3% = 30元 -> 應推 cardB
    const recs = recommendCreditCards(
      { category: '購物', itemName: '耳機', note: '', amountNative: 1000, currency: 'TWD', dateYmd: '2026-12-06' },
      [cardA, cardB],
      [mkLog('cA', '2026-12-02', '購物', '書', 800)],
      { usdTwdRate: 32 }
    );
    expect(recs[0].card.id).toBe('cB');
    expect(recs[0].estimatedRewardTwd).toBe(30);
    expect(recs[1].card.id).toBe('cA');
    expect(recs[1].willExceedCapBy).toBe(800);
    expect(recs[1].estimatedRewardTwd).toBe(18);
    expect(recs[1].effectiveRatePct).toBe(1.8);

    // 若 cardA 已完全刷滿 1000 -> cappedOut = true，退回保底 1%
    const recsCapped = recommendCreditCards(
      { category: '購物', itemName: '耳機', note: '', amountNative: 500, currency: 'TWD', dateYmd: '2026-12-06' },
      [cardA],
      [mkLog('cA', '2026-12-02', '購物', '書', 1000)],
      { usdTwdRate: 32 }
    );
    expect(recsCapped[0].cappedOut).toBe(true);
    expect(recsCapped[0].effectiveRatePct).toBe(1);

    // 平手時（兩張皆未設規則）依免息期最長優先：今天 12/06，剛在 12/05 結帳的卡免息期比 12/10 結帳的卡更長
    const cardJustClosed = mkCard('c1', '剛結帳卡', 5, 20, null);
    const cardClosingSoon = mkCard('c2', '快結帳卡', 10, 25, null);
    const tieRecs = recommendCreditCards(
      { category: '餐飲', itemName: '午餐', note: '', amountNative: 200, currency: 'TWD', dateYmd: '2026-12-06' },
      [cardClosingSoon, cardJustClosed],
      [],
      { usdTwdRate: 32 }
    );
    expect(tieRecs[0].card.id).toBe('c1');
    expect(tieRecs[0].daysToDue).toBeGreaterThan(tieRecs[1].daysToDue);
  });

  it('特定通路超過封頂的部分改計入保底規則額度，且退回保底時受保底剩餘額度限制', () => {
    const card = mkCard('cC', '雙上限卡', 31, 15, [
      { id: 'c1', label: '網購', ratePct: 5, matchCategories: ['購物'], matchKeywords: [], capMode: 'spend', capAmount: 5000, periodMode: 'calendar_month' },
      { id: 'c0', label: '保底', ratePct: 1, matchCategories: [], matchKeywords: [], capMode: 'spend', capAmount: 10000, periodMode: 'calendar_month' },
    ]);
    // 網購刷 20,000：5,000 享 5%，其餘 15,000 只享保底 -> 保底額度 10,000 已用完
    const logs = [mkLog('cC', '2026-12-02', '購物', '筆電', 20000)];
    const usage = computeCardRuleUsage(card, logs, '2026-12-06', { usdTwdRate: 32 });
    expect(usage.rules[0]).toMatchObject({ usedSpendNative: 5000, remainingSpendNative: 0, isCappedOut: true });
    expect(usage.rules[1]).toMatchObject({ usedSpendNative: 15000, remainingSpendNative: 0, isCappedOut: true });

    const recs = recommendCreditCards(
      { category: '購物', itemName: '耳機', note: '', amountNative: 1000, currency: 'TWD', dateYmd: '2026-12-06' },
      [card],
      logs,
      { usdTwdRate: 32 }
    );
    expect(recs[0]).toMatchObject({ cappedOut: true, estimatedRewardTwd: 0, effectiveRatePct: 0 });

    // 保底尚餘 300：退回保底只有 300 享 1%
    const partial = recommendCreditCards(
      { category: '購物', itemName: '耳機', note: '', amountNative: 1000, currency: 'TWD', dateYmd: '2026-12-06' },
      [card],
      [mkLog('cC', '2026-12-02', '購物', '筆電', 5000), mkLog('cC', '2026-12-03', '日用', '雜貨', 9700)],
      { usdTwdRate: 32 }
    );
    expect(partial[0]).toMatchObject({ cappedOut: true, estimatedRewardTwd: 3, effectiveRatePct: 0.3 });
  });

  it('驗證規則上限、非信用卡清除 cardPerks，並通過 0036 D1 同步 round-trip', async () => {
    expect(validateCardPerksInput([{ id: '1', label: '保底', ratePct: 1, matchCategories: [], matchKeywords: [], capMode: 'none', capAmount: null, periodMode: 'statement' }], false)).toBeNull();
    const tooMany = Array.from({ length: 16 }, (_, i) => ({
      id: `r${i}`, label: `規則${i}`, ratePct: 1, matchCategories: [], matchKeywords: [], capMode: 'none', capAmount: null, periodMode: 'statement',
    }));
    expect(() => validateCardPerksInput(tooMany, true)).toThrow(/最多設定 15 條/);

    const db = createTestD1();
    const initial = await exportFullSnapshot(db, UID);
    const perks: CardPerkRule[] = [
      { id: 'p1', label: 'LINE Pay', ratePct: 3.8, matchCategories: ['餐飲'], matchKeywords: ['LINE Pay'], capMode: 'reward', capAmount: 500, periodMode: 'statement' },
    ];
    const res = await processSyncRequest(db, UID, {
      since: null,
      clientEpoch: 1,
      mutations: [
        {
          mutationId: 'm-cc-1',
          entity: 'asset',
          op: 'upsert',
          recordId: 'cc-1',
          clientTimestamp: '2026-12-06T00:00:00Z',
          isNewRecord: true,
          payload: {
            updateMode: '手動快照',
            majorType: '負債',
            subCategory: '信用卡',
            liquidity: '負債',
            itemName: '台新 GOGO',
            quantityOrAmount: 0,
            currency: 'TWD',
            unitPrice: 1,
            isCreditCard: true,
            creditBillingDay: 12,
            creditDueDay: 27,
            cardPerks: perks,
          },
        },
      ],
    });
    expect(res.ackedMutationIds).toContain('m-cc-1');
    const after = await exportFullSnapshot(db, UID);
    const saved = after.assetItems.find((a) => a.id === 'cc-1');
    expect(saved?.cardPerks).toEqual(perks);
  });
});
