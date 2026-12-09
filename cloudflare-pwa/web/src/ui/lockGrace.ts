/**
 * v2.56.1: 自動鎖定的寬限時間。
 *
 * - 切到背景後回來：有設定「閒置自動鎖定」分鐘數時，依該分鐘數判斷（由 checkIdle 以最後操作時間計算）；
 *   設為「關閉」時，仍保留背景超過 30 秒即鎖定。
 * - App 被關閉或被系統從記憶體清除後重新開啟（冷啟動）：只要距離最後一次「已解鎖狀態下的操作」
 *   仍在上述寬限時間內，就不重新要求解鎖。
 *
 * 只記錄「已解鎖且未開啟登入畫面」時的操作時間；開啟鎖定畫面或登入畫面時一律清除，
 * 避免透過「改用主密碼」等流程關閉鎖定畫面後重開 App 而略過解鎖。
 */

export const BACKGROUND_LOCK_GRACE_MS = 30_000;
export const UNLOCKED_ACTIVITY_KEY = 'finance_unlocked_activity';
/** 操作時間寫入節流，避免每次點擊都寫 localStorage */
export const UNLOCKED_ACTIVITY_WRITE_THROTTLE_MS = 5_000;

type KvStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function defaultStorage(): KvStorage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

/** 閒置設定為 0（關閉）時採 30 秒，其餘依設定分鐘數 */
export function lockGraceMs(idleMinutes: number): number {
  return Number.isFinite(idleMinutes) && idleMinutes > 0 ? idleMinutes * 60_000 : BACKGROUND_LOCK_GRACE_MS;
}

export interface UnlockedActivityRecord {
  userId: string;
  at: number;
}

export function readUnlockedActivity(storage: KvStorage | null = defaultStorage()): UnlockedActivityRecord | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(UNLOCKED_ACTIVITY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<UnlockedActivityRecord> | null;
    if (!parsed || typeof parsed.userId !== 'string' || !parsed.userId) return null;
    const at = Number(parsed.at);
    if (!Number.isFinite(at) || at <= 0) return null;
    return { userId: parsed.userId, at };
  } catch {
    return null;
  }
}

export function writeUnlockedActivity(
  userId: string | null | undefined,
  at: number,
  storage: KvStorage | null = defaultStorage()
): void {
  if (!storage || !userId || !Number.isFinite(at) || at <= 0) return;
  try {
    storage.setItem(UNLOCKED_ACTIVITY_KEY, JSON.stringify({ userId, at }));
  } catch {
    /* ignore storage restrictions */
  }
}

export function clearUnlockedActivity(storage: KvStorage | null = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.removeItem(UNLOCKED_ACTIVITY_KEY);
  } catch {
    /* ignore storage restrictions */
  }
}

/**
 * 冷啟動時是否可略過鎖定畫面：同一帳號、時間未倒退，且距離最後操作仍在寬限時間內。
 */
export function canSkipColdStartLock(
  record: UnlockedActivityRecord | null,
  userId: string | null | undefined,
  idleMinutes: number,
  now: number
): boolean {
  if (!record || !userId || record.userId !== userId) return false;
  const away = now - record.at;
  return away >= 0 && away < lockGraceMs(idleMinutes);
}
