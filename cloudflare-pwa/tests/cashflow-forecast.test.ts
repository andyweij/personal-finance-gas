import { describe, expect, it } from 'vitest';
import { buildUpcomingObligations, projectAccountLiquidity, type ForecastInput } from '../shared/cashflowForecast';
import { computeAllSavingsSummary } from '../shared/calculations';
import { computeTransferSourceAmount } from '../shared/currency';
import { buildRecurringItemMonthKey, buildMonthlyDedupKey } from '../shared/recurring';
import { insurancePremiumRecordId } from '../shared/insurance';
import type { AssetItem, CashFlowLog, InstallmentPlan, InsurancePolicy, RecurringItem, SavingsAdjustment, SinkingFundItem } from '../shared/types';

const stamp = '2025-10-01T00:00:00Z';
const today = '2025-12-01';
const bank = (overrides: Partial<AssetItem> = {}): AssetItem => ({
  id: 'bank', itemName: '活存', updateMode: '手動快照', majorType: '資產', subCategory: '活存', liquidity: '高',
  ticker: '', quantityOrAmount: 15000, currency: 'TWD', unitPrice: 1, note: '',
  isLinkedSavings: true, createdAt: stamp, updatedAt: stamp, ...overrides,
});
const card = (overrides: Partial<AssetItem> = {}): AssetItem => bank({
  id: 'card', itemName: '信用卡', quantityOrAmount: 25000, majorType: '負債',
  isLinkedSavings: false, isCreditCard: true, creditBillingDay: 20, creditDueDay: 5, ...overrides,
});
const recurring = (overrides: Partial<RecurringItem> = {}): RecurringItem => ({
  id: 'rent', itemName: '房租', category: '房租', type: '固定支出', amount: 25000, currency: 'TWD',
  cycle: '月繳', billingSpec: '', status: '啟用', postDay: 5, linkedAccountId: 'bank',
  note: '', createdAt: stamp, updatedAt: stamp, ...overrides,
});
const log = (overrides: Partial<CashFlowLog>): CashFlowLog => ({
  id: 'entry', source: '手機記帳', type: '日常花費', category: '其他', itemName: '交易', date: today,
  yearMonth: '2025-12', amount: 100, currency: 'TWD', twdAmount: 100, fxRate: 1,
  note: '', createdAt: stamp, updatedAt: stamp, ...overrides,
});
const plan = (overrides: Partial<InstallmentPlan> = {}): InstallmentPlan => ({
  id: 'plan', ledgerId: 'default', cardAccountId: 'card', itemName: '分期', category: '其他',
  totalAmount: 6000, totalInstallments: 3, postedInstallments: 0, startYm: '2025-12',
  postDay: 10, currency: 'TWD', status: 'active', note: '', createdAt: stamp, updatedAt: stamp, ...overrides,
});
const savingsAdjustment = (overrides: Partial<SavingsAdjustment> = {}): SavingsAdjustment => ({
  id: 'paid', accountId: 'card', date: '2025-11-28', amount: -25000, twdAmount: -25000,
  note: '', createdAt: stamp, updatedAt: stamp, ...overrides,
});
const input = (overrides: Partial<ForecastInput> = {}): ForecastInput => ({
  assetItems: [bank()], cashflowLogs: [], settings: { fxRates: { USD: 32.5, JPY: 0.2 } }, ...overrides,
});
function project(forecast: ForecastInput, date = today) {
  const { accounts } = computeAllSavingsSummary(
    forecast.assetItems, forecast.cashflowLogs, forecast.savingsAdjustments || [], forecast.settings, forecast.ledgerId || 'default'
  );
  return projectAccountLiquidity(buildUpcomingObligations(forecast, date), accounts, forecast.settings);
}

