import { APP_TIMEZONE } from './constants';

export interface ZonedDateParts {
  year: number;
  month: number;
  day: number;
  ymd: string;
  yearMonth: string;
}

/**
 * v1.8.13: calendar date of an instant in a time zone (APP_TIMEZONE by default) via Intl.DateTimeFormat —
 * replaces the hard-coded +8 hour shift. Falls back to Asia/Taipei for an unknown zone name.
 */
export function getDatePartsInTimeZone(date: Date, timeZone: string = APP_TIMEZONE): ZonedDateParts {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
  } catch {
    parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: APP_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
  }
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const year = get('year');
  const month = get('month');
  const day = get('day');
  const yearMonth = `${year}-${String(month).padStart(2, '0')}`;
  return { year, month, day, ymd: `${yearMonth}-${String(day).padStart(2, '0')}`, yearMonth };
}

/** "Today" (YYYY-MM-DD) in the app's time zone — the single helper for every "today" in the app. */
export function todayInTimeZone(timeZone: string = APP_TIMEZONE, now: Date = new Date()): string {
  return getDatePartsInTimeZone(now, timeZone).ymd;
}

/** The YYYY-MM month before `yearMonth`. */
export function previousYearMonth(yearMonth: string): string {
  const [y, m] = yearMonth.split('-').map(Number);
  const py = m === 1 ? y - 1 : y;
  const pm = m === 1 ? 12 : m - 1;
  return `${py}-${String(pm).padStart(2, '0')}`;
}

/** v1.8.15: YYYY-MM-DD of a stored ISO timestamp in the app time zone (admin screens, file names) */
export function ymdInTimeZone(iso: string, timeZone: string = APP_TIMEZONE): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso || '').slice(0, 10);
  return getDatePartsInTimeZone(d, timeZone).ymd;
}

/** 本月剩餘天數（含今天）；檢視的不是本月時回傳 null */
export function remainingDaysInMonth(ym: string, todayYmd: string): number | null {
  if (todayYmd.slice(0, 7) !== ym) return null;
  const [y, m] = ym.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return lastDay - Number(todayYmd.slice(8, 10)) + 1;
}

/** Shift a calendar date in UTC to avoid device timezone and DST transitions. */
export function addDaysYmd(ymd: string, days: number): string {
  const date = new Date(ymd + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/**
 * v2.59.0 (Pkg F §5.1): YYYY-MM-DD 加減月份；原日期超過目標月份天數時取當月最後一天
 * （例如 1/31 + 1 個月 = 2/28 或 2/29）。一律從同一個基準日推算，避免逐月累積誤差。
 */
export function addMonthsYmdClamped(ymd: string, months: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const total = y * 12 + (m - 1) + Math.trunc(months);
  const year = Math.floor(total / 12);
  const month = total - year * 12 + 1;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const day = Math.min(d, lastDay);
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}
