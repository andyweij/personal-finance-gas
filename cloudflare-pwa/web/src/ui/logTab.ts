import { clearManualWarranty, syncManualWarrantyScope } from './warrantyEntry';
import { renderCashflowForecast } from './cashflowForecastUi';
import { getCurrentUiVariant } from './uiVariant';
import { createCashflowMemoBadge } from './memoWidgets';
import { computeMonthDailyCalendar, groupLogsByDate } from '../../../shared/ledgerGrouping';
import { getCashFlowEditPolicy } from '../../../shared/cashflowEdit';
import { createLedgerDeleteQueue } from './ledgerDeleteQueue';
import { todayInTimeZone } from '../../../shared/dates';
import { computeBudgetUsage, describeBudgetUsage, resolveLedgerBudgetScope } from '../../../shared/budget';
import { computeCategoryBudgetStatuses } from '../../../shared/categoryBudget';
import { extractProjectTags, listSuggestedProjectTags } from '../../../shared/projectTags';
import { recommendCreditCards } from '../../../shared/cardPerks';
import { ALL_CASHFLOW_TYPES, CASHFLOW_TYPES, DEFAULT_LEDGER_ID } from '../../../shared/constants';
import { isSupportedCurrency, resolveFxRate } from '../../../shared/currency';
import { getEffectiveCategoriesForType, normalizeEnabledCurrencies } from '../../../shared/validation';
import {
  aggregatePeriodMetrics,
  compareBySortOrder,
  computeAllSavingsSummary,
  computeSinkingReserveForMonth,
  filterCashFlowsByLedgerScope,
  getEffectiveLedgerId,
  isCashFlowConsumption,
  isCashFlowIncome,
  SINKING_LINK_NONE,
} from '../../../shared/calculations';
import { computeAllCreditCardsSummary } from '../../../shared/creditCard';
import { exportCashFlowCsv } from '../../../shared/csv';
import {
  collectAvailableCategories,
  searchCashFlowLogs,
  splitHighlightSegments,
  type LedgerDatePreset,
  type LedgerSearchFilter,
  type LedgerSearchResult,
} from '../../../shared/ledgerSearch';
import type { AssetItem, CashFlowLog, Ledger } from '../../../shared/types';
import { openAccountTransferModal, openSavingsAccountModal } from './assetEntries';
import { renderCategoryBudgetBars } from './categoryBudgetUi';
import { openProjectTagsModal } from './projectTagsEntry';
import { openCashFlowEditModal } from './cashflowEditUi';
import { downloadTextFile, el, fmtMoney, fmtNum, showToast, TRASH_SVG, fmtPct } from './helpers';
import { getActiveLedgers, renderLedgerSwitcherBar, resolveActiveLedger } from './ledgerUi';
import {
  CATEGORY_RULE_KEYWORD_MAX,
  CATEGORY_RULES_MAX,
  matchCategoryRule,
  normalizeForMatch,
} from '../../../shared/categoryRules';
import { openCategoryRulesModal } from './categoryRulesEntry';
import { canAiSuggestCategory, suggestCategoryByAi } from './aiCategorizeUi';
import type { AiCategoryPick } from '../../../shared/aiCategorize';
import { openCustomCategoriesModal, renderQuickTemplatesStrip, syncLogFormTypeAndCurrencyDom } from './quickTemplatesUi';
import { createDefaultLedgerSearchState, type UiContext } from './state';


const LEDGER_VIEW_KEY = 'finance_ledger_view_v1';
const deleteQueues = new WeakMap<UiContext['engine'], ReturnType<typeof createLedgerDeleteQueue>>();

export function readLedgerView(): UiContext['state']['ledgerMode'] {
  try {
    return localStorage.getItem(LEDGER_VIEW_KEY) === 'calendar' ? 'calendar' : 'list';
  } catch {
    return 'list';
  }
}

export function saveLedgerView(mode: UiContext['state']['ledgerMode']): void {
  try {
    localStorage.setItem(LEDGER_VIEW_KEY, mode);
  } catch {
    // The in-memory view stays available when storage is blocked.
  }
}

function renderLedgerUndo(ctx: UiContext): void {
  const queue = deleteQueues.get(ctx.engine);
  queue?.reconcile();
  const latest = queue?.latest();
  const toast = el('ledgerUndoToast');
  toast.hidden = !latest;
  if (!latest || !queue) return;
  const others = queue.count() - 1;
  el('ledgerUndoText').textContent = `已刪除「${latest.itemName || latest.category}」${others ? ` · 另有 ${others} 筆待刪除` : ''}`;
}

export async function flushLedgerDeletes(ctx: UiContext): Promise<void> {
  await deleteQueues.get(ctx.engine)?.flush();
}

export function bindLedgerUndo(ctx: UiContext): void {
  el('ledgerUndoBtn').addEventListener('click', () => deleteQueues.get(ctx.engine)?.undoLatest());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void flushLedgerDeletes(ctx);
  });
  window.addEventListener('pagehide', () => void flushLedgerDeletes(ctx));
}

function queueLedgerDelete(ctx: UiContext, item: CashFlowLog): void {
  const engine = ctx.engine;
  let queue = deleteQueues.get(engine);
  if (!queue) {
    queue = createLedgerDeleteQueue(
      () => engine.getSnapshot().cashflowLogs,
      async (log) => {
        await engine.deleteCashFlow(log.id, log);
        if (ctx.engine === engine) ctx.scheduleSync();
      },
      () => {
        if (ctx.engine !== engine) return;
        renderLedgerUndo(ctx);
        ctx.renderAll();
      },
      (error) => showToast(error instanceof Error ? error.message : '刪除失敗', 'error')
    );
    deleteQueues.set(engine, queue);
  }
  queue.enqueue(item);
}

function copyLedgerEntry(ctx: UiContext, item: CashFlowLog): void {
  const ledgerId = getEffectiveLedgerId(item);
  if (ctx.engine.isLedgerReadOnly(ledgerId)) return;
  if (ctx.state.activeLedgerId !== ledgerId) {
    ctx.state.activeLedgerId = ledgerId;
    try {
      localStorage.setItem('finance_active_ledger_id', ledgerId);
    } catch {
      // The copied entry keeps its ledger for this session.
    }
  }
  clearManualWarranty();
  ctx.state.logType = item.type;
  ctx.state.logCategory = item.category;
  el('categoryChips').dataset.copiedCategory = item.category;
  ctx.state.logCurrency = item.currency;
  ctx.state.logLinkedAccountId = item.linkedAccountId || null;
  ctx.state.logLinkedAccountTouched = true;
  el<HTMLInputElement>('dateInput').value = getTodayYmd();
  el<HTMLInputElement>('itemNameInput').value = item.itemName;
  el<HTMLInputElement>('amountInput').value = String(item.amount);
  el<HTMLInputElement>('noteInput').value = '';
  el<HTMLInputElement>('makeRecurringCheckbox').checked = false;
  delete el('logSinkingSelect').dataset.touched;
  renderLogTab(ctx);
  syncLogFormTypeAndCurrencyDom(ctx);
  ctx.openQuickAdd(false);
  el<HTMLInputElement>('amountInput').focus();
}

function createSwipeLedgerRow(
  ctx: UiContext,
  item: CashFlowLog,
  accounts: Map<string, string>,
  tokens: string[],
  ledgers: Map<string, string> | null
): HTMLElement {
  const row = createLedgerRow(ctx, item, accounts, tokens, ledgers);
  if (!ALL_CASHFLOW_TYPES.includes(item.type) || !row.classList.contains('editable')) return row;

  const snap = ctx.engine.getSnapshot();
  const policy = getCashFlowEditPolicy(item, { splitReceivables: snap.splitReceivables });
  const canDelete = !policy.notice && !item.recurringDedupKey
    && !/^\[(?:呆帳\/免還|轉帳手續費|繳卡費手續費)/.test(item.note)
    && !snap.stockTransactions?.some((tx) => !tx.deletedAt && tx.linkedCashflowId === item.id);

  const wrap = document.createElement('div');
  wrap.className = 'ledger-swipe';
  const actions = document.createElement('div');
  actions.className = 'ledger-swipe-actions';
  actions.inert = true;
  const button = (label: string, className: string, action: () => void) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = className;
    btn.textContent = label;
    btn.addEventListener('click', action);
    actions.appendChild(btn);
  };
  button('複製', 'btn btn-tinted btn-sm', () => copyLedgerEntry(ctx, item));
  if (canDelete) {
    button('刪除', 'btn btn-danger btn-sm', () => queueLedgerDelete(ctx, item));
  } else if (policy.notice) {
    button('說明', 'btn btn-outline btn-sm', () => openCashFlowEditModal(ctx, item));
  }
  wrap.appendChild(actions);
  wrap.appendChild(row);

  const setOpen = (open: boolean) => {
    wrap.classList.toggle('swipe-open', open);
    actions.inert = !open;
    row.inert = open;
    if (open) {
      for (const previous of wrap.closest('#recentList, #calDayList')?.querySelectorAll('.swipe-open') || []) {
        if (previous !== wrap) previous.dispatchEvent(new Event('close-swipe'));
      }
    }
  };
  let start: { x: number; y: number; id: number } | undefined;
  let swipeAt = -Infinity;
  wrap.addEventListener('pointerdown', (event) => {
    swipeAt = -Infinity;
    if (event.pointerType !== 'touch' || !event.isPrimary) return;
    start = { x: event.clientX, y: event.clientY, id: event.pointerId };
  });
  wrap.addEventListener('pointercancel', () => { start = undefined; });
  wrap.addEventListener('pointerup', (event) => {
    if (!start || start.id !== event.pointerId) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    start = undefined;
    if (Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy)) {
      swipeAt = event.timeStamp;
      setOpen(dx < 0);
    }
  });
  wrap.addEventListener('click', (event) => {
    if (event.timeStamp - swipeAt > 400) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  wrap.addEventListener('close-swipe', () => setOpen(false));
  wrap.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && wrap.classList.contains('swipe-open')) {
      setOpen(false);
      row.focus();
    }
  });
  return wrap;
}

/**
 * v1.15.0 review finding 5: accounts an entry can be linked to — linked savings and credit cards (a card charge links
 * the entry to the card). Used for the account name shown on a row, the account filter and account-name search.
 */
export function linkableAccountNames(snap: { assetItems: AssetItem[] }): Map<string, string> {
  return new Map(
    snap.assetItems
      .filter((a) => !a.deletedAt && (a.isLinkedSavings || a.isCreditCard))
      .map((a) => [a.id, a.itemName] as [string, string])
  );
}

function creditCardIds(snap: { assetItems: AssetItem[] }): Set<string> {
  return new Set(snap.assetItems.filter((a) => !a.deletedAt && a.isCreditCard).map((a) => a.id));
}

