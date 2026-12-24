/**
 * v2.79.0 (Pkg NS1, migration 0044): 淨資產快照明細 —— 解析、序列化、核對與備份分批規劃。
 *
 * 規格：docs/SDD_networth_snapshot_items.md §2.3、§2.4、§3.7
 */
import type { NetWorthHistory, NetWorthSnapshotItem } from './types';

export const MAX_NET_WORTH_ITEMS = 500;
export const MAX_NET_WORTH_ITEM_NAME_LEN = 100;
export const MAX_NET_WORTH_ITEM_SUB_CATEGORY_LEN = 40;
export const MAX_NET_WORTH_SUB_CATEGORIES_PER_BUCKET = 60;
/** D1 單一 json_each(?) 參數上限（位元組），避免雙重跳脫後超過 D1 2 MB 上限 */
export const NET_WORTH_HISTORY_D1_CHUNK_BYTES = 500 * 1024;
/** 前端單次 /api/import/json 上限（1.8 MiB，留餘裕給 2 MiB 伺服器限制） */
export const BACKUP_SINGLE_REQUEST_LIMIT_BYTES = Math.floor(1.8 * 1024 * 1024);
/** 前端分批送快照明細時每批上限（1.5 MiB） */
export const BACKUP_ITEMS_BATCH_LIMIT_BYTES = Math.floor(1.5 * 1024 * 1024);

const DEFAULT_ASSET_SUB = '其他資產';
const DEFAULT_LIABILITY_SUB = '其他負債';

const textEncoder = new TextEncoder();

export function utf8ByteLength(str: string): number {
  return textEncoder.encode(str).byteLength;
}

export function normalizeSnapshotSubCategory(subCategory: unknown, side: 'asset' | 'liability'): string {
  const fallback = side === 'asset' ? DEFAULT_ASSET_SUB : DEFAULT_LIABILITY_SUB;
  const s = typeof subCategory === 'string' ? subCategory.trim().slice(0, MAX_NET_WORTH_ITEM_SUB_CATEGORY_LEN) : '';
  return s || fallback;
}

function toFiniteNumber(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function cleanSingleItem(raw: unknown): NetWorthSnapshotItem | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;

  const assetId = typeof o.assetId === 'string' ? o.assetId.trim() : '';
  if (!assetId) return null;

  if (o.side !== 'asset' && o.side !== 'liability') return null;
  const side: 'asset' | 'liability' = o.side;

  const rawTwd = toFiniteNumber(o.twdValue);
  if (rawTwd === null) return null;
  const twdValue = Math.round(rawTwd);

  const name = (typeof o.name === 'string' ? o.name.trim() : '').slice(0, MAX_NET_WORTH_ITEM_NAME_LEN);
  const subCategory = normalizeSnapshotSubCategory(o.subCategory, side);
  const ledgerId = typeof o.ledgerId === 'string' ? o.ledgerId.trim() : '';
  const ledgerName = (typeof o.ledgerName === 'string' ? o.ledgerName.trim() : '').slice(
    0,
    MAX_NET_WORTH_ITEM_NAME_LEN
  );
  const included = Boolean(o.included);
  const currency =
    (typeof o.currency === 'string' ? o.currency.trim().toUpperCase() : '').slice(0, 16) || 'TWD';
  const rawFx = toFiniteNumber(o.fxRate);
  const fxRate = rawFx !== null && rawFx > 0 ? rawFx : 1;
  const amount = toFiniteNumber(o.amount);

  const item: NetWorthSnapshotItem = {
    assetId,
    name,
    side,
    subCategory,
    ledgerId,
    ledgerName,
    included,
    currency,
    fxRate,
    amount,
    twdValue,
  };

  if (typeof o.ticker === 'string') {
    const ticker = o.ticker.trim().slice(0, 40);
    if (ticker) item.ticker = ticker;
  }
  const shares = toFiniteNumber(o.shares);
  if (shares !== null) item.shares = shares;
  const price = toFiniteNumber(o.price);
  if (price !== null) item.price = price;
  if ('costBasis' in o) {
    item.costBasis = toFiniteNumber(o.costBasis);
  }
  const mergedCount = toFiniteNumber(o.mergedCount);
  if (mergedCount !== null && mergedCount >= 1) {
    item.mergedCount = Math.round(mergedCount);
  }

  return item;
}

function groupKey(included: boolean, side: 'asset' | 'liability', subCategory: string): string {
  return `${included}\0${side}\0${subCategory}`;
}

