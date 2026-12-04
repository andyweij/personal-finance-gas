/**
 * v2.15.0: AI 一句話記帳的畫面。
 *
 * - 設定裡的「AI 記帳（Gemini）」卡片：輸入／更換／刪除自己的 Gemini 金鑰、模型名稱、今天用了幾次。
 * - 記帳表單最上方的一句話輸入框（經典版的記帳頁與簡潔版的「記一筆」面板共用同一個表單）：
 *   送出後顯示預覽卡，可以逐筆「編輯」（帶進下面的表單）或「移除」，按「全部記帳」才寫入。
 *   只有這個帳號設定了金鑰才會出現。
 */
import { normalizeAiDrafts, AI_TEXT_MAX, type AiDraft } from '../../../shared/aiQuickEntry';
import { formatCurrencyRaw } from '../../../shared/currency';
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
import { closeAutocompleteDropdown, syncLogFormTypeAndCurrencyDom } from './quickTemplatesUi';
import type { UiContext } from './state';

const AI_STUDIO_KEY_URL = 'https://aistudio.google.com/app/apikey';
const STATUS_TTL_MS = 5 * 60 * 1000;

let status: AiStatus | null = null;
let statusAt = 0;
let statusLoading: Promise<AiStatus | null> | null = null;
let qe: QuickEntryUi | null = null;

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
      qe?.sync();
    });
  return statusLoading;
}

function setStatus(next: AiStatus | null): void {
  status = next;
  statusAt = Date.now();
  qe?.sync();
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
      '在記帳表單上方輸入一句話，例如「昨天午餐 120、捷運 30」，AI 會拆成草稿讓你確認後再記帳。使用你自己的 Gemini API 金鑰，只有你的帳號會用到。'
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
      '送出的內容：你輸入的那句話、今天日期、分類名稱與活存／信用卡的名稱（不含餘額或其他帳目）。Google AI Studio 的免費方案可能會用這些內容改善 Google 的產品，介意的話請使用付費方案的金鑰。'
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
}

/** 把一筆草稿帶進下面的記帳表單（跟套用範本一樣），讓使用者改完自己按「記帳」 */
function fillEntryForm(ctx: UiContext, d: AiDraft): void {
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
  const bar = div('ai-qe-bar');
  const input = document.createElement('input');
  input.type = 'text';
  input.id = 'aiQuickEntryInput';
  input.className = 'ai-qe-input';
  input.maxLength = AI_TEXT_MAX;
  input.autocomplete = 'off';
  input.enterKeyHint = 'send';
  input.placeholder = '✨ 一句話記帳：昨天午餐 120、捷運 30';
  input.setAttribute('aria-label', 'AI 一句話記帳');
  const go = button('解析', 'btn btn-primary btn-sm ai-qe-go', () => void parse());
  go.id = 'aiQuickEntryGo';
  bar.appendChild(input);
  bar.appendChild(go);
  const hint = div('muted ai-qe-hint');
  const list = div('ai-qe-list');
  list.id = 'aiQuickEntryList';
  box.appendChild(bar);
  box.appendChild(hint);
  box.appendChild(list);
  form.insertBefore(box, form.firstChild);

  let drafts: AiDraft[] = [];
  let busy = false;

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
    go.textContent = on ? '解析中…' : '解析';
    hint.textContent = text;
  };

  async function parse(): Promise<void> {
    const text = input.value.trim();
    if (!text || busy) return;
    if (navigator.onLine === false) {
      showToast('需要網路連線才能使用 AI 記帳', 'error');
      return;
    }
    setBusy(true, 'AI 解析中，通常幾秒鐘…');
    try {
      const fc = buildAiFormContext(ctx);
      const res = await requestQuickEntry(text, fc.request);
      if (status) status = { ...status, usedToday: res.usedToday, dailyLimit: res.dailyLimit };
      drafts = normalizeAiDrafts(res.entries, {
        today: fc.request.today,
        categoriesByType: fc.request.categoriesByType,
        accounts: fc.accounts,
        defaultAccountId: fc.defaultAccountId,
      });
      if (!drafts.length) {
        setBusy(false, '看不出要記哪些收支，換個說法試試（例如「午餐 120」）。');
      } else {
        setBusy(false, `解析出 ${drafts.length} 筆，確認後按「全部記帳」；要改細節按「編輯」。`);
        input.value = '';
      }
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

  function renderList(): void {
    list.innerHTML = '';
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
      const meta = [accountName(d.linkedAccountId), d.note].filter(Boolean).join('・');
      if (meta) card.appendChild(div('ai-draft-meta muted', meta));
      for (const w of d.warnings) card.appendChild(div('ai-draft-warn', `⚠ ${w}`));
      const actions = div('ai-draft-actions');
      actions.appendChild(
        button('編輯', 'btn btn-outline btn-sm', () => {
          fillEntryForm(ctx, d);
          drafts.splice(i, 1);
          renderList();
          hint.textContent = '已帶入下方表單，改好後按「記帳」。';
          el<HTMLInputElement>('amountInput').focus();
        })
      );
      actions.appendChild(
        button('移除', 'btn btn-outline btn-sm', () => {
          drafts.splice(i, 1);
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
        drafts = [];
        hint.textContent = '';
        renderList();
      })
    );
    list.appendChild(footer);
  }

  async function saveAllDrafts(): Promise<void> {
    if (busy || !drafts.length) return;
    busy = true;
    const todo = [...drafts];
    let saved = 0;
    let lastType = '';
    try {
      for (const d of todo) {
        await ctx.engine.addCashFlow({
          date: d.date,
          type: d.type,
          category: d.category,
          itemName: d.itemName,
          amount: d.amount,
          currency: d.currency,
          note: d.note,
          linkedAccountId: d.linkedAccountId,
          ledgerId: ctx.state.activeLedgerId,
          source: '手機記帳',
        });
        saved++;
        lastType = d.type;
        drafts.shift();
      }
    } catch (err) {
      showToast(`${saved ? `已記 ${saved} 筆，` : ''}${err instanceof Error ? err.message : '寫入失敗'}`, 'error');
    } finally {
      busy = false;
    }
    renderList();
    if (saved) {
      hint.textContent = drafts.length ? `已記 ${saved} 筆，剩下的請修正後再試。` : '';
      if (!drafts.length) {
        showToast(`已記帳 ${saved} 筆`, 'success');
        form!.dispatchEvent(new CustomEvent('finance:entry-saved'));
      }
      petOnEntrySaved(lastType);
      ctx.scheduleSync();
    }
  }

  qe = {
    sync: () => {
      const show = Boolean(status?.available && status.configured);
      box.hidden = !show;
      if (!show) {
        drafts = [];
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