export function getSelectedYearMonth(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}`;
}

export function getTodayYmd(): string {
  return todayInTimeZone(); // v1.8.15: "today" is the APP_TIMEZONE date, like the server
}

let lastRuleUndo: { prevCategory: string; prevItemName: string } | null = null;
const promptedSaveRuleItems = new Set<string>();

function buildAllCategoriesByType(ctx: UiContext): Record<string, string[]> {
  const custom = ctx.engine.getSnapshot().settings.customCategories;
  const map: Record<string, string[]> = {};
  for (const t of ALL_CASHFLOW_TYPES) {
    map[t] = getEffectiveCategoriesForType(t, custom);
  }
  return map;
}

export function clearAutoCategoryRuleUi(ctx?: UiContext): void {
  lastRuleUndo = null;
  cancelAiCategorySuggest();
  aiSkipItemName = '';
  if (ctx) ctx.state.logCategoryTouched = false;
  const bar = document.getElementById('logRuleAppliedBar');
  if (bar) {
    bar.hidden = true;
    bar.innerHTML = '';
  }
  const prompt = document.getElementById('logRuleSavePrompt');
  if (prompt) {
    prompt.hidden = true;
    prompt.innerHTML = '';
  }
}

/**
 * @param opts.fromHistory 品名剛從自動完成清單（歷史紀錄）帶入、分類也照歷史選好了：規則仍優先，
 *   但規則沒命中時不再問 AI（AI 只補規則與歷史都沒結果的情況）
 */
export function applyAutoCategoryRuleToForm(ctx: UiContext, opts?: { fromHistory?: boolean }): void {
  if (opts?.fromHistory) {
    const name = (document.getElementById('itemNameInput') as HTMLInputElement | null)?.value || '';
    aiSkipItemName = normalizeForMatch(name);
  }
  if (ctx.state.logCategoryTouched) return;
  const itemEl = document.getElementById('itemNameInput') as HTMLInputElement | null;
  const noteEl = document.getElementById('noteInput') as HTMLInputElement | null;
  const bar = document.getElementById('logRuleAppliedBar');
  if (!itemEl || !bar) return;

  const itemName = itemEl.value.trim();
  const note = noteEl?.value.trim() || '';
  if (!itemName && !note) {
    bar.hidden = true;
    bar.innerHTML = '';
    lastRuleUndo = null;
    cancelAiCategorySuggest();
    return;
  }

  const snap = ctx.engine.getSnapshot();
  const rules = snap.settings.categoryRules || [];
  const hit =
    rules.length > 0
      ? matchCategoryRule(rules, { itemName, note, type: ctx.state.logType }, buildAllCategoriesByType(ctx))
      : null;
  if (!hit) {
    // v2.70.0（Pkg AC1）：規則沒命中時，請 AI 從目前類型的分類中挑一個（只用品名）
    scheduleAiCategorySuggest(ctx);
    return;
  }
  cancelAiCategorySuggest();

  const prevCategory = ctx.state.logCategory;
  const prevItemName = itemEl.value;
  lastRuleUndo = { prevCategory, prevItemName };

  ctx.state.logCategory = hit.category;
  if (hit.rule.renameTo) {
    itemEl.value = hit.itemName;
  }

  bar.innerHTML = '';
  const text = document.createElement('span');
  text.className = 'rule-applied-text';
  text.textContent = `📌 依規則：${hit.rule.keyword} → ${hit.category}`;
  bar.appendChild(text);
  appendUndoAndManage(ctx, bar, itemEl);
  bar.hidden = false;

  renderLogCategories(ctx);
}

/** 規則或 AI 帶出分類後的「復原」與 ⚙️（管理規則） */
function appendUndoAndManage(ctx: UiContext, bar: HTMLElement, itemEl: HTMLInputElement): void {
  const undoBtn = document.createElement('button');
  undoBtn.type = 'button';
  undoBtn.className = 'rule-applied-link';
  undoBtn.textContent = '復原';
  undoBtn.addEventListener('click', () => {
    const undo = lastRuleUndo;
    ctx.state.logCategoryTouched = true;
    if (undo) {
      ctx.state.logCategory = undo.prevCategory;
      itemEl.value = undo.prevItemName;
    }
    lastRuleUndo = null;
    bar.hidden = true;
    bar.innerHTML = '';
    const prompt = document.getElementById('logRuleSavePrompt');
    if (prompt) {
      prompt.hidden = true;
      prompt.innerHTML = '';
    }
    renderLogCategories(ctx);
  });
  const manageBtn = document.createElement('button');
  manageBtn.type = 'button';
  manageBtn.className = 'rule-applied-link';
  manageBtn.title = '管理自動分類規則';
  manageBtn.setAttribute('aria-label', '管理自動分類規則');
  manageBtn.textContent = '⚙️';
  manageBtn.addEventListener('click', () => openCategoryRulesModal(ctx));
  bar.appendChild(undoBtn);
  bar.appendChild(manageBtn);
}

/* ------------------------------------------------ v2.70.0（Pkg AC1）AI 補分類 */

const AI_SUGGEST_DEBOUNCE_MS = 400;
/** 「是不是」只列出機率至少這麼高的候選 */
const AI_SUGGEST_MIN_SHOWN_P = 0.05;
let aiSuggestTimer: ReturnType<typeof setTimeout> | null = null;
/** 每次排程或取消都加一，舊的回應回來時就知道已經過時 */
let aiSuggestSeq = 0;
/** 分類已照歷史紀錄帶出的品名（正規化後）；同一個品名不再問 AI */
let aiSkipItemName = '';

function cancelAiCategorySuggest(): void {
  aiSuggestSeq += 1;
  if (aiSuggestTimer) {
    clearTimeout(aiSuggestTimer);
    aiSuggestTimer = null;
  }
}

function scheduleAiCategorySuggest(ctx: UiContext): void {
  cancelAiCategorySuggest();
  if (ctx.state.logCategoryTouched || !canAiSuggestCategory()) return;
  const itemName = (document.getElementById('itemNameInput') as HTMLInputElement | null)?.value || '';
  if (aiSkipItemName && normalizeForMatch(itemName) === aiSkipItemName) return;
  const seq = aiSuggestSeq;
  aiSuggestTimer = setTimeout(() => {
    aiSuggestTimer = null;
    void runAiCategorySuggest(ctx, seq);
  }, AI_SUGGEST_DEBOUNCE_MS);
}

async function runAiCategorySuggest(ctx: UiContext, seq: number): Promise<void> {
  const itemEl = document.getElementById('itemNameInput') as HTMLInputElement | null;
  if (!itemEl || ctx.state.logCategoryTouched) return;
  const itemName = itemEl.value.trim();
  if (!itemName) return;
  const type = ctx.state.logType;
  const categories = getEffectiveCategoriesForType(type, ctx.engine.getSnapshot().settings.customCategories);
  if (categories.length < 2) return;

  const pick = await suggestCategoryByAi(type, itemName, categories);
  // 回應回來前：品名、類型改了，使用者自己點了分類，或又排了新的請求 → 丟棄
  if (seq !== aiSuggestSeq || !pick) return;
  if (ctx.state.logCategoryTouched || ctx.state.logType !== type || itemEl.value.trim() !== itemName) return;
  renderAiCategoryPick(ctx, pick, itemEl);
}

function formatAiPercent(p: number): string {
  return `${Math.round(p * 100)}%`;
}

function renderAiCategoryPick(ctx: UiContext, pick: AiCategoryPick, itemEl: HTMLInputElement): void {
  const bar = document.getElementById('logRuleAppliedBar');
  if (!bar) return;
  const candidates = pick.candidates.filter((c) => c.type === ctx.state.logType);
  const top = candidates[0];
  if (!top) return;
  bar.innerHTML = '';

  if (pick.level === 'auto') {
    lastRuleUndo = { prevCategory: ctx.state.logCategory, prevItemName: itemEl.value };
    ctx.state.logCategory = top.category;
    const text = document.createElement('span');
    text.className = 'rule-applied-text';
    text.textContent = `✨ AI：${top.category}（${formatAiPercent(top.p)}）`;
    text.title = '規則沒有對到，由 AI 從你的分類中挑選';
    bar.appendChild(text);
    appendUndoAndManage(ctx, bar, itemEl);
    bar.hidden = false;
    renderLogCategories(ctx);
    maybeOfferSaveCategoryRule(ctx, top.category);
    return;
  }

  // suggest：不改目前的分類，只列出候選讓使用者點
  const label = document.createElement('span');
  label.className = 'rule-applied-text ai-suggest-label';
  label.textContent = '✨ 是不是：';
  label.title = '規則沒有對到，AI 的猜測（不確定時只列出來，不會自動選）';
  bar.appendChild(label);
  for (const c of candidates.filter((x) => x.p >= AI_SUGGEST_MIN_SHOWN_P)) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chip-btn sm ai-cat-candidate';
    btn.textContent = `${c.category} ${formatAiPercent(c.p)}`;
    btn.addEventListener('click', () => selectLogCategoryByUser(ctx, c.category));
    bar.appendChild(btn);
  }
  bar.hidden = false;
}

function maybeOfferSaveCategoryRule(ctx: UiContext, chosenCategory: string): void {
  const prompt = document.getElementById('logRuleSavePrompt');
  const itemEl = document.getElementById('itemNameInput') as HTMLInputElement | null;
  if (!prompt || !itemEl) return;
  const itemName = itemEl.value.trim();
  const norm = normalizeForMatch(itemName);
  if (
    !norm ||
    itemName.length > CATEGORY_RULE_KEYWORD_MAX ||
    norm === normalizeForMatch(chosenCategory) ||
    promptedSaveRuleItems.has(norm)
  ) {
    return;
  }
  const snap = ctx.engine.getSnapshot();
  const rules = snap.settings.categoryRules || [];
  if (rules.length >= CATEGORY_RULES_MAX) return;
  const categoriesByType = buildAllCategoriesByType(ctx);
  const existingHit = matchCategoryRule(
    rules,
    { itemName, type: ctx.state.logType },
    categoriesByType
  );
  if (existingHit && existingHit.category === chosenCategory) return;

  promptedSaveRuleItems.add(norm);
  prompt.innerHTML = '';
  const msg = document.createElement('span');
  msg.textContent = `要把「${itemName} → ${chosenCategory}」存成規則嗎？`;
  const saveBtn = document.createElement('button');
  saveBtn.type = 'button';
  saveBtn.className = 'btn btn-tinted btn-sm';
  saveBtn.textContent = '存成規則';
  saveBtn.addEventListener('click', async () => {
    try {
      const latest = [...(ctx.engine.getSnapshot().settings.categoryRules || [])];
      if (latest.length >= CATEGORY_RULES_MAX) {
        showToast(`自動分類規則已達上限 ${CATEGORY_RULES_MAX} 條`, 'error');
        return;
      }
      latest.push({
        id: crypto.randomUUID(),
        keyword: itemName.slice(0, CATEGORY_RULE_KEYWORD_MAX),
        field: 'any',
        type: ctx.state.logType,
        category: chosenCategory,
        enabled: true,
      });
      await ctx.engine.saveCategoryRules(latest);
      ctx.scheduleSync();
      prompt.hidden = true;
      prompt.innerHTML = '';
      showToast(`已建立規則：${itemName} → ${chosenCategory}`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '建立規則失敗', 'error');
    }
  });
  const dismissBtn = document.createElement('button');
  dismissBtn.type = 'button';
  dismissBtn.className = 'rule-applied-link';
  dismissBtn.textContent = '不用了';
  dismissBtn.addEventListener('click', () => {
    prompt.hidden = true;
    prompt.innerHTML = '';
  });
  prompt.appendChild(msg);
  prompt.appendChild(saveBtn);
  prompt.appendChild(dismissBtn);
  prompt.hidden = false;
}

/** 使用者自己選了分類（點分類列，或點 AI 列出的候選） */
function selectLogCategoryByUser(ctx: UiContext, c: string): void {
  const box = el('categoryChips');
  if (c !== box.dataset.copiedCategory) delete box.dataset.copiedCategory;
  ctx.state.logCategory = c;
  ctx.state.logCategoryTouched = true;
  lastRuleUndo = null;
  cancelAiCategorySuggest();
  const bar = document.getElementById('logRuleAppliedBar');
  if (bar) {
    bar.hidden = true;
    bar.innerHTML = '';
  }
  renderLogCategories(ctx);
  maybeOfferSaveCategoryRule(ctx, c);
}

export function renderLogCategories(ctx: UiContext): void {
  const box = el('categoryChips');
  box.innerHTML = '';
  const snap = ctx.engine.getSnapshot();
  const cats = getEffectiveCategoriesForType(ctx.state.logType, snap.settings.customCategories);
  if (!cats.includes(ctx.state.logCategory)) {
    if (ctx.state.logCategory && box.dataset.copiedCategory === ctx.state.logCategory) {
      cats.push(ctx.state.logCategory);
    } else {
      ctx.state.logCategory = cats[0];
    }
  }
  for (const c of cats) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip-btn sm' + (c === ctx.state.logCategory ? ' active' : '');
    b.textContent = c;
    b.addEventListener('click', () => selectLogCategoryByUser(ctx, c));
    box.appendChild(b);
  }
  const addCatBtn = document.createElement('button');
  addCatBtn.type = 'button';
  addCatBtn.className = 'chip-btn sm cat-add-chip';
  addCatBtn.textContent = '+ 自訂';
  addCatBtn.title = `管理「${ctx.state.logType}」自訂分類`;
  addCatBtn.addEventListener('click', () => openCustomCategoriesModal(ctx, ctx.state.logType));
  box.appendChild(addCatBtn);
  renderLogCategoryBudgetHint(ctx);
  renderCardRecommendBar(ctx);
}

/** v2.39.0: 選擇有設分類子預算的分類時，顯示本月剩餘額度細字提示 */
function renderLogCategoryBudgetHint(ctx: UiContext): void {
  const hint = document.getElementById('logCategoryBudgetHint');
  if (!hint) return;
  const activeLedger = resolveActiveLedger(ctx);
  if (activeLedger.id !== DEFAULT_LEDGER_ID || !isCashFlowConsumption(ctx.state.logType)) {
    hint.style.display = 'none';
    return;
  }
  const snap = ctx.engine.getSnapshot();
  const ym = getSelectedYearMonth(ctx.state.selectedYear, ctx.state.selectedMonth);
  const monthLogs = snap.cashflowLogs.filter(
    (l) => !l.deletedAt && getEffectiveLedgerId(l) === DEFAULT_LEDGER_ID && l.yearMonth === ym
  );
  const statuses = computeCategoryBudgetStatuses(monthLogs, snap.settings.categoryBudgets, {
    sinkingItems: snap.sinkingItems,
    useSinkingCoverage: true,
  });
  const matched = statuses.find((s) => s.category === ctx.state.logCategory);
  if (!matched) {
    hint.style.display = 'none';
    return;
  }
  hint.style.display = '';
  const remPct = Math.max(0, Math.round((100 - matched.usagePct) * 10) / 10);
  if (ctx.state.masked) {
    hint.textContent = matched.remainingTwd >= 0 ? `本月此分類剩 ${remPct}%` : `⚠️ 本月此分類已超支（${fmtPct(matched.usagePct, 0)}）`;
  } else {
    hint.textContent =
      matched.remainingTwd >= 0
        ? `本月「${matched.category}」剩餘 ${fmtMoney(matched.remainingTwd, false)}（上限 ${fmtMoney(matched.limitTwd, false)}）`
        : `⚠️ 本月「${matched.category}」已超支 ${fmtMoney(Math.abs(matched.remainingTwd), false)}`;
  }
  hint.style.color = matched.level === 'over' ? 'var(--neg)' : matched.level === 'warn' ? 'var(--warn, #d97706)' : '';
}

/** v2.40.0: 備註欄下方的 #專案標籤 快捷晶片 */
export function renderNoteTagChips(ctx: UiContext): void {
  const host = document.getElementById('noteTagChips');
  const noteInput = document.getElementById('noteInput') as HTMLInputElement | null;
  if (!host || !noteInput) return;
  const snap = ctx.engine.getSnapshot();
  const activeLedger = resolveActiveLedger(ctx);
  const ledgerLogs = snap.cashflowLogs.filter((l) => !l.deletedAt && getEffectiveLedgerId(l) === activeLedger.id);
  const tags = listSuggestedProjectTags(ledgerLogs, snap.settings.projectBudgets, 8);
  host.innerHTML = '';
  host.hidden = tags.length === 0;
  if (!tags.length) return;
  for (const tag of tags) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chip-btn sm note-tag-chip';
    btn.textContent = `#${tag}`;
    btn.addEventListener('click', () => {
      const cur = noteInput.value.trim();
      const token = `#${tag}`;
      if (!cur.toLowerCase().includes(token.toLowerCase())) {
        noteInput.value = cur ? `${cur} ${token} ` : `${token} `;
      }
      noteInput.focus();
      noteInput.dispatchEvent(new Event('input'));
    });
    host.appendChild(btn);
  }
}

