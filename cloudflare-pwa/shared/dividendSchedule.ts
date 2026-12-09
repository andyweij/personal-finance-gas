/** Pkg J2 §4.3: 官方除權息預告（TWSE OpenAPI TWT48U_ALL、TPEx tpex_exright_prepost）的解析。純函式。 */

export type DividendScheduleSource = 'twse' | 'tpex';

export interface DividendScheduleRow {
  code: string;
  exDate: string;
  source: DividendScheduleSource;
  /** 每股現金股利（稅前）；null = 尚未公告 */
  cashPerShare: number | null;
}

export interface DividendScheduleParseResult {
  rows: DividendScheduleRow[];
  /** 格式不符而略過的筆數（不含刻意排除的「權」與已過去的日期） */
  malformedCount: number;
  /** 回應中的總筆數 */
  total: number;
}

export type DividendScheduleVerdict = 'format_changed' | 'partial' | 'complete';

const FIELDS: Record<DividendScheduleSource, { date: string; code: string; type: string; cash: string }> = {
  twse: { date: 'Date', code: 'Code', type: 'Exdividend', cash: 'CashDividend' },
  tpex: { date: 'ExRrightsExDividendDate', code: 'SecuritiesCompanyCode', type: 'ExRrightsExDividend', cash: 'CashDividend' },
};

const CODE_RE = /^[0-9]{4,6}[A-Z]?$/;

/** 民國 7 碼（例 1151210）轉 YYYY-MM-DD；不合法回傳 null。以數值拆解，不用字串比較。 */
export function rocDateToYmd(raw: unknown): string | null {
  const text = String(raw ?? '').trim();
  if (!/^\d{7}$/.test(text)) return null;
  const year = Number(text.slice(0, 3)) + 1911;
  const month = Number(text.slice(3, 5));
  const day = Number(text.slice(5, 7));
  if (month < 1 || month > 12 || day < 1) return null;
  if (day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** 空字串或「尚未公告」→ null；其餘必須是有限且大於 0 的數，否則回傳 undefined（格式錯誤）。 */
function parseCash(raw: unknown): number | null | undefined {
  if (raw === null || raw === undefined) return null;
  const text = String(raw).trim();
  if (text === '' || text === '尚未公告') return null;
  const value = Number(text.replace(/,/g, ''));
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

export function parseDividendSchedule(
  source: DividendScheduleSource, json: unknown, todayYmd: string
): DividendScheduleParseResult {
  if (!Array.isArray(json)) return { rows: [], malformedCount: 0, total: 0 };
  const f = FIELDS[source];
  const byKey = new Map<string, DividendScheduleRow>();
  let malformedCount = 0;
  for (const entry of json) {
    if (!entry || typeof entry !== 'object') { malformedCount++; continue; }
    const rec = entry as Record<string, unknown>;
    const type = typeof rec[f.type] === 'string' ? String(rec[f.type]) : '';
    if (!type.includes('息')) {
      // 只有「權」（現金增資或配股）是刻意排除；其他無法辨識的類別算格式錯誤
      if (!type.includes('權')) malformedCount++;
      continue;
    }
    const exDate = rocDateToYmd(rec[f.date]);
    const code = String(rec[f.code] ?? '').trim().toUpperCase();
    const cashPerShare = parseCash(rec[f.cash]);
    if (!exDate || !CODE_RE.test(code) || cashPerShare === undefined) { malformedCount++; continue; }
    if (exDate < todayYmd) continue;
    byKey.set(`${code}|${exDate}`, { code, exDate, source, cashPerShare });
  }
  return { rows: [...byKey.values()], malformedCount, total: json.length };
}

/** §4.3 的判定表：決定本次寫入方式。 */
export function classifyDividendSchedule(result: DividendScheduleParseResult): DividendScheduleVerdict {
  if (result.total === 0 || result.malformedCount * 2 > result.total) return 'format_changed';
  return result.malformedCount > 0 ? 'partial' : 'complete';
}

/** GET /api/dividend-schedule 的回應（§4.5 第 2 點） */
export interface UpcomingExDateItem {
  code: string;
  exDate: string;
  source: DividendScheduleSource;
  cashPerShare: number | null;
}

export interface UpcomingExDateResponse {
  /** 使用者持有的台股代號，在未來 30 天內的除息預告 */
  items: UpcomingExDateItem[];
  /** 資料表裡有沒有上櫃資料（沒有 = 未設定中繼、中繼不支援或尚未抓到） */
  tpexDataPresent: boolean;
  /** 使用者有沒有持有任何台股（用來決定要不要顯示上櫃提醒） */
  holdsTaiwanStocks: boolean;
}

/** 資產的 ticker 轉成不含 .TW／.TWO 的台股代號；非台股回傳 null。與 worker 的 normalizeMarketTicker 一致。 */
export const UPCOMING_EX_DATE_DAYS = 30;

/** 台股 ticker（可帶 .TW／.TWO 或 TWSE:／TPEX:／TWO:／OTC:／TSE: 前綴）轉成代號；不是台股代號回傳 null。 */
export function taiwanStockCode(ticker: unknown): string | null {
  const cleaned = String(ticker ?? '').trim().toUpperCase()
    .replace(/^(?:TWSE|TSE|TPEX|TWO|OTC):/, '').replace(/\.(?:TW|TWO)$/, '');
  return /^[0-9]{4,6}[A-Z]?$/.test(cleaned) ? cleaned : null;
}