/**
 * 項目超過 500 筆時的彙總規則（§2.3）：
 * 1. 每個 included × side 最多保留 60 種細分類，超出的併入「其他資產」/「其他負債」。
 * 2. 先數出全部項目共有幾組（G），保留台幣絕對值最大的 500 - G 筆。
 * 3. 其餘項目依 (included, side, subCategory) 合併成一筆彙總列，名稱「其他（N 筆）」。
 */
function capNetWorthItems(items: NetWorthSnapshotItem[]): NetWorthSnapshotItem[] {
  if (items.length <= MAX_NET_WORTH_ITEMS) return items;

  // Step 1: cap distinct sub-categories per (included, side) to MAX_NET_WORTH_SUB_CATEGORIES_PER_BUCKET
  const bucketSubTotals = new Map<string, Map<string, number>>();
  for (const it of items) {
    const bk = `${it.included}\0${it.side}`;
    let m = bucketSubTotals.get(bk);
    if (!m) {
      m = new Map();
      bucketSubTotals.set(bk, m);
    }
    m.set(it.subCategory, (m.get(it.subCategory) || 0) + Math.abs(it.twdValue));
  }
  const allowedSubsByBucket = new Map<string, Set<string>>();
  for (const [bk, m] of bucketSubTotals.entries()) {
    const side = bk.endsWith('\0liability') ? 'liability' : 'asset';
    const fallback = side === 'asset' ? DEFAULT_ASSET_SUB : DEFAULT_LIABILITY_SUB;
    if (m.size <= MAX_NET_WORTH_SUB_CATEGORIES_PER_BUCKET) {
      allowedSubsByBucket.set(bk, new Set(m.keys()));
      continue;
    }
    const sorted = Array.from(m.entries())
      .filter(([k]) => k !== fallback)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const allowed = new Set<string>([fallback]);
    for (const [k] of sorted) {
      if (allowed.size >= MAX_NET_WORTH_SUB_CATEGORIES_PER_BUCKET) break;
      allowed.add(k);
    }
    allowedSubsByBucket.set(bk, allowed);
  }

  const normalized = items.map((it) => {
    const bk = `${it.included}\0${it.side}`;
    const allowed = allowedSubsByBucket.get(bk);
    if (!allowed || allowed.has(it.subCategory)) return it;
    const fallback = it.side === 'asset' ? DEFAULT_ASSET_SUB : DEFAULT_LIABILITY_SUB;
    return { ...it, subCategory: fallback };
  });

  // Step 2: count total distinct groups G, keep top (MAX_NET_WORTH_ITEMS - G) items by |twdValue|
  const allGroups = new Set<string>();
  for (const it of normalized) allGroups.add(groupKey(it.included, it.side, it.subCategory));
  const keepCount = Math.max(0, MAX_NET_WORTH_ITEMS - allGroups.size);

  const ranked = normalized.map((it, idx) => ({ it, idx }));
  ranked.sort((a, b) => Math.abs(b.it.twdValue) - Math.abs(a.it.twdValue) || a.idx - b.idx);

  const kept: NetWorthSnapshotItem[] = [];
  const mergedMap = new Map<
    string,
    { included: boolean; side: 'asset' | 'liability'; subCategory: string; count: number; twdValue: number }
  >();

  for (let i = 0; i < ranked.length; i++) {
    const it = ranked[i].it;
    if (i < keepCount) {
      kept.push(it);
      continue;
    }
    const gk = groupKey(it.included, it.side, it.subCategory);
    const existing = mergedMap.get(gk);
    const n = it.mergedCount ?? 1;
    if (existing) {
      existing.count += n;
      existing.twdValue += it.twdValue;
    } else {
      mergedMap.set(gk, {
        included: it.included,
        side: it.side,
        subCategory: it.subCategory,
        count: n,
        twdValue: it.twdValue,
      });
    }
  }

  const mergedRows: NetWorthSnapshotItem[] = Array.from(mergedMap.values()).map((g) => ({
    assetId: `merged:${g.included}:${g.side}:${g.subCategory}`,
    name: `其他（${g.count} 筆）`,
    side: g.side,
    subCategory: g.subCategory,
    ledgerId: '',
    ledgerName: '',
    included: g.included,
    currency: 'TWD',
    fxRate: 1,
    amount: null,
    twdValue: Math.round(g.twdValue),
    mergedCount: g.count,
  }));

  return [...kept, ...mergedRows];
}

/**
 * 解析並回傳項目陣列與略過筆數，供匯入驗證與 §3.6 `itemsIssueMonths` 使用。
 */
