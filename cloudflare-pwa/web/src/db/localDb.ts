import { DEFAULT_BUDGET_SCOPE } from '../../../shared/budget';
import { normalizeTaxProfile } from '../../../shared/dividendTax';
import { normalizeInsurancePolicies } from '../../../shared/insurance';
import { normalizeMonthCloseState } from '../../../shared/monthClose';
import {
  DEFAULT_EMERGENCY_MONTHS,
  DEFAULT_LEDGER_ID,
  DEFAULT_LEDGER_NAME,
  DEFAULT_MONTHLY_DAILY_BUDGET,
  DEFAULT_PNL_COLOR_SCHEME,
  DEFAULT_USD_TWD_RATE,
} from '../../../shared/constants';
import { DEFAULT_UTILITY_RENTS } from '../../../shared/rentUtility';
import type {
  CachedPasskeyDto,
  FinanceSnapshot,
  Ledger,
  SharedLedgerCursor,
  SharedLedgerSyncState,
  SyncConflict,
  SyncMutation,
  SyncRejection,
} from '../../../shared/types';
import type { LocalPinVerifier } from '../auth/pinLocal';
import {
  CLEARED_SNAPSHOT_BACKUPS_KEY,
  DB_CLOSED_BY_UPGRADE_MESSAGE,
  LAYOUT_KEY,
  MAX_OPEN_ATTEMPTS,
  OPEN_BLOCKED_NOTICE_MS,
  SNAPSHOT_KEY,
  STORE_KV,
  STORE_OUTBOX,
  STORE_RECORDS,
  SUPPORTED_LAYOUT,
  UpgradeFailedError,
  classifyLayout,
  probeLayoutInTx,
  probePendingInTx,
  probeShowsEncryption,
  storeNamesOf,
  whenAllSucceed,
  type DetectedLayout,
  type LayoutProbe,
} from './dbLayout';

export { UpgradeFailedError } from './dbLayout';

export function createDefaultLedger(): Ledger {
  return {
    id: DEFAULT_LEDGER_ID,
    name: DEFAULT_LEDGER_NAME,
    includeInNetWorth: true,
    monthlyDailyBudget: null,
    note: '預設個人帳本（納入總資產與淨值統計）',
    sortOrder: 1,
    createdAt: '',
    updatedAt: '',
    deletedAt: null,
  };
}

export function createEmptySnapshot(): FinanceSnapshot {
  return {
    settings: {
      monthlyDailyBudget: DEFAULT_MONTHLY_DAILY_BUDGET,
      emergencyTargetMonths: DEFAULT_EMERGENCY_MONTHS,
      usdTwdRate: DEFAULT_USD_TWD_RATE,
      enabledCurrencies: ['TWD', 'USD'],
      fxRates: { USD: DEFAULT_USD_TWD_RATE },
      autoFxEnabled: true,
      fxUpdatedAt: null,
      pnlColorScheme: DEFAULT_PNL_COLOR_SCHEME,
      customStockCategories: [],
      rebalanceTargets: [],
      customCategories: {},
      quickTemplates: [],
      categoryRules: [],
      taxProfile: {},
      insurancePolicies: [],
      monthClose: { closes: {} },
      budgetScope: { ...DEFAULT_BUDGET_SCOPE },
      updatedAt: '',
    },
    ledgers: [createDefaultLedger()],
    cashflowLogs: [],
    recurringItems: [],
    sinkingItems: [],
    assetItems: [],
    savingsAdjustments: [],
    stockTransactions: [],
    netWorthHistory: [],
    rentUtilityRecords: [],
    rentUtilityRents: { ...DEFAULT_UTILITY_RENTS },
    financialGoals: [],
    memos: [],
    splitReceivables: [],
    installmentPlans: [],
  };
}

export interface LegacyPinState {
  salt: string;
  failCount: number;
  retired: null | 'converted' | 'fail_limit' | 'version_mismatch';
}

export interface LocalMeta {
  lastSyncedAt: string | null;
  syncCursor?: number | null;
  dataEpoch?: number | null;
  pendingFullResync?: boolean;
  /** Phase 9 (v2.0.0): per-shared-ledger cursors & active shared metadata */
  sharedCursors?: Record<string, SharedLedgerCursor>;
  sharedLedgers?: SharedLedgerSyncState[];
  pinEnabled: boolean;
  /** v2.53.0 (Pkg H1): 伺服器目前的 PIN 版本（不可用來比對） */
  pinId?: string | null;
  /** v2.53.0 (Pkg H1): 上次由伺服器確認 pinId 的時間（epoch ms），§3.6 用 */
  pinCheckedAt?: number | null;
  /** v2.53.0 (Pkg H1): 這台裝置的離線 PIN 驗證值；null 代表需要線上驗證 */
  pinLocal?: LocalPinVerifier | null;
  /** v2.53.0 (Pkg H1): 這台裝置是否允許離線 PIN 解鎖（預設 true） */
  offlinePinEnabled?: boolean;
  /** v2.53.0 (Pkg H1): 目前已套用的伺服器 PIN 修訂序號（§2.1）；null 代表尚未取得伺服器狀態 */
  pinRev?: number | null;
  /**
   * v2.53.0 (Pkg H1): 舊欄位的使用紀錄，綁定到某一份舊雜湊（以它的 salt 識別）。
   * 舊分頁在 H1 期間可能寫入新的舊欄位，salt 不同就是另一份，重新計算。
   */
  legacyPinState?: LegacyPinState | null;
  /** @deprecated 舊版的伺服器雜湊快取；H1 只讀不寫，H2 刪除（§2.5、§3.4） */
  pinSalt?: string | null;
  /** @deprecated 舊版的伺服器雜湊快取；H1 只讀不寫，H2 刪除（§2.5、§3.4） */
  pinHash?: string | null;
  biometricLockEnabled?: boolean;
  passkeys?: CachedPasskeyDto[];
}

export interface PinMetaGuard {
  /** Expected stored.pinLocal?.salt (null = expect none) */
  verifierSalt?: string | null;
  /** Expected stored.pinId (null = expect null/undefined) */
  pinId?: string | null;
  /** Expected stored.pinHash (null = expect null/undefined) */
  legacyPinHash?: string | null;
  /** Expect stored.offlinePinEnabled !== false */
  requireOfflineEnabled?: boolean;
  /** Server pinRev must not be older than stored.pinRev */
  minPinRev?: number;
}

export interface PinMetaMutationDecision {
  patch: Partial<LocalMeta> | null;
  unlock: boolean;
  /** Optional keys to delete from stored meta (e.g. H2 removing legacy pinSalt/pinHash/legacyPinState) */
  deleteKeys?: Array<keyof LocalMeta>;
}

export interface PinMetaMutationResult {
  applied: boolean;
  unlock: boolean;
  meta: LocalMeta;
}

/**
 * P2-C6 / Pkg H: Lock-screen fields owned by mutatePinMeta / updateLocalBiometricCache / updateLocalPasskeysCache.
 * Every other meta write keeps the stored values of these fields, so a tab holding a stale in-memory meta
 * (e.g. while syncing) can never revert a PIN or biometric change made in another tab.
 */
export const AUTH_META_FIELDS = [
  'pinEnabled',
  'pinId',
  'pinCheckedAt',
  'pinLocal',
  'offlinePinEnabled',
  'pinRev',
  'legacyPinState',
  'pinSalt',
  'pinHash',
  'biometricLockEnabled',
  'passkeys',
] as const;
type AuthMetaPatch = Partial<Pick<LocalMeta, (typeof AUTH_META_FIELDS)[number]>>;

export function createDefaultLocalMeta(): LocalMeta {
  return {
    lastSyncedAt: null,
    pinEnabled: false,
    pinId: null,
    pinCheckedAt: null,
    pinLocal: null,
    offlinePinEnabled: true,
    pinRev: null,
  };
}

