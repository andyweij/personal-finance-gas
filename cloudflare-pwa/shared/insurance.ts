/**
 * v2.59.0 (Pkg F §5): 保單繳費與到期總覽的純函式（前後端共用、不碰 DOM 或資料庫）。
 *
 * - 資料存在個人的 app_settings.insurance_policies_json（migration 0040），最多 50 張。
 * - 繳費日一律從 firstDueDate 依週期推算，月底日期依當月最後一天修正（shared/dates.ts）。
 * - 保單號碼只存後 4 碼（IT-2）；推播文字、CSV 匯出與 AI 請求都不會用到它。
 * - 「記錄這期保費」使用確定性流水帳 id（§5.3）：`ins-<ledgerHash8>-<policyId>-<YYYYMMDD>`，一律 ≤ 64 字元。
 */
import { CURRENCIES, DEFAULT_LEDGER_ID } from './constants';
import { getCurrencyDecimals, resolveFxRate, type FxRateSource } from './currency';
import { addMonthsYmdClamped } from './dates';
import { roundTo } from './format';
import type { CashFlowLog, InsurancePolicy, PolicyStatus, PolicyType, PremiumCycle } from './types';

export const INSURANCE_POLICIES_MAX = 50;
export const INSURANCE_NOTE_MAX = 500;
export const INSURANCE_DEFAULT_REMIND_DAYS = 14;
export const INSURANCE_REMIND_DAYS_MAX = 60;
export const INSURANCE_PAY_YEARS_MAX = 100;

export const POLICY_TYPES: readonly PolicyType[] = [
  'life', 'medical', 'accident', 'cancer', 'long_term_care', 'savings', 'investment', 'property', 'vehicle', 'other',
];
export const PREMIUM_CYCLES: readonly PremiumCycle[] = ['annual', 'semiannual', 'quarterly', 'monthly', 'single'];
export const POLICY_STATUSES: readonly PolicyStatus[] = ['active', 'paid_up', 'lapsed', 'terminated'];

export const POLICY_TYPE_LABELS: Record<PolicyType, string> = {
  life: '壽險',
  medical: '醫療險',
  accident: '意外險',
  cancer: '癌症險',
  long_term_care: '長照／失能險',
  savings: '儲蓄險',
  investment: '投資型保單',
  property: '產物險（住宅）',
  vehicle: '車險',
  other: '其他',
};

export const POLICY_TYPE_ICONS: Record<PolicyType, string> = {
  life: '🫶',
  medical: '🏥',
  accident: '🩹',
  cancer: '🎗️',
  long_term_care: '🧓',
  savings: '🐷',
  investment: '📈',
  property: '🏠',
  vehicle: '🚗',
  other: '🛡️',
};

export const PREMIUM_CYCLE_LABELS: Record<PremiumCycle, string> = {
  annual: '年繳',
  semiannual: '半年繳',
  quarterly: '季繳',
  monthly: '月繳',
  single: '躉繳',
};

export const POLICY_STATUS_LABELS: Record<PolicyStatus, string> = {
  active: '繳費中',
  paid_up: '已繳清',
  lapsed: '停效',
  terminated: '已終止',
};

/** 記錄保費時寫入的類型與分類（§5.3） */
export const INSURANCE_PREMIUM_CATEGORY = '保費';

const CYCLE_MONTHS: Record<Exclude<PremiumCycle, 'single'>, number> = {
  annual: 12,
  semiannual: 6,
  quarterly: 3,
  monthly: 1,
};

const POLICY_ID_RE = /^[A-Za-z0-9-]{1,36}$/;
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const LINKED_ID_MAX = 64;

export function isValidPolicyId(id: unknown): id is string {
  return typeof id === 'string' && POLICY_ID_RE.test(id);
}