/** v2.42.0: 記帳表單即時刷卡推薦列 */
export function renderCardRecommendBar(ctx: UiContext): void {
  const host = document.getElementById('cardRecommendBar');
  if (!host) return;
  if (!isCashFlowConsumption(ctx.state.logType)) {
    host.hidden = true;
    return;
  }
  const snap = ctx.engine.getSnapshot();
  const activeLedger = resolveActiveLedger(ctx);
  const amount = Math.max(0, Number((document.getElementById('amountInput') as HTMLInputElement | null)?.value || 0));
  const itemName = (document.getElementById('itemNameInput') as HTMLInputElement | null)?.value.trim() || '';
  const note = (document.getElementById('noteInput') as HTMLInputElement | null)?.value.trim() || '';
  const dateYmd = (document.getElementById('dateInput') as HTMLInputElement | null)?.value.trim() || todayInTimeZone();

  const recs = recommendCreditCards(
    {
      category: ctx.state.logCategory,
      itemName,
      note,
      amountNative: amount,
      currency: ctx.state.logCurrency || 'TWD',
      dateYmd,
      ledgerId: activeLedger.id,
    },
    snap.assetItems,
    snap.cashflowLogs,
    snap.settings
  );

  const hasAnyPerks = recs.some((r) => r.matchedRule !== null);
  if (!recs.length || !hasAnyPerks) {
    host.hidden = true;
    return;
  }

  const best = recs[0];
  const selectedRec = recs.find((r) => r.card.id === ctx.state.logLinkedAccountId) || null;
  const masked = ctx.state.masked;

  host.hidden = false;
  host.innerHTML = '';

  const textSpan = document.createElement('span');
  textSpan.className = 'tnum';
  if (selectedRec && selectedRec.cappedOut && best.card.id !== selectedRec.card.id && best.effectiveRatePct > selectedRec.effectiveRatePct) {
    textSpan.textContent = `⚠️ 此卡「${selectedRec.matchedRule?.label}」本期已滿額，改刷「${best.card.itemName}」享 ${fmtPct(best.effectiveRatePct, 2)}`;
  } else {
    const capText =
      best.remainingSpendNative !== null && !best.cappedOut
        ? ` · 尚可刷 ${fmtMoney(best.remainingSpendNative, masked, '')}`
        : '';
    const ruleLabel = best.matchedRule ? `${best.matchedRule.label}${capText}` : `距繳款 ${best.daysToDue} 天`;
    textSpan.textContent = `💳 推薦刷「${best.card.itemName}」${fmtPct(best.effectiveRatePct, 2)}（${ruleLabel}）`;
  }
  host.appendChild(textSpan);

  if (ctx.state.logLinkedAccountId !== best.card.id) {
    const pickBtn = document.createElement('button');
    pickBtn.type = 'button';
    pickBtn.className = 'btn btn-tinted btn-sm';
    pickBtn.textContent = '選用';
    pickBtn.addEventListener('click', () => {
      ctx.state.logLinkedAccountId = best.card.id;
      ctx.state.logLinkedAccountTouched = true;
      renderSavingsStripAndChips(ctx);
      renderCardRecommendBar(ctx);
    });
    host.appendChild(pickBtn);
  }
}

/**
 * v2.5.0: 「對應攤提」select — only for 稅金與大額 in the main ledger (攤提 belong to it). Until the user picks
 * something, the 攤提 whose name appears in the item name is selected, else「不屬於任何攤提」.
 */
export function renderSinkingLinkField(ctx: UiContext): void {
  const field = document.getElementById('logSinkingField');
  const select = document.getElementById('logSinkingSelect') as HTMLSelectElement | null;
  if (!field || !select) return;
  const snap = ctx.engine.getSnapshot();
  const isMain = resolveActiveLedger(ctx).id === DEFAULT_LEDGER_ID;
  const show = ctx.state.logType === CASHFLOW_TYPES.TAX_LARGE && isMain;
  field.style.display = show ? '' : 'none';
  if (!show) return;
  const items = snap.sinkingItems.filter((s) => !s.deletedAt && s.status === '啟用').slice().sort(compareBySortOrder);
  const touched = select.dataset.touched === '1';
  const previous = select.value;
  const name = (document.getElementById('itemNameInput') as HTMLInputElement | null)?.value.trim() || '';
  const auto = items.find((s) => s.itemName && name.includes(s.itemName))?.id || SINKING_LINK_NONE;
  select.innerHTML = '';
  const none = document.createElement('option');
  none.value = SINKING_LINK_NONE;
  none.textContent = '不屬於任何攤提（當月直接計入）';
  select.appendChild(none);
  for (const s of items) {
    const o = document.createElement('option');
    o.value = s.id;
    o.textContent = s.itemName;
    select.appendChild(o);
  }
  select.value = touched && [...select.options].some((o) => o.value === previous) ? previous : auto;
  el('logSinkingHint').textContent =
    select.value === SINKING_LINK_NONE
      ? '月度總支出會在這個月計入這筆金額。'
      : '這筆已由攤提的每月提撥平均計入，月度總支出不會再算一次。';
}

