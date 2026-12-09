/**
 * v2.56.0 (Pkg E §4.1): 年度台灣綜合所得稅與二代健保補充保費稅制設定檔。
 *
 * 所有稅率、課稅級距、累進差額、可抵減上限與健保門檻皆集中在 TAX_YEAR_RULES，
 * 程式邏輯不寫死任何稅制數字，方便每年依財政部與健保署公告更新與單元測試驗算。
 */

export interface TaxBracket {
  /** 本級距綜合所得淨額上限（TWD）；最高級距為 null */
  upTo: number | null;
  /** 邊際稅率（例如 0.05 = 5%） */
  rate: number;
  /** 累進差額（TWD） */
  progressiveDiff: number;
}

export interface TaxYearRules {
  /** 所得年度（西元），例如 2026 = 民國 115 年度，於 2027 年 5 月申報 */
  incomeYear: number;
  /** 財政部／健保署公告出處（網址或公告文號），每年更新時必填 */
  source: string;
  /** 最後核對日期 YYYY-MM-DD */
  verifiedAt: string;
  /** 綜合所得稅課稅級距與累進差額 */
  brackets: TaxBracket[];
  /** 合併計稅：股利可抵減稅額比率 */
  dividendCreditRate: number;
  /** 合併計稅：每一申報戶可抵減上限（TWD） */
  dividendCreditCap: number;
  /** 分開計稅單一稅率 */
  separateDividendRate: number;
  /** 二代健保補充保費費率 */
  nhiSupplementRate: number;
  /** 二代健保補充保費：單次給付達此金額才扣取（TWD） */
  nhiSingleThreshold: number;
  /** 二代健保補充保費：單次給付計費上限（TWD） */
  nhiSingleCap: number;
  /** 最低稅負制：每一申報戶全年海外所得須計入基本所得額的門檻（TWD，僅提示用） */
  amtOverseasThreshold: number;
}

const BRACKETS_113_114: TaxBracket[] = [
  { upTo: 590_000, rate: 0.05, progressiveDiff: 0 },
  { upTo: 1_330_000, rate: 0.12, progressiveDiff: 41_300 },
  { upTo: 2_660_000, rate: 0.20, progressiveDiff: 147_700 },
  { upTo: 4_980_000, rate: 0.30, progressiveDiff: 413_700 },
  { upTo: null, rate: 0.40, progressiveDiff: 911_700 },
];

const BRACKETS_115_116: TaxBracket[] = [
  { upTo: 610_000, rate: 0.05, progressiveDiff: 0 },
  { upTo: 1_380_000, rate: 0.12, progressiveDiff: 42_700 },
  { upTo: 2_770_000, rate: 0.20, progressiveDiff: 153_100 },
  { upTo: 5_190_000, rate: 0.30, progressiveDiff: 430_100 },
  { upTo: null, rate: 0.40, progressiveDiff: 949_100 },
];

