/**
 * v2.15.0: AI 一句話記帳的畫面。
 *
 * - 設定裡的「AI 記帳（Gemini）」卡片：輸入／更換／刪除自己的 Gemini 金鑰、模型名稱、今天用了幾次。
 * - 記帳表單最上方的一句話輸入框（經典版的記帳頁與簡潔版的「記一筆」面板共用同一個表單）：
 *   送出後顯示預覽卡，可以逐筆「編輯」（帶進下面的表單）或「移除」，按「全部記帳」才寫入。
 *   只有這個帳號設定了金鑰才會出現。
 * - v2.16.0 拍照記帳：輸入框旁的相機按鈕可以拍收據／發票或選付款截圖，縮小後連同輸入框的文字（補充說明）
 *   一起交給 AI，一樣先出草稿再確認。
 * - v2.17.0 AI 拆帳：「跟小明、阿華吃燒肉 3600 均分」會出現 🤝 拆帳草稿；寫入時走跟手動拆帳一樣的
 *   createSplitExpense（自己的部分記成消費、其他人記成代墊應收），「編輯」打開拆帳表單並帶入草稿。
 * - v2.16.0 入口：簡潔版首頁有「✨ 說一句話記帳／📷」列，小平安選單有「AI 記帳」「拍收據記帳」；
 *   伺服器開了 AI 但這個帳號還沒設定金鑰時，首頁與記帳表單上方顯示一次「去設定」提示（可關閉）。
 */