describe('30 天活存水位預測', () => {
  it.each([5, 10])('即使 %s 號入帳後有正餘額，仍找出 5 號扣款當下的差額', (salaryDay) => {
    const forecast = input({
      assetItems: [bank(), card()],
      recurringItems: [recurring({ id: 'salary', itemName: '薪水', type: '固定收入', amount: 50000, postDay: salaryDay })],
    });
    expect(project(forecast)).toEqual([{
      accountId: 'bank', accountName: '活存', currency: 'TWD', currentBalanceNative: 15000,
      upcomingOutflowNative: 25000, upcomingInflowNative: 50000,
      lowestProjectedBalanceNative: -10000, lowestBalanceDate: '2025-12-05', shortfallNative: 10000,
    }]);
  });

  it('外幣帳戶按原幣試算，異幣交易使用設定匯率而不經整數台幣中轉', () => {
    const forecast = input({
      assetItems: [bank({ currency: 'USD', quantityOrAmount: 120 })],
      recurringItems: [recurring({ amount: 25000, currency: 'JPY' })],
    });
    const [result] = project(forecast);
    expect(result).toMatchObject({
      currency: 'USD', currentBalanceNative: 120, upcomingOutflowNative: 153.85, shortfallNative: 33.85,
    });
    expect(computeTransferSourceAmount(33.85, 'TWD', 'USD', forecast.settings)).toBe(1101);
  });

  it('固定收支依月份與月底夾日，已入帳和 legacy 同名紀錄只覆蓋一筆', () => {
    const yearEnd = '2025-12-31';
    const first = recurring({ postDay: 31 });
    const duplicateName = recurring({ id: 'duplicate', amount: 15000, postDay: 31 });
    const forecast = input({
      recurringItems: [first, duplicateName, recurring({ id: 'feb', postDay: 31, cycle: '年繳', billingSpec: '2' })],
      cashflowLogs: [
        log({ recurringDedupKey: buildRecurringItemMonthKey(first.id, '2025-12'), linkedAccountId: 'bank' }),
        log({ id: 'legacy', yearMonth: '2026-01', date: '2026-01-31', source: '自動入帳',
          type: duplicateName.type, itemName: duplicateName.itemName, amount: duplicateName.amount,
          recurringDedupKey: buildMonthlyDedupKey('2026-01', first.type, first.itemName) }),
      ],
    });
    expect(buildUpcomingObligations(forecast, yearEnd, 60).map(({ date, sourceId }) => [date, sourceId])).toEqual([
      ['2025-12-31', 'duplicate'],
      ['2026-01-31', 'rent'],
      ['2026-02-28', 'rent'],
      ['2026-02-28', 'feb'],
      ['2026-02-28', 'duplicate'],
    ]);
  });

  it('綁卡固定支出及分期只在各自的卡費結帳週期計入一次', () => {
    const forecast = input({
      assetItems: [bank(), card()],
      recurringItems: [
        recurring({ id: 'stream', linkedAccountId: 'card', postDay: 14, amount: 500 }),
        recurring({ id: 'afterClose', linkedAccountId: 'card', postDay: 27, amount: 1000 }),
      ],
      installmentPlans: [plan(), plan({ id: 'unlinked', cardAccountId: null })],
      // the Nov statement (due 12/05) is paid, so only this cycle's charges remain
      savingsAdjustments: [savingsAdjustment()],
      cashflowLogs: [log({ linkedAccountId: 'card', date: '2025-12-10', amount: 2000, twdAmount: 2000,
        installmentPlanId: 'plan', installmentSeq: 1, recurringDedupKey: 'inst:plan:1' })],
    });
    const due = buildUpcomingObligations(forecast, '2025-12-11');
    expect(due).toEqual([
      expect.objectContaining({ sourceId: 'card', date: '2026-01-05', amountNative: 2500,
        sourceKind: 'credit_card_due', isEstimate: true, accountId: 'bank' }),
      expect.objectContaining({ sourceId: 'unlinked', date: '2026-01-10', installment: true, amountNative: 2000 }),
    ]);

    const beforePosting = input({ ...forecast, cashflowLogs: [], installmentPlans: [plan()] });
    expect(buildUpcomingObligations(beforePosting, '2025-12-06')).toEqual([
      expect.objectContaining({ sourceId: 'card', amountNative: 2500, date: '2026-01-05', isEstimate: true }),
    ]);
  });

  it('過了繳款日仍未繳的帳單改列今天，帳單提醒仍沿用原繳款日', () => {
    const forecast = input({ assetItems: [bank(), card()] });
    expect(buildUpcomingObligations(forecast, '2025-12-08')[0]).toEqual(expect.objectContaining({
      sourceKind: 'credit_card_due', date: '2025-12-08', amountNative: 25000, isEstimate: false, overdue: true,
    }));
    expect(project(forecast, '2025-12-08')[0]).toEqual(expect.objectContaining({
      lowestProjectedBalanceNative: -10000, lowestBalanceDate: '2025-12-08', shortfallNative: 10000,
    }));
    expect(buildUpcomingObligations({ ...forecast, purpose: 'billAlerts' }, '2025-12-08', 7)).toEqual([]);
  });

  it('已繳清卡費不再排入，預繳餘額可沖抵未結帳估計', () => {
    const forecast = input({
      assetItems: [bank(), card()],
      recurringItems: [recurring({ linkedAccountId: 'card', postDay: 15, amount: 800 })],
      savingsAdjustments: [savingsAdjustment({ amount: -25500, twdAmount: -25500 })],
    });
    expect(buildUpcomingObligations(forecast, '2025-12-06')).toEqual([
      expect.objectContaining({ date: '2026-01-05', isEstimate: true, amountNative: 300 }),
    ]);
    expect(buildUpcomingObligations(forecast, today)).toEqual([]);
  });

  it('貸款於當日納入，只有幣別、日期和金額皆相符才和固定支出合併', () => {
    const loan = bank({ id: 'loan', itemName: '住宅貸款', majorType: '負債', isLinkedSavings: false,
      isAmortizingLoan: true, balanceAnchorDate: '2025-11-15', loanBillingDay: 5, loanMonthlyPayment: 10000 });
    const matching = recurring({ amount: 10100, postDay: 8 });
    const baseline = input({ assetItems: [bank(), loan], recurringItems: [matching] });
    expect(buildUpcomingObligations(baseline, '2025-12-05', 10)).toEqual([
      expect.objectContaining({ sourceId: 'rent', mergedLoanTitle: '住宅貸款', date: '2025-12-08' }),
    ]);
    for (const change of [{ currency: 'USD' }, { amount: 10101 }, { postDay: 9 }, { status: '停用' }]) {
      expect(buildUpcomingObligations({ ...baseline, recurringItems: [{ ...matching, ...change }] }, '2025-12-05', 10))
        .toContainEqual(expect.objectContaining({ sourceId: 'loan', date: '2025-12-05', sourceKind: 'loan_payment' }));
    }
  });

  it('單次固定支出只覆蓋一次貸款月付', () => {
    const loan = bank({ id: 'loan', itemName: '住宅貸款', majorType: '負債', isLinkedSavings: false,
      isAmortizingLoan: true, balanceAnchorDate: '2025-11-15', quantityOrAmount: 42000,
      loanBillingDay: 5, loanMonthlyPayment: 10000 });
    const forecast = input({
      assetItems: [bank(), loan],
      recurringItems: [recurring({ amount: 10000, cycle: '一次性', billingSpec: '' })],
    });
    expect(buildUpcomingObligations(forecast, '2025-12-05', 35)).toEqual([
      expect.objectContaining({ date: '2025-12-05', sourceId: 'rent', mergedLoanTitle: '住宅貸款' }),
      expect.objectContaining({ date: '2026-01-05', sourceId: 'loan' }),
    ]);
  });

  it('無活存只顯示到期時間軸，並隔離其他帳本的預測來源', () => {
    const forecast = input({
      ledgerId: 'travel', assetItems: [bank(), card({ ledgerId: 'travel' }), card({ id: 'other-card' })],
      recurringItems: [recurring(), recurring({ id: 'hotel', ledgerId: 'travel' })],
    });
    expect(buildUpcomingObligations(forecast, today).map(({ sourceId, accountId }) => [sourceId, accountId]))
      .toEqual([['hotel', null], ['card', null]]);
    expect(project(forecast)).toEqual([]);
  });

  it('攤提跨月到期只列一次，優先選預設活存，已連結的繳費排除', () => {
    const sinking: SinkingFundItem = {
      id: 'insurance', itemName: '年繳保費', category: '保費', totalAmount: 9000, months: 2,
      startYm: '2025-12', fundKind: 'save_first', status: '啟用', dueNote: '', note: '', createdAt: stamp, updatedAt: stamp,
    };
    const forecast = input({
      assetItems: [bank(), bank({ id: 'default-bank', isDefaultSavings: true })],
      sinkingItems: [sinking, { ...sinking, id: 'amortize', fundKind: 'amortize' }],
    });
    expect(buildUpcomingObligations(forecast, '2025-12-31')).toEqual([
      expect.objectContaining({ date: '2026-01-01', accountId: 'default-bank', sourceId: 'insurance', amountNative: 9000 }),
    ]);
    expect(buildUpcomingObligations(forecast, '2026-01-10', 60)).toHaveLength(1);
    expect(buildUpcomingObligations({ ...forecast, cashflowLogs: [
      log({ type: '稅金與大額', sinkingItemId: 'insurance', date: '2026-01-10', yearMonth: '2026-01' }),
    ] }, '2026-01-10')).toEqual([]);
  });
});