function checkPinMetaGuard(stored: LocalMeta, guard: PinMetaGuard): boolean {
  if (guard.verifierSalt !== undefined) {
    const storedSalt = stored.pinLocal?.salt ?? null;
    if (storedSalt !== guard.verifierSalt) return false;
  }
  if (guard.pinId !== undefined) {
    const storedPinId = stored.pinId ?? null;
    if (storedPinId !== guard.pinId) return false;
  }
  if (guard.legacyPinHash !== undefined) {
    const storedHash = stored.pinHash ?? null;
    if (storedHash !== guard.legacyPinHash) return false;
  }
  if (guard.requireOfflineEnabled && stored.offlinePinEnabled === false) {
    return false;
  }
  if (guard.minPinRev !== undefined) {
    const storedRev = typeof stored.pinRev === 'number' && Number.isFinite(stored.pinRev) ? stored.pinRev : null;
    if (storedRev !== null && guard.minPinRev < storedRev) return false;
  }
  return true;
}

/**
 * P2-C6: Thrown by commitLocalMutation when another tab wrote the snapshot after this tab last read it.
 * The engine reloads from IndexedDB and recomputes the edit instead of overwriting the other tab's data.
 */
export class StaleSnapshotError extends Error {
  constructor() {
    super('其他分頁剛更新了本機資料');
    this.name = 'StaleSnapshotError';
  }
}

/** Pkg I1 §2.1：`open()` 的結果。`converted` 不為 null 時，畫面顯示一次轉換提示。 */
export interface OpenOutcome {
  converted: null | 'records-v2-to-snapshot-v1' | 'cleared-ambiguous';
}

export interface LocalFinanceDBOptions {
  /**
   * §2.1 第 5 點：以「目前版本 + 1」開啟被其他分頁擋住超過 3 秒時以 true 呼叫；之後轉換繼續（或請求結束）時以 false 呼叫。
   */
  onOpenBlocked?: (blocked: boolean) => void;
  /** 預設 3000 ms（`OPEN_BLOCKED_NOTICE_MS`），測試可以調短 */
  openBlockedNoticeMs?: number;
  /**
   * 測試用：探查之後、以「目前版本 + 1」重開之前呼叫，用來模擬其他分頁在這段期間完成轉換（§2.3 VersionError）。
   * 這時沒有任何開啟中的連線與交易，可以 await。
   */
  beforeUpgradeOpen?: (info: { currentVersion: number; attempt: number }) => Promise<void> | void;
}

/** close() 在開啟請求進行中被呼叫（分頁關閉）：版本變更交易中止，資料庫不變。 */
export class OpenCancelledError extends Error {
  constructor() {
    super('LocalFinanceDB open was cancelled');
    this.name = 'OpenCancelledError';
  }
}

/** 清除流程在版本變更交易中重新判定，結果已不是 'ambiguous'：取消清除、不改資料，改走一般開啟。 */
class NotAmbiguousSignal extends Error {}

interface ProbeResult {
  db: IDBDatabase;
  probe: LayoutProbe;
  layout: DetectedLayout;
  /** `kv` 或 `outbox` 不存在，需要在版本變更交易中補建 */
  missingCoreStores: boolean;
}

type UpgradeOpenResult =
  | { kind: 'version_error' }
  | { kind: 'no_upgrade'; db: IDBDatabase }
  | { kind: 'opened'; db: IDBDatabase; converted: OpenOutcome['converted'] };

function createCoreStoresIfMissing(db: IDBDatabase): void {
  if (!db.objectStoreNames.contains(STORE_KV)) {
    db.createObjectStore(STORE_KV);
  }
  if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
    const outbox = db.createObjectStore(STORE_OUTBOX, { keyPath: 'mutationId' });
    outbox.createIndex('clientTimestamp', 'clientTimestamp', { unique: false });
  }
}

/**
 * §2.1 降版轉換第 2 點：清除同步游標並要求整份下載；鎖定畫面欄位（AUTH_META_FIELDS）與其他欄位原樣保留。
 * 共用帳本的游標也是同步游標，一併清除，否則快照清空後共用帳本的資料不會重新下載。
 */
export function resetMetaForFullResync(raw: unknown): LocalMeta {
  const base: LocalMeta =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...(raw as LocalMeta) } : createDefaultLocalMeta();
  base.syncCursor = null;
  base.lastSyncedAt = null;
  base.pendingFullResync = true;
  delete base.sharedCursors;
  return base;
}

/**
 * 在版本變更交易中把資料庫轉成「空的整份快照」（I1 的降版轉換與 'ambiguous' 的清除共用）：
 * - `kv.snapshot` 存在時原樣附加到 `cleared_snapshot_backups` 再刪除（不拆解，保證可完整恢復）；
 * - `records` store 存在時刪除（只存伺服器資料的本機副本，可以重新下載）；
 * - `outbox`、`frozen_outbox`、`rejections`、`conflicts` 與所有雜項 key 都保留；
 * - `meta` 清除同步游標、設定 pendingFullResync；寫入 `layout`；遞增 `snapshot_rev`。
 * 全部以 IndexedDB 回呼完成；任何錯誤都會中止整筆交易，資料庫維持原狀。
 */
function resetToEmptySnapshotInTx(db: IDBDatabase, tx: IDBTransaction, hasSnapshot: boolean, now: string): void {
  if (db.objectStoreNames.contains(STORE_RECORDS)) {
    db.deleteObjectStore(STORE_RECORDS);
  }
  createCoreStoresIfMissing(db);
  const kv = tx.objectStore(STORE_KV);
  const reqs: Record<string, IDBRequest> = {
    meta: kv.get('meta'),
    rev: kv.get('snapshot_rev'),
  };
  if (hasSnapshot) {
    reqs.snapshot = kv.get(SNAPSHOT_KEY);
    reqs.backups = kv.get(CLEARED_SNAPSHOT_BACKUPS_KEY);
  }
  whenAllSucceed(reqs, (r) => {
    if (hasSnapshot) {
      const backups = Array.isArray(r.backups) ? (r.backups as unknown[]).slice() : [];
      backups.push({ clearedAt: now, snapshot: r.snapshot });
      kv.put(backups, CLEARED_SNAPSHOT_BACKUPS_KEY);
      kv.delete(SNAPSHOT_KEY);
    }
    kv.put(resetMetaForFullResync(r.meta), 'meta');
    kv.put(SUPPORTED_LAYOUT, LAYOUT_KEY);
    kv.put((Number(r.rev) || 0) + 1, 'snapshot_rev');
  });
}

export class LocalFinanceDB {
  private db: IDBDatabase | null = null;
  /** §2.2：其他分頁轉換了資料庫（versionchange 的 newVersion 為數字），這個連線已關閉 */
  private closedByUpgrade = false;
  private readonly closedByUpgradeListeners = new Set<() => void>();
  /** close() 時遞增，讓進行中的開啟請求取消（§2.1 第 5 點：分頁先關閉時資料庫不變） */
  private openGeneration = 0;
  private lastOpenOutcome: OpenOutcome = { converted: null };

  static dbNameForUser(userId?: string | null): string {
    const cleaned = String(userId || '').trim();
    if (!cleaned || cleaned === 'owner') {
      return 'personal-finance-pwa-db';
    }
    return `personal-finance-pwa-db:${cleaned}`;
  }

  constructor(
    private readonly dbName = 'personal-finance-pwa-db',
    private readonly options: LocalFinanceDBOptions = {}
  ) {}

  getDbName(): string {
    return this.dbName;
  }

  /** 最近一次成功開啟的結果（是否做過降版轉換或清除） */
  getLastOpenOutcome(): OpenOutcome {
    return this.lastOpenOutcome;
  }

  isClosedByUpgrade(): boolean {
    return this.closedByUpgrade;
  }

  /** §2.2：其他分頁轉換資料庫、這個連線被關閉時呼叫。回傳取消訂閱的函式。 */
  onClosedByUpgrade(listener: () => void): () => void {
    this.closedByUpgradeListeners.add(listener);
    return () => {
      this.closedByUpgradeListeners.delete(listener);
    };
  }

