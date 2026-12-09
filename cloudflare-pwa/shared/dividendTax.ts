/**
 * v2.56.0 (Pkg E §4.2–§4.3): 股利二代健保補充保費與綜合所得稅試算核心（100% 離線純函式）。
 *
 * 規格參見 docs/SDD_insights_tax_insurance_month_close.md §4：
 * - 資料來源：stock_transactions (cash_dividend) + 未被 linkedCashflowId 連結的流水帳（其他收入／股息/配息）
 * - 所得來源判定：給付明細優先，其次資產明確市場分類（台股／美股/ETF），幣別僅供換算；
 *   矛盾、無法辨識或未註明來源之流水帳歸入「所得來源待確認」，暫不計入綜所稅、補充保費或海外所得門檻。
 * - 首版僅納入截至試算日（referenceDateYmd）已給付且已登錄的紀錄。
 * - 所有稅制參數來自 shared/taxRules.ts，不在此寫死任何稅率或門檻。
 */
import { getEffectiveLedgerId } from './calculations';
import { CASHFLOW_TYPES, DEFAULT_LEDGER_ID, STOCK_TX_TYPES } from './constants';
import { resolveFxRate, type FxRateSource } from './currency';
import { roundTo } from './format';
import { computeProgressiveTax, resolveTaxYearRules, type TaxYearRules } from './taxRules';
import type { AssetItem, CashFlowLog, Ledger, StockTransaction, TaxProfile } from './types';

export const TAX_PROFILE_NOTE_MAX = 100;
export const TAX_PROFILE_LEDGERS_MAX = 50;
export const TAX_PROFILE_MIN_YEAR = 2000;
export const TAX_PROFILE_MAX_YEAR = 2100;
export const TAX_PROFILE_MAX_INCOME_TWD = 1_000_000_000_000;
/** 海外所得達最低稅負制門檻此比例時顯示接近提醒（80%，即 80 萬元起提示） */
export const OVERSEAS_AMT_APPROACHING_RATIO = 0.8;

const DIVIDEND_CASHFLOW_CATEGORY = '股息/配息';

const DOMESTIC_DETAIL_RE =
  /國內股利|境內股利|中華民國來源|台灣來源|臺灣來源|台股股利|台股配息|臺股股利|臺股配息|(?<!免|免扣|免徵|無|非|不需|不扣)二代健保|\b54C\b/i;
const OVERSEAS_DETAIL_RE =
  /海外所得|海外股利|海外配息|境外所得|境外股利|境外配息|美股股利|美股配息|美國預扣|預扣\s*30%|30%\s*預扣|\bUS\s*dividend\b|\bforeign\s*dividend\b|\bADR\b/i;
const US_WITHHOLDING_30_RE = /美國預扣|預扣\s*30%|30%\s*預扣|withhold(?:ing)?\s*30%/i;

const TW_TICKER_RE = /^(?:\d{4,6}[A-Z]?)(?:\.(?:TW|TWO))?$|\.(?:TW|TWO)$/i;
const US_TICKER_RE = /^[A-Z]{1,5}(?:[.-][A-Z])?$/i;
const TW_ETF_TICKER_RE = /^00\d{2,4}[A-Z]?(?:\.(?:TW|TWO))?$/i;
const KY_NAME_RE = /(?:^|[\s(（-])KY(?:$|[\s)）])/i;

function parseMaybeJsonObject(raw: unknown): Record<string, unknown> | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return null;
}

/**
 * 容錯正規化 TaxProfile（讀取 DB / 舊資料／備份還原使用，絕不拋錯）。
 */
export function normalizeTaxProfile(raw: unknown): TaxProfile {
  const obj = parseMaybeJsonObject(raw);
  if (!obj) return {};
  const out: TaxProfile = {};

  if (obj.incomeYear !== undefined && obj.incomeYear !== null && obj.incomeYear !== '') {
    const y = Number(obj.incomeYear);
    if (Number.isInteger(y) && y >= TAX_PROFILE_MIN_YEAR && y <= TAX_PROFILE_MAX_YEAR) {
      out.incomeYear = y;
    }
  }

  if (obj.netIncomeExDividendTwd !== undefined && obj.netIncomeExDividendTwd !== null && obj.netIncomeExDividendTwd !== '') {
    const v = Number(obj.netIncomeExDividendTwd);
    if (Number.isFinite(v) && v >= 0 && v <= TAX_PROFILE_MAX_INCOME_TWD) {
      out.netIncomeExDividendTwd = Math.round(v);
    }
  } else if (obj.netIncomeExDividendTwd === null) {
    out.netIncomeExDividendTwd = null;
  }

  if (typeof obj.householdNote === 'string') {
    const note = obj.householdNote.trim().slice(0, TAX_PROFILE_NOTE_MAX);
    if (note) out.householdNote = note;
  }

  if (typeof obj.nhiExempt === 'boolean') {
    if (obj.nhiExempt) out.nhiExempt = true;
  }

  if (Array.isArray(obj.includeLedgerIds)) {
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const item of obj.includeLedgerIds) {
      if (typeof item !== 'string') continue;
      const trimmed = item.trim();
      if (!trimmed || trimmed.length > 64 || seen.has(trimmed)) continue;
      seen.add(trimmed);
      ids.push(trimmed);
      if (ids.length >= TAX_PROFILE_LEDGERS_MAX) break;
    }
    if (ids.length > 0) out.includeLedgerIds = ids;
  }

  return out;
}