export function renderLogCurrencyButtons(ctx: UiContext): void {
  const seg = document.getElementById('logCurrencySeg');
  if (!seg) return;
  const enabled = normalizeEnabledCurrencies(ctx.engine.getSnapshot().settings.enabledCurrencies);
  const curr = String(ctx.state.logCurrency || 'TWD').trim().toUpperCase();
  if (!isSupportedCurrency(curr)) {
    ctx.state.logCurrency = 'TWD';
  }
  const displayCodes =
    isSupportedCurrency(ctx.state.logCurrency) && !enabled.includes(ctx.state.logCurrency)
      ? [...enabled, ctx.state.logCurrency]
      : enabled;
  seg.innerHTML = '';
  for (const code of displayCodes) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'mini-seg-btn curr-btn' + (code === ctx.state.logCurrency ? ' active' : '');
    btn.dataset.curr = code;
    btn.textContent = code;
    if (!enabled.includes(code)) {
      btn.title = `${code}（未啟用幣別，由範本或歷史建議暫時帶入）`;
    }
    btn.addEventListener('click', () => {
      ctx.state.logCurrency = code;
      renderLogCurrencyButtons(ctx);
      updateFxPreview(ctx);
    });
    seg.appendChild(btn);
  }
}

export function updateFxPreview(ctx: UiContext): void {
  const preview = el('fxPreview');
  const val = parseFloat(el<HTMLInputElement>('amountInput').value);
  const settings = ctx.engine.getSnapshot().settings;
  if (ctx.state.logCurrency !== 'TWD' && !Number.isNaN(val) && val > 0) {
    const rate = resolveFxRate(ctx.state.logCurrency, settings);
    preview.textContent = `≈ NT$ ${fmtNum(Math.round(val * rate))} (${rate})`;
  } else {
    preview.textContent = '';
  }
  updateSavingsPreview(ctx);
}

export function updateSavingsPreview(ctx: UiContext): void {
  const preview = el('savingsDeltaPreview');
  const snap = ctx.engine.getSnapshot();
  const activeLedger = resolveActiveLedger(ctx);
  const savings = computeAllSavingsSummary(
    snap.assetItems,
    snap.cashflowLogs,
    snap.savingsAdjustments || [],
    snap.settings,
    activeLedger.id
  );
  const selected = savings.accounts.find((a) => a.account.id === ctx.state.logLinkedAccountId);
  const ccSummary = computeAllCreditCardsSummary(
    snap.assetItems,
    snap.cashflowLogs,
    snap.savingsAdjustments || [],
    snap.installmentPlans || [],
    snap.settings,
    activeLedger.id
  );
  const selectedCard = ccSummary.cards.find((c) => c.card.id === ctx.state.logLinkedAccountId);

  if (!selected && !selectedCard) {
    preview.style.display = 'none';
    preview.innerHTML = '';
    return;
  }

  const rawAmt = parseFloat(el<HTMLInputElement>('amountInput').value);
  const dateVal = el<HTMLInputElement>('dateInput').value || getTodayYmd();

  if (selectedCard) {
    const beforeAnchor = Boolean(
      selectedCard.card.balanceAnchorDate && dateVal < selectedCard.card.balanceAnchorDate
    );
    preview.style.display = 'flex';
    preview.innerHTML = '';

    if (Number.isNaN(rawAmt) || rawAmt <= 0) {
      const left = document.createElement('span');
      left.textContent = `💳 ${selectedCard.card.itemName} 目前未繳`;
      const right = document.createElement('strong');
      right.className = selectedCard.currentBalanceTwd > 0 ? 'delta-neg' : 'delta-pos';
      right.textContent = fmtMoney(selectedCard.currentBalanceTwd, ctx.state.masked);
      preview.appendChild(left);
      preview.appendChild(right);
      return;
    }

    if (beforeAnchor) {
      const warn = document.createElement('span');
      warn.className = 'delta-warn';
      warn.textContent = `日期早於 ${selectedCard.card.itemName} 基準日 (${selectedCard.card.balanceAnchorDate})，寫入後不影響目前未繳`;
      preview.appendChild(warn);
      return;
    }

    const twdDeltaAbs = Math.round(rawAmt * resolveFxRate(ctx.state.logCurrency, snap.settings));
    const isInc = isCashFlowIncome(ctx.state.logType);
    const signedLiabilityDelta = isInc ? -twdDeltaAbs : twdDeltaAbs;
    const afterUnpaid = selectedCard.currentBalanceTwd + signedLiabilityDelta;

    const left = document.createElement('span');
    left.textContent = `💳 ${selectedCard.card.itemName} 未繳：${fmtMoney(selectedCard.currentBalanceTwd, ctx.state.masked)} → `;
    const afterStrong = document.createElement('strong');
    afterStrong.className = afterUnpaid > 0 ? 'delta-neg' : 'delta-pos';
    afterStrong.textContent = fmtMoney(afterUnpaid, ctx.state.masked);
    left.appendChild(afterStrong);

    const deltaSpan = document.createElement('span');
    deltaSpan.className = isInc ? 'delta-pos' : 'delta-neg';
    deltaSpan.textContent = ctx.state.masked
      ? isInc
        ? '退款 -•••'
        : '刷卡 +•••'
      : `${isInc ? '退款 -' : '刷卡 +'}${fmtNum(twdDeltaAbs)}`;

    preview.appendChild(left);
    preview.appendChild(deltaSpan);
    return;
  }

  if (!selected) return;
  const beforeAnchor = Boolean(
    selected.account.balanceAnchorDate && dateVal < selected.account.balanceAnchorDate
  );

  preview.style.display = 'flex';
  preview.innerHTML = '';

  if (Number.isNaN(rawAmt) || rawAmt <= 0) {
    const left = document.createElement('span');
    left.textContent = `${selected.account.itemName} 目前餘額`;
    const right = document.createElement('strong');
    right.className = selected.currentBalanceTwd < 0 ? 'delta-neg' : 'delta-pos';
    right.textContent = fmtMoney(selected.currentBalanceTwd, ctx.state.masked);
    preview.appendChild(left);
    preview.appendChild(right);
    return;
  }

  if (beforeAnchor) {
    const warn = document.createElement('span');
    warn.className = 'delta-warn';
    warn.textContent = `日期早於 ${selected.account.itemName} 基準日 (${selected.account.balanceAnchorDate})，寫入後不影響目前餘額`;
    preview.appendChild(warn);
    return;
  }

  const twdDeltaAbs = Math.round(rawAmt * resolveFxRate(ctx.state.logCurrency, snap.settings));
  const isInc = isCashFlowIncome(ctx.state.logType);
  const signedDelta = isInc ? twdDeltaAbs : -twdDeltaAbs;
  const afterBal = selected.currentBalanceTwd + signedDelta;

  const left = document.createElement('span');
  left.textContent = `${selected.account.itemName}：${fmtMoney(selected.currentBalanceTwd, ctx.state.masked)} → `;
  const afterStrong = document.createElement('strong');
  afterStrong.className = afterBal < 0 ? 'delta-neg' : 'delta-pos';
  afterStrong.textContent = fmtMoney(afterBal, ctx.state.masked);
  left.appendChild(afterStrong);

  const deltaSpan = document.createElement('span');
  deltaSpan.className = isInc ? 'delta-pos' : 'delta-neg';
  deltaSpan.textContent = ctx.state.masked
    ? isInc
      ? '+•••'
      : '-•••'
    : `${isInc ? '+' : '-'}${fmtNum(twdDeltaAbs)}`;

  preview.appendChild(left);
  preview.appendChild(deltaSpan);
}

function renderSavingsStripAndChips(ctx: UiContext): void {
  const snap = ctx.engine.getSnapshot();
  const activeLedger = resolveActiveLedger(ctx);
  const savings = computeAllSavingsSummary(
    snap.assetItems,
    snap.cashflowLogs,
    snap.savingsAdjustments || [],
    snap.settings,
    activeLedger.id
  );

  const ccSummary = computeAllCreditCardsSummary(
    snap.assetItems,
    snap.cashflowLogs,
    snap.savingsAdjustments || [],
    snap.installmentPlans || [],
    snap.settings,
    activeLedger.id
  );

  // Keep selected linked savings / credit card account in sync with available accounts in this ledger
  const validLinkedIds = new Set<string>([
    ...savings.accounts.map((a) => a.account.id),
    ...ccSummary.cards.map((c) => c.card.id),
  ]);
  if (!ctx.state.logLinkedAccountTouched) {
    ctx.state.logLinkedAccountId = savings.defaultAccountId;
  } else if (
    ctx.state.logLinkedAccountId &&
    !validLinkedIds.has(ctx.state.logLinkedAccountId)
  ) {
    ctx.state.logLinkedAccountId = savings.defaultAccountId;
    ctx.state.logLinkedAccountTouched = false;
  }

  // 1. Live savings balance strip
  const countPill = el('savingsAccountCountPill');
  const totalEl = el('logSavingsTotal');
  const chevron = el('savingsChevron');
  const toggleBtn = el('savingsStripToggle');
  const bodyEl = el('savingsStripBody');

  countPill.textContent = savings.accounts.length ? `${savings.accounts.length} 個帳戶` : '未建立';
  if (!savings.accounts.length) {
    totalEl.className = 'savings-strip-total empty';
    totalEl.textContent = '點此建立活存';
  } else {
    totalEl.className = 'savings-strip-total tnum' + (savings.totalSavingsTwd < 0 ? ' neg' : '');
    totalEl.textContent = fmtMoney(savings.totalSavingsTwd, ctx.state.masked);
  }

  toggleBtn.setAttribute('aria-expanded', String(ctx.state.savingsExpanded));
  chevron.classList.toggle('open', ctx.state.savingsExpanded);
  bodyEl.style.display = ctx.state.savingsExpanded ? 'flex' : 'none';
  bodyEl.innerHTML = '';

  if (ctx.state.savingsExpanded) {
    if (!savings.accounts.length) {
      const hint = document.createElement('div');
      hint.className = 'muted';
      hint.textContent = `在「${activeLedger.name}」建立活存帳戶後，此帳本的記帳將即時加減該帳戶餘額。`;
      const createBtn = document.createElement('button');
      createBtn.type = 'button';
      createBtn.className = 'btn btn-tinted btn-sm';
      createBtn.textContent = `+ 建立「${activeLedger.name}」活存帳戶`;
      createBtn.addEventListener('click', () => {
        ctx.state.assetsLedgerScope = activeLedger.includeInNetWorth ? 'net_worth' : activeLedger.id;
        ctx.navigateToTab('assets');
        openSavingsAccountModal(ctx, null, activeLedger.id);
      });
      bodyEl.appendChild(hint);
      bodyEl.appendChild(createBtn);
    } else {
      for (const s of savings.accounts) {
        const row = document.createElement('div');
        row.className = 'savings-mini-row';
        const name = document.createElement('span');
        name.className = 'savings-mini-name';
        name.textContent = `${s.account.isDefaultSavings ? '★ ' : ''}${s.account.itemName}`;
        const val = document.createElement('span');
        val.className = 'savings-mini-val tnum' + (s.currentBalanceTwd < 0 ? ' neg' : '');
        val.textContent = fmtMoney(s.currentBalanceTwd, ctx.state.masked);
        row.appendChild(name);
        row.appendChild(val);
        bodyEl.appendChild(row);
      }
      const actionRow = document.createElement('div');
      actionRow.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:4px';
      const transferBtn = document.createElement('button');
      transferBtn.type = 'button';
      transferBtn.className = 'btn btn-tinted btn-sm';
      transferBtn.textContent = '⇄ 帳戶互轉';
      transferBtn.addEventListener('click', () => {
        const presetId = ctx.state.logLinkedAccountId || savings.defaultAccountId || savings.accounts[0]?.account.id;
        openAccountTransferModal(ctx, presetId);
      });
      const manageBtn = document.createElement('button');
      manageBtn.type = 'button';
      manageBtn.className = 'btn btn-outline btn-sm';
      manageBtn.textContent = '管理活存 / 存入';
      manageBtn.addEventListener('click', () => {
        ctx.state.assetsLedgerScope = activeLedger.includeInNetWorth ? 'net_worth' : activeLedger.id;
        ctx.navigateToTab('assets');
      });
      actionRow.appendChild(transferBtn);
      actionRow.appendChild(manageBtn);
      bodyEl.appendChild(actionRow);
    }
  }

  // 2. Quick Entry linked savings & credit card chips
  const chipsBox = el('logSavingsChips');
  chipsBox.innerHTML = '';
  const noLinkable = !savings.accounts.length && !ccSummary.cards.length;
  // v2.62.0: 沒有可連動的帳戶時，簡潔版把這一區收進「更多選項」（只剩建立帳戶的按鈕）
  el('logSavingsField').toggleAttribute('data-empty', noLinkable);
  if (noLinkable) {
    const setupBtn = document.createElement('button');
    setupBtn.type = 'button';
    setupBtn.className = 'chip-btn sm';
    setupBtn.textContent = `+ 建立「${activeLedger.name}」活存帳戶`;
    setupBtn.addEventListener('click', () => {
      ctx.state.assetsLedgerScope = activeLedger.includeInNetWorth ? 'net_worth' : activeLedger.id;
      ctx.navigateToTab('assets');
      openSavingsAccountModal(ctx, null, activeLedger.id);
    });
    chipsBox.appendChild(setupBtn);
  } else {
    for (const s of savings.accounts) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'chip-btn sm' + (ctx.state.logLinkedAccountId === s.account.id ? ' active' : '');
      chip.textContent = `${s.account.isDefaultSavings ? '★ ' : ''}${s.account.itemName}`;
      chip.addEventListener('click', () => {
        ctx.state.logLinkedAccountId = s.account.id;
        ctx.state.logLinkedAccountTouched = true;
        renderSavingsStripAndChips(ctx);
      });
      chipsBox.appendChild(chip);
    }
    for (const c of ccSummary.cards) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'chip-btn sm' + (ctx.state.logLinkedAccountId === c.card.id ? ' active' : '');
      chip.textContent = `💳 ${c.card.itemName}`;
      chip.addEventListener('click', () => {
        ctx.state.logLinkedAccountId = c.card.id;
        ctx.state.logLinkedAccountTouched = true;
        renderSavingsStripAndChips(ctx);
      });
      chipsBox.appendChild(chip);
    }
    const noneChip = document.createElement('button');
    noneChip.type = 'button';
    noneChip.className = 'chip-btn sm' + (ctx.state.logLinkedAccountId === null ? ' active' : '');
    noneChip.textContent = '不連動';
    noneChip.addEventListener('click', () => {
      ctx.state.logLinkedAccountId = null;
      ctx.state.logLinkedAccountTouched = true;
      renderSavingsStripAndChips(ctx);
    });
    chipsBox.appendChild(noneChip);
  }

  updateSavingsPreview(ctx);
}