  /**
   * Pkg I1 §2.1：不再以固定版本開啟。
   * 1. 不指定版本開啟並判定實際結構；等於 SUPPORTED_LAYOUT 就完成（標記遺失時在一般交易中補寫）。
   * 2. 'ambiguous'／'unknown'：不轉換、不清除，丟出 UpgradeFailedError。
   * 3. 可轉換的結構（'records-v2'）：以「目前版本 + 1」重開，在版本變更交易中重新判定並轉換。
   *    收到 VersionError（其他分頁已轉換過）就回到第 1 步，最多 MAX_OPEN_ATTEMPTS 次。
   */
  async open(): Promise<OpenOutcome> {
    if (this.db) return { converted: null };
    const gen = this.openGeneration;
    for (let attempt = 1; attempt <= MAX_OPEN_ATTEMPTS; attempt++) {
      const probed = await this.probeOpen(gen);
      if (!probed) continue;
      const { db, probe, layout, missingCoreStores } = probed;
      if (layout === SUPPORTED_LAYOUT && !missingCoreStores) {
        if (!probe.hasLayoutKey) {
          try {
            await this.writeLayoutMarkerIfMissing(db);
          } catch (err) {
            db.close();
            if (this.isConnectionClosedError(err)) continue;
            throw err;
          }
        }
        return this.attach(db, gen, { converted: null });
      }
      if (layout === 'ambiguous' || layout === 'unknown') {
        const canClearCache = layout === 'ambiguous' && !probeShowsEncryption(probe) && (await this.pendingIsEmpty(db));
        db.close();
        throw new UpgradeFailedError(layout, { layout, canClearCache });
      }
      const currentVersion = db.version;
      db.close();
      await this.options.beforeUpgradeOpen?.({ currentVersion, attempt });
      this.assertNotCancelled(gen);
      const result = await this.upgradeOpen(currentVersion + 1, 'convert', gen);
      if (result.kind === 'version_error') continue;
      if (result.kind === 'no_upgrade') {
        // 另一個分頁剛以同一個版本號完成轉換：這次沒有版本變更交易，回到第 1 步重新判定
        result.db.close();
        continue;
      }
      return this.attach(result.db, gen, { converted: result.converted });
    }
    throw new UpgradeFailedError('version_retries_exhausted');
  }

  /**
   * §2.1 第 6 點：'ambiguous' 時由使用者確認後「清除快取並重新下載」。
   * 以「目前版本 + 1」開啟，在排他的版本變更交易中重新判定結構、重新檢查兩個待送佇列，都通過才清除。
   * 重新判定的結果已不是 'ambiguous' 時取消清除、不改任何資料，改走一般開啟。
   */
  async clearAmbiguousCache(): Promise<OpenOutcome> {
    if (this.db) return { converted: null };
    const gen = this.openGeneration;
    for (let attempt = 1; attempt <= MAX_OPEN_ATTEMPTS; attempt++) {
      const probed = await this.probeOpen(gen);
      if (!probed) continue;
      const { db, layout } = probed;
      const currentVersion = db.version;
      db.close();
      if (layout !== 'ambiguous') return this.open();
      await this.options.beforeUpgradeOpen?.({ currentVersion, attempt });
      this.assertNotCancelled(gen);
      let result: UpgradeOpenResult;
      try {
        result = await this.upgradeOpen(currentVersion + 1, 'clear', gen);
      } catch (err) {
        if (err instanceof NotAmbiguousSignal) return this.open();
        throw err;
      }
      if (result.kind === 'version_error') continue;
      if (result.kind === 'no_upgrade') {
        result.db.close();
        continue;
      }
      return this.attach(result.db, gen, { converted: result.converted });
    }
    throw new UpgradeFailedError('version_retries_exhausted');
  }

  private assertNotCancelled(gen: number): void {
    if (this.openGeneration !== gen) throw new OpenCancelledError();
  }

  private isConnectionClosedError(err: unknown): boolean {
    const name = (err as { name?: string } | null)?.name;
    return name === 'InvalidStateError' || name === 'AbortError';
  }

  private attach(db: IDBDatabase, gen: number, outcome: OpenOutcome): OpenOutcome {
    if (this.openGeneration !== gen) {
      db.close();
      throw new OpenCancelledError();
    }
    // §2.2: another tab deleting (logout, newVersion === null) or converting (a number) this database
    db.onversionchange = (event: IDBVersionChangeEvent) => {
      db.close();
      if (this.db === db) this.db = null;
      if (event.newVersion !== null && event.newVersion !== undefined) {
        this.closedByUpgrade = true;
        for (const listener of Array.from(this.closedByUpgradeListeners)) {
          try {
            listener();
          } catch {
            // a listener error must not keep the other listeners from running
          }
        }
      }
    };
    this.db = db;
    this.closedByUpgrade = false;
    this.lastOpenOutcome = outcome;
    return outcome;
  }

