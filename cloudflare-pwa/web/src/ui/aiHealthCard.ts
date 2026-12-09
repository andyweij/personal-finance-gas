import { resolveLedgerBudgetScope } from '../../../shared/budget';
/**
 * v2.19.0: AI 月度財務健檢卡片（總覽頁，跟著上方選的月份與帳本範圍）。
 *
 * App 先算好統計（computeHealthStats），按「產生健檢」才把統計交給 AI 寫成 2～3 點建議；
 * 結果存在這台裝置（依帳本範圍＋月份），帳目有變動時提示可以重新產生。只有設定好 AI 金鑰才顯示。
 */
import {
  computeHealthStats,
  parseHealthReport,
  shiftYm,
  type HealthReport,
  type HealthStats,
} from '../../../shared/aiHealthCheck';
import { DEFAULT_LEDGER_ID } from '../../../shared/constants';
import { todayInTimeZone } from '../../../shared/dates';
import type { CashFlowLog } from '../../../shared/types';
import { lazyModule, whenRegionReady } from './deferredUi';
import { isAiQuickEntryReady, onAiStatusChange } from './aiUi';
import { el, fmtMoney, showToast } from './helpers';
import { getActiveLedgers } from './ledgerUi';
import type { UiContext } from './state';

const healthModule = lazyModule(() => import('./aiHealthUi'));

const CACHE_PREFIX = 'finance-ai-health:v1:';
const TONE_ICON: Record<string, string> = { good: '✅', warn: '⚠️', tip: '💡' };

interface Cached {
  sig: string;
  report: HealthReport;
  at: string;
}

let last: { ctx: UiContext; scope: string; ym: string; logs: CashFlowLog[]; includeSinking: boolean } | null = null;
let listening = false;
const busyKeys = new Set<string>();

function div(className: string, text?: string): HTMLDivElement {
  const d = document.createElement('div');
  d.className = className;
  if (text !== undefined) d.textContent = text;
  return d;
}

function signature(stats: HealthStats): string {
  const s = JSON.stringify(stats);
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return String(h);
}

function readCache(key: string): Cached | null {
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + key);
    if (!raw) return null;
    const c = JSON.parse(raw) as Cached;
    return { sig: String(c.sig), report: parseHealthReport(c.report), at: String(c.at || '') };
  } catch {
    return null;
  }
}

function writeCache(key: string, value: Cached): void {
  try {
    localStorage.setItem(CACHE_PREFIX + key, JSON.stringify(value));
  } catch {
    /* storage full or blocked: the report still shows this time */
  }
}

/** 健檢預設看哪個月：月初（1～7 號）看上個月，其他時間看本月 */
export function defaultHealthMonth(today = todayInTimeZone()): string {
  const ym = today.slice(0, 7);
  return Number(today.slice(8, 10)) <= 7 ? shiftYm(ym, -1) : ym;
}

function budgetFor(ctx: UiContext, scope: string): { limit: number; scope: unknown } | null {
  const snap = ctx.engine.getSnapshot();
  if (scope === DEFAULT_LEDGER_ID) return { limit: snap.settings.monthlyDailyBudget, scope: snap.settings.budgetScope };
  const ledger = getActiveLedgers(ctx).find((l) => l.id === scope);
  return ledger && Number(ledger.monthlyDailyBudget) > 0
    ? { limit: Number(ledger.monthlyDailyBudget), scope: resolveLedgerBudgetScope(ledger, snap.settings.budgetScope) }
    : null;
}

function statLine(stats: HealthStats, masked: boolean): string[] {
  const out = [`儲蓄率 ${stats.savingsRate}%${stats.prev ? `（前 ${stats.prev.months} 個月平均 ${stats.prev.savingsRate}%）` : ''}`];
  out.push(`消費 ${fmtMoney(stats.consumption, masked)}${stats.prev ? `（平均 ${fmtMoney(stats.prev.consumption, masked)}）` : ''}`);
  if (stats.budget) out.push(`預算已用 ${stats.budget.usedPct}%`);
  return out;
}