/**
 * 嚴格驗證 TaxProfile（同步與儲存使用）。
 */
export function validateTaxProfileInput(raw: unknown): TaxProfile {
  if (raw === null || raw === undefined) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('股利稅務設定格式不正確');
  }
  const obj = raw as Record<string, unknown>;
  const out: TaxProfile = {};

  if (obj.incomeYear !== undefined && obj.incomeYear !== null && obj.incomeYear !== '') {
    const y = Number(obj.incomeYear);
    if (!Number.isInteger(y) || y < TAX_PROFILE_MIN_YEAR || y > TAX_PROFILE_MAX_YEAR) {
      throw new Error(`所得年度須為 ${TAX_PROFILE_MIN_YEAR}～${TAX_PROFILE_MAX_YEAR} 的整數`);
    }
    out.incomeYear = y;
  }

  if (obj.netIncomeExDividendTwd !== undefined && obj.netIncomeExDividendTwd !== null && obj.netIncomeExDividendTwd !== '') {
    const v = Number(obj.netIncomeExDividendTwd);
    if (!Number.isFinite(v) || v < 0 || v > TAX_PROFILE_MAX_INCOME_TWD) {
      throw new Error('不含股利的綜合所得淨額須為大於等於 0 的有效數字');
    }
    out.netIncomeExDividendTwd = Math.round(v);
  } else if (obj.netIncomeExDividendTwd === null) {
    out.netIncomeExDividendTwd = null;
  }

  if (obj.householdNote !== undefined && obj.householdNote !== null) {
    if (typeof obj.householdNote !== 'string') {
      throw new Error('申報備註格式不正確');
    }
    const trimmed = obj.householdNote.trim();
    if (trimmed.length > TAX_PROFILE_NOTE_MAX) {
      throw new Error(`申報備註最多 ${TAX_PROFILE_NOTE_MAX} 字`);
    }
    if (trimmed) out.householdNote = trimmed;
  }

  if (obj.nhiExempt !== undefined && obj.nhiExempt !== null) {
    if (typeof obj.nhiExempt !== 'boolean') {
      throw new Error('免扣取補充保費設定格式不正確');
    }
    if (obj.nhiExempt) out.nhiExempt = true;
  }

  if (obj.includeLedgerIds !== undefined && obj.includeLedgerIds !== null) {
    if (!Array.isArray(obj.includeLedgerIds)) {
      throw new Error('計入帳本清單格式不正確');
    }
    if (obj.includeLedgerIds.length > TAX_PROFILE_LEDGERS_MAX) {
      throw new Error(`計入帳本最多選取 ${TAX_PROFILE_LEDGERS_MAX} 本`);
    }
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const item of obj.includeLedgerIds) {
      if (typeof item !== 'string' || !item.trim() || item.trim().length > 64) {
        throw new Error('帳本代碼格式不正確');
      }
      const trimmed = item.trim();
      if (!seen.has(trimmed)) {
        seen.add(trimmed);
        ids.push(trimmed);
      }
    }
    if (ids.length > 0) out.includeLedgerIds = ids;
  }

  return out;
}

export function isEmptyTaxProfile(profile: TaxProfile | null | undefined): boolean {
  if (!profile) return true;
  return (
    profile.incomeYear === undefined &&
    (profile.netIncomeExDividendTwd === undefined || profile.netIncomeExDividendTwd === null) &&
    !profile.householdNote &&
    !profile.nhiExempt &&
    (!profile.includeLedgerIds || profile.includeLedgerIds.length === 0)
  );
}

/**
 * 決定開啟試算彈窗時的預設所得年度：
 * 1. 若呼叫端有指定 initialYear（如 4–5 月報稅季橫幅指定去年），優先採用；
 * 2. 若舊設定有存 incomeYear，僅在不早於 currentYear - 1 且不晚於 currentYear 時採用，避免跨年卡在舊年度；
 * 3. 其餘預設為今年。
 */
export function resolveInitialTaxIncomeYear(
  currentYear: number,
  initialYear?: number | null,
  savedIncomeYear?: number | null
): number {
  if (typeof initialYear === 'number' && Number.isInteger(initialYear)) return initialYear;
  if (
    typeof savedIncomeYear === 'number' &&
    Number.isInteger(savedIncomeYear) &&
    savedIncomeYear >= currentYear - 1 &&
    savedIncomeYear <= currentYear
  ) {
    return savedIncomeYear;
  }
  return currentYear;
}

/**
 * 每年 4～5 月在首頁顯示一次報稅季提示（對應申報上一所得年度），可由使用者關閉該年度提示。
 */
export function shouldShowTaxSeasonBanner(
  todayYmd: string,
  dismissedCalendarYear?: number | null
): { show: boolean; calendarYear: number; filingIncomeYear: number } {
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(String(todayYmd || '').trim());
  if (!m) return { show: false, calendarYear: 0, filingIncomeYear: 0 };
  const calendarYear = Number(m[1]);
  const month = Number(m[2]);
  const isTaxSeason = month === 4 || month === 5;
  return {
    show: isTaxSeason && dismissedCalendarYear !== calendarYear,
    calendarYear,
    filingIncomeYear: calendarYear - 1,
  };
}

