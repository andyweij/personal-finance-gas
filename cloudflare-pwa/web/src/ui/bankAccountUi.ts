/**
 * v2.34.0 (Pkg A): 現金類帳戶的銀行代碼／帳號欄位、遮罩顯示與複製，以及定存期限的表單、狀態與到期動作。
 */
import { TW_BANK_CODES, bankCopyText, bankName, formatBankLabel, maskBankAccountNo } from '../../../shared/bankCodes';
import { todayInTimeZone } from '../../../shared/dates';
import {
  TIME_DEPOSIT_COMMON_TERMS,
  formatTimeDepositLabel,
  timeDepositMaturity,
  timeDepositStatus,
} from '../../../shared/timeDeposit';
import type { AssetItem } from '../../../shared/types';
import { normalizeBankAccountNo, normalizeBankCode } from '../../../shared/validation';
import { bindSubmit, closeModal, makeInputField, openModal, showToast } from './helpers';
import { isSharedLedger } from './memoWidgets';
import type { UiContext } from './state';

const BANK_DATALIST_ID = 'twBankCodeList';

function ensureBankDatalist(): void {
  if (document.getElementById(BANK_DATALIST_ID)) return;
  const list = document.createElement('datalist');
  list.id = BANK_DATALIST_ID;
  for (const b of TW_BANK_CODES) {
    const opt = document.createElement('option');
    opt.value = `${b.code} ${b.name}`;
    list.appendChild(opt);
  }
  document.body.appendChild(list);
}

/** 「822 中國信託」、「822」都取前 3 碼；其他文字原樣交給驗證（會提示格式錯誤）。 */
export function parseBankCodeInput(raw: string): string {
  const s = raw.trim();
  const m = /^(\d{3})(?:\s|$)/.exec(s);
  return m ? m[1] : s;
}

export interface BankFieldsHandle {
  element: HTMLDivElement;
  read(): { bankCode: string | null; bankAccountNo: string | null };
  setLedger(ledgerId: string): void;
}

/** 銀行（可搜尋＋手動輸入 3 碼）與帳號欄位；共同帳本時顯示提示。 */
export function buildBankFields(ctx: UiContext, prefix: string, existing: AssetItem | null, ledgerId: string): BankFieldsHandle {
  ensureBankDatalist();
  const element = document.createElement('div');
  element.className = 'bank-fields';
  const row = document.createElement('div');
  row.className = 'row-2';
  const codeInit = existing?.bankCode
    ? `${existing.bankCode}${bankName(existing.bankCode) ? ` ${bankName(existing.bankCode)}` : ''}`
    : '';
  const codeField = makeInputField('銀行（選填）', `${prefix}BankCode`, 'text', codeInit, '例如：822 中國信託');
  const codeInput = codeField.querySelector('input')!;
  codeInput.setAttribute('list', BANK_DATALIST_ID);
  codeInput.autocomplete = 'off';
  const noField = makeInputField('帳號（選填）', `${prefix}BankNo`, 'text', existing?.bankAccountNo || '', '可貼上含 - 的格式');
  const noInput = noField.querySelector('input')!;
  noInput.inputMode = 'numeric';
  noInput.autocomplete = 'off';
  row.appendChild(codeField);
  row.appendChild(noField);
  element.appendChild(row);
  const hint = document.createElement('div');
  hint.className = 'field-hint';
  hint.style.cssText = 'margin:-4px 0 10px;font-size:11px;color:var(--text-secondary)';
  hint.textContent = '共同帳本的成員都能看到此帳號';
  element.appendChild(hint);
  const setLedger = (id: string) => {
    hint.style.display = isSharedLedger(ctx, id) ? 'block' : 'none';
  };
  setLedger(ledgerId);
  return {
    element,
    setLedger,
    read() {
      return {
        bankCode: normalizeBankCode(parseBankCodeInput(codeInput.value)),
        bankAccountNo: normalizeBankAccountNo(noInput.value),
      };
    },
  };
}

export interface TimeDepositFieldsHandle {
  element: HTMLDivElement;
  read(): { tdStartDate: string | null; tdTermMonths: number | null };
}

