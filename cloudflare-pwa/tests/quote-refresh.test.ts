/**
 * v2.3.0：打開持股頁時，報價太舊就自動更新一次。
 */
import { describe, expect, it } from 'vitest';
import {
  AUTO_REFRESH_STORAGE_KEY,
  isTaiwanTradingTime,
  readLastAutoRefresh,
  shouldAutoRefreshQuotes,
  writeLastAutoRefresh,
} from '../web/src/ui/quoteRefresh';

// 2026-12-01 is a Tuesday; Taipei = UTC+8
const TUE_10AM_TPE = Date.parse('2026-12-01T02:00:00Z');
const TUE_8PM_TPE = Date.parse('2026-12-01T12:00:00Z');
const SAT_10AM_TPE = Date.parse('2026-12-05T02:00:00Z');
const min = (n: number) => n * 60 * 1000;
const iso = (ms: number) => new Date(ms).toISOString();

const base = { lastAttemptMs: null, hasPositions: true, online: true };

describe('台股交易時段', () => {
  it('週一至週五 09:00–13:40（台北時間）', () => {
    expect(isTaiwanTradingTime(TUE_10AM_TPE)).toBe(true);
    expect(isTaiwanTradingTime(Date.parse('2026-12-01T05:40:00Z'))).toBe(true); // 13:40
    expect(isTaiwanTradingTime(Date.parse('2026-12-01T05:41:00Z'))).toBe(false);
    expect(isTaiwanTradingTime(Date.parse('2026-12-01T00:59:00Z'))).toBe(false); // 08:59
    expect(isTaiwanTradingTime(TUE_8PM_TPE)).toBe(false);
    expect(isTaiwanTradingTime(SAT_10AM_TPE)).toBe(false);
  });
});

describe('是否自動更新報價', () => {
  it('盤中：超過 15 分鐘才更新', () => {
    expect(shouldAutoRefreshQuotes({ ...base, nowMs: TUE_10AM_TPE, latestQuoteIso: iso(TUE_10AM_TPE - min(10)) })).toBe(false);
    expect(shouldAutoRefreshQuotes({ ...base, nowMs: TUE_10AM_TPE, latestQuoteIso: iso(TUE_10AM_TPE - min(16)) })).toBe(true);
  });

  it('盤後與週末：超過 6 小時才更新', () => {
    expect(shouldAutoRefreshQuotes({ ...base, nowMs: TUE_8PM_TPE, latestQuoteIso: iso(TUE_8PM_TPE - min(5 * 60)) })).toBe(false);
    expect(shouldAutoRefreshQuotes({ ...base, nowMs: TUE_8PM_TPE, latestQuoteIso: iso(TUE_8PM_TPE - min(7 * 60)) })).toBe(true);
    expect(shouldAutoRefreshQuotes({ ...base, nowMs: SAT_10AM_TPE, latestQuoteIso: iso(SAT_10AM_TPE - min(60)) })).toBe(false);
  });

  it('從未更新過：更新', () => {
    expect(shouldAutoRefreshQuotes({ ...base, nowMs: TUE_8PM_TPE, latestQuoteIso: null })).toBe(true);
  });

  it('10 分鐘內嘗試過、離線或沒有持股：不更新', () => {
    const stale = { ...base, nowMs: TUE_10AM_TPE, latestQuoteIso: null };
    expect(shouldAutoRefreshQuotes({ ...stale, lastAttemptMs: TUE_10AM_TPE - min(5) })).toBe(false);
    expect(shouldAutoRefreshQuotes({ ...stale, lastAttemptMs: TUE_10AM_TPE - min(11) })).toBe(true);
    expect(shouldAutoRefreshQuotes({ ...stale, online: false })).toBe(false);
    expect(shouldAutoRefreshQuotes({ ...stale, hasPositions: false })).toBe(false);
  });

  it('上次嘗試時間的讀寫；storage 無法使用時不拋錯', () => {
    const data = new Map<string, string>();
    const st = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
    expect(readLastAutoRefresh(st)).toBeNull();
    writeLastAutoRefresh(st, 123456);
    expect(data.get(AUTO_REFRESH_STORAGE_KEY)).toBe('123456');
    expect(readLastAutoRefresh(st)).toBe(123456);
    const broken = { getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('x'); } };
    expect(readLastAutoRefresh(broken)).toBeNull();
    expect(() => writeLastAutoRefresh(broken, 1)).not.toThrow();
  });
});
