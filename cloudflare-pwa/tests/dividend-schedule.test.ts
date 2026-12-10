import { describe, expect, it } from 'vitest';
import { normalizeMarketTicker } from '../worker/market';
import { classifyDividendSchedule, parseDividendSchedule, rocDateToYmd, taiwanStockCode } from '../shared/dividendSchedule';

const TODAY = '2026-12-09';
// 範例原樣取自 SDD §4.2 的實測回應
const TWSE = [
  { Date: '1151210', Code: '2330', Name: '台積電', Exdividend: '息', CashDividend: '7.000001' },
  { Date: '1151214', Code: '00401A', Name: '主動摩根台灣鑫收', Exdividend: '息', CashDividend: '' },
  { Date: '1151211', Code: '2236', Name: '百達-KY', Exdividend: '權息', StockDividendRatio: '0.02416742', CashDividend: '0.386678' },
  { Date: '1151207', Code: '2646', Name: '星宇航空', Exdividend: '權', SubscriptionRatio: '0.09970967', CashDividend: '0' },
];
const TPEX = [
  { ExRrightsExDividendDate: '1151229', SecuritiesCompanyCode: '6488', ExRrightsExDividend: '除息', CashDividend: '6.00000000' },
  { ExRrightsExDividendDate: '1151216', SecuritiesCompanyCode: '00687B', ExRrightsExDividend: '除息', CashDividend: '尚未公告' },
  { ExRrightsExDividendDate: '1151203', SecuritiesCompanyCode: '6160', ExRrightsExDividend: '除權', CashDividend: '0.00000000' },
  { ExRrightsExDividendDate: '1160105', SecuritiesCompanyCode: '6999', ExRrightsExDividend: '除息', CashDividend: '1.5' },
];

describe('rocDateToYmd', () => {
  it('以數值拆出民國年月日，跨年與不合法日期', () => {
    expect(rocDateToYmd('1151210')).toBe('2026-12-10');
    expect(rocDateToYmd('1160105')).toBe('2027-01-05');
    expect(rocDateToYmd('1150230')).toBeNull();
    expect(rocDateToYmd('1151310')).toBeNull();
    expect(rocDateToYmd('115121')).toBeNull();
    expect(rocDateToYmd('')).toBeNull();
  });
});

