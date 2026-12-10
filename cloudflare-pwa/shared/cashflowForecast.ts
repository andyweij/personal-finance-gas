import {
  computeAllSavingsSummary, computeLoanAmortizationSchedule, computeLoanAmortizationSummary,
  getEffectiveLedgerId, isCashFlowConsumption, isCashFlowIncome,
} from './calculations';
import { CASHFLOW_TYPES, DEFAULT_LEDGER_ID } from './constants';
import {
  addMonthsToYm, buildInstallmentDedupKey, computeBillingCycleWindow, computeCreditCardSummary,
  computeInstallmentPlanProgress, getInstallmentEntryDate, isCreditCardAsset,
} from './creditCard';
import { getCurrencyDecimals, resolveFxRate, type FxRateSource } from './currency';
import { addDaysYmd } from './dates';
import { projectDividends } from './dividendForecast';
import { buildRecordedPremiumIndex, listPremiumDueDates, premiumPeriodKey } from './insurance';
import { roundTo } from './format';
import {
  buildMonthlyDedupKey, buildRecurringItemMonthKey, normalizeRecurringPostDay,
  resolveRecurringEntryDate, shouldPostRecurringItem,
} from './recurring';
import { getSinkingProgress } from './sinkingProgress';
import { isTrialConversionCharge, shouldSkipRecurringForTrial } from './subscriptionRadar';
import type {
  AssetItem, CashFlowLog, InstallmentPlan, InsurancePolicy, RecurringItem, SavingsAccountSummary, SavingsAdjustment, SinkingFundItem, StockTransaction,
} from './types';

export interface UpcomingObligation {
  date: string;
  sourceKind: 'recurring' | 'credit_card_due' | 'loan_payment' | 'sinking_due' | 'dividend_estimate' | 'insurance_premium';
  sourceId: string;
  direction: 'out' | 'in';
  title: string;
  amountNative: number;
  currency: string;
  twdAmount: number;
  accountId: string | null;
  isEstimate: boolean;
  installment?: boolean;
  mergedLoanTitle?: string;
  /** The billed statement's due date has passed while it is still unpaid; dated today in the forecast. */
  overdue?: boolean;
  /** v2.41.0: 免費試用結束後的首次正式扣款 */
  isTrialConversion?: boolean;
}

export interface AccountLiquidityStatus {
  accountId: string;
  accountName: string;
  currency: string;
  currentBalanceNative: number;
  upcomingOutflowNative: number;
  upcomingInflowNative: number;
  lowestProjectedBalanceNative: number;
  lowestBalanceDate: string | null;
  shortfallNative: number;
}

export interface ForecastInput {
  ledgerId?: string;
  purpose?: 'billAlerts';
  assetItems: AssetItem[];
  cashflowLogs: CashFlowLog[];
  settings: FxRateSource;
  recurringItems?: RecurringItem[];
  installmentPlans?: InstallmentPlan[];
  savingsAdjustments?: SavingsAdjustment[];
  sinkingItems?: SinkingFundItem[];
  /** Pkg J1: 預估股利所需的股票交易；只有 includeDividendEstimates 為 true 時才會用到。 */
  stockTransactions?: StockTransaction[];
  /** Pkg J1: 把預估股利列入未來現金流（預設 false，只有現金流卡片開啟；不計入最低餘額）。 */
  includeDividendEstimates?: boolean;
  /** Pkg F §5.3: 保單；繳費中的保費列為支出（isEstimate: true），計入最低餘額。 */
  insurancePolicies?: InsurancePolicy[];
}

interface RecurringOccurrence {
  item: RecurringItem;
  date: string;
  alreadyPosted: boolean;
  mergedLoanTitle?: string;
}

