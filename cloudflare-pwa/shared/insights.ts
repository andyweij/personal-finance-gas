/**
 * v2.52.0 (Pkg D): 異常與漲價偵測純函式引擎（100% 離線、確定性、+0 D1 查詢）。
 *
 * 規格參見 docs/SDD_insights_tax_insurance_month_close.md §3：
 * - D1 (duplicate, warn): 疑似重複記帳（同帳本同日同金額同品名 + 跨可見帳本同發票號碼精確比對）
 * - D2 (recurring_change, info): 固定費用變動（漲價／降價）
 * - D3 (category_spike, info): 日常花費分類暴增（含月初保護與已設子預算讓位）
 * - D4 (large_single, info): 大額單筆支出
 */
import { filterCashFlowsByLedgerScope, getEffectiveLedgerId, isCashFlowConsumption, isCashFlowIncome } from './calculations';
import { CASHFLOW_TYPES, DEFAULT_LEDGER_ID } from './constants';
import { addDaysYmd, previousYearMonth } from './dates';
import { extractInvoiceNoFromLog } from './einvoice';
import { INSIGHT_DISMISS_TTL_DAYS, pruneDismissedInsights } from './insightDismiss';
import type { AppSettings, CashFlowLog, Ledger, RecurringItem, SplitReceivable } from './types';

export { pruneDismissedInsights };

export type InsightKind = 'duplicate' | 'recurring_change' | 'category_spike' | 'large_single';

export type InsightRulePrefs = Record<InsightKind, boolean>;

export const ALL_INSIGHT_KINDS: readonly InsightKind[] = [
  'duplicate',
  'recurring_change',
  'category_spike',
  'large_single',
];

export const DEFAULT_INSIGHT_RULE_PREFS: InsightRulePrefs = {
  duplicate: true,
  recurring_change: true,
  category_spike: true,
  large_single: true,
};

export const INSIGHT_THRESHOLDS = {
  /** D1 回顧天數（含今天往前 35 天） */
  lookbackDays: 35,
  /** D2 最近完整月份視窗 */
  recurringWindowMonths: 4,
  /** D2 在視窗內至少幾個完整月份各出現 1 次 */
  recurringMinMonths: 3,
  /** D2 過去各月金額的變異係數上限（≤ 5%） */
  recurringMaxCv: 0.05,
  /** D2 本月與過去平均相差比例門檻（≥ 10%） */
  recurringChangeRatio: 0.1,
  /** D2 本月與過去平均差額門檻（≥ NT$50） */
  recurringChangeMinTwd: 50,
  /** D3 過去完整月份數 */
  spikeBaselineMonths: 3,
  /** D3 本月花費超過近 3 月平均倍率（> 1.5x） */
  spikeRatio: 1.5,
  /** D3 本月花費超過近 3 月平均差額門檻（≥ NT$3,000） */
  spikeMinDiffTwd: 3000,
  /** D3 月初保護：本月需已過 10 天（day > 10）才以 1.5x 觸發 */
  spikeMinDayOfMonth: 10,
  /** D3 月初保護豁免：本月至今已超過平均 2 倍（> 2x）時不受月初保護限制 */
  spikeEarlyOverrideRatio: 2,
  /** D4 過去完整月份數 */
  largeLookbackMonths: 6,
  /** D4 同分類在過去 6 個月內至少樣本數 */
  largeMinSamples: 5,
  /** D4 單筆金額超過同分類中位數倍率（> 5x） */
  largeMedianMultiplier: 5,
  /** D4 單筆金額門檻（≥ NT$5,000） */
  largeMinAmountTwd: 5000,
  /** 本機忽略清單保留天數（90 天後自動清除） */
  dismissTtlDays: INSIGHT_DISMISS_TTL_DAYS,
} as const;

export interface InsightDetail {
  amountTwd?: number;
  baselineTwd?: number;
  pct?: number;
  count?: number;
}

export interface Insight {
  /** 穩定識別碼，用於本機忽略清單（如 dup:<idA>:<idB>、dup-invoice:<no>、spike:<ym>:<cat>） */
  id: string;
  kind: InsightKind;
  level: 'warn' | 'info';
  /** 刻意不含金額，隱私遮罩開啟時可直接顯示 */
  title: string;
  detail: InsightDetail;
  logIds: string[];
  ledgerIds: string[];
  /** YYYY-MM */
  detectedFor: string;
}

