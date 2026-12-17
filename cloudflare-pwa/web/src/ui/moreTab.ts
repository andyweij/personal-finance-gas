/**
 * v2.2.0 簡潔版「更多」：固定收支、大額攤提、水電分攤、預算、目標、拆帳、帳本、設定的入口。
 * 每一列只是帶到既有的分頁／區塊或開啟既有的設定視窗，不另外實作功能。
 * v2.2.1: 列的內容由 featureEntries.ts 產生；每個入口的動作寫在 MORE_ACTIONS（缺一個 TypeScript 就會報錯）。
 */
import { whenRegionReady } from './deferredUi';
import { computeSinkingReserveForMonth } from '../../../shared/calculations';
import { todayInTimeZone } from '../../../shared/dates';
import { normalizeEnabledCurrencies } from '../../../shared/validation';
import { openAssetSection } from './assetSections';
import { openCalculatorFor } from './calculatorUi';
import { MORE_FOLDED_GROUPS, MORE_GROUP_TITLES, getMoreGroups, type MoreEntryId, type MoreFeatureEntry, type MoreGroup } from './featureEntries';
import { el, fmtMoney, fmtNum } from './helpers';
import { openHelpGuideModal } from './helpGuideEntry';
import { getActiveLedgers, openLedgerManagerModal } from './ledgerUi';
import { openSecurityModal } from './securityUi';
import { openMonthlyWrapped } from './monthlyWrappedEntry';
import { openYearlyWrapped } from './yearlyWrappedEntry';
import { openProjectTagsModal } from './projectTagsEntry';
import { openCardPickerModal } from './cardPickerEntry';
import { openCategoryRulesModal } from './categoryRulesEntry';
import { openDividendTaxModal } from './dividendTaxEntry';
import { openInsuranceModal } from './insuranceEntry';
import { openMonthCloseWizard } from './monthCloseEntry';
import { openEinvoiceImportModal } from './einvoiceImportEntry';
import { openFeatureFinder } from './featureFinderEntry';
import { buildProjectSummaries } from '../../../shared/projectTags';
import { buildSubscriptionRadar } from '../../../shared/subscriptionRadar';
import { computeSplitReceivablesSummary } from '../../../shared/splits';
import { liveMemos } from '../../../shared/memo';
import type { AppUiState, UiContext } from './state';
import { getCurrentUiVariant } from './uiVariant';

const CHEVRON_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>';

export function openToolsSubtab(ctx: UiContext, sub: AppUiState['toolsSubtab']): void {
  ctx.navigateToTab('tools');
  document.querySelector<HTMLButtonElement>(`#toolsSubtabBar [data-tools-sub="${sub}"]`)?.click();
}

