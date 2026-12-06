/**
 * v2.39.0: 分類子預算（信封預算）介面模組。
 * - 總覽頁 #budgetForm 內的信封上限管理區（含孤兒分類警示與一鍵移除）
 * - 記帳頁／首頁的信封進度條列表（點擊跳至明細篩選該分類）
 */
import {
  computeCategoryBudgetStatuses,
  getMissingBudgetCategories,
  MAX_CATEGORY_BUDGETS,
  normalizeCategoryBudgets,
} from '../../../shared/categoryBudget';
import { isCashFlowConsumption } from '../../../shared/calculations';
import { ALL_CASHFLOW_TYPES, CASHFLOW_TYPES } from '../../../shared/constants';
import { getEffectiveCategoriesForType } from '../../../shared/validation';
import type { CashFlowLog, CategoryBudgetsMap, SinkingFundItem } from '../../../shared/types';
import { fmtMoney, fmtPct, showToast } from './helpers';
import { createDefaultLedgerSearchState, type UiContext } from './state';

/** 取得目前帳號所有可用消費分類集合（預設＋自訂） */
export function getAllConsumptionCategories(ctx: UiContext): string[] {
  const custom = ctx.engine.getSnapshot().settings.customCategories;
  const seen = new Set<string>();
  const out: string[] = [];
  const types = [
    CASHFLOW_TYPES.DAILY_EXPENSE,
    CASHFLOW_TYPES.SUBSCRIPTION,
    CASHFLOW_TYPES.FIXED_EXPENSE,
    CASHFLOW_TYPES.TAX_LARGE,
  ];
  for (const t of types) {
    for (const c of getEffectiveCategoriesForType(t, custom)) {
      if (!seen.has(c)) {
        seen.add(c);
        out.push(c);
      }
    }
  }
  return out;
}

/** 總覽頁 #budgetForm 內：渲染分類子預算（信封上限）設定區 */
export function renderCategoryBudgetManager(ctx: UiContext): void {
  const host = document.getElementById('categoryBudgetSection');
  if (!host) return;
  const snap = ctx.engine.getSnapshot();
  const budgets = normalizeCategoryBudgets(snap.settings.categoryBudgets);
  const allCats = getAllConsumptionCategories(ctx);
  const validSet = new Set(allCats);
  const missingCats = getMissingBudgetCategories(budgets, validSet);
  const entries = Object.entries(budgets);
  const sumTwd = entries.reduce((s, [, v]) => s + v, 0);
  const masked = ctx.state.masked;

  host.innerHTML = '';

  const head = document.createElement('div');
  head.className = 'cat-budget-head';
  const title = document.createElement('span');
  title.className = 'section-label';
  title.style.marginBottom = '0';
  title.textContent = '✉️ 分類子預算（選填信封上限）';
  const summary = document.createElement('span');
  summary.className = 'muted tnum';
  summary.style.fontSize = '11px';
  summary.textContent = entries.length
    ? `已設 ${entries.length} 項 · 合計 ${fmtMoney(sumTwd, masked)} / 總預算 ${fmtMoney(snap.settings.monthlyDailyBudget, masked)}`
    : '針對易超支分類設定月上限';
  head.appendChild(title);
  head.appendChild(summary);
  host.appendChild(head);

  if (entries.length > 0) {
    const list = document.createElement('div');
    list.className = 'cat-budget-rows';
    for (const [cat, limit] of entries) {
      const isMissing = !validSet.has(cat);
      const row = document.createElement('div');
      row.className = 'cat-budget-row';

      const nameWrap = document.createElement('div');
      nameWrap.className = 'cat-budget-name';
      nameWrap.textContent = cat;
      if (isMissing) {
        const warn = document.createElement('span');
        warn.className = 'cat-budget-missing';
        warn.textContent = ' ⚠️ 分類已不存在';
        nameWrap.appendChild(warn);
      }

      const right = document.createElement('div');
      right.className = 'cat-budget-controls';

      if (!isMissing) {
        const input = document.createElement('input');
        input.type = 'number';
        input.inputMode = 'numeric';
        input.min = '1';
        input.step = '100';
        input.className = 'cat-budget-input tnum';
        input.value = String(limit);
        input.setAttribute('aria-label', `${cat} 月預算上限`);
        input.addEventListener('change', async () => {
          const val = Math.round(Number(input.value));
          if (!Number.isFinite(val) || val < 1) {
            input.value = String(limit);
            showToast('上限需為大於 0 的整數', 'error');
            return;
          }
          try {
            const next: CategoryBudgetsMap = { ...normalizeCategoryBudgets(ctx.engine.getSnapshot().settings.categoryBudgets), [cat]: val };
            await ctx.engine.saveCategoryBudgets(next);
            showToast(`已更新「${cat}」月上限`, 'success');
            ctx.scheduleSync();
            ctx.renderAll();
          } catch (err) {
            showToast(err instanceof Error ? err.message : '儲存失敗', 'error');
          }
        });
        right.appendChild(input);
      }

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-outline btn-sm';
      delBtn.textContent = isMissing ? '一鍵移除' : '移除';
      delBtn.addEventListener('click', async () => {
        try {
          const next: CategoryBudgetsMap = { ...normalizeCategoryBudgets(ctx.engine.getSnapshot().settings.categoryBudgets) };
          delete next[cat];
          await ctx.engine.saveCategoryBudgets(next);
          showToast(`已移除「${cat}」子預算`, 'success');
          ctx.scheduleSync();
          ctx.renderAll();
        } catch (err) {
          showToast(err instanceof Error ? err.message : '移除失敗', 'error');
        }
      });
      right.appendChild(delBtn);

      row.appendChild(nameWrap);
      row.appendChild(right);
      list.appendChild(row);
    }
    host.appendChild(list);
  }

  if (missingCats.length > 1) {
    const cleanBtn = document.createElement('button');
    cleanBtn.type = 'button';
    cleanBtn.className = 'btn btn-outline btn-sm';
    cleanBtn.style.marginTop = '6px';
    cleanBtn.textContent = `清除全部 ${missingCats.length} 個不存在分類`;
    cleanBtn.addEventListener('click', async () => {
      const next: CategoryBudgetsMap = { ...normalizeCategoryBudgets(ctx.engine.getSnapshot().settings.categoryBudgets) };
      for (const m of missingCats) delete next[m];
      await ctx.engine.saveCategoryBudgets(next);
      showToast('已清除無效分類子預算', 'success');
      ctx.scheduleSync();
      ctx.renderAll();
    });
    host.appendChild(cleanBtn);
  }

  // 新增一筆分類子預算
  const available = allCats.filter((c) => !(c in budgets));
  if (available.length > 0 && entries.length < MAX_CATEGORY_BUDGETS) {
    const addRow = document.createElement('div');
    addRow.className = 'cat-budget-add';
    const sel = document.createElement('select');
    sel.id = 'catBudgetAddSelect';
    sel.setAttribute('aria-label', '選擇要設定子預算的分類');
    for (const c of available) {
      sel.add(new Option(c, c));
    }
    const amtInput = document.createElement('input');
    amtInput.id = 'catBudgetAddAmount';
    amtInput.type = 'number';
    amtInput.inputMode = 'numeric';
    amtInput.min = '1';
    amtInput.step = '100';
    amtInput.placeholder = '月上限 (TWD)';
    amtInput.className = 'tnum';
    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'btn btn-tinted btn-sm';
    addBtn.textContent = '+ 加入';
    addBtn.addEventListener('click', async () => {
      const cat = sel.value;
      const val = Math.round(Number(amtInput.value));
      if (!cat) return;
      if (!Number.isFinite(val) || val < 1) {
        showToast('請輸入大於 0 的月預算上限', 'error');
        amtInput.focus();
        return;
      }
      try {
        const next: CategoryBudgetsMap = {
          ...normalizeCategoryBudgets(ctx.engine.getSnapshot().settings.categoryBudgets),
          [cat]: val,
        };
        await ctx.engine.saveCategoryBudgets(next);
        amtInput.value = '';
        showToast(`已新增「${cat}」月上限`, 'success');
        ctx.scheduleSync();
        ctx.renderAll();
      } catch (err) {
        showToast(err instanceof Error ? err.message : '儲存失敗', 'error');
      }
    });
    addRow.appendChild(sel);
    addRow.appendChild(amtInput);
    addRow.appendChild(addBtn);
    host.appendChild(addRow);
  }
}

