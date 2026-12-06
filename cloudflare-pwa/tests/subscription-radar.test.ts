/**
 * v2.41.0 (Pkg 3): 訂閱雷達、免費試用到期防扣帳保護與 Web Push 推播測試。
 */
import { describe, expect, it } from 'vitest';
import { CASHFLOW_TYPES } from '../shared/constants';
import { collectSubscriptionTrialAlerts, readBillAlertHistory } from '../shared/pushNotifications';
import {
  buildSubscriptionRadar,
  findFirstChargeAfterTrial,
  isTrialConversionCharge,
  shouldSkipRecurringForTrial,
} from '../shared/subscriptionRadar';
import type { RecurringItem } from '../shared/types';
import { runMonthlyRecurringD1 } from '../worker/automation';
import { exportFullSnapshot, processSyncRequest } from '../worker/sync';
import { createTestD1 } from './helpers/mockD1';

const UID = 'u-sub-radar';

function mkRec(overrides: Partial<RecurringItem>): RecurringItem {
  return {
    id: crypto.randomUUID(),
    itemName: 'Netflix',
    category: '影音串流',
    type: CASHFLOW_TYPES.SUBSCRIPTION,
    amount: 390,
    currency: 'TWD',
    cycle: '月繳',
    billingSpec: '',
    postDay: 10,
    status: '啟用',
    note: '',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

describe('訂閱雷達：月均／年化／外幣敏感度', () => {
  it('計算月均、年化、外幣占比與 ±5% 匯率影響', () => {
    const items: RecurringItem[] = [
      mkRec({ itemName: 'Netflix', amount: 390, currency: 'TWD', cycle: '月繳', postDay: 10 }),
      mkRec({ itemName: 'Claude Pro', amount: 20, currency: 'USD', cycle: '月繳', postDay: 12 }),
      mkRec({ itemName: '免費試用工具', amount: 300, currency: 'TWD', cycle: '月繳', postDay: 20, trialEndDate: '2026-12-09' }),
    ];
    const radar = buildSubscriptionRadar(items, { usdTwdRate: 32 }, '2026-12-06');
    expect(radar.activeCount).toBe(3);
    expect(radar.monthlyTotalTwd).toBe(390 + 640 + 300);
    expect(radar.annualTotalTwd).toBe((390 + 640 + 300) * 12);
    expect(radar.fxMonthlyTwd).toBe(640);
    expect(radar.fxSensitivity5PctTwd).toBe(Math.round(640 * 12 * 0.05));
    expect(radar.trials).toHaveLength(1);
    expect(radar.trials[0]).toMatchObject({ daysLeft: 3, status: 'urgent' });
    expect(radar.upcoming14Days.some((u) => u.item.itemName === '免費試用工具' && u.isTrialConversion)).toBe(true);
  });
});

describe('免費試用期保護（automation.ts）', () => {
  it('入帳日早於 trialEndDate 時跳過；月中到期且扣款日在到期日之後（15 號到期、20 號扣款）時 1 號排程照常入帳', async () => {
    expect(shouldSkipRecurringForTrial('2026-12-15', '2026-12-10')).toBe(true);
    expect(shouldSkipRecurringForTrial('2026-12-15', '2026-12-15')).toBe(false);
    expect(shouldSkipRecurringForTrial('2026-12-15', '2026-12-20')).toBe(false);

    const db = createTestD1();
    const initial = await exportFullSnapshot(db, UID);
    await processSyncRequest(db, UID, {
      since: null,
      clientEpoch: 1,
      mutations: [
        {
          mutationId: 'm-rec-skip',
          entity: 'recurring',
          op: 'upsert',
          recordId: 'rec-skip',
          clientTimestamp: '2026-11-20T00:00:00Z',
          isNewRecord: true,
          payload: {
            itemName: '月中才到期（10號扣）',
            category: '軟體',
            type: CASHFLOW_TYPES.SUBSCRIPTION,
            amount: 200,
            currency: 'TWD',
            cycle: '月繳',
            billingSpec: '',
            postDay: 10,
            trialEndDate: '2026-12-15',
            status: '啟用',
            note: '',
          },
        },
        {
          mutationId: 'm-rec-post',
          entity: 'recurring',
          op: 'upsert',
          recordId: 'rec-post',
          clientTimestamp: '2026-11-20T00:00:00Z',
          isNewRecord: true,
          payload: {
            itemName: '月中到期後首扣（20號扣）',
            category: '軟體',
            type: CASHFLOW_TYPES.SUBSCRIPTION,
            amount: 300,
            currency: 'TWD',
            cycle: '月繳',
            billingSpec: '',
            postDay: 20,
            trialEndDate: '2026-12-15',
            status: '啟用',
            note: '',
          },
        },
      ],
    });

    const res = await runMonthlyRecurringD1(db, UID, 2026, 12);
    expect(res.insertedCount).toBe(1);
    const snap = await exportFullSnapshot(db, UID);
    const postedNames = snap.cashflowLogs.filter((l) => !l.deletedAt).map((l) => l.itemName);
    expect(postedNames).toEqual(['月中到期後首扣（20號扣）']);
  });
});

describe('免費試用推播提醒（pushNotifications.ts）', () => {
  it('於到期前 3 天與前 1 天觸發，鎖屏文案不含金額，並通過去重白名單', () => {
    const items = [
      mkRec({ id: 'r1', itemName: 'YouTube Premium 399', trialEndDate: '2026-12-09' }), // daysLeft = 3
      mkRec({ id: 'r2', itemName: 'Spotify', trialEndDate: '2026-12-07' }), // daysLeft = 1
      mkRec({ id: 'r3', itemName: 'iCloud', trialEndDate: '2026-12-12' }), // daysLeft = 6 -> skip
    ];
    const alerts = collectSubscriptionTrialAlerts(items, '2026-12-06');
    expect(alerts.map((a) => a.key)).toEqual(['trial:r1:2026-12-09:-3', 'trial:r2:2026-12-07:-1']);
    for (const a of alerts) {
      expect(a.payload.body).not.toMatch(/399/);
    }
    const hist = readBillAlertHistory(JSON.stringify({ 'trial:r1:2026-12-09:-3': '2026-12-06' }), '2026-12-06');
    expect(hist.has('trial:r1:2026-12-09:-3')).toBe(true);
  });
});

describe('試用轉正首扣：只標記第一筆', () => {
  it('只有試用期滿後的第一筆扣款標記為首扣，之後各期不再標記', () => {
    const item = mkRec({ cycle: '月繳', postDay: 20, trialEndDate: '2026-10-15' });
    expect(findFirstChargeAfterTrial(item)).toBe('2026-10-20');
    expect(isTrialConversionCharge(item, '2026-10-20')).toBe(true);
    expect(isTrialConversionCharge(item, '2026-11-20')).toBe(false);
    expect(isTrialConversionCharge(item, '2026-12-20')).toBe(false);

    const earlyPost = mkRec({ cycle: '月繳', postDay: 5, trialEndDate: '2026-10-15' });
    expect(findFirstChargeAfterTrial(earlyPost)).toBe('2026-11-05');

    const radar = buildSubscriptionRadar([item], { usdTwdRate: 32 }, '2026-12-10');
    expect(radar.upcoming14Days).toHaveLength(1);
    expect(radar.upcoming14Days[0]).toMatchObject({ date: '2026-12-20', isTrialConversion: false });
  });
});
