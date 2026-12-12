/**
 * v2.63.0（Pkg M2）：簡潔版首頁的情境警示與月底提醒區（docs/SDD_simple_ui_declutter.md §4.3、§4.3a）。
 *
 * - 三種情境警示依風險排序：活存不足 → 異常留意 → 報稅季。同時只展開一張完整卡片，其餘收成
 *   #homeRemindersBar 尾端的晶片；點晶片切換展開的那一張。
 * - 使用者選的那一張只存在記憶體（不寫 localStorage）。首頁會因為切換隱私遮罩、背景同步等原因重新渲染，
 *   這時保留使用者的選擇；那張警示不再觸發或重新載入頁面後，才回到優先順序預設。
 * - 分開追蹤兩種狀態：
 *   - 「是否觸發」由各警示自己的渲染結果決定（卡片沒有 hidden 且有內容）；
 *   - 「是否展開」由這裡決定，用 class `home-alert-collapsed` 收合，絕不改寫警示自己的 hidden，
 *     否則收成晶片的警示會在下次同步時被誤判為沒有觸發。
 * - 警示會在首頁渲染之後才變動（異常留意卡延遲載入、使用者關閉報稅提示、記帳後活存預警重繪），
 *   所以用 MutationObserver 監看卡片與提醒區，任何變動都重新同步。同步函式只在狀態真的不同時才寫 DOM，
 *   觀察到自己造成的變動時會得到相同結果而停止。
 * - 活存不足有多個帳戶時，展開狀態只顯示第一列，其餘以「另有 N 個帳戶不足」收合。
 *
 * 首頁只存在於簡潔版，經典版不受影響。
 */

type AlertKey = 'forecast' | 'insights' | 'tax';

interface AlertDef {
  key: AlertKey;
  id: string;
  chipLabel: (card: HTMLElement) => string;
}

/** 優先順序由高到低（§4.3a-1） */
const ALERTS: readonly AlertDef[] = [
  {
    key: 'forecast',
    id: 'homeForecastWarnings',
    chipLabel: (card) => `⚠️ 活存不足 ${forecastRows(card).length} 個帳戶`,
  },
  {
    key: 'insights',
    id: 'homeInsightsCard',
    chipLabel: (card) => {
      const n = card.querySelectorAll('.insights-item').length;
      return n > 0 ? `🔍 異常留意 ${n} 項` : '🔍 異常留意';
    },
  },
  { key: 'tax', id: 'homeTaxSeasonBanner', chipLabel: () => '📅 報稅季提醒' },
];

const COLLAPSED_CLASS = 'home-alert-collapsed';

let expandedKey: AlertKey | null = null;
let forecastUnfolded = false;
let observer: MutationObserver | null = null;
let pending = false;

function forecastRows(card: HTMLElement): HTMLElement[] {
  return Array.from(card.children).filter((c): c is HTMLElement => c.classList.contains('forecast-warning'));
}

function isTriggered(card: HTMLElement | null): card is HTMLElement {
  return Boolean(card && !card.hidden && card.childElementCount > 0);
}

function setHidden(node: HTMLElement | null, hidden: boolean): void {
  if (node && node.hidden !== hidden) node.hidden = hidden;
}

function setText(node: HTMLElement | null, text: string): void {
  if (node && node.textContent !== text) node.textContent = text;
}

/** 依目前各警示的狀態決定展開哪一張、哪些收成晶片，並更新提醒區是否佔位。可重複呼叫。 */
export function syncHomeAlerts(): void {
  const bar = document.getElementById('homeRemindersBar');
  const chipsBox = document.getElementById('homeAlertChips');
  const alertsBox = document.getElementById('homeAlerts');
  if (!bar || !chipsBox || !alertsBox) return;

  const cards = new Map(ALERTS.map((a) => [a.key, document.getElementById(a.id)]));
  const triggered = ALERTS.filter((a) => isTriggered(cards.get(a.key) ?? null));
  if (expandedKey && !triggered.some((a) => a.key === expandedKey)) expandedKey = null;
  const shown = expandedKey ?? triggered[0]?.key ?? null;

  for (const a of ALERTS) {
    const card = cards.get(a.key);
    if (card && card.classList.contains(COLLAPSED_CLASS) !== (a.key !== shown)) card.classList.toggle(COLLAPSED_CLASS, a.key !== shown);
  }
  setHidden(alertsBox, shown === null);

  // 活存不足多個帳戶時只展開第一列（§4.3a-6）
  const forecast = cards.get('forecast');
  const more = document.getElementById('homeForecastMore');
  const rows = forecast ? forecastRows(forecast).length : 0;
  const fold = shown === 'forecast' && rows > 1 && !forecastUnfolded;
  if (forecast && forecast.classList.contains('fw-folded') !== fold) forecast.classList.toggle('fw-folded', fold);
  setHidden(more, !fold);
  if (fold) setText(more, `另有 ${rows - 1} 個帳戶不足 ›`);

  // 其餘已觸發的警示收成晶片；內容相同時不重建，避免觸發觀察器
  const chips = triggered.filter((a) => a.key !== shown).map((a) => ({ key: a.key, label: a.chipLabel(cards.get(a.key)!) }));
  const signature = chips.map((c) => `${c.key}:${c.label}`).join('|');
  if (chipsBox.dataset.signature !== signature) {
    chipsBox.dataset.signature = signature;
    chipsBox.replaceChildren(
      ...chips.map((c) => {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'home-pill home-alert-chip';
        chip.dataset.alertChip = c.key;
        chip.textContent = c.label;
        return chip;
      })
    );
  }

  const periodicVisible = Array.from(bar.children).some((c) => c !== chipsBox && !(c as HTMLElement).hidden);
  setHidden(bar, !periodicVisible && chips.length === 0);
}

function scheduleSync(): void {
  if (pending) return;
  pending = true;
  queueMicrotask(() => {
    pending = false;
    syncHomeAlerts();
  });
}

/** 綁定一次：晶片與「另有 N 個帳戶不足」的點擊，以及監看警示與提醒區的變動 */
export function initHomeAlerts(): void {
  if (observer) return;
  const bar = document.getElementById('homeRemindersBar');
  const more = document.getElementById('homeForecastMore');
  if (!bar) return;
  bar.addEventListener('click', (e) => {
    const chip = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-alert-chip]');
    if (!chip) return;
    expandedKey = chip.dataset.alertChip as AlertKey;
    forecastUnfolded = false;
    syncHomeAlerts();
  });
  more?.addEventListener('click', () => {
    forecastUnfolded = true;
    syncHomeAlerts();
  });

  observer = new MutationObserver(scheduleSync);
  for (const a of ALERTS) {
    const card = document.getElementById(a.id);
    if (card) observer.observe(card, { attributes: true, attributeFilter: ['hidden'], childList: true });
  }
  // 月結、月度回顧與 AI 健檢按鈕的顯示切換，以及 AI 健檢按鈕的插入與移除
  observer.observe(bar, { attributes: true, attributeFilter: ['hidden'], childList: true, subtree: true });
}
