/**
 * v2.42.0: 刷卡選卡小幫手（回饋率 % ＋ 每期上限追蹤 ＋ 記帳即時推薦 ＋ 選卡速查表）。
 *
 * 100% 離線純函式計算：
 * - 支援「每期刷卡上限（spend）」與「每期回饋點數上限（reward，自動反推封頂刷卡額）」
 * - 支援「依結帳週期（statement）」與「依日曆月（calendar_month）」重算
 * - 部分超額精算混合回饋（剩餘額度享加碼，超額部分退回保底）
 * - 回饋率平手（或皆未設規則）時，依距離下次繳款截止日天數（daysToDue）由長到短排序（免息期最長優先）
 */
import { getEffectiveLedgerId, isCashFlowConsumption } from './calculations';
import { computeBillingCycleWindow, isCreditCardAsset } from './creditCard';
import { getCurrencyDecimals, resolveFxRate, type FxRateSource } from './currency';
import { roundTo } from './format';
import type {
  AssetItem,
  CardPerkCapMode,
  CardPerkPeriodMode,
  CardPerkRule,
  CashFlowLog,
} from './types';

export const MAX_CARD_PERK_RULES = 15;
export const MAX_CARD_PERK_CATEGORIES = 30;
export const MAX_CARD_PERK_KEYWORDS = 20;
export const MAX_CARD_PERK_KEYWORD_LEN = 30;
export const MAX_CARD_PERK_LABEL_LEN = 40;
export const MAX_CARD_PERK_JSON_BYTES = 16_384;

const VALID_CAP_MODES: readonly CardPerkCapMode[] = ['none', 'spend', 'reward'];
const VALID_PERIOD_MODES: readonly CardPerkPeriodMode[] = ['statement', 'calendar_month'];

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

function parseRawRules(raw: unknown): unknown[] | null {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

/** 寬容反序列化（讀取雲端／本機資料用） */
export function normalizeCardPerks(raw: unknown): CardPerkRule[] {
  const list = parseRawRules(raw);
  if (!list) return [];
  const seen = new Set<string>();
  const out: CardPerkRule[] = [];
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const o = item as Record<string, unknown>;
    const label = String(o.label || '').trim().slice(0, MAX_CARD_PERK_LABEL_LEN);
    const ratePct = roundTo(Number(o.ratePct), 2);
    if (!label || !Number.isFinite(ratePct) || ratePct < 0.01 || ratePct > 100) continue;

    const rawId = String(o.id || `perk_${i + 1}`).trim().slice(0, 64) || `perk_${i + 1}`;
    const id = seen.has(rawId) ? `${rawId}_${i + 1}` : rawId;
    seen.add(id);

    const matchCategories = Array.isArray(o.matchCategories)
      ? [...new Set(o.matchCategories.map((c) => String(c || '').trim().slice(0, 30)).filter(Boolean))].slice(
          0,
          MAX_CARD_PERK_CATEGORIES
        )
      : [];
    const matchKeywords = Array.isArray(o.matchKeywords)
      ? [...new Set(o.matchKeywords.map((k) => String(k || '').trim().slice(0, MAX_CARD_PERK_KEYWORD_LEN)).filter(Boolean))].slice(
          0,
          MAX_CARD_PERK_KEYWORDS
        )
      : [];

    const capMode: CardPerkCapMode = VALID_CAP_MODES.includes(o.capMode as CardPerkCapMode)
      ? (o.capMode as CardPerkCapMode)
      : 'none';
    let capAmount: number | null = null;
    if (capMode !== 'none' && o.capAmount !== undefined && o.capAmount !== null && o.capAmount !== '') {
      const n = Number(o.capAmount);
      if (Number.isFinite(n) && n > 0) capAmount = roundTo(n, 2);
    }
    const effectiveCapMode: CardPerkCapMode = capAmount === null ? 'none' : capMode;
    const periodMode: CardPerkPeriodMode = VALID_PERIOD_MODES.includes(o.periodMode as CardPerkPeriodMode)
      ? (o.periodMode as CardPerkPeriodMode)
      : 'statement';

    out.push({
      id,
      label,
      ratePct,
      matchCategories,
      matchKeywords,
      capMode: effectiveCapMode,
      capAmount: effectiveCapMode === 'none' ? null : capAmount,
      periodMode,
    });
    if (out.length >= MAX_CARD_PERK_RULES) break;
  }
  return out;
}

