/**
 * v2.15.0: AI 一句話記帳的畫面。
 *
 * - 設定裡的「AI 記帳（Gemini）」卡片：輸入／更換／刪除自己的 Gemini 金鑰、模型名稱、今天用了幾次。
 * - 記帳表單最上方的一句話輸入框（經典版的記帳頁與簡潔版的「記一筆」面板共用同一個表單）：
 *   送出後顯示預覽卡，點品項／金額或按「編輯」可直接就地修改（也可帶進下方表單），按「全部記帳」才寫入。
 *   只有這個帳號設定了金鑰才會出現。
 * - v2.16.0 拍照記帳：輸入框旁的相機按鈕可以拍收據／發票或選付款截圖，縮小後連同輸入框的文字（補充說明）
 *   一起交給 AI，一樣先出草稿再確認。
 * - v2.17.0 AI 拆帳：「跟小明、阿華吃燒肉 3600 均分」會出現 🤝 拆帳草稿；寫入時走跟手動拆帳一樣的
 *   createSplitExpense（自己的部分記成消費、其他人記成代墊應收），「編輯」打開拆帳表單並帶入草稿。
 * - v2.16.0 入口：簡潔版首頁有「✨ 說一句話記帳／📷」列，小平安選單有「AI 記帳」「拍收據記帳」；
 *   伺服器開了 AI 但這個帳號還沒設定金鑰時，首頁與記帳表單上方顯示一次「去設定」提示（可關閉）。
 */
import {
  applyAiDraftEdit,
  normalizeAiDrafts,
  resolveAiDraftCategories,
  AI_SPLIT_CARD_WARNING,
  AI_TEXT_MAX,
  type AiDraft,
  type AiQuickEntryAudio,
  type AiDraftAccount,
  type AiDraftEditField,
} from '../../../shared/aiQuickEntry';
import { ALL_CASHFLOW_TYPES, CASHFLOW_TYPES, CURRENCIES, QUICK_ENTRY_TYPES } from '../../../shared/constants';
import { matchCategoryRule } from '../../../shared/categoryRules';
import type { CategoryRule } from '../../../shared/types';
import { formatCurrencyRaw } from '../../../shared/currency';
import { normalizeEnabledCurrencies } from '../../../shared/validation';
import { attachManualWarranty, saveWarrantyMemo } from './warrantyEntry';
import type { Editor } from './aiWarrantyUi';
import { lazyModule } from './deferredUi';
import { openAiAsk } from './aiFeatureEntries';
import { prepareReceiptImage, type PreparedImage } from './aiImage';
import { VOICE_MAX_MS, VoicePermissionError, canRecordVoice, startVoiceRecording, type VoiceRecording } from './voiceRecorder';
import { prepareVoiceWav } from './voiceWav';
import { buildAiFormContext, deleteAiKey, fetchAiStatus, requestQuickEntry, saveAiKey, type AiStatus } from './aiClient';
import { el, showToast } from './helpers';
import {
  renderLogCategories,
  renderLogCurrencyButtons,
  renderLogTab,
  updateFxPreview,
  updateSavingsPreview,
} from './logTab';
import { petOnEntrySaved } from './petUi';
import { openCreateSplitModal } from './splitsUi';
import { defaultHealthMonth, openAiHealthCheck } from './aiHealthCard';
import { todayInTimeZone } from '../../../shared/dates';
import { closeAutocompleteDropdown, syncLogFormTypeAndCurrencyDom } from './quickTemplatesUi';
import type { UiContext } from './state';

const warrantyEditorModule = lazyModule(() => import('./aiWarrantyUi'));

const AI_STUDIO_KEY_URL = 'https://aistudio.google.com/app/apikey';
const STATUS_TTL_MS = 5 * 60 * 1000;

let status: AiStatus | null = null;
let statusAt = 0;
let statusLoading: Promise<AiStatus | null> | null = null;
let qe: QuickEntryUi | null = null;
let homeBar: { sync: () => void } | null = null;
const TIP_DISMISSED_KEY = 'finance-ai-setup-tip-dismissed';

/* ------------------------------------------------------------------ 狀態 */

/** 讀取 AI 設定（5 分鐘內不重讀，除非 force）；未登入或離線時視為未設定 */
export function maybeRefreshAiStatus(force = false): Promise<AiStatus | null> {
  if (!force && Date.now() - statusAt < STATUS_TTL_MS) return Promise.resolve(status);
  if (statusLoading) return statusLoading;
  statusLoading = fetchAiStatus()
    .then((s) => {
      status = s;
      return s;
    })
    .catch(() => (navigator.onLine === false ? status : null))
    .finally(() => {
      statusAt = Date.now();
      statusLoading = null;
      syncAll();
    });
  return statusLoading;
}

function setStatus(next: AiStatus | null): void {
  status = next;
  statusAt = Date.now();
  syncAll();
}

const statusListeners: Array<() => void> = [];

/** v2.18.0: other AI screens (問問帳本) show or hide their entry points when the status changes */
export function onAiStatusChange(fn: () => void): void {
  statusListeners.push(fn);
}

/** v2.18.0: keep the latest usage count after any AI call */
export function noteAiUsage(usedToday: number, dailyLimit: number): void {
  if (status) status = { ...status, usedToday, dailyLimit };
}

function syncAll(): void {
  qe?.sync();
  homeBar?.sync();
  for (const fn of statusListeners) fn();
}

/** 這個帳號可以用 AI 記帳（伺服器有設定、自己存了金鑰） */
export function isAiQuickEntryReady(): boolean {
  return Boolean(status?.available && status.configured);
}

function setupTipVisible(): boolean {
  if (!status?.available || status.configured) return false;
  try {
    return localStorage.getItem(TIP_DISMISSED_KEY) !== '1';
  } catch {
    return true;
  }
}

function dismissSetupTip(): void {
  try {
    localStorage.setItem(TIP_DISMISSED_KEY, '1');
  } catch {
    /* private mode: just hide it for now */
  }
  syncAll();
}

