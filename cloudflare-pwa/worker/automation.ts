import { APP_TIMEZONE, CASHFLOW_TYPES } from '../shared/constants';
import { resolveFxRate } from '../shared/currency';
import { getDatePartsInTimeZone, previousYearMonth } from '../shared/dates';
import { countD1Queries } from './d1Budget';
import { createBudgetedFetch, refreshMarketData, type FetchLike, type TwseMisProxyConfig } from './market';
import { cleanupExpiredAuthData } from './auth';
import { cleanupMcpData } from './mcp/auth';
import { syncDividendSchedule } from './dividendSchedule';
import {
  computeAssetTwdValue,
  computeLoanAmortizationSummary,
  computeSavingsAccountSummary,
  computeSinkingReserveForMonth,
  computeStockPositionSummary,
  ensureActiveLedgers,
  isStockAsset,
  resolveSinkingItemForLog,
  getEffectiveLedgerId,
  isAssetIncludedInNetWorth,
  isLedgerIncludedInNetWorth,
} from '../shared/calculations';
import {
  buildMonthlyDedupKey,
  buildRecurringItemMonthKey,
  resolveRecurringEntryDate,
  shouldPostRecurringItem,
} from '../shared/recurring';
import {
  buildInstallmentDedupKey,
  computeCreditCardSummary,
  computeInstallmentScheduleAmounts,
  getInstallmentEntryDate,
  monthsBetweenYm,
} from '../shared/creditCard';
import { roundTo } from '../shared/format';
import type { AssetItem, NetWorthSnapshotItem } from '../shared/types';
import { assertUserId, ensureAppSettings, exportFullSnapshot } from './sync';
import { serializeNetWorthBreakdown } from '../shared/netWorthCustom';
import {
  MAX_NET_WORTH_ITEM_NAME_LEN,
  normalizeSnapshotSubCategory,
  serializeNetWorthItems,
} from '../shared/netWorthItems';
import { shouldSkipRecurringForTrial } from '../shared/subscriptionRadar';

/**
 * Calendar date of `date` in the app time zone. v1.8.13: uses Intl.DateTimeFormat with APP_TIMEZONE (env var,
 * default Asia/Taipei) instead of a hard-coded +8 hour shift. The name is kept for existing callers.
 */
export function getTaiwanDateParts(
  date: Date,
  timeZone: string = currentAppTimeZone
): {
  year: number;
  month: number;
  day: number;
  ymd: string;
  yearMonth: string;
} {
  return getDatePartsInTimeZone(date, timeZone);
}

let currentAppTimeZone: string = APP_TIMEZONE;
/** Called once per invocation with env.APP_TIMEZONE. */
export function setAppTimeZone(timeZone: string | undefined): void {
  currentAppTimeZone = timeZone && timeZone.trim() ? timeZone.trim() : APP_TIMEZONE;
}

export function isTaiwanMonthEnd(date: Date, timeZone: string = currentAppTimeZone): boolean {
  const tomorrow = getDatePartsInTimeZone(new Date(date.getTime() + 24 * 60 * 60 * 1000), timeZone);
  return tomorrow.day === 1;
}

/**
 * M14 (v1.8.12): validates an explicitly requested posting period. Both values must be given together, as
 * integers, with month 1–12 and a plausible year; omitting both means "the current Taipei month".
 */
export function validateRecurringPeriod(
  year: unknown,
  month: unknown
): { ok: true; year?: number; month?: number } | { ok: false; error: string } {
  const hasYear = year !== undefined && year !== null;
  const hasMonth = month !== undefined && month !== null;
  if (!hasYear && !hasMonth) return { ok: true };
  if (!hasYear || !hasMonth) return { ok: false, error: '請同時指定入帳的年份與月份。' };
  if (typeof year !== 'number' || !Number.isInteger(year) || year < 2000 || year > 2100) {
    return { ok: false, error: '入帳年份需為 2000～2100 之間的整數。' };
  }
  if (typeof month !== 'number' || !Number.isInteger(month) || month < 1 || month > 12) {
    return { ok: false, error: '入帳月份需為 1～12 之間的整數。' };
  }
  return { ok: true, year, month };
}

