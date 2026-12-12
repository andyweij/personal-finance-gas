/**
 * v2.62.0（Pkg M1）：簡潔版「＋記一筆」的「更多選項」展開判斷與摘要（docs/SDD_simple_ui_declutter.md §3.1 B）。
 *
 * - 面板開啟時預設收合；表單裡已經有進階欄位的值（備註、固定入帳、首層三段切換表達不了的類型）時自動展開，
 *   避免複製舊帳、套用範本或外部帶入時把已填的值藏起來。
 * - 只會自動展開、不會自動收合：使用者手動展開的狀態不受影響。
 * - 凡是在面板開啟後才改寫表單的流程（例如「帶入表單」範本），寫完都要再呼叫一次 syncQuickAddExpansion。
 * - 收合時，#qaMoreSummary 列出已填的進階項目（醒目色），沒有時顯示裡面有哪些選項。
 */
import type { UiContext } from './state';
import { getCurrentUiVariant } from './uiVariant';

/** 首層「支出／收入／投資」三段切換可以直接表達的交易類型 */
const BASIC_LOG_TYPES: ReadonlySet<string> = new Set(['日常花費', '其他收入', '投資流出']);

export const QA_MORE_SUMMARY_DEFAULT = '類型、備註、拆帳、範本、幣別';

export function isAdvancedLogType(type: string): boolean {
  return !BASIC_LOG_TYPES.has(type);
}

/** 收在「更多選項」裡、但目前已經有值的項目 */
function filledAdvancedItems(ctx: UiContext): string[] {
  const items: string[] = [];
  if (isAdvancedLogType(ctx.state.logType)) items.push(`類型：${ctx.state.logType}`);
  const note = document.getElementById('noteInput') as HTMLInputElement | null;
  if (note && note.value.trim()) items.push('已填備註');
  const recurringBox = document.getElementById('recurringToggleBox');
  const recurring = document.getElementById('makeRecurringCheckbox') as HTMLInputElement | null;
  if (recurring?.checked && recurringBox && recurringBox.style.display !== 'none') items.push('已勾選固定入帳');
  return items;
}

function isExpanded(form: HTMLElement): boolean {
  return form.classList.contains('qa-expanded');
}

export function setQuickAddExpanded(expanded: boolean): void {
  const form = document.getElementById('expenseForm');
  if (!form) return;
  form.classList.toggle('qa-expanded', expanded);
  document.getElementById('qaMoreToggle')?.setAttribute('aria-expanded', expanded ? 'true' : 'false');
}

/** 更新「更多選項」右側的摘要 */
export function renderQaMoreSummary(ctx: UiContext): void {
  const summary = document.getElementById('qaMoreSummary');
  const form = document.getElementById('expenseForm');
  if (!summary || !form) return;
  const filled = isExpanded(form) ? [] : filledAdvancedItems(ctx);
  summary.textContent = filled.length ? filled.join(' · ') : QA_MORE_SUMMARY_DEFAULT;
  summary.classList.toggle('qa-more-summary-filled', filled.length > 0);
}

/** 依表單目前的值決定要不要自動展開（只展開、不收合），並更新摘要。經典版沒有收合，不做任何事。 */
export function syncQuickAddExpansion(ctx: UiContext): void {
  if (getCurrentUiVariant() !== 'simple') return;
  const form = document.getElementById('expenseForm');
  if (!form) return;
  if (!isExpanded(form) && filledAdvancedItems(ctx).length) setQuickAddExpanded(true);
  renderQaMoreSummary(ctx);
}