export function renderAiHealthCard(
  ctx: UiContext,
  params: { scope: string; ym: string; logs: CashFlowLog[]; includeSinking: boolean }
): void {
  last = { ctx, ...params };
  if (!listening) {
    listening = true;
    onAiStatusChange(() => last && renderAiHealthCard(last.ctx, last));
  }
  let card = document.getElementById('overviewAiHealthCard');
  if (!card) {
    const anchor = document.querySelector('#tab-overview .seg-bar');
    if (!anchor) return;
    card = div('card ai-health');
    card.id = 'overviewAiHealthCard';
    anchor.insertAdjacentElement('afterend', card);
  }
  card.hidden = !isAiQuickEntryReady();
  if (card.hidden) return;

  const snap = ctx.engine.getSnapshot();
  const today = todayInTimeZone();
  const masked = ctx.state.masked;
  card.innerHTML = '';
  const head = div('ai-health-head');
  head.appendChild(div('ai-health-title', `🩺 ${Number(params.ym.slice(5))} 月財務健檢`));
  card.appendChild(head);

  if (params.ym > today.slice(0, 7)) {
    card.appendChild(div('muted ai-note', '這個月還沒開始。'));
    return;
  }
  const b = budgetFor(ctx, params.scope);
  const stats = computeHealthStats({
    logs: params.logs,
    month: params.ym,
    today,
    includeSinking: params.includeSinking,
    sinkingItems: snap.sinkingItems,
    budget: b ? { limit: b.limit, scope: b.scope as never } : null,
  });
  if (stats.partial) head.appendChild(div('muted ai-health-partial', `到 ${stats.daysElapsed} 號為止`));
  if (!stats.entryCount) {
    card.appendChild(div('muted ai-note', '這個月還沒有帳目，記幾筆再來看健檢吧。'));
    return;
  }
  const chips = div('ai-ask-chips');
  for (const t of statLine(stats, masked)) chips.appendChild(div('ai-ask-chip', t));
  card.appendChild(chips);

  const key = `${params.scope}:${params.ym}`;
  const sig = signature(stats);
  const cached = readCache(key);
  const busy = busyKeys.has(key);

  if (cached) {
    const rep = div('ai-health-report');
    if (cached.report.headline) rep.appendChild(div('ai-health-headline', cached.report.headline));
    for (const i of cached.report.insights) {
      const row = div(`ai-health-insight ${i.tone}`);
      row.appendChild(div('ai-health-icon', TONE_ICON[i.tone] || '💡'));
      const body = div('ai-health-body');
      body.appendChild(div('ai-health-ititle', i.title));
      body.appendChild(div('muted ai-health-detail', i.detail));
      row.appendChild(body);
      rep.appendChild(row);
    }
    card.appendChild(rep);
  }

  const actions = div('ai-actions');
  const stale = cached && cached.sig !== sig;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.id = 'aiHealthGo';
  btn.className = cached && !stale ? 'btn btn-outline btn-sm' : 'btn btn-primary btn-sm';
  btn.textContent = busy ? 'AI 撰寫中…' : cached ? '重新產生' : '✨ 產生健檢';
  btn.disabled = busy;
  btn.addEventListener('click', () => void generate(ctx, key, stats, sig));
  actions.appendChild(btn);
  if (stale) actions.appendChild(div('muted ai-health-stale', '帳目有更新，可以重新產生'));
  card.appendChild(actions);
  card.appendChild(
    div('muted ai-note', '只把上面這類統計數字（不含明細與帳戶）交給 AI；數字由 App 計算，建議僅供參考。')
  );
}

async function generate(ctx: UiContext, key: string, stats: HealthStats, sig: string): Promise<void> {
  if (busyKeys.has(key)) return;
  if (navigator.onLine === false) {
    showToast('需要網路連線才能產生健檢', 'error');
    return;
  }
  busyKeys.add(key);
  if (last) renderAiHealthCard(last.ctx, last);
  try {
    const ui = await healthModule.load();
    const report = await ui.generateHealthReport(stats);
    writeCache(key, { sig, report, at: new Date().toISOString() });
  } catch (err) {
    showToast(err instanceof Error ? err.message : 'AI 健檢失敗', 'error');
  } finally {
    busyKeys.delete(key);
    if (last) renderAiHealthCard(last.ctx, last);
  }
}

/** 從首頁或小平安打開：切到總覽頁的那個月份並捲到卡片 */
export function openAiHealthCheck(ctx: UiContext, ym = defaultHealthMonth()): void {
  ctx.state.selectedYear = Number(ym.slice(0, 4));
  ctx.state.selectedMonth = Number(ym.slice(5, 7));
  ctx.navigateToTab('overview');
  whenRegionReady(el('tab-overview'), () => {
    if (ctx.state.activeTab === 'overview') document.getElementById('overviewAiHealthCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}