/** 「定存設定（選填）」：起存日＋期數，即時顯示到期日。 */
export function buildTimeDepositFields(prefix: string, existing: AssetItem | null): TimeDepositFieldsHandle {
  const element = document.createElement('div');
  element.className = 'td-fields';
  const title = document.createElement('div');
  title.className = 'section-label';
  title.textContent = '定存設定（選填，到期前會提醒）';
  element.appendChild(title);
  const row = document.createElement('div');
  row.className = 'row-2';
  const startField = makeInputField('起存日', `${prefix}TdStart`, 'date', existing?.tdStartDate || '');
  const startInput = startField.querySelector('input')!;
  const termField = makeInputField('期數（月）', `${prefix}TdTerm`, 'number', existing?.tdTermMonths ?? '', '6');
  const termInput = termField.querySelector('input')!;
  termInput.inputMode = 'numeric';
  termInput.step = '1';
  termInput.min = '1';
  termInput.max = '120';
  row.appendChild(startField);
  row.appendChild(termField);
  element.appendChild(row);

  const chips = document.createElement('div');
  chips.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;margin:-4px 0 8px';
  for (const m of TIME_DEPOSIT_COMMON_TERMS) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip-btn sm';
    chip.textContent = `${m} 個月`;
    chip.addEventListener('click', () => {
      termInput.value = String(m);
      if (!startInput.value) startInput.value = todayInTimeZone();
      update();
    });
    chips.appendChild(chip);
  }
  element.appendChild(chips);

  const preview = document.createElement('div');
  preview.className = 'td-preview';
  preview.style.cssText = 'margin:0 0 10px;font-size:12px;color:var(--text-secondary)';
  element.appendChild(preview);

  const update = () => {
    const term = Number(termInput.value);
    if (startInput.value && Number.isInteger(term) && term >= 1 && term <= 120) {
      preview.textContent = `到期日：${timeDepositMaturity(startInput.value, term).replace(/-/g, '/')}`;
    } else {
      preview.textContent = '起存日與期數都填寫才會啟用到期提醒；兩者都留空表示不追蹤。';
    }
  };
  startInput.addEventListener('input', update);
  termInput.addEventListener('input', update);
  update();

  return {
    element,
    read() {
      const start = startInput.value.trim();
      const termRaw = termInput.value.trim();
      return {
        tdStartDate: start || null,
        tdTermMonths: termRaw === '' ? null : Number(termRaw),
      };
    },
  };
}

/**
 * 帳戶卡片上的銀行資訊列：`822 中國信託 · ****5678`，附「顯示」與「複製」。
 * 金額遮罩（ctx.state.masked）開啟時整列隱藏。沒填任何銀行資訊時回傳 null。
 */
export function renderBankInfoLine(ctx: UiContext, item: AssetItem): HTMLDivElement | null {
  if (!item.bankCode && !item.bankAccountNo) return null;
  if (ctx.state.masked) return null;
  const line = document.createElement('div');
  line.className = 'item-sub bank-info-line';
  line.style.cssText = 'display:flex;align-items:center;gap:6px;flex-wrap:wrap';
  const text = document.createElement('span');
  text.className = 'tnum';
  text.textContent = formatBankLabel(item);
  line.appendChild(text);
  if (item.bankAccountNo) {
    let revealed = false;
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'bank-link-btn';
    toggle.textContent = '顯示';
    toggle.addEventListener('click', (e) => {
      e.stopPropagation();
      revealed = !revealed;
      text.textContent = formatBankLabel(item, { revealFull: revealed });
      toggle.textContent = revealed ? '隱藏' : '顯示';
    });
    line.appendChild(toggle);
  }
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'bank-link-btn';
  copy.textContent = '複製';
  copy.addEventListener('click', async (e) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(bankCopyText(item));
      showToast('已複製銀行代碼與帳號', 'success');
    } catch {
      showToast('無法存取剪貼簿，請手動選取', 'error');
    }
  });
  line.appendChild(copy);
  return line;
}

/** 轉帳選單用的帳號尾碼，例如「 · ****5678」；遮罩開啟或沒有帳號時為空字串。 */
export function bankAccountSuffix(ctx: UiContext, item: AssetItem): string {
  if (ctx.state.masked || !item.bankAccountNo) return '';
  return ` · ${maskBankAccountNo(item.bankAccountNo)}`;
}

function saveTimeDeposit(ctx: UiContext, item: AssetItem, td: { tdStartDate: string | null; tdTermMonths: number | null }) {
  return ctx.engine.saveAsset({ ...item, ...td });
}

/**
 * 定存狀態列：「6 個月期 · 2027/02/28 到期（剩 85 天）」。7 天內換提醒色；到期後顯示徽章與
 * 「續存／轉到其他帳戶／不再追蹤」按鈕（唯讀帳本不顯示按鈕）。沒有定存設定時回傳 null。
 */