describe('parseDividendSchedule', () => {
  it('TWSE：收除息與權息、略過只有「權」，空字串金額為 null', () => {
    const r = parseDividendSchedule('twse', TWSE, TODAY);
    expect(r.total).toBe(4);
    expect(r.malformedCount).toBe(0);
    expect(r.rows).toEqual([
      { code: '2330', exDate: '2026-12-10', source: 'twse', cashPerShare: 7.000001 },
      { code: '00401A', exDate: '2026-12-14', source: 'twse', cashPerShare: null },
      { code: '2236', exDate: '2026-12-11', source: 'twse', cashPerShare: 0.386678 },
    ]);
    expect(classifyDividendSchedule(r)).toBe('complete');
  });

  it('TPEx：欄位對應、尚未公告為 null、跨年日期正確', () => {
    const r = parseDividendSchedule('tpex', TPEX, TODAY);
    expect(r.rows.map((x) => [x.code, x.exDate, x.cashPerShare])).toEqual([
      ['6488', '2026-12-29', 6],
      ['00687B', '2026-12-16', null],
      ['6999', '2027-01-05', 1.5],
    ]);
    expect(r.malformedCount).toBe(0);
  });

  it('已過去的日期不收，也不算格式錯誤', () => {
    const r = parseDividendSchedule('twse', TWSE, '2026-12-11');
    expect(r.rows.map((x) => x.code)).toEqual(['00401A', '2236']);
    expect(r.malformedCount).toBe(0);
  });

  it('同代號同除息日只留最後一筆', () => {
    const r = parseDividendSchedule('twse', [
      { Date: '1151210', Code: '2330', Exdividend: '息', CashDividend: '1' },
      { Date: '1151210', Code: '2330', Exdividend: '息', CashDividend: '2' },
    ], TODAY);
    expect(r.rows).toHaveLength(1);
    expect(r.rows[0].cashPerShare).toBe(2);
  });

  it('格式錯誤只計入 malformedCount：日期、代號、金額、類別', () => {
    const r = parseDividendSchedule('twse', [
      { Date: '1151210', Code: '2330', Exdividend: '息', CashDividend: '7' },
      { Date: '2026-12-10', Code: '2317', Exdividend: '息', CashDividend: '1' },
      { Date: '1151210', Code: 'abc!', Exdividend: '息', CashDividend: '1' },
      { Date: '1151210', Code: '2412', Exdividend: '息', CashDividend: '-1' },
      { Date: '1151210', Code: '2454', Exdividend: '息', CashDividend: 'x' },
      { Date: '1151210', Code: '2882', Exdividend: '', CashDividend: '1' },
      null,
    ], TODAY);
    expect(r.total).toBe(7);
    expect(r.malformedCount).toBe(6);
    expect(classifyDividendSchedule(r)).toBe('format_changed');
  });

  it('判定表：部分錯誤、格式改變', () => {
    const good = { Date: '1151210', Code: '2330', Exdividend: '息', CashDividend: '7' };
    const bad = { Date: 'oops', Code: '2317', Exdividend: '息', CashDividend: '1' };
    expect(classifyDividendSchedule(parseDividendSchedule('twse', [good, good, bad], TODAY))).toBe('partial');
    expect(classifyDividendSchedule(parseDividendSchedule('twse', [good, bad], TODAY))).toBe('partial');
    expect(classifyDividendSchedule(parseDividendSchedule('twse', [good, bad, bad], TODAY))).toBe('format_changed');
    expect(classifyDividendSchedule(parseDividendSchedule('twse', [], TODAY))).toBe('format_changed');
    expect(classifyDividendSchedule(parseDividendSchedule('twse', { error: 1 }, TODAY))).toBe('format_changed');
  });
});

describe('taiwanStockCode（前後端共用的台股代號規則）', () => {
  it('支援 .TW／.TWO 與 TPE:／TWSE:／TW:／TPEX:／TWO:／OTC: 前綴，非台股回傳 null', () => {
    expect(taiwanStockCode('2330')).toBe('2330');
    expect(taiwanStockCode(' 6488.two ')).toBe('6488');
    expect(taiwanStockCode('TPEX:00687B')).toBe('00687B');
    expect(taiwanStockCode('TPE:2330')).toBe('2330');
    expect(taiwanStockCode('TW:0056')).toBe('0056');
    expect(taiwanStockCode('0050.TW')).toBe('0050');
    expect(taiwanStockCode('VOO')).toBeNull();
    expect(taiwanStockCode('BRK.B')).toBeNull();
    expect(taiwanStockCode('')).toBeNull();
  });

  it('參考子分類與幣別提示：美股或其他幣別的純數字代號不當成台股', () => {
    expect(taiwanStockCode('2330', { subCategory: '台股', currency: 'TWD' })).toBe('2330');
    expect(taiwanStockCode('1234', { subCategory: '美股/ETF', currency: 'USD' })).toBeNull();
    expect(taiwanStockCode('0700', { currency: 'HKD' })).toBeNull();
  });

  it('與 Worker 的 normalizeMarketTicker 對同一批代號的結果相同', () => {
    const tickers = ['2330', '2330.TW', '6488.TWO', 'TPE:2330', 'TWSE:0050', 'TW:0056', 'TPEX:00679B', 'OTC:6488',
      'VOO', 'NASDAQ:AAPL', 'BRK.B', '7203.T', '0700'];
    const hints = [undefined, { subCategory: '台股', currency: 'TWD' }, { subCategory: '美股/ETF', currency: 'USD' }, { currency: 'HKD' }];
    for (const ticker of tickers) {
      for (const hint of hints) {
        const norm = normalizeMarketTicker(ticker, hint);
        expect(taiwanStockCode(ticker, hint), `${ticker} ${JSON.stringify(hint)}`).toBe(norm?.market === 'TW' ? norm.code : null);
      }
    }
  });
});