/** 渲染信封進度條列（供記帳頁預算卡與簡潔版首頁共用） */
export function renderCategoryBudgetBars(
  ctx: UiContext,
  container: HTMLElement | null,
  monthLogs: CashFlowLog[],
  opts: {
    sinkingItems?: SinkingFundItem[];
    useSinkingCoverage?: boolean;
    onlyAlerting?: boolean;
    maxItems?: number;
  } = {}
): void {
  if (!container) return;
  const snap = ctx.engine.getSnapshot();
  const validSet = new Set(getAllConsumptionCategories(ctx));
  const statuses = computeCategoryBudgetStatuses(monthLogs, snap.settings.categoryBudgets, {
    sinkingItems: opts.sinkingItems,
    useSinkingCoverage: opts.useSinkingCoverage,
    validCategories: validSet,
  });
  const list = opts.onlyAlerting ? statuses.filter((s) => s.level !== 'ok') : statuses;
  const visible = opts.maxItems ? list.slice(0, opts.maxItems) : list;

  container.innerHTML = '';
  container.hidden = visible.length === 0;
  if (!visible.length) return;

  const masked = ctx.state.masked;
  for (const st of visible) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = `cat-env-item is-${st.level}`;
    item.addEventListener('click', () => {
      ctx.state.ledgerSearch = {
        ...createDefaultLedgerSearchState(),
        category: st.category,
        types: ALL_CASHFLOW_TYPES.filter(isCashFlowConsumption),
      };
      ctx.state.ledgerPage = 1;
      ctx.navigateToTab('log');
      ctx.renderAll();
    });

    const top = document.createElement('div');
    top.className = 'cat-env-top';
    const left = document.createElement('span');
    left.className = 'cat-env-name';
    left.textContent = st.category;
    const right = document.createElement('span');
    right.className = 'cat-env-val tnum';
    right.textContent = masked
      ? fmtPct(st.usagePct, 0)
      : `${fmtMoney(st.spentTwd, false, '')} / ${fmtMoney(st.limitTwd, false, '')} (${fmtPct(st.usagePct, 0)})`;
    top.appendChild(left);
    top.appendChild(right);

    const track = document.createElement('div');
    track.className = 'cat-env-track';
    const fill = document.createElement('div');
    fill.className = `cat-env-fill is-${st.level}`;
    fill.style.width = `${Math.min(100, Math.max(0, st.usagePct))}%`;
    track.appendChild(fill);

    item.appendChild(top);
    item.appendChild(track);
    container.appendChild(item);
  }
}