export function parseNetWorthItemsWithStats(raw: unknown): {
  items: NetWorthSnapshotItem[] | null;
  skippedCount: number;
  inputCount: number;
} {
  let arr: unknown = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return { items: null, skippedCount: 0, inputCount: 0 };
    try {
      arr = JSON.parse(trimmed);
    } catch {
      return { items: null, skippedCount: 0, inputCount: 0 };
    }
  }
  if (!Array.isArray(arr) || arr.length === 0) {
    return { items: null, skippedCount: 0, inputCount: 0 };
  }

  const cleaned: NetWorthSnapshotItem[] = [];
  let skippedCount = 0;
  for (const entry of arr) {
    const item = cleanSingleItem(entry);
    if (!item) {
      skippedCount++;
      continue;
    }
    cleaned.push(item);
  }
  if (cleaned.length === 0) {
    return { items: null, skippedCount, inputCount: arr.length };
  }
  return {
    items: capNetWorthItems(cleaned),
    skippedCount,
    inputCount: arr.length,
  };
}

/** 解析快照明細（DB 的 JSON 字串或已解析的陣列）；空或格式不符回傳 null，不丟例外 */
export function parseNetWorthItems(raw: unknown): NetWorthSnapshotItem[] | null {
  return parseNetWorthItemsWithStats(raw).items;
}

/** 序列化快照明細為 JSON 字串；沒有明細時回傳 '[]' */
export function serializeNetWorthItems(items: NetWorthSnapshotItem[] | null | undefined): string {
  const parsed = parseNetWorthItems(items);
  if (!parsed) return '[]';
  return JSON.stringify(parsed);
}

/**
 * 核對明細加總是否符合快照合計與細分類 breakdown（§2.4、§3.3）。
 * - `'none'`：沒有明細
 * - `'ok'`：合計與（若有）breakdown 皆相符
 * - `'mismatch'`：任一項不相符
 */
export function checkNetWorthItems(
  h: Pick<NetWorthHistory, 'totalAssets' | 'totalLiabilities' | 'breakdown' | 'items'>
): 'none' | 'ok' | 'mismatch' {
  const items = h.items;
  if (!items || items.length === 0) return 'none';

  let assetSum = 0;
  let liabilitySum = 0;
  const subAssets: Record<string, number> = {};
  const subLiabilities: Record<string, number> = {};

  for (const it of items) {
    if (!it.included) continue;
    const v = Math.round(Number(it.twdValue || 0));
    const k = normalizeSnapshotSubCategory(it.subCategory, it.side);
    if (it.side === 'asset') {
      assetSum += v;
      subAssets[k] = (subAssets[k] || 0) + v;
    } else {
      liabilitySum += v;
      subLiabilities[k] = (subLiabilities[k] || 0) + v;
    }
  }

  if (Math.round(assetSum) !== Math.round(Number(h.totalAssets || 0))) return 'mismatch';
  if (Math.round(liabilitySum) !== Math.round(Number(h.totalLiabilities || 0))) return 'mismatch';

  if (h.breakdown) {
    const compareMaps = (actual: Record<string, number>, expected: Record<string, number>): boolean => {
      const keys = new Set([...Object.keys(actual), ...Object.keys(expected)]);
      for (const k of keys) {
        if (Math.round(actual[k] || 0) !== Math.round(expected[k] || 0)) return false;
      }
      return true;
    };
    if (!compareMaps(subAssets, h.breakdown.assets || {})) return 'mismatch';
    if (!compareMaps(subLiabilities, h.breakdown.liabilities || {})) return 'mismatch';
  }

  return 'ok';
}

/**
 * 同時依列數與 UTF-8 位元組上限切分陣列，用於寫入 D1 的 `json_each(?)` 參數（§3.7）。
 * 單列本身超過上限時仍會獨立成一批，避免無窮迴圈。
 */
