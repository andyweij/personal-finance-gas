/**
 * v2.35.0 (Pkg B): 現金與活存帳戶頁 —— 總覽、帳戶卡片列表、單一帳戶明細。
 * 計算全部在 shared/accountOverview.ts；這裡只負責畫面。
 */
import {
  buildAccountOverview,
  listAccountActivity,
  upcomingForAccount,
  type AccountActivityRow,
  type AccountOverviewRow,
} from '../../../shared/accountOverview';
import { addMonthsToYm } from '../../../shared/creditCard';
import { todayInTimeZone } from '../../../shared/dates';
import { getEffectiveLedgerId } from '../../../shared/calculations';
import { DEFAULT_LEDGER_ID } from '../../../shared/constants';
import type { AssetItem } from '../../../shared/types';
import {
  openAccountTransferModal,
  openAssetModal,
  openReconcileModal,
  openSavingsAccountModal,
  openSavingsAdjustmentModal,
} from './assetsTab';
import { renderBankInfoLine, renderTimeDepositLine } from './bankAccountUi';
import { openCashFlowEditModal } from './cashflowEditUi';
import { el, fmtMoney, fmtRaw } from './helpers';
import { getActiveLedgers, renderLedgerSwitcherBar } from './ledgerUi';
import { renderReorderList, startReorder } from './reorderHelper';
import type { UiContext } from './state';

function resolveScope(ctx: UiContext): string {
  const scope = ctx.state.assetsLedgerScope || 'net_worth';
  if (scope === 'net_worth' || scope === 'all') return scope;
  if (getActiveLedgers(ctx).some((l) => l.id === scope)) return scope;
  ctx.state.assetsLedgerScope = 'net_worth';
  return 'net_worth';
}

function shortDate(ymd: string): string {
  return ymd.slice(5).replace('-', '/');
}

function signedRaw(n: number, currency: string, masked: boolean): string {
  if (masked) return fmtRaw(n, currency, true);
  return (n > 0 ? '+' : '') + fmtRaw(n, currency, false);
}

function div(className: string, text?: string): HTMLDivElement {
  const d = document.createElement('div');
  d.className = className;
  if (text !== undefined) d.textContent = text;
  return d;
}

function badge(text: string, tone = ''): HTMLSpanElement {
  const b = document.createElement('span');
  b.className = `badge${tone ? ` ${tone}` : ''}`;
  b.style.marginRight = '0';
  b.textContent = text;
  return b;
}

function button(text: string, className: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = className;
  b.textContent = text;
  b.addEventListener('click', onClick);
  return b;
}

function balanceBlock(row: AccountOverviewRow, masked: boolean): HTMLDivElement {
  const bal = div('account-card-bal tnum' + (row.balanceNative < 0 ? ' neg' : ''));
  const currency = row.account.currency || 'TWD';
  bal.textContent = fmtRaw(row.balanceNative, currency, masked);
  if (currency !== 'TWD') {
    const small = document.createElement('small');
    small.textContent = `≈ ${fmtMoney(row.balanceTwd, masked)}`;
    bal.appendChild(small);
  }
  return bal;
}

function transferOut(ctx: UiContext, acc: AssetItem): void {
  openAccountTransferModal(ctx, acc.id, undefined, { presetAmount: acc.quantityOrAmount });
}

export function renderAccountsTab(ctx: UiContext): void {
  const scope = resolveScope(ctx);
  renderLedgerSwitcherBar(ctx, el('accountsLedgerBar'), {
    mode: 'scope',
    selectedValue: scope,
    onSelect: (next) => {
      ctx.state.assetsLedgerScope = next;
      ctx.renderAll();
    },
  });
  const snap = ctx.engine.getSnapshot();
  const today = todayInTimeZone();
  const overview = buildAccountOverview(snap, scope, today);
  const content = el('accountsContent');
  content.replaceChildren();

  const selected = ctx.state.accountsSelectedId
    ? overview.rows.find((r) => r.account.id === ctx.state.accountsSelectedId)
    : undefined;
  if (ctx.state.accountsSelectedId && !selected) ctx.state.accountsSelectedId = null;

  el('accountsTitle').textContent = selected ? selected.account.itemName : '現金與活存';
  el('accountsBackLabel').textContent = selected ? '全部帳戶' : '返回';
  el('accountsLedgerBar').style.display = selected ? 'none' : '';

  if (selected) renderDetail(ctx, content, selected, today);
  else renderList(ctx, content, overview, scope);
}

