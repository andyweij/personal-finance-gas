/**
 * v2.36.0 (Pkg C)：金額欄位幣別換算的純函式。
 */
import { describe, expect, it } from 'vitest';
import {
  applyFxConversionNote,
  convertCurrencyAmount,
  crossRate,
  formatFxConversionNote,
  formatFxRateNumber,
} from '../shared/currency';

// TWD per unit
const fx = { fxRates: { USD: 32, JPY: 0.215, EUR: 35 } };

describe('crossRate', () => {
  it('returns 1 for the same currency', () => {
    expect(crossRate('JPY', 'jpy', fx)).toBe(1);
  });

  it('crosses through TWD', () => {
    expect(crossRate('TWD', 'JPY', fx)).toBeCloseTo(1 / 0.215, 10);
    expect(crossRate('USD', 'TWD', fx)).toBe(32);
    expect(crossRate('USD', 'JPY', fx)).toBeCloseTo(32 / 0.215, 10);
  });
});

describe('convertCurrencyAmount', () => {
  it('returns the amount unchanged for the same currency', () => {
    expect(convertCurrencyAmount(123.456, 'USD', 'USD', fx)).toBe(123.456);
  });

  it('rounds JPY to whole yen', () => {
    const jpy = convertCurrencyAmount(10000, 'TWD', 'JPY', fx);
    expect(Number.isInteger(jpy)).toBe(true);
    expect(jpy).toBe(46512);
  });

  it('rounds USD to cents', () => {
    expect(convertCurrencyAmount(1000, 'TWD', 'USD', fx)).toBe(31.25);
    expect(convertCurrencyAmount(100, 'TWD', 'USD', fx)).toBe(3.13);
  });

  it('uses the actual deal rate when given', () => {
    expect(convertCurrencyAmount(10000, 'TWD', 'JPY', fx, 4.65)).toBe(46500);
  });

  it('rejects invalid amounts and rates', () => {
    expect(() => convertCurrencyAmount(Number.NaN, 'TWD', 'JPY', fx)).toThrow();
    expect(() => convertCurrencyAmount(100, 'TWD', 'JPY', fx, 0)).toThrow();
    expect(() => convertCurrencyAmount(100, 'TWD', 'JPY', fx, -1)).toThrow();
    expect(() => convertCurrencyAmount(100, 'TWD', 'JPY', fx, Number.POSITIVE_INFINITY)).toThrow();
  });
});

describe('formatFxRateNumber', () => {
  it('keeps more digits for small rates', () => {
    expect(formatFxRateNumber(4.651162)).toBe('4.6512');
    expect(formatFxRateNumber(0.0067187)).toBe('0.006719');
    expect(formatFxRateNumber(148.83721)).toBe('148.84');
    expect(formatFxRateNumber(Number.NaN)).toBe('—');
  });
});

describe('formatFxConversionNote', () => {
  it('formats amounts and the rate', () => {
    const line = formatFxConversionNote({
      fromAmount: 10000, fromCurrency: 'TWD', toAmount: 46500, toCurrency: 'JPY', rate: 4.65,
    });
    expect(line).toMatch(/^換算：/);
    expect(line).toContain('10,000');
    expect(line).toContain('46,500');
    expect(line).toContain('（1 TWD = 4.65 JPY）');
    expect(line).not.toContain('NT$ ');
  });

  it('marks a manual deal rate', () => {
    const line = formatFxConversionNote({
      fromAmount: 100, fromCurrency: 'USD', toAmount: 3200, toCurrency: 'TWD', rate: 32, manual: true,
    });
    expect(line).toContain('（實際成交 1 USD = 32 TWD）');
  });
});

describe('applyFxConversionNote', () => {
  const line1 = '換算：NT$10,000 → ¥46,512（1 TWD = 4.6512 JPY）';
  const line2 = '換算：NT$20,000 → ¥93,023（1 TWD = 4.6512 JPY）';

  it('appends to an empty note', () => {
    expect(applyFxConversionNote('', line1, 200)).toBe(line1);
  });

  it('appends after existing text with the separator', () => {
    expect(applyFxConversionNote('日本旅費', line1, 200, null, '｜')).toBe(`日本旅費｜${line1}`);
    expect(applyFxConversionNote('日本旅費\n', line1, 200)).toBe(`日本旅費\n${line1}`);
  });

  it('replaces the line added earlier in the same edit', () => {
    const first = applyFxConversionNote('日本旅費', line1, 200, null, '｜')!;
    expect(applyFxConversionNote(first, line2, 200, line1, '｜')).toBe(`日本旅費｜${line2}`);
  });

  it('keeps user text even when it matches no previous line', () => {
    expect(applyFxConversionNote('A｜B', line2, 200, line1, '｜')).toBe(`A｜B｜${line2}`);
  });

  it('returns null when the note would be too long', () => {
    expect(applyFxConversionNote('x'.repeat(190), line1, 200, null, '｜')).toBeNull();
  });
});