/** 伺服器與儲存前嚴格驗證 */
export function validateCardPerksInput(raw: unknown, isCreditCard: boolean): CardPerkRule[] | null {
  if (!isCreditCard) return null;
  if (raw === undefined || raw === null || raw === '') return null;
  const list = parseRawRules(raw);
  if (!list) throw new Error('信用卡回饋規則格式不正確。');
  if (list.length === 0) return null;
  if (list.length > MAX_CARD_PERK_RULES) {
    throw new Error(`每張信用卡最多設定 ${MAX_CARD_PERK_RULES} 條回饋規則。`);
  }

  const out: CardPerkRule[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('回饋規則項目格式不正確。');
    }
    const o = item as Record<string, unknown>;
    const label = String(o.label || '').trim();
    if (!label || label.length > MAX_CARD_PERK_LABEL_LEN) {
      throw new Error(`回饋規則名稱需為 1～${MAX_CARD_PERK_LABEL_LEN} 字。`);
    }
    const ratePct = Number(o.ratePct);
    if (!Number.isFinite(ratePct) || ratePct < 0.01 || ratePct > 100) {
      throw new Error(`規則「${label}」的回饋率需介於 0.01%～100%。`);
    }
    const rawCats = Array.isArray(o.matchCategories) ? o.matchCategories : [];
    if (rawCats.length > MAX_CARD_PERK_CATEGORIES) {
      throw new Error(`規則「${label}」的分類數量不可超過 ${MAX_CARD_PERK_CATEGORIES} 個。`);
    }
    const matchCategories = [...new Set(rawCats.map((c) => String(c || '').trim().slice(0, 30)).filter(Boolean))];

    const rawKws = Array.isArray(o.matchKeywords) ? o.matchKeywords : [];
    if (rawKws.length > MAX_CARD_PERK_KEYWORDS) {
      throw new Error(`規則「${label}」的關鍵字數量不可超過 ${MAX_CARD_PERK_KEYWORDS} 個。`);
    }
    const matchKeywords: string[] = [];
    for (const kw of rawKws) {
      const s = String(kw || '').trim();
      if (!s) continue;
      if (s.length > MAX_CARD_PERK_KEYWORD_LEN) {
        throw new Error(`規則「${label}」的關鍵字不可超過 ${MAX_CARD_PERK_KEYWORD_LEN} 字。`);
      }
      if (!matchKeywords.includes(s)) matchKeywords.push(s);
    }

    const capMode = String(o.capMode || 'none') as CardPerkCapMode;
    if (!VALID_CAP_MODES.includes(capMode)) {
      throw new Error(`規則「${label}」的上限模式無效。`);
    }
    let capAmount: number | null = null;
    if (capMode !== 'none') {
      const n = Number(o.capAmount);
      if (!Number.isFinite(n) || n <= 0) {
        throw new Error(`規則「${label}」已設定上限模式，上限金額需大於 0。`);
      }
      capAmount = roundTo(n, 2);
    }
    const periodMode = String(o.periodMode || 'statement') as CardPerkPeriodMode;
    if (!VALID_PERIOD_MODES.includes(periodMode)) {
      throw new Error(`規則「${label}」的重算週期無效。`);
    }
    const rawId = String(o.id || `perk_${i + 1}`).trim().slice(0, 64) || `perk_${i + 1}`;
    const id = seen.has(rawId) ? `${rawId}_${i + 1}` : rawId;
    seen.add(id);

    out.push({
      id,
      label,
      ratePct: roundTo(ratePct, 2),
      matchCategories,
      matchKeywords,
      capMode,
      capAmount,
      periodMode,
    });
  }

  if (utf8ByteLength(JSON.stringify(out)) > MAX_CARD_PERK_JSON_BYTES) {
    throw new Error('信用卡回饋規則資料大小超過 16 KB 上限。');
  }
  return out;
}

export function isBasePerkRule(rule: CardPerkRule): boolean {
  return rule.matchCategories.length === 0 && rule.matchKeywords.length === 0;
}

/** 計算單條規則的刷卡金額封頂上限（原幣）；無上限回傳 null */
export function computeRuleSpendCap(rule: CardPerkRule): number | null {
  if (rule.capMode === 'none' || rule.capAmount === null || rule.capAmount <= 0) return null;
  if (rule.capMode === 'spend') return rule.capAmount;
  // capMode === 'reward': floor(capAmount / (ratePct / 100))
  if (rule.ratePct <= 0) return null;
  return Math.floor(rule.capAmount / (rule.ratePct / 100));
}