function scrollToSection(ctx: UiContext, tab: AppUiState['activeTab'], id: string): void {
  ctx.navigateToTab(tab);
  whenRegionReady(el(`tab-${tab}`), () => {
    const target = document.getElementById(id);
    if (!target || ctx.state.activeTab !== tab) return;
    openAssetSection(target);
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}

/** 每一個「更多」入口的動作。新增入口到 featureEntries.ts 後，這裡沒補上會編譯失敗。 */
export const MORE_ACTIONS: Record<MoreEntryId, (ctx: UiContext) => void> = {
  recurring: (ctx) => openToolsSubtab(ctx, 'recurring'),
  sinking: (ctx) => openToolsSubtab(ctx, 'sinking'),
  utility: (ctx) => openToolsSubtab(ctx, 'utility'),
  cash_split: (ctx) => openToolsSubtab(ctx, 'cashsplit'),
  memo: (ctx) => openToolsSubtab(ctx, 'memo'),
  monthly_wrapped: (ctx) => openMonthlyWrapped(ctx),
  yearly_wrapped: (ctx) => openYearlyWrapped(ctx),
  projects: (ctx) => openProjectTagsModal(ctx),
  card_picker: (ctx) => openCardPickerModal(ctx),
  category_rules: (ctx) => openCategoryRulesModal(ctx),
  dividend_tax: (ctx) => openDividendTaxModal(ctx),
  insurance: (ctx) => openInsuranceModal(ctx),
  month_close: (ctx) => openMonthCloseWizard(ctx),
  budget_settings: (ctx) => scrollToSection(ctx, 'overview', 'budgetForm'),
  goals: (ctx) => scrollToSection(ctx, 'overview', 'overviewGoalsCard'),
  splits: (ctx) => scrollToSection(ctx, 'assets', 'assetsSplitsCard'),
  calculator: () => openCalculatorFor(null),
  ledgers: (ctx) => openLedgerManagerModal(ctx),
  // 經典版頂端的匯率小標籤在簡潔版是隱藏的，但點擊事件照樣有效
  fx: () => document.getElementById('fxTopPill')?.click(),
  einvoice_import: (ctx) => openEinvoiceImportModal(ctx),
  settings: (ctx) => openSecurityModal(ctx),
  help: () => openHelpGuideModal(),
};

/** v2.62.0: 「年度與進階工具」的展開偏好（只存 '0'／'1'，§1-3） */
const LOW_FREQ_OPEN_KEY = 'finance_more_low_freq_open_v1';
/** 收合時 <summary> 的副標題，讓使用者知道裡面有什麼 */
const FOLD_HINTS: Partial<Record<MoreGroup, string>> = {
  low_freq: '回顧圖卡、目標、報稅、保單、分攤計算…',
};

function readFoldOpen(): boolean {
  try {
    return localStorage.getItem(LOW_FREQ_OPEN_KEY) === '1';
  } catch {
    return false;
  }
}

function writeFoldOpen(open: boolean): void {
  try {
    localStorage.setItem(LOW_FREQ_OPEN_KEY, open ? '1' : '0');
  } catch {
    /* ignore */
  }
}

function buildMoreRow(ctx: UiContext, entry: MoreFeatureEntry): HTMLButtonElement {
  const row = document.createElement('button');
  row.type = 'button';
  row.className = 'more-row';
  row.dataset.moreAction = entry.id;
  // read by tests/e2e/ui-variants.e2e.mjs to check where the row leads
  row.dataset.expect = JSON.stringify(entry.simple.outcome);

  const icon = document.createElement('span');
  icon.className = 'more-row-icon';
  icon.style.background = entry.simple.color;
  icon.setAttribute('aria-hidden', 'true');
  icon.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${entry.simple.icon}</svg>`;
  const label = document.createElement('span');
  label.className = 'more-row-label';
  label.textContent = entry.label;
  row.appendChild(icon);
  row.appendChild(label);
  if (entry.simple.hintId) {
    const hint = document.createElement('span');
    hint.className = 'more-row-hint tnum';
    hint.id = entry.simple.hintId;
    row.appendChild(hint);
  }
  row.insertAdjacentHTML('beforeend', CHEVRON_SVG);

  const action = MORE_ACTIONS[entry.id as MoreEntryId];
  row.addEventListener('click', () => action(ctx));
  return row;
}

function buildMoreEntries(ctx: UiContext): void {
  const container = el('moreEntries');
  container.innerHTML = '';
  for (const { group, entries } of getMoreGroups()) {
    if (!entries.length) continue;
    const list = document.createElement('div');
    list.className = 'list-group';
    for (const entry of entries) list.appendChild(buildMoreRow(ctx, entry));

    if (MORE_FOLDED_GROUPS.has(group)) {
      // 低頻工具預設收合；點開一次後記在這台裝置（§3.2 A）
      const fold = document.createElement('details');
      fold.className = 'more-group more-fold';
      fold.id = 'moreLowFreqFold';
      fold.open = readFoldOpen();
      const summary = document.createElement('summary');
      summary.className = 'more-group-title more-fold-summary';
      const title = document.createElement('span');
      title.textContent = MORE_GROUP_TITLES[group];
      summary.appendChild(title);
      const hint = FOLD_HINTS[group];
      if (hint) {
        const sub = document.createElement('span');
        sub.className = 'more-fold-hint';
        sub.textContent = hint;
        summary.appendChild(sub);
      }
      fold.appendChild(summary);
      fold.appendChild(list);
      fold.addEventListener('toggle', () => writeFoldOpen(fold.open));
      container.appendChild(fold);
    } else {
      const wrap = document.createElement('div');
      wrap.className = 'more-group';
      const title = document.createElement('div');
      title.className = 'more-group-title';
      title.textContent = MORE_GROUP_TITLES[group];
      wrap.appendChild(title);
      wrap.appendChild(list);
      container.appendChild(wrap);
    }
  }
}

function setHint(id: string, text: string): void {
  const node = document.getElementById(id);
  if (node) node.textContent = text;
}

export function renderMoreTab(ctx: UiContext): void {
  const snap = ctx.engine.getSnapshot();
  const masked = ctx.state.masked;
  // v2.62.0: 固定收支與訂閱雷達合併成一列（§3.2 B）
  const activeRecurring = snap.recurringItems.filter((r) => !r.deletedAt && r.status === '啟用').length;
  const radar = buildSubscriptionRadar(snap.recurringItems, snap.settings, todayInTimeZone());
  const recurringParts: string[] = [];
  if (activeRecurring) recurringParts.push(`${activeRecurring} 項`);
  if (radar.trials.length > 0) recurringParts.push(`${radar.trials.length} 項試用中`);
  else if (radar.monthlyTotalTwd > 0) recurringParts.push(`訂閱 ${fmtMoney(radar.monthlyTotalTwd, masked, '')}/月`);
  setHint('moreRecurringHint', recurringParts.join(' · '));
  const splits = computeSplitReceivablesSummary(snap.splitReceivables || [], snap.settings);
  const openSplits = splits.items.filter((i) => i.isOutstanding).length;
  setHint('moreSplitsHint', openSplits ? `${openSplits} 筆未結清 · ${fmtMoney(splits.totalOutstandingTwd, masked, '')}` : '');
  const memoCount = liveMemos(snap.memos).length;
  setHint('moreMemoHint', memoCount ? `${memoCount} 則` : '');
  const activeProjCount = buildProjectSummaries(snap.cashflowLogs, snap.settings.projectBudgets).filter((p) => !p.archived).length;
  setHint('moreProjectsHint', activeProjCount > 0 ? `${activeProjCount} 個進行中` : '');
  const ruleCount = (snap.settings.categoryRules || []).filter((r) => r.enabled).length;
  setHint('moreCategoryRulesHint', ruleCount > 0 ? `${ruleCount} 條啟用` : '');
  const sinkingNow = computeSinkingReserveForMonth(snap.sinkingItems, todayInTimeZone().slice(0, 7));
  setHint('moreSinkingHint', sinkingNow > 0 ? `本月 ${fmtMoney(sinkingNow, masked, '')}` : '');
  setHint(
    'moreBudgetHint',
    `${fmtMoney(snap.settings.monthlyDailyBudget, masked, '')} · ${fmtNum(snap.settings.emergencyTargetMonths)} 個月`
  );
  setHint('moreLedgersHint', `${getActiveLedgers(ctx).length} 本`);
  const fxExtra = normalizeEnabledCurrencies(snap.settings.enabledCurrencies).filter((c) => c !== 'TWD' && c !== 'USD').length;
  setHint(
    'moreFxHint',
    `USD ${Number(snap.settings.usdTwdRate || 32.5).toFixed(2)}${fxExtra > 0 ? ` · +${fxExtra}幣` : ''}${snap.settings.autoFxEnabled === false ? ' · 手動' : ''}`
  );

  // 水電分攤只在帳號有開啟時顯示（與工具分頁的子分頁同步）
  const utilityBtn = document.querySelector<HTMLButtonElement>('#toolsSubtabBar [data-tools-sub="utility"]');
  const utilityRow = document.querySelector<HTMLElement>('[data-more-action="utility"]');
  if (utilityRow) utilityRow.style.display = utilityBtn && utilityBtn.style.display === 'none' ? 'none' : '';

  const variant = getCurrentUiVariant();
  document.querySelectorAll<HTMLButtonElement>('[data-ui-variant]').forEach((b) => {
    const on = b.dataset.uiVariant === variant;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', on ? 'true' : 'false');
  });
}

export function bindMoreTabEvents(ctx: UiContext): void {
  buildMoreEntries(ctx);
  el('moreFeatureSearch').addEventListener('click', () => openFeatureFinder(ctx));
  document.querySelectorAll<HTMLButtonElement>('[data-ui-variant]').forEach((btn) => {
    btn.addEventListener('click', () => {
      ctx.setUiVariant(btn.dataset.uiVariant === 'simple' ? 'simple' : 'classic');
    });
  });
}
