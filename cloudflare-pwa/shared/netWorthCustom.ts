/**
 * v2.11.0: 自訂淨資產統計 —— 從月底快照中挑選要計入的資產／負債細分類。
 *
 * 0031 起的快照會存每個細分類的台幣金額（breakdown），可任意組合。
 * 之前的快照只有合計（總資產、總負債、投資資產、保單），只有能用這些合計算出來的組合才有數值：
 *   - 投資類（台股、美股/ETF、中信基金、結構性商品）整組計入或整組不計入
 *   - 保單(保價金) 計入或不計入
 *   - 負債全部計入或全部不計入
 * 其他組合在舊快照回傳 null（圖上該月不畫點）。
 */
import { ASSET_SUB_CATEGORIES } from './constants';
import type { NetWorthBreakdown, NetWorthHistory } from './types';

/** 月底快照 investment_assets 欄位包含的細分類（與 worker/automation.ts 一致） */
export const INVESTMENT_SUB_CATEGORIES = ['台股', '美股/ETF', '中信基金', '結構性商品'] as const;
export const INSURANCE_SUB_CATEGORY = '保單(保價金)';
export const LIABILITY_SUB_CATEGORIES = ['房貸餘額', '車貸餘額', '信用卡', '其他負債'] as const;
export const ASSET_ONLY_SUB_CATEGORIES: string[] = ASSET_SUB_CATEGORIES.filter(
  (c) => !(LIABILITY_SUB_CATEGORIES as readonly string[]).includes(c)
);

const MAX_KEYS = 60;
const MAX_KEY_LEN = 40;

export interface NetWorthCustomSelection {
  /** 不計入的資產細分類 */
  excludedAssets: string[];
  /** 不計入（不扣除）的負債細分類 */
  excludedLiabilities: string[];
}

export const DEFAULT_NET_WORTH_CUSTOM_SELECTION: NetWorthCustomSelection = {
  excludedAssets: [...INVESTMENT_SUB_CATEGORIES],
  excludedLiabilities: [],
};

function cleanList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const v of raw) {
    if (typeof v !== 'string') continue;
    const s = v.trim().slice(0, MAX_KEY_LEN);
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= MAX_KEYS) break;
  }
  return out;
}

export function normalizeNetWorthCustomSelection(raw: unknown): NetWorthCustomSelection {
  if (!raw || typeof raw !== 'object') {
    return {
      excludedAssets: [...DEFAULT_NET_WORTH_CUSTOM_SELECTION.excludedAssets],
      excludedLiabilities: [...DEFAULT_NET_WORTH_CUSTOM_SELECTION.excludedLiabilities],
    };
  }
  const r = raw as Record<string, unknown>;
  return {
    excludedAssets: cleanList(r.excludedAssets),
    excludedLiabilities: cleanList(r.excludedLiabilities),
  };
}

function cleanAmountMap(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  let n = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = String(k).trim().slice(0, MAX_KEY_LEN);
    const num = Number(v);
    if (!key || !Number.isFinite(num)) continue;
    out[key] = Math.round((out[key] || 0) + num);
    if (++n >= MAX_KEYS) break;
  }
  return out;
}

/** 解析 breakdown（DB 的 JSON 字串或已解析的物件）；空或格式不符回傳 null */
export function parseNetWorthBreakdown(raw: unknown): NetWorthBreakdown | null {
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    if (!raw.trim()) return null;
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const o = obj as Record<string, unknown>;
  if (!('assets' in o) && !('liabilities' in o)) return null;
  return { assets: cleanAmountMap(o.assets), liabilities: cleanAmountMap(o.liabilities) };
}

export function serializeNetWorthBreakdown(b: NetWorthBreakdown | null | undefined): string {
  if (!b) return '{}';
  return JSON.stringify({ assets: cleanAmountMap(b.assets), liabilities: cleanAmountMap(b.liabilities) });
}

/** 依選擇計算某一筆快照的自訂淨資產；舊快照無法算出時回傳 null */
export function computeCustomNetWorth(h: NetWorthHistory, sel: NetWorthCustomSelection): number | null {
  const exA = new Set(sel.excludedAssets);
  const exL = new Set(sel.excludedLiabilities);
  const b = h.breakdown;
  if (b) {
    let assets = 0;
    for (const [k, v] of Object.entries(b.assets)) if (!exA.has(k)) assets += v;
    let liabilities = 0;
    for (const [k, v] of Object.entries(b.liabilities)) if (!exL.has(k)) liabilities += v;
    return Math.round(assets - liabilities);
  }

  // 舊快照：只能用合計推算
  const invExcluded = INVESTMENT_SUB_CATEGORIES.filter((c) => exA.has(c)).length;
  if (invExcluded !== 0 && invExcluded !== INVESTMENT_SUB_CATEGORIES.length) return null;
  for (const c of exA) {
    if ((INVESTMENT_SUB_CATEGORIES as readonly string[]).includes(c)) continue;
    if (c === INSURANCE_SUB_CATEGORY) continue;
    return null;
  }
  let liabilities: number;
  if (exL.size === 0) liabilities = Number(h.totalLiabilities || 0);
  else if (LIABILITY_SUB_CATEGORIES.every((c) => exL.has(c))) liabilities = 0;
  else return null;

  let assets = Number(h.totalAssets || 0);
  if (invExcluded) assets -= Number(h.investmentAssets || 0);
  if (exA.has(INSURANCE_SUB_CATEGORY)) assets -= Number(h.insuranceAssets || 0);
  return Math.round(assets - liabilities);
}

function sameSet(a: string[], b: readonly string[]): boolean {
  return a.length === b.length && b.every((x) => a.includes(x));
}

/** 圖表與明細上顯示的名稱 */
export function describeNetWorthCustomSelection(sel: NetWorthCustomSelection): string {
  if (sel.excludedLiabilities.length === 0) {
    if (sel.excludedAssets.length === 0) return '淨資產（全部）';
    if (sameSet(sel.excludedAssets, INVESTMENT_SUB_CATEGORIES)) return '不含投資';
    if (sameSet(sel.excludedAssets, ['台股', '美股/ETF'])) return '不含股票';
  }
  return '自訂淨資產';
}

/** 勾選清單要列出的細分類：預設清單＋快照中出現過的其他分類 */
export function listNetWorthCustomCategories(history: NetWorthHistory[]): {
  assets: string[];
  liabilities: string[];
} {
  const assets = [...ASSET_ONLY_SUB_CATEGORIES];
  const liabilities: string[] = [...LIABILITY_SUB_CATEGORIES];
  for (const h of history || []) {
    if (!h?.breakdown) continue;
    for (const k of Object.keys(h.breakdown.assets)) if (!assets.includes(k)) assets.push(k);
    for (const k of Object.keys(h.breakdown.liabilities)) if (!liabilities.includes(k)) liabilities.push(k);
  }
  return { assets, liabilities };
}
