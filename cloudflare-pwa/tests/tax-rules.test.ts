/**
 * v2.56.0 (Pkg E §4.1): 年度稅制設定檔單元測試。
 *
 * 驗證每個年度：
 * 1. 級距上限嚴格遞增，最高級距為 null
 * 2. 稅率嚴格遞增且介於 (0, 1)
 * 3. 累進差額與級距、稅率數學公式完全一致（避免手誤）
 * 4. source 與 verifiedAt 不可為空且格式合法
 * 5. resolveTaxYearRules 精準命中與退回最近已核對年度
 * 6. computeProgressiveTax 邊界驗算
 */
import { describe, expect, it } from 'vitest';
import {
  computeProgressiveTax,
  listConfiguredTaxYears,
  resolveTaxYearRules,
  TAX_YEAR_RULES,
  toRocYear,
} from '../shared/taxRules';

describe('TAX_YEAR_RULES 完整性與數學一致驗算（Pkg E §4.1）', () => {
  const years = listConfiguredTaxYears();

  it('至少收錄 2024–2027（民國 113–116 年度）稅制設定', () => {
    expect(years).toContain(2024);
    expect(years).toContain(2025);
    expect(years).toContain(2026);
    expect(years).toContain(2027);
  });

  it.each(years)('%d 年度（民國 %d 年度）：級距遞增、累進差額驗算無誤、出處與核對日必填', (year) => {
    const rule = TAX_YEAR_RULES[year];
    expect(rule).toBeDefined();
    expect(rule.incomeYear).toBe(year);
    expect(toRocYear(year)).toBe(year - 1911);

    // source & verifiedAt 不可為空
    expect(rule.source.trim().length).toBeGreaterThan(0);
    expect(rule.verifiedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    // 股利、二代健保、海外所得門檻合理性
    expect(rule.dividendCreditRate).toBeGreaterThan(0);
    expect(rule.dividendCreditRate).toBeLessThan(1);
    expect(rule.dividendCreditCap).toBeGreaterThan(0);
    expect(rule.separateDividendRate).toBeGreaterThan(0);
    expect(rule.separateDividendRate).toBeLessThan(1);
    expect(rule.nhiSupplementRate).toBeGreaterThan(0);
    expect(rule.nhiSupplementRate).toBeLessThan(1);
    expect(rule.nhiSingleThreshold).toBeGreaterThan(0);
    expect(rule.nhiSingleCap).toBeGreaterThan(rule.nhiSingleThreshold);
    expect(rule.amtOverseasThreshold).toBeGreaterThan(0);

    // 級距與累進差額數學驗算
    expect(rule.brackets.length).toBeGreaterThanOrEqual(2);
    let expectedDiff = 0;
    let prevUpTo = 0;
    let prevRate = 0;

    for (let i = 0; i < rule.brackets.length; i++) {
      const b = rule.brackets[i];
      const isLast = i === rule.brackets.length - 1;

      expect(b.rate).toBeGreaterThan(prevRate);
      expect(b.rate).toBeLessThan(1);

      if (i > 0) {
        expectedDiff = Math.round(expectedDiff + prevUpTo * (b.rate - prevRate));
      }
      expect(b.progressiveDiff).toBe(expectedDiff);

      if (isLast) {
        expect(b.upTo).toBeNull();
      } else {
        expect(b.upTo).not.toBeNull();
        expect(b.upTo!).toBeGreaterThan(prevUpTo);
        prevUpTo = b.upTo!;
      }
      prevRate = b.rate;
    }
  });

  it('resolveTaxYearRules：已收錄年度回傳精準規則，未收錄年度退回最近已核對年度並標示 isFallback', () => {
    const exact = resolveTaxYearRules(2026);
    expect(exact.isFallback).toBe(false);
    expect(exact.rules.incomeYear).toBe(2026);

    const futureFallback = resolveTaxYearRules(2030);
    expect(futureFallback.isFallback).toBe(true);
    expect(futureFallback.rules.incomeYear).toBe(Math.max(...years));

    const pastFallback = resolveTaxYearRules(2019);
    expect(pastFallback.isFallback).toBe(true);
    expect(pastFallback.rules.incomeYear).toBe(Math.min(...years));
  });

  it('computeProgressiveTax：114 年度（2025，CPI 未達 3% 沿用 59 萬起級距）各級距邊界手算驗證', () => {
    const r = TAX_YEAR_RULES[2025];
    // 590,000 × 5% = 29,500
    expect(computeProgressiveTax(590_000, r)).toMatchObject({ taxTwd: 29_500, marginalRate: 0.05 });
    // 600,000 × 12% - 41,300 = 30,700
    expect(computeProgressiveTax(600_000, r)).toMatchObject({ taxTwd: 30_700, marginalRate: 0.12 });
    // 1,330,000 × 12% - 41,300 = 118,300
    expect(computeProgressiveTax(1_330_000, r)).toMatchObject({ taxTwd: 118_300, marginalRate: 0.12 });
    // 2,660,000 × 20% - 147,700 = 384,300
    expect(computeProgressiveTax(2_660_000, r)).toMatchObject({ taxTwd: 384_300, marginalRate: 0.20 });
    // 4,980,000 × 30% - 413,700 = 1,080,300
    expect(computeProgressiveTax(4_980_000, r)).toMatchObject({ taxTwd: 1_080_300, marginalRate: 0.30 });
    // 6,000,000 × 40% - 911,700 = 1,488,300
    expect(computeProgressiveTax(6_000_000, r)).toMatchObject({ taxTwd: 1_488_300, marginalRate: 0.40 });
  });

  it('computeProgressiveTax：115 年度（2026）各級距邊界手算驗證', () => {
    const r = TAX_YEAR_RULES[2026];
    expect(computeProgressiveTax(0, r).taxTwd).toBe(0);
    expect(computeProgressiveTax(-1000, r).taxTwd).toBe(0);

    // 級距 1 上限 610,000 × 5% = 30,500
    expect(computeProgressiveTax(610_000, r)).toMatchObject({ taxTwd: 30_500, marginalRate: 0.05 });
    // 級距 2 起點 610,001 × 12% - 42,700 = 30,500.12 → 30,500；700,000 × 12% - 42,700 = 41,300
    expect(computeProgressiveTax(700_000, r)).toMatchObject({ taxTwd: 41_300, marginalRate: 0.12 });
    // 級距 2 上限 1,380,000 × 12% - 42,700 = 122,900
    expect(computeProgressiveTax(1_380_000, r)).toMatchObject({ taxTwd: 122_900, marginalRate: 0.12 });
    // 級距 3: 2,000,000 × 20% - 153,100 = 246,900
    expect(computeProgressiveTax(2_000_000, r)).toMatchObject({ taxTwd: 246_900, marginalRate: 0.20 });
    // 級距 4: 4,000,000 × 30% - 430,100 = 769,900
    expect(computeProgressiveTax(4_000_000, r)).toMatchObject({ taxTwd: 769_900, marginalRate: 0.30 });
    // 級距 5: 6,000,000 × 40% - 949,100 = 1,450,900
    expect(computeProgressiveTax(6_000_000, r)).toMatchObject({ taxTwd: 1_450_900, marginalRate: 0.40 });
  });
});
