/**
 * v2.3.0: 編輯流水帳紀錄（明細、首頁最近交易、日曆的每一筆點下去都會開這個視窗，兩個介面版本共用）。
 * 哪些欄位能改由 shared/cashflowEdit.ts 決定；引擎的 updateCashFlow 也會再套用一次同樣的規則。
 */
import { attachFxConverterById } from './fxConvert';
import { createRelatedMemosSection } from './memoWidgets';
import { getCashFlowEditPolicy, type CashFlowEditableField } from '../../../shared/cashflowEdit';
import { getEffectiveLedgerId, resolveSinkingItemForLog, SINKING_LINK_NONE } from '../../../shared/calculations';
import { ALL_CASHFLOW_TYPES, CASHFLOW_TYPES, DEFAULT_LEDGER_ID } from '../../../shared/constants';
import { isSupportedCurrency } from '../../../shared/currency';
import type { CashFlowLog } from '../../../shared/types';
import { getEffectiveCategoriesForType, normalizeEnabledCurrencies } from '../../../shared/validation';
import { bindSubmit, closeModal, el, makeInputField, makeSelectField, openModal, showToast } from './helpers';
import type { UiContext } from './state';

function setOptions(select: HTMLSelectElement, options: Array<{ value: string; label: string }>, selected: string): void {
  select.innerHTML = '';
  for (const opt of options) {
    const o = document.createElement('option');
    o.value = opt.value;
    o.textContent = opt.label;
    if (opt.value === selected) o.selected = true;
    select.appendChild(o);
  }
}