function appendHighlightedText(container: HTMLElement, text: string, tokens: string[]): void {
  const segs = splitHighlightSegments(text, tokens);
  for (const seg of segs) {
    if (seg.match) {
      const mark = document.createElement('mark');
      mark.className = 'search-hit';
      mark.textContent = seg.text;
      container.appendChild(mark);
    } else {
      container.appendChild(document.createTextNode(seg.text));
    }
  }
}

function parseOptionalAmount(raw: string): number | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function buildLedgerSearchFilter(ctx: UiContext, activeLedgerId: string, ym: string): LedgerSearchFilter {
  const s = ctx.state.ledgerSearch;
  const ledgerScope =
    s.scopeMode === 'all' ? 'all' : s.scopeMode === 'net_worth' ? 'net_worth' : activeLedgerId;
  return {
    query: s.query,
    datePreset: s.datePreset,
    anchorYm: ym,
    dateFrom: s.dateFrom,
    dateTo: s.dateTo,
    types: s.types,
    category: s.category,
    linkedAccountId: s.linkedAccountId,
    minAmount: parseOptionalAmount(s.minAmount),
    maxAmount: parseOptionalAmount(s.maxAmount),
    ids: s.ids && s.ids.length > 0 ? s.ids : undefined,
    ledgerScope,
  };
}

function countAdvancedFilters(ctx: UiContext): number {
  const s = ctx.state.ledgerSearch;
  let count = 0;
  if (s.scopeMode !== 'active') count++;
  if (s.types.length > 0) count++;
  if (s.category) count++;
  if (s.linkedAccountId) count++;
  if (parseOptionalAmount(s.minAmount) !== null || parseOptionalAmount(s.maxAmount) !== null) count++;
  if (s.datePreset === 'custom' && (s.dateFrom || s.dateTo)) count++;
  if (s.ids && s.ids.length > 0) count++;
  return count;
}

function formatEffectiveRangeLabel(
  preset: LedgerDatePreset,
  range: { from: string | null; to: string | null },
  swapped: boolean
): string {
  if (preset === 'all') return '全部期間';
  const from = range.from || '最早';
  const to = range.to || '最新';
  return `${from} ～ ${to}${swapped ? '（已對調）' : ''}`;
}

export function createLedgerRow(
  ctx: UiContext,
  item: CashFlowLog,
  savingsNameById: Map<string, string>,
  tokens: string[] = [],
  ledgerNameById: Map<string, string> | null = null
): HTMLDivElement {
  const row = document.createElement('div');
  row.className = 'list-row';
  const isInc = item.type.includes('收入');
  const isInv = item.type === '投資流出';
  const dotColor = isInc ? 'var(--pos-bar)' : isInv ? 'var(--primary)' : 'var(--text-muted)';

  const leading = document.createElement('div');
  leading.className = 'row-leading';
  const dotBox = document.createElement('div');
  dotBox.className = 'type-dot-box';
  const dot = document.createElement('span');
  dot.className = 'type-dot';
  dot.style.background = dotColor;
  dotBox.appendChild(dot);

  const main = document.createElement('div');
  main.className = 'item-main';
  const t = document.createElement('div');
  t.className = 'item-title';
  appendHighlightedText(t, item.itemName || item.category, tokens);
  const memoBadge = createCashflowMemoBadge(ctx, item.id);
  if (memoBadge) t.appendChild(memoBadge);
  const sub = document.createElement('div');
  sub.className = 'item-sub tnum';
  const accName = item.linkedAccountId ? savingsNameById.get(item.linkedAccountId) : null;
  const ledgerTag =
    ledgerNameById && ctx.state.ledgerSearch.scopeMode !== 'active'
      ? ledgerNameById.get(getEffectiveLedgerId(item)) || null
      : null;
  // v1.9.0 review #3: highlight only searchable fields (skip static separators & "活存:" prefix)
  appendHighlightedText(sub, item.date, tokens);
  if (ledgerTag) {
    sub.appendChild(document.createTextNode(' · ['));
    appendHighlightedText(sub, ledgerTag, tokens);
    sub.appendChild(document.createTextNode(']'));
  }
  sub.appendChild(document.createTextNode(' · '));
  appendHighlightedText(sub, item.type, tokens);
  sub.appendChild(document.createTextNode(' · '));
  appendHighlightedText(sub, item.category, tokens);
  if (accName) {
    sub.appendChild(
      document.createTextNode(creditCardIds(ctx.engine.getSnapshot()).has(item.linkedAccountId || '') ? ' · 刷卡:' : ' · 活存:')
    );
    appendHighlightedText(sub, accName, tokens);
  }
  if (item.note) {
    sub.appendChild(document.createTextNode(' · '));
    appendHighlightedText(sub, item.note, tokens);
    const noteTags = extractProjectTags(item.note);
    if (noteTags.length > 0) {
      const tagWrap = document.createElement('span');
      tagWrap.className = 'ledger-tag-pills';
      for (const tag of noteTags) {
        const pill = document.createElement('button');
        pill.type = 'button';
        pill.className = 'ledger-tag-pill';
        pill.textContent = `#${tag}`;
        pill.addEventListener('click', (ev) => {
          ev.stopPropagation();
          openProjectTagsModal(ctx, tag, getEffectiveLedgerId(item));
        });
        tagWrap.appendChild(pill);
      }
      sub.appendChild(tagWrap);
    }
  }
  if (item.updatedByName) {
    sub.appendChild(document.createTextNode(` · ✍️ ${item.updatedByName}`));
  }
  main.appendChild(t);
  main.appendChild(sub);
  leading.appendChild(dotBox);
  leading.appendChild(main);

  const right = document.createElement('div');
  right.className = 'item-right';
  const amt = document.createElement('div');
  amt.className = 'item-amount';
  amt.style.color = isInc ? 'var(--pos)' : isInv ? 'var(--primary)' : 'var(--text)';
  amt.textContent = (isInc ? '+' : '-') + fmtMoney(item.twdAmount, ctx.state.masked, '');

  const isReadOnlyItem = ctx.engine.isLedgerReadOnly(getEffectiveLedgerId(item));
  right.appendChild(amt);
  if (!isReadOnlyItem) {
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'icon-btn sm';
    delBtn.style.color = 'var(--text-muted)';
    delBtn.title = '刪除此筆紀錄';
    delBtn.innerHTML = TRASH_SVG;
    delBtn.addEventListener('click', async () => {
      if (!confirm(`確定刪除「${item.itemName || item.category}」(${item.date})？`)) return;
      try {
        await ctx.engine.deleteCashFlow(item.id);
        showToast(`已刪除：${item.itemName || item.category}`, 'success');
        ctx.scheduleSync();
      } catch (err) {
        showToast(err instanceof Error ? err.message : '刪除失敗', 'error');
      }
    });
    right.appendChild(delBtn);
  }

  row.appendChild(leading);
  row.appendChild(right);

  // v2.3.0: tap a row to edit it (the delete button keeps its own action)
  if (!isReadOnlyItem) {
    row.classList.add('editable');
    row.tabIndex = 0;
    row.setAttribute('role', 'button');
    row.setAttribute('aria-label', `編輯「${item.itemName || item.category}」${item.date}`);
    const open = () => openCashFlowEditModal(ctx, item);
    row.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('button')) return;
      open();
    });
    row.addEventListener('keydown', (e) => {
      if (e.target !== row) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        open();
      }
    });
  }
  return row;
}

