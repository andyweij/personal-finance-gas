/**
 * Pkg I1（SDD_indexeddb_record_store.md §2.1）：本機 IndexedDB 的資料結構標記與判定規則。
 *
 * - `kv` 的 `layout` key 是資料結構標記；IndexedDB 的版本號只當作「觸發版本變更交易」的計數器，永遠只往上加。
 * - 判定（`classifyLayout`）不能只看標記，要和實際的 store 與 key 一起判斷。
 * - 這個檔案只放純函式與「在交易中蒐集判定資料」的工具；開啟與轉換流程在 `localDb.ts`。
 */

export const STORE_KV = 'kv';
export const STORE_OUTBOX = 'outbox';
/** Pkg I2 的逐筆儲存 store；I1 只會在降版轉換或清除時刪除它，不讀取內容 */
export const STORE_RECORDS = 'records';

export const LAYOUT_KEY = 'layout';
/** Pkg L 的加密標頭（SDD_local_encryption.md §3.1）；I1 只檢查是否存在，不讀取值 */
export const CRYPTO_KEY = 'crypto';
export const SNAPSHOT_KEY = 'snapshot';
export const FROZEN_OUTBOX_KEY = 'frozen_outbox';
export const CLEARED_SNAPSHOT_BACKUPS_KEY = 'cleared_snapshot_backups';

export type KnownLayout = 'snapshot-v1' | 'records-v2';
export type DetectedLayout = KnownLayout | 'ambiguous' | 'unknown';

/** 本版本（I1）支援的結構：仍是整份快照 */
export const SUPPORTED_LAYOUT: KnownLayout = 'snapshot-v1';
/** 本版本認得的標記值；'records-v2' 只用於降版轉換 */
export const KNOWN_LAYOUT_VALUES: readonly string[] = ['snapshot-v1', 'records-v2'];

const KNOWN_STORES: readonly string[] = [STORE_KV, STORE_OUTBOX, STORE_RECORDS];

/** 第 3 步「以目前版本 + 1 重開」收到 VersionError 時最多重新探查的次數（§2.1 第 3 點） */
export const MAX_OPEN_ATTEMPTS = 5;
/** 被其他分頁擋住多久後提示「請關閉其他分頁後重新整理」（§2.1 第 5 點） */
export const OPEN_BLOCKED_NOTICE_MS = 3000;

export interface LayoutProbe {
  storeNames: readonly string[];
  /** `kv` 是否有 `layout` key */
  hasLayoutKey: boolean;
  layoutValue: unknown;
  /** `kv` 是否有 `crypto` key（只看是否存在） */
  hasCrypto: boolean;
  /** `kv` 是否有 `snapshot` key（只看是否存在） */
  hasSnapshot: boolean;
}

/**
 * §2.1 判定表。前兩條規則優先於其他列：
 * 1. `kv` 有 `crypto` key → 'unknown'（Pkg L 的加密標頭；不論標記是否存在、值是什麼）。
 * 2. 標記存在但值不在本版本認得的清單中（例如 'records-v2-enc'）→ 'unknown'。
 */
export function classifyLayout(probe: LayoutProbe): DetectedLayout {
  if (probe.hasCrypto) return 'unknown';
  if (probe.hasLayoutKey && !(typeof probe.layoutValue === 'string' && KNOWN_LAYOUT_VALUES.includes(probe.layoutValue))) {
    return 'unknown';
  }
  if (probe.storeNames.some((name) => !KNOWN_STORES.includes(name))) return 'unknown';
  const hasRecords = probe.storeNames.includes(STORE_RECORDS);
  if (probe.hasLayoutKey) {
    if (probe.layoutValue === 'records-v2') return hasRecords ? 'records-v2' : 'ambiguous';
    return hasRecords ? 'ambiguous' : 'snapshot-v1';
  }
  if (!hasRecords) return 'snapshot-v1';
  return probe.hasSnapshot ? 'ambiguous' : 'records-v2';
}

/** 標記或標頭顯示資料庫使用加密格式（SDD_local_encryption.md §3.1）：一律停用只清快照的清除 */
export function probeShowsEncryption(probe: LayoutProbe): boolean {
  return probe.hasCrypto || probe.layoutValue === 'records-v2-enc';
}

export function storeNamesOf(db: IDBDatabase): string[] {
  return Array.from(db.objectStoreNames);
}

/**
 * 在既有交易中（一般交易或版本變更交易）蒐集判定資料。全部以 IndexedDB 的回呼完成，不 await 任何 Promise，
 * 所以在版本變更交易中使用時交易不會自動提交。`crypto` 與 `snapshot` 只用 count 檢查是否存在，不讀取值。
 */
