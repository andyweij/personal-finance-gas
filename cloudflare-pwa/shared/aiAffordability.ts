import { computeBudgetUsage, resolveLedgerBudgetScope } from './budget';
import {
  aggregatePeriodMetrics, computeAllSavingsSummary, computeEmergencyMonths, computeNetWorthSummary,
  computeSinkingReserveForMonth, getEffectiveLedgerId,
} from './calculations';
import { buildUpcomingObligations, projectAccountLiquidity, type UpcomingObligation } from './cashflowForecast';
import { CASHFLOW_TYPES, DEFAULT_LEDGER_ID, WEBAPP_CATEGORY_MAP } from './constants';
import { computeInstallmentScheduleAmounts, getInstallmentEntryDate } from './creditCard';
import { getCurrencyDecimals, isSupportedCurrency, resolveFxRate } from './currency';
import { addDaysYmd, remainingDaysInMonth } from './dates';
import { roundTo } from './format';
import { GOAL_MAX_PROJECTION_MONTHS, estimateTrailingMonthlyMetrics, evaluateFinancialGoal, projectMonthsToTarget, type FinancialGoalProgress } from './goals';
import type { PetTalkStyle } from './aiPetTalk';
import type { FinanceSnapshot, Ledger } from './types';

export const AFFORDABILITY_TERMS = [1, 3, 6, 12] as const;
export type AffordabilityTerm = (typeof AFFORDABILITY_TERMS)[number];
export const AFFORDABILITY_CATEGORIES = WEBAPP_CATEGORY_MAP[CASHFLOW_TYPES.DAILY_EXPENSE];
const CHOICES = ['buy_now', 'installments', 'next_month', 'save_for_goal'] as const;
export type AffordabilityChoice = (typeof CHOICES)[number];

interface AffordabilityMetrics {
  budgetRemainingTwd: number | null;
  dailyAvailableTwd: number | null;
  lowestSavingsNative: number | null;
  emergencyMonths: number | null;
  goalMonths: Array<number | null>;
}

export interface AffordabilityScenario extends AffordabilityMetrics {
  term: AffordabilityTerm;
  firstPaymentNative: number;
}

export interface AffordabilityResult {
  before: AffordabilityMetrics;
  scenarios: AffordabilityScenario[];
  savingsAccountId: string | null;
  savingsCurrency: string | null;
  goalNames: string[];
}

function projectGoalAfterPurchase(goal: FinancialGoalProgress, paymentsTwd: number[]): number | null {
  const returnPct = Math.max(0, goal.goal.expectedAnnualReturnPct || 0);
  let balance = goal.currentAmountTwd - paymentsTwd[0];
  if (balance >= goal.targetAmountTwd) return 0;
  // The first payment comes out today. Future payments reduce the corresponding month's contribution.
  for (let month = 1; month < paymentsTwd.length; month++) {
    balance = balance * (1 + returnPct / 1200) + goal.monthlyContributionTwd - paymentsTwd[month];
    if (balance >= goal.targetAmountTwd - 1e-6) return month;
  }
  const elapsed = paymentsTwd.length - 1;
  const projected = projectMonthsToTarget(
    balance, goal.targetAmountTwd, goal.monthlyContributionTwd, returnPct, GOAL_MAX_PROJECTION_MONTHS - elapsed
  ).months;
  return projected === null ? null : elapsed + projected;
}

