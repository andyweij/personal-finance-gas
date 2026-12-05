import {
  AFFORDABILITY_CATEGORIES, AFFORDABILITY_TERMS, buildAffordabilityAdviceRequest, computeAffordability, parseAffordabilityAdvice,
  type AffordabilityChoice, type AffordabilityResult, type AffordabilityTerm,
} from '../../../shared/aiAffordability';
import { CASHFLOW_TYPES } from '../../../shared/constants';
import { formatCurrencyRaw } from '../../../shared/currency';
import { todayInTimeZone } from '../../../shared/dates';
import { getEffectiveCategoriesForType, normalizeEnabledCurrencies } from '../../../shared/validation';
import { requestAffordabilityAdvice } from './aiClient';
import { fillEntryForm, maybeRefreshAiStatus, noteAiUsage } from './aiUi';
import { clearManualWarranty } from './warrantyEntry';
import { bindSubmit, closeModal, el, fmtMoney, openModal, showToast } from './helpers';
import { resolveActiveLedger } from './ledgerUi';
import { openMemoSheet } from './memoWidgets';
import { readPetSkin, readPetTalkStyle } from './petLogic';
import type { UiContext } from './state';

const CHOICE_LABELS: Record<AffordabilityChoice, string> = {
  buy_now: '立即買', installments: '分期買', next_month: '下個月再買', save_for_goal: '先存進目標桶',
};

function termLabel(term: AffordabilityTerm): string {
  return term === 1 ? '一次付清' : `分 ${term} 期`;
}

function text(tag: 'p' | 'legend' | 'div' | 'th' | 'td', value: string): HTMLElement {
  const node = document.createElement(tag);
  node.textContent = value;
  return node;
}

function inputField(name: string, control: HTMLInputElement | HTMLSelectElement): HTMLLabelElement {
  const label = document.createElement('label');
  label.className = 'affordability-field';
  label.appendChild(document.createTextNode(name));
  label.appendChild(control);
  return label;
}

function selectOption(value: string, label = value): HTMLOptionElement {
  return new Option(label, value);
}

function button(label: string, className: string, action: () => void): HTMLButtonElement {
  const control = document.createElement('button');
  control.type = 'button';
  control.className = className;
  control.textContent = label;
  control.addEventListener('click', action);
  return control;
}

function comparisonTable(result: AffordabilityResult, masked: boolean): HTMLElement {
  const scroll = document.createElement('div');
  scroll.className = 'affordability-scroll';
  scroll.tabIndex = 0;
  scroll.setAttribute('role', 'region');
  scroll.setAttribute('aria-label', '付款方案比較');
  const table = document.createElement('table');
  const head = table.createTHead().insertRow();
  for (const label of ['影響', '購買前', ...result.scenarios.map(({ term }) => termLabel(term))]) {
    const header = text('th', label);
    header.setAttribute('scope', 'col');
    head.appendChild(header);
  }
  const rows = table.createTBody();
  const columns = [result.before, ...result.scenarios];
  const monetary = (amount: number | null, currency = 'TWD') => amount === null ? '—'
    : currency === 'TWD' ? fmtMoney(amount, masked) : formatCurrencyRaw(amount, currency, masked);
  const months = (value: number | null) => value === null ? '—' : masked ? '•• 個月' : `${value} 個月`;
  const row = (label: string, values: string[]) => {
    const tr = rows.insertRow();
    const header = text('th', label);
    header.setAttribute('scope', 'row');
    tr.appendChild(header);
    for (const value of values) tr.appendChild(text('td', value));
  };
  row('本月剩餘預算', columns.map((c) => monetary(c.budgetRemainingTwd)));
  row('每日可用預算', columns.map((c) => monetary(c.dailyAvailableTwd)));
  row('活存 30 天最低餘額', columns.map((c) => monetary(c.lowestSavingsNative, result.savingsCurrency || 'TWD')));
  row('緊急預備金可支撐', columns.map((c) => months(c.emergencyMonths)));
  for (const [i, name] of result.goalNames.entries()) {
    const baseline = result.before.goalMonths[i];
    row(`目標 · ${name}`, [months(baseline), ...result.scenarios.map((scenario) => {
      const projected = scenario.goalMonths[i];
      if (baseline === null || projected === null) return projected === null && baseline !== null ? '尚無預估達成月份' : '—';
      return masked ? '•• 個月' : projected > baseline ? `延後 ${projected - baseline} 個月` : '依原進度';
    })]);
  }
  scroll.appendChild(table);
  return scroll;
}