function renderLedgerSearchControls(
  ctx: UiContext,
  activeLedger: Ledger,
  ledgers: Ledger[],
  ym: string,
  searchResult: LedgerSearchResult
): void {
  const s = ctx.state.ledgerSearch;
  const snap = ctx.engine.getSnapshot();

  const searchInput = el<HTMLInputElement>('ledgerSearchInput');
  if (document.activeElement !== searchInput && searchInput.value !== s.query) {
    searchInput.value = s.query;
  }
  el('ledgerSearchClearBtn').style.display = s.query ? 'inline-flex' : 'none';

  const advCount = countAdvancedFilters(ctx);
  const toggleBtn = el('ledgerFilterToggleBtn');
  toggleBtn.classList.toggle('active', s.filtersExpanded || advCount > 0);
  toggleBtn.setAttribute('aria-expanded', String(s.filtersExpanded));
  const countBadge = el('ledgerFilterCountBadge');
  countBadge.style.display = advCount > 0 ? 'inline-flex' : 'none';
  countBadge.textContent = String(advCount);

  el('ledgerFilterDrawer').style.display = s.filtersExpanded ? 'flex' : 'none';
  // v2.64.0（Pkg M3 §5.3）：簡潔版在預設「本月」且沒展開篩選時，只留 ‹ 月份 › 一列（CSS 依此屬性隱藏）
  el('ledgerDatePresetRow').toggleAttribute('data-collapsible', s.datePreset === 'month' && !s.filtersExpanded);
  el('ledgerCustomDateRow').style.display = s.datePreset === 'custom' ? 'grid' : 'none';

  const fromInput = el<HTMLInputElement>('ledgerDateFromInput');
  const toInput = el<HTMLInputElement>('ledgerDateToInput');
  if (document.activeElement !== fromInput) fromInput.value = s.dateFrom;
  if (document.activeElement !== toInput) toInput.value = s.dateTo;

  const minInput = el<HTMLInputElement>('ledgerMinAmountInput');
  const maxInput = el<HTMLInputElement>('ledgerMaxAmountInput');
  if (document.activeElement !== minInput) minInput.value = s.minAmount;
  if (document.activeElement !== maxInput) maxInput.value = s.maxAmount;

  document.querySelectorAll<HTMLButtonElement>('#ledgerDatePresetRow .chip-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.datePreset === s.datePreset);
  });

  const scopeBlock = el('ledgerScopeFilterBlock');
  scopeBlock.style.display = ledgers.length > 1 ? '' : 'none';
  document.querySelectorAll<HTMLButtonElement>('#ledgerScopeModeChips .chip-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.scopeMode === s.scopeMode);
  });

  // Type chips (multi-select)
  const typeBox = el('ledgerTypeFilterChips');
  typeBox.innerHTML = '';
  for (const t of ALL_CASHFLOW_TYPES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chip-btn sm' + (s.types.includes(t) ? ' active' : '');
    btn.textContent = t;
    btn.addEventListener('click', () => {
      const idx = s.types.indexOf(t);
      if (idx >= 0) s.types.splice(idx, 1);
      else s.types.push(t);
      ctx.state.ledgerPage = 1;
      renderLogTab(ctx);
    });
    typeBox.appendChild(btn);
  }

  // Category select
  const ledgerScope =
    s.scopeMode === 'all' ? 'all' : s.scopeMode === 'net_worth' ? 'net_worth' : activeLedger.id;
  const categories = collectAvailableCategories(snap.cashflowLogs, ledgerScope, ledgers);
  if (s.category && !categories.includes(s.category)) {
    categories.unshift(s.category);
  }
  const catSel = el<HTMLSelectElement>('ledgerCategoryFilterSelect');
  catSel.innerHTML = '';
  const allCatOpt = document.createElement('option');
  allCatOpt.value = '';
  allCatOpt.textContent = '全部分類';
  catSel.appendChild(allCatOpt);
  for (const c of categories) {
    const opt = document.createElement('option');
    opt.value = c;
    opt.textContent = c;
    catSel.appendChild(opt);
  }
  catSel.value = s.category;

  // Linked savings account select
  const accSel = el<HTMLSelectElement>('ledgerAccountFilterSelect');
  accSel.innerHTML = '';
  const allAccOpt = document.createElement('option');
  allAccOpt.value = '';
  allAccOpt.textContent = '全部帳戶';
  accSel.appendChild(allAccOpt);
  const noneAccOpt = document.createElement('option');
  noneAccOpt.value = '__none__';
  noneAccOpt.textContent = '未連動活存';
  accSel.appendChild(noneAccOpt);
  const savingsAccs = snap.assetItems.filter((a) => !a.deletedAt && (a.isLinkedSavings || a.isCreditCard));
  for (const acc of savingsAccs) {
    const opt = document.createElement('option');
    opt.value = acc.id;
    opt.textContent = acc.isCreditCard ? `💳 ${acc.itemName}` : acc.itemName;
    accSel.appendChild(opt);
  }
  accSel.value = s.linkedAccountId;

  // Summary bar (visible whenever any filter or search is active)
  const summaryBar = el('ledgerSearchSummaryBar');
  const { summary } = searchResult;
  if (summary.hasActiveFilter) {
    summaryBar.style.display = 'flex';
    const rangeTxt =
      s.datePreset === 'month'
        ? ym
        : formatEffectiveRangeLabel(s.datePreset, summary.effectiveDateRange, summary.swappedDateRange);
    const idsPrefix = s.ids && s.ids.length > 0 ? '留意明細 · ' : '';
    el('ledgerSummaryTitle').textContent = `${idsPrefix}符合 ${summary.count} 筆 · ${rangeTxt}`;

    const grid = el('ledgerSummaryGrid');
    grid.innerHTML = '';
    const tiles: Array<{ label: string; value: string; cls: string }> = [
      { label: '消費支出', value: fmtMoney(summary.totalExpense, ctx.state.masked), cls: '' },
      { label: '總收入', value: fmtMoney(summary.totalIncome, ctx.state.masked), cls: 'pos' },
      { label: '投資流出', value: fmtMoney(summary.totalInvestment, ctx.state.masked), cls: 'inv' },
      {
        label: '淨現金流',
        value: fmtMoney(summary.netCashFlow, ctx.state.masked),
        cls: summary.netCashFlow > 0 ? 'pos' : summary.netCashFlow < 0 ? 'neg' : '',
      },
    ];
    for (const tile of tiles) {
      const cell = document.createElement('div');
      cell.className = 'ledger-summary-cell';
      const lbl = document.createElement('span');
      lbl.className = 'ledger-summary-k';
      lbl.textContent = tile.label;
      const val = document.createElement('strong');
      val.className = 'ledger-summary-v' + (tile.cls ? ' ' + tile.cls : '');
      val.textContent = tile.value;
      cell.appendChild(lbl);
      cell.appendChild(val);
      grid.appendChild(cell);
    }
    el<HTMLButtonElement>('ledgerExportCsvBtn').disabled = summary.count === 0;
  } else {
    summaryBar.style.display = 'none';
  }

  // Month nav vs cross-month mode
  const isCrossMonth = s.datePreset !== 'month';
  el('ledgerMonthNavControls').style.display = isCrossMonth ? 'none' : 'flex';
  const crossBadge = el('ledgerCrossMonthRangeBadge');
  if (isCrossMonth) {
    crossBadge.style.display = 'inline-flex';
    crossBadge.textContent = `跨月範圍：${formatEffectiveRangeLabel(
      s.datePreset,
      summary.effectiveDateRange,
      summary.swappedDateRange
    )}`;
  } else {
    crossBadge.style.display = 'none';
  }

  const calBtn = document.querySelector<HTMLButtonElement>('#ledgerModeToggle [data-ledger-mode="calendar"]');
  const listBtn = document.querySelector<HTMLButtonElement>('#ledgerModeToggle [data-ledger-mode="list"]');
  if (calBtn) {
    calBtn.disabled = isCrossMonth;
    calBtn.title = isCrossMonth ? '跨月搜尋僅支援列表檢視' : '切換至單月月曆檢視';
  }
  el('ledgerCalendarHint').hidden = !isCrossMonth;
  const showCalendar = !isCrossMonth && ctx.state.ledgerMode === 'calendar';
  listBtn?.setAttribute('aria-pressed', String(!showCalendar));
  calBtn?.setAttribute('aria-pressed', String(showCalendar));
  listBtn?.classList.toggle('active', !showCalendar);
  calBtn?.classList.toggle('active', showCalendar);
  el('ledgerListMode').style.display = showCalendar ? 'none' : 'flex';
  el('ledgerCalendarMode').style.display = showCalendar ? 'flex' : 'none';
}

export function resetLedgerSearch(ctx: UiContext, keepScope = false): void {
  const scopeMode = keepScope ? ctx.state.ledgerSearch.scopeMode : 'active';
  ctx.state.ledgerSearch = { ...createDefaultLedgerSearchState(), scopeMode };
  ctx.state.ledgerPage = 1;
  el<HTMLInputElement>('ledgerSearchInput').value = '';
}