function matchesRule(
  rule: CardPerkRule,
  category: string,
  itemName: string,
  note: string
): boolean {
  if (isBasePerkRule(rule)) return true;
  const cat = category.trim();
  if (rule.matchCategories.length > 0 && cat && rule.matchCategories.includes(cat)) {
    return true;
  }
  if (rule.matchKeywords.length > 0) {
    const haystack = `${itemName} ${note}`.toLowerCase();
    for (const kw of rule.matchKeywords) {
      if (haystack.includes(kw.toLowerCase())) return true;
    }
  }
  return false;
}

/** 對單一消費找出該卡最優先匹配的規則（指定通路優先於保底，同優先序取回饋率高者） */
function pickBestMatchingRule(
  rules: CardPerkRule[],
  category: string,
  itemName: string,
  note: string
): CardPerkRule | null {
  const specific = rules
    .filter((r) => !isBasePerkRule(r) && matchesRule(r, category, itemName, note))
    .sort((a, b) => b.ratePct - a.ratePct);
  if (specific.length > 0) return specific[0];
  const base = rules.filter(isBasePerkRule).sort((a, b) => b.ratePct - a.ratePct);
  return base[0] || null;
}

function getCalendarMonthRange(ymd: string): { start: string; end: string } {
  const [y, m] = ymd.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const ym = `${y}-${String(m).padStart(2, '0')}`;
  return { start: `${ym}-01`, end: `${ym}-${String(lastDay).padStart(2, '0')}` };
}

function diffDaysYmd(fromYmd: string, toYmd: string): number {
  return Math.round((Date.parse(`${toYmd}T00:00:00Z`) - Date.parse(`${fromYmd}T00:00:00Z`)) / 86_400_000);
}

/** 計算當筆消費若今天刷，距離「這筆消費所屬帳單」繳款截止日的天數（免息期） */
export function computeDaysToNextPaymentDue(card: AssetItem, asOfDateYmd: string): number {
  const bDay = card.creditBillingDay || 15;
  const dDay = card.creditDueDay || 1;
  const win = computeBillingCycleWindow(bDay, dDay, asOfDateYmd);
  // 這筆消費落入 unbilled 週期（於 win.unbilledEnd 結帳），其繳款日為下一次結帳後的 dueDay
  const [ueY, ueM] = win.unbilledEnd.split('-').map(Number);
  const nextMonth = ueM === 12 ? { y: ueY + 1, m: 1 } : { y: ueY, m: ueM + 1 };
  const dueYm = dDay > bDay ? { y: ueY, m: ueM } : nextMonth;
  const maxDay = new Date(Date.UTC(dueYm.y, dueYm.m, 0)).getUTCDate();
  const dueDate = `${dueYm.y}-${String(dueYm.m).padStart(2, '0')}-${String(Math.min(dDay, maxDay)).padStart(2, '0')}`;
  return Math.max(0, diffDaysYmd(asOfDateYmd, dueDate));
}

export interface CardRuleUsageStatus {
  rule: CardPerkRule;
  periodStart: string;
  periodEnd: string;
  usedSpendNative: number;
  spendCapNative: number | null;
  remainingSpendNative: number | null;
  usagePct: number | null;
  isCappedOut: boolean;
}

export interface CardPerkOverview {
  card: AssetItem;
  currency: string;
  daysToClose: number;
  daysToDue: number;
  rules: CardRuleUsageStatus[];
}