export type DividendIncomeSource = 'domestic' | 'overseas' | 'unconfirmed';
export type IncomeSourceReason =
  | 'detail'
  | 'asset_market'
  | 'contradictory_detail'
  | 'contradictory_asset'
  | 'unknown_asset'
  | 'unlinked_cashflow';

export function classifyDividendIncomeSource(params: {
  detailText?: string;
  asset?: Pick<AssetItem, 'itemName' | 'ticker' | 'subCategory'> | null;
  recordKind: 'stock_tx' | 'cashflow';
}): { source: DividendIncomeSource; reason: IncomeSourceReason } {
  const detail = String(params.detailText || '').trim();
  const hasDomesticDetail = detail.length > 0 && DOMESTIC_DETAIL_RE.test(detail);
  const hasOverseasDetail = detail.length > 0 && OVERSEAS_DETAIL_RE.test(detail);

  if (hasDomesticDetail && hasOverseasDetail) {
    return { source: 'unconfirmed', reason: 'contradictory_detail' };
  }
  if (hasDomesticDetail) {
    return { source: 'domestic', reason: 'detail' };
  }
  if (hasOverseasDetail) {
    return { source: 'overseas', reason: 'detail' };
  }

  if (params.recordKind === 'cashflow') {
    return { source: 'unconfirmed', reason: 'unlinked_cashflow' };
  }

  const asset = params.asset;
  if (!asset) {
    return { source: 'unconfirmed', reason: 'unknown_asset' };
  }

  const sub = String(asset.subCategory || '').trim();
  const ticker = String(asset.ticker || '').trim().toUpperCase();
  const name = String(asset.itemName || '').trim();
  const isTwTicker = ticker.length > 0 && TW_TICKER_RE.test(ticker);
  const isUsTicker = ticker.length > 0 && US_TICKER_RE.test(ticker) && !isTwTicker;

  if (sub === '台股') {
    if (isUsTicker || KY_NAME_RE.test(name)) {
      return { source: 'unconfirmed', reason: 'contradictory_asset' };
    }
    return { source: 'domestic', reason: 'asset_market' };
  }

  if (sub === '美股/ETF') {
    if (isTwTicker) {
      return { source: 'unconfirmed', reason: 'contradictory_asset' };
    }
    return { source: 'overseas', reason: 'asset_market' };
  }

  return { source: 'unconfirmed', reason: 'unknown_asset' };
}

function isLikelyEtfAsset(
  asset?: Pick<AssetItem, 'itemName' | 'ticker' | 'stockCategory'> | null,
  fallbackName?: string
): boolean {
  if (asset?.stockCategory === 'ETF') return true;
  const ticker = String(asset?.ticker || '').trim();
  if (ticker && TW_ETF_TICKER_RE.test(ticker)) return true;
  const name = String(asset?.itemName || fallbackName || '');
  return /\bETF\b/i.test(name);
}

export type DeductedNhiStatus = 'matched' | 'needs_check' | 'below_threshold' | 'exempt' | 'net_only';

export interface DomesticDividendItem {
  id: string;
  recordKind: 'stock_tx' | 'cashflow';
  assetId: string | null;
  assetName: string;
  ticker: string;
  date: string;
  currency: string;
  ledgerId: string;
  netTwd: number;
  feeTwd: number;
  grossTwd: number;
  estimatedNhiTwd: number;
  deductedNhiTwd: number | null;
  deductedNhiStatus: DeductedNhiStatus;
  isNetOnly: boolean;
  isEtf: boolean;
  usedEstimatedFx: boolean;
  note: string;
}

export interface DomesticHoldingSummary {
  key: string;
  assetId: string | null;
  assetName: string;
  ticker: string;
  isEtf: boolean;
  count: number;
  grossTwd: number;
  netTwd: number;
  feeTwd: number;
  estimatedNhiTwd: number;
  confirmedNhiTwd: number;
  feeCheckCount: number;
  netOnlyCount: number;
}

export interface OverseasDividendItem {
  id: string;
  recordKind: 'stock_tx' | 'cashflow';
  assetId: string | null;
  assetName: string;
  ticker: string;
  date: string;
  currency: string;
  ledgerId: string;
  netTwd: number;
  grossTwd: number;
  usWithholdingTwd: number | null;
  isWithholdingEstimated: boolean;
  isNetOnly: boolean;
  usedEstimatedFx: boolean;
  note: string;
}

export interface OverseasHoldingSummary {
  key: string;
  assetId: string | null;
  assetName: string;
  ticker: string;
  count: number;
  grossTwd: number;
  netTwd: number;
  withholdingTwd: number;
  unknownWithholdingCount: number;
}

export interface UnconfirmedDividendItem {
  id: string;
  recordKind: 'stock_tx' | 'cashflow';
  assetId: string | null;
  assetName: string;
  ticker: string;
  date: string;
  currency: string;
  ledgerId: string;
  netTwd: number;
  feeTwd: number;
  grossTwd: number;
  isNetOnly: boolean;
  reason: IncomeSourceReason;
  note: string;
}

export interface IncomeTaxComparison {
  netIncomeExDividendTwd: number;
  domesticDividendTwd: number;
  combined: {
    taxableIncomeTwd: number;
    progressiveTaxTwd: number;
    marginalRate: number;
    rawDividendCreditTwd: number;
    dividendCreditTwd: number;
    creditCapped: boolean;
    taxPayableTwd: number;
    isRefund: boolean;
  };
  separate: {
    baseTaxTwd: number;
    baseMarginalRate: number;
    dividendTaxTwd: number;
    taxPayableTwd: number;
  };
  recommended: 'combined' | 'separate' | 'equal';
  savingsTwd: number;
}