function recurringOccurrences(
  items: RecurringItem[], logs: CashFlowLog[], months: string[], ledgerId: string
): RecurringOccurrence[] {
  const postedKeys = new Set(logs.map((log) => log.recurringDedupKey).filter(Boolean));
  const legacyPosts = logs.filter((log) => log.source === '自動入帳' && !log.recurringDedupKey?.startsWith('rec:'));
  const result: RecurringOccurrence[] = [];
  for (const ym of months) {
    const [year, month] = ym.split('-').map(Number);
    const scheduled = items
      .filter((item) => shouldPostRecurringItem(item.cycle, item.billingSpec, year, month))
      .map((item) => ({
        item,
        date: resolveRecurringEntryDate(ym, item.postDay),
        alreadyPosted: postedKeys.has(buildRecurringItemMonthKey(item.id, ym)),
      }))
      .filter(({ item, date }) => !shouldSkipRecurringForTrial(item.trialEndDate, date));
    const oldPosts = new Set(legacyPosts.filter((log) => log.yearMonth === ym));
    // Legacy entries can cover only one recurring item. Prefer the matching amount and currency.
    for (const exact of [true, false]) {
      for (const occurrence of scheduled) {
        if (occurrence.alreadyPosted) continue;
        const { item } = occurrence;
        const key = buildMonthlyDedupKey(ym, item.type, item.itemName, ledgerId);
        for (const log of oldPosts) {
          const logKey = log.recurringDedupKey || buildMonthlyDedupKey(ym, log.type, log.itemName, ledgerId);
          if (key !== logKey || (exact && (log.amount !== item.amount || log.currency !== item.currency))) continue;
          occurrence.alreadyPosted = true;
          oldPosts.delete(log);
          break;
        }
      }
    }
    result.push(...scheduled);
  }
  return result;
}

function inForecastOrder(a: UpcomingObligation, b: UpcomingObligation): number {
  return a.date.localeCompare(b.date)
    || Number(a.direction === 'in') - Number(b.direction === 'in')
    || b.twdAmount - a.twdAmount;
}