export function bindLedgerSearchEvents(ctx: UiContext): void {
  let searchTimer: number | undefined;
  let amountTimer: number | undefined;

  const scheduleRerender = (timerKind: 'search' | 'amount') => {
    if (timerKind === 'search') {
      window.clearTimeout(searchTimer);
      searchTimer = window.setTimeout(() => {
        ctx.state.ledgerPage = 1;
        renderLogTab(ctx);
      }, 150);
    } else {
      window.clearTimeout(amountTimer);
      amountTimer = window.setTimeout(() => {
        ctx.state.ledgerPage = 1;
        renderLogTab(ctx);
      }, 150);
    }
  };

  el<HTMLInputElement>('ledgerSearchInput').addEventListener('input', (e) => {
    ctx.state.ledgerSearch.query = (e.target as HTMLInputElement).value;
    el('ledgerSearchClearBtn').style.display = ctx.state.ledgerSearch.query ? 'inline-flex' : 'none';
    scheduleRerender('search');
  });

  el('ledgerSearchClearBtn').addEventListener('click', () => {
    ctx.state.ledgerSearch.query = '';
    el<HTMLInputElement>('ledgerSearchInput').value = '';
    ctx.state.ledgerPage = 1;
    renderLogTab(ctx);
    el<HTMLInputElement>('ledgerSearchInput').focus();
  });

  el('ledgerFilterToggleBtn').addEventListener('click', () => {
    ctx.state.ledgerSearch.filtersExpanded = !ctx.state.ledgerSearch.filtersExpanded;
    renderLogTab(ctx);
  });

  document.querySelectorAll<HTMLButtonElement>('#ledgerDatePresetRow .chip-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const preset = (btn.dataset.datePreset as LedgerDatePreset) || 'month';
      ctx.state.ledgerSearch.datePreset = preset;
      if (preset === 'custom') {
        ctx.state.ledgerSearch.filtersExpanded = true;
      }
      ctx.state.ledgerPage = 1;
      renderLogTab(ctx);
    });
  });

  document.querySelectorAll<HTMLButtonElement>('#ledgerScopeModeChips .chip-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.scopeMode as 'active' | 'net_worth' | 'all';
      ctx.state.ledgerSearch.scopeMode = mode || 'active';
      ctx.state.ledgerPage = 1;
      renderLogTab(ctx);
    });
  });

  el<HTMLInputElement>('ledgerDateFromInput').addEventListener('change', (e) => {
    ctx.state.ledgerSearch.dateFrom = (e.target as HTMLInputElement).value;
    ctx.state.ledgerSearch.datePreset = 'custom';
    ctx.state.ledgerPage = 1;
    renderLogTab(ctx);
  });

  el<HTMLInputElement>('ledgerDateToInput').addEventListener('change', (e) => {
    ctx.state.ledgerSearch.dateTo = (e.target as HTMLInputElement).value;
    ctx.state.ledgerSearch.datePreset = 'custom';
    ctx.state.ledgerPage = 1;
    renderLogTab(ctx);
  });

  el<HTMLSelectElement>('ledgerCategoryFilterSelect').addEventListener('change', (e) => {
    ctx.state.ledgerSearch.category = (e.target as HTMLSelectElement).value;
    ctx.state.ledgerPage = 1;
    renderLogTab(ctx);
  });

  el<HTMLSelectElement>('ledgerAccountFilterSelect').addEventListener('change', (e) => {
    ctx.state.ledgerSearch.linkedAccountId = (e.target as HTMLSelectElement).value;
    ctx.state.ledgerPage = 1;
    renderLogTab(ctx);
  });

  el<HTMLInputElement>('ledgerMinAmountInput').addEventListener('input', (e) => {
    ctx.state.ledgerSearch.minAmount = (e.target as HTMLInputElement).value;
    scheduleRerender('amount');
  });

  el<HTMLInputElement>('ledgerMaxAmountInput').addEventListener('input', (e) => {
    ctx.state.ledgerSearch.maxAmount = (e.target as HTMLInputElement).value;
    scheduleRerender('amount');
  });

  const resetButton = el<HTMLButtonElement>('ledgerResetFiltersBtn');
  const resetAllFilters = (event: MouseEvent) => {
    window.clearTimeout(searchTimer);
    window.clearTimeout(amountTimer);
    const fromDrawer = event.currentTarget === resetButton;
    const anchor = fromDrawer ? resetButton : el('ledgerMonthNav');
    const anchorTop = anchor.getBoundingClientRect().top;
    const { filtersExpanded } = ctx.state.ledgerSearch;
    resetLedgerSearch(ctx);
    ctx.state.ledgerSearch.filtersExpanded = filtersExpanded;
    renderLogTab(ctx);
    const focusTarget = fromDrawer ? resetButton : el<HTMLButtonElement>('ledgerPrevMonthBtn');
    focusTarget.focus({ preventScroll: true });
    const shift = anchor.getBoundingClientRect().top - anchorTop;
    if (shift !== 0) window.scrollBy({ top: shift, behavior: 'instant' });
  };
  resetButton.addEventListener('click', resetAllFilters);
  el<HTMLButtonElement>('ledgerClearAllBtn').addEventListener('click', resetAllFilters);

  el('ledgerExportCsvBtn').addEventListener('click', () => {
    const snap = ctx.engine.getBackupSnapshot();
    const activeLedger = resolveActiveLedger(ctx);
    const ledgers = getActiveLedgers(ctx);
    const ym = getSelectedYearMonth(ctx.state.selectedYear, ctx.state.selectedMonth);
    const savingsNameById = linkableAccountNames(snap);
    const filter = buildLedgerSearchFilter(ctx, activeLedger.id, ym);
    const result = searchCashFlowLogs(snap.cashflowLogs, filter, ledgers, activeLedger.id, {
      accountNameById: savingsNameById,
    });
    if (!result.items.length) {
      showToast('目前沒有可匯出的篩選紀錄');
      return;
    }
    // v1.9.0 review #2: include ledger name column when exporting across multiple ledgers
    const csvOpts =
      ctx.state.ledgerSearch.scopeMode !== 'active'
        ? { ledgerNameById: new Map(ledgers.map((l) => [l.id, l.name])) }
        : undefined;
    const csv = exportCashFlowCsv(result.items, csvOpts);
    downloadTextFile(`cashflow-search-${getTodayYmd()}.csv`, csv, 'text/csv;charset=utf-8');
    showToast(`已匯出 ${result.items.length} 筆篩選結果 CSV`, 'success');
  });
}

export function renderLogTab(ctx: UiContext): void {
  syncManualWarrantyScope(ctx);
  const snap = ctx.engine.getSnapshot();
  const activeLedger = resolveActiveLedger(ctx);
  if (getCurrentUiVariant() === 'classic') {
    renderCashflowForecast(ctx, activeLedger, 'logForecastWarnings', (accountId, amount) =>
      openAccountTransferModal(ctx, undefined, { accountId, amount })
    );
  }
  const ledgers = getActiveLedgers(ctx);
  const ym = getSelectedYearMonth(ctx.state.selectedYear, ctx.state.selectedMonth);

  renderLedgerSwitcherBar(ctx, el('logLedgerBar'), {
    mode: 'single',
    selectedValue: activeLedger.id,
    onSelect: (nextId) => {
      ctx.state.activeLedgerId = nextId;
      localStorage.setItem('finance_active_ledger_id', nextId);
      ctx.state.logLinkedAccountTouched = false;
      ctx.state.ledgerPage = 1;
      renderLogTab(ctx);
    },
  });

  const isolatedBanner = el('logIsolatedBanner');
  const submitLogBtn = document.getElementById('submitBtn') as HTMLButtonElement | null;
  const isViewerLedger = Boolean(activeLedger.isShared && activeLedger.myRole === 'viewer');
  if (submitLogBtn) {
    submitLogBtn.disabled = isViewerLedger;
    submitLogBtn.title = isViewerLedger ? '此共同帳本為僅檢視權限，無法新增紀錄' : '';
  }
  if (isViewerLedger) {
    isolatedBanner.style.display = 'flex';
    isolatedBanner.textContent = `🤝 共同帳本「${activeLedger.name}」（僅檢視模式）：此帳本為唯讀權限，僅可查詢與匯出，無法新增或修改紀錄`;
  } else if (activeLedger.isShared) {
    isolatedBanner.style.display = 'flex';
    const roleTxt = activeLedger.myRole === 'owner' ? '擁有者' : '可編輯';
    const nwTxt = activeLedger.includeInNetWorth ? '計入您的個人總資產' : '獨立不計入個人總資產';
    isolatedBanner.textContent = `🤝 共同帳本「${activeLedger.name}」（${roleTxt} · ${nwTxt}）：異動將同步給帳本內所有成員`;
  } else if (!activeLedger.includeInNetWorth) {
    isolatedBanner.style.display = 'flex';
    isolatedBanner.textContent = `獨立帳本「${activeLedger.name}」：此帳本流水帳與活存完全隔離，不計入個人總資產與儲蓄率`;
  } else {
    isolatedBanner.style.display = 'none';
  }

  const monthLogs = snap.cashflowLogs.filter(
    (l) => !l.deletedAt && l.yearMonth === ym && getEffectiveLedgerId(l) === activeLedger.id
  );
  const isDefaultLedger = activeLedger.id === DEFAULT_LEDGER_ID;
  const monthlySinking = isDefaultLedger ? computeSinkingReserveForMonth(snap.sinkingItems, ym) : 0;
  const monthly = aggregatePeriodMetrics(monthLogs, monthlySinking, isDefaultLedger, isDefaultLedger ? snap.sinkingItems : undefined);

  const hasBudgetLimit =
    isDefaultLedger ||
    (activeLedger.monthlyDailyBudget !== null &&
      activeLedger.monthlyDailyBudget !== undefined &&
      activeLedger.monthlyDailyBudget > 0);
  const budget = isDefaultLedger
    ? snap.settings.monthlyDailyBudget
    : Number(activeLedger.monthlyDailyBudget || 0);

  const savingsNameById = linkableAccountNames(snap);
  const searchFilter = buildLedgerSearchFilter(ctx, activeLedger.id, ym);
  renderLedgerUndo(ctx);
  const queue = deleteQueues.get(ctx.engine);
  const visibleLogs = queue ? snap.cashflowLogs.filter((log) => !queue.isHidden(log.id)) : snap.cashflowLogs;
  const searchResult = searchCashFlowLogs(
    visibleLogs, searchFilter, ledgers, activeLedger.id, {
    accountNameById: savingsNameById,
  });

  el('logMonthBadge').textContent = ym;
  el('ledgerMonthLabel').textContent = ym;
  el('ledgerCountBadge').textContent = String(
    searchResult.summary.hasActiveFilter ? searchResult.summary.count : monthLogs.length
  );

  const progressTrack = el('budgetProgressTrack');
  if (hasBudgetLimit) {
    // v2.4.0: 預算池 —— spending that counts against the budget (daily, plus whatever the pool includes)
    const usage = computeBudgetUsage(monthly, resolveLedgerBudgetScope(activeLedger, snap.settings.budgetScope));
    const remaining = Math.round(budget - usage.spent);
    const usagePct = budget > 0 ? Math.round((usage.spent / budget) * 1000) / 10 : 0;
    const breakdown = describeBudgetUsage(usage, (n) => fmtMoney(n, ctx.state.masked, ''));
    const breakdownEl = el('budgetBreakdownText');
    breakdownEl.textContent = breakdown;
    breakdownEl.style.display = breakdown ? '' : 'none';

    el('logBudgetCardTitle').textContent = isDefaultLedger
      ? breakdown
        ? '當月預算'
        : '當月日常消費預算'
      : `${activeLedger.name} · 當月消費預算`;
    el('remainingBudgetLabel').textContent = '剩餘可用';
    el('remainingBudget').textContent = fmtMoney(remaining, ctx.state.masked);
    el('remainingBudget').style.color = remaining < 0 ? 'var(--neg)' : 'var(--text)';
    el('spentText').textContent = '已花費 ' + fmtMoney(usage.spent, ctx.state.masked);
    el('budgetLimitText').textContent = '上限 ' + fmtMoney(budget, ctx.state.masked);
    el('usagePctText').textContent = `使用率：${fmtPct(usagePct, 1)}`;
    // 記帳頁只算目前這本帳本，標明範圍以免和總覽（預設計入總資產的帳本）混淆
    el('quickFreeCashText').textContent = '自由現金流（本帳本）：' + fmtMoney(monthly.freeCashFlow, ctx.state.masked);

    progressTrack.style.display = '';
    const bar = el('budgetProgress');
    bar.style.width = Math.min(100, Math.max(0, usagePct)) + '%';
    bar.className = 'progress-fill' + (usagePct >= 100 ? ' over' : usagePct >= 80 ? ' warn' : '');
  } else {
    el('budgetBreakdownText').style.display = 'none';
    const totalOutflow = Math.round(monthly.totalConsumption + monthly.investment);
    const netFlow = Math.round(monthly.totalIncome - totalOutflow);
    el('logBudgetCardTitle').textContent = `${activeLedger.name} · 本月收支摘要`;
    el('remainingBudgetLabel').textContent = '本月淨結餘';
    el('remainingBudget').textContent = fmtMoney(netFlow, ctx.state.masked);
    el('remainingBudget').style.color = netFlow < 0 ? 'var(--neg)' : netFlow > 0 ? 'var(--pos)' : 'var(--text)';
    el('spentText').textContent = '本月收入 ' + fmtMoney(monthly.totalIncome, ctx.state.masked);
    el('budgetLimitText').textContent = '本月支出 ' + fmtMoney(totalOutflow, ctx.state.masked);
    progressTrack.style.display = 'none';
    el('usagePctText').textContent = `本月共 ${monthLogs.length} 筆紀錄`;
    el('quickFreeCashText').textContent = activeLedger.includeInNetWorth
      ? '納入個人總資產'
      : '獨立帳本（不計總資產）';
  }

  const logCatBudgets = document.getElementById('logCategoryBudgets');
  if (isDefaultLedger) {
    renderCategoryBudgetBars(ctx, logCatBudgets, monthLogs, {
      sinkingItems: snap.sinkingItems,
      useSinkingCoverage: true,
    });
  } else if (logCatBudgets) {
    logCatBudgets.hidden = true;
  }

  renderQuickTemplatesStrip(ctx);
  renderLogCurrencyButtons(ctx);
  renderLogCategories(ctx);
  renderNoteTagChips(ctx);
  renderSinkingLinkField(ctx);
  renderSavingsStripAndChips(ctx);
  renderCardRecommendBar(ctx);
  renderLedgerSearchControls(ctx, activeLedger, ledgers, ym, searchResult);

  const ledgerNameById = new Map(ledgers.map((l) => [l.id, l.name]));
  if (el('ledgerListMode').style.display !== 'none') renderLedgerList(
    ctx,
    searchResult.items,
    savingsNameById,
    ledgerNameById,
    searchResult.tokens,
    searchResult.summary.hasActiveFilter
  );
  if (el('ledgerCalendarMode').style.display !== 'none') {
    const scopedMonth = searchResult.summary.hasActiveFilter
      ? filterCashFlowsByLedgerScope(visibleLogs.filter((log) => log.yearMonth === ym), searchFilter.ledgerScope, ledgers)
      : undefined;
    renderLedgerCalendar(ctx, searchResult.items, ym, savingsNameById, searchResult.tokens, ledgerNameById, scopedMonth);
    el<HTMLButtonElement>('calQuickAddBtn').disabled = isViewerLedger;
  }
}