/** No data is written. All plans assume zero fees/interest and the first debit today. */
export function computeAffordability(
  snapshot: FinanceSnapshot, ledger: Ledger, today: string,
  purchase: { amount: number; currency: string; terms: AffordabilityTerm[] }
): AffordabilityResult {
  if (!isSupportedCurrency(purchase.currency) || !Number.isFinite(purchase.amount) || purchase.amount <= 0
    || purchase.amount > 999_999_999) throw new Error('請輸入有效的消費金額與幣別。');
  const amount = roundTo(purchase.amount, getCurrencyDecimals(purchase.currency));
  if (amount <= 0) throw new Error('消費金額需達該幣別的最小單位。');
  const terms = AFFORDABILITY_TERMS.filter((term) => purchase.terms.includes(term));
  if (!terms.length) throw new Error('請至少選擇一種付款方案。');
  const ym = today.slice(0, 7);
  const days = remainingDaysInMonth(ym, today);
  if (!days) throw new Error('無法確認試算日期。');
  const settings = snapshot.settings;
  const isMain = ledger.id === DEFAULT_LEDGER_ID;
  const logs = snapshot.cashflowLogs.filter((log) => getEffectiveLedgerId(log) === ledger.id && log.yearMonth === ym);
  const sinkingItems = isMain ? snapshot.sinkingItems : [];
  const monthly = aggregatePeriodMetrics(logs, computeSinkingReserveForMonth(sinkingItems, ym), isMain, sinkingItems);
  const limit = isMain ? settings.monthlyDailyBudget : Number(ledger.monthlyDailyBudget || 0);
  const remaining = limit > 0 ? limit - computeBudgetUsage(monthly, resolveLedgerBudgetScope(ledger, settings.budgetScope)).spent : null;
  const daily = (budget: number | null) => budget === null ? null : Math.max(0, Math.floor(budget / days));
  const savings = computeAllSavingsSummary(snapshot.assetItems, snapshot.cashflowLogs, snapshot.savingsAdjustments, settings, ledger.id);
  const account = savings.accounts.find((candidate) => candidate.account.id === savings.defaultAccountId);
  const obligations = account ? buildUpcomingObligations({ ...snapshot, ledgerId: ledger.id }, today) : [];
  const netWorth = computeNetWorthSummary(
    snapshot.assetItems, settings, monthly.totalConsumption, snapshot.cashflowLogs,
    snapshot.savingsAdjustments, snapshot.stockTransactions, today, snapshot.ledgers, ledger.id
  );
  const goalContext = { ...snapshot, ledgers: snapshot.ledgers || [], fxSource: settings, referenceDateYmd: today };
  const trailing = estimateTrailingMonthlyMetrics(snapshot.cashflowLogs, goalContext.ledgers, today);
  const goals = (snapshot.financialGoals || []).filter((goal) => !goal.deletedAt)
    .map((goal) => evaluateFinancialGoal(goal, goalContext, trailing))
    .filter((goal) => goal.projectionStatus !== 'achieved');
  const emergency = (liquidTwd: number) => monthly.totalConsumption > 0
    ? computeEmergencyMonths(Math.max(0, liquidTwd), monthly.totalConsumption) : null;
  const lowestSavings = (items: UpcomingObligation[]) => account
    ? projectAccountLiquidity(items, [account], settings)[0].lowestProjectedBalanceNative : null;
  const before: AffordabilityMetrics = {
    budgetRemainingTwd: remaining, dailyAvailableTwd: daily(remaining),
    lowestSavingsNative: lowestSavings(obligations),
    emergencyMonths: emergency(netWorth.highLiquidityAssets),
    goalMonths: goals.map((goal) => goal.monthsToTarget),
  };

  const rate = resolveFxRate(purchase.currency, settings);
  const horizon = addDaysYmd(today, 30);
  const day = Number(today.slice(8));
  const scenarios = terms.map((term): AffordabilityScenario => {
    const payments = computeInstallmentScheduleAmounts(amount, term, purchase.currency);
    const twdPayments = payments.map((payment) => roundTo(payment * rate, 0));
    const budgetRemainingTwd = remaining === null ? null : remaining - twdPayments[0];
    const future = payments.map((payment, index): UpcomingObligation => ({
      date: getInstallmentEntryDate(ym, index + 1, day),
      sourceId: 'affordability', sourceKind: 'recurring', direction: 'out', title: '',
      accountId: savings.defaultAccountId, currency: purchase.currency,
      amountNative: payment, twdAmount: twdPayments[index], isEstimate: false,
    })).filter((payment) => payment.date <= horizon);
    return {
      term, firstPaymentNative: payments[0], budgetRemainingTwd, dailyAvailableTwd: daily(budgetRemainingTwd),
      lowestSavingsNative: lowestSavings([...obligations, ...future]),
      emergencyMonths: emergency(netWorth.highLiquidityAssets - twdPayments[0]),
      goalMonths: goals.map((goal) => projectGoalAfterPurchase(goal, twdPayments)),
    };
  });
  return {
    before, scenarios, savingsAccountId: savings.defaultAccountId, savingsCurrency: account?.account.currency ?? null,
    goalNames: goals.map(({ goal }) => goal.name),
  };
}

interface AffordabilityStats {
  term: AffordabilityTerm;
  budgetPctChange: number | null;
  dailyPctChange: number | null;
  liquidityPctChange: number | null;
  emergencyMonthsChange: number | null;
  maxGoalDelayMonths: number | null;
}

export interface AffordabilityAdviceRequest {
  category: string;
  style: PetTalkStyle;
  pet: 'pug' | 'shiba' | 'chen';
  scenarios: AffordabilityStats[];
}

function boundedRatio(before: number | null, after: number | null): number | null {
  if (before === null || after === null || before === 0) return null;
  return Math.max(-9999, Math.min(9999, roundTo((after - before) / Math.abs(before) * 100, 1)));
}

export function buildAffordabilityAdviceRequest(
  result: AffordabilityResult, category: string, style: PetTalkStyle, pet: AffordabilityAdviceRequest['pet']
): AffordabilityAdviceRequest {
  const before = result.before;
  return {
    category, style, pet,
    scenarios: result.scenarios.map((scenario) => {
      const delays = scenario.goalMonths.flatMap((months, index) => {
        const original = before.goalMonths[index];
        return months === null || original === null ? [] : [Math.max(0, months - original)];
      });
      return {
        term: scenario.term,
        budgetPctChange: boundedRatio(before.budgetRemainingTwd, scenario.budgetRemainingTwd),
        dailyPctChange: boundedRatio(before.dailyAvailableTwd, scenario.dailyAvailableTwd),
        liquidityPctChange: boundedRatio(before.lowestSavingsNative, scenario.lowestSavingsNative),
        emergencyMonthsChange: scenario.emergencyMonths === null || before.emergencyMonths === null ? null
          : roundTo(scenario.emergencyMonths - before.emergencyMonths, 1),
        maxGoalDelayMonths: delays.length ? Math.max(...delays) : null,
      };
    }),
  };
}

