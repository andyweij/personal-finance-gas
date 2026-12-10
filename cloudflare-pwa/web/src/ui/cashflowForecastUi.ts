import { buildUpcomingObligations, projectAccountLiquidity, type UpcomingObligation } from '../../../shared/cashflowForecast';
import { computeAllSavingsSummary } from '../../../shared/calculations';
import { todayInTimeZone } from '../../../shared/dates';
import type { Ledger } from '../../../shared/types';
import { el, fmtRaw } from './helpers';
import type { UiContext } from './state';

const SOURCE_LABELS: Record<UpcomingObligation['sourceKind'], string> = {
  recurring: '固定收支',
  credit_card_due: '信用卡繳款',
  loan_payment: '貸款月付',
  sinking_due: '攤提到期',
  dividend_estimate: '預估股利',
  insurance_premium: '保費',
};

export function renderCashflowForecast(
  ctx: UiContext, ledger: Ledger, warningsId: string,
  openTransfer: (accountId: string, shortfall: number) => void, showTimeline = false
): void {
  const snap = ctx.engine.getSnapshot();
  const today = todayInTimeZone();
  const obligations = buildUpcomingObligations({
    ...snap, ledgerId: ledger.id, includeDividendEstimates: true, insurancePolicies: snap.settings.insurancePolicies,
  }, today);
  const savings = computeAllSavingsSummary(
    snap.assetItems, snap.cashflowLogs, snap.savingsAdjustments, snap.settings, ledger.id
  );
  const masked = ctx.state.masked;
  const balances = projectAccountLiquidity(obligations, savings.accounts, snap.settings);
  const shortfalls = balances.filter((account) => account.shortfallNative > 0);
  const warnings = el(warningsId);
  warnings.replaceChildren();
  warnings.hidden = shortfalls.length === 0;
  for (const account of shortfalls) {
    const warning = document.createElement('div');
    warning.className = 'forecast-warning';
    const message = document.createElement('span');
    const date = (account.lowestBalanceDate || today).slice(5).replace('-', '/');
    const shortage = account.lowestBalanceDate ? '預計扣款後不足' : '目前低於零';
    message.textContent = `⚠️ ${account.accountName} 於 ${date} ${shortage} ${fmtRaw(account.shortfallNative, account.currency, masked)}`;
    if (obligations.some((item) => item.accountId === account.accountId && item.isEstimate && item.sourceKind !== 'dividend_estimate')) {
      message.textContent += '（含未結帳卡費估計）';
    }
    warning.appendChild(message);
    // v2.35.0: 連到該帳戶的明細頁
    const detail = document.createElement('button');
    detail.type = 'button';
    detail.className = 'btn btn-outline btn-sm';
    detail.textContent = '查看帳戶';
    detail.addEventListener('click', () => {
      ctx.navigateToTab('accounts');
      ctx.state.accountsSelectedId = account.accountId;
      ctx.renderAll();
    });
    warning.appendChild(detail);
    if (!ctx.engine.isLedgerReadOnly(ledger.id)) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn btn-outline btn-sm';
      button.textContent = '⇄ 轉帳補款';
      button.addEventListener('click', () => openTransfer(account.accountId, account.shortfallNative));
      warning.appendChild(button);
    }
    warnings.appendChild(warning);
  }

  if (!showTimeline) return;
  const accountNames = new Map(balances.map((account) => [account.accountId, account.accountName]));
  const count = obligations.length;
  el('assetsForecastSummary').textContent = `${ledger.name} · 共 ${count} 筆待扣／待入`;
  const list = el('assetsForecastTimeline');
  list.replaceChildren();
  if (!count) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = '此帳本未來 30 天沒有預計扣款或入帳。';
    list.appendChild(empty);
    return;
  }
  for (const item of obligations) {
    const row = document.createElement('div');
    row.className = 'forecast-timeline-row';
    const date = document.createElement('time');
    date.dateTime = item.date;
    date.textContent = item.date.slice(5).replace('-', '/');
    row.appendChild(date);

    const summary = document.createElement('div');
    const accountName = item.accountId ? accountNames.get(item.accountId) : '未指定活存';
    if (!masked) {
      const title = document.createElement('strong');
      title.textContent = item.title;
      summary.appendChild(title);
    }
    const detail = document.createElement('div');
    detail.className = 'muted';
    const source = item.installment ? '未綁卡分期' : SOURCE_LABELS[item.sourceKind];
    detail.textContent = masked ? accountName || '' :
      [source, accountName, item.isTrialConversion && '🎁 試用期滿首扣', item.overdue && '已過繳款日未繳', item.isEstimate && '估計', item.sourceKind === 'dividend_estimate' && '不計入最低餘額', item.mergedLoanTitle && `已合併貸款「${item.mergedLoanTitle}」`]
        .filter(Boolean).join(' · ');
    summary.appendChild(detail);
    row.appendChild(summary);
    if (!masked) {
      const amount = document.createElement('span');
      amount.className = 'tnum forecast-timeline-amount';
      amount.textContent = (item.direction === 'out' ? '−' : '+') + fmtRaw(item.amountNative, item.currency, false);
      row.appendChild(amount);
    }
    list.appendChild(row);
  }
}
