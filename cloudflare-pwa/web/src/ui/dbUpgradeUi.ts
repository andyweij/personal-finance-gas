/**
 * Pkg I1（SDD_indexeddb_record_store.md §2.1、§2.2）：本機資料庫轉換相關的畫面。
 * - 其他分頁轉換了資料庫：不可關閉的重新整理橫幅。
 * - 轉換被其他分頁擋住超過 3 秒：提示關閉其他分頁。
 * - 開啟或轉換失敗：全畫面說明「資料未受影響」，提供「重試」；只有 'ambiguous' 且兩個待送佇列都是空的時，
 *   才另外提供「清除快取並重新下載」。
 */
import type { OpenOutcome } from '../db/localDb';
import type { UpgradeFailedError } from '../db/dbLayout';
import { showToast } from './helpers';
import { dismissLaunchSplash } from './launchSplash';

export const DB_UPGRADE_BANNER_ID = 'dbUpgradeBanner';
export const DB_OPEN_BLOCKED_ID = 'dbOpenBlockedNotice';
export const DB_OPEN_ERROR_ID = 'dbOpenError';

/** §2.2：不可關閉，只有「重新整理」 */
export function showDbClosedByUpgradeBanner(): void {
  dismissLaunchSplash('prompt');
  if (document.getElementById(DB_UPGRADE_BANNER_ID)) return;
  const bar = document.createElement('div');
  bar.id = DB_UPGRADE_BANNER_ID;
  bar.className = 'update-banner db-upgrade-banner';
  bar.setAttribute('role', 'alert');
  const text = document.createElement('span');
  text.textContent = '本機資料庫已由其他分頁的程式版本轉換，請重新整理此頁';
  const reload = document.createElement('button');
  reload.type = 'button';
  reload.className = 'btn btn-tinted btn-sm';
  reload.textContent = '重新整理';
  reload.addEventListener('click', () => {
    reload.disabled = true;
    window.location.reload();
  });
  bar.appendChild(text);
  bar.appendChild(reload);
  document.body.appendChild(bar);
}

/** §2.1 第 5 點：開啟請求繼續等候，其他分頁關閉後轉換會繼續 */
export function setDbOpenBlockedNotice(blocked: boolean): void {
  const existing = document.getElementById(DB_OPEN_BLOCKED_ID);
  if (!blocked) {
    existing?.remove();
    return;
  }
  if (existing) return;
  dismissLaunchSplash('prompt');
  const bar = document.createElement('div');
  bar.id = DB_OPEN_BLOCKED_ID;
  bar.className = 'update-banner db-upgrade-banner';
  bar.setAttribute('role', 'status');
  bar.setAttribute('aria-live', 'polite');
  bar.textContent = '正在轉換本機資料，請關閉此網站的其他分頁後重新整理';
  document.body.appendChild(bar);
}

export function notifyDbOpenOutcome(outcome: OpenOutcome): void {
  if (outcome.converted === 'records-v2-to-snapshot-v1') {
    showToast('本機資料已轉換為目前版本，連線後會重新下載');
  } else if (outcome.converted === 'cleared-ambiguous') {
    showToast('已清除本機快取，連線後會重新下載');
  }
}

/** 顯示開啟失敗畫面，等使用者選擇「重試」或（確認後的）「清除快取並重新下載」 */
export function promptDbOpenFailure(err: UpgradeFailedError): Promise<'retry' | 'clear'> {
  dismissLaunchSplash('prompt');
  document.getElementById(DB_OPEN_ERROR_ID)?.remove();
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.id = DB_OPEN_ERROR_ID;
    overlay.className = 'db-open-error';
    overlay.setAttribute('role', 'alertdialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', `${DB_OPEN_ERROR_ID}Title`);
    const card = document.createElement('div');
    card.className = 'auth-card db-open-error-card';
    const title = document.createElement('h2');
    title.id = `${DB_OPEN_ERROR_ID}Title`;
    title.textContent = '無法開啟本機資料';
    const msg = document.createElement('p');
    msg.textContent = err.message;
    card.appendChild(title);
    card.appendChild(msg);
    if (err.reason === 'unknown') {
      const hint = document.createElement('p');
      hint.className = 'muted';
      hint.textContent = '若已是最新版本仍出現此畫面，請聯絡管理員。';
      card.appendChild(hint);
    }
    const actions = document.createElement('div');
    actions.className = 'db-open-error-actions';
    const finish = (choice: 'retry' | 'clear') => {
      overlay.remove();
      resolve(choice);
    };
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'btn btn-tinted';
    retry.textContent = '重試';
    retry.addEventListener('click', () => finish('retry'));
    actions.appendChild(retry);
    if (err.canClearCache) {
      const clear = document.createElement('button');
      clear.type = 'button';
      clear.className = 'btn';
      clear.textContent = '清除快取並重新下載';
      clear.addEventListener('click', () => {
        const ok = window.confirm(
          '將清除這台裝置上的本機快取，連線後從伺服器重新下載。目前沒有尚未同步的變更；原本的快照會另外保留一份備份。確定清除嗎？'
        );
        if (ok) finish('clear');
      });
      actions.appendChild(clear);
    }
    card.appendChild(actions);
    overlay.appendChild(card);
    document.body.appendChild(overlay);
    retry.focus();
  });
}