export async function runMonthlyRecurringD1(
  db: D1Database,
  userId: string,
  targetYear?: number,
  targetMonth?: number,
  opts: {
    shouldStop?: () => boolean;
    /** v1.8.13 review: catch-up after the 1st only posts items created before this local date (YYYY-MM-DD) */
    itemsCreatedBeforeYmd?: string;
    /** v1.8.13 review: a soft-deleted entry of this month counts as posted (scheduled runs never resurrect it) */
    keepDeletedEntries?: boolean;
  } = {}
): Promise<{
  yearMonth: string;
  insertedCount: number;
  skippedCount: number;
  deactivatedOneTimeCount: number;
  fxRate: number;
  /** H6: false when the run stopped early (budget / epoch change); a later run resumes (ON CONFLICT dedup) */
  complete: boolean;
}> {
  const uid = assertUserId(userId);
  const period = validateRecurringPeriod(targetYear, targetMonth);
  if (!period.ok) throw new Error(period.error);
  const settings = await ensureAppSettings(db, uid);
  const nowParts = getTaiwanDateParts(new Date());
  const year = targetYear || nowParts.year;
  const month = targetMonth || nowParts.month;
  const yearMonth = `${year}-${String(month).padStart(2, '0')}`;
  const usdRate = settings.usdTwdRate;
  const nowIso = new Date().toISOString();

  // R-5: Capture the data epoch together with the reads below. Every insert is guarded by it, so a replace
  // import landing mid-run can never receive entries generated from the pre-restore recurring items.
  await db
    .prepare('INSERT OR IGNORE INTO user_sync_state (user_id, change_seq, data_epoch, updated_at) VALUES (?, 0, 1, ?)')
    .bind(uid, nowIso)
    .run();
  const epochRow = await db
    .prepare('SELECT data_epoch FROM user_sync_state WHERE user_id = ?')
    .bind(uid)
    .first<{ data_epoch: number }>();
  const expectedEpoch = Number(epochRow?.data_epoch ?? 1);
  const epochGuard = '(SELECT data_epoch FROM user_sync_state WHERE user_id = ?) = ?';
  const epochChanged = async (): Promise<boolean> => {
    const row = await db
      .prepare('SELECT data_epoch FROM user_sync_state WHERE user_id = ?')
      .bind(uid)
      .first<{ data_epoch: number }>();
    return Number(row?.data_epoch ?? 1) !== expectedEpoch;
  };

  const existingRows = await db
    .prepare(
      `SELECT type, item_name, amount, currency, recurring_dedup_key, ledger_id
       FROM cashflow_logs
       WHERE user_id = ? AND year_month = ? AND source = '自動入帳'${opts.keepDeletedEntries ? '' : ' AND deleted_at IS NULL'}`
    )
    .bind(uid, yearMonth)
    .all<{
      type: string;
      item_name: string;
      amount: number;
      currency: string;
      recurring_dedup_key: string | null;
      ledger_id?: string | null;
    }>();

  // M5: new rows are keyed by recurring item id + month. Rows posted before v1.8.12 (or restored from a backup
  // without a key) carry the legacy name-based key: each such row counts as "already posted" for exactly one
  // matching item, preferring an item with the same amount and currency.
  const existingKeys = new Set<string>();
  const legacyRows: Array<{ key: string; amount: number; currency: string; consumed: boolean }> = [];
  for (const r of existingRows.results) {
    const key = r.recurring_dedup_key || '';
    if (key.startsWith('rec:')) {
      existingKeys.add(key);
    } else {
      legacyRows.push({
        key: key || buildMonthlyDedupKey(yearMonth, r.type, r.item_name, r.ledger_id || 'default'),
        amount: Number(r.amount),
        currency: String(r.currency || 'TWD'),
        consumed: false,
      });
    }
  }

  const recurringRows = await db
    .prepare(`SELECT * FROM recurring_items WHERE user_id = ? AND status = '啟用' AND deleted_at IS NULL`)
    .bind(uid)
    .all<{
      id: string;
      item_name: string;
      category: string;
      type: string;
      amount: number;
      currency: string;
      cycle: string;
      billing_spec: string;
      note: string;
      linked_account_id: string | null;
      ledger_id?: string | null;
      /** v1.13.1 (migration 0022); absent before the migration = the 1st */
      post_day?: number | null;
      /** v2.41.0 (migration 0036); optional free trial end date YYYY-MM-DD */
      trial_end_date?: string | null;
    }>();

  let insertedCount = 0;
  let skippedCount = 0;
  let deactivatedOneTimeCount = 0;

  const dueItems = recurringRows.results.filter(
    (item) =>
      item.item_name &&
      item.type &&
      item.amount > 0 &&
      shouldPostRecurringItem(item.cycle, item.billing_spec, year, month) &&
      !shouldSkipRecurringForTrial(item.trial_end_date, resolveRecurringEntryDate(yearMonth, item.post_day)) &&
      (!opts.itemsCreatedBeforeYmd ||
        getTaiwanDateParts(new Date(String((item as { created_at?: string }).created_at || '1970-01-01T00:00:00.000Z'))).ymd <
          opts.itemsCreatedBeforeYmd)
  );
  const legacyCovered = new Set<string>();
  const legacyKeyOf = (item: (typeof dueItems)[number]) =>
    buildMonthlyDedupKey(yearMonth, item.type, item.item_name, String(item.ledger_id || 'default').trim() || 'default');
  // Pass 1: exact matches (same amount & currency) consume legacy rows first; pass 2: any remaining same-key item
  for (const exact of [true, false]) {
    for (const item of dueItems) {
      if (legacyCovered.has(item.id) || existingKeys.has(buildRecurringItemMonthKey(item.id, yearMonth))) continue;
      const lk = legacyKeyOf(item);
      const row = legacyRows.find(
        (r) =>
          !r.consumed &&
          r.key === lk &&
          (!exact || (r.amount === Number(item.amount) && r.currency === String(item.currency || 'TWD')))
      );
      if (row) {
        row.consumed = true;
        legacyCovered.add(item.id);
      }
    }
  }

  let complete = true;
  for (const item of dueItems) {
    if (opts.shouldStop?.()) {
      complete = false; // H6: per-invocation budget nearly used — the next scheduled run continues
      break;
    }
    const ledgerId = String(item.ledger_id || 'default').trim() || 'default';
    const dedupKey = buildRecurringItemMonthKey(item.id, yearMonth);
    if (existingKeys.has(dedupKey) || legacyCovered.has(item.id)) {
      skippedCount++;
      continue;
    }

    const fxRate = resolveFxRate(item.currency, settings);
    const twdAmount = Math.round(item.amount * fxRate);
    let cycleTag = '';
    if (item.cycle === '年繳') cycleTag = '[年繳到期] ';
    else if (item.cycle === '特定月份') cycleTag = '[特定月份] ';
    else if (item.cycle === '一次性') cycleTag = '[一次性排程] ';
    const finalNote = `${cycleTag}${item.note || ''}`.trim();

    const ensureSyncStmt = db
      .prepare('INSERT OR IGNORE INTO user_sync_state (user_id, change_seq, data_epoch, updated_at) VALUES (?, 0, 1, ?)')
      .bind(uid, nowIso);
    const bumpSyncStmt = db
      .prepare('UPDATE user_sync_state SET change_seq = change_seq + 1, updated_at = ? WHERE user_id = ?')
      .bind(nowIso, uid);

    const insertStmt = db
      .prepare(
        `INSERT INTO cashflow_logs
          (user_id, id, date, year_month, type, category, item_name, amount, currency, fx_rate, twd_amount, source, note, recurring_dedup_key, linked_account_id, ledger_id, created_at, updated_at, deleted_at, version, change_seq)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '自動入帳', ?, ?, ?, ?, ?, ?, NULL, 1, COALESCE((SELECT change_seq FROM user_sync_state WHERE user_id = ?), 0)
         WHERE ${epochGuard}
         ON CONFLICT DO NOTHING`
      )
      .bind(
        uid,
        crypto.randomUUID(),
        // v1.13.1: dated on the item's posting day (clamped to the month's last day); default the 1st
        resolveRecurringEntryDate(yearMonth, item.post_day),
        yearMonth,
        item.type,
        item.category || '其他',
        item.item_name,
        item.amount,
        item.currency,
        fxRate,
        twdAmount,
        finalNote,
        dedupKey,
        item.linked_account_id || null,
        ledgerId,
        nowIso,
        nowIso,
        uid,
        uid,
        expectedEpoch
      );

    if (item.cycle === '一次性') {
      const suffix = `[已一次性入帳 ${yearMonth}]`;
      const updatedNote = item.note ? `${item.note} ${suffix}` : suffix;
      const deactivateStmt = db
        .prepare(
          `UPDATE recurring_items SET status = '停用', note = ?, updated_at = ?, version = version + 1,
              change_seq = COALESCE((SELECT change_seq FROM user_sync_state WHERE user_id = ?), 0)
           WHERE user_id = ? AND id = ? AND ${epochGuard} AND changes() > 0`
        )
        .bind(updatedNote, nowIso, uid, uid, item.id, uid, expectedEpoch);
      const results = await db.batch([ensureSyncStmt, bumpSyncStmt, insertStmt, deactivateStmt]);
      if (Number(results[2]?.meta?.changes ?? 0) === 0) {
        if (await epochChanged()) {
          complete = false;
          break; // R-5: epoch changed — stop this run
        }
        skippedCount++; // M5: a concurrent run posted it first (ON CONFLICT DO NOTHING)
        existingKeys.add(dedupKey);
        continue;
      }
      deactivatedOneTimeCount++;
    } else {
      const results = await db.batch([ensureSyncStmt, bumpSyncStmt, insertStmt]);
      if (Number(results[2]?.meta?.changes ?? 0) === 0) {
        if (await epochChanged()) {
          complete = false;
          break; // R-5: epoch changed — stop this run
        }
        skippedCount++; // M5: a concurrent run posted it first (ON CONFLICT DO NOTHING)
        existingKeys.add(dedupKey);
        continue;
      }
    }

    existingKeys.add(dedupKey);
    insertedCount++;
  }

  return {
    yearMonth,
    insertedCount,
    skippedCount,
    deactivatedOneTimeCount,
    fxRate: usdRate,
    complete,
  };
}