  /**
   * §2.1 第 1、2 步：不指定版本開啟並判定實際結構。資料庫不存在時直接建立本版本的結構並寫入標記。
   * 回傳 null 代表探查用的連線在判定前被其他分頁的版本變更關閉，呼叫端重新探查。
   */
  private probeOpen(gen: number): Promise<ProbeResult | null> {
    this.assertNotCancelled(gen);
    return new Promise<ProbeResult | null>((resolve, reject) => {
      const req = indexedDB.open(this.dbName);
      req.onupgradeneeded = () => {
        // oldVersion === 0: a brand-new database
        const tx = req.transaction;
        try {
          createCoreStoresIfMissing(req.result);
          tx?.objectStore(STORE_KV).put(SUPPORTED_LAYOUT, LAYOUT_KEY);
        } catch {
          try {
            tx?.abort();
          } catch {
            // already aborted
          }
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        // While probing, never block another tab's conversion: just let go of this connection
        db.onversionchange = () => db.close();
        const storeNames = storeNamesOf(db);
        const missingCoreStores = !storeNames.includes(STORE_KV) || !storeNames.includes(STORE_OUTBOX);
        const finish = (probe: LayoutProbe) =>
          resolve({ db, probe, layout: classifyLayout(probe), missingCoreStores });
        if (!storeNames.includes(STORE_KV)) {
          finish({ storeNames, hasLayoutKey: false, layoutValue: undefined, hasCrypto: false, hasSnapshot: false });
          return;
        }
        let tx: IDBTransaction;
        try {
          tx = db.transaction(STORE_KV, 'readonly');
        } catch (err) {
          db.close();
          if (this.isConnectionClosedError(err)) resolve(null);
          else reject(err);
          return;
        }
        let probe: LayoutProbe | null = null;
        probeLayoutInTx(db, tx, (p) => {
          probe = p;
        });
        tx.oncomplete = () => {
          if (probe) finish(probe);
          else {
            db.close();
            resolve(null);
          }
        };
        tx.onabort = () => {
          db.close();
          resolve(null);
        };
      };
      req.onerror = () => reject(req.error);
    });
  }

  /** §2.1 第 2 步：結構正確、只是標記遺失時，在一般的讀寫交易中補寫標記，不動任何資料。 */
  private writeLayoutMarkerIfMissing(db: IDBDatabase): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_KV, 'readwrite');
      probeLayoutInTx(db, tx, (probe) => {
        if (!probe.hasLayoutKey && classifyLayout(probe) === SUPPORTED_LAYOUT) {
          tx.objectStore(STORE_KV).put(SUPPORTED_LAYOUT, LAYOUT_KEY);
        }
      });
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error || new DOMException('aborted', 'AbortError'));
    });
  }

  /** 'ambiguous' 時決定要不要顯示清除選項：`outbox` 與 `frozen_outbox` 都是空的。只用來決定顯示，清除時會再檢查。 */
  private pendingIsEmpty(db: IDBDatabase): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      const names = storeNamesOf(db).filter((n) => n === STORE_KV || n === STORE_OUTBOX);
      if (names.length === 0) {
        resolve(true);
        return;
      }
      let empty = false;
      try {
        const tx = db.transaction(names, 'readonly');
        probePendingInTx(db, tx, (p) => {
          empty = p.outboxCount === 0 && p.frozenCount === 0;
        });
        tx.oncomplete = () => resolve(empty);
        tx.onabort = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  }

  /**
   * §2.1 第 3 步與第 6 點：以指定版本開啟，所有轉換都在 `onupgradeneeded` 的版本變更交易中完成。
   * 交易中只用 IndexedDB 回呼，不 await 其他 Promise，所以交易不會在轉換中途自動提交。
   */
  private upgradeOpen(targetVersion: number, mode: 'convert' | 'clear', gen: number): Promise<UpgradeOpenResult> {
    return new Promise<UpgradeOpenResult>((resolve, reject) => {
      let upgraded = false;
      let failure: Error | null = null;
      let converted: OpenOutcome['converted'] = null;
      let blockedTimer: ReturnType<typeof setTimeout> | null = null;
      let blockedNotified = false;
      const settleBlocked = () => {
        if (blockedTimer !== null) {
          clearTimeout(blockedTimer);
          blockedTimer = null;
        }
        if (blockedNotified) {
          blockedNotified = false;
          this.options.onOpenBlocked?.(false);
        }
      };

      const req = indexedDB.open(this.dbName, targetVersion);
      req.onblocked = () => {
        if (blockedTimer !== null || blockedNotified) return;
        blockedTimer = setTimeout(() => {
          blockedTimer = null;
          blockedNotified = true;
          this.options.onOpenBlocked?.(true);
        }, this.options.openBlockedNoticeMs ?? OPEN_BLOCKED_NOTICE_MS);
      };
      req.onupgradeneeded = () => {
        settleBlocked();
        upgraded = true;
        const db = req.result;
        const tx = req.transaction as IDBTransaction;
        const fail = (err: Error) => {
          if (!failure) failure = err;
          try {
            tx.abort();
          } catch {
            // already aborted
          }
        };
        if (this.openGeneration !== gen) {
          fail(new OpenCancelledError());
          return;
        }
        const now = new Date().toISOString();
        try {
          createCoreStoresIfMissing(db);
          probeLayoutInTx(db, tx, (probe) => {
            try {
              // Re-detect inside the exclusive transaction: another tab may have just converted the database
              const layout = classifyLayout(probe);
              if (mode === 'convert') {
                if (layout === SUPPORTED_LAYOUT) {
                  if (!probe.hasLayoutKey) tx.objectStore(STORE_KV).put(SUPPORTED_LAYOUT, LAYOUT_KEY);
                } else if (layout === 'records-v2') {
                  resetToEmptySnapshotInTx(db, tx, probe.hasSnapshot, now);
                  converted = 'records-v2-to-snapshot-v1';
                } else if (layout === 'ambiguous' && !probeShowsEncryption(probe)) {
                  probePendingInTx(db, tx, (p) => {
                    fail(
                      new UpgradeFailedError('ambiguous', {
                        layout,
                        canClearCache: p.outboxCount === 0 && p.frozenCount === 0,
                      })
                    );
                  });
                } else {
                  fail(new UpgradeFailedError(layout === 'ambiguous' ? 'ambiguous' : 'unknown', { layout }));
                }
                return;
              }
              // mode === 'clear'
              if (layout !== 'ambiguous' || probeShowsEncryption(probe)) {
                fail(new NotAmbiguousSignal());
                return;
              }
              probePendingInTx(db, tx, (p) => {
                try {
                  if (p.outboxCount > 0 || p.frozenCount > 0) {
                    fail(new UpgradeFailedError('clear_cancelled_pending', { layout }));
                    return;
                  }
                  resetToEmptySnapshotInTx(db, tx, probe.hasSnapshot, now);
                  converted = 'cleared-ambiguous';
                } catch (err) {
                  fail(new UpgradeFailedError('conversion_failed', { cause: err }));
                }
              });
            } catch (err) {
              fail(new UpgradeFailedError('conversion_failed', { cause: err }));
            }
          });
        } catch (err) {
          fail(new UpgradeFailedError('conversion_failed', { cause: err }));
        }
      };
      req.onsuccess = () => {
        settleBlocked();
        const db = req.result;
        if (!upgraded) {
          resolve({ kind: 'no_upgrade', db });
          return;
        }
        resolve({ kind: 'opened', db, converted });
      };
      req.onerror = (event) => {
        settleBlocked();
        event.preventDefault?.();
        const err = req.error;
        if (failure) reject(failure);
        else if (err?.name === 'VersionError') resolve({ kind: 'version_error' });
        else reject(new UpgradeFailedError('conversion_failed', { cause: err }));
      };
    });
  }

  /** H3: close and permanently delete this account's local database (used on logout). */
  /**
   * Returns 'blocked' when another tab (e.g. one still running an older version) keeps the database open for
   * more than 3 s; the delete stays queued and completes once that tab closes.
   */
  async deleteDatabase(): Promise<'deleted' | 'blocked'> {
    this.close();
    return new Promise<'deleted' | 'blocked'>((resolve, reject) => {
      let settled = false;
      const req = indexedDB.deleteDatabase(this.dbName);
      req.onsuccess = () => {
        settled = true;
        resolve('deleted');
      };
      req.onerror = () => {
        settled = true;
        reject(req.error);
      };
      req.onblocked = () => {
        setTimeout(() => {
          if (!settled) {
            settled = true;
            resolve('blocked');
          }
        }, 3000);
      };
    });
  }

  close(): void {
    // Cancels an open request still in progress (§2.1 第 5 點：分頁先關閉時，版本變更交易中止、資料庫不變)
    this.openGeneration += 1;
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  private getDb(): IDBDatabase {
    if (!this.db) {
      throw new Error(this.closedByUpgrade ? DB_CLOSED_BY_UPGRADE_MESSAGE : 'LocalFinanceDB is not open');
    }
    return this.db;
  }

  async getSnapshot(): Promise<FinanceSnapshot> {
    const db = this.getDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_KV, 'readonly');
      // P2-C6: read the revision first so it is known before the snapshot request resolves
      const revReq = tx.objectStore(STORE_KV).get('snapshot_rev');
      revReq.onsuccess = () => {
        this.lastSnapshotRev = Number(revReq.result) || 0;
      };
      const req = tx.objectStore(STORE_KV).get('snapshot');
      req.onsuccess = () => {
        const raw = req.result as Partial<FinanceSnapshot> | undefined;
        if (!raw) {
          resolve(createEmptySnapshot());
          return;
        }
        const empty = createEmptySnapshot();
        const rawLedgers = Array.isArray(raw.ledgers) && raw.ledgers.length > 0 ? raw.ledgers : empty.ledgers;
        resolve({
          ...empty,
          ...raw,
          settings: raw.settings
            ? {
                ...empty.settings,
                ...raw.settings,
                customStockCategories: Array.isArray(raw.settings.customStockCategories)
                  ? raw.settings.customStockCategories
                  : [],
                rebalanceTargets: Array.isArray(raw.settings.rebalanceTargets)
                  ? raw.settings.rebalanceTargets
                  : [],
                customCategories:
                  raw.settings.customCategories &&
                  typeof raw.settings.customCategories === 'object' &&
                  !Array.isArray(raw.settings.customCategories)
                    ? raw.settings.customCategories
                    : {},
                quickTemplates: Array.isArray(raw.settings.quickTemplates)
                  ? raw.settings.quickTemplates
                  : [],
                taxProfile: normalizeTaxProfile(raw.settings.taxProfile),
                insurancePolicies: normalizeInsurancePolicies(raw.settings.insurancePolicies),
                monthClose: normalizeMonthCloseState(raw.settings.monthClose),
                enabledCurrencies: Array.isArray(raw.settings.enabledCurrencies)
                  ? raw.settings.enabledCurrencies
                  : ['TWD', 'USD'],
                fxRates:
                  raw.settings.fxRates &&
                  typeof raw.settings.fxRates === 'object' &&
                  !Array.isArray(raw.settings.fxRates)
                    ? raw.settings.fxRates
                    : { USD: Number(raw.settings.usdTwdRate || DEFAULT_USD_TWD_RATE) },
              }
            : empty.settings,
          ledgers: rawLedgers,
          cashflowLogs: Array.isArray(raw.cashflowLogs) ? raw.cashflowLogs : [],
          recurringItems: Array.isArray(raw.recurringItems) ? raw.recurringItems : [],
          sinkingItems: Array.isArray(raw.sinkingItems) ? raw.sinkingItems : [],
          assetItems: Array.isArray(raw.assetItems) ? raw.assetItems : [],
          savingsAdjustments: Array.isArray(raw.savingsAdjustments) ? raw.savingsAdjustments : [],
          stockTransactions: Array.isArray(raw.stockTransactions) ? raw.stockTransactions : [],
          netWorthHistory: Array.isArray(raw.netWorthHistory) ? raw.netWorthHistory : [],
          rentUtilityRecords: Array.isArray(raw.rentUtilityRecords) ? raw.rentUtilityRecords : [],
          rentUtilityRents: raw.rentUtilityRents || empty.rentUtilityRents,
          financialGoals: Array.isArray(raw.financialGoals) ? raw.financialGoals : [],
          memos: Array.isArray(raw.memos) ? raw.memos : [],
          splitReceivables: Array.isArray(raw.splitReceivables) ? raw.splitReceivables : [],
          installmentPlans: Array.isArray(raw.installmentPlans) ? raw.installmentPlans : [],
        });
      };
      req.onerror = () => reject(req.error);
    });
  }

  async saveSnapshot(snapshot: FinanceSnapshot): Promise<void> {
    const db = this.getDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_KV, 'readwrite');
      {
        const kvSnap = tx.objectStore(STORE_KV);
        kvSnap.put(snapshot, 'snapshot');
        this.bumpSnapshotRev(kvSnap);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
  }

  async getMeta(): Promise<LocalMeta> {
    const db = this.getDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_KV, 'readonly');
      const req = tx.objectStore(STORE_KV).get('meta');
      req.onsuccess = () => resolve((req.result as LocalMeta) || createDefaultLocalMeta());
      req.onerror = () => reject(req.error);
    });
  }

  async saveMeta(meta: LocalMeta): Promise<void> {
    const db = this.getDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_KV, 'readwrite');
      this.putMetaKeepingAuth(tx.objectStore(STORE_KV), meta);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
  }

  async getConflicts(): Promise<SyncConflict[]> {
    const db = this.getDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_KV, 'readonly');
      const req = tx.objectStore(STORE_KV).get('conflicts');
      req.onsuccess = () => resolve(Array.isArray(req.result) ? (req.result as SyncConflict[]) : []);
      req.onerror = () => reject(req.error);
    });
  }

  async saveConflicts(conflicts: SyncConflict[]): Promise<void> {
    const db = this.getDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_KV, 'readwrite');
      tx.objectStore(STORE_KV).put(conflicts, 'conflicts');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
  }

  async getRejections(): Promise<SyncRejection[]> {
    const db = this.getDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_KV, 'readonly');
      const req = tx.objectStore(STORE_KV).get('rejections');
      req.onsuccess = () => resolve(Array.isArray(req.result) ? (req.result as SyncRejection[]) : []);
      req.onerror = () => reject(req.error);
    });
  }

  async saveRejections(rejections: SyncRejection[]): Promise<void> {
    const db = this.getDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_KV, 'readwrite');
      tx.objectStore(STORE_KV).put(rejections, 'rejections');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
  }

  private outboxSeq = 0;
  /** P2-C6: snapshot revision this instance last read or wrote (stored under KV key 'snapshot_rev'). */
  private lastSnapshotRev = 0;

  /** P2-C6: write meta but keep the stored lock-screen fields (see AUTH_META_FIELDS). */
  private putMetaKeepingAuth(kv: IDBObjectStore, meta: LocalMeta): void {
    const req = kv.get('meta');
    req.onsuccess = () => {
      const stored = req.result as LocalMeta | undefined;
      if (!stored) {
        kv.put(meta, 'meta');
        return;
      }
      const next: Record<string, unknown> = { ...meta };
      for (const k of AUTH_META_FIELDS) {
        if (k in stored) next[k] = (stored as unknown as Record<string, unknown>)[k];
        else delete next[k];
      }
      kv.put(next as unknown as LocalMeta, 'meta');
    };
  }

  /** P2-C6: update only the lock-screen fields, merged into the stored meta (cursor etc. untouched). */
  async patchAuthMeta(patch: AuthMetaPatch, fallbackMeta?: LocalMeta): Promise<LocalMeta | null> {
    const db = this.getDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_KV, 'readwrite');
      const kv = tx.objectStore(STORE_KV);
      let merged: LocalMeta | null = null;
      const req = kv.get('meta');
      req.onsuccess = () => {
        const stored = req.result as LocalMeta | undefined;
        if (!stored && !fallbackMeta) return;
        // v1.8.15: no stored meta yet → create it here, inside the same transaction (no separate write that
        // could overwrite defaults another tab created meanwhile)
        merged = { ...(stored ?? fallbackMeta!), ...patch };
        kv.put(merged, 'meta');
      };
      tx.oncomplete = () => resolve(merged);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
  }

  /**
   * v2.53.0 (Pkg H1 §3.7): Read-check-modify-write PIN metadata inside a single IndexedDB readwrite
   * transaction so async PBKDF2/network results are re-validated against the latest stored state before
   * committing or authorizing lock-screen unlock.
   */
  async mutatePinMeta(
    guard: PinMetaGuard,
    compute: (stored: LocalMeta) => PinMetaMutationDecision,
    fallbackMeta?: LocalMeta
  ): Promise<PinMetaMutationResult> {
    const db = this.getDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_KV, 'readwrite');
      const kv = tx.objectStore(STORE_KV);
      let result: PinMetaMutationResult | null = null;
      const req = kv.get('meta');
      req.onsuccess = () => {
        const raw = req.result as LocalMeta | undefined;
        const stored: LocalMeta = raw ? { ...raw } : fallbackMeta ? { ...fallbackMeta } : createDefaultLocalMeta();
        const guardOk = checkPinMetaGuard(stored, guard);
        const decision = compute(stored);
        const hasDeletes = Boolean(decision.deleteKeys && decision.deleteKeys.length > 0);
        if (!guardOk || (!decision.patch && !hasDeletes)) {
          result = { applied: false, unlock: Boolean(decision.unlock), meta: stored };
          return;
        }
        const next: LocalMeta = { ...stored, ...(decision.patch ?? {}) };
        if (decision.deleteKeys) {
          for (const k of decision.deleteKeys) {
            delete (next as unknown as Record<string, unknown>)[k];
          }
        }
        kv.put(next, 'meta');
        result = { applied: true, unlock: Boolean(decision.unlock), meta: next };
      };
      tx.oncomplete = () =>
        resolve(result ?? { applied: false, unlock: false, meta: fallbackMeta ? { ...fallbackMeta } : createDefaultLocalMeta() });
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
  }

  private bumpSnapshotRev(kv: IDBObjectStore): void {
    const req = kv.get('snapshot_rev');
    req.onsuccess = () => {
      const next = (Number(req.result) || 0) + 1;
      kv.put(next, 'snapshot_rev');
      // v1.8.15: the in-memory revision only moves once the write is durable (an aborted transaction keeps it)
      kv.transaction.addEventListener('complete', () => {
        this.lastSnapshotRev = next;
      });
    };
  }

  /** v1.8.15: remember the stored revision once this transaction completes (state was read, not written). */
  private adoptSnapshotRev(kv: IDBObjectStore): void {
    const req = kv.get('snapshot_rev');
    req.onsuccess = () => {
      const cur = Number(req.result) || 0;
      kv.transaction.addEventListener('complete', () => {
        this.lastSnapshotRev = cur;
      });
    };
  }

  /**
   * v1.8.15: reads the outbox, lets `select` pick the batch, and marks the picked mutations as sent — all in ONE
   * readwrite transaction (another tab cannot coalesce or cancel a picked mutation in between).
   */
  async takeOutboxBatch(
    select: (outbox: SyncMutation[]) => string[],
    sentAtIso: string
  ): Promise<{ outbox: SyncMutation[]; batch: SyncMutation[] }> {
    const db = this.getDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_OUTBOX, 'readwrite');
      const store = tx.objectStore(STORE_OUTBOX);
      let outbox: SyncMutation[] = [];
      let batch: SyncMutation[] = [];
      let failure: unknown = null;
      const req = store.getAll();
      req.onsuccess = () => {
        const list = ((req.result as Array<SyncMutation & { _seq?: number }>) || []).slice();
        list.sort((a, b) => a.clientTimestamp.localeCompare(b.clientTimestamp) || (a._seq ?? 0) - (b._seq ?? 0));
        outbox = list.map(({ _seq: _ignored, ...rest }) => rest);
        let ids: string[];
        try {
          ids = select(outbox);
        } catch (err) {
          failure = err;
          try {
            tx.abort();
          } catch {
            /* already aborted */
          }
          return;
        }
        const idSet = new Set(ids);
        const byId = new Map(outbox.map((m) => [m.mutationId, m]));
        batch = ids.map((id) => byId.get(id)).filter((m): m is SyncMutation => Boolean(m));
        for (const item of list) {
          if (!idSet.has(item.mutationId)) continue;
          store.put({ ...item, sentAt: item.sentAt || sentAtIso, attempts: (item.attempts ?? 0) + 1 });
        }
        batch = batch.map((m) => ({ ...m, sentAt: m.sentAt || sentAtIso, attempts: (m.attempts ?? 0) + 1 }));
      };
      tx.oncomplete = () => resolve({ outbox, batch });
      tx.onerror = () => reject(failure ?? tx.error);
      tx.onabort = () => reject(failure ?? tx.error ?? new Error('IndexedDB transaction aborted'));
    });
  }

  async getOutbox(): Promise<SyncMutation[]> {
    const db = this.getDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_OUTBOX, 'readonly');
      const req = tx.objectStore(STORE_OUTBOX).getAll();
      req.onsuccess = () => {
        const list = (req.result as Array<SyncMutation & { _seq?: number }>) || [];
        list.sort(
          (a, b) =>
            a.clientTimestamp.localeCompare(b.clientTimestamp) || (a._seq ?? 0) - (b._seq ?? 0)
        );
        resolve(list.map(({ _seq: _ignored, ...rest }) => rest));
      };
      req.onerror = () => reject(req.error);
    });
  }

  async getFrozenOutbox(): Promise<SyncMutation[]> {
    const db = this.getDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_KV, 'readonly');
      const req = tx.objectStore(STORE_KV).get('frozen_outbox');
      req.onsuccess = () => resolve(Array.isArray(req.result) ? (req.result as SyncMutation[]) : []);
      req.onerror = () => reject(req.error);
    });
  }

  async saveFrozenOutbox(items: SyncMutation[]): Promise<void> {
    const db = this.getDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_KV, 'readwrite');
      tx.objectStore(STORE_KV).put(items, 'frozen_outbox');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
  }

  async markOutboxBatchSent(mutationIds: string[], sentAtIso: string): Promise<void> {
    if (mutationIds.length === 0) return;
    const idSet = new Set(mutationIds);
    const db = this.getDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_OUTBOX, 'readwrite');
      const store = tx.objectStore(STORE_OUTBOX);
      const req = store.getAll();
      req.onsuccess = () => {
        const list = (req.result as Array<SyncMutation & { _seq?: number }>) || [];
        for (const item of list) {
          if (idSet.has(item.mutationId)) {
            store.put({
              ...item,
              sentAt: item.sentAt || sentAtIso,
              attempts: (item.attempts ?? 0) + 1,
            });
          }
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
  }

  async incrementOutboxRetryCounts(
    mutationIds: string[],
    lastError: string
  ): Promise<SyncMutation[]> {
    if (mutationIds.length === 0) return [];
    const idSet = new Set(mutationIds);
    const db = this.getDb();
    return new Promise((resolve, reject) => {
      const updated: SyncMutation[] = [];
      const tx = db.transaction(STORE_OUTBOX, 'readwrite');
      const store = tx.objectStore(STORE_OUTBOX);
      const req = store.getAll();
      req.onsuccess = () => {
        const list = (req.result as Array<SyncMutation & { _seq?: number }>) || [];
        for (const item of list) {
          if (idSet.has(item.mutationId)) {
            const next = {
              ...item,
              retryCount: (item.retryCount ?? 0) + 1,
              lastError: lastError.slice(0, 240),
            };
            store.put(next);
            const { _seq: _ignored, ...clean } = next;
            updated.push(clean);
          }
        }
      };
      tx.oncomplete = () => resolve(updated);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
  }

  async quarantineOutboxMutation(
    mutationIdsToRemove: string[],
    snapshot: FinanceSnapshot,
    meta: LocalMeta,
    rejections: SyncRejection[]
  ): Promise<void> {
    const db = this.getDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_KV, STORE_OUTBOX], 'readwrite');
      const outboxStore = tx.objectStore(STORE_OUTBOX);
      for (const id of mutationIdsToRemove) {
        outboxStore.delete(id);
      }
      const kv = tx.objectStore(STORE_KV);
      kv.put(snapshot, 'snapshot');
      this.bumpSnapshotRev(kv);
      this.putMetaKeepingAuth(kv, meta);
      kv.put(rejections, 'rejections');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
  }

  private applyMutationsToOutboxStore(
    outboxStore: IDBObjectStore,
    existingList: Array<SyncMutation & { _seq?: number }>,
    mutations: SyncMutation[],
    inFlightIds?: ReadonlySet<string>
  ): void {
    const byKey = new Map<string, SyncMutation & { _seq?: number }>();
    const lockedKeys = new Set<string>();
    const lockedNewRecordKeys = new Set<string>();
    for (const item of existingList) {
      const k = `${item.entity}:${item.recordId}`;
      // P2-C2: Once a mutation has ever been sent (persisted sentAt) or is in-flight,
      // it MUST NOT be coalesced or cancelled by later edits/deletes.
      const isImmutable = Boolean(item.sentAt) || Boolean(inFlightIds && inFlightIds.has(item.mutationId));
      if (isImmutable) {
        lockedKeys.add(k);
        const itemIsNew =
          item.op === 'upsert' &&
          (item.isNewRecord !== undefined
            ? item.isNewRecord
            : item.baseVersion === null || item.baseVersion === 0);
        if (itemIsNew) {
          lockedNewRecordKeys.add(k);
        }
      } else {
        byKey.set(k, item);
      }
    }

    for (const mut of mutations) {
      const key = `${mut.entity}:${mut.recordId}`;
      let prev = byKey.get(key);
      // M4 / review R-C: never coalesce across atomic groups (including grouped ↔ ungrouped). A merged mutation
      // would carry the other edit into the group (an offline-created account would be rolled back together with
      // a rejected transfer from it) — keep both; the batch selector sends them one after the other and the ack
      // rebases the later one.
      if (prev && (prev.atomicGroupId || undefined) !== (mut.atomicGroupId || undefined)) {
        prev = undefined;
      }
      if (prev) {
        outboxStore.delete(prev.mutationId);
        const prevIsNewUnsynced =
          prev.op === 'upsert' &&
          (prev.isNewRecord !== undefined
            ? prev.isNewRecord
            : prev.baseVersion === null || prev.baseVersion === 0);
        if (prevIsNewUnsynced && mut.op === 'delete' && !lockedKeys.has(key)) {
          // Brand-new offline record deleted before ever being sent -> cancel out completely
          byKey.delete(key);
          continue;
        }
        // Coalesce while preserving the original server baseVersion and isNewRecord marker
        this.outboxSeq += 1;
        const coalesced: SyncMutation & { _seq: number } = {
          ...mut,
          baseVersion: prev.baseVersion !== undefined ? prev.baseVersion : mut.baseVersion,
          ...(prev.isNewRecord !== undefined
            ? { isNewRecord: prev.isNewRecord }
            : lockedNewRecordKeys.has(key) && mut.op === 'upsert'
              ? { isNewRecord: true }
              : mut.isNewRecord !== undefined
                ? { isNewRecord: mut.isNewRecord }
                : {}),
          _seq: this.outboxSeq,
        };
        outboxStore.put(coalesced);
        byKey.set(key, coalesced);
      } else {
        this.outboxSeq += 1;
        // R7: If an immutable/in-flight create exists for this key, mark dependent follow-up upsert as isNewRecord: true
        const record: SyncMutation & { _seq: number } = {
          ...mut,
          ...(lockedNewRecordKeys.has(key) && mut.op === 'upsert' && mut.isNewRecord === undefined
            ? { isNewRecord: true }
            : {}),
          _seq: this.outboxSeq,
        };
        outboxStore.put(record);
        byKey.set(key, record);
      }
    }
  }

  /**
   * 單一 IndexedDB 交易同時更新本機 Snapshot 並加入 Outbox，並自動整併同一筆紀錄的離線多次修改
   * （保留最初的伺服器 baseVersion；曾送出過的 sentAt / in-flight mutation 絕不合併或抵銷；
   * 僅在新建尚未送出時，新建後立即刪除才會互相抵銷）
   */
  async commitLocalMutation(
    snapshot: FinanceSnapshot,
    mutations: SyncMutation[],
    inFlightIds?: ReadonlySet<string>
  ): Promise<void> {
    const db = this.getDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_KV, STORE_OUTBOX], 'readwrite');
      const kv = tx.objectStore(STORE_KV);
      const outboxStore = tx.objectStore(STORE_OUTBOX);
      let stale = false;
      let newRev = this.lastSnapshotRev;
      // P2-C6: only write if no other tab changed the snapshot since this tab last read/wrote it
      const revReq = kv.get('snapshot_rev');
      revReq.onsuccess = () => {
        const cur = Number(revReq.result) || 0;
        if (cur !== this.lastSnapshotRev) {
          stale = true;
          try {
            tx.abort();
          } catch {
            /* already aborted */
          }
          return;
        }
        newRev = cur + 1;
        kv.put(snapshot, 'snapshot');
        kv.put(newRev, 'snapshot_rev');
        const getAllReq = outboxStore.getAll();
        getAllReq.onsuccess = () => {
          const existingList = (getAllReq.result as Array<SyncMutation & { _seq?: number }>) || [];
          this.applyMutationsToOutboxStore(outboxStore, existingList, mutations, inFlightIds);
        };
      };

      tx.oncomplete = () => {
        this.lastSnapshotRev = newRev;
        resolve();
      };
      tx.onerror = () => reject(stale ? new StaleSnapshotError() : tx.error);
      tx.onabort = () =>
        reject(stale ? new StaleSnapshotError() : tx.error ?? new Error('IndexedDB transaction aborted'));
    });
  }

  async resolveConflictKeepServerTx(
    snapshot: FinanceSnapshot,
    conflicts: SyncConflict[]
  ): Promise<void> {
    const db = this.getDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_KV, 'readwrite');
      const kv = tx.objectStore(STORE_KV);
      kv.put(snapshot, 'snapshot');
      this.bumpSnapshotRev(kv);
      kv.put(conflicts, 'conflicts');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
  }

  async resolveConflictKeepLocalTx(
    snapshot: FinanceSnapshot,
    conflicts: SyncConflict[],
    retryMutation: SyncMutation,
    inFlightIds?: ReadonlySet<string>
  ): Promise<void> {
    const db = this.getDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_KV, STORE_OUTBOX], 'readwrite');
      const kv = tx.objectStore(STORE_KV);
      kv.put(snapshot, 'snapshot');
      this.bumpSnapshotRev(kv);
      kv.put(conflicts, 'conflicts');
      const outboxStore = tx.objectStore(STORE_OUTBOX);
      const getAllReq = outboxStore.getAll();
      getAllReq.onsuccess = () => {
        const existingList = (getAllReq.result as Array<SyncMutation & { _seq?: number }>) || [];
        this.applyMutationsToOutboxStore(outboxStore, existingList, [retryMutation], inFlightIds);
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
  }

  async freezeOutboxAndApplySnapshot(
    snapshot: FinanceSnapshot,
    meta: LocalMeta,
    conflicts?: SyncConflict[],
    rejections?: SyncRejection[],
    options?: {
      excludeMutationIds?: Iterable<string>;
      annotateItem?: (item: SyncMutation) => SyncMutation;
      retainFrozen?: (item: SyncMutation) => boolean;
    }
  ): Promise<SyncMutation[]> {
    const db = this.getDb();
    const excludeSet = options?.excludeMutationIds ? new Set(options.excludeMutationIds) : null;
    const annotateItem = options?.annotateItem;
    return new Promise((resolve, reject) => {
      let mergedFrozen: SyncMutation[] = [];
      const tx = db.transaction([STORE_KV, STORE_OUTBOX], 'readwrite');
      const kv = tx.objectStore(STORE_KV);
      const outboxStore = tx.objectStore(STORE_OUTBOX);
      const frozenReq = kv.get('frozen_outbox');
      const outboxReq = outboxStore.getAll();

      let existingFrozen: SyncMutation[] | null = null;
      let existingOutbox: Array<SyncMutation & { _seq?: number }> | null = null;

      const tryFinalize = () => {
        if (existingFrozen === null || existingOutbox === null) return;
        existingOutbox.sort(
          (a, b) =>
            a.clientTimestamp.localeCompare(b.clientTimestamp) || (a._seq ?? 0) - (b._seq ?? 0)
        );
        const byId = new Map<string, SyncMutation>();
        for (const f of existingFrozen) {
          if (!options?.retainFrozen || options.retainFrozen(f)) byId.set(f.mutationId, f);
        }
        for (const item of existingOutbox) {
          if (excludeSet && excludeSet.has(item.mutationId)) continue;
          const { _seq: _ignored, ...rest } = item;
          byId.set(rest.mutationId, annotateItem ? annotateItem(rest) : rest);
        }
        mergedFrozen = Array.from(byId.values());
        outboxStore.clear();
        kv.put(mergedFrozen, 'frozen_outbox');
        kv.put(snapshot, 'snapshot');
        this.bumpSnapshotRev(kv);
        this.putMetaKeepingAuth(kv, meta);
        if (conflicts !== undefined) kv.put(conflicts, 'conflicts');
        if (rejections !== undefined) kv.put(rejections, 'rejections');
      };

      frozenReq.onsuccess = () => {
        existingFrozen = Array.isArray(frozenReq.result) ? (frozenReq.result as SyncMutation[]) : [];
        tryFinalize();
      };
      outboxReq.onsuccess = () => {
        existingOutbox = (outboxReq.result as Array<SyncMutation & { _seq?: number }>) || [];
        tryFinalize();
      };

      tx.oncomplete = () => resolve(mergedFrozen);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
  }

  async reapplyFrozenOutboxTx(
    transform: (
      freshSnapshot: FinanceSnapshot,
      freshFrozen: SyncMutation[],
      freshOutbox: SyncMutation[]
    ) => {
      nextSnapshot: FinanceSnapshot;
      mutationsToEnqueue: SyncMutation[];
      appliedCount: number;
      skippedCount: number;
      /** V3: frozen mutations skipped because the record changed after the freeze — kept for the user to review. */
      skippedRejections?: SyncRejection[];
    },
    inFlightIds?: ReadonlySet<string>
  ): Promise<{
    snapshot: FinanceSnapshot;
    appliedCount: number;
    skippedCount: number;
    remainingOutboxCount: number;
    rejections: SyncRejection[] | null;
  }> {
    const db = this.getDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_KV, STORE_OUTBOX], 'readwrite');
      const kv = tx.objectStore(STORE_KV);
      const outboxStore = tx.objectStore(STORE_OUTBOX);

      const snapReq = kv.get('snapshot');
      const frozenReq = kv.get('frozen_outbox');
      const outboxReq = outboxStore.getAll();
      const rejectionsReq = kv.get('rejections');

      let snapLoaded = false;
      let frozenLoaded = false;
      let outboxLoaded = false;
      let rejectionsLoaded = false;
      let existingRejections: SyncRejection[] = [];
      let resultRejections: SyncRejection[] | null = null;
      let rawSnap: FinanceSnapshot | undefined;
      let freshFrozen: SyncMutation[] = [];
      let existingList: Array<SyncMutation & { _seq?: number }> = [];

      let resultSnapshot: FinanceSnapshot = createEmptySnapshot();
      let appliedCount = 0;
      let skippedCount = 0;
      let remainingOutboxCount = 0;
      let failure: unknown = null;

      const tryFinalize = () => {
        if (!snapLoaded || !frozenLoaded || !outboxLoaded || !rejectionsLoaded) return;
        const freshSnapshot = rawSnap
          ? {
              ...createEmptySnapshot(),
              ...rawSnap,
              settings: { ...createEmptySnapshot().settings, ...(rawSnap.settings || {}) },
              rentUtilityRents: {
                ...createEmptySnapshot().rentUtilityRents,
                ...(rawSnap.rentUtilityRents || {}),
              },
            }
          : createEmptySnapshot();

        existingList.sort(
          (a, b) =>
            a.clientTimestamp.localeCompare(b.clientTimestamp) || (a._seq ?? 0) - (b._seq ?? 0)
        );
        const cleanOutbox: SyncMutation[] = existingList.map((item) => {
          const { _seq: _ignored, ...rest } = item;
          return rest;
        });

        if (freshFrozen.length === 0) {
          resultSnapshot = freshSnapshot;
          remainingOutboxCount = cleanOutbox.length;
          // v1.8.15: the engine adopts this snapshot, so it must also adopt its revision (no spurious reload)
          this.adoptSnapshotRev(kv);
          return;
        }

        let transformed: ReturnType<typeof transform>;
        try {
          transformed = transform(freshSnapshot, freshFrozen, cleanOutbox);
        } catch (err) {
          // R-1: An exception inside an IndexedDB callback would abort the transaction without settling
          // this promise, deadlocking the engine's serialized lock. Abort explicitly and reject.
          failure = err;
          try {
            tx.abort();
          } catch {
            /* already aborted */
          }
          return;
        }
        resultSnapshot = transformed.nextSnapshot;
        appliedCount = transformed.appliedCount;
        skippedCount = transformed.skippedCount;

        kv.put(transformed.nextSnapshot, 'snapshot');
        this.bumpSnapshotRev(kv);
        kv.put([], 'frozen_outbox');
        if (transformed.skippedRejections && transformed.skippedRejections.length > 0) {
          const byId = new Map(existingRejections.map((r) => [r.mutationId, r]));
          for (const r of transformed.skippedRejections) byId.set(r.mutationId, r);
          resultRejections = Array.from(byId.values());
          kv.put(resultRejections, 'rejections');
        }
        if (transformed.mutationsToEnqueue.length > 0) {
          this.applyMutationsToOutboxStore(
            outboxStore,
            existingList,
            transformed.mutationsToEnqueue,
            inFlightIds
          );
        }
        const countReq = outboxStore.count();
        countReq.onsuccess = () => {
          remainingOutboxCount = Number(countReq.result || 0);
        };
      };

      snapReq.onsuccess = () => {
        rawSnap = snapReq.result as FinanceSnapshot | undefined;
        snapLoaded = true;
        tryFinalize();
      };
      frozenReq.onsuccess = () => {
        freshFrozen = Array.isArray(frozenReq.result) ? (frozenReq.result as SyncMutation[]) : [];
        frozenLoaded = true;
        tryFinalize();
      };
      outboxReq.onsuccess = () => {
        existingList = (outboxReq.result as Array<SyncMutation & { _seq?: number }>) || [];
        outboxLoaded = true;
        tryFinalize();
      };
      rejectionsReq.onsuccess = () => {
        existingRejections = Array.isArray(rejectionsReq.result) ? (rejectionsReq.result as SyncRejection[]) : [];
        rejectionsLoaded = true;
        tryFinalize();
      };

      tx.oncomplete = () =>
        resolve({
          snapshot: resultSnapshot,
          appliedCount,
          skippedCount,
          remainingOutboxCount,
          rejections: resultRejections,
        });
      tx.onerror = () => reject(failure ?? tx.error);
      tx.onabort = () => reject(failure ?? tx.error ?? new Error('IndexedDB transaction aborted'));
    });
  }

  async acknowledgeOutboxAndSave(
    ackedIds: string[],
    snapshot: FinanceSnapshot,
    meta: LocalMeta,
    conflicts?: SyncConflict[],
    rejections?: SyncRejection[],
    rebasedMutations?: Array<{ oldMutationId: string; replacement: SyncMutation }>,
    frozenOutbox?: SyncMutation[]
  ): Promise<void> {
    const db = this.getDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_KV, STORE_OUTBOX], 'readwrite');
      const outboxStore = tx.objectStore(STORE_OUTBOX);
      for (const id of ackedIds) {
        outboxStore.delete(id);
      }
      if (rebasedMutations && rebasedMutations.length > 0) {
        for (const item of rebasedMutations) {
          // V2: Keep the original queue position (_seq) so a rebased mutation never moves behind mutations
          // that were queued after it (e.g. "move records out of ledger" must stay before "delete ledger").
          // P2-C5: If the old mutation is gone (coalesced/removed by another tab meanwhile), do not resurrect it.
          const getReq = outboxStore.get(item.oldMutationId);
          getReq.onsuccess = () => {
            const old = getReq.result as (SyncMutation & { _seq?: number }) | undefined;
            if (!old) return;
            outboxStore.delete(item.oldMutationId);
            let seq = old._seq;
            if (seq === undefined) {
              this.outboxSeq += 1;
              seq = this.outboxSeq;
            }
            outboxStore.put({ ...item.replacement, _seq: seq });
          };
        }
      }
      const kv = tx.objectStore(STORE_KV);
      kv.put(snapshot, 'snapshot');
      if (frozenOutbox !== undefined) kv.put(frozenOutbox, 'frozen_outbox');
      this.bumpSnapshotRev(kv);
      this.putMetaKeepingAuth(kv, meta);
      if (conflicts !== undefined) {
        kv.put(conflicts, 'conflicts');
      }
      if (rejections !== undefined) {
        kv.put(rejections, 'rejections');
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
  }

  async getKv<T = unknown>(key: string): Promise<T | null> {
    const db = this.getDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_KV, 'readonly');
      const req = tx.objectStore(STORE_KV).get(key);
      req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
  }

  async setKv(key: string, value: unknown): Promise<void> {
    const db = this.getDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_KV, 'readwrite');
      tx.objectStore(STORE_KV).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
  }

  /**
   * Atomically reads, transforms, and conditionally writes a key in STORE_KV within a single
   * readwrite IndexedDB transaction so concurrent tabs cannot clobber each other's updates.
   */
  async updateKv<T = unknown>(
    key: string,
    updater: (current: T | null) => { write: boolean; value: T }
  ): Promise<T> {
    const db = this.getDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_KV, 'readwrite');
      const store = tx.objectStore(STORE_KV);
      let finalValue!: T;
      const req = store.get(key);
      req.onsuccess = () => {
        const current = (req.result as T | undefined) ?? null;
        try {
          const decision = updater(current);
          finalValue = decision.value;
          if (decision.write) {
            store.put(decision.value, key);
          }
        } catch (err) {
          reject(err);
          tx.abort();
        }
      };
      req.onerror = () => reject(req.error);
      tx.oncomplete = () => resolve(finalValue);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
  }

  async deleteKv(key: string): Promise<void> {
    const db = this.getDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_KV, 'readwrite');
      tx.objectStore(STORE_KV).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
  }

  async clearAll(): Promise<void> {
    const db = this.getDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([STORE_KV, STORE_OUTBOX], 'readwrite');
      tx.objectStore(STORE_KV).clear();
      tx.objectStore(STORE_OUTBOX).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
  }
}