function renderList(
  ctx: UiContext, content: HTMLElement, overview: ReturnType<typeof buildAccountOverview>, scope: string
): void {
  const masked = ctx.state.masked;
  const ledgers = getActiveLedgers(ctx);
  const ledgerNames = new Map(ledgers.map((l) => [l.id, l.name]));
  const showLedger = ledgers.length > 1 && (scope === 'net_worth' || scope === 'all');

  const total = div('card accounts-total');
  total.id = 'accountsTotalCard';
  total.appendChild(div('section-label', '現金與活存合計 (TWD)'));
  total.appendChild(div('big-num tnum', fmtMoney(overview.totalTwd, masked)));
  const currencies = div('accounts-currency-list tnum');
  for (const c of overview.byCurrency) {
    const row = div('accounts-currency-row');
    const left = document.createElement('span');
    left.textContent = `${c.currency} ${fmtRaw(c.totalNative, c.currency, masked)}`;
    const right = document.createElement('span');
    right.textContent = c.currency === 'TWD' ? '' : `≈ ${fmtMoney(c.totalTwd, masked)}`;
    row.appendChild(left);
    row.appendChild(right);
    currencies.appendChild(row);
  }
  if (overview.byCurrency.length > 1) total.appendChild(currencies);
  content.appendChild(total);

  if (!overview.rows.length) {
    const empty = div('list-empty');
    empty.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:10px';
    empty.appendChild(div('', '這個範圍還沒有活存或定存／現金帳戶'));
    const defaultLedger = scope !== 'net_worth' && scope !== 'all' ? scope : DEFAULT_LEDGER_ID;
    empty.appendChild(button('+ 新增活存', 'btn btn-tinted btn-sm', () => openSavingsAccountModal(ctx, null, defaultLedger)));
    content.appendChild(empty);
    return;
  }

  // v2.64.0（Pkg M3 §5.2-1）：排序從資產頁搬到這裡。reorderAssets 會略過唯讀帳本的帳戶，
  // 所以門檻與清單都只算可編輯的連動活存，避免「拖完卻沒有任何變更」。
  const sortable = overview.rows.filter(
    (r) => r.kind === 'linked_savings' && !ctx.engine.isLedgerReadOnly(getEffectiveLedgerId(r.account))
  );
  if (ctx.state.reorderSection === 'accounts_savings' && sortable.length >= 2) {
    const reorderBox = div('');
    reorderBox.id = 'accountsReorderList';
    renderReorderList(ctx, {
      container: reorderBox,
      section: 'accounts_savings',
      items: sortable.map((r) => ({
        id: r.account.id,
        title: r.account.itemName,
        badge: r.account.isDefaultSavings ? '★ 預設' : r.account.currency || 'TWD',
        subtitle: `目前餘額 ${fmtRaw(r.balanceNative, r.account.currency || 'TWD', masked)}`,
      })),
      onSave: (orderedIds) => ctx.engine.reorderAssets(orderedIds),
      onReRender: () => renderAccountsTab(ctx),
    });
    content.appendChild(reorderBox);
    return;
  }
  if (sortable.length >= 2) {
    const head = div('section-heading');
    head.appendChild(document.createElement('span')).textContent = '帳戶';
    const sortBtn = button('⇅ 排序', 'section-sort-btn', () =>
      startReorder(ctx, 'accounts_savings', sortable.map((r) => r.account.id))
    );
    sortBtn.id = 'accountsReorderBtn';
    head.appendChild(sortBtn);
    content.appendChild(head);
  }

  const list = div('accounts-list');
  list.id = 'accountsList';
  for (const row of overview.rows) {
    const acc = row.account;
    const card = div('card compact account-card');
    card.dataset.accountId = acc.id;
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    const open = () => {
      ctx.state.accountsSelectedId = acc.id;
      ctx.state.accountsMonth = null;
      renderAccountsTab(ctx);
      window.scrollTo({ top: 0 });
    };
    card.addEventListener('click', open);
    card.addEventListener('keydown', (e) => {
      if (e.target === card && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        open();
      }
    });

    const top = div('account-card-top');
    const name = div('account-card-name');
    name.appendChild(document.createTextNode(acc.itemName));
    if (showLedger) name.appendChild(badge(ledgerNames.get(getEffectiveLedgerId(acc)) || '主帳本'));
    if (acc.isDefaultSavings) name.appendChild(badge('★ 預設', 'green'));
    if (row.kind === 'cash_like') name.appendChild(badge(acc.tdStartDate ? '定存' : acc.subCategory));
    top.appendChild(name);
    top.appendChild(balanceBlock(row, masked));
    card.appendChild(top);

    const bankLine = renderBankInfoLine(ctx, acc);
    if (bankLine) card.appendChild(bankLine);
    const tdLine = renderTimeDepositLine(ctx, acc, {
      readOnly: ctx.engine.isLedgerReadOnly(getEffectiveLedgerId(acc)),
      onTransfer: (a) => transferOut(ctx, a),
    });
    if (tdLine) {
      tdLine.addEventListener('click', (e) => e.stopPropagation());
      card.appendChild(tdLine);
    }

    if (row.kind === 'linked_savings') {
      const meta = div('account-card-meta tnum');
      const currency = acc.currency || 'TWD';
      const inSpan = document.createElement('span');
      inSpan.textContent = `本月存入 ${fmtRaw(row.monthInNative ?? 0, currency, masked)}`;
      const outSpan = document.createElement('span');
      outSpan.textContent = `支出與轉出 ${fmtRaw(row.monthOutNative ?? 0, currency, masked)}`;
      meta.appendChild(inSpan);
      meta.appendChild(outSpan);
      if (row.lastActivityDate) {
        const last = document.createElement('span');
        last.textContent = `最後往來 ${shortDate(row.lastActivityDate)}`;
        meta.appendChild(last);
      }
      card.appendChild(meta);
      if (row.shortfallNative > 0) {
        card.appendChild(
          div(
            'account-card-warn tnum',
            `⚠️ 未來 30 天預計最低 ${fmtRaw(row.lowestIn30DaysNative ?? 0, currency, masked)}` +
              (row.lowestDate ? `（${shortDate(row.lowestDate)}）` : '')
          )
        );
      }
    }
    list.appendChild(card);
  }
  content.appendChild(list);
}