export async function runMonthEndSnapshotD1(
  db: D1Database,
  userId: string,
  targetDate = new Date()
): Promise<{
  yearMonth: string;
  totalAssets: number;
  totalLiabilities: number;
  netWorth: number;
  updated: boolean;
}> {
  const uid = assertUserId(userId);
  const exported = await exportFullSnapshot(db, uid);
  const parts = getTaiwanDateParts(targetDate);
  const yearMonth = parts.yearMonth;
  // v1.8.13: the snapshot is "as of" its date — entries dated after it (future-dated entries, or everything after
  // the date when a missed snapshot is caught up later) are not counted in savings or holdings.
  const full = {
    ...exported,
    cashflowLogs: exported.cashflowLogs.filter((l) => l.date <= parts.ymd),
    savingsAdjustments: (exported.savingsAdjustments || []).filter((a) => a.date <= parts.ymd),
    stockTransactions: (exported.stockTransactions || []).filter((t) => t.date <= parts.ymd),
  };
  const nowIso = new Date().toISOString();

  let totalAssets = 0;
  let totalLiabilities = 0;
  let highLiquidityAssets = 0;
  let investmentAssets = 0;
  let insuranceAssets = 0;
  // v2.11.0 (0031): TWD value per sub-category, for the custom net-worth statistic
  const breakdownAssets: Record<string, number> = {};
  const breakdownLiabilities: Record<string, number> = {};
  // v2.79.0 (0044, Pkg NS1): per-account / per-holding / per-liability snapshot items
  const snapshotItems: NetWorthSnapshotItem[] = [];
  const ledgerNameMap = new Map(ensureActiveLedgers(full.ledgers).map((l) => [l.id, l.name]));

  const evaluateAssetForSnapshot = (
    item: AssetItem
  ): {
    twdValue: number;
    amount: number | null;
    isStock: boolean;
    ticker?: string;
    shares?: number;
    price?: number;
    costBasis?: number | null;
  } => {
    const fx = full.settings;
    if (item.isCreditCard) {
      const s = computeCreditCardSummary(item, full.cashflowLogs, full.savingsAdjustments || [], [], fx, parts.ymd);
      return { twdValue: s.currentBalanceTwd, amount: s.currentBalanceNative, isStock: false };
    }
    if (item.isLinkedSavings) {
      if (item.balanceAnchorDate && item.balanceAnchorDate > parts.ymd) {
        // v1.8.13 review: the savings anchor was reset AFTER the snapshot date (e.g. a missed snapshot caught up
        // later). The anchor amount already includes the entries between the snapshot date and the anchor — back
        // them out so the snapshot shows the balance as of its own date.
        const logs = exported.cashflowLogs;
        const adjs = exported.savingsAdjustments || [];
        const isForeign = String(item.currency || 'TWD').toUpperCase() !== 'TWD';
        const price = item.ticker ? item.unitPrice : item.unitPrice || 1;
        const baseNative = isForeign ? item.quantityOrAmount * price : 0;
        const afterSnapshot = computeSavingsAccountSummary(
          { ...item, quantityOrAmount: 0, balanceAnchorDate: parts.ymd, balanceAnchorAt: '9999-12-31T23:59:59.999Z' },
          logs,
          adjs,
          fx
        );
        const afterAnchor = computeSavingsAccountSummary({ ...item, quantityOrAmount: 0 }, logs, adjs, fx);
        const twdValue = computeAssetTwdValue(item, fx) - (afterSnapshot.currentBalanceTwd - afterAnchor.currentBalanceTwd);
        const amount = isForeign
          ? roundTo(baseNative - (afterSnapshot.currentBalanceNative - afterAnchor.currentBalanceNative), 2)
          : twdValue;
        return { twdValue, amount, isStock: false };
      }
      const s = computeSavingsAccountSummary(item, full.cashflowLogs, full.savingsAdjustments || [], fx);
      return { twdValue: s.currentBalanceTwd, amount: s.currentBalanceNative, isStock: false };
    }
    if (isStockAsset(item)) {
      const ticker = item.ticker ? String(item.ticker).trim() : undefined;
      // SDD §3.2: branch on whether the ENTIRE filtered stockTransactions list is non-empty (matches computeAssetEffectiveTwdValue)
      if (full.stockTransactions.length > 0) {
        const s = computeStockPositionSummary(item, full.stockTransactions, fx);
        return {
          twdValue: s.marketValueTwd,
          amount: s.marketValue,
          isStock: true,
          ticker,
          shares: s.currentShares,
          price: s.marketPrice,
          costBasis: s.hasCostBasis ? s.costBasis : null,
        };
      }
      const shares = Number(item.quantityOrAmount || 0);
      // Match computeAssetTwdValue: a tickerless item with unitPrice 0 treats unit price as 1
      const price = item.ticker ? Number(item.unitPrice || 0) : Number(item.unitPrice || 1);
      const amount = roundTo(shares * price, 2);
      const costBasis = item.costBasis !== null && item.costBasis !== undefined ? Number(item.costBasis) : null;
      return {
        twdValue: computeAssetTwdValue(item, fx),
        amount,
        isStock: true,
        ticker,
        shares,
        price,
        costBasis,
      };
    }
    if (item.majorType === '負債' && item.isAmortizingLoan) {
      const s = computeLoanAmortizationSummary(item, fx, parts.ymd);
      return { twdValue: s.currentBalanceTwd, amount: s.currentBalance, isStock: false };
    }
    const price = item.ticker ? item.unitPrice : item.unitPrice || 1;
    return {
      twdValue: computeAssetTwdValue(item, fx),
      amount: Number(item.quantityOrAmount || 0) * Number(price || 0),
      isStock: false,
    };
  };

  for (const item of full.assetItems) {
    // SDD §3.1: skip deleted and watchlist items; include excluded items with included: false
    if (item.deletedAt || item.isWatchlist) continue;
    if (item.majorType !== '資產' && item.majorType !== '負債') continue;
    const included = isAssetIncludedInNetWorth(item, full.ledgers);
    const val = evaluateAssetForSnapshot(item);
    const twdValue = Math.round(val.twdValue);
    // Keep holdings with shares > 0 even when quote/price is 0 so they never silently vanish
    if (twdValue === 0 && !(val.isStock && (val.shares ?? 0) > 0)) continue;

    const side: 'asset' | 'liability' = item.majorType === '資產' ? 'asset' : 'liability';
    const subCategory = normalizeSnapshotSubCategory(item.subCategory, side);
    const ledgerId = getEffectiveLedgerId(item);
    const ledgerName = (ledgerNameMap.get(ledgerId) || '').slice(0, MAX_NET_WORTH_ITEM_NAME_LEN);
    const currency = String(item.currency || 'TWD').trim().toUpperCase() || 'TWD';
    const fxRate = resolveFxRate(item.currency, full.settings);

    const snapshotItem: NetWorthSnapshotItem = {
      assetId: item.id,
      name: String(item.itemName || '').trim().slice(0, MAX_NET_WORTH_ITEM_NAME_LEN),
      side,
      subCategory,
      ledgerId,
      ledgerName,
      included,
      currency,
      fxRate,
      amount: val.amount,
      twdValue,
    };
    if (val.isStock) {
      if (val.ticker) snapshotItem.ticker = val.ticker;
      snapshotItem.shares = val.shares ?? 0;
      snapshotItem.price = val.price ?? 0;
      snapshotItem.costBasis = val.costBasis ?? null;
    }
    snapshotItems.push(snapshotItem);

    if (!included) continue;
    if (side === 'asset') {
      totalAssets += twdValue;
      breakdownAssets[subCategory] = (breakdownAssets[subCategory] || 0) + twdValue;
      if (item.liquidity === '高流動' || item.isLinkedSavings) highLiquidityAssets += twdValue;
      if (
        item.subCategory === '台股' ||
        item.subCategory === '美股/ETF' ||
        item.subCategory === '中信基金' ||
        item.subCategory === '結構性商品'
      ) {
        investmentAssets += twdValue;
      }
      if (item.subCategory === '保單(保價金)') insuranceAssets += twdValue;
    } else {
      totalLiabilities += twdValue;
      breakdownLiabilities[subCategory] = (breakdownLiabilities[subCategory] || 0) + twdValue;
    }
  }

  const netWorth = Math.round(totalAssets - totalLiabilities);
  const breakdownJson = serializeNetWorthBreakdown({ assets: breakdownAssets, liabilities: breakdownLiabilities });
  const itemsJson = serializeNetWorthItems(snapshotItems);

  let monthlyIncome = 0;
  let monthlyCoreExpense = 0;
  for (const l of full.cashflowLogs) {
    if (l.yearMonth !== yearMonth) continue;
    if (!isLedgerIncludedInNetWorth(getEffectiveLedgerId(l), full.ledgers)) continue;
    if (l.type === CASHFLOW_TYPES.FIXED_INCOME || l.type === CASHFLOW_TYPES.OTHER_INCOME) {
      monthlyIncome += l.twdAmount;
    } else if (
      l.type === CASHFLOW_TYPES.FIXED_EXPENSE ||
      l.type === CASHFLOW_TYPES.SUBSCRIPTION ||
      l.type === CASHFLOW_TYPES.DAILY_EXPENSE
    ) {
      monthlyCoreExpense += l.twdAmount;
    } else if (l.type === CASHFLOW_TYPES.TAX_LARGE && !resolveSinkingItemForLog(l, full.sinkingItems)) {
      // v2.5.0: a 大額 entry that belongs to no 攤提 counts in the month it happened
      monthlyCoreExpense += l.twdAmount;
    }
  }

  // v2.1.0: 只計入快照月份在期間內的攤提
  const monthlySinking = computeSinkingReserveForMonth(full.sinkingItems, yearMonth);

  const totalConsumption = Math.round(monthlyCoreExpense + monthlySinking);
  const savingsRate =
    monthlyIncome > 0 ? Math.round(((monthlyIncome - totalConsumption) / monthlyIncome) * 10000) / 10000 : 0;

  const existing = await db
    .prepare('SELECT year_month FROM networth_history WHERE user_id = ? AND year_month = ?')
    .bind(uid, yearMonth)
    .first();
  const updated = Boolean(existing);

  const values = [
    uid,
    yearMonth,
    parts.ymd,
    Math.round(totalAssets),
    Math.round(totalLiabilities),
    netWorth,
    Math.round(highLiquidityAssets),
    Math.round(investmentAssets),
    Math.round(insuranceAssets),
    Math.round(monthlyIncome),
    totalConsumption,
    savingsRate,
    `自動快照 @ ${parts.ymd}`,
    nowIso,
  ];
  // v2.79.0 (Pkg NS1 §3.5): retry by removing whichever optional column SQLite reports as missing,
  // independent of error order (up to 2 retries for breakdown_json and items_json).
  const optionalCols: Array<{ col: 'breakdown_json' | 'items_json'; val: string }> = [
    { col: 'breakdown_json', val: breakdownJson },
    { col: 'items_json', val: itemsJson },
  ];
  const writeSnapshot = (cols: typeof optionalCols) => {
    const colSql = cols.map((c) => `, ${c.col}`).join('');
    const phSql = cols.map(() => ', ?').join('');
    const colVals = cols.map((c) => c.val);
    return db.batch([
      db
        .prepare('INSERT OR IGNORE INTO user_sync_state (user_id, change_seq, data_epoch, updated_at) VALUES (?, 0, 1, ?)')
        .bind(uid, nowIso),
      db
        .prepare('UPDATE user_sync_state SET change_seq = change_seq + 1, updated_at = ? WHERE user_id = ?')
        .bind(nowIso, uid),
      db
        .prepare(
          `INSERT OR REPLACE INTO networth_history
            (user_id, year_month, snapshot_date, total_assets, total_liabilities, net_worth, high_liquidity_assets, investment_assets, insurance_assets, monthly_income, monthly_consumption, savings_rate, note, updated_at${colSql}, change_seq)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${phSql}, COALESCE((SELECT change_seq FROM user_sync_state WHERE user_id = ?), 0))`
        )
        .bind(...values, ...colVals, uid),
    ]);
  };
  let remainingCols = optionalCols.slice();
  for (let attempt = 0; attempt <= optionalCols.length; attempt++) {
    try {
      await writeSnapshot(remainingCols);
      break;
    } catch (err) {
      const msg = String((err as Error)?.message || err);
      const isMissingColErr = /no such column|has no column/i.test(msg);
      const missingIdx = isMissingColErr
        ? remainingCols.findIndex((c) => new RegExp(`\\b${c.col}\\b`, 'i').test(msg))
        : -1;
      if (missingIdx === -1) throw err;
      remainingCols = remainingCols.filter((_, i) => i !== missingIdx);
    }
  }

  return {
    yearMonth,
    totalAssets: Math.round(totalAssets),
    totalLiabilities: Math.round(totalLiabilities),
    netWorth,
    updated,
  };
}

