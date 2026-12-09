import { describe, expect, it } from 'vitest';
import {
  BACKGROUND_LOCK_GRACE_MS,
  canSkipColdStartLock,
  clearUnlockedActivity,
  lockGraceMs,
  readUnlockedActivity,
  UNLOCKED_ACTIVITY_KEY,
  writeUnlockedActivity,
} from '../web/src/ui/lockGrace';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    map,
  };
}

describe('v2.56.1 自動鎖定寬限時間', () => {
  it('寬限時間依閒置設定；設為關閉時維持 30 秒', () => {
    expect(lockGraceMs(5)).toBe(5 * 60_000);
    expect(lockGraceMs(60)).toBe(60 * 60_000);
    expect(lockGraceMs(0)).toBe(BACKGROUND_LOCK_GRACE_MS);
    expect(lockGraceMs(Number.NaN)).toBe(BACKGROUND_LOCK_GRACE_MS);
  });

  it('冷啟動：同帳號且在閒置分鐘數內不重新上鎖，超過即上鎖', () => {
    const now = 1_000_000_000;
    const rec = { userId: 'u1', at: now - 4 * 60_000 };
    expect(canSkipColdStartLock(rec, 'u1', 5, now)).toBe(true);
    expect(canSkipColdStartLock({ ...rec, at: now - 5 * 60_000 }, 'u1', 5, now)).toBe(false);
    expect(canSkipColdStartLock(rec, 'u1', 0, now)).toBe(false);
    expect(canSkipColdStartLock({ ...rec, at: now - 10_000 }, 'u1', 0, now)).toBe(true);
  });

  it('冷啟動：帳號不同、沒有紀錄或時間倒退時一律上鎖', () => {
    const now = 1_000_000_000;
    expect(canSkipColdStartLock({ userId: 'u1', at: now - 1000 }, 'u2', 5, now)).toBe(false);
    expect(canSkipColdStartLock({ userId: 'u1', at: now - 1000 }, undefined, 5, now)).toBe(false);
    expect(canSkipColdStartLock(null, 'u1', 5, now)).toBe(false);
    expect(canSkipColdStartLock({ userId: 'u1', at: now + 60_000 }, 'u1', 5, now)).toBe(false);
  });

  it('紀錄可寫入、讀回與清除；損毀資料視為沒有紀錄', () => {
    const s = memoryStorage();
    writeUnlockedActivity('u1', 123, s);
    expect(readUnlockedActivity(s)).toEqual({ userId: 'u1', at: 123 });
    clearUnlockedActivity(s);
    expect(readUnlockedActivity(s)).toBeNull();

    writeUnlockedActivity(null, 123, s);
    expect(readUnlockedActivity(s)).toBeNull();

    s.setItem(UNLOCKED_ACTIVITY_KEY, '{bad json');
    expect(readUnlockedActivity(s)).toBeNull();
    s.setItem(UNLOCKED_ACTIVITY_KEY, JSON.stringify({ userId: 'u1', at: 'x' }));
    expect(readUnlockedActivity(s)).toBeNull();
  });
});
