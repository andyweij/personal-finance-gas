/**
 * v2.4.0: 預算設定裡的「計入預算的支出」（預算池）。
 * 勾選狀態由 settings.budgetScope 帶入；改動時即時試算「日常以外每月約會多扣多少」，並提供一鍵把預算加上這個金額。
 */
import { estimateScopedMonthlyLoad, normalizeBudgetScope } from '../../../shared/budget';
import {
  computeRecurringMonthlyTwd,
  computeSinkingReserveForMonth,
  getEffectiveLedgerId,
} from '../../../shared/calculations';
import { CASHFLOW_TYPES, DEFAULT_LEDGER_ID } from '../../../shared/constants';
import { todayInTimeZone } from '../../../shared/dates';
import type { BudgetScope, BudgetSinkingMode } from '../../../shared/types';
import { el, fmtMoney } from './helpers';
import type { UiContext } from './state';

let pendingSinkingMode: Exclude<BudgetSinkingMode, 'off'> = 'reserve';

export function readBudgetScopeForm(): BudgetScope {
  const sinkingOn = el<HTMLInputElement>('budgetScopeSinking').checked;
  return {
    subscription: el<HTMLInputElement>('budgetScopeSubscription').checked,
    fixedExpense: el<HTMLInputElement>('budgetScopeFixed').checked,
    sinking: sinkingOn ? pendingSinkingMode : 'off',
  };
}

/** 主帳本啟用中的訂閱、固定支出（換算每月）與本月攤提提撥 */
function currentMonthlyAmounts(ctx: UiContext) {
  const snap = ctx.engine.getSnapshot();
  let subscriptionMonthly = 0;
  let fixedMonthly = 0;
  for (const r of snap.recurringItems) {
    if (r.deletedAt || getEffectiveLedgerId(r) !== DEFAULT_LEDGER_ID) continue;
    const m = computeRecurringMonthlyTwd(r, snap.settings);
    if (r.type === CASHFLOW_TYPES.SUBSCRIPTION) subscriptionMonthly += m;
    else if (r.type === CASHFLOW_TYPES.FIXED_EXPENSE) fixedMonthly += m;
  }
  const sinkingMonthly = computeSinkingReserveForMonth(snap.sinkingItems, todayInTimeZone().slice(0, 7));
  return { subscriptionMonthly, fixedMonthly, sinkingMonthly };
}

function syncSinkingModeUi(): void {
  const on = el<HTMLInputElement>('budgetScopeSinking').checked;
  const seg = el('budgetScopeSinkingMode');
  seg.setAttribute('aria-disabled', on ? 'false' : 'true');
  seg.querySelectorAll<HTMLButtonElement>('[data-sinking-mode]').forEach((b) => {
    const active = b.dataset.sinkingMode === pendingSinkingMode;
    b.classList.toggle('active', active);
    b.setAttribute('aria-checked', active ? 'true' : 'false');
    b.disabled = !on;
  });
}

function updateHint(ctx: UiContext): void {
  const scope = readBudgetScopeForm();
  const masked = ctx.state.masked;
  const load = estimateScopedMonthlyLoad(scope, currentMonthlyAmounts(ctx));
  const hint = el('budgetScopeHint');
  const addBtn = el<HTMLButtonElement>('budgetScopeAddBtn');
  const parts: string[] = [];
  if (load > 0) {
    parts.push(`依目前的固定收支與攤提，日常花費以外每月約會多扣 ${fmtMoney(load, masked)}，記得把預算調高。`);
  }
  if (scope.sinking === 'actual') parts.push('「依實際支出」會在記下「稅金與大額」的那個月一次扣掉。');
  hint.textContent = parts.join('');
  if (load > 0) {
    addBtn.style.display = '';
    addBtn.textContent = `預算加上 ${fmtMoney(load, masked)}`;
    addBtn.dataset.amount = String(load);
  } else {
    addBtn.style.display = 'none';
  }
}

export function renderBudgetScopeForm(ctx: UiContext): void {
  const scope = normalizeBudgetScope(ctx.engine.getSnapshot().settings.budgetScope);
  el<HTMLInputElement>('budgetScopeSubscription').checked = scope.subscription;
  el<HTMLInputElement>('budgetScopeFixed').checked = scope.fixedExpense;
  el<HTMLInputElement>('budgetScopeSinking').checked = scope.sinking !== 'off';
  if (scope.sinking !== 'off') pendingSinkingMode = scope.sinking;
  syncSinkingModeUi();
  updateHint(ctx);
}

export function bindBudgetScopeForm(ctx: UiContext): void {
  for (const id of ['budgetScopeSubscription', 'budgetScopeFixed', 'budgetScopeSinking']) {
    el<HTMLInputElement>(id).addEventListener('change', () => {
      syncSinkingModeUi();
      updateHint(ctx);
    });
  }
  el('budgetScopeSinkingMode')
    .querySelectorAll<HTMLButtonElement>('[data-sinking-mode]')
    .forEach((btn) => {
      btn.addEventListener('click', () => {
        pendingSinkingMode = btn.dataset.sinkingMode === 'actual' ? 'actual' : 'reserve';
        syncSinkingModeUi();
        updateHint(ctx);
      });
    });
  el<HTMLButtonElement>('budgetScopeAddBtn').addEventListener('click', () => {
    const btn = el<HTMLButtonElement>('budgetScopeAddBtn');
    const input = el<HTMLInputElement>('budgetInput');
    const current = parseFloat(input.value) || 0;
    input.value = String(Math.round(current + Number(btn.dataset.amount || 0)));
    btn.style.display = 'none';
  });
}
