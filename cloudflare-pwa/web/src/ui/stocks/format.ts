import { todayInTimeZone } from '../../../../shared/dates';
import { roundTo } from '../../../../shared/format';
import { fmtPct } from '../helpers';

// Pkg K1（SDD_stocks_tab_split.md §3.2）：持股頁的格式化函式，自 stocksTab.ts 原樣搬移

export function fmtQuoteTimestamp(iso?: string | null): string {
  if (!iso) return '尚未更新';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '尚未更新';
  const pad = (n: number) => String(n).padStart(2, '0');
  const now = new Date();
  const isToday =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const diffMin = Math.floor((now.getTime() - d.getTime()) / 60000);
  if (diffMin >= 0 && diffMin < 1) return `剛剛 (${hm})`;
  if (diffMin >= 1 && diffMin < 60) return `${diffMin} 分鐘前 (${hm})`;
  if (isToday) return `今日 ${hm}`;
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${hm}`;
}

export function fmtPrice(n: number, masked: boolean, currency = 'TWD'): string {
  if (masked) return '•••';
  const num = Number(n || 0);
  const prefix = currency === 'USD' ? 'US$' : '';
  return prefix + num.toLocaleString('zh-TW', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function fmtCurrencyAmount(n: number, currency: string, masked: boolean): string {
  if (masked) return (currency === 'USD' ? 'US$' : 'NT$ ') + '•••••';
  // v1.8.15: sign of the value as displayed (cents for USD, whole dollars for TWD)
  const num = roundTo(Number(n || 0), currency === 'USD' ? 2 : 0);
  const sign = num < 0 ? '-' : '';
  const abs = Math.abs(num);
  if (currency === 'USD') {
    return `${sign}US$${abs.toLocaleString('zh-TW', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  return `${sign}NT$ ${Math.round(abs).toLocaleString('zh-TW')}`;
}

export function fmtSignedCurrency(n: number, currency: string, masked: boolean): string {
  if (masked) return '•••••';
  const num = roundTo(Number(n || 0), currency === 'USD' ? 2 : 0);
  if (num > 0) return '+' + fmtCurrencyAmount(num, currency, false);
  if (num < 0) return fmtCurrencyAmount(num, currency, false);
  return fmtCurrencyAmount(0, currency, false);
}

export function fmtSignedPct(pct: number, masked: boolean, decimals = 1): string {
  if (masked) return '••%';
  return fmtPct(Number(pct || 0), decimals, true); // v1.8.15: never "-0.0%"
}

export function fmtShares(shares: number): string {
  return Number(shares || 0).toLocaleString('zh-TW', { maximumFractionDigits: 4 });
}

export function todayYmdLocal(): string {
  return todayInTimeZone(); // v1.8.15: "today" is the APP_TIMEZONE date, like the server
}