export async function runMonthlyRecurringAllUsersD1(
  db: D1Database,
  targetYear?: number,
  targetMonth?: number
): Promise<{ userCount: number; totalInserted: number; totalSkipped: number }> {
  const users = await db.prepare('SELECT id FROM users WHERE is_active = 1').all<{ id: string }>();
  let totalInserted = 0;
  let totalSkipped = 0;
  for (const u of users.results) {
    try {
      const res = await runMonthlyRecurringD1(db, u.id, targetYear, targetMonth);
      totalInserted += res.insertedCount;
      totalSkipped += res.skippedCount;
    } catch {
      // Isolate per-user cron errors so other users still complete
    }
  }
  return { userCount: users.results.length, totalInserted, totalSkipped };
}

export async function runMonthEndSnapshotAllUsersD1(
  db: D1Database,
  targetDate = new Date()
): Promise<{ userCount: number }> {
  const users = await db.prepare('SELECT id FROM users WHERE is_active = 1').all<{ id: string }>();
  for (const u of users.results) {
    try {
      await runMonthEndSnapshotD1(db, u.id, targetDate);
    } catch {
      // Isolate per-user cron errors
    }
  }
  return { userCount: users.results.length };
}

/* ============================== H6: scheduled automation ============================== */

/** H6: D1 queries kept free at the end of a scheduled invocation (bookkeeping writes). */
const SCHEDULED_D1_RESERVE = 4;
/** H6: D1 queries one month-end snapshot uses (baseline + delta read + existing check + write + run mark). */
const SNAPSHOT_QUERIES_PER_USER = 5;