function activityLabel(item: AccountActivityRow): { title: string; type: string } {
  if (item.kind === 'cashflow') return { title: item.log.itemName || item.log.category, type: item.log.type };
  const type = item.isTransfer ? '帳戶互轉' : item.signedNative >= 0 ? '存入' : '轉出';
  return { title: item.adjustment.note || type, type };
}

function renderDetail(ctx: UiContext, content: HTMLElement, row: AccountOverviewRow, today: string): void {
  const masked = ctx.state.masked;
  const acc = row.account;
  const currency = acc.currency || 'TWD';
  const readOnly = ctx.engine.isLedgerReadOnly(getEffectiveLedgerId(acc));
  const snap = ctx.engine.getSnapshot();

  const head = div('card');
  head.id = 'accountDetailCard';
  head.appendChild(div('section-label', row.kind === 'linked_savings' ? '連動活存 · 目前餘額' : `${acc.subCategory} · 目前餘額`));
  const big = div('big-num tnum', fmtRaw(row.balanceNative, currency, masked));
  head.appendChild(big);
  if (currency !== 'TWD') head.appendChild(div('item-sub tnum', `≈ ${fmtMoney(row.balanceTwd, masked)}`));
  if (row.kind === 'linked_savings' && acc.balanceAnchorDate) {
    head.appendChild(div('item-sub', `基準生效日 ${acc.balanceAnchorDate}`));
  }
  const bankLine = renderBankInfoLine(ctx, acc);
  if (bankLine) head.appendChild(bankLine);
  const tdLine = renderTimeDepositLine(ctx, acc, { readOnly, onTransfer: (a) => transferOut(ctx, a) });
  if (tdLine) {
    const term = div('item-sub', `起存日 ${acc.tdStartDate}`);
    head.appendChild(tdLine);
    head.appendChild(term);
  }

  if (!readOnly) {
    const actions = div('account-detail-actions');
    if (row.kind === 'linked_savings') {
      actions.appendChild(
        button('記一筆', 'btn btn-primary btn-sm', () => {
          ctx.state.activeLedgerId = getEffectiveLedgerId(acc);
          ctx.state.logLinkedAccountId = acc.id;
          ctx.state.logLinkedAccountTouched = true;
          ctx.openQuickAdd();
        })
      );
    }
    actions.appendChild(button('⇄ 轉帳', 'btn btn-tinted btn-sm', () => openAccountTransferModal(ctx, acc.id)));
    if (row.kind === 'linked_savings') {
      actions.appendChild(button('存入／轉出', 'btn btn-outline btn-sm', () => openSavingsAdjustmentModal(ctx, acc)));
      // v2.64.0（Pkg M3 §5.2-1）：對帳校準從資產頁活存區搬到帳戶詳情（月結精靈只在月底開放，不能替代）
      const reconcile = button('對帳校準', 'btn btn-outline btn-sm', () => openReconcileModal(ctx, acc));
      reconcile.id = 'accountReconcileBtn';
      actions.appendChild(reconcile);
    }
    actions.appendChild(
      button('編輯帳戶', 'btn btn-outline btn-sm', () =>
        row.kind === 'linked_savings' ? openSavingsAccountModal(ctx, acc) : openAssetModal(ctx, acc)
      )
    );
    head.appendChild(actions);
  }
  content.appendChild(head);

  // 往來紀錄
  const activityCard = div('card');
  activityCard.id = 'accountActivityCard';
  activityCard.appendChild(div('section-label', '往來紀錄'));
  if (row.kind !== 'linked_savings') {
    activityCard.appendChild(div('muted', '此類帳戶不保留逐筆紀錄：轉帳與更新會直接改變餘額。'));
    content.appendChild(activityCard);
    return;
  }
  const month = ctx.state.accountsMonth || today.slice(0, 7);
  const nav = div('month-nav');
  const shift = (delta: number) => {
    ctx.state.accountsMonth = addMonthsToYm(month, delta);
    renderAccountsTab(ctx);
  };
  const prev = button('‹', 'btn btn-outline btn-sm', () => shift(-1));
  prev.setAttribute('aria-label', '上個月');
  const label = document.createElement('span');
  label.className = 'month-label';
  label.id = 'accountActivityMonth';
  label.textContent = month;
  const next = button('›', 'btn btn-outline btn-sm', () => shift(1));
  next.setAttribute('aria-label', '下個月');
  next.disabled = month >= today.slice(0, 7);
  nav.appendChild(prev);
  nav.appendChild(label);
  nav.appendChild(next);
  activityCard.appendChild(nav);

  const items = listAccountActivity(snap, acc.id, month);
  if (!items.length) activityCard.appendChild(div('muted', '這個月沒有往來紀錄。'));
  for (const item of items) {
    const { title, type } = activityLabel(item);
    const line = div('account-activity-row' + (item.affectsBalance ? '' : ' pre-anchor'));
    const main = div('account-activity-main');
    main.appendChild(div('account-activity-title', title));
    main.appendChild(div('account-activity-sub', `${shortDate(item.date)} · ${type}`));
    const amt = div('account-activity-amt tnum');
    amt.appendChild(document.createTextNode(signedRaw(item.signedNative, currency, masked)));
    const after = document.createElement('small');
    after.textContent =
      item.balanceAfterNative === null ? '不影響餘額' : `餘額 ${fmtRaw(item.balanceAfterNative, currency, masked)}`;
    amt.appendChild(after);
    line.appendChild(main);
    line.appendChild(amt);
    if (item.kind === 'cashflow' && !readOnly) {
      line.classList.add('clickable');
      line.addEventListener('click', () => openCashFlowEditModal(ctx, item.log));
    }
    activityCard.appendChild(line);
  }
  content.appendChild(activityCard);

  // 未來 30 天
  const upcoming = upcomingForAccount(snap, acc, today);
  const upCard = div('card');
  upCard.appendChild(div('section-label', '未來 30 天預計收支'));
  if (!upcoming.length) upCard.appendChild(div('muted', '未來 30 天沒有預計扣款或入帳。'));
  for (const item of upcoming) {
    const line = div('account-activity-row');
    const main = div('account-activity-main');
    main.appendChild(div('account-activity-title', masked ? '•••' : item.title));
    main.appendChild(div('account-activity-sub', `${shortDate(item.date)}${item.isEstimate ? ' · 估計' : ''}`));
    const amt = div('account-activity-amt tnum', signedRaw(item.direction === 'out' ? -item.amountNative : item.amountNative, item.currency, masked));
    line.appendChild(main);
    line.appendChild(amt);
    upCard.appendChild(line);
  }
  content.appendChild(upCard);
}