export function probeLayoutInTx(
  db: IDBDatabase,
  tx: IDBTransaction,
  done: (probe: LayoutProbe) => void
): void {
  const storeNames = storeNamesOf(db);
  if (!storeNames.includes(STORE_KV)) {
    done({ storeNames, hasLayoutKey: false, layoutValue: undefined, hasCrypto: false, hasSnapshot: false });
    return;
  }
  const kv = tx.objectStore(STORE_KV);
  const reqs = {
    layoutCount: kv.count(LAYOUT_KEY),
    layout: kv.get(LAYOUT_KEY),
    crypto: kv.count(CRYPTO_KEY),
    snapshot: kv.count(SNAPSHOT_KEY),
  };
  whenAllSucceed(reqs, (r) => {
    done({
      storeNames,
      hasLayoutKey: Number(r.layoutCount) > 0,
      layoutValue: r.layout,
      hasCrypto: Number(r.crypto) > 0,
      hasSnapshot: Number(r.snapshot) > 0,
    });
  });
}

/**
 * 待送佇列是否都是空的（§2.1 第 6 點清除的前提）。只在已判定為 'ambiguous'（因此不是加密格式）後呼叫。
 */
export function probePendingInTx(
  db: IDBDatabase,
  tx: IDBTransaction,
  done: (pending: { outboxCount: number; frozenCount: number }) => void
): void {
  const storeNames = storeNamesOf(db);
  const reqs: Record<string, IDBRequest> = {};
  if (storeNames.includes(STORE_OUTBOX)) reqs.outbox = tx.objectStore(STORE_OUTBOX).count();
  if (storeNames.includes(STORE_KV)) reqs.frozen = tx.objectStore(STORE_KV).get(FROZEN_OUTBOX_KEY);
  whenAllSucceed(reqs, (r) => {
    const frozen = r.frozen;
    done({
      outboxCount: Number(r.outbox) || 0,
      frozenCount: Array.isArray(frozen) ? frozen.length : frozen == null ? 0 : 1,
    });
  });
}

/** 所有請求都成功後呼叫 done；任一失敗時由交易的 onerror／onabort 處理（不在這裡吞掉錯誤）。 */
export function whenAllSucceed<K extends string>(
  reqs: Record<K, IDBRequest>,
  done: (results: Record<K, unknown>) => void
): void {
  const keys = Object.keys(reqs) as K[];
  const results = {} as Record<K, unknown>;
  let remaining = keys.length;
  if (remaining === 0) {
    done(results);
    return;
  }
  for (const key of keys) {
    reqs[key].onsuccess = () => {
      results[key] = reqs[key].result;
      remaining -= 1;
      if (remaining === 0) done(results);
    };
  }
}

export type UpgradeFailureReason =
  /** 版本變更交易中止（轉換時發生錯誤），資料庫維持原狀 */
  | 'conversion_failed'
  /** 結構無法判定（'ambiguous'） */
  | 'ambiguous'
  /** 結構不認得（'unknown'），例如較新版本或加密格式 */
  | 'unknown'
  /** 連續收到 VersionError，超過重新探查次數 */
  | 'version_retries_exhausted'
  /** 清除前重新檢查時，其他分頁剛新增了尚未同步的資料 */
  | 'clear_cancelled_pending';

const FAILURE_MESSAGES: Record<UpgradeFailureReason, string> = {
  conversion_failed: '本機資料轉換失敗，資料未受影響。',
  ambiguous: '本機資料結構無法判定，資料未受影響。',
  unknown: '本機資料結構無法判定，資料未受影響。這可能是較新版本的程式建立的資料，請更新到最新版本，或聯絡管理員。',
  version_retries_exhausted: '本機資料轉換失敗，資料未受影響。其他分頁正在同時轉換本機資料，請稍後重試。',
  clear_cancelled_pending: '其他分頁剛新增了尚未同步的資料，已取消清除。',
};

/** §2.1 第 4、6 點：開啟或轉換失敗，資料庫維持原狀 */
export class UpgradeFailedError extends Error {
  readonly reason: UpgradeFailureReason;
  readonly layout: DetectedLayout | null;
  /** 是否可以提供「清除快取並重新下載」（只限 'ambiguous'、非加密格式、兩個待送佇列都是空的） */
  readonly canClearCache: boolean;

  constructor(
    reason: UpgradeFailureReason,
    opts: { layout?: DetectedLayout | null; canClearCache?: boolean; cause?: unknown } = {}
  ) {
    super(FAILURE_MESSAGES[reason]);
    this.name = 'UpgradeFailedError';
    this.reason = reason;
    this.layout = opts.layout ?? null;
    this.canClearCache = Boolean(opts.canClearCache) && reason === 'ambiguous';
    if (opts.cause !== undefined) (this as { cause?: unknown }).cause = opts.cause;
  }
}

/** §2.2：其他分頁轉換了資料庫，這個分頁的連線已關閉 */
export const DB_CLOSED_BY_UPGRADE_MESSAGE = '此分頁的程式版本較舊，請重新整理後再操作。';