export function chunkRowsByBytesAndCount<T>(rows: T[], maxRows: number, maxBytes: number): T[][] {
  if (rows.length === 0) return [];
  const chunks: T[][] = [];
  let current: T[] = [];
  let currentBytes = 2; // "[]"

  for (const row of rows) {
    const rowBytes = utf8ByteLength(JSON.stringify(row));
    const sep = current.length > 0 ? 1 : 0;
    if (current.length > 0 && (current.length >= maxRows || currentBytes + sep + rowBytes > maxBytes)) {
      chunks.push(current);
      current = [row];
      currentBytes = 2 + rowBytes;
    } else {
      current.push(row);
      currentBytes += sep + rowBytes;
    }
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

export interface BackupItemsBatch {
  yearMonths: string[];
  body: string;
}

export type BackupRestorePlan =
  | {
      kind: 'single';
      hasItems: boolean;
      allItemMonths: string[];
      singleBody: string;
    }
  | {
      kind: 'chunked';
      hasItems: boolean;
      allItemMonths: string[];
      baseBody: string;
      itemBatches: BackupItemsBatch[];
    };

function hasNonEmptyItems(h: unknown): boolean {
  if (!h || typeof h !== 'object' || Array.isArray(h)) return false;
  const items = (h as Record<string, unknown>).items;
  return Array.isArray(items) && items.length > 0;
}

function stripItemsFromHistoryRow(h: unknown): unknown {
  if (!h || typeof h !== 'object' || Array.isArray(h)) return h;
  const copy = { ...(h as Record<string, unknown>) };
  delete copy.items;
  return copy;
}

/**
 * 規劃 JSON 備份還原請求（§3.7）：
 * - 整份不超過 1.8 MiB 時走 single，一次送出。
 * - 超過時拆成：
 *   1. baseBody：移除所有 items 的完整備份，有明細時加上 requiresNetWorthItems: true
 *   2. itemBatches：每個有明細的月份以 `{ mode: 'merge', data: { netWorthHistory: [...] } }` 依位元組分批（≤ 1.5 MiB）
 *   可傳入 `onlyMonths` 以續傳尚未完成的月份，不重送 baseBody。
 */
export function planBackupRestore(
  rawData: Record<string, unknown>,
  opts: {
    singleLimitBytes?: number;
    batchLimitBytes?: number;
    onlyMonths?: ReadonlySet<string>;
  } = {}
): BackupRestorePlan {
  const singleLimit = opts.singleLimitBytes ?? BACKUP_SINGLE_REQUEST_LIMIT_BYTES;
  const batchLimit = opts.batchLimitBytes ?? BACKUP_ITEMS_BATCH_LIMIT_BYTES;

  const historyList = Array.isArray(rawData.netWorthHistory) ? rawData.netWorthHistory : [];
  const rowsWithItems = historyList.filter(hasNonEmptyItems) as Array<Record<string, unknown>>;
  const allItemMonths = rowsWithItems
    .map((h) => (typeof h.yearMonth === 'string' ? h.yearMonth.trim() : ''))
    .filter(Boolean);
  const hasItems = rowsWithItems.length > 0;

  const singleBody = JSON.stringify({ mode: 'merge', data: rawData });
  if (!opts.onlyMonths && utf8ByteLength(singleBody) <= singleLimit) {
    return { kind: 'single', hasItems, allItemMonths, singleBody };
  }

  const strippedData: Record<string, unknown> = {
    ...rawData,
    ...(Array.isArray(rawData.netWorthHistory)
      ? { netWorthHistory: rawData.netWorthHistory.map(stripItemsFromHistoryRow) }
      : {}),
  };
  const basePayload: Record<string, unknown> = { mode: 'merge', data: strippedData };
  if (hasItems) basePayload.requiresNetWorthItems = true;
  const baseBody = JSON.stringify(basePayload);

  const targetRows = opts.onlyMonths
    ? rowsWithItems.filter((h) => {
        const ym = typeof h.yearMonth === 'string' ? h.yearMonth.trim() : '';
        return ym && opts.onlyMonths!.has(ym);
      })
    : rowsWithItems;

  const prefix = '{"mode":"merge","data":{"netWorthHistory":[';
  const suffix = ']}}';
  const overhead = utf8ByteLength(prefix) + utf8ByteLength(suffix);

  const itemBatches: BackupItemsBatch[] = [];
  let batchRows: string[] = [];
  let batchMonths: string[] = [];
  let batchBytes = overhead;

  for (const row of targetRows) {
    const ym = typeof row.yearMonth === 'string' ? row.yearMonth.trim() : '';
    const rowJson = JSON.stringify(row);
    const rowBytes = utf8ByteLength(rowJson);
    const sep = batchRows.length > 0 ? 1 : 0;

    if (batchRows.length > 0 && batchBytes + sep + rowBytes > batchLimit) {
      itemBatches.push({
        yearMonths: batchMonths,
        body: `${prefix}${batchRows.join(',')}${suffix}`,
      });
      batchRows = [rowJson];
      batchMonths = ym ? [ym] : [];
      batchBytes = overhead + rowBytes;
    } else {
      batchRows.push(rowJson);
      if (ym) batchMonths.push(ym);
      batchBytes += sep + rowBytes;
    }
  }
  if (batchRows.length > 0) {
    itemBatches.push({
      yearMonths: batchMonths,
      body: `${prefix}${batchRows.join(',')}${suffix}`,
    });
  }

  return {
    kind: 'chunked',
    hasItems,
    allItemMonths,
    baseBody,
    itemBatches,
  };
}
