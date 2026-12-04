/**
 * v2.18.0: 問問帳本（AI 自然語言查帳）的畫面。
 *
 * 問題交給 AI 轉成查詢條件，金額由 runLedgerQuery 在這台裝置的帳目上加總（AI 看不到帳目、也不負責算錢）。
 * 結果上方列出 AI 理解的條件（期間、分類、關鍵字…），讓使用者核對有沒有誤會。
 * 入口：明細頁搜尋列的「✨ 問 AI」、簡潔版首頁的「🔎 問問帳本」、小平安選單。
 */
import {
  AI_QUESTION_MAX,
  normalizeLedgerQuery,
  runLedgerQuery,
  type LedgerQuery,
  type LedgerQueryResult,
} from '../../../shared/aiLedgerQuery';
import { buildAiFormContext, requestLedgerQuery } from './aiClient';
import { isAiQuickEntryReady, noteAiUsage, onAiStatusChange } from './aiUi';
import { fmtMoney, openModal, showToast } from './helpers';
import { resolveActiveLedger } from './ledgerUi';
import type { UiContext } from './state';

const EXAMPLES = ['這個月吃飯花了多少？', '去年車子相關花了多少？', '上個月哪一類花最多？', '今年最大筆的支出是什麼？', '最近 3 個月每個月存了多少？'];

const METRIC_LABEL: Record<LedgerQuery['metric'], string> = {
  expense: '支出合計',
  income: '收入合計',
  investment: '投資合計',
  net: '淨現金流（收入 − 支出 − 投資）',
  count: '筆數',
};

function div(className: string, text?: string): HTMLDivElement {
  const d = document.createElement('div');
  d.className = className;
  if (text !== undefined) d.textContent = text;
  return d;
}

function fmtDate(ymd: string, thisYear: string): string {
  return ymd.startsWith(thisYear) ? ymd.slice(5).replace('-', '/') : ymd.replace(/-/g, '/');
}

function conditionChips(q: LedgerQuery): string[] {
  const out: string[] = [];
  out.push(q.dateFrom || q.dateTo ? `📅 ${q.dateFrom || '最早'} ～ ${q.dateTo || '今天'}` : '📅 全部期間');
  if (q.types.length) out.push(`類型：${q.types.join('、')}`);
  if (q.categories.length) out.push(`分類：${q.categories.join('、')}`);
  if (q.keywords.length) {
    const shown = q.keywords.slice(0, 8).join('、');
    out.push(`關鍵字（任一）：${shown}${q.keywords.length > 8 ? ` 等 ${q.keywords.length} 個` : ''}`);
  }
  if (q.accountName) out.push(`帳戶：${q.accountName}`);
  if (q.minAmount !== null || q.maxAmount !== null) {
    out.push(`金額：${q.minAmount ?? 0} ～ ${q.maxAmount ?? '不限'}`);
  }
  return out;
}

function renderResult(ctx: UiContext, box: HTMLElement, q: LedgerQuery, r: LedgerQueryResult): void {
  const masked = ctx.state.masked;
  const thisYear = q.dateTo?.slice(0, 4) || new Date().getFullYear().toString();
  box.innerHTML = '';
  box.appendChild(div('ai-ask-title', q.title));
  const chips = div('ai-ask-chips');
  for (const c of conditionChips(q)) chips.appendChild(div('ai-ask-chip', c));
  box.appendChild(chips);
  for (const w of q.warnings) box.appendChild(div('ai-draft-warn', `⚠ ${w}`));

  const hero = div('ai-ask-hero');
  hero.appendChild(div('muted ai-ask-hero-label', METRIC_LABEL[q.metric]));
  hero.appendChild(div('ai-ask-hero-value tnum', q.metric === 'count' ? `${r.value} 筆` : fmtMoney(r.value, masked)));
  if (q.metric !== 'count') hero.appendChild(div('muted ai-ask-hero-sub', `共 ${r.count} 筆`));
  box.appendChild(hero);

  if (!r.count) {
    box.appendChild(div('muted ai-ask-empty', '找不到符合的帳目。可以換個說法，或確認上面的期間與條件。'));
  }

  if (r.groups.length > 1) {
    const max = Math.max(...r.groups.map((g) => Math.abs(g.total))) || 1;
    const list = div('ai-ask-groups');
    for (const g of r.groups.slice(0, 8)) {
      const row = div('ai-ask-group');
      const head = div('ai-ask-group-head');
      head.appendChild(div('ai-ask-group-key', g.key));
      head.appendChild(div('ai-ask-group-val tnum', q.metric === 'count' ? `${g.count} 筆` : fmtMoney(g.total, masked)));
      const track = div('ai-ask-group-track');
      const fill = div('ai-ask-group-fill');
      fill.style.width = `${Math.max(3, Math.round((Math.abs(q.metric === 'count' ? g.count : g.total) / (q.metric === 'count' ? Math.max(...r.groups.map((x) => x.count)) : max)) * 100))}%`;
      track.appendChild(fill);
      row.appendChild(head);
      row.appendChild(track);
      list.appendChild(row);
    }
    if (r.groups.length > 8) list.appendChild(div('muted ai-ask-more', `還有 ${r.groups.length - 8} 組`));
    box.appendChild(list);
  }

  if (r.count) {
    const items = div('ai-ask-items');
    items.appendChild(div('ai-ask-items-title muted', q.sort === 'amount' ? '金額最大的幾筆' : '最近的幾筆'));
    for (const it of r.items.slice(0, 20)) {
      const row = div('ai-ask-item');
      row.appendChild(div('ai-ask-item-date muted tnum', fmtDate(it.date, thisYear)));
      const name = div('ai-ask-item-name');
      name.appendChild(div('', it.itemName || it.category));
      name.appendChild(div('muted ai-ask-item-cat', it.category));
      row.appendChild(name);
      row.appendChild(div('ai-ask-item-amt tnum', fmtMoney(Number(it.twdAmount || 0), masked)));
      items.appendChild(row);
    }
    if (r.count > 20) items.appendChild(div('muted ai-ask-more', `還有 ${r.count - 20} 筆`));
    box.appendChild(items);
  }
  box.appendChild(div('muted ai-note', '金額由 App 依這台裝置上的帳目計算（目前帳本、台幣）；AI 只負責理解問題，看不到你的帳目。'));
}