export function computeCardRuleUsage(
  card: AssetItem,
  logs: CashFlowLog[],
  asOfDateYmd: string,
  fxSource: FxRateSource
): CardPerkOverview {
  const rules = normalizeCardPerks(card.cardPerks);
  const bDay = card.creditBillingDay || 15;
  const dDay = card.creditDueDay || 1;
  const win = computeBillingCycleWindow(bDay, dDay, asOfDateYmd);
  const cal = getCalendarMonthRange(asOfDateYmd);
  const cardCurr = String(card.currency || 'TWD').toUpperCase();
  const cardFx = resolveFxRate(cardCurr, fxSource);
  const dec = getCurrencyDecimals(cardCurr);

  const usedByRuleId = new Map<string, number>();
  for (const r of rules) usedByRuleId.set(r.id, 0);

  const rangeOf = (rule: CardPerkRule) =>
    rule.periodMode === 'statement' ? { start: win.unbilledStart, end: win.unbilledEnd } : cal;
  const inRange = (rule: CardPerkRule, ymd: string) => {
    const range = rangeOf(rule);
    return ymd >= range.start && ymd <= range.end;
  };
  const baseRule = rules.filter(isBasePerkRule).sort((a, b) => b.ratePct - a.ratePct)[0] || null;

  if (rules.length > 0) {
    const cardLogs = logs
      .filter((log) => !log.deletedAt && log.linkedAccountId === card.id && isCashFlowConsumption(log.type))
      .sort((a, b) => a.date.localeCompare(b.date) || String(a.createdAt).localeCompare(String(b.createdAt)));
    for (const log of cardLogs) {
      const matched = pickBestMatchingRule(rules, log.category, log.itemName, log.note);
      if (!matched) continue;
      const logCurr = String(log.currency || 'TWD').toUpperCase();
      const amountInCardCurr =
        logCurr === cardCurr
          ? Number(log.amount || 0)
          : cardFx > 0
            ? Number(log.twdAmount || 0) / cardFx
            : Number(log.twdAmount || 0);
      if (!(amountInCardCurr > 0)) continue;

      // 不在對應規則的計算期間內：不影響任何額度
      let overflow = 0;
      if (inRange(matched, log.date)) {
        const cap = computeRuleSpendCap(matched);
        const used = usedByRuleId.get(matched.id) || 0;
        // 特定通路規則超過封頂的部分，實際只享保底回饋，需改計入保底規則的已用額度
        const take = cap === null || isBasePerkRule(matched) ? amountInCardCurr : Math.min(amountInCardCurr, Math.max(0, cap - used));
        usedByRuleId.set(matched.id, used + take);
        overflow = amountInCardCurr - take;
      }
      if (overflow > 0 && baseRule && baseRule.id !== matched.id && inRange(baseRule, log.date)) {
        usedByRuleId.set(baseRule.id, (usedByRuleId.get(baseRule.id) || 0) + overflow);
      }
    }
  }

  const ruleStatuses: CardRuleUsageStatus[] = rules.map((rule) => {
    const range = rangeOf(rule);
    const usedSpendNative = roundTo(usedByRuleId.get(rule.id) || 0, dec);
    const spendCapNative = computeRuleSpendCap(rule);
    const remainingSpendNative = spendCapNative !== null ? roundTo(Math.max(0, spendCapNative - usedSpendNative), dec) : null;
    const usagePct = spendCapNative !== null && spendCapNative > 0 ? roundTo((usedSpendNative / spendCapNative) * 100, 1) : null;
    const isCappedOut = spendCapNative !== null && remainingSpendNative !== null && remainingSpendNative <= 0;
    return {
      rule,
      periodStart: range.start,
      periodEnd: range.end,
      usedSpendNative,
      spendCapNative,
      remainingSpendNative,
      usagePct,
      isCappedOut,
    };
  });

  return {
    card,
    currency: cardCurr,
    daysToClose: Math.max(0, diffDaysYmd(asOfDateYmd, win.unbilledEnd)),
    daysToDue: computeDaysToNextPaymentDue(card, asOfDateYmd),
    rules: ruleStatuses,
  };
}

export interface CardRecommendationInput {
  category: string;
  itemName: string;
  note: string;
  amountNative: number;
  currency: string;
  dateYmd: string;
  ledgerId?: string;
}

export interface CardRecommendation {
  card: AssetItem;
  currency: string;
  matchedRule: CardPerkRule | null;
  baseRule: CardPerkRule | null;
  effectiveRatePct: number;
  estimatedRewardTwd: number;
  remainingSpendNative: number | null;
  spendCapNative: number | null;
  willExceedCapBy: number;
  cappedOut: boolean;
  daysToClose: number;
  daysToDue: number;
}