export interface ArchivedStockAssetMeta {
  id: string;
  itemName: string;
  ticker: string;
  subCategory: string;
  stockCategory?: string;
  currency: string;
  ledgerId?: string;
  isWatchlist?: boolean;
}

export const ARCHIVED_STOCK_META_MAX = 200;

/**
 * 擷取已刪除持股供股利稅務試算辨識市場分類、幣別與帳本所需的精簡中繼資料（排除觀察清單）。
 */
export function extractArchivedStockAssetMeta(asset: AssetItem | null | undefined): ArchivedStockAssetMeta | null {
  if (!asset || !asset.id || asset.isWatchlist) return null;
  return {
    id: asset.id,
    itemName: String(asset.itemName || ''),
    ticker: String(asset.ticker || ''),
    subCategory: String(asset.subCategory || ''),
    ...(asset.stockCategory ? { stockCategory: String(asset.stockCategory) } : {}),
    currency: String(asset.currency || 'TWD'),
    ...(asset.ledgerId ? { ledgerId: String(asset.ledgerId) } : {}),
  };
}

export function normalizeArchivedStockAssets(raw: unknown): Record<string, ArchivedStockAssetMeta> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, ArchivedStockAssetMeta> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!val || typeof val !== 'object' || Array.isArray(val)) continue;
    const obj = val as Record<string, unknown>;
    const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : key.trim();
    if (!id || obj.isWatchlist === true) continue;
    out[id] = {
      id,
      itemName: typeof obj.itemName === 'string' ? obj.itemName : '',
      ticker: typeof obj.ticker === 'string' ? obj.ticker : '',
      subCategory: typeof obj.subCategory === 'string' ? obj.subCategory : '',
      ...(typeof obj.stockCategory === 'string' && obj.stockCategory ? { stockCategory: obj.stockCategory } : {}),
      currency: typeof obj.currency === 'string' && obj.currency ? obj.currency : 'TWD',
      ...(typeof obj.ledgerId === 'string' && obj.ledgerId ? { ledgerId: obj.ledgerId } : {}),
    };
    if (Object.keys(out).length >= ARCHIVED_STOCK_META_MAX) break;
  }
  return out;
}

export interface DividendTaxInput {
  assets: AssetItem[];
  stockTransactions: StockTransaction[];
  cashflowLogs: CashFlowLog[];
  ledgers?: Ledger[];
  fxSource: FxRateSource;
  incomeYear: number;
  referenceDateYmd: string;
  taxProfile?: TaxProfile | null;
  /**
   * 明確指定本次試算的帳本清單（例如 UI 自訂勾選模式；傳入空陣列代表未勾選任何帳本，不退回預設範圍）。
   */
  selectedLedgerIds?: string[];
  /**
   * 本機保留之已刪除持股中繼資料（由 SyncEngine 在 deleteAsset 或同步刪除時保存），
   * 讓已出清刪除之持股其歷史配息仍可正確辨識市場分類、幣別與帳本。
   */
  archivedAssets?: Record<string, ArchivedStockAssetMeta> | ArchivedStockAssetMeta[];
}

export interface DividendTaxReport {
  incomeYear: number;
  referenceDateYmd: string;
  rules: TaxYearRules;
  isFallbackRules: boolean;
  availableYears: number[];
  includedLedgerIds: string[];
  hasEstimatedFx: boolean;
  hasDomesticEtf: boolean;
  excludedFutureCount: number;
  nhiExempt: boolean;
  domestic: {
    items: DomesticDividendItem[];
    byHolding: DomesticHoldingSummary[];
    totalCount: number;
    totalGrossTwd: number;
    totalNetTwd: number;
    totalEstimatedNhiTwd: number;
    totalConfirmedNhiTwd: number;
    feeCheckCount: number;
    netOnlyCount: number;
  };
  overseas: {
    items: OverseasDividendItem[];
    byHolding: OverseasHoldingSummary[];
    totalCount: number;
    totalGrossTwd: number;
    totalNetTwd: number;
    totalWithholdingTwd: number;
    unknownWithholdingCount: number;
    amtThresholdTwd: number;
    amtAlert: 'none' | 'approaching' | 'exceeded';
  };
  unconfirmed: {
    items: UnconfirmedDividendItem[];
    totalCount: number;
    totalGrossTwd: number;
    totalNetTwd: number;
  };
  overall: {
    totalCount: number;
    totalGrossTwd: number;
    totalNetTwd: number;
  };
  incomeTax: IncomeTaxComparison | null;
}

function isOthersSharedLedger(ledger: Ledger): boolean {
  return Boolean(ledger.isShared && ledger.myRole !== 'owner');
}