export interface InsightInput {
  cashflowLogs: readonly CashFlowLog[];
  recurringItems?: readonly RecurringItem[] | null;
  splitReceivables?: readonly SplitReceivable[] | null;
  settings?: Pick<AppSettings, 'categoryBudgets'> | null;
  ledgers?: readonly Ledger[] | null;
  ledgerScope: 'net_worth' | 'all' | string;
  /** YYYY-MM-DD (APP_TIMEZONE) */
  todayYmd: string;
}

export interface DetectInsightsOptions {
  enabled?: Partial<Record<InsightKind, boolean>>;
}

const EPS = 1e-9;

const KIND_ORDER: Record<InsightKind, number> = {
  duplicate: 0,
  recurring_change: 1,
  category_spike: 2,
  large_single: 3,
};

/** D1／D2 用品名正規化：NFKC、小寫、去除所有空白 */
export function normalizeInsightItemName(value: string | null | undefined): string {
  return String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, '');
}

export function normalizeInsightRulePrefs(raw: unknown): InsightRulePrefs {
  const out: InsightRulePrefs = { ...DEFAULT_INSIGHT_RULE_PREFS };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const obj = raw as Record<string, unknown>;
  for (const kind of ALL_INSIGHT_KINDS) {
    if (typeof obj[kind] === 'boolean') {
      out[kind] = obj[kind];
    }
  }
  return out;
}

export function filterActiveInsights(
  insights: readonly Insight[],
  dismissed: Record<string, string> | null | undefined,
  todayYmd: string
): Insight[] {
  const activeDismissed = pruneDismissedInsights(dismissed, todayYmd);
  return insights.filter((item) => !activeDismissed[item.id]);
}

/** 預留給 AI 財務健檢的脫敏上下文介面：僅傳 title，不含任何金額（SDD §3.5 / IT-7） */
export function getInsightTitlesForAiContext(insights: readonly Insight[]): string[] {
  return insights.map((i) => i.title);
}

function listPastCompleteMonths(todayYm: string, count: number): string[] {
  const out: string[] = [];
  let cursor = todayYm;
  for (let i = 0; i < count; i++) {
    cursor = previousYearMonth(cursor);
    out.push(cursor);
  }
  return out;
}