export function openAffordability(ctx: UiContext): void {
  const body = openModal('🤔 買前問問');
  const ledger = resolveActiveLedger(ctx);
  const engine = ctx.engine;
  const inScope = () => engine === ctx.engine && ledger.id === resolveActiveLedger(ctx).id;
  const form = document.createElement('form');
  form.className = 'reb-modal-form';
  form.id = 'affordabilityForm';

  const item = document.createElement('input');
  item.required = true;
  item.maxLength = 80;
  item.placeholder = '想買什麼？';
  const amount = document.createElement('input');
  amount.type = 'number';
  amount.step = 'any';
  amount.min = '0.01';
  amount.max = '999999999';
  amount.required = true;
  amount.inputMode = 'decimal';
  const currency = document.createElement('select');
  for (const code of normalizeEnabledCurrencies(engine.getSnapshot().settings.enabledCurrencies)) {
    currency.appendChild(selectOption(code));
  }
  const category = document.createElement('select');
  for (const name of AFFORDABILITY_CATEGORIES) category.appendChild(selectOption(name));
  category.value = '其他';
  form.appendChild(inputField('品項', item));
  const fields = document.createElement('div');
  fields.className = 'affordability-inputs';
  fields.appendChild(inputField('金額', amount));
  fields.appendChild(inputField('幣別', currency));
  fields.appendChild(inputField('消費類別', category));
  form.appendChild(fields);

  const plans = document.createElement('fieldset');
  plans.className = 'affordability-plans';
  plans.appendChild(text('legend', '比較付款方案'));
  const checkboxes = AFFORDABILITY_TERMS.map((term) => {
    const label = document.createElement('label');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = true;
    label.appendChild(checkbox);
    label.appendChild(document.createTextNode(termLabel(term)));
    plans.appendChild(label);
    return { term, checkbox };
  });
  form.appendChild(plans);
  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.className = 'btn btn-primary';
  submit.textContent = '試算影響';
  form.appendChild(submit);
  body.appendChild(form);

  const results = document.createElement('div');
  results.id = 'affordabilityResult';
  results.hidden = true;
  body.appendChild(results);
  let revision = 0;
  form.addEventListener('input', () => {
    revision++;
    results.hidden = true;
    results.replaceChildren();
  });

  bindSubmit(form, (event) => {
    event.preventDefault();
    try {
      if (!inScope()) throw new Error('帳本已切換，請重新開啟試算。');
      if (!item.value.trim()) throw new Error('請填寫品項。');
      const selected = checkboxes.filter(({ checkbox }) => checkbox.checked).map(({ term }) => term);
      const name = item.value.trim();
      const currencyCode = currency.value;
      const purchaseAmount = Number(amount.value);
      const categoryName = category.value;
      const date = todayInTimeZone();
      const result = computeAffordability(engine.getSnapshot(), ledger, date, { amount: purchaseAmount, currency: currencyCode, terms: selected });
      const currentRevision = ++revision;
      const current = () => currentRevision === revision && results.isConnected && el('modalBackdrop').classList.contains('open');
      results.replaceChildren();
      results.appendChild(comparisonTable(result, ctx.state.masked));
      const assumptions = text('p', '分期以零利息與手續費、今天付首期估算。預備金以本月支出衡量。各目標分別假設付款金額會減少可投入的資金。');
      assumptions.className = 'muted';
      results.appendChild(assumptions);

      const advice = text('p', '');
      advice.setAttribute('role', 'status');
      const getAdvice = button('請小狗給建議', 'btn btn-outline btn-sm', () => {
        getAdvice.disabled = true;
        advice.textContent = '正在整理建議…';
        void (async () => {
          if (navigator.onLine === false) {
            advice.textContent = '離線時可使用上方試算。';
            return;
          }
          try {
            const status = await maybeRefreshAiStatus();
            if (!current() || !inScope()) return;
            if (!status?.available || !status.configured) {
              advice.textContent = '設定 Gemini 金鑰後即可取得短評。';
              return;
            }
            if (status.usedToday >= status.dailyLimit) {
              advice.textContent = '今日 AI 額度已用完。';
              return;
            }
            const request = buildAffordabilityAdviceRequest(result, categoryName, readPetTalkStyle(localStorage), readPetSkin(localStorage));
            const reply = await requestAffordabilityAdvice(request);
            if (!current() || !inScope()) return;
            noteAiUsage(reply.usedToday, reply.dailyLimit);
            const parsed = parseAffordabilityAdvice(reply);
            advice.textContent = [CHOICE_LABELS[parsed.recommendation], parsed.comment].filter(Boolean).join(' · ');
          } catch {
            if (current() && inScope()) advice.textContent = '暫時無法取得短評，可參考上方比較。';
          }
        })();
      });
      results.appendChild(getAdvice);
      results.appendChild(advice);

      const chosen = document.createElement('select');
      for (const { term } of result.scenarios) chosen.appendChild(selectOption(String(term), termLabel(term)));
      results.appendChild(inputField('要帶入的方案', chosen));
      const actions = document.createElement('div');
      actions.className = 'affordability-actions';
      const buy = button('決定買了 → 帶入記帳', 'btn btn-primary btn-sm', () => {
        if (!inScope()) return;
        const scenario = result.scenarios.find(({ term }) => String(term) === chosen.value);
        if (!scenario) return;
        closeModal();
        clearManualWarranty();
        ctx.openQuickAdd(false);
        const allowed = getEffectiveCategoriesForType(CASHFLOW_TYPES.DAILY_EXPENSE, engine.getSnapshot().settings.customCategories);
        fillEntryForm(ctx, {
          date, type: CASHFLOW_TYPES.DAILY_EXPENSE, category: allowed.includes(categoryName) ? categoryName : '其他',
          itemName: name, amount: scenario.firstPaymentNative, currency: currencyCode, linkedAccountId: result.savingsAccountId,
          note: scenario.term > 1 ? `分 ${scenario.term} 期的首期支出` : '', split: null, warnings: [],
        });
        el('itemNameInput').focus();
      });
      buy.disabled = engine.isLedgerReadOnly(ledger.id);
      actions.appendChild(buy);
      actions.appendChild(button('忍住了！記一筆省下來的 Memo', 'btn btn-outline btn-sm', () => {
        if (!inScope()) return;
        closeModal();
        openMemoSheet(ctx, null, {
          ledgerId: ledger.id,
          title: `省下來 · ${name}`,
          body: ctx.state.masked ? '' : `預計省下 ${formatCurrencyRaw(purchaseAmount, currencyCode, false)}。`,
        });
      }));
      results.appendChild(actions);
      const explainHandoff = text('p', '分期方案會帶入首期金額，供你確認。');
      explainHandoff.className = 'muted';
      results.appendChild(explainHandoff);
      results.hidden = false;
    } catch (error) {
      showToast(error instanceof Error ? error.message : '試算失敗', 'error');
    }
  });
}
