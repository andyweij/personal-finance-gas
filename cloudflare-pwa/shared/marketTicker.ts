/**
 * 台股（上市／上櫃）與美股代號的正規化。純函式，Worker 與前端共用（v2.58.0 由 worker/market.ts 移來，
 * 讓前後端辨識台股代號的規則一致）。
 */
export type StockMarket = 'TW' | 'US';

export interface TickerHint {
  subCategory?: string | null;
  currency?: string | null;
}

export interface NormalizedMarketTicker {
  market: StockMarket;
  code: string;
  yahooSymbol: string;
  yahooFallbackSymbol?: string;
  stooqSymbol?: string;
  twseExchange?: 'tse' | 'otc';
}

const US_EXCHANGE_PREFIX_RE = /^(?:US|NASDAQ|NYSE|NYSEARCA|ARCA|AMEX|BATS|CBOE|OTCMKTS|OTCBB):(.+)$/;
const TW_TSE_PREFIX_RE = /^(?:TPE|TWSE|TW):([A-Z0-9]+)$/;
const TW_OTC_PREFIX_RE = /^(?:TPEX|TWO|OTC):([A-Z0-9]+)$/;
export const TW_NUMERIC_CODE_RE = /^\d{4,6}[A-Z]?$/;

/**
 * Normalizes both Taiwan (TWSE / TPEx) and US (NYSE / NASDAQ / ARCA / AMEX) tickers
 * into canonical Yahoo Finance + Stooq / TWSE symbols.
 */
export function normalizeMarketTicker(
  rawTicker: string,
  hint?: TickerHint
): NormalizedMarketTicker | null {
  const cleaned = String(rawTicker || '').trim().toUpperCase();
  if (!cleaned) return null;

  // 1. Explicit Taiwan exchange prefixes
  const tseMatch = TW_TSE_PREFIX_RE.exec(cleaned);
  if (tseMatch) {
    const code = tseMatch[1];
    return {
      market: 'TW',
      code,
      yahooSymbol: `${code}.TW`,
      yahooFallbackSymbol: `${code}.TWO`,
      twseExchange: 'tse',
    };
  }

  const otcMatch = TW_OTC_PREFIX_RE.exec(cleaned);
  if (otcMatch) {
    const code = otcMatch[1];
    return {
      market: 'TW',
      code,
      yahooSymbol: `${code}.TWO`,
      yahooFallbackSymbol: `${code}.TW`,
      twseExchange: 'otc',
    };
  }

  // 2. Explicit Taiwan suffixes (.TW / .TWO)
  const twSuffixMatch = /^([A-Z0-9]+)\.(TW|TWO)$/.exec(cleaned);
  if (twSuffixMatch) {
    const code = twSuffixMatch[1];
    const isOtc = twSuffixMatch[2] === 'TWO';
    return {
      market: 'TW',
      code,
      yahooSymbol: cleaned,
      yahooFallbackSymbol: isOtc ? `${code}.TW` : `${code}.TWO`,
      twseExchange: isOtc ? 'otc' : 'tse',
    };
  }

  // 3. Explicit US exchange prefixes (NASDAQ:AAPL, NYSE:BRK.B, NYSEARCA:VOO, US:NVDA, etc.)
  const usPrefixMatch = US_EXCHANGE_PREFIX_RE.exec(cleaned);
  if (usPrefixMatch) {
    const code = usPrefixMatch[1].replace(/\.US$/, '').trim();
    if (!code) return null;
    const yahooSymbol = code.replace(/\./g, '-');
    return {
      market: 'US',
      code,
      yahooSymbol,
      stooqSymbol: `${yahooSymbol.toLowerCase()}.us`,
    };
  }

  // 4. Explicit .US suffix (AAPL.US, BRK.B.US, BRK-B.US)
  const usSuffixMatch = /^([A-Z0-9.\-]+)\.US$/.exec(cleaned);
  if (usSuffixMatch) {
    const code = usSuffixMatch[1];
    const yahooSymbol = code.replace(/\./g, '-');
    return {
      market: 'US',
      code,
      yahooSymbol,
      stooqSymbol: `${yahooSymbol.toLowerCase()}.us`,
    };
  }

  // 5. Bare numeric ticker: route non-TWD/USD currencies to their international Yahoo suffix (never misroute to TWSE)
  const hintCurrency = String(hint?.currency || '').trim().toUpperCase();
  const hintIsUs = hint?.subCategory === '美股/ETF' || hintCurrency === 'USD';
  const NON_TW_YAHOO_SUFFIX: Record<string, string> = {
    HKD: '.HK',
    JPY: '.T',
    KRW: '.KS',
    SGD: '.SI',
    AUD: '.AX',
    GBP: '.L',
    EUR: '.DE',
  };
  const internationalSuffix = NON_TW_YAHOO_SUFFIX[hintCurrency];
  if (internationalSuffix && cleaned.endsWith(internationalSuffix)) {
    return { market: 'US', code: cleaned.slice(0, -internationalSuffix.length), yahooSymbol: cleaned };
  }
  if (hintCurrency && NON_TW_YAHOO_SUFFIX[hintCurrency] && !cleaned.includes('.') && !cleaned.includes(':')) {
    const suffix = NON_TW_YAHOO_SUFFIX[hintCurrency];
    return {
      market: 'US',
      code: cleaned,
      yahooSymbol: `${cleaned}${suffix}`,
    };
  }
  if (!hintIsUs && TW_NUMERIC_CODE_RE.test(cleaned)) {
    return {
      market: 'TW',
      code: cleaned,
      yahooSymbol: `${cleaned}.TW`,
      yahooFallbackSymbol: `${cleaned}.TWO`,
    };
  }

  // 6. US stock / ETF ticker (e.g. VOO, NVDA, AAPL, QQQ, TSM, BRK.B, BRK-B, JPM-PC)
  if (/^[A-Z][A-Z0-9.\-]{0,11}$/.test(cleaned) || hintIsUs) {
    const yahooSymbol = cleaned.replace(/\./g, '-');
    return {
      market: 'US',
      code: cleaned,
      yahooSymbol,
      stooqSymbol: `${yahooSymbol.toLowerCase()}.us`,
    };
  }

  return {
    market: 'TW',
    code: cleaned,
    yahooSymbol: cleaned,
  };
}