export function openCashFlowEditModal(ctx: UiContext, item: CashFlowLog): void {
  const snap = ctx.engine.getSnapshot();
  const ledgerId = getEffectiveLedgerId(item);
  const policy = getCashFlowEditPolicy(item, {
    readOnly: ctx.engine.isLedgerReadOnly(ledgerId),
    splitReceivables: snap.splitReceivables || [],
  });
  if (!policy.editable) {
    showToast(policy.notice || '這筆紀錄無法修改', 'error');
    return;
  }
  const locked = new Set<CashFlowEditableField>(policy.locked);

  const body = openModal('編輯紀錄');
  const form = document.createElement('form');
  form.className = 'cashflow-edit-form';

  if (policy.notice) {
    const notice = document.createElement('div');
    notice.className = 'cashflow-edit-notice';
    notice.textContent = policy.notice;
    form.appendChild(notice);
  }

  const row1 = document.createElement('div');
  row1.className = 'row-2';
  row1.appendChild(makeSelectField('類型', 'cfeType', ALL_CASHFLOW_TYPES, item.type));
  row1.appendChild(makeSelectField('分類', 'cfeCategory', [item.category], item.category));
  form.appendChild(row1);

  form.appendChild(makeInputField('項目名稱', 'cfeName', 'text', item.itemName, '留空則同分類'));

  const row2 = document.createElement('div');
  row2.className = 'row-2';
  row2.appendChild(makeInputField('金額', 'cfeAmount', 'number', item.amount, '0', true));
  const enabled = normalizeEnabledCurrencies(snap.settings.enabledCurrencies);
  const currencies = enabled.includes(item.currency) || !isSupportedCurrency(item.currency) ? enabled : [...enabled, item.currency];
  row2.appendChild(makeSelectField('幣別', 'cfeCurrency', currencies, item.currency));
  form.appendChild(row2);

  const row3 = document.createElement('div');
  row3.className = 'row-2';
  row3.appendChild(makeInputField('日期', 'cfeDate', 'date', item.date, '', true));
  const accField = makeSelectField('連動活存 / 信用卡', 'cfeAccount', [], '');
  row3.appendChild(accField);
  form.appendChild(row3);

  // v2.5.0: 稅金與大額 in the main ledger → which 攤提 it belongs to
  const sinkField = makeSelectField('對應攤提', 'cfeSinking', [], '');
  form.appendChild(sinkField);

  form.appendChild(makeInputField('備註', 'cfeNote', 'text', item.note || ''));

  // v2.8.0: 相關 Memo（不受欄位鎖定影響，memo 本身另外存）
  form.appendChild(createRelatedMemosSection(ctx, item));

  const btns = document.createElement('div');
  btns.style.cssText = 'display:grid;grid-template-columns:1fr 2fr;gap:8px;margin-top:6px';
  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'btn btn-danger';
  del.textContent = '刪除';
  del.addEventListener('click', async () => {
    if (!confirm(`確定刪除「${item.itemName || item.category}」(${item.date})？`)) return;
    try {
      await ctx.engine.deleteCashFlow(item.id);
      closeModal();
      showToast(`已刪除：${item.itemName || item.category}`, 'success');
      ctx.scheduleSync();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '刪除失敗', 'error');
    }
  });
  const save = document.createElement('button');
  save.type = 'submit';
  save.className = 'btn btn-primary';
  save.textContent = '儲存修改';
  btns.appendChild(del);
  btns.appendChild(save);
  form.appendChild(btns);
  body.appendChild(form);

  attachFxConverterById('cfeAmount', {
    ctx, targetCurrency: () => el<HTMLSelectElement>('cfeCurrency').value, noteId: 'cfeNote', noteMaxLength: 200,
  });
  const typeSel = el<HTMLSelectElement>('cfeType');
  const catSel = el<HTMLSelectElement>('cfeCategory');
  const accSel = el<HTMLSelectElement>('cfeAccount');

  const renderCategories = () => {
    const cats = getEffectiveCategoriesForType(typeSel.value, snap.settings.customCategories);
    // keep a category that is no longer in the list (renamed custom category) selectable for this entry
    const list = cats.includes(item.category) || typeSel.value !== item.type ? cats : [item.category, ...cats];
    const current = list.includes(catSel.value) ? catSel.value : list.includes(item.category) ? item.category : list[0];
    setOptions(
      catSel,
      list.map((c) => ({ value: c, label: c })),
      current
    );
  };
  typeSel.addEventListener('change', renderCategories);
  renderCategories();

  const sinkSel = el<HTMLSelectElement>('cfeSinking');
  const sinkingItems = snap.sinkingItems.filter((s) => !s.deletedAt && s.status === '啟用');
  // the current link: explicit id, else the 攤提 the entry is matched to by name, else none
  const currentSinking = resolveSinkingItemForLog(item, snap.sinkingItems)?.id || SINKING_LINK_NONE;
  setOptions(
    sinkSel,
    [
      { value: SINKING_LINK_NONE, label: '不屬於任何攤提（當月直接計入）' },
      ...sinkingItems.map((s) => ({ value: s.id, label: s.itemName })),
    ],
    currentSinking
  );
  const syncSinkField = () => {
    sinkField.style.display = typeSel.value === CASHFLOW_TYPES.TAX_LARGE && ledgerId === DEFAULT_LEDGER_ID ? '' : 'none';
  };
  typeSel.addEventListener('change', syncSinkField);
  syncSinkField();

  const accounts = snap.assetItems.filter(
    (a) => !a.deletedAt && (a.isLinkedSavings || a.isCreditCard) && getEffectiveLedgerId(a) === ledgerId
  );
  const accOptions = [
    { value: '', label: '不連動' },
    ...accounts.map((a) => ({ value: a.id, label: `${a.isCreditCard ? '💳 ' : ''}${a.itemName}` })),
  ];
  if (item.linkedAccountId && !accounts.some((a) => a.id === item.linkedAccountId)) {
    accOptions.push({ value: item.linkedAccountId, label: '（已刪除或其他帳本的帳戶）' });
  }
  setOptions(accSel, accOptions, item.linkedAccountId || '');

  const fieldEls: Record<CashFlowEditableField, HTMLInputElement | HTMLSelectElement> = {
    type: typeSel,
    category: catSel,
    itemName: el<HTMLInputElement>('cfeName'),
    amount: el<HTMLInputElement>('cfeAmount'),
    currency: el<HTMLSelectElement>('cfeCurrency'),
    date: el<HTMLInputElement>('cfeDate'),
    linkedAccountId: accSel,
    note: el<HTMLInputElement>('cfeNote'),
  };
  for (const key of locked) {
    fieldEls[key].disabled = true;
    fieldEls[key].closest('.field')?.querySelector('.input-calc-btn')?.setAttribute('hidden', '');
  }

  bindSubmit(form, async (e) => {
    e.preventDefault();
    const amount = parseFloat(fieldEls.amount.value);
    if (!locked.has('amount') && (Number.isNaN(amount) || amount <= 0)) {
      showToast('請輸入大於 0 的金額', 'error');
      return;
    }
    try {
      const updated = await ctx.engine.updateCashFlow(item.id, {
        type: typeSel.value,
        category: catSel.value,
        itemName: fieldEls.itemName.value.trim() || catSel.value,
        amount,
        currency: fieldEls.currency.value,
        date: fieldEls.date.value,
        linkedAccountId: accSel.value || null,
        ...(sinkField.style.display !== 'none' ? { sinkingItemId: sinkSel.value } : {}),
        note: fieldEls.note.value.trim(),
      });
      closeModal();
      showToast(`已更新：${updated.itemName}`, 'success');
      ctx.scheduleSync();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '更新失敗', 'error');
    }
  });
}