function isValidYmd(value: unknown): value is string {
  if (typeof value !== 'string' || !YMD_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const probe = new Date(Date.UTC(y, m - 1, d));
  return probe.getUTCFullYear() === y && probe.getUTCMonth() === m - 1 && probe.getUTCDate() === d;
}

// ---------------------------------------------------------------------------
// §5.3 確定性流水帳 id
// ---------------------------------------------------------------------------

/** FNV-1a 32 位元（UTF-8 位元組），輸出 8 碼小寫十六進位。同步純函式，不依賴 crypto.subtle。 */
export function ledgerHash8(ledgerId: string): string {
  const bytes = new TextEncoder().encode(String(ledgerId));
  let hash = 0x811c9dc5;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * 某期保費的確定性流水帳 id。保單 id 或繳費日不合格時直接拋錯，**不截斷**
 * （截斷會讓不同期別共用同一個 id）。結果一律 ≤ 58 字元。
 */
export function insurancePremiumRecordId(ledgerId: string, policyId: string, dueYmd: string): string {
  if (!isValidPolicyId(policyId)) {
    throw new Error('保單 ID 格式無效（限 1～36 個英數字或連字號）。');
  }
  if (!isValidYmd(dueYmd)) {
    throw new Error(`繳費日格式無效：${dueYmd}`);
  }
  const ledger = String(ledgerId || '').trim() || DEFAULT_LEDGER_ID;
  return `ins-${ledgerHash8(ledger)}-${policyId}-${dueYmd.replace(/-/g, '')}`;
}

const PREMIUM_RECORD_ID_RE = /^ins-([0-9a-f]{8})-(.+)-(\d{8})$/;

/** 解析 `insurancePremiumRecordId` 產生的 id；不符合格式時回傳 null */
export function parseInsurancePremiumRecordId(
  id: string
): { ledgerHash: string; policyId: string; dueYmd: string } | null {
  const match = PREMIUM_RECORD_ID_RE.exec(String(id || ''));
  if (!match) return null;
  const policyId = match[2];
  const raw = match[3];
  const dueYmd = `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
  if (!isValidPolicyId(policyId) || !isValidYmd(dueYmd)) return null;
  return { ledgerHash: match[1], policyId, dueYmd };
}

/** 同時供 SyncEngine.addCashFlow 檢查外部指定的 id */
export function isInsurancePremiumRecordId(id: unknown): boolean {
  return typeof id === 'string' && id.length <= 64 && parseInsurancePremiumRecordId(id) !== null;
}

export function premiumPeriodKey(policyId: string, dueYmd: string): string {
  return `${policyId}|${dueYmd}`;
}

/**
 * 以本機快照中所有可見帳本的未刪除流水帳建立「保單 + 原定繳費日 → 既有紀錄」索引（§5.3「同一期只記一次」）。
 */
export function buildRecordedPremiumIndex(logs: CashFlowLog[]): Map<string, CashFlowLog> {
  const index = new Map<string, CashFlowLog>();
  for (const log of logs) {
    if (log.deletedAt) continue;
    const parsed = parseInsurancePremiumRecordId(log.id);
    if (!parsed) continue;
    const key = premiumPeriodKey(parsed.policyId, parsed.dueYmd);
    if (!index.has(key)) index.set(key, log);
  }
  return index;
}

// ---------------------------------------------------------------------------
// §5.1 正規化與驗證
// ---------------------------------------------------------------------------

function parseRawList(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed: unknown = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function text(value: unknown, max: number): string {
  return String(value ?? '').trim().slice(0, max);
}

function linkedId(value: unknown): string | null {
  const s = String(value ?? '').trim();
  return s && s.length <= LINKED_ID_MAX ? s : null;
}

/** 保單號碼輸入只接受後 4 碼（英數字）；也接受已遮蔽的「****1234」。其他格式回傳 undefined。 */
export function maskPolicyNo(raw: unknown): string | undefined | null {
  const s = String(raw ?? '').trim();
  if (!s) return undefined;
  const m = /^(?:\*{4})?([0-9A-Za-z]{4})$/.exec(s);
  return m ? `****${m[1].toUpperCase()}` : null;
}

export interface InsuranceValidationContext {
  /** 啟用中的幣別；未提供時接受所有支援的幣別 */
  enabledCurrencies?: string[];
  /** 伺服器或本機目前的保單：同一張保單沿用原本的幣別時，即使該幣別已停用也接受 */
  existing?: InsurancePolicy[];
  /** 可連結的項目 id；提供時，不存在的連結一律清空（不拒絕）。伺服器不提供（+0 D1 查詢）。 */
  knownIds?: {
    assets?: Iterable<string>;
    sinking?: Iterable<string>;
    recurring?: Iterable<string>;
    accounts?: Iterable<string>;
  };
}

type Mode = 'normalize' | 'validate';

class InsuranceInputError extends Error {}

function buildPolicy(
  raw: unknown,
  mode: Mode,
  ctx: InsuranceValidationContext,
  index: number
): InsurancePolicy | null {
  const fail = (msg: string): null => {
    if (mode === 'validate') {
      throw new InsuranceInputError(index >= 0 ? `第 ${index + 1} 張保單：${msg}` : msg);
    }
    return null;
  };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fail('資料格式無效。');
  const obj = raw as Record<string, unknown>;

  const id = String(obj.id ?? '').trim();
  if (!isValidPolicyId(id)) return fail('保單 ID 格式無效（限 1～36 個英數字或連字號）。');

  const name = text(obj.name, 60);
  if (!name) return fail('請輸入保單名稱。');
  const insurer = text(obj.insurer, 40);
  const insured = text(obj.insured, 20);

  const rawType = String(obj.policyType ?? '').trim() as PolicyType;
  let policyType: PolicyType = 'other';
  if (POLICY_TYPES.includes(rawType)) policyType = rawType;
  else if (mode === 'validate') return fail('保單類型無效。');

  let policyNoMasked: string | undefined;
  const masked = maskPolicyNo(obj.policyNoMasked);
  if (masked === null) {
    if (mode === 'validate') return fail('保單號碼只接受後 4 碼（英數字）。');
  } else if (masked) {
    policyNoMasked = masked;
  }

  const premiumNum = Number(obj.premium);
  if (!Number.isFinite(premiumNum) || premiumNum <= 0 || premiumNum > 1e10) return fail('每期保費必須大於 0。');

  const currency = String(obj.currency ?? 'TWD').trim().toUpperCase();
  if (!CURRENCIES.includes(currency)) return fail(`不支援的幣別：${currency}`);
  if (mode === 'validate' && ctx.enabledCurrencies) {
    const enabled = new Set(ctx.enabledCurrencies.map((c) => String(c).toUpperCase()));
    const previous = ctx.existing?.find((p) => p.id === id);
    if (currency !== 'TWD' && !enabled.has(currency) && previous?.currency !== currency) {
      return fail(`幣別 ${currency} 尚未啟用，請先在多幣別設定中啟用。`);
    }
  }
  const premium = roundTo(premiumNum, getCurrencyDecimals(currency));
  if (!(premium > 0)) return fail('每期保費必須大於 0。');

  const rawCycle = String(obj.cycle ?? '').trim() as PremiumCycle;
  if (!PREMIUM_CYCLES.includes(rawCycle)) return fail('繳費週期無效。');
  const cycle = rawCycle;

  const firstDueDate = String(obj.firstDueDate ?? '').trim();
  if (!isValidYmd(firstDueDate)) return fail('請輸入有效的繳費日（YYYY-MM-DD）。');

  let payYears: number | null = null;
  if (obj.payYears !== null && obj.payYears !== undefined && String(obj.payYears).trim() !== '') {
    const n = Number(obj.payYears);
    if (Number.isInteger(n) && n >= 1 && n <= INSURANCE_PAY_YEARS_MAX) payYears = n;
    else if (mode === 'validate') return fail(`繳費年期須為 1～${INSURANCE_PAY_YEARS_MAX} 的整數，或留空表示繳到保單結束。`);
  }

  let maturityDate: string | null = null;
  const rawMaturity = String(obj.maturityDate ?? '').trim();
  if (rawMaturity) {
    if (isValidYmd(rawMaturity) && rawMaturity > firstDueDate) maturityDate = rawMaturity;
    else if (mode === 'validate') return fail('滿期日必須是晚於繳費日的有效日期，終身型請留空。');
  }

  const rawStatus = String(obj.status ?? 'active').trim() as PolicyStatus;
  let status: PolicyStatus = 'active';
  if (POLICY_STATUSES.includes(rawStatus)) status = rawStatus;
  else if (mode === 'validate') return fail('保單狀態無效。');

  const filterKnown = (value: unknown, known: Iterable<string> | undefined): string | null => {
    const v = linkedId(value);
    if (!v || !known) return v;
    for (const k of known) if (k === v) return v;
    return null;
  };
  const known = ctx.knownIds || {};

  let remindDaysBefore = INSURANCE_DEFAULT_REMIND_DAYS;
  if (obj.remindDaysBefore !== undefined && obj.remindDaysBefore !== null && String(obj.remindDaysBefore).trim() !== '') {
    const n = Number(obj.remindDaysBefore);
    if (Number.isInteger(n) && n >= 0 && n <= INSURANCE_REMIND_DAYS_MAX) remindDaysBefore = n;
    else if (mode === 'validate') return fail(`提醒天數須為 0～${INSURANCE_REMIND_DAYS_MAX} 的整數（0 = 不提醒）。`);
  }

  const ledgerRaw = String(obj.ledgerId ?? '').trim();
  const ledgerId = ledgerRaw && ledgerRaw.length <= 64 ? ledgerRaw : DEFAULT_LEDGER_ID;

  return {
    id,
    name,
    insurer,
    policyType,
    insured,
    ...(policyNoMasked ? { policyNoMasked } : {}),
    premium,
    currency,
    cycle,
    firstDueDate,
    payYears,
    maturityDate,
    status,
    linkedAssetId: filterKnown(obj.linkedAssetId, known.assets),
    linkedSinkingId: filterKnown(obj.linkedSinkingId, known.sinking),
    linkedRecurringId: filterKnown(obj.linkedRecurringId, known.recurring),
    linkedAccountId: filterKnown(obj.linkedAccountId, known.accounts),
    ledgerId,
    note: text(obj.note, INSURANCE_NOTE_MAX),
    remindDaysBefore,
  };
}

/** 讀取用：容錯，壞資料丟棄、不拋錯；最多 50 張、id 重複只留第一筆 */
export function normalizeInsurancePolicies(value: unknown): InsurancePolicy[] {
  const out: InsurancePolicy[] = [];
  const seen = new Set<string>();
  for (const raw of parseRawList(value)) {
    const policy = buildPolicy(raw, 'normalize', {}, -1);
    if (!policy || seen.has(policy.id)) continue;
    seen.add(policy.id);
    out.push(policy);
    if (out.length >= INSURANCE_POLICIES_MAX) break;
  }
  return out;
}

/** 寫入用：嚴格驗證，任何一張不合格就拋錯（連結的 id 不存在時清空而非拒絕） */
export function validateInsurancePoliciesInput(
  value: unknown,
  ctx: InsuranceValidationContext = {}
): InsurancePolicy[] {
  if (!Array.isArray(value)) throw new InsuranceInputError('保單資料格式無效。');
  if (value.length > INSURANCE_POLICIES_MAX) {
    throw new InsuranceInputError(`保單最多 ${INSURANCE_POLICIES_MAX} 張。`);
  }
  const seen = new Set<string>();
  const out: InsurancePolicy[] = [];
  value.forEach((raw, i) => {
    const policy = buildPolicy(raw, 'validate', ctx, i)!;
    if (seen.has(policy.id)) throw new InsuranceInputError(`第 ${i + 1} 張保單的 ID 與其他保單重複。`);
    seen.add(policy.id);
    out.push(policy);
  });
  return out;
}

/** 單張保單驗證（表單使用） */
export function validateInsurancePolicyInput(
  raw: unknown,
  ctx: InsuranceValidationContext = {}
): InsurancePolicy {
  return buildPolicy(raw, 'validate', ctx, -1)!;
}

// ---------------------------------------------------------------------------
// §5.2 推算函式
// ---------------------------------------------------------------------------

/** 總期數：繳費年期與滿期日取較早者；兩者都沒有時為 null（繳到保單結束） */
function periodLimit(p: InsurancePolicy): number | null {
  if (p.cycle === 'single') return 1;
  const step = CYCLE_MONTHS[p.cycle];
  let limit: number | null = p.payYears ? Math.round((p.payYears * 12) / step) : null;
  if (p.maturityDate) {
    // 滿期日當天以後不再繳費：數出滿期日前的期數
    let count = 0;
    while (addMonthsYmdClamped(p.firstDueDate, count * step) < p.maturityDate) {
      count += 1;
      if (limit !== null && count >= limit) break;
      if (count > 12 * INSURANCE_PAY_YEARS_MAX * 2) break;
    }
    limit = limit === null ? count : Math.min(limit, count);
  }
  return limit;
}

function dueDateAt(p: InsurancePolicy, k: number): string {
  if (p.cycle === 'single') return p.firstDueDate;
  return addMonthsYmdClamped(p.firstDueDate, k * CYCLE_MONTHS[p.cycle]);
}

function monthsBetween(fromYmd: string, toYmd: string): number {
  const [fy, fm] = fromYmd.split('-').map(Number);
  const [ty, tm] = toYmd.split('-').map(Number);
  return (ty - fy) * 12 + (tm - fm);
}

/** 所有理論繳費日（不看狀態），限定在 [fromYmd, toYmd] */
function scheduledDueDates(p: InsurancePolicy, fromYmd: string, toYmd: string): string[] {
  if (!isValidYmd(p.firstDueDate) || fromYmd > toYmd) return [];
  const limit = periodLimit(p);
  const step = p.cycle === 'single' ? 0 : CYCLE_MONTHS[p.cycle];
  let k = 0;
  if (step > 0 && fromYmd > p.firstDueDate) {
    k = Math.max(0, Math.floor(monthsBetween(p.firstDueDate, fromYmd) / step) - 1);
  }
  const out: string[] = [];
  for (; limit === null || k < limit; k++) {
    const date = dueDateAt(p, k);
    if (date > toYmd) break;
    if (date >= fromYmd) out.push(date);
    if (step === 0) break;
  }
  return out;
}

/** 期間內的繳費日；只有「繳費中」的保單會產生，已繳清、停效、終止都不產生 */
export function listPremiumDueDates(p: InsurancePolicy, fromYmd: string, toYmd: string): string[] {
  if (p.status !== 'active') return [];
  return scheduledDueDates(p, fromYmd, toYmd);
}

export function premiumTwd(p: Pick<InsurancePolicy, 'premium' | 'currency'>, fx?: FxRateSource): number {
  return Math.round(p.premium * resolveFxRate(p.currency, fx));
}

/** 今天（含）以後的下一期；沒有時回傳 null */
export function nextPremiumDue(
  p: InsurancePolicy,
  todayYmd: string,
  fx?: FxRateSource
): { date: string; amountTwd: number } | null {
  if (p.status !== 'active') return null;
  // 最長週期 12 個月，往後看 13 個月一定涵蓋下一期
  const [date] = scheduledDueDates(p, todayYmd, addMonthsYmdClamped(todayYmd, 13));
  return date ? { date, amountTwd: premiumTwd(p, fx) } : null;
}

/**
 * 依日期推算的「理論已繳期數」（不比對實際付款紀錄，畫面要寫明「依繳費年期推算」）。
 * totalPeriods = null 表示繳到保單結束；paidUpDate 是最後一期的繳費日。
 */
export function premiumSummary(
  p: InsurancePolicy,
  todayYmd: string
): { paidPeriods: number; totalPeriods: number | null; paidUpDate: string | null; allPeriodsDue: boolean } {
  const totalPeriods = periodLimit(p);
  const paidPeriods = scheduledDueDates(p, p.firstDueDate, todayYmd).length;
  const paidUpDate = totalPeriods !== null && totalPeriods > 0 ? dueDateAt(p, totalPeriods - 1) : null;
  return {
    paidPeriods,
    totalPeriods,
    paidUpDate,
    allPeriodsDue: totalPeriods !== null && paidPeriods >= totalPeriods,
  };
}

/** 年度保費日曆：12 個月，每月列出到期的保單與台幣金額（外幣以目前匯率換算） */
export function annualPremiumCalendar(
  policies: InsurancePolicy[],
  year: number,
  fx: FxRateSource
): Array<{ month: number; items: Array<{ policyId: string; amountTwd: number; date: string }> }> {
  const months = Array.from({ length: 12 }, (_, i) => ({
    month: i + 1,
    items: [] as Array<{ policyId: string; amountTwd: number; date: string }>,
  }));
  const y = String(year).padStart(4, '0');
  for (const p of policies) {
    for (const date of listPremiumDueDates(p, `${y}-01-01`, `${y}-12-31`)) {
      const month = Number(date.slice(5, 7));
      months[month - 1].items.push({ policyId: p.id, amountTwd: premiumTwd(p, fx), date });
    }
  }
  return months;
}

/** 保單是否已推算到繳費年期結束但仍標示為繳費中（畫面提示「已繳清？」） */
export function looksPaidUp(p: InsurancePolicy, todayYmd: string): boolean {
  if (p.status !== 'active') return false;
  const s = premiumSummary(p, todayYmd);
  return s.allPeriodsDue && s.paidUpDate !== null && s.paidUpDate < todayYmd;
}