export function renderTimeDepositLine(
  ctx: UiContext,
  item: AssetItem,
  opts: { readOnly: boolean; onTransfer: (item: AssetItem) => void }
): HTMLDivElement | null {
  const today = todayInTimeZone();
  const st = timeDepositStatus(item, today);
  if (!st) return null;
  const wrap = document.createElement('div');
  wrap.className = `td-status td-${st.state}`;
  const line = document.createElement('div');
  line.className = 'item-sub tnum';
  line.style.cssText = 'display:flex;align-items:center;gap:6px;flex-wrap:wrap';
  if (st.state === 'matured') {
    const badge = document.createElement('span');
    badge.className = 'badge red';
    badge.style.marginRight = '0';
    badge.textContent = '已到期';
    line.appendChild(badge);
  }
  const text = document.createElement('span');
  text.textContent = formatTimeDepositLabel(item, today);
  if (st.state !== 'active') text.style.color = st.state === 'matured' ? 'var(--neg)' : 'var(--warning)';
  line.appendChild(text);
  wrap.appendChild(line);

  if (st.state === 'matured' && !opts.readOnly) {
    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;margin-top:6px';
    const renew = document.createElement('button');
    renew.type = 'button';
    renew.className = 'btn btn-tinted btn-sm';
    renew.textContent = '續存';
    renew.addEventListener('click', () => openRenewTimeDepositModal(ctx, item, st.maturityDate));
    const transfer = document.createElement('button');
    transfer.type = 'button';
    transfer.className = 'btn btn-outline btn-sm';
    transfer.textContent = '轉到其他帳戶';
    transfer.addEventListener('click', () => opts.onTransfer(item));
    const stop = document.createElement('button');
    stop.type = 'button';
    stop.className = 'btn btn-outline btn-sm';
    stop.textContent = '不再追蹤';
    stop.addEventListener('click', async () => {
      if (!confirm(`清除「${item.itemName}」的定存設定？帳戶與餘額會保留。`)) return;
      try {
        await saveTimeDeposit(ctx, item, { tdStartDate: null, tdTermMonths: null });
        showToast('已清除定存設定', 'success');
        ctx.scheduleSync();
      } catch (err) {
        showToast(err instanceof Error ? err.message : '儲存失敗', 'error');
      }
    });
    actions.appendChild(renew);
    actions.appendChild(transfer);
    actions.appendChild(stop);
    wrap.appendChild(actions);
  }
  return wrap;
}

/** 續存：起存日改為原到期日，期數預設不變、可修改。 */
export function openRenewTimeDepositModal(ctx: UiContext, item: AssetItem, maturityDate: string): void {
  const body = openModal(`續存定存：${item.itemName}`);
  const form = document.createElement('form');
  const row = document.createElement('div');
  row.className = 'row-2';
  row.appendChild(makeInputField('新的起存日', 'tdRenewStart', 'date', maturityDate, '', true));
  row.appendChild(makeInputField('期數（月）', 'tdRenewTerm', 'number', item.tdTermMonths ?? 6, '6', true));
  form.appendChild(row);
  const preview = document.createElement('div');
  preview.style.cssText = 'margin:0 0 10px;font-size:12px;color:var(--text-secondary)';
  form.appendChild(preview);
  const startInput = row.querySelector<HTMLInputElement>('#tdRenewStart')!;
  const termInput = row.querySelector<HTMLInputElement>('#tdRenewTerm')!;
  termInput.step = '1';
  const update = () => {
    const term = Number(termInput.value);
    preview.textContent =
      startInput.value && Number.isInteger(term) && term >= 1 && term <= 120
        ? `新的到期日：${timeDepositMaturity(startInput.value, term).replace(/-/g, '/')}`
        : '期數需為 1～120 的整數';
  };
  startInput.addEventListener('input', update);
  termInput.addEventListener('input', update);
  update();

  const btns = document.createElement('div');
  btns.style.cssText = 'display:grid;grid-template-columns:1fr 2fr;gap:8px';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'btn btn-outline';
  cancel.textContent = '取消';
  cancel.addEventListener('click', closeModal);
  const save = document.createElement('button');
  save.type = 'submit';
  save.className = 'btn btn-primary';
  save.textContent = '確認續存';
  btns.appendChild(cancel);
  btns.appendChild(save);
  form.appendChild(btns);

  bindSubmit(form, async (e) => {
    e.preventDefault();
    try {
      await saveTimeDeposit(ctx, item, {
        tdStartDate: startInput.value.trim() || null,
        tdTermMonths: termInput.value.trim() === '' ? null : Number(termInput.value),
      });
      closeModal();
      showToast('已續存，到期前會再提醒你', 'success');
      ctx.scheduleSync();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '儲存失敗', 'error');
    }
  });
  body.appendChild(form);
}