describe('預估股利（Pkg J1）', () => {
  const stockAsset = (): AssetItem => bank({
    id: 'stock', itemName: '元大台灣50', subCategory: '台股', ticker: '0050', quantityOrAmount: 1000,
    isLinkedSavings: false, unitPrice: 100,
  });
  const dividendTx = {
    id: 'd1', assetId: 'stock', date: '2025-12-10', txType: 'cash_dividend' as const, shares: 0, totalAmount: 800, fee: 0,
    note: '', createdAt: stamp, updatedAt: stamp,
  };
  const withStock = (overrides: Partial<ForecastInput> = {}) => input({
    assetItems: [bank(), stockAsset()], stockTransactions: [{ ...dividendTx, date: '2024-12-10' }], ...overrides,
  });

  it('預設不包含預估股利；開啟後列為預估收入', () => {
    expect(buildUpcomingObligations(withStock(), today).some((o) => o.sourceKind === 'dividend_estimate')).toBe(false);
    const estimates = buildUpcomingObligations(withStock({ includeDividendEstimates: true }), today)
      .filter((o) => o.sourceKind === 'dividend_estimate');
    expect(estimates).toEqual([expect.objectContaining({
      date: '2025-12-10', direction: 'in', isEstimate: true, amountNative: 800, title: '元大台灣50 股利（預估）',
    })]);
  });

  it('預估股利不影響最低餘額', () => {
    const base = project(withStock());
    const withEstimate = project(withStock({ includeDividendEstimates: true }));
    expect(withEstimate).toEqual(base);
  });

  it('帳單提醒用途不含預估股利', () => {
    const list = buildUpcomingObligations(withStock({ includeDividendEstimates: true, purpose: 'billAlerts' }), today);
    expect(list.some((o) => o.sourceKind === 'dividend_estimate')).toBe(false);
  });
});