function computeMedian(values: number[]): number {
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

function isSameLedgerDuplicatePair(a: CashFlowLog, b: CashFlowLog, invoiceNoById: Map<string, string | null>): boolean {
  // 同一分期計畫排除
  if (a.installmentPlanId && b.installmentPlanId && a.installmentPlanId === b.installmentPlanId) {
    return false;
  }
  // 兩筆皆為發票匯入且發票號碼不同 → 視為兩筆不同交易，排除
  const invA = invoiceNoById.get(a.id) ?? null;
  const invB = invoiceNoById.get(b.id) ?? null;
  if (invA && invB && invA !== invB) {
    return false;
  }
  return true;
}

/**
 * 針對一個同鍵值群組（同帳本、同日、同金額、同品名/分類），
 * 考量成對排除條件（同分期計畫、不同發票號碼）拆出連通分量，每個 ≥ 2 筆的分量產出一條 D1 警告。
 */
function buildDuplicateComponents(
  bucket: CashFlowLog[],
  invoiceNoById: Map<string, string | null>
): CashFlowLog[][] {
  const n = bucket.length;
  if (n < 2) return [];
  if (n === 2) {
    return isSameLedgerDuplicatePair(bucket[0], bucket[1], invoiceNoById) ? [bucket] : [];
  }
  const visited = new Uint8Array(n);
  const components: CashFlowLog[][] = [];
  for (let i = 0; i < n; i++) {
    if (visited[i]) continue;
    const comp: CashFlowLog[] = [];
    const stack = [i];
    visited[i] = 1;
    while (stack.length > 0) {
      const cur = stack.pop()!;
      comp.push(bucket[cur]);
      for (let j = 0; j < n; j++) {
        if (visited[j]) continue;
        if (isSameLedgerDuplicatePair(bucket[cur], bucket[j], invoiceNoById)) {
          visited[j] = 1;
          stack.push(j);
        }
      }
    }
    if (comp.length >= 2) components.push(comp);
  }
  return components;
}

/**
 * 執行異常與漲價偵測（D1～D4），一次掃描以 Map 分組，時間複雜度 O(N)。
 */
export function detectInsights(input: InsightInput, opts?: DetectInsightsOptions): Insight[] {
  const enabled: InsightRulePrefs = {
    ...DEFAULT_INSIGHT_RULE_PREFS,
    ...(opts?.enabled || {}),
  };

  const todayYmd = String(input.todayYmd || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(todayYmd)) return [];

  const todayYm = todayYmd.slice(0, 7);
  const dayOfMonth = Number(todayYmd.slice(8, 10));
  const cutoffYmd = addDaysYmd(todayYmd, -INSIGHT_THRESHOLDS.lookbackDays);

  const allLogs = input.cashflowLogs || [];
  const ledgers = input.ledgers ? [...input.ledgers] : null;
  const scopedLogs = filterCashFlowsByLedgerScope([...allLogs], input.ledgerScope, ledgers);
  const scopedLogIds = new Set<string>();
  for (const log of scopedLogs) scopedLogIds.add(log.id);

  // 可見帳本清單（有傳 ledgers 時用來過濾已刪除或無權查看帳本的紀錄）
  let visibleLedgerIds: Set<string> | null = null;
  if (ledgers && ledgers.length > 0) {
    visibleLedgerIds = new Set<string>([DEFAULT_LEDGER_ID]);
    for (const l of ledgers) {
      if (!l.deletedAt && l.id) visibleLedgerIds.add(l.id);
    }
  }

  // 拆帳自己那一份的來源流水帳 ID 集合（D1 排除）
  const splitSourceIds = new Set<string>();
  if (input.splitReceivables) {
    for (const rec of input.splitReceivables) {
      if (!rec.deletedAt && rec.sourceCashflowId) {
        splitSourceIds.add(rec.sourceCashflowId);
      }
    }
  }

  const results: Insight[] = [];

  // ==================== D1: 疑似重複記帳（一般交易 + 跨帳本發票精確比對） ====================
  if (enabled.duplicate) {
    // 1a. 跨可見帳本的發票號碼精確比對
    const invoiceGroups = new Map<string, CashFlowLog[]>();
    const invoiceNoById = new Map<string, string | null>();
    for (const log of allLogs) {
      if (log.deletedAt) continue;
      const lid = getEffectiveLedgerId(log);
      if (visibleLedgerIds && !visibleLedgerIds.has(lid)) continue;
      const inv = extractInvoiceNoFromLog(log);
      if (!inv) continue;
      invoiceNoById.set(log.id, inv);
      let grp = invoiceGroups.get(inv);
      if (!grp) {
        grp = [];
        invoiceGroups.set(inv, grp);
      }
      grp.push(log);
    }

    const crossLedgerDupInvoices = new Set<string>();
    for (const [invoiceNo, grp] of invoiceGroups) {
      if (grp.length < 2) continue;
      const ledgerSet = new Set<string>();
      let hasInScopeAndLookback = false;
      let latestDetectedYm = '';
      for (const log of grp) {
        ledgerSet.add(getEffectiveLedgerId(log));
        if (scopedLogIds.has(log.id) && log.date >= cutoffYmd && log.date <= todayYmd) {
          hasInScopeAndLookback = true;
          if (!latestDetectedYm || log.yearMonth > latestDetectedYm) {
            latestDetectedYm = log.yearMonth;
          }
        }
      }
      if (ledgerSet.size < 2 || !hasInScopeAndLookback) continue;
      crossLedgerDupInvoices.add(invoiceNo);

      const sortedLogs = grp.slice().sort((a, b) => a.id.localeCompare(b.id));
      const sortedLedgers = Array.from(ledgerSet).sort((a, b) => {
        if (a === DEFAULT_LEDGER_ID) return -1;
        if (b === DEFAULT_LEDGER_ID) return 1;
        return a.localeCompare(b);
      });
      results.push({
        id: `dup-invoice:${invoiceNo}`,
        kind: 'duplicate',
        level: 'warn',
        title: `發票 ${invoiceNo} 重複出現在 ${sortedLedgers.length} 個帳本（${sortedLogs.length} 筆）`,
        detail: {
          amountTwd: Math.round(Number(sortedLogs[0].twdAmount || 0)),
          count: sortedLogs.length,
        },
        logIds: sortedLogs.map((l) => l.id),
        ledgerIds: sortedLedgers,
        detectedFor: latestDetectedYm || todayYm,
      });
    }

    // 1b. 同帳本一般交易比對（35 天回顧內）
    const d1Buckets = new Map<string, CashFlowLog[]>();
    for (const log of scopedLogs) {
      if (log.date < cutoffYmd || log.date > todayYmd) continue;
      if (log.recurringDedupKey) continue;
      if (splitSourceIds.has(log.id)) continue;
      const inv = invoiceNoById.get(log.id);
      if (inv && crossLedgerDupInvoices.has(inv)) continue;
      const lid = getEffectiveLedgerId(log);
      const normName = normalizeInsightItemName(log.itemName);
      const keyLabel = normName ? `n:${normName}` : `c:${normalizeInsightItemName(log.category)}`;
      const amtKey = Math.round(Number(log.twdAmount || 0));
      const key = `${lid}\0${log.date}\0${amtKey}\0${keyLabel}`;
      let bucket = d1Buckets.get(key);
      if (!bucket) {
        bucket = [];
        d1Buckets.set(key, bucket);
      }
      bucket.push(log);
    }

    for (const bucket of d1Buckets.values()) {
      if (bucket.length < 2) continue;
      const comps = buildDuplicateComponents(bucket, invoiceNoById);
      for (const comp of comps) {
        const sorted = comp.slice().sort((a, b) => a.id.localeCompare(b.id));
        const lid = getEffectiveLedgerId(sorted[0]);
        const label = sorted[0].itemName?.trim() || sorted[0].category?.trim() || '未命名項目';
        results.push({
          id: `dup:${sorted.map((l) => l.id).join(':')}`,
          kind: 'duplicate',
          level: 'warn',
          title: `疑似重複記帳：「${label}」（${sorted.length} 筆）`,
          detail: {
            amountTwd: Math.round(Number(sorted[0].twdAmount || 0)),
            count: sorted.length,
          },
          logIds: sorted.map((l) => l.id),
          ledgerIds: [lid],
          detectedFor: sorted[0].yearMonth || todayYm,
        });
      }
    }
  }

  // ==================== 一次掃描準備 D2、D3、D4 所需的分組資料 ====================
  const prev4List = listPastCompleteMonths(todayYm, INSIGHT_THRESHOLDS.recurringWindowMonths);
  const prev4Set = new Set(prev4List);
  const prev3List = prev4List.slice(0, INSIGHT_THRESHOLDS.spikeBaselineMonths);
  const prev3Set = new Set(prev3List);
  const prev6List = listPastCompleteMonths(todayYm, INSIGHT_THRESHOLDS.largeLookbackMonths);
  const prev6Set = new Set(prev6List);

  // D2: normItemName -> { displayName, prevByMonth, currLogs }
  const d2Groups = new Map<
    string,
    {
      displayName: string;
      prevByMonth: Map<string, CashFlowLog[]>;
      currLogs: CashFlowLog[];
    }
  >();

  // D3: category -> { prevTotals (3 months), currTotal, currLogs }
  const d3Groups = new Map<
    string,
    {
      prevByMonth: Map<string, number>;
      currTotal: number;
      currLogs: CashFlowLog[];
    }
  >();

  // D4: `${type}\0${category}` -> { category, prevAmounts, currCandidates }
  const d4Groups = new Map<
    string,
    {
      category: string;
      prevAmounts: number[];
      currCandidates: CashFlowLog[];
    }
  >();

  const needScan = enabled.recurring_change || enabled.category_spike || enabled.large_single;
  if (needScan) {
    for (const log of scopedLogs) {
      if (log.date > todayYmd) continue;
      const ym = log.yearMonth;
      const amt = Number(log.twdAmount || 0);
      if (!Number.isFinite(amt) || amt <= 0) continue;

      const isCurr = ym === todayYm;

      // D2 收集：非自動入帳、消費性支出、有品名
      if (enabled.recurring_change && !log.recurringDedupKey && isCashFlowConsumption(log.type)) {
        if (isCurr || prev4Set.has(ym)) {
          const norm = normalizeInsightItemName(log.itemName);
          if (norm) {
            let g = d2Groups.get(norm);
            if (!g) {
              g = {
                displayName: log.itemName.trim(),
                prevByMonth: new Map(),
                currLogs: [],
              };
              d2Groups.set(norm, g);
            }
            if (isCurr) {
              g.currLogs.push(log);
              if (log.itemName.trim()) g.displayName = log.itemName.trim();
            } else {
              let mList = g.prevByMonth.get(ym);
              if (!mList) {
                mList = [];
                g.prevByMonth.set(ym, mList);
              }
              mList.push(log);
            }
          }
        }
      }

      // D3 收集：日常花費
      if (enabled.category_spike && log.type === CASHFLOW_TYPES.DAILY_EXPENSE) {
        if (isCurr || prev3Set.has(ym)) {
          const cat = String(log.category || '').trim() || '其他';
          let g = d3Groups.get(cat);
          if (!g) {
            g = { prevByMonth: new Map(), currTotal: 0, currLogs: [] };
            d3Groups.set(cat, g);
          }
          if (isCurr) {
            g.currTotal += amt;
            g.currLogs.push(log);
          } else {
            g.prevByMonth.set(ym, (g.prevByMonth.get(ym) || 0) + amt);
          }
        }
      }

      // D4 收集：排除收入、稅金與大額、投資流出、有明確 sinkingItemId；以「類型＋分類」分組
      // 自動入帳（recurringDedupKey）仍計入過去 6 個月中位數樣本，但不列為本月異常候選
      if (
        enabled.large_single &&
        !isCashFlowIncome(log.type) &&
        log.type !== CASHFLOW_TYPES.TAX_LARGE &&
        log.type !== CASHFLOW_TYPES.INVESTMENT &&
        !(log.sinkingItemId && log.sinkingItemId !== 'none')
      ) {
        if (isCurr || prev6Set.has(ym)) {
          const cat = String(log.category || '').trim() || '其他';
          const d4Key = `${log.type}\0${cat}`;
          let g = d4Groups.get(d4Key);
          if (!g) {
            g = { category: cat, prevAmounts: [], currCandidates: [] };
            d4Groups.set(d4Key, g);
          }
          if (isCurr) {
            if (!log.recurringDedupKey && amt >= INSIGHT_THRESHOLDS.largeMinAmountTwd) {
              g.currCandidates.push(log);
            }
          } else {
            g.prevAmounts.push(amt);
          }
        }
      }
    }
  }

  // ==================== D2: 固定費用變動（漲價／降價） ====================
  if (enabled.recurring_change) {
    for (const [normKey, g] of d2Groups) {
      if (g.currLogs.length === 0) continue;
      const singleMonthLogs: CashFlowLog[] = [];
      for (const ym of prev4List) {
        const list = g.prevByMonth.get(ym);
        if (list && list.length === 1) {
          singleMonthLogs.push(list[0]);
        }
      }
      if (singleMonthLogs.length < INSIGHT_THRESHOLDS.recurringMinMonths) continue;

      const amounts = singleMonthLogs.map((l) => Number(l.twdAmount || 0));
      const mean = amounts.reduce((s, v) => s + v, 0) / amounts.length;
      if (mean <= 0) continue;
      const variance = amounts.reduce((s, v) => s + (v - mean) ** 2, 0) / amounts.length;
      const cv = Math.sqrt(variance) / mean;
      if (cv > INSIGHT_THRESHOLDS.recurringMaxCv + EPS) continue;

      // 找出本月偏離過去平均最多的一筆
      let targetLog: CashFlowLog | null = null;
      let maxAbsDiff = -1;
      for (const log of g.currLogs) {
        const d = Math.abs(Number(log.twdAmount || 0) - mean);
        if (d > maxAbsDiff || (d === maxAbsDiff && targetLog && log.id < targetLog.id)) {
          maxAbsDiff = d;
          targetLog = log;
        }
      }
      if (!targetLog) continue;
      const currAmt = Number(targetLog.twdAmount || 0);
      const diff = currAmt - mean;
      const absDiff = Math.abs(diff);
      const absRatio = absDiff / mean;
      if (
        absDiff < INSIGHT_THRESHOLDS.recurringChangeMinTwd - EPS ||
        absRatio < INSIGHT_THRESHOLDS.recurringChangeRatio - EPS
      ) {
        continue;
      }

      const pct = Math.round((diff / mean) * 100);
      const direction = diff >= 0 ? '多' : '少';
      const relatedLogs = [targetLog, ...singleMonthLogs].sort((a, b) => a.id.localeCompare(b.id));
      const ledgerSet = new Set(relatedLogs.map((l) => getEffectiveLedgerId(l)));

      results.push({
        id: `rec-change:${todayYm}:${normKey}`,
        kind: 'recurring_change',
        level: 'info',
        title: `${g.displayName} 本月比過去平均${direction} ${Math.abs(pct)}%`,
        detail: {
          amountTwd: Math.round(currAmt),
          baselineTwd: Math.round(mean),
          pct,
          count: singleMonthLogs.length,
        },
        logIds: relatedLogs.map((l) => l.id),
        ledgerIds: Array.from(ledgerSet).sort(),
        detectedFor: todayYm,
      });
    }
  }

  // ==================== D3: 分類花費暴增 ====================
  if (enabled.category_spike) {
    const categoryBudgets = input.settings?.categoryBudgets || {};
    for (const [category, g] of d3Groups) {
      if (g.currTotal <= 0 || g.currLogs.length === 0) continue;
      // 該分類已設子預算時讓位（避免與子預算警示重複提醒）
      if (Number(categoryBudgets[category] || 0) > 0) continue;
      // 過去 3 個完整月份有任一月無資料時跳過
      let missingBaselineMonth = false;
      let prevSum = 0;
      for (const ym of prev3List) {
        const v = g.prevByMonth.get(ym) || 0;
        if (v <= 0) {
          missingBaselineMonth = true;
          break;
        }
        prevSum += v;
      }
      if (missingBaselineMonth) continue;

      const baselineAvg = prevSum / INSIGHT_THRESHOLDS.spikeBaselineMonths;
      if (baselineAvg <= 0) continue;

      const diff = g.currTotal - baselineAvg;
      const ratio = g.currTotal / baselineAvg;
      if (diff < INSIGHT_THRESHOLDS.spikeMinDiffTwd - EPS) continue;
      if (ratio <= INSIGHT_THRESHOLDS.spikeRatio + EPS) continue;

      // 月初保護：需已過 10 天（day > 10），除非本月至今已超過平均 2 倍
      if (
        dayOfMonth <= INSIGHT_THRESHOLDS.spikeMinDayOfMonth &&
        ratio <= INSIGHT_THRESHOLDS.spikeEarlyOverrideRatio + EPS
      ) {
        continue;
      }

      const pct = Math.round(((g.currTotal - baselineAvg) / baselineAvg) * 100);
      const sortedLogs = g.currLogs.slice().sort((a, b) => a.id.localeCompare(b.id));
      const ledgerIds = Array.from(new Set(sortedLogs.map((l) => getEffectiveLedgerId(l)))).sort();

      results.push({
        id: `spike:${todayYm}:${category}`,
        kind: 'category_spike',
        level: 'info',
        title: `「${category}」本月花費比近 3 月平均多 ${pct}%`,
        detail: {
          amountTwd: Math.round(g.currTotal),
          baselineTwd: Math.round(baselineAvg),
          pct,
          count: sortedLogs.length,
        },
        logIds: sortedLogs.map((l) => l.id),
        ledgerIds,
        detectedFor: todayYm,
      });
    }
  }

  // ==================== D4: 大額單筆 ====================
  if (enabled.large_single) {
    for (const g of d4Groups.values()) {
      if (g.currCandidates.length === 0) continue;
      if (g.prevAmounts.length < INSIGHT_THRESHOLDS.largeMinSamples) continue;

      const median = computeMedian(g.prevAmounts);
      if (median <= 0) continue;

      const threshold = median * INSIGHT_THRESHOLDS.largeMedianMultiplier;
      for (const log of g.currCandidates) {
        const amt = Number(log.twdAmount || 0);
        if (amt <= threshold + EPS || amt < INSIGHT_THRESHOLDS.largeMinAmountTwd - EPS) continue;

        const multiple = Math.round((amt / median) * 10) / 10;
        const pct = Math.round(((amt - median) / median) * 100);
        const label = log.itemName?.trim() || g.category;
        results.push({
          id: `large:${log.id}`,
          kind: 'large_single',
          level: 'info',
          title: `大額單筆：「${label}」約為同分類中位數的 ${multiple} 倍`,
          detail: {
            amountTwd: Math.round(amt),
            baselineTwd: Math.round(median),
            pct,
          },
          logIds: [log.id],
          ledgerIds: [getEffectiveLedgerId(log)],
          detectedFor: log.yearMonth || todayYm,
        });
      }
    }
  }

  results.sort((a, b) => {
    if (a.level !== b.level) return a.level === 'warn' ? -1 : 1;
    if (a.kind !== b.kind) return KIND_ORDER[a.kind] - KIND_ORDER[b.kind];
    return a.id.localeCompare(b.id);
  });

  return results;
}
