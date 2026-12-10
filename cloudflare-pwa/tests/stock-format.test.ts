import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  fmtCurrencyAmount,
  fmtPrice,
  fmtQuoteTimestamp,
  fmtShares,
  fmtSignedCurrency,
  fmtSignedPct,
} from '../web/src/ui/stocks/format';

// Pkg K1（SDD_stocks_tab_split.md §3.3）：鎖定持股頁格式化函式目前的輸出，作為之後統一貨幣格式（§6 第 1 項）的比對基準

describe('fmtPrice', () => {
  it('formats TWD without a prefix and USD with US$', () => {
    expect(fmtPrice(1234.5, false)).toBe('1,234.50');
    expect(fmtPrice(1234.5, false, 'USD')).toBe('US$1,234.50');
    expect(fmtPrice(-3.456, false)).toBe('-3.46');
    expect(fmtPrice(0, false)).toBe('0.00');
    expect(fmtPrice(1234.5, true, 'USD')).toBe('•••');
  });
});

describe('fmtCurrencyAmount', () => {
  it('formats TWD and USD', () => {
    expect(fmtCurrencyAmount(1234.6, 'TWD', false)).toBe('NT$ 1,235');
    expect(fmtCurrencyAmount(-1234.4, 'TWD', false)).toBe('-NT$ 1,234');
    expect(fmtCurrencyAmount(0, 'TWD', false)).toBe('NT$ 0');
    expect(fmtCurrencyAmount(1234.567, 'USD', false)).toBe('US$1,234.57');
    expect(fmtCurrencyAmount(-1234.567, 'USD', false)).toBe('-US$1,234.57');
    expect(fmtCurrencyAmount(-0.004, 'USD', false)).toBe('US$0.00');
  });

  it('masks per currency', () => {
    expect(fmtCurrencyAmount(1234, 'TWD', true)).toBe('NT$ •••••');
    expect(fmtCurrencyAmount(1234, 'USD', true)).toBe('US$•••••');
  });

  it('shows any other currency as NT$ (known limitation, §0.2)', () => {
    expect(fmtCurrencyAmount(1234, 'JPY', false)).toBe('NT$ 1,234');
  });
});

describe('fmtSignedCurrency', () => {
  it('adds a + for gains and keeps the - for losses', () => {
    expect(fmtSignedCurrency(1234, 'TWD', false)).toBe('+NT$ 1,234');
    expect(fmtSignedCurrency(-1234, 'TWD', false)).toBe('-NT$ 1,234');
    expect(fmtSignedCurrency(1.5, 'USD', false)).toBe('+US$1.50');
    expect(fmtSignedCurrency(-1.5, 'USD', false)).toBe('-US$1.50');
  });

  it('shows 0 without a sign once rounded', () => {
    expect(fmtSignedCurrency(0, 'TWD', false)).toBe('NT$ 0');
    expect(fmtSignedCurrency(0.4, 'TWD', false)).toBe('NT$ 0');
    expect(fmtSignedCurrency(-0.004, 'USD', false)).toBe('US$0.00');
  });

  it('masks', () => {
    expect(fmtSignedCurrency(1234, 'TWD', true)).toBe('•••••');
  });
});

describe('fmtSignedPct', () => {
  it('signs the percentage and never shows -0', () => {
    expect(fmtSignedPct(12.345, false)).toBe('+12.3%');
    expect(fmtSignedPct(-12.345, false, 2)).toBe('-12.35%');
    expect(fmtSignedPct(-0.01, false)).toBe('0.0%');
    expect(fmtSignedPct(0, false)).toBe('0.0%');
    expect(fmtSignedPct(12.3, true)).toBe('••%');
  });
});

describe('fmtShares', () => {
  it('keeps up to 4 decimals', () => {
    expect(fmtShares(1000)).toBe('1,000');
    expect(fmtShares(1234.56789)).toBe('1,234.5679');
    expect(fmtShares(-50)).toBe('-50');
    expect(fmtShares(0)).toBe('0');
  });
});

describe('fmtQuoteTimestamp', () => {
  afterEach(() => vi.useRealTimers());

  it('describes how long ago the quote was updated', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 10, 15, 30, 0));
    const at = (...args: [number, number, number, number, number, number?]) => new Date(...args).toISOString();
    expect(fmtQuoteTimestamp(at(2026, 11, 10, 15, 29, 40))).toBe('剛剛 (15:29)');
    expect(fmtQuoteTimestamp(at(2026, 11, 10, 15, 20, 0))).toBe('10 分鐘前 (15:20)');
    expect(fmtQuoteTimestamp(at(2026, 11, 10, 9, 5, 0))).toBe('今日 09:05');
    expect(fmtQuoteTimestamp(at(2026, 10, 3, 8, 7, 0))).toBe('11/03 08:07');
  });

  it('falls back to 尚未更新', () => {
    expect(fmtQuoteTimestamp(null)).toBe('尚未更新');
    expect(fmtQuoteTimestamp(undefined)).toBe('尚未更新');
    expect(fmtQuoteTimestamp('not a date')).toBe('尚未更新');
  });
});
