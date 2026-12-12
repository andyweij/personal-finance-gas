/**
 * v2.60.0 (Pkg G §6.1): 月結對帳精靈的入口（首屏只載入這個輕量模組，精靈本體按需載入）。
 *
 * - 簡潔版首頁：每月 25 日到次月 5 日顯示「🧾 X 月月結」，該月已月結時改為「✅ X 月已月結」。
 * - 經典版「資產負債」頁頂部、簡潔版「更多 → 每月帳務與預算」：一直都在，非月結期間打開時說明開放時間並顯示上次紀錄。
 */
import { todayInTimeZone } from '../../../shared/dates';
import { monthCloseMonthLabel, monthCloseTargetMonth, normalizeMonthCloseState } from '../../../shared/monthClose';
import { lazyModule, openDeferred } from './deferredUi';
import type { UiContext } from './state';

const monthCloseModule = lazyModule(() => import('./monthCloseUi'));

export function openMonthCloseWizard(ctx: UiContext): void {
  const engine = ctx.engine;
  void openDeferred(monthCloseModule, (ui) => {
    if (ctx.engine === engine) ui.openMonthCloseWizard(ctx);
  });
}

/** 入口文字：非月結期間回傳 null */
export function monthCloseEntryText(ctx: UiContext, todayYmd = todayInTimeZone()): string | null {
  const ym = monthCloseTargetMonth(todayYmd);
  if (!ym) return null;
  const closed = Boolean(normalizeMonthCloseState(ctx.engine.getSnapshot().settings.monthClose).closes[ym]);
  return closed ? `✅ ${monthCloseMonthLabel(ym)}已月結` : `🧾 ${monthCloseMonthLabel(ym)}月結`;
}

/** 每次 renderAll 時更新三個入口的文字與首頁按鈕是否顯示 */
export function syncMonthCloseEntries(ctx: UiContext): void {
  const text = monthCloseEntryText(ctx);
  const home = document.getElementById('homeMonthCloseBtn');
  if (home) {
    home.hidden = text === null;
    if (text) home.textContent = text;
  }
  const classic = document.getElementById('openMonthCloseBtn');
  if (classic) classic.textContent = text || '🧾 月結對帳';
  const hint = document.getElementById('moreMonthCloseHint');
  if (hint) hint.textContent = text ? text.replace(/^\S+\s/, '') : '';
}

export function bindMonthCloseEntries(ctx: UiContext): void {
  document.getElementById('homeMonthCloseBtn')?.addEventListener('click', () => openMonthCloseWizard(ctx));
  document.getElementById('openMonthCloseBtn')?.addEventListener('click', () => openMonthCloseWizard(ctx));
}