async function markAutomationRun(
  db: D1Database,
  uid: string,
  kind: 'recurring' | 'snapshot' | 'installments',
  period: string,
  status: 'done' | 'partial' | 'failed',
  detail: string
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO automation_runs (user_id, kind, period, status, detail, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, kind, period) DO UPDATE SET
         status = CASE WHEN automation_runs.status = 'done' THEN 'done' ELSE excluded.status END,
         detail = excluded.detail,
         updated_at = excluded.updated_at`
    )
    .bind(uid, kind, period, status, detail.slice(0, 500), new Date().toISOString())
    .run();
}

/** An instant whose calendar date (in any zone within ±12h) is the last day of the month before `yearMonth`. */
function lastDayOfPreviousMonth(yearMonth: string): Date {
  const [y, m] = yearMonth.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1) - 12 * 60 * 60 * 1000);
}

/**
 * Phase 7 (v1.15.0): Idempotent monthly auto-posting for active installment plans.
 * Posts due installments for `targetYear`/`targetMonth`, prevents duplicate entries via
 * (installment_plan_id, installment_seq) + recurring_dedup_key, and automatically marks
 * plans as `completed` once their final installment is posted.
 */
export async function runMonthlyInstallmentsD1(
  db: D1Database,
  userId: string,
  targetYear?: number,
  targetMonth?: number,
  opts: {
    shouldStop?: () => boolean;
    keepDeletedEntries?: boolean;
  } = {}
): Promise<{
  yearMonth: string;
  insertedCount: number;
  skippedCount: number;
  completedCount: number;
  complete: boolean;
}> {
  const uid = assertUserId(userId);
  const period = validateRecurringPeriod(targetYear, targetMonth);
  if (!period.ok) throw new Error(period.error);
  const nowParts = getTaiwanDateParts(new Date());
  const year = targetYear || nowParts.year;
  const month = targetMonth || nowParts.month;
  const yearMonth = `${year}-${String(month).padStart(2, '0')}`;
  const nowIso = new Date().toISOString();

  let planRows: D1Result<{
    id: string;
    ledger_id: string;
    card_account_id: string | null;
    item_name: string;
    category: string;
    total_amount: number;
    total_installments: number;
    posted_installments: number;
    start_ym: string;
    post_day: number;
    currency: string;
    note: string;
  }>;
  try {
    planRows = await db
      .prepare(`SELECT * FROM installment_plans WHERE user_id = ? AND status = 'active' AND deleted_at IS NULL`)
      .bind(uid)
      .all();
  } catch (err) {
    if (/no such table:\s*installment_plans/i.test(err instanceof Error ? err.message : String(err))) {
      return { yearMonth, insertedCount: 0, skippedCount: 0, completedCount: 0, complete: true };
    }
    throw err;
  }

  const activePlans = planRows.results || [];
  if (!activePlans.length) {
    return { yearMonth, insertedCount: 0, skippedCount: 0, completedCount: 0, complete: true };
  }

  const settings = await ensureAppSettings(db, uid);
  await db
    .prepare('INSERT OR IGNORE INTO user_sync_state (user_id, change_seq, data_epoch, updated_at) VALUES (?, 0, 1, ?)')
    .bind(uid, nowIso)
    .run();
  const epochRow = await db
    .prepare('SELECT data_epoch FROM user_sync_state WHERE user_id = ?')
    .bind(uid)
    .first<{ data_epoch: number }>();
  const expectedEpoch = Number(epochRow?.data_epoch ?? 1);
  const epochGuard = '(SELECT data_epoch FROM user_sync_state WHERE user_id = ?) = ?';

  const existingLogsRes = await db
    .prepare(
      `SELECT installment_plan_id, installment_seq, recurring_dedup_key
       FROM cashflow_logs
       WHERE user_id = ? AND (installment_plan_id IS NOT NULL OR recurring_dedup_key LIKE 'inst:%')${opts.keepDeletedEntries ? '' : ' AND deleted_at IS NULL'}`
    )
    .bind(uid)
    .all<{
      installment_plan_id: string | null;
      installment_seq: number | null;
      recurring_dedup_key: string | null;
    }>();

  const existingKeys = new Set<string>();
  for (const r of existingLogsRes.results || []) {
    if (r.installment_plan_id && r.installment_seq) {
      existingKeys.add(buildInstallmentDedupKey(r.installment_plan_id, Number(r.installment_seq)));
    }
    if (r.recurring_dedup_key && r.recurring_dedup_key.startsWith('inst:')) {
      existingKeys.add(r.recurring_dedup_key);
    }
  }

  let insertedCount = 0;
  let skippedCount = 0;
  let completedCount = 0;
  let complete = true;

  // v1.15.0 review finding 2: post every installment that is due up to `yearMonth` and not posted yet — not only the
  // one of `yearMonth`. Otherwise a plan whose start month is in the past, or one created after this month's run,
  // permanently lost the skipped installments while posted_installments jumped past them.
  // posted_installments is "installments already paid before / posted so far": posting starts after it.
  planLoop: for (const plan of activePlans) {
    const totalInst = Number(plan.total_installments);
    const monthSeq = monthsBetweenYm(plan.start_ym, yearMonth) + 1;
    if (monthSeq < 1 || monthSeq > totalInst) continue;
    const dueSeq = monthSeq;
    let postedSoFar = Number(plan.posted_installments || 0);
    if (postedSoFar >= dueSeq) {
      skippedCount += 1; // this month's installment is already posted (idempotent re-run)
      continue;
    }
    for (let seq = postedSoFar + 1; seq <= dueSeq; seq++) {
      if (opts.shouldStop?.()) {
        complete = false;
        break planLoop;
      }
      const dedupKey = buildInstallmentDedupKey(plan.id, seq);
      if (existingKeys.has(dedupKey)) {
        skippedCount += 1;
        continue;
      }

      const schedule = computeInstallmentScheduleAmounts(
        Number(plan.total_amount),
        Number(plan.total_installments),
        String(plan.currency || 'TWD')
      );
      const amount = schedule[seq - 1] ?? 0;
      if (amount <= 0) {
        skippedCount += 1;
        continue;
      }

      const entryDate = getInstallmentEntryDate(plan.start_ym, seq, Number(plan.post_day || 1));
      const fxRate = resolveFxRate(String(plan.currency || 'TWD'), settings);
      const twdAmount = Math.round(amount * fxRate);
      const itemName = `${plan.item_name} (${seq}/${plan.total_installments}期)`.slice(0, 80);
      const finalNote = `[分期 ${seq}/${plan.total_installments}]${plan.note ? ' ' + plan.note : ''}`.slice(0, 200);
      const ledgerId = String(plan.ledger_id || 'default').trim() || 'default';
      const nextPosted = Math.max(postedSoFar, seq);
      const nextStatus = nextPosted >= totalInst ? 'completed' : 'active';

      const ensureSyncStmt = db
        .prepare('INSERT OR IGNORE INTO user_sync_state (user_id, change_seq, data_epoch, updated_at) VALUES (?, 0, 1, ?)')
        .bind(uid, nowIso);
      const bumpSyncStmt = db
        .prepare('UPDATE user_sync_state SET change_seq = change_seq + 1, updated_at = ? WHERE user_id = ?')
        .bind(nowIso, uid);
      const insertCfStmt = db
        .prepare(
          `INSERT INTO cashflow_logs
            (user_id, id, date, year_month, type, category, item_name, amount, currency, fx_rate, twd_amount, source, note, recurring_dedup_key, linked_account_id, ledger_id, installment_plan_id, installment_seq, created_at, updated_at, deleted_at, version, change_seq)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '自動入帳', ?, ?, ?, ?, ?, ?, ?, ?, NULL, 1, COALESCE((SELECT change_seq FROM user_sync_state WHERE user_id = ?), 0)
           WHERE ${epochGuard}
           ON CONFLICT DO NOTHING`
        )
        .bind(
          uid,
          crypto.randomUUID(),
          entryDate,
          // a back-filled installment belongs to its own month, not to the month being processed
          entryDate.slice(0, 7),
          CASHFLOW_TYPES.DAILY_EXPENSE,
          String(plan.category || '其他'),
          itemName,
          amount,
          String(plan.currency || 'TWD'),
          fxRate,
          twdAmount,
          finalNote,
          dedupKey,
          plan.card_account_id || null,
          ledgerId,
          plan.id,
          seq,
          nowIso,
          nowIso,
          uid,
          uid,
          expectedEpoch
        );
      const updatePlanStmt = db
        .prepare(
          `UPDATE installment_plans
           SET posted_installments = MAX(posted_installments, ?), status = ?, updated_at = ?, version = version + 1, change_seq = COALESCE((SELECT change_seq FROM user_sync_state WHERE user_id = ?), 0)
           WHERE user_id = ? AND id = ? AND deleted_at IS NULL AND ${epochGuard}
             AND EXISTS (SELECT 1 FROM cashflow_logs WHERE user_id = ? AND installment_plan_id = ? AND installment_seq = ?)`
        )
        .bind(
          nextPosted,
          nextStatus,
          nowIso,
          uid,
          uid,
          plan.id,
          uid,
          expectedEpoch,
          uid,
          plan.id,
          seq
        );

      const results = await db.batch([ensureSyncStmt, bumpSyncStmt, insertCfStmt, updatePlanStmt]);
      const inserted = Number(results[2]?.meta?.changes ?? 0);
      if (inserted > 0) {
        insertedCount += 1;
        existingKeys.add(dedupKey);
        postedSoFar = nextPosted;
        if (nextStatus === 'completed') completedCount += 1;
      } else {
        const epochNow = await db
          .prepare('SELECT data_epoch FROM user_sync_state WHERE user_id = ?')
          .bind(uid)
          .first<{ data_epoch: number }>();
        if (Number(epochNow?.data_epoch ?? 1) !== expectedEpoch) {
          complete = false;
          break planLoop;
        }
        skippedCount += 1;
      }
    }
  }

  return { yearMonth, insertedCount, skippedCount, completedCount, complete };
}

export interface ScheduledAutomationSummary {
  steps: Array<{ step: string; ok: boolean; detail?: string }>;
  d1Queries: number;
  subrequests: number;
}

/**
 * H6 (v1.8.13): one scheduled invocation. Order and isolation:
 *  1. catch-up of missed periods — last month's snapshot and this month's recurring posting — before anything that
 *     depends on the network (on the 1st this is the regular monthly posting, so posting runs BEFORE quotes);
 *  2. housekeeping (daily run only);
 *  3. quote / FX refresh, batched so the invocation never exceeds its subrequest budget (stalest quotes first;
 *     the rest are refreshed by the next run) — every request has an AbortSignal timeout;
 *  4. month-end snapshot on the last day (after the TW closing prices).
 * Every step has its own try/catch + console.error, and every step checks the shared D1 query budget
 * (Workers Free: 50 queries and 50 external subrequests per invocation; raise D1_QUERY_BUDGET / SUBREQUEST_BUDGET
 * on the Paid plan).
 */
export async function runScheduledAutomation(
  rawDb: D1Database,
  cron: string,
  now: Date,
  options: {
    fetchImpl?: FetchLike;
    d1QueryBudget?: number;
    subrequestBudget?: number;
    timeZone?: string;
    /** v2.44.0: Apps Script relay for TWSE MIS */
    twseMisProxy?: TwseMisProxyConfig | null;
  } = {}
): Promise<ScheduledAutomationSummary> {
  setAppTimeZone(options.timeZone);
  const counter = countD1Queries(rawDb);
  const db = counter.db;
  const d1Budget = Math.max(10, Math.floor(options.d1QueryBudget ?? 50));
  const fetchBudget = createBudgetedFetch(options.fetchImpl ?? fetch, Math.max(1, Math.floor(options.subrequestBudget ?? 50)));
  const shouldStop = (need = 1) => counter.used() + need + SCHEDULED_D1_RESERVE > d1Budget;
  const steps: ScheduledAutomationSummary['steps'] = [];
  const step = async (name: string, fn: () => Promise<string | void>) => {
    try {
      const detail = await fn();
      steps.push({ step: name, ok: true, ...(detail ? { detail } : {}) });
    } catch (err) {
      console.error(`[cron] ${name} failed:`, err);
      steps.push({ step: name, ok: false, detail: err instanceof Error ? err.message : String(err) });
    }
  };

  const today = getTaiwanDateParts(now);
  const currentPeriod = today.yearMonth;
  const lastPeriod = previousYearMonth(currentPeriod);

  // v1.8.13 review: on the month-end run, keep enough D1 budget for every user's snapshot (it needs today's closes,
  // so it runs after the quotes, but the quotes must not use up the budget)
  const monthEndRun = cron !== '0 0 1 * *' && cron !== '0 22 * * *' && isTaiwanMonthEnd(now);
  let snapshotReserve = 0;
  if (monthEndRun) {
    const n = await db
      .prepare('SELECT COUNT(*) AS n FROM users WHERE is_active = 1')
      .first<{ n: number }>()
      .catch(() => null);
    // + the housekeeping step and the per-user stop margin used by the snapshot loop
    snapshotReserve = Number(n?.n ?? 0) * SNAPSHOT_QUERIES_PER_USER + 6;
  }

  await step('catch-up', async () => {
    if (shouldStop(3 + snapshotReserve)) return 'skipped: budget';
    const users = await db
      .prepare('SELECT id, created_at FROM users WHERE is_active = 1 ORDER BY id')
      .all<{ id: string; created_at: string }>();
    const doneRows = await db
      .prepare("SELECT user_id, kind, period FROM automation_runs WHERE status = 'done' AND period IN (?, ?)")
      .bind(currentPeriod, lastPeriod)
      .all<{ user_id: string; kind: string; period: string }>();
    const done = new Set((doneRows.results || []).map((r) => `${r.user_id}|${r.kind}|${r.period}`));
    // v1.15.0 review finding 2: users with at least one installment due up to this month that is not posted yet.
    // Not gated by this month's "done" mark, so a plan created after the month's run is still posted by the next run;
    // users with nothing due cost no further queries.
    const activeInstUsers = new Set<string>();
    try {
      const curMonthIndex = today.year * 12 + today.month;
      const instUserRows = await db
        .prepare(
          `SELECT DISTINCT user_id FROM installment_plans
           WHERE status = 'active' AND deleted_at IS NULL
             AND posted_installments < total_installments
             AND posted_installments < (? - (CAST(substr(start_ym, 1, 4) AS INTEGER) * 12 + CAST(substr(start_ym, 6, 2) AS INTEGER)) + 1)`
        )
        .bind(curMonthIndex)
        .all<{ user_id: string }>();
      for (const r of instUserRows.results || []) activeInstUsers.add(String(r.user_id));
    } catch {
      // Pre-0024 database without installment_plans table
    }
    const notes: string[] = [];
    for (const u of users.results || []) {
      const joined = getTaiwanDateParts(new Date(u.created_at || now.toISOString()));
      // last month's snapshot (only for accounts that existed during that month)
      if (joined.yearMonth <= lastPeriod && !done.has(`${u.id}|snapshot|${lastPeriod}`)) {
        if (shouldStop(4 + snapshotReserve)) break;
        try {
          await runMonthEndSnapshotD1(db, u.id, lastDayOfPreviousMonth(currentPeriod));
          await markAutomationRun(db, u.id, 'snapshot', lastPeriod, 'done', 'catch-up');
          notes.push(`snapshot ${lastPeriod} ${u.id}`);
        } catch (err) {
          console.error('[cron] snapshot catch-up failed:', u.id, lastPeriod, err);
          await markAutomationRun(db, u.id, 'snapshot', lastPeriod, 'failed', String(err)).catch(() => {});
        }
      }
      // this month's recurring posting (only for accounts that existed before the month started)
      if (joined.yearMonth < currentPeriod && !done.has(`${u.id}|recurring|${currentPeriod}`)) {
        if (shouldStop(8 + snapshotReserve)) break;
        try {
          const res = await runMonthlyRecurringD1(db, u.id, today.year, today.month, {
            shouldStop: () => shouldStop(2 + snapshotReserve),
            // on the 1st this is the regular posting; later it only catches up what the 1st would have posted
            ...(today.day > 1 ? { itemsCreatedBeforeYmd: `${currentPeriod}-01` } : {}),
            keepDeletedEntries: true,
          });
          await markAutomationRun(
            db,
            u.id,
            'recurring',
            currentPeriod,
            res.complete ? 'done' : 'partial',
            `inserted ${res.insertedCount}, skipped ${res.skippedCount}`
          );
          notes.push(`recurring ${currentPeriod} ${u.id}: +${res.insertedCount}${res.complete ? '' : ' (partial)'}`);
          if (!res.complete) break;
        } catch (err) {
          console.error('[cron] recurring posting failed:', u.id, currentPeriod, err);
          await markAutomationRun(db, u.id, 'recurring', currentPeriod, 'failed', String(err)).catch(() => {});
        }
      }
      // this month's installment auto-posting (only when user actually has active installment plans)
      if (activeInstUsers.has(u.id)) {
        if (shouldStop(6 + snapshotReserve)) break;
        try {
          const iRes = await runMonthlyInstallmentsD1(db, u.id, today.year, today.month, {
            shouldStop: () => shouldStop(2 + snapshotReserve),
            keepDeletedEntries: true,
          });
          await markAutomationRun(
            db,
            u.id,
            'installments',
            currentPeriod,
            iRes.complete ? 'done' : 'partial',
            `inserted ${iRes.insertedCount}, skipped ${iRes.skippedCount}`
          );
          if (iRes.insertedCount > 0 || !iRes.complete) {
            notes.push(`installments ${currentPeriod} ${u.id}: +${iRes.insertedCount}${iRes.complete ? '' : ' (partial)'}`);
          }
          if (!iRes.complete) break;
        } catch (err) {
          console.error('[cron] installments posting failed:', u.id, currentPeriod, err);
          await markAutomationRun(db, u.id, 'installments', currentPeriod, 'failed', String(err)).catch(() => {});
        }
      }
    }
    return notes.join('; ');
  });

  const isDaily = cron !== '0 0 1 * *' && cron !== '0 22 * * *';
  if (isDaily) {
    await step('auth-cleanup', async () => {
      if (shouldStop(2)) return 'skipped: budget';
      await cleanupExpiredAuthData(db);
    });
    // Pkg N: its own step, so a missing table cannot undo the cleanup above. It can wait a day, so it never uses the
    // queries reserved for the month-end snapshots
    await step('mcp-cleanup', async () => {
      if (shouldStop(1 + snapshotReserve)) return 'skipped: budget';
      return cleanupMcpData(db, now);
    });
  }

  await step('quotes', async () => {
    // 06:00 Taipei and the 1st 08:00 run: US closes & FX; 23:00 Taipei: TW closes & FX (Q6 / F8)
    const res = await refreshMarketData(db, fetchBudget.fetch, undefined, {
      marketScope: isDaily ? 'tw' : 'us',
      fetchBudget,
      twseMisProxy: options.twseMisProxy,
      shouldStop: () => shouldStop(2 + snapshotReserve),
    });
    return `updated ${res.updatedTickers.length}, failed ${res.failedTickers.length}, deferred ${res.deferredCount ?? 0}`;
  });

  // Pkg J2: 全市場共用的除權息預告，每天台北 06:00（0 22 * * *）更新一次。TWSE 的檔案約 05:29 產出。
  if (cron === '0 22 * * *') {
    await step('dividend-schedule', async () => {
      if (shouldStop(3 + snapshotReserve)) return 'skipped: budget';
      const res = await syncDividendSchedule(db, fetchBudget.fetch, today.ymd, now.toISOString(), {
        proxy: options.twseMisProxy,
        shouldStop: (need) => shouldStop(need + snapshotReserve),
      });
      return `twse ${res.twse}, tpex ${res.tpex}, rows ${res.rows}`;
    });
  }

  if (monthEndRun) {
    await step('month-end-snapshot', async () => {
      const users = await db.prepare('SELECT id FROM users WHERE is_active = 1 ORDER BY id').all<{ id: string }>();
      let n = 0;
      for (const u of users.results || []) {
        if (shouldStop(SNAPSHOT_QUERIES_PER_USER - 1)) break; // the next run's catch-up takes the remaining users
        try {
          await runMonthEndSnapshotD1(db, u.id, now);
          await markAutomationRun(db, u.id, 'snapshot', currentPeriod, 'done', 'month-end');
          n += 1;
        } catch (err) {
          console.error('[cron] month-end snapshot failed:', u.id, err);
          await markAutomationRun(db, u.id, 'snapshot', currentPeriod, 'failed', String(err)).catch(() => {});
        }
      }
      return `snapshots ${n}`;
    });
  }

  return { steps, d1Queries: counter.used(), subrequests: fetchBudget.used() };
}