function resolveIncludedLedgerSet(
  ledgers: Ledger[] | undefined,
  profile?: TaxProfile | null,
  selectedLedgerIds?: string[]
): Set<string> {
  const activeLedgers = (ledgers || []).filter((l) => l && !l.deletedAt);

  // 明確傳入 selectedLedgerIds（含空陣列）時嚴格套用，不退回預設範圍（Review #4）
  if (selectedLedgerIds !== undefined) {
    const clean = selectedLedgerIds.map((id) => String(id || '').trim()).filter(Boolean);
    if (clean.length === 0) return new Set();
    if (activeLedgers.length === 0) return new Set(clean);
    const activeIds = new Set(activeLedgers.map((l) => l.id));
    return new Set(clean.filter((id) => activeIds.has(id)));
  }

  const explicit = profile?.includeLedgerIds?.filter((id) => Boolean(id));
  if (explicit && explicit.length > 0) {
    if (activeLedgers.length === 0) return new Set(explicit);
    const activeIds = new Set(activeLedgers.map((l) => l.id));
    const filtered = explicit.filter((id) => activeIds.has(id));
    if (filtered.length > 0) return new Set(filtered);
  }
  if (activeLedgers.length === 0) {
    return new Set([DEFAULT_LEDGER_ID]);
  }
  const set = new Set<string>();
  for (const l of activeLedgers) {
    // 預設範圍排除他人擁有的共同帳本（Review #3）
    if (isOthersSharedLedger(l)) continue;
    if (l.id === DEFAULT_LEDGER_ID || l.includeInNetWorth !== false) {
      set.add(l.id);
    }
  }
  if (set.size === 0) set.add(DEFAULT_LEDGER_ID);
  return set;
}

function parseYmdYear(ymd: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || '').trim());
  if (!m) return null;
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return Number(m[1]);
}

/**
 * 計算指定所得年度之股利彙整、二代健保補充保費與綜合所得稅試算結果。
 */