describe('保費（Pkg F §5.3）', () => {
  const premiumPolicy = (overrides: Partial<InsurancePolicy> = {}): InsurancePolicy => ({
    id: 'pol-1', name: '終身醫療', insurer: '某某人壽', policyType: 'medical', insured: '自己', premium: 12000, currency: 'TWD',
    cycle: 'annual', firstDueDate: '2025-12-10', payYears: 20, maturityDate: null, status: 'active', linkedAssetId: null,
    linkedSinkingId: null, linkedRecurringId: null, linkedAccountId: 'bank', ledgerId: 'default', note: '', remindDaysBefore: 14,
    ...overrides,
  });
  const premiums = (forecast: ForecastInput, date = today, horizon = 30) =>
    buildUpcomingObligations(forecast, date, horizon).filter((o) => o.sourceKind === 'insurance_premium');

  it('直接扣款的保費在到期日列為預估支出，並計入最低餘額', () => {
    const forecast = input({ insurancePolicies: [premiumPolicy()] });
    expect(premiums(forecast)).toEqual([expect.objectContaining({
      date: '2025-12-10', direction: 'out', sourceId: 'pol-1', accountId: 'bank', amountNative: 12000, isEstimate: true, title: '終身醫療',
    })]);
    expect(project(forecast)[0]).toMatchObject({ upcomingOutflowNative: 12000, lowestProjectedBalanceNative: 3000, lowestBalanceDate: '2025-12-10' });
    // 沒有有效扣款帳戶：只在全帳本支出顯示，不影響任何帳戶
    const noAccount = input({ insurancePolicies: [premiumPolicy({ linkedAccountId: 'gone' })] });
    expect(premiums(noAccount)[0].accountId).toBeNull();
    expect(project(noAccount)[0].upcomingOutflowNative).toBe(0);
    // 停效、已繳清或其他帳本的保單不列入
    expect(premiums(input({ insurancePolicies: [premiumPolicy({ status: 'lapsed' }), premiumPolicy({ id: 'p2', status: 'paid_up' }), premiumPolicy({ id: 'p3', ledgerId: 'travel' })] }))).toEqual([]);
  });

  it('刷卡保費併入信用卡帳單，落在帳單繳款日', () => {
    const base = input({ assetItems: [bank(), card({ quantityOrAmount: 0 })] });
    const withPolicy = { ...base, insurancePolicies: [premiumPolicy({ linkedAccountId: 'card' })] };
    expect(premiums(withPolicy, today, 40)).toEqual([]);
    const bill = (f: ForecastInput) => buildUpcomingObligations(f, today, 40)
      .find((o) => o.sourceKind === 'credit_card_due' && o.date === '2026-01-05');
    expect(bill(withPolicy)?.amountNative).toBe((bill(base)?.amountNative ?? 0) + 12000);
  });

  it('手動入帳（任何可見帳本）與同步重送都不重複', () => {
    const recordedId = insurancePremiumRecordId('travel', 'pol-1', '2025-12-10');
    const entry = log({ id: recordedId, type: '稅金與大額', category: '保費', amount: 12000, twdAmount: 12000, ledgerId: 'travel', date: '2025-12-08' });
    const forecast = input({ insurancePolicies: [premiumPolicy()], cashflowLogs: [entry, { ...entry }] });
    expect(premiums(forecast)).toEqual([]);
    // 已刪除的紀錄不算已入帳
    expect(premiums({ ...forecast, cashflowLogs: [{ ...entry, deletedAt: '2025-12-09T00:00:00Z' }] })).toHaveLength(1);
  });

  it('連結的常態收支涵蓋同一期時只列一次；停用或未涵蓋時恢復保單預估', () => {
    const rec = recurring({ id: 'rec-ins', itemName: '醫療險保費', category: '保費', amount: 12000, cycle: '年繳', billingSpec: '12', postDay: 10 });
    const policies = [premiumPolicy({ linkedRecurringId: 'rec-ins' })];
    const covered = buildUpcomingObligations(input({ insurancePolicies: policies, recurringItems: [rec] }), today);
    expect(covered.filter((o) => o.sourceKind === 'insurance_premium')).toEqual([]);
    expect(covered.filter((o) => o.sourceId === 'rec-ins')).toHaveLength(1);
    // 常態收支已自動入帳也算涵蓋
    const posted = log({ id: 'auto', source: '自動入帳', type: '固定支出', itemName: '醫療險保費', recurringDedupKey: buildRecurringItemMonthKey('rec-ins', '2025-12') });
    expect(premiums(input({ insurancePolicies: policies, recurringItems: [rec], cashflowLogs: [posted] }))).toEqual([]);
    // 停用 → 恢復
    expect(premiums(input({ insurancePolicies: policies, recurringItems: [{ ...rec, status: '停用' }] }))).toHaveLength(1);
    // 年繳在其他月份 → 這期未涵蓋，恢復
    expect(premiums(input({ insurancePolicies: policies, recurringItems: [{ ...rec, billingSpec: '6' }] }))).toHaveLength(1);
  });

  it('連結的大額攤提涵蓋同一期時只列一次；兩種連結同時涵蓋時保留常態收支', () => {
    const sinking: SinkingFundItem = {
      id: 'sink-ins', itemName: '年繳保費', category: '保費', totalAmount: 12000, months: 2,
      startYm: '2025-12', fundKind: 'save_first', status: '啟用', dueNote: '', note: '', createdAt: stamp, updatedAt: stamp,
    };
    const policy = premiumPolicy({ firstDueDate: '2026-01-15', linkedSinkingId: 'sink-ins' });
    const day = '2025-12-20';
    const viaSinking = buildUpcomingObligations(input({ insurancePolicies: [policy], sinkingItems: [sinking] }), day);
    expect(viaSinking.map((o) => o.sourceKind)).toEqual(['sinking_due']);
    // 攤提不存在 → 恢復保單預估
    expect(premiums(input({ insurancePolicies: [policy] }), day)).toHaveLength(1);

    const rec = recurring({ id: 'rec-ins', amount: 12000, cycle: '年繳', billingSpec: '1', postDay: 15 });
    const both = buildUpcomingObligations(input({
      insurancePolicies: [{ ...policy, linkedRecurringId: 'rec-ins' }], sinkingItems: [sinking], recurringItems: [rec],
    }), day);
    expect(both.map((o) => [o.sourceKind, o.sourceId])).toEqual([['recurring', 'rec-ins']]);
  });

  it('帳單提醒用途不含保費預估（保費另有自己的提醒）', () => {
    expect(premiums(input({ insurancePolicies: [premiumPolicy()], purpose: 'billAlerts' }))).toEqual([]);
  });
});