/** 打開設定彈窗並捲到 AI 記帳卡片 */
export function openAiSettings(): void {
  document.getElementById('securityBtn')?.click();
  window.setTimeout(() => document.querySelector('.ai-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 120);
}

/** 「去設定」提示（首頁與記帳表單上方共用） */
function buildSetupTip(title = '✨ 試試 AI 記帳', sub = '說一句話或拍收據就能記帳，用你自己的免費 Gemini 金鑰。', dismissable = true): HTMLDivElement {
  const tip = div('ai-tip');
  const text = div('ai-tip-text');
  text.appendChild(div('ai-tip-title', title));
  text.appendChild(div('muted ai-tip-sub', sub));
  tip.appendChild(text);
  tip.appendChild(button('去設定', 'btn btn-primary btn-sm', openAiSettings));
  if (dismissable) {
    const x = button('✕', 'btn btn-outline btn-sm ai-tip-x', dismissSetupTip);
    x.setAttribute('aria-label', '不再顯示');
    tip.appendChild(x);
  }
  return tip;
}

/**
 * 從首頁或小平安打開 AI 記帳：簡潔版打開「記一筆」面板，經典版切到記帳頁。
 * 'photo' 必須在使用者點擊的當下呼叫，瀏覽器才肯打開相機／相簿。
 */
export function openAiQuickEntry(ctx: UiContext, mode: 'text' | 'photo' | 'voice'): void {
  if (!qe) return;
  if (mode === 'photo') qe.pickPhoto();
  if (document.documentElement.dataset.ui === 'simple') ctx.openQuickAdd();
  else ctx.navigateToTab('log');
  window.setTimeout(() => {
    document.getElementById('aiQuickEntry')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (mode === 'text') qe?.focusText();
    if (mode === 'voice') qe?.highlightVoice();
  }, 80);
}

/** v2.49.0: deep link ?action=ai-photo 無法直接呼叫 file.click()，改顯示醒目「選擇照片」按鈕 */
export function openAiPhotoPrompt(ctx: UiContext): void {
  if (!qe) return;
  if (document.documentElement.dataset.ui === 'simple') ctx.openQuickAdd();
  else ctx.navigateToTab('log');
  qe.showPhotoPrompt();
  window.setTimeout(() => {
    document.getElementById('aiQuickEntry')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, 80);
}

/** v2.49.0: 從 share_target 接進圖片並直接送進 AI 拍照記帳 */
export async function attachSharedImageToAi(ctx: UiContext, blob: Blob): Promise<void> {
  if (!qe) return;
  if (document.documentElement.dataset.ui === 'simple') ctx.openQuickAdd();
  else ctx.navigateToTab('log');
  window.setTimeout(() => {
    document.getElementById('aiQuickEntry')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, 80);
  await qe.attachImage(blob);
}

/** v2.49.0: 從 share_target 接進文字，填進 AI 一句話記帳輸入框（不自動送出） */
export function prefillSharedTextToAi(ctx: UiContext, text: string): void {
  if (!qe) return;
  if (document.documentElement.dataset.ui === 'simple') ctx.openQuickAdd();
  else ctx.navigateToTab('log');
  qe.setText(text, '已帶入分享文字，確認後按「解析」。');
  window.setTimeout(() => {
    document.getElementById('aiQuickEntry')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    qe?.focusText();
  }, 80);
}

/** v2.49.0: 分享圖片／文字但 AI 尚未設定時，在表單上方提示並提供「去設定」 */
export function showAiNotConfiguredNotice(ctx: UiContext, detail = 'AI 記帳尚未設定，請先填入 Gemini 金鑰再使用分享記帳。'): void {
  if (document.documentElement.dataset.ui === 'simple') ctx.openQuickAdd();
  else ctx.navigateToTab('log');
  qe?.showNotConfiguredNotice(detail);
}

/**
 * 簡潔版首頁的 AI 入口。
 * v2.63.0（Pkg M2 §4.2）：一句話記帳、拍收據、問問帳本改成 #homeQuickBar 裡的單行膠囊（插在「買前問問」前面），
 * 月底～月初的財務健檢改放進 #homeRemindersBar；AI 未設定時的提示卡放在膠囊列下方，關閉後不佔位。
 */
export function initAiHomeEntry(ctx: UiContext): void {
  const quickBar = document.getElementById('homeQuickBar');
  const affordBtn = document.getElementById('homeAffordabilityBtn');
  const reminders = document.getElementById('homeRemindersBar');
  const alertChips = document.getElementById('homeAlertChips');
  const tipSlot = document.getElementById('homeAiSetupSlot');
  if (!quickBar || !affordBtn || !reminders || !alertChips || !tipSlot || homeBar) return;
  const pill = (id: string, text: string, onClick: () => void): HTMLButtonElement => {
    const b = button(text, 'home-pill', onClick);
    b.id = id;
    return b;
  };
  const render = () => {
    quickBar.querySelectorAll('[data-home-ai]').forEach((n) => n.remove());
    document.getElementById('homeAiHealthBtn')?.remove();
    tipSlot.replaceChildren();
    tipSlot.hidden = true;
    if (isAiQuickEntryReady()) {
      const textBtn = pill('homeAiTextBtn', '✨ 一句話記帳', () => openAiQuickEntry(ctx, 'text'));
      const photoBtn = pill('homeAiPhotoBtn', '📷 拍收據', () => openAiQuickEntry(ctx, 'photo'));
      photoBtn.setAttribute('aria-label', '拍收據記帳');
      const askBtn = pill('homeAiAskBtn', '🔎 問問帳本', () => openAiAsk(ctx));
      for (const b of [textBtn, photoBtn, askBtn]) {
        b.dataset.homeAi = '';
        quickBar.insertBefore(b, affordBtn);
      }
      // v2.19.0: around the end / start of a month, point to that month's 財務健檢
      const day = Number(todayInTimeZone().slice(8, 10));
      if (day <= 7 || day >= 25) {
        const ym = defaultHealthMonth();
        const healthBtn = pill('homeAiHealthBtn', `🩺 ${Number(ym.slice(5))} 月財務健檢`, () => openAiHealthCheck(ctx, ym));
        reminders.insertBefore(healthBtn, alertChips);
      }
    } else if (setupTipVisible()) {
      tipSlot.appendChild(buildSetupTip());
      tipSlot.hidden = false;
    }
  };
  homeBar = { sync: render };
  render();
}

/* ------------------------------------------------------------------ 共用小元件 */

function div(className: string, text?: string): HTMLDivElement {
  const d = document.createElement('div');
  d.className = className;
  if (text !== undefined) d.textContent = text;
  return d;
}

function button(text: string, className: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = className;
  b.textContent = text;
  b.addEventListener('click', onClick);
  return b;
}

function note(text: string): HTMLDivElement {
  const n = div('muted ai-note', text);
  return n;
}

/* ------------------------------------------------------------------ 設定卡片 */

export function buildAiSettingsCard(): HTMLDivElement {
  const card = div('ai-card');
  card.appendChild(div('ai-card-title', 'AI 記帳（Google Gemini）'));
  card.appendChild(
    div(
      'muted ai-card-sub',
      '在記帳表單上方輸入一句話（例如「昨天午餐 120、捷運 30」），或按 📷 拍收據、發票、付款截圖，AI 會拆成草稿讓你確認後再記帳。使用你自己的 Gemini API 金鑰，只有你的帳號會用到。'
    )
  );
  const body = div('ai-body');
  card.appendChild(body);
  let busy = false;
  let editingKey = false;

  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    busy = true;
    body.querySelectorAll('button, input').forEach((n) => ((n as HTMLButtonElement).disabled = true));
    try {
      await work();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'AI 設定失敗', 'error');
    } finally {
      busy = false;
      render();
    }
  };

  const privacy = () =>
    note(
      '送出的內容：你輸入的那句話、拍的照片或錄音記帳的錄音、今天日期、分類名稱與活存／信用卡的名稱（不含餘額或其他帳目）；照片與錄音只轉交給 Gemini，不會存在伺服器，錄音也不會存在這台裝置。記帳時自動分類規則沒對到的品名，會請 Gemini Decision 從你的分類中挑一個，這時只送出品名與分類名稱（不占每日 AI 次數）；匯入電子發票時按「✨ 用 AI 分類」，只送出店名與分類名稱，不送金額與品項明細。Google AI Studio 的免費方案可能會用這些內容改善 Google 的產品，介意的話請使用付費方案的金鑰。'
    );

  const keyForm = (s: AiStatus) => {
    const form = div('ai-key-form field');
    const keyInput = document.createElement('input');
    keyInput.type = 'password';
    keyInput.id = 'aiKeyInput';
    keyInput.autocomplete = 'off';
    keyInput.placeholder = s.configured ? '貼上新的 Gemini API 金鑰' : '貼上 Gemini API 金鑰（AQ. 或 AIza 開頭）';
    keyInput.setAttribute('aria-label', 'Gemini API 金鑰');
    const modelInput = document.createElement('input');
    modelInput.type = 'text';
    modelInput.id = 'aiModelInput';
    modelInput.autocomplete = 'off';
    modelInput.spellcheck = false;
    modelInput.value = s.model || s.defaultModel;
    modelInput.placeholder = s.defaultModel;
    modelInput.setAttribute('aria-label', 'Gemini 模型名稱');
    const modelLabel = div('ai-field-label', '模型（一般不用改）');
    const link = document.createElement('a');
    link.href = AI_STUDIO_KEY_URL;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.className = 'ai-link';
    link.textContent = '到 Google AI Studio 申請金鑰 ↗';
    const actions = div('ai-actions');
    actions.appendChild(
      button(s.configured ? '儲存' : '驗證並儲存', 'btn btn-primary btn-sm', () => {
        const apiKey = keyInput.value.trim();
        const model = modelInput.value.trim();
        if (!apiKey && !s.configured) {
          showToast('請先貼上 Gemini API 金鑰', 'error');
          return;
        }
        void run(async () => {
          const saved = await saveAiKey(apiKey, model);
          editingKey = false;
          setStatus({ ...s, configured: true, keyHint: saved.keyHint, model: saved.model });
          showToast('Gemini 金鑰已驗證並儲存', 'success');
        });
      })
    );
    if (s.configured) {
      actions.appendChild(
        button('取消', 'btn btn-outline btn-sm', () => {
          editingKey = false;
          render();
        })
      );
    }
    form.appendChild(keyInput);
    form.appendChild(modelLabel);
    form.appendChild(modelInput);
    form.appendChild(link);
    form.appendChild(actions);
    return form;
  };

  const render = () => {
    body.innerHTML = '';
    const s = status;
    if (!s) {
      body.appendChild(note(navigator.onLine === false ? '需要網路連線才能設定 AI 記帳。' : '讀取中…'));
      return;
    }
    if (!s.available) {
      body.appendChild(note('伺服器尚未設定 AI 加密金鑰（AI_KEY_ENCRYPTION_KEY），請管理員依部署說明設定後再試。'));
      return;
    }
    if (!s.configured || editingKey) {
      body.appendChild(keyForm(s));
      body.appendChild(privacy());
      return;
    }
    const info = div('ai-info');
    info.textContent = `已設定金鑰 ••••${s.keyHint || ''}｜模型 ${s.model}｜今天用了 ${s.usedToday} / ${s.dailyLimit} 次`;
    body.appendChild(info);
    const actions = div('ai-actions');
    actions.appendChild(
      button('更換金鑰或模型', 'btn btn-outline btn-sm', () => {
        editingKey = true;
        render();
      })
    );
    actions.appendChild(
      button('刪除金鑰', 'btn btn-outline btn-sm ai-danger', () => {
        if (!window.confirm('刪除後這個帳號就不能用 AI 記帳，確定嗎？')) return;
        void run(async () => {
          await deleteAiKey();
          setStatus({ ...s, configured: false, keyHint: null });
          showToast('已刪除 Gemini 金鑰');
        });
      })
    );
    body.appendChild(actions);
    body.appendChild(privacy());
  };

  render();
  void maybeRefreshAiStatus(true).then(() => {
    if (!busy) render();
  });
  return card;
}

/* ------------------------------------------------------------------ 一句話記帳 */

interface QuickEntryUi {
  sync: () => void;
  focusText: () => void;
  pickPhoto: () => void;
  /** v2.73.0：找功能的「錄音記帳」—— 不自動開始錄音（iOS 要在點擊當下才能開麥克風），只把 🎤 標出來 */
  highlightVoice: () => void;
  attachImage: (blob: Blob) => Promise<void>;
  setText: (text: string, noteText?: string) => void;
  showPhotoPrompt: () => void;
  showNotConfiguredNotice: (detail: string) => void;
}

/** 把一筆草稿帶進下面的記帳表單（跟套用範本一樣），讓使用者改完自己按「記帳」 */
export function fillEntryForm(ctx: UiContext, d: AiDraft): void {
  const chip = document.querySelector<HTMLButtonElement>(`#logTypeChips [data-type="${CSS.escape(d.type)}"]`);
  if (chip) chip.click();
  else ctx.state.logType = d.type;
  ctx.state.logCategory = d.category;
  ctx.state.logCategoryTouched = true;
  ctx.state.logCurrency = d.currency;
  ctx.state.logLinkedAccountId = d.linkedAccountId;
  ctx.state.logLinkedAccountTouched = true;
  el<HTMLInputElement>('dateInput').value = d.date;
  el<HTMLInputElement>('amountInput').value = String(d.amount);
  el<HTMLInputElement>('itemNameInput').value = d.itemName;
  el<HTMLInputElement>('noteInput').value = d.note;
  closeAutocompleteDropdown();
  renderLogCurrencyButtons(ctx);
  syncLogFormTypeAndCurrencyDom(ctx);
  renderLogCategories(ctx);
  renderLogTab(ctx);
  updateFxPreview(ctx);
  updateSavingsPreview(ctx);
}

export function initAiQuickEntry(ctx: UiContext): void {
  const form = document.getElementById('expenseForm');
  if (!form || qe) return;
  const box = div('ai-qe');
  box.id = 'aiQuickEntry';
  box.hidden = true;
  const head = div('ai-qe-head');
  head.appendChild(div('ai-qe-title', '✨ AI 記帳'));
  head.appendChild(div('muted ai-qe-sub', canRecordVoice() ? '打一句話、按 🎤 用說的，或按 📷 拍收據' : '打一句話，或按 📷 拍收據'));
  const bar = div('ai-qe-bar');
  const input = document.createElement('input');
  input.type = 'text';
  input.id = 'aiQuickEntryInput';
  input.className = 'ai-qe-input';
  input.maxLength = AI_TEXT_MAX;
  input.autocomplete = 'off';
  input.enterKeyHint = 'send';
  input.placeholder = '例如：昨天午餐 120、捷運 30';
  input.setAttribute('aria-label', 'AI 一句話記帳');
  // v2.16.0: no `capture`, so phones offer both the camera and the photo library
  const file = document.createElement('input');
  file.type = 'file';
  file.accept = 'image/*';
  file.id = 'aiQuickEntryFile';
  file.hidden = true;
  const photo = button('📷', 'btn btn-outline btn-sm ai-qe-photo-btn', () => file.click());
  photo.id = 'aiQuickEntryPhoto';
  photo.title = '拍收據或選照片';
  photo.setAttribute('aria-label', '拍收據或選照片記帳');
  // v2.73.0（Pkg V1）：錄音記帳。startVoice 必須直接在點擊事件裡呼叫（iOS 的麥克風權限要求）
  const mic = button('🎤', 'btn btn-outline btn-sm ai-qe-voice-btn', () => void startVoice());
  mic.id = 'aiQuickEntryVoice';
  mic.title = '用說的記帳（最長 20 秒）';
  mic.setAttribute('aria-label', '錄音記帳');
  mic.hidden = !canRecordVoice();
  const go = button('解析', 'btn btn-primary btn-sm ai-qe-go', () => void parse());
  go.id = 'aiQuickEntryGo';
  bar.appendChild(input);
  bar.appendChild(photo);
  bar.appendChild(mic);
  bar.appendChild(go);
  bar.appendChild(file);
  const recBar = div('ai-qe-rec');
  recBar.id = 'aiQuickEntryRecBar';
  recBar.hidden = true;
  const recDot = div('ai-qe-rec-dot');
  recDot.setAttribute('aria-hidden', 'true');
  const recTime = div('tnum ai-qe-rec-time');
  recTime.id = 'aiQuickEntryRecTime';
  recTime.setAttribute('role', 'timer');
  const recCancel = button('取消', 'btn btn-outline btn-sm', () => cancelVoice());
  recCancel.id = 'aiQuickEntryRecCancel';
  const recDone = button('完成', 'btn btn-primary btn-sm', () => void finishVoice());
  recDone.id = 'aiQuickEntryRecDone';
  recBar.appendChild(recDot);
  recBar.appendChild(div('ai-qe-rec-label', '錄音中'));
  recBar.appendChild(recTime);
  recBar.appendChild(recCancel);
  recBar.appendChild(recDone);
  const heardBox = div('ai-qe-heard');
  heardBox.id = 'aiQuickEntryHeard';
  heardBox.hidden = true;
  const photoPrompt = div('ai-qe-photo-prompt');
  photoPrompt.id = 'aiQuickEntryPhotoPrompt';
  photoPrompt.hidden = true;
  const thumb = div('ai-qe-thumb');
  thumb.id = 'aiQuickEntryThumb';
  thumb.hidden = true;
  const hint = div('muted ai-qe-hint');
  const list = div('ai-qe-list');
  list.id = 'aiQuickEntryList';
  box.appendChild(head);
  box.appendChild(bar);
  box.appendChild(recBar);
  box.appendChild(photoPrompt);
  box.appendChild(thumb);
  box.appendChild(hint);
  box.appendChild(heardBox);
  box.appendChild(list);
  form.insertBefore(box, form.firstChild);
  const tipSlot = div('ai-qe-tip-slot');
  tipSlot.id = 'aiQuickEntryTip';
  form.insertBefore(tipSlot, box);

  let drafts: AiDraft[] = [];
  /** 解析當下帳本的活存與信用卡（預覽卡上換連動帳戶用） */
  let draftAccounts: AiDraftAccount[] = [];
  /** 解析當下帳本的各類型分類（草稿就地編輯用） */
  let draftCategories: Record<string, string[]> = {};
  const warrantyEditors = new WeakMap<AiDraft, Editor>();
  const draftRuleHits = new WeakMap<AiDraft, CategoryRule>();
  interface PendingDraftEdit {
    itemName: string;
    amount: string;
    currency: string;
    type: string;
    category: string;
    date: string;
    note: string;
  }
  const editingDrafts = new WeakSet<AiDraft>();
  const pendingEdits = new WeakMap<AiDraft, PendingDraftEdit>();
  let draftScope: { engine: UiContext['engine']; ledgerId: string } | undefined;
  const currentScope = () => ({ engine: ctx.engine, ledgerId: ctx.state.activeLedgerId });
  const sameScope = (scope: typeof draftScope) =>
    scope?.engine === ctx.engine && scope.ledgerId === ctx.state.activeLedgerId;
  const removeDraft = (draft: AiDraft) => {
    editingDrafts.delete(draft);
    pendingEdits.delete(draft);
    const index = drafts.indexOf(draft);
    if (index >= 0) drafts.splice(index, 1);
  };
  let busy = false;
  /** photo waiting to be read (kept after a failed try so 解析 can retry) */
  let image: PreparedImage | null = null;
  /** photo the current drafts came from, shown small as a reference */
  let refImage: PreparedImage | null = null;
  /** v2.73.0：錄音中 */
  let recording: VoiceRecording | null = null;
  /** v2.73.0：AI 聽到的內容（最近一次錄音記帳） */
  let heard = '';
  /** 聽到了但沒有草稿：「AI 聽到」要留著讓使用者「改這句」 */
  let heardWithoutDrafts = false;

  const fmtSec = (ms: number) => `0:${String(Math.floor(ms / 1000)).padStart(2, '0')}`;

  function showRecBar(on: boolean): void {
    recBar.hidden = !on;
    bar.hidden = on;
    if (on) recTime.textContent = `${fmtSec(0)} / ${fmtSec(VOICE_MAX_MS)}`;
  }

  function renderHeard(): void {
    heardBox.innerHTML = '';
    heardBox.hidden = !heard;
    if (!heard) return;
    heardBox.appendChild(div('ai-qe-heard-text', `✨ AI 聽到：「${heard}」`));
    const edit = button('改這句', 'btn btn-outline btn-sm', () => {
      input.value = heard.slice(0, AI_TEXT_MAX);
      heard = '';
      renderHeard();
      hint.textContent = '改好後按「解析」。';
      input.focus();
    });
    edit.id = 'aiQuickEntryHeardEdit';
    heardBox.appendChild(edit);
  }

  /** 錄音中切到別的分頁、關掉面板或 App 進入背景：直接放棄，不送出 */
  function cancelVoice(): void {
    const rec = recording;
    recording = null;
    rec?.cancel();
    showRecBar(false);
  }

  async function startVoice(): Promise<void> {
    if (busy || recording) return;
    if (image) {
      showToast('請先解析或移除照片，再用錄音記帳', 'error');
      return;
    }
    if (navigator.onLine === false) {
      showToast('需要網路連線才能使用 AI 記帳', 'error');
      return;
    }
    hidePhotoPrompt();
    mic.classList.remove('feature-flash');
    try {
      recording = await startVoiceRecording({
        onTick: (ms, level) => {
          if (box.hidden || box.getClientRects().length === 0) {
            cancelVoice();
            return;
          }
          recTime.textContent = `${fmtSec(ms)} / ${fmtSec(VOICE_MAX_MS)}`;
          recTime.classList.toggle('is-ending', VOICE_MAX_MS - ms <= 5000);
          recDot.style.transform = `scale(${1 + level * 0.8})`;
        },
        onAutoStop: () => void finishVoice(),
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : '無法開始錄音', 'error');
      if (err instanceof VoicePermissionError) hint.textContent = '也可以點輸入框，用鍵盤上的 🎤 聽寫。';
      return;
    }
    heard = '';
    renderHeard();
    hint.textContent = '說完按「完成」，例如「今天早餐紅茶 30」。';
    showRecBar(true);
  }

  async function finishVoice(): Promise<void> {
    const rec = recording;
    if (!rec) return;
    recording = null;
    showRecBar(false);
    setBusy(true, '處理錄音中…');
    try {
      const blob = await rec.stop();
      if (!blob) {
        setBusy(false, '錄音太短了，按 🎤 再說一次。');
        return;
      }
      const wav = await prepareVoiceWav(blob);
      if (!wav) {
        setBusy(false, '沒有錄到聲音，請靠近一點再說一次。');
        return;
      }
      setBusy(false, '');
      await parse({ audio: { mimeType: 'audio/wav', data: wav.data } });
    } catch (err) {
      setBusy(false, '');
      showToast(err instanceof Error ? err.message : '錄音處理失敗，請再試一次', 'error');
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && recording) cancelVoice();
  });

  function hidePhotoPrompt(): void {
    photoPrompt.hidden = true;
    photoPrompt.innerHTML = '';
  }

  function renderThumb(): void {
    thumb.innerHTML = '';
    const shown = image || (drafts.length ? refImage : null);
    thumb.hidden = !shown;
    if (!shown) return;
    const img = document.createElement('img');
    img.src = shown.previewUrl;
    img.alt = '收據照片';
    thumb.appendChild(img);
    thumb.appendChild(div('muted ai-qe-thumb-text', image ? '照片待解析，可在上面補充說明（例如「用玉山卡」「分開記」）' : '草稿來自這張照片'));
    if (image) {
      const x = button('✕', 'btn btn-outline btn-sm ai-qe-thumb-x', () => {
        image = null;
        renderThumb();
      });
      x.setAttribute('aria-label', '移除照片');
      thumb.appendChild(x);
    }
  }

  async function attachImage(blob: Blob): Promise<void> {
    if (busy) return;
    hidePhotoPrompt();
    setBusy(true, '處理照片中…');
    try {
      const prepared = await prepareReceiptImage(blob);
      image = prepared;
      setBusy(false, '');
      renderThumb();
      await parse();
    } catch (err) {
      setBusy(false, '');
      showToast(err instanceof Error ? err.message : '照片讀取失敗', 'error');
    }
  }

  file.addEventListener('change', () => {
    const f = file.files?.[0];
    file.value = '';
    if (!f || busy) return;
    void attachImage(f);
  });

  // Enter here must not submit the entry form below
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      void parse();
    }
  });

  const setBusy = (on: boolean, text = '') => {
    busy = on;
    input.disabled = on;
    go.disabled = on;
    photo.disabled = on;
    mic.disabled = on;
    go.textContent = on ? '處理中…' : '解析';
    list.inert = on;
    hint.textContent = text;
  };

  async function parse(opts: { audio?: AiQuickEntryAudio } = {}): Promise<void> {
    const text = input.value.trim();
    const sentAudio = opts.audio;
    if ((!text && !image && !sentAudio) || busy) return;
    if (navigator.onLine === false) {
      showToast('需要網路連線才能使用 AI 記帳', 'error');
      return;
    }
    const sentImage = sentAudio ? null : image;
    const scope = currentScope();
    heard = '';
    renderHeard();
    setBusy(
      true,
      sentImage ? 'AI 正在看照片，大約 5～15 秒…' : sentAudio ? 'AI 正在聽，通常幾秒鐘…' : 'AI 解析中，通常幾秒鐘…'
    );
    try {
      const fc = buildAiFormContext(ctx);
      const res = await requestQuickEntry(
        text,
        fc.request,
        sentImage
          ? { image: { mimeType: sentImage.mimeType, data: sentImage.data } }
          : sentAudio
            ? { audio: sentAudio }
            : undefined
      );
      if (status) status = { ...status, usedToday: res.usedToday, dailyLimit: res.dailyLimit };
      if (!sameScope(scope)) {
        setBusy(false, '帳本已切換，請在目前帳本重新解析。');
        drafts = [];
        image = null;
        refImage = null;
        renderList();
        return;
      }
      draftScope = scope;
      draftAccounts = fc.accounts;
      draftCategories = fc.request.categoriesByType;
      drafts = normalizeAiDrafts(res.entries, {
        today: fc.request.today,
        categoriesByType: fc.request.categoriesByType,
        accounts: fc.accounts,
        defaultAccountId: fc.defaultAccountId,
      });
      // v2.50.0: 規則優先於 AI 分類；符合時覆蓋分類／品名並在草稿卡顯示 📌
      const rules = ctx.engine.getSnapshot().settings.categoryRules || [];
      if (rules.length > 0) {
        for (const d of drafts) {
          const hit = matchCategoryRule(
            rules,
            { itemName: d.itemName, note: d.note, type: d.split ? CASHFLOW_TYPES.DAILY_EXPENSE : d.type },
            fc.request.categoriesByType
          );
          if (hit) {
            d.type = hit.type;
            d.category = hit.category;
            d.itemName = hit.itemName;
            draftRuleHits.set(d, hit.rule);
          }
        }
      }
      if (drafts.some((draft) => draft.suggestedMemo)) {
        await warrantyEditorModule.load().catch(() => undefined);
        if (!sameScope(scope)) {
          drafts = [];
          image = null;
          refImage = null;
          setBusy(false, '帳本已切換，請在目前帳本重新解析。');
          renderList();
          return;
        }
      }
      // v2.73.0：錄音記帳顯示 AI 聽到的內容，聽錯時可以按「改這句」
      heard = sentAudio ? res.heard || '' : '';
      heardWithoutDrafts = Boolean(heard) && !drafts.length;
      renderHeard();
      if (!drafts.length) {
        setBusy(
          false,
          sentImage
            ? '照片裡看不出收支，請拍清楚一點（整張收據、避免反光）再試。'
            : sentAudio
              ? heard
                ? '聽到了，但看不出要記什麼。可以按「改這句」修改後再解析。'
                : '沒聽清楚，請按 🎤 再說一次，或改用打字。'
              : '看不出要記哪些收支，換個說法試試（例如「午餐 120」）。'
        );
      } else {
        setBusy(false, `解析出 ${drafts.length} 筆，點品項或金額可直接修改，確認後按「全部記帳」。`);
        input.value = '';
      }
      // the photo has been read (even if nothing was found): don't send it again with the next sentence
      image = null;
      refImage = drafts.length ? sentImage : null;
    } catch (err) {
      setBusy(false, '');
      showToast(err instanceof Error ? err.message : 'AI 記帳失敗', 'error');
    }
    renderList();
  }

  const accountName = (id: string | null): string => {
    if (!id) return '';
    const snap = ctx.engine.getSnapshot();
    return snap.assetItems.find((a) => a.id === id)?.itemName || '';
  };

  function getCategoriesByType(): Record<string, string[]> {
    if (Object.keys(draftCategories).length) return draftCategories;
    draftCategories = buildAiFormContext(ctx).request.categoriesByType;
    return draftCategories;
  }

  function getPendingEdit(d: AiDraft): PendingDraftEdit {
    let pending = pendingEdits.get(d);
    if (!pending) {
      pending = {
        itemName: d.itemName,
        amount: String(d.amount),
        currency: d.currency,
        type: d.type,
        category: d.category,
        date: d.date,
        note: d.note,
      };
      pendingEdits.set(d, pending);
    }
    return pending;
  }

  function getTypeOptions(currentType: string): string[] {
    const out = [...QUICK_ENTRY_TYPES];
    for (const t of ALL_CASHFLOW_TYPES) {
      if (!out.includes(t)) out.push(t);
    }
    if (currentType && !out.includes(currentType)) out.unshift(currentType);
    return out;
  }

  function getCurrencyOptions(currentCurrency: string): string[] {
    const enabled = normalizeEnabledCurrencies(ctx.engine.getSnapshot().settings.enabledCurrencies);
    const out = [...enabled];
    for (const c of CURRENCIES) {
      if (!out.includes(c)) out.push(c);
    }
    if (currentCurrency && !out.includes(currentCurrency)) out.unshift(currentCurrency);
    return out;
  }

  function focusDraftField(draftIndex: number, field: AiDraftEditField, selectText = false): void {
    const target = list.querySelector(
      `[data-ai-draft="${draftIndex}"] [data-draft-field="${field}"]`
    ) as HTMLInputElement | HTMLSelectElement | null;
    if (!target) return;
    target.focus();
    if (selectText && target instanceof HTMLInputElement && (target.type === 'text' || target.type === 'number')) {
      target.select();
    }
  }

  function openSplitDraftModal(d: AiDraft, warranty: Editor | undefined): void {
    if (!d.split) return;
    let selectedWarranty;
    try {
      selectedWarranty = warranty?.read();
    } catch (error) {
      showToast(error instanceof Error ? error.message : '請確認保固資料', 'error');
      return;
    }
    // the entry form has no split fields: open the 拆帳 form with this draft instead
    openCreateSplitModal(ctx, {
      date: d.date,
      itemName: d.itemName,
      category: d.category,
      currency: d.currency,
      total: d.amount,
      myShare: d.split.myShare,
      participants: d.split.participants,
      sourceAccountId: d.linkedAccountId,
      note: d.note,
    }, async (cashflow, engine) => {
      removeDraft(d);
      renderList();
      if (!drafts.length) hint.textContent = '';
      return saveWarrantyMemo(engine, cashflow, selectedWarranty);
    });
  }

  function startEditDraft(
    d: AiDraft,
    draftIndex: number,
    warranty: Editor | undefined,
    focusField: AiDraftEditField = 'itemName'
  ): void {
    if (busy || form!.dataset.submitting === '1' || !ensureDraftScope()) return;
    if (d.split) {
      openSplitDraftModal(d, warranty);
      return;
    }
    editingDrafts.add(d);
    getPendingEdit(d);
    renderList();
    focusDraftField(draftIndex, focusField, focusField === 'itemName' || focusField === 'amount');
  }

  function commitDraftEdit(d: AiDraft, draftIndex: number): boolean {
    const pending = pendingEdits.get(d);
    if (!pending) {
      editingDrafts.delete(d);
      return true;
    }
    const res = applyAiDraftEdit(d, pending, getCategoriesByType());
    if (!res.ok) {
      showToast(res.error, 'error');
      focusDraftField(draftIndex, res.field, res.field === 'amount' || res.field === 'itemName');
      return false;
    }
    const changedClassification = res.draft.type !== d.type || res.draft.category !== d.category;
    Object.assign(d, res.draft);
    if (changedClassification) draftRuleHits.delete(d);
    editingDrafts.delete(d);
    pendingEdits.delete(d);
    return true;
  }

  function commitAllOpenEdits(): boolean {
    for (let i = 0; i < drafts.length; i++) {
      if (editingDrafts.has(drafts[i]) && !commitDraftEdit(drafts[i], i)) {
        return false;
      }
    }
    return true;
  }

  function createEditButton(label: string, onClick: () => void): HTMLButtonElement {
    const btn = button('', 'btn btn-sm ai-edit-btn', onClick);
    const icon = document.createElement('span');
    icon.className = 'ai-edit-btn-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = '✎';
    const text = document.createElement('span');
    text.textContent = label;
    btn.appendChild(icon);
    btn.appendChild(text);
    return btn;
  }

  function createEditField(labelText: string, control: HTMLInputElement | HTMLSelectElement, field: AiDraftEditField): HTMLElement {
    const wrap = document.createElement('label');
    wrap.className = 'ai-draft-edit-field';
    const caption = document.createElement('span');
    caption.className = 'ai-draft-edit-label';
    caption.textContent = labelText;
    control.dataset.draftField = field;
    wrap.appendChild(caption);
    wrap.appendChild(control);
    return wrap;
  }

  function renderInlineEditor(d: AiDraft, draftIndex: number): HTMLElement {
    const pending = getPendingEdit(d);
    const categoriesMap = getCategoriesByType();
    const editor = div('ai-draft-edit');

    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.maxLength = 80;
    nameInput.placeholder = '留空則同分類';
    nameInput.value = pending.itemName;
    nameInput.setAttribute('aria-label', '項目名稱');
    nameInput.addEventListener('input', () => {
      pending.itemName = nameInput.value;
    });

    const amountInput = document.createElement('input');
    amountInput.type = 'number';
    amountInput.inputMode = 'decimal';
    amountInput.step = 'any';
    // No native `min`: this editor sits inside #expenseForm, and an invalid draft would block that form's own submit.
    // applyAiDraftEdit validates the amount when the edit is committed.
    amountInput.className = 'tnum';
    amountInput.placeholder = '0';
    amountInput.value = pending.amount;
    amountInput.setAttribute('aria-label', '金額');
    amountInput.addEventListener('input', () => {
      pending.amount = amountInput.value;
    });

    const currencySelect = document.createElement('select');
    currencySelect.setAttribute('aria-label', '幣別');
    for (const c of getCurrencyOptions(pending.currency)) {
      const opt = document.createElement('option');
      opt.value = c;
      opt.textContent = c;
      currencySelect.appendChild(opt);
    }
    currencySelect.value = pending.currency;
    currencySelect.addEventListener('change', () => {
      pending.currency = currencySelect.value;
    });

    const typeSelect = document.createElement('select');
    typeSelect.setAttribute('aria-label', '收支類型');
    for (const t of getTypeOptions(pending.type)) {
      const opt = document.createElement('option');
      opt.value = t;
      opt.textContent = t;
      typeSelect.appendChild(opt);
    }
    typeSelect.value = pending.type;

    const categorySelect = document.createElement('select');
    categorySelect.setAttribute('aria-label', '分類');
    const populateCategories = (type: string, current: string) => {
      categorySelect.innerHTML = '';
      const options = resolveAiDraftCategories(type, categoriesMap, current);
      for (const cat of options) {
        const opt = document.createElement('option');
        opt.value = cat;
        opt.textContent = cat;
        categorySelect.appendChild(opt);
      }
      const next = options.includes(current)
        ? current
        : options.includes('其他')
          ? '其他'
          : options[0] || '其他';
      categorySelect.value = next;
      pending.category = next;
    };
    populateCategories(pending.type, pending.category);

    typeSelect.addEventListener('change', () => {
      pending.type = typeSelect.value;
      const allowed = categoriesMap[pending.type] || ['其他'];
      const keep = allowed.includes(pending.category)
        ? pending.category
        : allowed.includes('其他')
          ? '其他'
          : allowed[0] || '其他';
      populateCategories(pending.type, keep);
    });
    categorySelect.addEventListener('change', () => {
      pending.category = categorySelect.value;
    });

    const dateInput = document.createElement('input');
    dateInput.type = 'date';
    dateInput.className = 'tnum';
    dateInput.value = pending.date;
    dateInput.setAttribute('aria-label', '日期');
    dateInput.addEventListener('change', () => {
      pending.date = dateInput.value;
    });
    dateInput.addEventListener('input', () => {
      pending.date = dateInput.value;
    });

    const noteInput = document.createElement('input');
    noteInput.type = 'text';
    noteInput.maxLength = 200;
    noteInput.placeholder = '選填';
    noteInput.value = pending.note;
    noteInput.setAttribute('aria-label', '備註');
    noteInput.addEventListener('input', () => {
      pending.note = noteInput.value;
    });

    editor.appendChild(createEditField('項目名稱', nameInput, 'itemName'));

    const moneyRow = div('ai-draft-edit-row ai-draft-edit-money');
    moneyRow.appendChild(createEditField('金額', amountInput, 'amount'));
    moneyRow.appendChild(createEditField('幣別', currencySelect, 'currency'));
    editor.appendChild(moneyRow);

    const kindRow = div('ai-draft-edit-row');
    kindRow.appendChild(createEditField('類型', typeSelect, 'type'));
    kindRow.appendChild(createEditField('分類', categorySelect, 'category'));
    editor.appendChild(kindRow);

    const detailRow = div('ai-draft-edit-row');
    detailRow.appendChild(createEditField('日期', dateInput, 'date'));
    detailRow.appendChild(createEditField('備註', noteInput, 'note'));
    editor.appendChild(detailRow);

    // Enter inside inline edit commits the draft instead of submitting #expenseForm
    editor.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        e.stopPropagation();
        if (commitDraftEdit(d, draftIndex)) renderList();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        editingDrafts.delete(d);
        pendingEdits.delete(d);
        renderList();
      }
    });

    return editor;
  }

  function renderAccountChips(d: AiDraft): HTMLElement | null {
    // 拆帳只能從活存扣款，信用卡不列出
    const options = draftAccounts.filter((a) => !d.split || a.kind === '活存');
    if (!options.length) return null;
    const row = div('ai-draft-accounts');
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', `「${d.itemName}」的連動帳戶`);
    const choices: Array<{ id: string | null; label: string }> = [
      ...options.map((a) => ({ id: a.id, label: a.kind === '信用卡' ? `💳 ${a.name}` : a.name })),
      { id: null, label: '不連動' },
    ];
    // 拆帳選到信用卡時實際不會連動（存檔只取活存），顯示為「不連動」
    const current = options.some((a) => a.id === d.linkedAccountId) ? d.linkedAccountId : null;
    for (const choice of choices) {
      const active = current === choice.id;
      const chip = button(choice.label, 'chip-btn sm' + (active ? ' active' : ''), () => {
        if (busy || current === choice.id) return;
        d.linkedAccountId = choice.id;
        d.warnings = d.warnings.filter((w) => !w.startsWith('找不到帳戶'));
        if (d.split) d.warnings = d.warnings.filter((w) => w !== AI_SPLIT_CARD_WARNING);
        renderList();
      });
      chip.setAttribute('aria-pressed', String(active));
      chip.dataset.accountChoice = choice.id ?? 'none';
      row.appendChild(chip);
    }
    return row;
  }

  function renderList(): void {
    list.innerHTML = '';
    renderThumb();
    // 草稿都記好或清掉了：「AI 聽到」也一起收掉（沒有草稿、只有聽到的內容時保留，讓使用者能「改這句」）
    if (!drafts.length && heard && !heardWithoutDrafts) {
      heard = '';
      renderHeard();
    }
    if (!drafts.length) return;
    drafts.forEach((d, i) => {
      const card = div('ai-draft');
      card.dataset.aiDraft = String(i);
      let warranty = warrantyEditors.get(d);
      if (!warranty && d.suggestedMemo) {
        warranty = warrantyEditorModule.current()?.createWarrantyEditor(d.suggestedMemo, d.itemName);
        if (warranty) warrantyEditors.set(d, warranty);
      }
      const isEditing = !d.split && editingDrafts.has(d);
      if (isEditing) {
        card.classList.add('is-editing');
        card.appendChild(renderInlineEditor(d, i));
        const accountChips = renderAccountChips(d);
        if (accountChips) card.appendChild(accountChips);
        for (const w of d.warnings) card.appendChild(div('ai-draft-warn', `⚠ ${w}`));
        if (warranty) card.appendChild(warranty.element);
        const actions = div('ai-draft-actions');
        actions.appendChild(
          button('完成', 'btn btn-primary btn-sm', () => {
            if (busy) return;
            if (commitDraftEdit(d, i)) renderList();
          })
        );
        actions.appendChild(
          button('取消', 'btn btn-outline btn-sm', () => {
            if (busy) return;
            editingDrafts.delete(d);
            pendingEdits.delete(d);
            renderList();
          })
        );
        actions.appendChild(
          button('帶入表單', 'btn btn-outline btn-sm ai-draft-fill-btn', () => {
            if (busy || form!.dataset.submitting === '1' || !ensureDraftScope()) return;
            if (!commitDraftEdit(d, i)) return;
            fillEntryForm(ctx, d);
            attachManualWarranty(ctx, warranty);
            removeDraft(d);
            renderList();
            hint.textContent = '已帶入下方表單，改好後按「記帳」。';
            const amt = el<HTMLInputElement>('amountInput');
            amt.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
            amt.focus();
          })
        );
        card.appendChild(actions);
        list.appendChild(card);
        return;
      }

      const top = div('ai-draft-top');
      const matchedRule = draftRuleHits.get(d);
      const typeLabel = matchedRule ? `📌 ${d.type}・${d.category}` : `${d.type}・${d.category}`;
      const typeBtn = button(typeLabel, 'ai-draft-type ai-draft-tap', () =>
        startEditDraft(d, i, warranty, 'category')
      );
      if (matchedRule) {
        typeBtn.title = `依自動分類規則「${matchedRule.keyword}」`;
        typeBtn.dataset.ruleMatched = matchedRule.id;
      }
      typeBtn.setAttribute('aria-label', d.split ? '編輯拆帳' : '修改類型與分類');
      const dateBtn = button(d.date.slice(5).replace('-', '/'), 'ai-draft-date ai-draft-tap', () =>
        startEditDraft(d, i, warranty, 'date')
      );
      dateBtn.setAttribute('aria-label', d.split ? '編輯拆帳' : '修改日期');
      top.appendChild(typeBtn);
      top.appendChild(dateBtn);

      const mid = div('ai-draft-mid');
      const nameBtn = button('', 'ai-draft-name ai-draft-tap', () => startEditDraft(d, i, warranty, 'itemName'));
      nameBtn.setAttribute('aria-label', d.split ? `編輯拆帳「${d.itemName}」` : `修改項目名稱「${d.itemName}」`);
      const nameText = document.createElement('span');
      nameText.textContent = d.itemName;
      const editCue = document.createElement('span');
      editCue.className = 'ai-draft-edit-cue';
      editCue.setAttribute('aria-hidden', 'true');
      editCue.textContent = '✎';
      nameBtn.appendChild(nameText);
      nameBtn.appendChild(editCue);

      const amountBtn = button(
        formatCurrencyRaw(d.amount, d.currency, ctx.state.masked),
        'ai-draft-amount tnum ai-draft-tap',
        () => startEditDraft(d, i, warranty, 'amount')
      );
      amountBtn.setAttribute('aria-label', d.split ? '編輯拆帳金額' : '修改金額');
      mid.appendChild(nameBtn);
      mid.appendChild(amountBtn);
      card.appendChild(top);
      card.appendChild(mid);
      // v2.37.0: 有帳戶可選時，在預覽卡上直接選連動帳戶；沒有帳戶時照舊只顯示名稱
      const accountChips = renderAccountChips(d);
      const meta = [accountChips ? '' : accountName(d.linkedAccountId), d.note].filter(Boolean).join('・');
      if (meta) card.appendChild(div('ai-draft-meta muted', meta));
      if (accountChips) card.appendChild(accountChips);
      if (d.split) {
        const money = (n: number) => formatCurrencyRaw(n, d.currency, ctx.state.masked);
        const others = d.split.participants.map((p) => `${p.name} ${money(p.amount)}`);
        const label =
          d.split.myShare === 0
            ? `幫忙代墊：${others.join('・')}`
            : `${d.split.equal ? `${others.length + 1} 人均分` : '拆帳'}：${[`我 ${money(d.split.myShare)}`, ...others].join('・')}`;
        const line = div('ai-draft-split', `🤝 ${label}`);
        card.appendChild(line);
      }
      for (const w of d.warnings) card.appendChild(div('ai-draft-warn', `⚠ ${w}`));
      if (warranty) card.appendChild(warranty.element);
      if (drafts.length > 1) {
        const actions = div('ai-draft-actions');
        actions.appendChild(createEditButton('編輯', () => startEditDraft(d, i, warranty, 'itemName')));
        actions.appendChild(
          button('移除', 'btn btn-outline btn-sm', () => {
            if (busy) return;
            removeDraft(d);
            renderList();
            if (!drafts.length) hint.textContent = '';
          })
        );
        card.appendChild(actions);
      }
      list.appendChild(card);
    });
    const footer = div('ai-qe-footer');
    const saveAll = button(`全部記帳（${drafts.length} 筆）`, 'btn btn-primary btn-sm', () => void saveAllDrafts());
    saveAll.id = 'aiQuickEntrySaveAll';
    footer.appendChild(saveAll);
    const anyEditing = drafts.some((d) => !d.split && editingDrafts.has(d));
    const footerEdit = anyEditing
      ? button('完成編輯', 'btn btn-sm ai-edit-btn is-active', () => {
          if (busy) return;
          if (commitAllOpenEdits()) renderList();
        })
      : createEditButton('編輯', () => {
          if (busy || form!.dataset.submitting === '1' || !ensureDraftScope()) return;
          if (drafts.length === 1) {
            startEditDraft(drafts[0], 0, warrantyEditors.get(drafts[0]), 'itemName');
            return;
          }
          const firstInlineIdx = drafts.findIndex((d) => !d.split);
          if (firstInlineIdx < 0) {
            startEditDraft(drafts[0], 0, warrantyEditors.get(drafts[0]), 'itemName');
            return;
          }
          for (const d of drafts) {
            if (!d.split) {
              editingDrafts.add(d);
              getPendingEdit(d);
            }
          }
          renderList();
          focusDraftField(firstInlineIdx, 'itemName', true);
        });
    footerEdit.id = 'aiQuickEntryEdit';
    footer.appendChild(footerEdit);
    footer.appendChild(
      button('清除', 'btn btn-outline btn-sm', () => {
        if (busy) return;
        drafts = [];
        hint.textContent = '';
        renderList();
      })
    );
    list.appendChild(footer);
  }

  function ensureDraftScope(): boolean {
    if (sameScope(draftScope)) return true;
    showToast('帳本已切換，請在目前帳本重新解析。', 'error');
    return false;
  }

  async function saveAllDrafts(): Promise<void> {
    if (busy || form!.dataset.submitting === '1' || !drafts.length || !ensureDraftScope()) return;
    const hadOpenEdits = drafts.some((draft) => editingDrafts.has(draft));
    if (!commitAllOpenEdits()) return;
    if (hadOpenEdits) renderList();
    let todo;
    try {
      todo = drafts.map((draft) => ({ draft, warranty: warrantyEditors.get(draft)?.read() }));
    } catch (error) {
      showToast(error instanceof Error ? error.message : '請確認保固資料', 'error');
      return;
    }

    setBusy(true, '儲存草稿中…');
    const { engine, ledgerId } = currentScope();
    let saved = 0;
    let splits = 0;
    let lastType = '';
    const memoFailures = new Set<string>();
    let entryError = '';
    const snap = engine.getSnapshot();
    const isSavings = (id: string | null) =>
      Boolean(id && snap.assetItems.some((a) => a.id === id && !a.deletedAt && a.isLinkedSavings));
    try {
      for (const { draft: d, warranty } of todo) {
        if (!sameScope({ engine, ledgerId })) throw new Error('帳本已切換，請在目前帳本重新解析。');
        let cashflow;
        if (d.split) {
          const result = await engine.createSplitExpense({
            date: d.date,
            itemName: d.itemName,
            category: d.category,
            currency: d.currency,
            myShareAmount: d.split.myShare,
            participants: d.split.participants.map((p) => ({ counterparty: p.name, amount: p.amount })),
            sourceAccountId: isSavings(d.linkedAccountId) ? d.linkedAccountId : null,
            ledgerId,
            note: d.note,
          });
          cashflow = result.cashflow;
          splits++;
        } else {
          cashflow = await engine.addCashFlow({
            date: d.date,
            type: d.type,
            category: d.category,
            itemName: d.itemName,
            amount: d.amount,
            currency: d.currency,
            note: d.note,
            linkedAccountId: d.linkedAccountId,
            ledgerId,
            source: '手機記帳',
          });
        }
        saved++;
        lastType = d.type;
        removeDraft(d);
        const memoWarning = await saveWarrantyMemo(engine, cashflow, warranty);
        if (memoWarning) memoFailures.add(memoWarning);
      }
    } catch (err) {
      entryError = err instanceof Error ? err.message : '寫入失敗';
    } finally {
      setBusy(false);
    }
    renderList();
    if (saved && sameScope({ engine, ledgerId })) {
      if (!drafts.length) form!.dispatchEvent(new CustomEvent('finance:entry-saved'));
      petOnEntrySaved(lastType);
      ctx.scheduleSync();
    }
    const savedMessage = saved ? `已記帳 ${saved} 筆${splits ? `（含 ${splits} 筆拆帳）` : ''}` : '';
    const warning = [entryError, ...memoFailures].filter(Boolean).join('。');
    if (saved && drafts.length) hint.textContent = `${savedMessage}，剩下的請修正後再試。`;
    showToast([savedMessage, warning].filter(Boolean).join('。'), warning ? 'error' : 'success');
  }

  qe = {
    focusText: () => input.focus(),
    pickPhoto: () => {
      if (!busy) file.click();
    },
    highlightVoice: () => {
      if (mic.hidden) {
        input.focus();
        return;
      }
      hint.textContent = '按 🎤 開始說，例如「今天早餐紅茶 30」。';
      mic.classList.remove('feature-flash');
      void mic.offsetWidth;
      mic.classList.add('feature-flash');
      window.setTimeout(() => mic.classList.remove('feature-flash'), 2000);
    },
    attachImage,
    setText: (text: string, noteText?: string) => {
      hidePhotoPrompt();
      input.value = text.slice(0, AI_TEXT_MAX);
      if (noteText) hint.textContent = noteText;
    },
    showPhotoPrompt: () => {
      photoPrompt.innerHTML = '';
      const pickBtn = button('📷 選擇照片或拍收據', 'btn btn-primary ai-qe-photo-cta', () => {
        hidePhotoPrompt();
        if (!busy) file.click();
      });
      pickBtn.id = 'aiQuickEntryPickPhotoCta';
      const closeBtn = button('關閉', 'btn btn-outline btn-sm', () => hidePhotoPrompt());
      photoPrompt.appendChild(pickBtn);
      photoPrompt.appendChild(closeBtn);
      photoPrompt.hidden = false;
    },
    showNotConfiguredNotice: (detail: string) => {
      tipSlot.innerHTML = '';
      tipSlot.appendChild(buildSetupTip('✨ AI 記帳尚未設定', detail, false));
    },
    sync: () => {
      const show = isAiQuickEntryReady();
      box.hidden = !show;
      tipSlot.innerHTML = '';
      if (setupTipVisible()) tipSlot.appendChild(buildSetupTip());
      if (!show) {
        cancelVoice();
        heard = '';
        renderHeard();
        hidePhotoPrompt();
        drafts = [];
        image = null;
        refImage = null;
        renderList();
        hint.textContent = '';
      }
    },
  };
  qe.sync();
  window.addEventListener('online', () => void maybeRefreshAiStatus(true));
  // first check once the app has had a moment to sign in
  window.setTimeout(() => void maybeRefreshAiStatus(), 1500);
}