export function buildUpcomingObligations(input: ForecastInput, todayYmd: string, horizonDays = 30): UpcomingObligation[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(todayYmd) || !Number.isFinite(Date.parse(todayYmd)) || !Number.isFinite(horizonDays)) return [];
  const through = addDaysYmd(todayYmd, Math.max(0, Math.floor(horizonDays)));
  const ledgerId = input.ledgerId || DEFAULT_LEDGER_ID;
  const billAlerts = input.purpose === 'billAlerts';
  const inLedger = (item: { ledgerId?: string }) => getEffectiveLedgerId(item) === ledgerId;
  const assets = input.assetItems.filter((item) => !item.deletedAt && inLedger(item));
  const logs = input.cashflowLogs.filter(inLedger);
  const liveLogs = logs.filter((item) => !item.deletedAt);
  const adjustments = (input.savingsAdjustments || []).filter((item) => item.date <= todayYmd);
  const plans = (input.installmentPlans || []).filter((item) => !item.deletedAt && inLedger(item));
  const recurring = (input.recurringItems || []).filter((item) => !item.deletedAt && item.status === '啟用' && item.amount > 0 && inLedger(item));
  const { defaultAccountId, accounts } = computeAllSavingsSummary(assets, [], [], input.settings);
  const accountIds = new Set(accounts.map(({ account }) => account.id));
  const cards = new Map(assets.filter(isCreditCardAsset).map((card) => [card.id, card]));
  const months: string[] = [];
  for (let ym = todayYmd.slice(0, 7); ym <= through.slice(0, 7); ym = addMonthsToYm(ym, 1)) months.push(ym);
  const oneTimeItems = new Set<string>();
  const occurrences = recurringOccurrences(recurring, logs, months, ledgerId).filter(({ item, date, alreadyPosted }) => {
    if (item.cycle !== '一次性') return true;
    if (oneTimeItems.has(item.id) || (!alreadyPosted && (date < todayYmd || date > through))) return false;
    oneTimeItems.add(item.id);
    return true;
  });
  const result: UpcomingObligation[] = [];

  const add = (item: Omit<UpcomingObligation, 'twdAmount'>): void => {
    if (item.date < todayYmd || item.date > through || !Number.isFinite(item.amountNative) || item.amountNative <= 0) return;
    result.push({ ...item, twdAmount: roundTo(item.amountNative * resolveFxRate(item.currency, input.settings), 0) });
  };

  for (const loan of billAlerts ? [] : assets) {
    const monthlyPayment = loan.loanMonthlyPayment;
    if (!loan.isAmortizingLoan || !monthlyPayment) continue;
    const yesterday = addDaysYmd(todayYmd, -1);
    const summary = computeLoanAmortizationSummary(loan, input.settings, yesterday);
    if (!summary.nextPaymentDate || summary.nextPaymentDate > through) continue;
    // Include each payment in the horizon, with the actual smaller final payment when applicable.
    const billingDay = normalizeRecurringPostDay(loan.loanBillingDay);
    const payments = summary.isInterestOnly
      ? months.map((ym) => ({ paymentDate: resolveRecurringEntryDate(ym, billingDay), payment: monthlyPayment }))
      : computeLoanAmortizationSchedule(loan, yesterday, months.length);
    for (const { paymentDate, payment } of payments) {
      if (paymentDate < summary.nextPaymentDate || paymentDate > through) continue;
      const currency = loan.currency || 'TWD';
      const covering = occurrences.find(({ item, date, alreadyPosted, mergedLoanTitle }) =>
        !mergedLoanTitle && item.type === CASHFLOW_TYPES.FIXED_EXPENSE
        && (item.currency || 'TWD') === currency && (alreadyPosted || date >= todayYmd)
        && date.slice(0, 7) === paymentDate.slice(0, 7)
        && Math.abs(normalizeRecurringPostDay(item.postDay) - billingDay) <= 3
        && roundTo(Math.abs(item.amount - monthlyPayment), getCurrencyDecimals(currency)) <= monthlyPayment * 0.01
      );
      if (covering) {
        covering.mergedLoanTitle = loan.itemName;
        continue;
      }
      add({
        date: paymentDate, direction: 'out', sourceKind: 'loan_payment', sourceId: loan.id,
        title: loan.itemName, amountNative: payment, currency: loan.currency || 'TWD',
        accountId: defaultAccountId, isEstimate: false,
      });
    }
  }

  const cardCharges = new Map<string, Array<{ date: string; amount: number; currency: string; mergedLoanTitle?: string }>>();
  const addCardCharge = (cardId: string, date: string, amount: number, currency: string, mergedLoanTitle?: string): void => {
    const charges = cardCharges.get(cardId) || [];
    charges.push({ date, amount, currency, mergedLoanTitle });
    cardCharges.set(cardId, charges);
  };
  for (const { item, date, alreadyPosted, mergedLoanTitle } of occurrences) {
    if (date < todayYmd || date > through) continue;
    if (billAlerts) {
      // Renewal reminders follow the planned debit date even when automation has posted this month up front.
      if (item.cycle === '年繳' && isCashFlowConsumption(item.type)) {
        add({
          date, direction: 'out', sourceKind: 'recurring', sourceId: item.id, title: item.itemName,
          amountNative: item.amount, currency: item.currency || 'TWD', accountId: null, isEstimate: false,
        });
      }
      continue;
    }
    if (alreadyPosted) continue;
    const currency = item.currency || 'TWD';
    const isIncome = isCashFlowIncome(item.type);
    const linkedId = item.linkedAccountId || '';
    if (cards.has(linkedId)) {
      if (!isIncome) addCardCharge(linkedId, date, item.amount, currency, mergedLoanTitle);
    } else {
      const isTrialConversion = isTrialConversionCharge(item, date);
      add({
        date, direction: isIncome ? 'in' : 'out', sourceKind: 'recurring', sourceId: item.id,
        title: item.itemName, amountNative: item.amount, currency, accountId: accountIds.has(linkedId) ? linkedId : null,
        isEstimate: false, ...(mergedLoanTitle ? { mergedLoanTitle } : {}),
        ...(isTrialConversion ? { isTrialConversion: true } : {}),
      });
    }
  }

  const installmentKeys = new Set(logs.flatMap((log) => [
    log.recurringDedupKey,
    log.installmentPlanId && log.installmentSeq ? buildInstallmentDedupKey(log.installmentPlanId, log.installmentSeq) : null,
  ]));
  for (const plan of billAlerts ? [] : plans) {
    const { nextSeq, scheduleAmounts } = computeInstallmentPlanProgress(plan, input.settings);
    if (!nextSeq) continue;
    const currency = plan.currency || 'TWD';
    for (let seq = nextSeq; seq <= scheduleAmounts.length; seq++) {
      const date = getInstallmentEntryDate(plan.startYm, seq, plan.postDay);
      if (date > through) break;
      if (date < todayYmd || installmentKeys.has(buildInstallmentDedupKey(plan.id, seq))) continue;
      if (plan.cardAccountId) {
        if (cards.has(plan.cardAccountId)) addCardCharge(plan.cardAccountId, date, scheduleAmounts[seq - 1], currency);
      } else {
        add({
          date, direction: 'out', sourceKind: 'recurring', sourceId: plan.id,
          title: plan.itemName, amountNative: scheduleAmounts[seq - 1], currency,
          accountId: defaultAccountId, isEstimate: false, installment: true,
        });
      }
    }
  }

  // Pkg F §5.3: 保費。已入帳、連結的常態收支或大額攤提已涵蓋同一期時不重複列出。
  const suppressedSinkingCycles = new Set<string>();
  if (!billAlerts && input.insurancePolicies?.length) {
    const recorded = buildRecordedPremiumIndex(input.cashflowLogs);
    const sinkingById = new Map((input.sinkingItems || []).filter((item) => !item.deletedAt).map((item) => [item.id, item]));
    for (const policy of input.insurancePolicies) {
      if (policy.status !== 'active' || getEffectiveLedgerId(policy) !== ledgerId) continue;
      for (const due of listPremiumDueDates(policy, todayYmd, through)) {
        if (recorded.has(premiumPeriodKey(policy.id, due))) continue;
        const dueYm = due.slice(0, 7);
        const recurringCovers = Boolean(policy.linkedRecurringId) && occurrences.some(
          ({ item, date }) => item.id === policy.linkedRecurringId && date.slice(0, 7) === dueYm
        );
        const sinkingItem = policy.linkedSinkingId ? sinkingById.get(policy.linkedSinkingId) : undefined;
        // 先存後付的攤提只在個人主帳本產生到期支出（見下方 sinking_due）
        const sinkingProgress = sinkingItem && sinkingItem.fundKind === 'save_first' && ledgerId === DEFAULT_LEDGER_ID
          ? getSinkingProgress(sinkingItem, dueYm, liveLogs) : null;
        const sinkingCovers = Boolean(sinkingProgress && sinkingProgress.cycleEndYm === dueYm);
        if (recurringCovers && sinkingCovers && sinkingItem) {
          // 兩種連結同時涵蓋：保留常態收支（實際扣款），攤提這一期不再另列
          suppressedSinkingCycles.add(`${sinkingItem.id}|${dueYm}`);
        }
        if (recurringCovers || sinkingCovers) continue;
        const linkedId = policy.linkedAccountId || '';
        if (cards.has(linkedId)) {
          addCardCharge(linkedId, due, policy.premium, policy.currency);
        } else {
          add({
            date: due, direction: 'out', sourceKind: 'insurance_premium', sourceId: policy.id,
            title: policy.name, amountNative: policy.premium, currency: policy.currency,
            accountId: accountIds.has(linkedId) ? linkedId : null, isEstimate: true,
          });
        }
      }
    }
  }

  for (const card of cards.values()) {
    const billingDay = card.creditBillingDay ?? 15;
    const dueDay = card.creditDueDay ?? 1;
    const window = computeBillingCycleWindow(billingDay, dueDay, todayYmd);
    const currency = (card.currency || 'TWD').toUpperCase();
    const rate = resolveFxRate(currency, input.settings);
    const decimals = getCurrencyDecimals(currency);
    const cardLogs = liveLogs.filter((log) => log.linkedAccountId === card.id);
    const summary = computeCreditCardSummary(
      card, cardLogs.filter((log) => log.date <= window.unbilledEnd), adjustments, [], input.settings, todayYmd
    );
    const addBill = (date: string, amountNative: number, isEstimate: boolean, mergedLoanTitle?: string, overdue = false) => add({
      date, direction: 'out', sourceKind: 'credit_card_due', sourceId: card.id,
      title: card.itemName, amountNative: roundTo(amountNative, decimals), currency, accountId: defaultAccountId, isEstimate,
      ...(mergedLoanTitle ? { mergedLoanTitle } : {}),
      ...(overdue ? { overdue } : {}),
    });
    // An unpaid statement past its due date still needs cash. Bill alerts keep the real due date so they
    // do not repeat a "due today" reminder every day.
    const overdue = !billAlerts && window.paymentDueDate < todayYmd;
    addBill(overdue ? todayYmd : window.paymentDueDate, summary.billedUnpaidNative, false, undefined, overdue);
    if (billAlerts) continue;

    let close = window.unbilledEnd;
    let openBalance = summary.currentBalanceNative - summary.billedUnpaidNative;
    for (let estimated = computeBillingCycleWindow(billingDay, dueDay, addDaysYmd(close, 1));
      estimated.paymentDueDate <= through;
      estimated = computeBillingCycleWindow(billingDay, dueDay, addDaysYmd(close, 1))) {
      const { statementStart, statementEnd, paymentDueDate } = estimated;
      const mergedLoans: string[] = [];
      for (const charge of cardCharges.get(card.id) || []) {
        if (charge.date < statementStart || charge.date > statementEnd) continue;
        openBalance += charge.amount * resolveFxRate(charge.currency, input.settings) / rate;
        if (charge.mergedLoanTitle) mergedLoans.push(charge.mergedLoanTitle);
      }
      addBill(paymentDueDate, openBalance, true, mergedLoans.join('、'));

      close = estimated.unbilledEnd;
      // After each estimated payment, only a credit survives to offset the next cycle.
      const nextCycle = computeCreditCardSummary(
        { ...card, quantityOrAmount: 0 },
        cardLogs.filter((log) => log.date > statementEnd && log.date <= close), [], [], input.settings, addDaysYmd(statementEnd, 1)
      );
      openBalance = Math.min(0, openBalance) + nextCycle.unbilledChargesNative;
    }
  }

  if (ledgerId === DEFAULT_LEDGER_ID) {
    for (const item of input.sinkingItems || []) {
      if (item.fundKind !== 'save_first') continue;
      const seenCycles = new Set<string>();
      for (const ym of months) {
        const progress = getSinkingProgress(item, ym, liveLogs);
        if (!progress?.paymentDue || seenCycles.has(progress.cycleEndYm)) continue;
        if (billAlerts && progress.cycleEndYm !== todayYmd.slice(0, 7)) continue;
        seenCycles.add(progress.cycleEndYm);
        if (suppressedSinkingCycles.has(`${item.id}|${progress.cycleEndYm}`)) continue;
        const due = progress.cycleEndYm + '-01';
        add({
          date: due < todayYmd ? todayYmd : due, direction: 'out', sourceKind: 'sinking_due', sourceId: item.id,
          title: item.itemName, amountNative: progress.cycleTotal, currency: 'TWD', accountId: defaultAccountId, isEstimate: false,
        });
      }
    }
  }
  if (input.includeDividendEstimates && !billAlerts) {
    const names = new Map(assets.map((asset) => [asset.id, asset.itemName]));
    const projected = projectDividends({
      assets: input.assetItems, transactions: input.stockTransactions || [], cashflowLogs: input.cashflowLogs,
      fx: input.settings, fromYmd: todayYmd, throughYmd: through, ledgerId,
    });
    for (const dividend of projected) {
      add({
        date: dividend.date, direction: 'in', sourceKind: 'dividend_estimate', sourceId: dividend.assetId,
        title: `${names.get(dividend.assetId) || '股票'} 股利（預估）`, amountNative: dividend.amountNative,
        currency: dividend.currency, accountId: dividend.accountId && accountIds.has(dividend.accountId) ? dividend.accountId : null,
        isEstimate: true,
      });
    }
  }
  return result.sort(inForecastOrder);
}