export const TAX_YEAR_RULES: Record<number, TaxYearRules> = {
  2024: {
    incomeYear: 2024,
    source:
      '財政部臺北國稅局 113–114 年度綜所稅速算公式（https://www.ntbt.gov.tw/multiplehtml/1b82b380e1a34de9afd204d39b007db2）；所得稅法第 15 條；健保署補充保險費率公告（2.11%）；所得基本稅額條例第 12 條',
    verifiedAt: '2026-12-09',
    brackets: BRACKETS_113_114,
    dividendCreditRate: 0.085,
    dividendCreditCap: 80_000,
    separateDividendRate: 0.28,
    nhiSupplementRate: 0.0211,
    nhiSingleThreshold: 20_000,
    nhiSingleCap: 10_000_000,
    amtOverseasThreshold: 1_000_000,
  },
  2025: {
    incomeYear: 2025,
    source:
      '財政部 2024-11-28 公告 114 年度綜合所得稅免予調整（CPI 上漲 2.29% 未達 3%，沿用 113 年度 59 萬起級距，https://www.mof.gov.tw/singlehtml/384fb3077bb349ea973e7fc6f13b6974?cntId=e6bfc90ed42e42ccbcd83be96e331afc）及財政部稅務入口網 114 年度累進稅率速算公式（https://www.etax.nat.gov.tw/etwmain/alien-tax-service/alien-individual-income-tax/Zv7zzqa）；所得稅法第 15 條；健保署補充保險費率公告（2.11%）；所得基本稅額條例第 12 條',
    verifiedAt: '2026-12-09',
    brackets: BRACKETS_113_114,
    dividendCreditRate: 0.085,
    dividendCreditCap: 80_000,
    separateDividendRate: 0.28,
    nhiSupplementRate: 0.0211,
    nhiSingleThreshold: 20_000,
    nhiSingleCap: 10_000_000,
    amtOverseasThreshold: 1_000_000,
  },
  2026: {
    incomeYear: 2026,
    source:
      '財政部 2025-11-27 台財稅字第11404664070號公告 115 年度綜合所得稅課稅級距（https://www.mof.gov.tw/singlehtml/384fb3077bb349ea973e7fc6f13b6974?cntId=34b463dc8f1b49f29d440d92a6fd5139）；所得稅法第 15 條；健保署補充保險費率公告（2.11%）；所得基本稅額條例第 12 條',
    verifiedAt: '2026-12-09',
    brackets: BRACKETS_115_116,
    dividendCreditRate: 0.085,
    dividendCreditCap: 80_000,
    separateDividendRate: 0.28,
    nhiSupplementRate: 0.0211,
    nhiSingleThreshold: 20_000,
    nhiSingleCap: 10_000_000,
    amtOverseasThreshold: 1_000_000,
  },
  2027: {
    incomeYear: 2027,
    source:
      '財政部 2026-12-01 公告 116 年度綜合所得稅課稅級距沿用 115 年度（https://www.mof.gov.tw/singlehtml/384fb3077bb349ea973e7fc6f13b6974?cntId=96d53b8c8d8b4d16954e5d2ffb460107）；所得稅法第 15 條；健保署補充保險費率公告（2.11%）；所得基本稅額條例第 12 條',
    verifiedAt: '2026-12-09',
    brackets: BRACKETS_115_116,
    dividendCreditRate: 0.085,
    dividendCreditCap: 80_000,
    separateDividendRate: 0.28,
    nhiSupplementRate: 0.0211,
    nhiSingleThreshold: 20_000,
    nhiSingleCap: 10_000_000,
    amtOverseasThreshold: 1_000_000,
  },
};

export function toRocYear(adYear: number): number {
  return adYear - 1911;
}

export function listConfiguredTaxYears(): number[] {
  return Object.keys(TAX_YEAR_RULES)
    .map(Number)
    .filter((y) => Number.isInteger(y))
    .sort((a, b) => a - b);
}

/**
 * 取得指定所得年度的稅制規則；若尚無該年度設定，則退回最近一個已核對的年度
 * （優先取不晚於該年度的最新年度；若更早於所有已核對年度則取最早年度），並標示 isFallback = true。
 */
export function resolveTaxYearRules(incomeYear: number): { rules: TaxYearRules; isFallback: boolean } {
  const exact = TAX_YEAR_RULES[incomeYear];
  if (exact) {
    return { rules: exact, isFallback: false };
  }
  const years = listConfiguredTaxYears();
  if (years.length === 0) {
    throw new Error('TAX_YEAR_RULES 不可為空');
  }
  let chosen = years[0];
  for (const y of years) {
    if (y <= incomeYear) {
      chosen = y;
    } else {
      break;
    }
  }
  return { rules: TAX_YEAR_RULES[chosen], isFallback: true };
}

export interface ProgressiveTaxResult {
  taxTwd: number;
  marginalRate: number;
  bracketIndex: number;
  progressiveDiff: number;
}

/**
 * 依課稅級距與累進差額計算應納綜合所得稅（元，四捨五入至整數元，不低於 0）。
 */
export function computeProgressiveTax(netIncomeTwd: number, rules: TaxYearRules): ProgressiveTaxResult {
  const income = Number.isFinite(netIncomeTwd) && netIncomeTwd > 0 ? netIncomeTwd : 0;
  if (income <= 0) {
    const first = rules.brackets[0];
    return {
      taxTwd: 0,
      marginalRate: first ? first.rate : 0,
      bracketIndex: 0,
      progressiveDiff: first ? first.progressiveDiff : 0,
    };
  }
  for (let i = 0; i < rules.brackets.length; i++) {
    const b = rules.brackets[i];
    if (b.upTo === null || income <= b.upTo) {
      const tax = Math.max(0, Math.round(income * b.rate - b.progressiveDiff));
      return {
        taxTwd: tax,
        marginalRate: b.rate,
        bracketIndex: i,
        progressiveDiff: b.progressiveDiff,
      };
    }
  }
  const last = rules.brackets[rules.brackets.length - 1];
  return {
    taxTwd: Math.max(0, Math.round(income * last.rate - last.progressiveDiff)),
    marginalRate: last.rate,
    bracketIndex: rules.brackets.length - 1,
    progressiveDiff: last.progressiveDiff,
  };
}