export function openAiAskModal(ctx: UiContext, initial = ''): void {
  if (!isAiQuickEntryReady()) {
    showToast('請先到「設定 → AI 記帳」輸入 Gemini 金鑰', 'error');
    return;
  }
  const body = openModal('🔎 問問帳本');
  const wrap = div('ai-ask');
  const bar = div('ai-qe-bar');
  const input = document.createElement('input');
  input.type = 'text';
  input.id = 'aiAskInput';
  input.className = 'ai-qe-input';
  input.maxLength = AI_QUESTION_MAX;
  input.autocomplete = 'off';
  input.enterKeyHint = 'search';
  input.placeholder = '例如：去年車子相關花了多少？';
  input.setAttribute('aria-label', '問問帳本');
  input.value = initial;
  const go = document.createElement('button');
  go.type = 'button';
  go.id = 'aiAskGo';
  go.className = 'btn btn-primary btn-sm ai-qe-go';
  go.textContent = '問';
  bar.appendChild(input);
  bar.appendChild(go);
  wrap.appendChild(bar);
  const examples = div('ai-ask-examples');
  for (const ex of EXAMPLES) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip-btn sm';
    chip.textContent = ex;
    chip.addEventListener('click', () => {
      input.value = ex;
      void ask();
    });
    examples.appendChild(chip);
  }
  wrap.appendChild(examples);
  const hint = div('muted ai-qe-hint');
  const result = div('ai-ask-result');
  result.id = 'aiAskResult';
  wrap.appendChild(hint);
  wrap.appendChild(result);
  body.appendChild(wrap);

  let busy = false;
  async function ask(): Promise<void> {
    const question = input.value.trim();
    if (!question || busy) return;
    if (navigator.onLine === false) {
      showToast('需要網路連線才能問 AI', 'error');
      return;
    }
    busy = true;
    go.disabled = true;
    input.disabled = true;
    hint.textContent = 'AI 理解問題中…';
    try {
      const fc = buildAiFormContext(ctx);
      const res = await requestLedgerQuery(question, fc.request);
      noteAiUsage(res.usedToday, res.dailyLimit);
      const q = normalizeLedgerQuery(res.query, {
        today: fc.request.today,
        categoriesByType: fc.request.categoriesByType,
        accounts: fc.accounts,
      });
      const snap = ctx.engine.getSnapshot();
      const names = new Map(snap.assetItems.map((a) => [a.id, a.itemName] as [string, string]));
      const r = runLedgerQuery(snap.cashflowLogs, q, {
        ledgerScope: resolveActiveLedger(ctx).id,
        ledgers: snap.ledgers,
        accountNameById: names,
      });
      hint.textContent = '';
      examples.hidden = true;
      renderResult(ctx, result, q, r);
    } catch (err) {
      hint.textContent = '';
      showToast(err instanceof Error ? err.message : 'AI 查詢失敗', 'error');
    } finally {
      busy = false;
      go.disabled = false;
      input.disabled = false;
    }
  }
  go.addEventListener('click', () => void ask());
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      void ask();
    }
  });
  if (initial) void ask();
  else window.setTimeout(() => input.focus(), 60);
}

/** 明細頁搜尋列旁的「✨ 問 AI」（設定好金鑰才出現） */
export function initAiAsk(ctx: UiContext): void {
  const row = document.querySelector('#ledgerSearchCard .ledger-search-row');
  if (!row || document.getElementById('ledgerAiAskBtn')) return;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.id = 'ledgerAiAskBtn';
  btn.className = 'btn btn-tinted btn-sm ledger-ai-ask';
  btn.textContent = '✨ 問 AI';
  btn.title = '用一句話問帳本，例如「去年車子花了多少？」';
  btn.addEventListener('click', () => {
    const q = (document.getElementById('ledgerSearchInput') as HTMLInputElement | null)?.value.trim() || '';
    // a plain keyword is better served by the normal search; only carry over something that reads like a question
    openAiAskModal(ctx, q.length >= 6 ? q : '');
  });
  row.appendChild(btn);
  const sync = () => (btn.hidden = !isAiQuickEntryReady());
  onAiStatusChange(sync);
  sync();
}