/** Whitelist all fields before sending to Gemini, including a fixed purchase category and pet identity. */
export function sanitizeAffordabilityAdviceRequest(raw: unknown): AffordabilityAdviceRequest {
  const input = (raw || {}) as Partial<AffordabilityAdviceRequest>;
  const number = (value: unknown, limit: number) =>
    typeof value === 'number' && Number.isFinite(value) ? Math.max(-limit, Math.min(limit, roundTo(value, 1))) : null;
  const category = AFFORDABILITY_CATEGORIES.find((value) => value === input.category) ?? '其他';
  const scenarios = AFFORDABILITY_TERMS.flatMap((term): AffordabilityStats[] => {
    const row = Array.isArray(input.scenarios) ? input.scenarios.find((value) => value?.term === term) : undefined;
    return row ? [{
      term, budgetPctChange: number(row.budgetPctChange, 9999), dailyPctChange: number(row.dailyPctChange, 9999),
      liquidityPctChange: number(row.liquidityPctChange, 9999), emergencyMonthsChange: number(row.emergencyMonthsChange, 1200),
      maxGoalDelayMonths: number(row.maxGoalDelayMonths, 1200),
    }] : [];
  });
  if (!scenarios.length) throw new Error('請先比較付款方案。');
  return {
    category,
    style: input.style === 'strict' ? 'strict' : 'gentle',
    pet: input.pet === 'shiba' || input.pet === 'chen' ? input.pet : 'pug',
    scenarios,
  };
}

export const GEMINI_AFFORDABILITY_SCHEMA = {
  type: 'OBJECT',
  properties: { recommendation: { type: 'STRING', enum: CHOICES }, comment: { type: 'STRING' } },
  required: ['recommendation', 'comment'],
} as const;

export function affordabilityPrompt(request: AffordabilityAdviceRequest): string {
  const name = request.pet === 'shiba' ? '柴犬栗栗' : request.pet === 'chen' ? 'Q 版少年陳平安' : '巴哥犬小平安';
  const tone = request.style === 'strict' ? '嚴格守財，直接地提醒支出的代價' : '溫柔誇誇，體貼地提醒主人量力而為';
  return [
    `你是${name}，用台灣繁體中文提供買前短評。語氣：${tone}，不羞辱使用者。`,
    '根據消費類別以及各方案相對購買前的百分比與月數變化，寫一到兩句建議。負數表示該項指標降低；目標延後月數正數表示延後。',
    '空值表示無法計算；不要猜測。短評中不能寫任何數字、百分比或金額。',
    'recommendation 只能是 buy_now（立即買）、installments（分期買）、next_month（下個月再買）、save_for_goal（先存進目標桶）。只建議有試算資料的付款方式。',
  ].join('\n');
}

// Numeric facts belong in the deterministic comparison, including numerals written in words. A lone CJK numeral
// is common in ordinary words (一定、一下、十分), so only runs of numerals or a numeral with a unit count.
const CJK_NUMERAL = '零〇一二兩三四五六七八九十百千萬万億亿兆壹貳參肆伍陸柒捌玖拾佰仟';
const NUMERIC_ADVICE = new RegExp(
  `[\\p{N}\\p{Sc}%％]|[${CJK_NUMERAL}]{2,}|[${CJK_NUMERAL}](?:元|圓|塊|成|趴|個月|個星期|月|年|天|週|周|期|倍|分之)|百分之`
  + '|\\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|hundred|thousand|million|billion)\\b',
  'iu'
);
// Idioms made of numeral characters that carry no quantity.
const NON_NUMERIC_IDIOMS = /千萬(?=[別不要記])|萬一|萬萬(?=[不別])|一一/gu;

export function parseAffordabilityAdvice(raw: unknown): { recommendation: AffordabilityChoice; comment: string } {
  const result = (raw || {}) as { recommendation?: unknown; comment?: unknown };
  const recommendation = CHOICES.find((choice) => choice === result.recommendation);
  if (!recommendation) throw new Error('無法解讀 AI 建議。');
  const comment = typeof result.comment === 'string' ? result.comment.slice(0, 250)
    .split(/(?<=[。！？!?])|[\r\n]/u)
    .filter((sentence) => !NUMERIC_ADVICE.test(sentence.replace(NON_NUMERIC_IDIOMS, '')))
    .join('').trim().slice(0, 100) : '';
  return { recommendation, comment };
}