function renderLedgerList(
  ctx: UiContext,
  logs: CashFlowLog[],
  savingsNameById: Map<string, string>,
  ledgerNameById: Map<string, string>,
  tokens: string[],
  hasActiveFilter: boolean
): void {
  const total = logs.length;
  const totalPages = Math.max(1, Math.ceil(total / ctx.state.pageSize));
  if (ctx.state.ledgerPage > totalPages) ctx.state.ledgerPage = totalPages;
  if (ctx.state.ledgerPage < 1) ctx.state.ledgerPage = 1;

  const start = (ctx.state.ledgerPage - 1) * ctx.state.pageSize;
  const slice = logs.slice(start, start + ctx.state.pageSize);

  const emptyMsg = hasActiveFilter ? '沒有符合篩選條件的流水帳紀錄' : '本月尚無流水帳紀錄';
  el('listRangeInfo').textContent = total
    ? `顯示第 ${start + 1}–${Math.min(total, start + ctx.state.pageSize)} 筆，共 ${total} 筆`
    : emptyMsg;

  const list = el('recentList');
  list.innerHTML = '';
  if (!slice.length) {
    const empty = document.createElement('div');
    empty.className = 'list-empty';
    empty.textContent = emptyMsg;
    list.appendChild(empty);
  } else {
    const today = getTodayYmd();
    const weekday = new Intl.DateTimeFormat('zh-TW', { weekday: 'short', timeZone: 'UTC' });
    const totals = new Map(groupLogsByDate(logs).map((group) => [group.date, group]));
    for (const group of groupLogsByDate(slice)) {
      const section = document.createElement('section');
      section.className = 'ledger-day';
      const header = document.createElement('h3');
      header.className = 'ledger-day-header tnum';
      const title = document.createElement('span');
      title.textContent = `${group.date.slice(5).replace('-', '/')} ${weekday.format(new Date(group.date))}${group.date === today ? '（今天）' : ''}`;
      const daily = totals.get(group.date)!;
      const subtotal = document.createElement('span');
      subtotal.className = 'ledger-day-total';
      subtotal.textContent = `−${fmtMoney(daily.dayExpenseTwd, ctx.state.masked, '')} / +${fmtMoney(daily.dayIncomeTwd, ctx.state.masked, '')}`;
      header.appendChild(title);
      header.appendChild(subtotal);
      const rows = document.createElement('div');
      rows.className = 'list-group';
      for (const item of group.logs) {
        rows.appendChild(createSwipeLedgerRow(ctx, item, savingsNameById, tokens, ledgerNameById));
      }
      section.appendChild(header);
      section.appendChild(rows);
      list.appendChild(section);
    }
  }

  const bar = el('paginationBar');
  bar.style.display = total > ctx.state.pageSize ? 'flex' : 'none';
  el<HTMLButtonElement>('prevPageBtn').disabled = ctx.state.ledgerPage <= 1;
  el<HTMLButtonElement>('nextPageBtn').disabled = ctx.state.ledgerPage >= totalPages;

  const pills = el('pagePills');
  pills.innerHTML = '';
  const pagesToShow: Array<number | string> = [];
  for (let p = 1; p <= totalPages; p++) {
    if (p === 1 || p === totalPages || Math.abs(p - ctx.state.ledgerPage) <= 1) {
      pagesToShow.push(p);
    } else if (pagesToShow[pagesToShow.length - 1] !== '...') {
      pagesToShow.push('...');
    }
  }
  for (const p of pagesToShow) {
    if (p === '...') {
      const sp = document.createElement('span');
      sp.className = 'page-ellipsis';
      sp.textContent = '…';
      pills.appendChild(sp);
      continue;
    }
    const pageNum = p as number;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'page-pill' + (pageNum === ctx.state.ledgerPage ? ' active' : '');
    btn.textContent = String(pageNum);
    btn.addEventListener('click', () => {
      ctx.state.ledgerPage = pageNum;
      renderLedgerList(ctx, logs, savingsNameById, ledgerNameById, tokens, hasActiveFilter);
    });
    pills.appendChild(btn);
  }
}

function renderLedgerCalendar(
  ctx: UiContext,
  logs: CashFlowLog[],
  ym: string,
  savingsNameById: Map<string, string>,
  tokens: string[] = [],
  ledgerNameById: Map<string, string> | null = null,
  scopedMonth?: CashFlowLog[],
): void {
  const today = getTodayYmd();
  const cells = computeMonthDailyCalendar(ym, logs, today);
  const scopedDays = scopedMonth
    ? new Map(computeMonthDailyCalendar(ym, scopedMonth, today).map((day) => [day.date, day]))
    : undefined;
  const maxExpense = Math.max(0, ...cells.map((day) => day.dayExpenseTwd));
  if (!ctx.state.selectedCalendarDay?.startsWith(ym + '-')) {
    ctx.state.selectedCalendarDay = today.startsWith(ym + '-') ? today : logs[0]?.date || `${ym}-01`;
  }
  const grid = el('calendarGrid');
  grid.replaceChildren();
  for (const day of cells) {
    if (!day.inMonth) {
      const spacer = document.createElement('div');
      spacer.setAttribute('aria-hidden', 'true');
      grid.appendChild(spacer);
      continue;
    }
    const cell = document.createElement('button');
    cell.type = 'button';
    cell.className = 'cal-cell';
    cell.classList.toggle('today', day.date === today);
    const selected = day.date === ctx.state.selectedCalendarDay;
    const noSpend = scopedDays?.get(day.date)?.isNoSpendDay ?? day.isNoSpendDay;
    cell.classList.toggle('selected', selected);
    cell.setAttribute('aria-pressed', String(selected));
    cell.setAttribute('aria-label', day.date + (noSpend ? '，無消費' : ''));
    if (!ctx.state.masked && day.dayExpenseTwd > 0 && maxExpense > 0) {
      cell.dataset.heat = String(Math.ceil(4 * day.dayExpenseTwd / maxExpense));
    }

    const num = document.createElement('span');
    num.className = 'cal-day-num';
    num.textContent = String(Number(day.date.slice(8)));
    cell.appendChild(num);
    if (noSpend || day.dayIncomeTwd > 0) {
      const dot = document.createElement('span');
      dot.className = noSpend ? 'cal-dot cal-no-spend' : 'cal-dot cal-income';
      cell.appendChild(dot);
    }
    if (day.dayExpenseTwd > 0 && !ctx.state.masked) {
      const amount = document.createElement('span');
      amount.className = 'cal-mini-amt';
      amount.textContent = day.dayExpenseTwd >= 10000 ? `${(day.dayExpenseTwd / 1000).toFixed(0)}k` : fmtNum(day.dayExpenseTwd);
      cell.appendChild(amount);
    }
    cell.addEventListener('click', () => {
      ctx.state.selectedCalendarDay = day.date;
      renderLedgerCalendar(ctx, logs, ym, savingsNameById, tokens, ledgerNameById, scopedMonth);
      grid.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
    });
    grid.appendChild(cell);
  }

  const day = cells.find((cell) => cell.date === ctx.state.selectedCalendarDay);
  const hiddenEntries = (scopedDays?.get(ctx.state.selectedCalendarDay)?.count ?? 0) > (day?.count ?? 0);
  el('calSelectedTitle').textContent = `${ctx.state.selectedCalendarDay} 交易明細`;
  el('calSelectedSummary').textContent = day?.count
    ? `${hiddenEntries ? '篩選後共' : '共'} ${day.count} 筆｜支出 ${fmtMoney(day.dayExpenseTwd, ctx.state.masked)}｜收入 ${fmtMoney(day.dayIncomeTwd, ctx.state.masked)}`
    : hiddenEntries ? '當日有交易，未符合目前篩選' : '當日無交易紀錄';
  const dayList = el('calDayList');
  dayList.replaceChildren();
  if (!day?.count) {
    const empty = document.createElement('div');
    empty.className = 'list-empty';
    if (hiddenEntries) {
      const clear = document.createElement('button');
      clear.type = 'button';
      clear.className = 'btn btn-tinted btn-sm';
      clear.textContent = '清除篩選，查看當日交易';
      clear.addEventListener('click', () => {
        resetLedgerSearch(ctx, true);
        renderLogTab(ctx);
        el('calendarGrid').querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
      });
      empty.appendChild(clear);
    } else {
      empty.textContent = '這天還沒有記帳紀錄';
    }
    dayList.appendChild(empty);
  } else {
    for (const item of day.logs) {
      dayList.appendChild(createSwipeLedgerRow(ctx, item, savingsNameById, tokens, ledgerNameById));
    }
  }
}