export function projectAccountLiquidity(
  obligations: UpcomingObligation[], accounts: SavingsAccountSummary[], settings?: FxRateSource
): AccountLiquidityStatus[] {
  const byAccount = new Map<string, UpcomingObligation[]>();
  for (const item of obligations) {
    // 預估股利不確定，不計入最低餘額（SDD §2.4）；保費（insurance_premium）是確定的支出，照常計入
    if (!item.accountId || item.sourceKind === 'dividend_estimate') continue;
    const items = byAccount.get(item.accountId) || [];
    items.push(item);
    byAccount.set(item.accountId, items);
  }

  return accounts.map(({ account, currentBalanceNative }) => {
    const currency = account.currency || 'TWD';
    const factor = 10 ** getCurrencyDecimals(currency);
    const rate = resolveFxRate(currency, settings);
    let balance = roundTo(currentBalanceNative * factor, 0);
    let lowest = balance;
    let lowestBalanceDate: string | null = null;
    let inflow = 0;
    let outflow = 0;
    for (const item of (byAccount.get(account.id) || []).sort(inForecastOrder)) {
      const native = item.currency === currency
        ? item.amountNative
        : item.amountNative * resolveFxRate(item.currency, settings) / rate;
      const units = roundTo(native * factor, 0);
      if (item.direction === 'out') {
        outflow += units;
        balance -= units;
      } else {
        inflow += units;
        balance += units;
      }
      if (balance < lowest) {
        lowest = balance;
        lowestBalanceDate = item.date;
      }
    }
    return {
      accountId: account.id, accountName: account.itemName, currency, currentBalanceNative,
      upcomingOutflowNative: outflow / factor, upcomingInflowNative: inflow / factor,
      lowestProjectedBalanceNative: lowest / factor, lowestBalanceDate, shortfallNative: Math.max(0, -lowest / factor),
    };
  });
}