import { normalizeAiDrafts, AI_SPLIT_CARD_WARNING, AI_TEXT_MAX, type AiDraft, type AiDraftAccount } from '../../../shared/aiQuickEntry';
import { formatCurrencyRaw } from '../../../shared/currency';
import { attachManualWarranty, saveWarrantyMemo } from './warrantyEntry';
import type { Editor } from './aiWarrantyUi';
import { lazyModule } from './deferredUi';
import { openAiAsk } from './aiFeatureEntries';
import { prepareReceiptImage, type PreparedImage } from './aiImage';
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
function openAiSettings(): void {
  document.getElementById('securityBtn')?.click();
  window.setTimeout(() => document.querySelector('.ai-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 120);
}

/** 「去設定」提示（首頁與記帳表單上方共用） */
function buildSetupTip(): HTMLDivElement {
  const tip = div('ai-tip');
  const text = div('ai-tip-text');
  text.appendChild(div('ai-tip-title', '✨ 試試 AI 記帳'));
  text.appendChild(div('muted ai-tip-sub', '說一句話或拍收據就能記帳，用你自己的免費 Gemini 金鑰。'));
  tip.appendChild(text);
  tip.appendChild(button('去設定', 'btn btn-primary btn-sm', openAiSettings));
  const x = button('✕', 'btn btn-outline btn-sm ai-tip-x', dismissSetupTip);
  x.setAttribute('aria-label', '不再顯示');
  tip.appendChild(x);
  return tip;
}

/**
 * 從首頁或小平安打開 AI 記帳：簡潔版打開「記一筆」面板，經典版切到記帳頁。
 * 'photo' 必須在使用者點擊的當下呼叫，瀏覽器才肯打開相機／相簿。
 */
export function openAiQuickEntry(ctx: UiContext, mode: 'text' | 'photo'): void {
  if (!qe) return;
  if (mode === 'photo') qe.pickPhoto();
  if (document.documentElement.dataset.ui === 'simple') ctx.openQuickAdd();
  else ctx.navigateToTab('log');
  window.setTimeout(() => {
    document.getElementById('aiQuickEntry')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (mode === 'text') qe?.focusText();
  }, 80);
}

/** 簡潔版首頁的 AI 入口列（放在本月預算卡片下面） */
export function initAiHomeEntry(ctx: UiContext): void {
  const home = document.getElementById('tab-home');
  const hero = home?.querySelector('.home-hero');
  if (!home || !hero || homeBar) return;
  const wrap = div('home-ai');
  wrap.id = 'homeAiBar';
  wrap.hidden = true;
  hero.insertAdjacentElement('afterend', wrap);
  const render = () => {
    wrap.innerHTML = '';
    if (isAiQuickEntryReady()) {
      wrap.hidden = false;
      const textBtn = button('', 'home-ai-text', () => openAiQuickEntry(ctx, 'text'));
      textBtn.id = 'homeAiTextBtn';
      textBtn.appendChild(div('home-ai-spark', '✨'));
      textBtn.appendChild(div('home-ai-label', '說一句話記帳'));
      textBtn.appendChild(div('muted home-ai-example', '例如「午餐 120、捷運 30」'));
      const photoBtn = button('📷', 'home-ai-photo', () => openAiQuickEntry(ctx, 'photo'));
      photoBtn.id = 'homeAiPhotoBtn';
      photoBtn.title = '拍收據記帳';
      photoBtn.setAttribute('aria-label', '拍收據記帳');
      wrap.appendChild(textBtn);
      wrap.appendChild(photoBtn);
      const askBtn = button('', 'home-ai-ask', () => openAiAsk(ctx));
      askBtn.id = 'homeAiAskBtn';
      askBtn.appendChild(div('home-ai-ask-icon', '🔎'));
      askBtn.appendChild(div('home-ai-ask-label', '問問帳本'));
      askBtn.appendChild(div('muted home-ai-ask-example', '「這個月吃飯花了多少？」'));
      wrap.appendChild(askBtn);
      // v2.19.0: around the end / start of a month, point to that month's 財務健檢
      const day = Number(todayInTimeZone().slice(8, 10));
      if (day <= 7 || day >= 25) {
        const ym = defaultHealthMonth();
        const healthBtn = button('', 'home-ai-ask home-ai-health', () => openAiHealthCheck(ctx, ym));
        healthBtn.id = 'homeAiHealthBtn';
        healthBtn.appendChild(div('home-ai-ask-icon', '🩺'));
        healthBtn.appendChild(div('home-ai-ask-label', `${Number(ym.slice(5))} 月財務健檢`));
        healthBtn.appendChild(div('muted home-ai-ask-example', 'AI 幫你看這個月花得怎麼樣'));
        wrap.appendChild(healthBtn);
      }
    } else if (setupTipVisible()) {
      wrap.hidden = false;
      wrap.appendChild(buildSetupTip());
    } else {
      wrap.hidden = true;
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
      '送出的內容：你輸入的那句話或拍的照片、今天日期、分類名稱與活存／信用卡的名稱（不含餘額或其他帳目）；照片只轉交給 Gemini，不會存在伺服器。Google AI Studio 的免費方案可能會用這些內容改善 Google 的產品，介意的話請使用付費方案的金鑰。'
    );

  const keyForm = (s: AiStatus) => {
    const form = div('ai-key-form field');
    const keyInput = document.createElement('input');
    keyInput.type = 'password';
    keyInput.id = 'aiKeyInput';
    keyInput.autocomplete = 'off';
    keyInput.placeholder = s.configured ? '貼上新的 Gemini API 金鑰' : '貼上 Gemini API 金鑰（AIza…）';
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
}

/** 把一筆草稿帶進下面的記帳表單（跟套用範本一樣），讓使用者改完自己按「記帳」 */
export function fillEntryForm(ctx: UiContext, d: AiDraft): void {
  const chip = document.querySelector<HTMLButtonElement>(`#logTypeChips [data-type="${CSS.escape(d.type)}"]`);
  if (chip) chip.click();
  else ctx.state.logType = d.type;
  ctx.state.logCategory = d.category;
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
  head.appendChild(div('muted ai-qe-sub', '打一句話，或按 📷 拍收據'));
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
  const go = button('解析', 'btn btn-primary btn-sm ai-qe-go', () => void parse());
  go.id = 'aiQuickEntryGo';
  bar.appendChild(input);
  bar.appendChild(photo);
  bar.appendChild(go);
  bar.appendChild(file);
  const thumb = div('ai-qe-thumb');
  thumb.id = 'aiQuickEntryThumb';
  thumb.hidden = true;
  const hint = div('muted ai-qe-hint');
  const list = div('ai-qe-list');
  list.id = 'aiQuickEntryList';
  box.appendChild(head);
  box.appendChild(bar);
  box.appendChild(thumb);
  box.appendChild(hint);
  box.appendChild(list);
  form.insertBefore(box, form.firstChild);
  const tipSlot = div('ai-qe-tip-slot');
  tipSlot.id = 'aiQuickEntryTip';
  form.insertBefore(tipSlot, box);

  let drafts: AiDraft[] = [];
  /** 解析當下帳本的活存與信用卡（預覽卡上換連動帳戶用） */
  let draftAccounts: AiDraftAccount[] = [];
  const warrantyEditors = new WeakMap<AiDraft, Editor>();
  let draftScope: { engine: UiContext['engine']; ledgerId: string } | undefined;
  const currentScope = () => ({ engine: ctx.engine, ledgerId: ctx.state.activeLedgerId });
  const sameScope = (scope: typeof draftScope) =>
    scope?.engine === ctx.engine && scope.ledgerId === ctx.state.activeLedgerId;
  const removeDraft = (draft: AiDraft) => {
    const index = drafts.indexOf(draft);
    if (index >= 0) drafts.splice(index, 1);
  };
  let busy = false;
  /** photo waiting to be read (kept after a failed try so 解析 can retry) */
  let image: PreparedImage | null = null;
  /** photo the current drafts came from, shown small as a reference */
  let refImage: PreparedImage | null = null;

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

  file.addEventListener('change', () => {
    const f = file.files?.[0];
    file.value = '';
    if (!f || busy) return;
    setBusy(true, '處理照片中…');
    prepareReceiptImage(f)
      .then((prepared) => {
        image = prepared;
        setBusy(false, '');
        renderThumb();
        void parse();
      })
      .catch((err) => {
        setBusy(false, '');
        showToast(err instanceof Error ? err.message : '照片讀取失敗', 'error');
      });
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
    go.textContent = on ? '處理中…' : '解析';
    list.inert = on;
    hint.textContent = text;
  };

  async function parse(): Promise<void> {
    const text = input.value.trim();
    if ((!text && !image) || busy) return;
    if (navigator.onLine === false) {
      showToast('需要網路連線才能使用 AI 記帳', 'error');
      return;
    }
    const sentImage = image;
    const scope = currentScope();
    setBusy(true, sentImage ? 'AI 正在看照片，大約 5～15 秒…' : 'AI 解析中，通常幾秒鐘…');
    try {
      const fc = buildAiFormContext(ctx);
      const res = await requestQuickEntry(
        text,
        fc.request,
        sentImage ? { mimeType: sentImage.mimeType, data: sentImage.data } : undefined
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
      drafts = normalizeAiDrafts(res.entries, {
        today: fc.request.today,
        categoriesByType: fc.request.categoriesByType,
        accounts: fc.accounts,
        defaultAccountId: fc.defaultAccountId,
      });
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
      if (!drafts.length) {
        setBusy(
          false,
          sentImage
            ? '照片裡看不出收支，請拍清楚一點（整張收據、避免反光）再試。'
            : '看不出要記哪些收支，換個說法試試（例如「午餐 120」）。'
        );
      } else {
        setBusy(false, `解析出 ${drafts.length} 筆，確認後按「全部記帳」；要改細節按「編輯」。`);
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
    if (!drafts.length) return;
    drafts.forEach((d, i) => {
      const card = div('ai-draft');
      card.dataset.aiDraft = String(i);
      const top = div('ai-draft-top');
      top.appendChild(div('ai-draft-type', `${d.type}・${d.category}`));
      top.appendChild(div('ai-draft-date', d.date.slice(5).replace('-', '/')));
      const mid = div('ai-draft-mid');
      mid.appendChild(div('ai-draft-name', d.itemName));
      mid.appendChild(div('ai-draft-amount tnum', formatCurrencyRaw(d.amount, d.currency, ctx.state.masked)));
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
      let warranty = warrantyEditors.get(d);
      if (!warranty && d.suggestedMemo) {
        warranty = warrantyEditorModule.current()?.createWarrantyEditor(d.suggestedMemo, d.itemName);
        if (warranty) warrantyEditors.set(d, warranty);
      }
      if (warranty) card.appendChild(warranty.element);
      const actions = div('ai-draft-actions');
      actions.appendChild(
        button('編輯', 'btn btn-outline btn-sm', () => {
          if (busy || form!.dataset.submitting === '1' || !ensureDraftScope()) return;
          if (d.split) {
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
            return;
          }
          fillEntryForm(ctx, d);
          attachManualWarranty(ctx, warranty);
          removeDraft(d);
          renderList();
          hint.textContent = '已帶入下方表單，改好後按「記帳」。';
          el<HTMLInputElement>('amountInput').focus();
        })
      );
      actions.appendChild(
        button('移除', 'btn btn-outline btn-sm', () => {
          if (busy) return;
          removeDraft(d);
          renderList();
          if (!drafts.length) hint.textContent = '';
        })
      );
      card.appendChild(actions);
      list.appendChild(card);
    });
    const footer = div('ai-qe-footer');
    const saveAll = button(`全部記帳（${drafts.length} 筆）`, 'btn btn-primary btn-sm', () => void saveAllDrafts());
    saveAll.id = 'aiQuickEntrySaveAll';
    footer.appendChild(saveAll);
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
    sync: () => {
      const show = isAiQuickEntryReady();
      box.hidden = !show;
      tipSlot.innerHTML = '';
      if (setupTipVisible()) tipSlot.appendChild(buildSetupTip());
      if (!show) {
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