export function computeDividendTaxReport(input: DividendTaxInput): DividendTaxReport {
  const { incomeYear, referenceDateYmd, fxSource } = input;
  const profile = normalizeTaxProfile(input.taxProfile);
  const { rules, isFallback: isFallbackRules } = resolveTaxYearRules(incomeYear);
  const nhiExempt = Boolean(profile.nhiExempt);
  const includedLedgerSet = resolveIncludedLedgerSet(input.ledgers, profile, input.selectedLedgerIds);

  // 優先採用現行資產；若持股已被刪除，回退至本機封存之 archivedAssets（或含 deletedAt 的資產）辨識市場分類、幣別與帳本
  const assetById = new Map<string, Pick<AssetItem, 'id' | 'itemName' | 'ticker' | 'subCategory' | 'stockCategory' | 'currency' | 'ledgerId' | 'isWatchlist'>>();
  for (const a of input.assets || []) {
    if (!a || a.deletedAt) continue;
    assetById.set(a.id, a);
  }
  for (const a of input.assets || []) {
    if (!a || !a.deletedAt || assetById.has(a.id)) continue;
    assetById.set(a.id, a);
  }
  if (input.archivedAssets) {
    const list = Array.isArray(input.archivedAssets)
      ? input.archivedAssets
      : Object.values(input.archivedAssets);
    for (const arch of list) {
      if (!arch || !arch.id || assetById.has(arch.id)) continue;
      assetById.set(arch.id, arch);
    }
  }

  const cashflowById = new Map<string, CashFlowLog>();
  for (const log of input.cashflowLogs || []) {
    if (!log || log.deletedAt) continue;
    cashflowById.set(log.id, log);
  }

  const linkedCashflowIds = new Set<string>();
  for (const tx of input.stockTransactions || []) {
    if (!tx || tx.deletedAt) continue;
    if (tx.linkedCashflowId) linkedCashflowIds.add(tx.linkedCashflowId);
  }

  const yearSet = new Set<number>([incomeYear]);
  const domesticItems: DomesticDividendItem[] = [];
  const overseasItems: OverseasDividendItem[] = [];
  const unconfirmedItems: UnconfirmedDividendItem[] = [];
  let hasEstimatedFx = false;
  let hasDomesticEtf = false;
  let excludedFutureCount = 0;

  // 1. stock_transactions (cash_dividend)
  for (const tx of input.stockTransactions || []) {
    if (!tx || tx.deletedAt) continue;
    if (tx.txType !== STOCK_TX_TYPES.CASH_DIVIDEND) continue;
    const netRaw = Number(tx.totalAmount || 0);
    if (!Number.isFinite(netRaw) || netRaw <= 0) continue;

    const txDate = String(tx.date || '').trim();
    const txYear = parseYmdYear(txDate);
    if (txYear === null) continue;

    const asset = assetById.get(tx.assetId) ?? null;
    if (asset?.isWatchlist) continue;

    const linkedCf = tx.linkedCashflowId ? cashflowById.get(tx.linkedCashflowId) : undefined;
    const effectiveLedgerId = asset
      ? getEffectiveLedgerId(asset)
      : linkedCf
        ? getEffectiveLedgerId(linkedCf)
        : DEFAULT_LEDGER_ID;
    if (!includedLedgerSet.has(effectiveLedgerId)) continue;

    yearSet.add(txYear);
    if (txYear !== incomeYear) continue;

    if (referenceDateYmd && txDate > referenceDateYmd) {
      excludedFutureCount += 1;
      continue;
    }

    const feeRaw = Number.isFinite(Number(tx.fee)) && Number(tx.fee) > 0 ? Number(tx.fee) : 0;
    const currency = String(asset?.currency || linkedCf?.currency || 'TWD').toUpperCase();
    let netTwd: number;
    let feeTwd: number;
    let usedEstimatedFx = false;

    if (currency === 'TWD') {
      netTwd = roundTo(netRaw, 0);
      feeTwd = roundTo(feeRaw, 0);
    } else if (linkedCf && Number.isFinite(Number(linkedCf.twdAmount)) && Number(linkedCf.twdAmount) > 0) {
      netTwd = roundTo(Number(linkedCf.twdAmount), 0);
      const effectiveRate =
        Number.isFinite(Number(linkedCf.fxRate)) && Number(linkedCf.fxRate) > 0
          ? Number(linkedCf.fxRate)
          : netTwd / netRaw;
      feeTwd = roundTo(feeRaw * effectiveRate, 0);
    } else {
      const rate = resolveFxRate(currency, fxSource);
      netTwd = roundTo(netRaw * rate, 0);
      feeTwd = roundTo(feeRaw * rate, 0);
      usedEstimatedFx = true;
      hasEstimatedFx = true;
    }
    const grossTwd = netTwd + feeTwd;
    const assetName = asset?.itemName || linkedCf?.itemName || '未對應標的';
    const ticker = asset?.ticker || '';
    const detailText = [tx.note || '', !asset && linkedCf ? `${linkedCf.itemName || ''} ${linkedCf.note || ''}` : '']
      .join(' ')
      .trim();

    const classified = classifyDividendIncomeSource({
      detailText,
      asset,
      recordKind: 'stock_tx',
    });

    if (classified.source === 'domestic') {
      const isEtf = isLikelyEtfAsset(asset, assetName);
      if (isEtf) hasDomesticEtf = true;

      let estimatedNhiTwd = 0;
      let deductedNhiTwd: number | null = 0;
      let deductedNhiStatus: DeductedNhiStatus = 'below_threshold';

      if (nhiExempt) {
        estimatedNhiTwd = 0;
        deductedNhiTwd = 0;
        deductedNhiStatus = 'exempt';
      } else if (grossTwd >= rules.nhiSingleThreshold) {
        const capped = Math.min(grossTwd, rules.nhiSingleCap);
        estimatedNhiTwd = Math.round(capped * rules.nhiSupplementRate);
        if (Math.abs(feeTwd - estimatedNhiTwd) <= 1) {
          deductedNhiTwd = feeTwd;
          deductedNhiStatus = 'matched';
        } else {
          deductedNhiTwd = null;
          deductedNhiStatus = 'needs_check';
        }
      }

      domesticItems.push({
        id: tx.id,
        recordKind: 'stock_tx',
        assetId: asset?.id ?? null,
        assetName,
        ticker,
        date: txDate,
        currency,
        ledgerId: effectiveLedgerId,
        netTwd,
        feeTwd,
        grossTwd,
        estimatedNhiTwd,
        deductedNhiTwd,
        deductedNhiStatus,
        isNetOnly: false,
        isEtf,
        usedEstimatedFx,
        note: tx.note || '',
      });
    } else if (classified.source === 'overseas') {
      let usWithholdingTwd: number | null = null;
      let isWithholdingEstimated = false;
      let overseasGrossTwd = grossTwd;
      let isNetOnly = false;

      if (feeTwd > 0) {
        usWithholdingTwd = feeTwd;
        overseasGrossTwd = netTwd + feeTwd;
      } else if (US_WITHHOLDING_30_RE.test(tx.note || '')) {
        usWithholdingTwd = Math.round((netTwd * 0.3) / 0.7);
        overseasGrossTwd = netTwd + usWithholdingTwd;
        isWithholdingEstimated = true;
      } else {
        isNetOnly = true;
        overseasGrossTwd = netTwd;
      }

      overseasItems.push({
        id: tx.id,
        recordKind: 'stock_tx',
        assetId: asset?.id ?? null,
        assetName,
        ticker,
        date: txDate,
        currency,
        ledgerId: effectiveLedgerId,
        netTwd,
        grossTwd: overseasGrossTwd,
        usWithholdingTwd,
        isWithholdingEstimated,
        isNetOnly,
        usedEstimatedFx,
        note: tx.note || '',
      });
    } else {
      unconfirmedItems.push({
        id: tx.id,
        recordKind: 'stock_tx',
        assetId: asset?.id ?? null,
        assetName,
        ticker,
        date: txDate,
        currency,
        ledgerId: effectiveLedgerId,
        netTwd,
        feeTwd,
        grossTwd,
        isNetOnly: false,
        reason: classified.reason,
        note: tx.note || '',
      });
    }
  }

  // 2. Unlinked cashflowLogs (其他收入 / 股息/配息)
  for (const log of input.cashflowLogs || []) {
    if (!log || log.deletedAt) continue;
    if (log.type !== CASHFLOW_TYPES.OTHER_INCOME || log.category !== DIVIDEND_CASHFLOW_CATEGORY) continue;
    if (linkedCashflowIds.has(log.id)) continue;

    const effectiveLedgerId = getEffectiveLedgerId(log);
    if (!includedLedgerSet.has(effectiveLedgerId)) continue;

    const netTwd = roundTo(Number(log.twdAmount || 0), 0);
    if (!Number.isFinite(netTwd) || netTwd <= 0) continue;

    const logDate = String(log.date || '').trim();
    const logYear = parseYmdYear(logDate);
    if (logYear === null) continue;

    yearSet.add(logYear);
    if (logYear !== incomeYear) continue;

    if (referenceDateYmd && logDate > referenceDateYmd) {
      excludedFutureCount += 1;
      continue;
    }

    const detailText = `${log.itemName || ''} ${log.note || ''}`.trim();
    const classified = classifyDividendIncomeSource({
      detailText,
      asset: null,
      recordKind: 'cashflow',
    });

    const currency = String(log.currency || 'TWD').toUpperCase();
    const labelName = String(log.itemName || '').trim() || '流水帳股息';

    if (classified.source === 'domestic') {
      const isEtf = isLikelyEtfAsset(null, labelName);
      if (isEtf) hasDomesticEtf = true;
      const estimatedNhiTwd =
        nhiExempt || netTwd < rules.nhiSingleThreshold
          ? 0
          : Math.round(Math.min(netTwd, rules.nhiSingleCap) * rules.nhiSupplementRate);

      domesticItems.push({
        id: log.id,
        recordKind: 'cashflow',
        assetId: null,
        assetName: labelName,
        ticker: '',
        date: logDate,
        currency,
        ledgerId: effectiveLedgerId,
        netTwd,
        feeTwd: 0,
        grossTwd: netTwd,
        estimatedNhiTwd,
        deductedNhiTwd: null,
        deductedNhiStatus: 'net_only',
        isNetOnly: true,
        isEtf,
        usedEstimatedFx: false,
        note: log.note || '',
      });
    } else if (classified.source === 'overseas') {
      let usWithholdingTwd: number | null = null;
      let isWithholdingEstimated = false;
      let overseasGrossTwd = netTwd;
      if (US_WITHHOLDING_30_RE.test(detailText)) {
        usWithholdingTwd = Math.round((netTwd * 0.3) / 0.7);
        overseasGrossTwd = netTwd + usWithholdingTwd;
        isWithholdingEstimated = true;
      }

      overseasItems.push({
        id: log.id,
        recordKind: 'cashflow',
        assetId: null,
        assetName: labelName,
        ticker: '',
        date: logDate,
        currency,
        ledgerId: effectiveLedgerId,
        netTwd,
        grossTwd: overseasGrossTwd,
        usWithholdingTwd,
        isWithholdingEstimated,
        isNetOnly: true,
        usedEstimatedFx: false,
        note: log.note || '',
      });
    } else {
      unconfirmedItems.push({
        id: log.id,
        recordKind: 'cashflow',
        assetId: null,
        assetName: labelName,
        ticker: '',
        date: logDate,
        currency,
        ledgerId: effectiveLedgerId,
        netTwd,
        feeTwd: 0,
        grossTwd: netTwd,
        isNetOnly: true,
        reason: classified.reason,
        note: log.note || '',
      });
    }
  }

  // Sort items by date desc, id asc
  const sortItems = <T extends { date: string; id: string }>(arr: T[]) =>
    arr.sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
  sortItems(domesticItems);
  sortItems(overseasItems);
  sortItems(unconfirmedItems);

  // Group domestic by holding
  const domMap = new Map<string, DomesticHoldingSummary>();
  let domTotalGross = 0;
  let domTotalNet = 0;
  let domTotalEstimatedNhi = 0;
  let domTotalConfirmedNhi = 0;
  let domFeeCheckCount = 0;
  let domNetOnlyCount = 0;

  for (const it of domesticItems) {
    domTotalGross += it.grossTwd;
    domTotalNet += it.netTwd;
    domTotalEstimatedNhi += it.estimatedNhiTwd;
    if (it.deductedNhiStatus === 'matched' && it.deductedNhiTwd !== null) {
      domTotalConfirmedNhi += it.deductedNhiTwd;
    }
    if (it.deductedNhiStatus === 'needs_check') domFeeCheckCount += 1;
    if (it.isNetOnly) domNetOnlyCount += 1;

    const key = it.assetId ? `asset:${it.assetId}` : `cf:${it.assetName}`;
    let g = domMap.get(key);
    if (!g) {
      g = {
        key,
        assetId: it.assetId,
        assetName: it.assetName,
        ticker: it.ticker,
        isEtf: it.isEtf,
        count: 0,
        grossTwd: 0,
        netTwd: 0,
        feeTwd: 0,
        estimatedNhiTwd: 0,
        confirmedNhiTwd: 0,
        feeCheckCount: 0,
        netOnlyCount: 0,
      };
      domMap.set(key, g);
    }
    g.count += 1;
    g.grossTwd += it.grossTwd;
    g.netTwd += it.netTwd;
    g.feeTwd += it.feeTwd;
    g.estimatedNhiTwd += it.estimatedNhiTwd;
    if (it.deductedNhiStatus === 'matched' && it.deductedNhiTwd !== null) {
      g.confirmedNhiTwd += it.deductedNhiTwd;
    }
    if (it.deductedNhiStatus === 'needs_check') g.feeCheckCount += 1;
    if (it.isNetOnly) g.netOnlyCount += 1;
    if (it.isEtf) g.isEtf = true;
  }
  const domesticByHolding = Array.from(domMap.values()).sort(
    (a, b) => b.grossTwd - a.grossTwd || a.assetName.localeCompare(b.assetName)
  );

  // Group overseas by holding
  const ovMap = new Map<string, OverseasHoldingSummary>();
  let ovTotalGross = 0;
  let ovTotalNet = 0;
  let ovTotalWithholding = 0;
  let ovUnknownWithholdingCount = 0;

  for (const it of overseasItems) {
    ovTotalGross += it.grossTwd;
    ovTotalNet += it.netTwd;
    if (it.usWithholdingTwd !== null) {
      ovTotalWithholding += it.usWithholdingTwd;
    } else {
      ovUnknownWithholdingCount += 1;
    }

    const key = it.assetId ? `asset:${it.assetId}` : `cf:${it.assetName}`;
    let g = ovMap.get(key);
    if (!g) {
      g = {
        key,
        assetId: it.assetId,
        assetName: it.assetName,
        ticker: it.ticker,
        count: 0,
        grossTwd: 0,
        netTwd: 0,
        withholdingTwd: 0,
        unknownWithholdingCount: 0,
      };
      ovMap.set(key, g);
    }
    g.count += 1;
    g.grossTwd += it.grossTwd;
    g.netTwd += it.netTwd;
    if (it.usWithholdingTwd !== null) g.withholdingTwd += it.usWithholdingTwd;
    else g.unknownWithholdingCount += 1;
  }
  const overseasByHolding = Array.from(ovMap.values()).sort(
    (a, b) => b.grossTwd - a.grossTwd || a.assetName.localeCompare(b.assetName)
  );

  const amtAlert: 'none' | 'approaching' | 'exceeded' =
    ovTotalGross >= rules.amtOverseasThreshold
      ? 'exceeded'
      : ovTotalGross >= rules.amtOverseasThreshold * OVERSEAS_AMT_APPROACHING_RATIO
        ? 'approaching'
        : 'none';

  const uncTotalGross = unconfirmedItems.reduce((s, i) => s + i.grossTwd, 0);
  const uncTotalNet = unconfirmedItems.reduce((s, i) => s + i.netTwd, 0);

  // 3. Income tax comparison (domestic dividends only)
  let incomeTax: IncomeTaxComparison | null = null;
  if (
    profile.netIncomeExDividendTwd !== undefined &&
    profile.netIncomeExDividendTwd !== null &&
    Number.isFinite(profile.netIncomeExDividendTwd)
  ) {
    const netExDiv = Math.max(0, Math.round(profile.netIncomeExDividendTwd));
    const taxableCombined = netExDiv + domTotalGross;
    const combinedProg = computeProgressiveTax(taxableCombined, rules);
    const rawCredit = Math.round(domTotalGross * rules.dividendCreditRate);
    const dividendCreditTwd = Math.min(rawCredit, rules.dividendCreditCap);
    const combinedPayable = combinedProg.taxTwd - dividendCreditTwd;

    const baseProg = computeProgressiveTax(netExDiv, rules);
    const dividendTaxSeparate = Math.round(domTotalGross * rules.separateDividendRate);
    const separatePayable = baseProg.taxTwd + dividendTaxSeparate;

    const recommended: 'combined' | 'separate' | 'equal' =
      combinedPayable < separatePayable
        ? 'combined'
        : separatePayable < combinedPayable
          ? 'separate'
          : 'equal';

    incomeTax = {
      netIncomeExDividendTwd: netExDiv,
      domesticDividendTwd: domTotalGross,
      combined: {
        taxableIncomeTwd: taxableCombined,
        progressiveTaxTwd: combinedProg.taxTwd,
        marginalRate: combinedProg.marginalRate,
        rawDividendCreditTwd: rawCredit,
        dividendCreditTwd,
        creditCapped: rawCredit > rules.dividendCreditCap,
        taxPayableTwd: combinedPayable,
        isRefund: combinedPayable < 0,
      },
      separate: {
        baseTaxTwd: baseProg.taxTwd,
        baseMarginalRate: baseProg.marginalRate,
        dividendTaxTwd: dividendTaxSeparate,
        taxPayableTwd: separatePayable,
      },
      recommended,
      savingsTwd: Math.abs(combinedPayable - separatePayable),
    };
  }

  return {
    incomeYear,
    referenceDateYmd,
    rules,
    isFallbackRules,
    availableYears: Array.from(yearSet).sort((a, b) => b - a),
    includedLedgerIds: Array.from(includedLedgerSet),
    hasEstimatedFx,
    hasDomesticEtf,
    excludedFutureCount,
    nhiExempt,
    domestic: {
      items: domesticItems,
      byHolding: domesticByHolding,
      totalCount: domesticItems.length,
      totalGrossTwd: domTotalGross,
      totalNetTwd: domTotalNet,
      totalEstimatedNhiTwd: domTotalEstimatedNhi,
      totalConfirmedNhiTwd: domTotalConfirmedNhi,
      feeCheckCount: domFeeCheckCount,
      netOnlyCount: domNetOnlyCount,
    },
    overseas: {
      items: overseasItems,
      byHolding: overseasByHolding,
      totalCount: overseasItems.length,
      totalGrossTwd: ovTotalGross,
      totalNetTwd: ovTotalNet,
      totalWithholdingTwd: ovTotalWithholding,
      unknownWithholdingCount: ovUnknownWithholdingCount,
      amtThresholdTwd: rules.amtOverseasThreshold,
      amtAlert,
    },
    unconfirmed: {
      items: unconfirmedItems,
      totalCount: unconfirmedItems.length,
      totalGrossTwd: uncTotalGross,
      totalNetTwd: uncTotalNet,
    },
    overall: {
      totalCount: domesticItems.length + overseasItems.length + unconfirmedItems.length,
      totalGrossTwd: domTotalGross + ovTotalGross + uncTotalGross,
      totalNetTwd: domTotalNet + ovTotalNet + uncTotalNet,
    },
    incomeTax,
  };
}