export function recommendCreditCards(
  input: CardRecommendationInput,
  assets: AssetItem[],
  logs: CashFlowLog[],
  fxSource: FxRateSource
): CardRecommendation[] {
  const cards = (assets || []).filter((a) => {
    if (!isCreditCardAsset(a) || a.deletedAt) return false;
    if (input.ledgerId && getEffectiveLedgerId(a) !== input.ledgerId) return false;
    return true;
  });
  if (!cards.length) return [];

  const txCurr = String(input.currency || 'TWD').toUpperCase();
  const txFx = resolveFxRate(txCurr, fxSource);
  const txAmountNative = Math.max(0, Number(input.amountNative || 0));
  const txAmountTwd = txAmountNative * txFx;

  const recs: CardRecommendation[] = cards.map((card) => {
    const overview = computeCardRuleUsage(card, logs, input.dateYmd, fxSource);
    const cardCurr = overview.currency;
    const cardFx = resolveFxRate(cardCurr, fxSource);
    const dec = getCurrencyDecimals(cardCurr);
    const amountInCardCurr =
      txCurr === cardCurr ? txAmountNative : cardFx > 0 ? txAmountTwd / cardFx : txAmountTwd;

    const rules = overview.rules;
    const baseCandidates = rules
      .filter((r) => isBasePerkRule(r.rule))
      .sort((a, b) => b.rule.ratePct - a.rule.ratePct);
    const baseStatus = baseCandidates[0] || null;
    const baseRate = baseStatus ? baseStatus.rule.ratePct : 0;

    const specificCandidates = rules
      .filter((r) => !isBasePerkRule(r.rule) && matchesRule(r.rule, input.category, input.itemName, input.note))
      .sort((a, b) => b.rule.ratePct - a.rule.ratePct);

    const bestSpecific = specificCandidates[0] || null;
    const activeStatus = bestSpecific || baseStatus;

    if (!activeStatus) {
      return {
        card,
        currency: cardCurr,
        matchedRule: null,
        baseRule: null,
        effectiveRatePct: 0,
        estimatedRewardTwd: 0,
        remainingSpendNative: null,
        spendCapNative: null,
        willExceedCapBy: 0,
        cappedOut: false,
        daysToClose: overview.daysToClose,
        daysToDue: overview.daysToDue,
      };
    }

    const bonusRate = activeStatus.rule.ratePct;
    const usesFallback = activeStatus !== baseStatus && baseStatus !== null;
    // 保底規則本身若有封頂，退回保底的金額也只能享有其剩餘額度
    const baseRemaining = usesFallback ? baseStatus.remainingSpendNative : null;
    const fallbackRate = usesFallback && (baseRemaining === null || baseRemaining > 0) ? baseRate : 0;
    const fallbackReward = (amount: number): number => {
      if (!usesFallback || amount <= 0) return 0;
      const eligible = baseRemaining === null ? amount : Math.min(amount, Math.max(0, baseRemaining));
      return eligible * (baseRate / 100);
    };
    const rem = activeStatus.remainingSpendNative;
    const cap = activeStatus.spendCapNative;
    let effectiveRatePct = bonusRate;
    let rewardCardCurr = 0;
    let willExceedCapBy = 0;
    let cappedOut = false;

    if (cap === null || rem === null) {
      // 無上限
      rewardCardCurr = amountInCardCurr * (bonusRate / 100);
    } else if (rem <= 0) {
      // 本期已滿額，全額退回保底（受保底剩餘額度限制）
      cappedOut = true;
      rewardCardCurr = fallbackReward(amountInCardCurr);
      effectiveRatePct = amountInCardCurr > 0 ? (rewardCardCurr / amountInCardCurr) * 100 : fallbackRate;
    } else if (amountInCardCurr <= 0) {
      // 尚未輸入金額時，以剩餘額度仍可用顯示加碼率
      effectiveRatePct = bonusRate;
      rewardCardCurr = 0;
    } else if (amountInCardCurr <= rem) {
      rewardCardCurr = amountInCardCurr * (bonusRate / 100);
    } else {
      // 部分超額：混合計算
      const excess = amountInCardCurr - rem;
      willExceedCapBy = roundTo(excess, dec);
      rewardCardCurr = rem * (bonusRate / 100) + fallbackReward(excess);
      effectiveRatePct = (rewardCardCurr / amountInCardCurr) * 100;
    }

    const estimatedRewardTwd = roundTo(rewardCardCurr * cardFx, 1);

    return {
      card,
      currency: cardCurr,
      matchedRule: activeStatus.rule,
      baseRule: baseStatus?.rule || null,
      effectiveRatePct: roundTo(effectiveRatePct, 2),
      estimatedRewardTwd,
      remainingSpendNative: rem,
      spendCapNative: cap,
      willExceedCapBy,
      cappedOut,
      daysToClose: overview.daysToClose,
      daysToDue: overview.daysToDue,
    };
  });

  recs.sort((a, b) => {
    if (txAmountTwd > 0 && Math.abs(b.estimatedRewardTwd - a.estimatedRewardTwd) > 0.01) {
      return b.estimatedRewardTwd - a.estimatedRewardTwd;
    }
    if (Math.abs(b.effectiveRatePct - a.effectiveRatePct) > 0.001) {
      return b.effectiveRatePct - a.effectiveRatePct;
    }
    return b.daysToDue - a.daysToDue || a.card.itemName.localeCompare(b.card.itemName, 'zh-Hant');
  });

  return recs;
}
