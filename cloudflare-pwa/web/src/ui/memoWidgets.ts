import {
  HOME_PINNED_MAX,
  buildCashflowMemoIndex,
  buildHomeMemoSlots,
  liveMemos,
  memoCopyText,
  memoDisplayTitle,
  memoPreviewLines,
  memosForCashflow,
  orderHomePinnedMemos,
  resolveHomeMemoPage,
  type HomeMemoAnchor,
  type HomeMemoSlot,
} from '../../../shared/memo';
import { toggleTaskAt } from '../../../shared/memoMarkdown';
import { DEFAULT_LEDGER_ID } from '../../../shared/constants';
import { ensureActiveLedgers } from '../../../shared/calculations';
import type { CashFlowLog, Ledger, Memo } from '../../../shared/types';
import { lazyModule, openDeferred } from './deferredUi';
import { copyTextToClipboard, escapeHtml, showToast } from './helpers';
import type { UiContext } from './state';

export const HOME_PREF_KEY = 'finance_home_memos';
export const memoModule = lazyModule(() => import('./memoUi'));

export function openMemoSheet(ctx: UiContext, memoId: string | null, options?: import('./memoUi').SheetOptions): void {
  const engine = ctx.engine;
  void openDeferred(memoModule, (ui) => {
    if (ctx.engine === engine) ui.openMemoSheet(ctx, memoId, options);
  });
}

export function safeGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function safeSet(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
}

export function ledgersOf(ctx: UiContext): Ledger[] {
  return ensureActiveLedgers(ctx.engine.getSnapshot().ledgers);
}

export function ledgerName(ctx: UiContext, id: string | undefined): string {
  if (!id || id === DEFAULT_LEDGER_ID) return '個人';
  return ledgersOf(ctx).find((l) => l.id === id)?.name || '已刪除的帳本';
}

export function isSharedLedger(ctx: UiContext, id: string | undefined): boolean {
  return Boolean(id && id !== DEFAULT_LEDGER_ID && ledgersOf(ctx).find((l) => l.id === id)?.isShared);
}

/** v2.9.0: 共同帳本「僅檢視」的成員不能修改 memo（也不能勾選待辦） */
export function canWriteMemo(ctx: UiContext, memo: Pick<Memo, 'ledgerId'>): boolean {
  return !ctx.engine.isLedgerReadOnly(memo.ledgerId || DEFAULT_LEDGER_ID);
}

/** 「家用公費 · ✍️ Bob · 2 小時前」 */
export function memoMetaText(ctx: UiContext, m: Memo): string {
  const parts: string[] = [];
  if (m.ledgerId && m.ledgerId !== DEFAULT_LEDGER_ID) parts.push(ledgerName(ctx, m.ledgerId));
  if (m.updatedByName && isSharedLedger(ctx, m.ledgerId)) parts.push(`✍️ ${m.updatedByName}`);
  parts.push(relativeTime(m.updatedAt));
  return parts.filter(Boolean).join(' · ');
}

export function isHomeMemosEnabled(): boolean {
  return safeGet(HOME_PREF_KEY) !== '0';
}

export function relativeTime(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const diff = Math.max(0, Date.now() - t);
  const min = Math.floor(diff / 60_000);
  if (min < 1) return '剛剛';
  if (min < 60) return `${min} 分鐘前`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} 小時前`;
  const day = Math.floor(hr / 24);
  if (day === 1) return '昨天';
  if (day < 7) return `${day} 天前`;
  const d = new Date(t);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

/** 明細列表用：memo 陣列換新才重建索引 */
let indexCache: { memos: readonly Memo[] | undefined; index: Map<string, Memo[]> } | null = null;
export function getCashflowMemoIndex(ctx: UiContext): Map<string, Memo[]> {
  const memos = ctx.engine.getSnapshot().memos;
  if (!indexCache || indexCache.memos !== memos) indexCache = { memos, index: buildCashflowMemoIndex(memos) };
  return indexCache.index;
}

export function previewHtml(memo: Memo, max: number, interactive: boolean): string {
  return memoPreviewLines(memo, max)
    .map((line) => {
      if (line.kind === 'task') {
        return `<div class="memo-line${line.done ? ' done' : ''}"><input type="checkbox" class="memo-line-check" data-memo-id="${escapeHtml(memo.id)}" data-task-line="${line.lineIndex}"${line.done ? ' checked' : ''}${interactive ? '' : ' disabled'} aria-label="${escapeHtml(line.text)}" /><span>${escapeHtml(line.text)}</span></div>`;
      }
      return `<div class="memo-line">${line.kind === 'bullet' ? '<span class="memo-dot">•</span>' : ''}<span>${escapeHtml(line.text)}</span></div>`;
    })
    .join('');
}

/**
 * v2.61.0: 卡片上的 📋 一鍵複製（列表與首頁置頂卡片）。
 * 開啟隱私遮罩時不顯示，避免內容在模糊狀態下被貼到別處；Memo 頁頂端的 📋 仍可使用。
 */
export function copyMemoButtonHtml(ctx: UiContext, m: Memo): string {
  if (ctx.state.masked) return '';
  const title = escapeHtml(memoDisplayTitle(m));
  return `<button type="button" class="memo-copy-btn" data-memo-copy="${escapeHtml(m.id)}" aria-label="複製「${title}」的內容" title="複製內容">📋</button>`;
}

async function copyMemoFromCard(ctx: UiContext, memoId: string): Promise<void> {
  const memo = (ctx.engine.getSnapshot().memos || []).find((m) => m.id === memoId && !m.deletedAt);
  if (!memo) return;
  if (await copyTextToClipboard(memoCopyText(memo))) showToast('已複製 Memo 內容', 'success');
  else showToast('無法複製，請手動選取文字', 'error');
}

/** 從卡片直接勾選待辦（首頁、列表） */
async function toggleTaskFromCard(ctx: UiContext, memoId: string, lineIndex: number): Promise<void> {
  const memo = (ctx.engine.getSnapshot().memos || []).find((m) => m.id === memoId);
  if (!memo) return;
  try {
    await ctx.engine.saveMemo({ id: memo.id, body: toggleTaskAt(memo.body, lineIndex) }, { taskOnlyLines: [lineIndex] });
    ctx.scheduleSync();
  } catch (err) {
    showToast(err instanceof Error ? err.message : '儲存失敗', 'error');
  }
}

export function bindCardClicks(container: HTMLElement, ctx: UiContext): void {
  container.addEventListener('change', (e) => {
    const box = (e.target as HTMLElement).closest<HTMLInputElement>('input.memo-line-check');
    if (!box) return;
    void toggleTaskFromCard(ctx, box.dataset.memoId!, Number(box.dataset.taskLine));
  });
  container.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    const copyBtn = target.closest<HTMLButtonElement>('button[data-memo-copy]');
    if (copyBtn) {
      void copyMemoFromCard(ctx, copyBtn.dataset.memoCopy!);
      return;
    }
    if (target.closest('input, label, button:not([data-memo-open])')) return;
    const card = target.closest<HTMLElement>('[data-memo-open]');
    if (card) openMemoSheet(ctx, card.dataset.memoOpen!);
  });
  container.addEventListener('keydown', (e) => {
    const card = (e.target as HTMLElement).closest<HTMLElement>('[data-memo-open]');
    if (card && e.target === card && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      openMemoSheet(ctx, card.dataset.memoOpen!);
    }
  });
}

// ---------------------------------------------------------------- 簡潔版首頁置頂卡片

let homeBound = false;
let homeEngine: UiContext['engine'] | null = null;
/** 首頁顯示期間凍結的「全部」置頂 memo id 順序（不截斷到 20） */
let homeOrder: string[] = [];
/** 目前頁面最左邊那張卡片：一則 memo，或「更多」卡片 */
let homeAnchor: HomeMemoAnchor | null = null;
/** 最後一次停下來的頁碼；anchor 找不到時的退路 */
let homePage = 0;
let homeSlots: HomeMemoSlot[] = [];
let homePageCount = 0;
let homeResizeObserver: ResizeObserver | null = null;
let homeScrollTimer: number | null = null;
let homeScrollRaf = 0;
let homeLastWidth = 0;

/** v2.75.0（Pkg MM1）: 離開首頁再回來、或切換帳號時重設順序與頁碼 */
export function resetHomeMemoOrder(): void {
  homeOrder = [];
  homeAnchor = null;
  homePage = 0;
  homeLastWidth = 0;
}

function slotToAnchor(slot: HomeMemoSlot | undefined): HomeMemoAnchor | null {
  if (!slot) return null;
  return slot.kind === 'memo' ? { kind: 'memo', id: slot.memo.id } : { kind: 'more' };
}

function teardownHomeCarousel(): void {
  if (homeResizeObserver) {
    homeResizeObserver.disconnect();
    homeResizeObserver = null;
  }
  if (homeScrollTimer !== null) {
    window.clearTimeout(homeScrollTimer);
    homeScrollTimer = null;
  }
  if (homeScrollRaf) {
    window.cancelAnimationFrame(homeScrollRaf);
    homeScrollRaf = 0;
  }
  homeLastWidth = 0;
}

function navigateToAllMemos(ctx: UiContext): void {
  ctx.navigateToTab('tools');
  document.querySelector<HTMLButtonElement>('#toolsSubtabBar [data-tools-sub="memo"]')?.click();
}

function updateCarouselControls(block: HTMLElement, page: number, pageCount: number): void {
  const dots = block.querySelectorAll<HTMLElement>('#homeMemoDots .dot');
  dots.forEach((dot, idx) => {
    dot.classList.toggle('active', idx === page);
  });
  const prev = block.querySelector<HTMLButtonElement>('#homeMemoPrev');
  const next = block.querySelector<HTMLButtonElement>('#homeMemoNext');
  if (prev) prev.disabled = page <= 0;
  if (next) next.disabled = page >= pageCount - 1;
}

function computeScrollerPage(scroller: HTMLElement, pageCount: number): number {
  const width = scroller.clientWidth;
  if (width <= 0 || pageCount <= 1) return 0;
  return Math.max(0, Math.min(Math.round(scroller.scrollLeft / width), pageCount - 1));
}

function commitCarouselStop(block: HTMLElement, scroller: HTMLElement): void {
  if (homePageCount <= 1) return;
  const page = computeScrollerPage(scroller, homePageCount);
  homePage = page;
  homeAnchor = slotToAnchor(homeSlots[page * 2]);
  updateCarouselControls(block, page, homePageCount);
}

function bindCarouselScroller(block: HTMLElement, scroller: HTMLElement): void {
  teardownHomeCarousel();
  homeLastWidth = scroller.clientWidth;
  const onScrollStop = () => {
    if (homeScrollTimer !== null) {
      window.clearTimeout(homeScrollTimer);
      homeScrollTimer = null;
    }
    commitCarouselStop(block, scroller);
  };
  scroller.addEventListener(
    'scroll',
    () => {
      if (!homeScrollRaf) {
        homeScrollRaf = window.requestAnimationFrame(() => {
          homeScrollRaf = 0;
          const page = computeScrollerPage(scroller, homePageCount);
          updateCarouselControls(block, page, homePageCount);
        });
      }
      if (!('onscrollend' in scroller)) {
        if (homeScrollTimer !== null) window.clearTimeout(homeScrollTimer);
        homeScrollTimer = window.setTimeout(onScrollStop, 150);
      }
    },
    { passive: true }
  );
  if ('onscrollend' in scroller) {
    scroller.addEventListener('scrollend', onScrollStop, { passive: true });
  }
  if (typeof ResizeObserver !== 'undefined') {
    homeResizeObserver = new ResizeObserver(() => {
      const width = scroller.clientWidth;
      if (width > 0 && width !== homeLastWidth) {
        homeLastWidth = width;
        scroller.scrollTo({ left: homePage * width, behavior: 'instant' });
        updateCarouselControls(block, homePage, homePageCount);
      }
    });
    homeResizeObserver.observe(scroller);
  }
}

function renderHomeSlotHtml(ctx: UiContext, slot: HomeMemoSlot, index: number, total: number, isCarousel: boolean): string {
  if (slot.kind === 'more') {
    return `<div class="memo-card memo-c-none memo-more-card" data-home-more="1" role="button" tabindex="0">還有 ${slot.count} 則置頂 Memo →</div>`;
  }
  const m = slot.memo;
  const aria = isCarousel ? ` aria-label="第 ${index + 1} 則，共 ${total} 則：${escapeHtml(memoDisplayTitle(m))}"` : '';
  return `
      <div class="memo-card memo-c-${m.color || 'none'}${ctx.state.masked ? ' memo-masked' : ''}" data-memo-open="${escapeHtml(m.id)}" role="button" tabindex="0"${aria}>
        <div class="memo-card-head"><div class="memo-title">${escapeHtml(memoDisplayTitle(m))}</div>${copyMemoButtonHtml(ctx, m)}</div>
        <div class="memo-card-lines">${previewHtml(m, 3, canWriteMemo(ctx, m))}</div>
        <div class="memo-meta">${escapeHtml(memoMetaText(ctx, m))}</div>
      </div>`;
}

export function renderHomeMemos(ctx: UiContext): void {
  const block = document.getElementById('homeMemoBlock');
  if (!block) return;
  if (homeEngine !== ctx.engine) {
    homeEngine = ctx.engine;
    resetHomeMemoOrder();
  }
  if (!homeBound) {
    homeBound = true;
    bindCardClicks(block, ctx);
    block.addEventListener('click', (e) => {
      const t = e.target as HTMLElement;
      if (t.closest('#homeMemoAddBtn')) openMemoSheet(ctx, null);
      else if (t.closest('#homeMemoAllBtn') || t.closest('[data-home-more]')) navigateToAllMemos(ctx);
      else if (t.closest('#homeMemoPrev')) {
        const scroller = block.querySelector<HTMLElement>('#homeMemoScroller');
        if (scroller) scroller.scrollBy({ left: -scroller.clientWidth });
      } else if (t.closest('#homeMemoNext')) {
        const scroller = block.querySelector<HTMLElement>('#homeMemoScroller');
        if (scroller) scroller.scrollBy({ left: scroller.clientWidth });
      }
    });
    block.addEventListener('keydown', (e) => {
      const target = e.target as HTMLElement;
      const more = target.closest<HTMLElement>('[data-home-more]');
      if (more && target === more && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        navigateToAllMemos(ctx);
        return;
      }
      const scroller = block.querySelector<HTMLElement>('#homeMemoScroller');
      if (scroller && target === scroller && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        scroller.scrollBy({ left: e.key === 'ArrowLeft' ? -scroller.clientWidth : scroller.clientWidth });
      }
    });
  }
  if (!isHomeMemosEnabled()) {
    teardownHomeCarousel();
    resetHomeMemoOrder();
    homeSlots = [];
    homePageCount = 0;
    block.replaceChildren();
    block.hidden = true;
    return;
  }
  const existingScroller = block.querySelector<HTMLElement>('#homeMemoScroller');
  if (homeOrder.length > 0 && existingScroller && existingScroller.clientWidth > 0 && homePageCount > 1 && homeSlots.length > 0) {
    const livePage = computeScrollerPage(existingScroller, homePageCount);
    homePage = livePage;
    homeAnchor = slotToAnchor(homeSlots[livePage * 2]);
  }
  const ordered = orderHomePinnedMemos(ctx.engine.getSnapshot().memos, homeOrder);
  homeOrder = ordered.map((m) => m.id);
  // v2.63.0（Pkg M2 §4.4）: 沒有置頂 Memo（或關閉首頁顯示）時整塊不佔位，新增改從「更多 → Memo」
  if (!ordered.length) {
    teardownHomeCarousel();
    homeAnchor = null;
    homePage = 0;
    homeSlots = [];
    homePageCount = 0;
    block.replaceChildren();
    block.hidden = true;
    return;
  }
  block.hidden = false;
  const total = ordered.length;
  const slots = buildHomeMemoSlots(ordered, HOME_PINNED_MAX);
  homeSlots = slots;
  const isCarousel = total >= 3;
  const headingActions = `<span class="home-memo-actions"><button type="button" class="link-btn" id="homeMemoAddBtn">＋ 新增</button><button type="button" class="link-btn" id="homeMemoAllBtn">全部 Memo</button></span>`;

  if (!isCarousel) {
    teardownHomeCarousel();
    homeAnchor = null;
    homePage = 0;
    homePageCount = 0;
    const cards = slots.map((s, i) => renderHomeSlotHtml(ctx, s, i, total, false)).join('');
    block.innerHTML = `
      <div class="section-heading"><span>📌 置頂 Memo</span>${headingActions}</div>
      <div class="memo-grid${total === 1 ? ' single' : ''}">${cards}</div>`;
    return;
  }

  const pageCount = Math.ceil(slots.length / 2);
  homePageCount = pageCount;
  let scroller = block.querySelector<HTMLElement>('#homeMemoScroller');
  let dotsEl = block.querySelector<HTMLElement>('#homeMemoDots');
  if (!scroller || !dotsEl) {
    block.innerHTML = `
      <div class="section-heading"><span>📌 置頂 Memo<span class="home-memo-count"> · ${total}</span></span>${headingActions}</div>
      <div class="memo-carousel-wrap">
        <button type="button" class="memo-carousel-arrow prev" id="homeMemoPrev" aria-label="上一頁置頂 Memo">‹</button>
        <div class="memo-carousel" id="homeMemoScroller" role="region" aria-roledescription="carousel" aria-label="置頂 Memo，共 ${total} 則" tabindex="0"></div>
        <button type="button" class="memo-carousel-arrow next" id="homeMemoNext" aria-label="下一頁置頂 Memo">›</button>
      </div>
      <div class="memo-carousel-dots" id="homeMemoDots" aria-hidden="true"></div>`;
    scroller = block.querySelector<HTMLElement>('#homeMemoScroller')!;
    dotsEl = block.querySelector<HTMLElement>('#homeMemoDots')!;
    bindCarouselScroller(block, scroller);
  } else {
    const countEl = block.querySelector<HTMLElement>('.home-memo-count');
    if (countEl) countEl.textContent = ` · ${total}`;
    scroller.setAttribute('aria-label', `置頂 Memo，共 ${total} 則`);
  }

  let pagesHtml = '';
  for (let p = 0; p < pageCount; p++) {
    const s0 = slots[p * 2];
    const s1 = slots[p * 2 + 1];
    pagesHtml += `<div class="memo-carousel-page" data-page="${p}">${renderHomeSlotHtml(ctx, s0, p * 2, total, true)}${s1 ? renderHomeSlotHtml(ctx, s1, p * 2 + 1, total, true) : ''}</div>`;
  }
  const pagesTmp = document.createElement('div');
  pagesTmp.innerHTML = pagesHtml;
  scroller.replaceChildren(...Array.from(pagesTmp.childNodes));

  const target = resolveHomeMemoPage(slots, homeAnchor, homePage);
  homePage = target;
  homeAnchor = slotToAnchor(slots[target * 2]);

  let dotsHtml = '';
  for (let p = 0; p < pageCount; p++) {
    dotsHtml += `<span class="dot${p === target ? ' active' : ''}"></span>`;
  }
  dotsEl.innerHTML = dotsHtml;

  const width = scroller.clientWidth;
  if (target === 0) {
    scroller.scrollTo({ left: 0, behavior: 'instant' });
    if (width > 0) homeLastWidth = width;
  } else if (width > 0) {
    homeLastWidth = width;
    scroller.scrollTo({ left: target * width, behavior: 'instant' });
  }
  updateCarouselControls(block, target, pageCount);
}

// ---------------------------------------------------------------- 明細標記與編輯流水帳視窗

/** 明細列名稱後面的「📝 memo 標題」標記；點標記直接開啟 memo */
export function createCashflowMemoBadge(ctx: UiContext, cashflowId: string): HTMLButtonElement | null {
  const memos = getCashflowMemoIndex(ctx).get(cashflowId);
  if (!memos?.length) return null;
  const badge = document.createElement('button');
  badge.type = 'button';
  badge.className = 'memo-badge';
  const first = memoDisplayTitle(memos[0]);
  badge.textContent = `📝 ${first.length > 10 ? first.slice(0, 10) + '…' : first}${memos.length > 1 ? ` +${memos.length - 1}` : ''}`;
  badge.title = `開啟 Memo：${first}`;
  badge.addEventListener('click', (e) => {
    e.stopPropagation();
    openMemoSheet(ctx, memos[0].id);
  });
  return badge;
}

/** 編輯流水帳視窗的「📝 相關 Memo」區塊 */
export function createRelatedMemosSection(ctx: UiContext, item: CashFlowLog): HTMLElement {
  const section = document.createElement('div');
  section.className = 'memo-related';
  const render = () => {
    const memos = memosForCashflow(ctx.engine.getSnapshot().memos, item.id);
    const itemLedger = item.ledgerId || DEFAULT_LEDGER_ID;
    // v2.9.0: 同帳本的 memo，或個人主帳本的 memo（只有自己看得到）
    const linkable = liveMemos(ctx.engine.getSnapshot().memos).filter(
      (m) =>
        !m.linkedCashflowIds.includes(item.id) &&
        canWriteMemo(ctx, m) &&
        ((m.ledgerId || DEFAULT_LEDGER_ID) === itemLedger || (m.ledgerId || DEFAULT_LEDGER_ID) === DEFAULT_LEDGER_ID)
    );
    section.innerHTML = `
      <div class="section-label">📝 相關 Memo</div>
      ${memos
        .map(
          (m) => `
        <div class="memo-prev" data-memo-id="${escapeHtml(m.id)}">
          <div class="memo-prev-title">${escapeHtml(memoDisplayTitle(m))}</div>
          <div class="memo-meta" style="margin:-2px 0 4px">${escapeHtml(memoMetaText(ctx, m))}</div>
          ${previewHtml(m, 3, false)}
          <div class="memo-prev-actions">
            <button type="button" class="btn btn-tinted btn-sm" data-act="open">開啟 Memo</button>
            ${canWriteMemo(ctx, m) ? '<button type="button" class="btn btn-outline btn-sm" data-act="unlink">解除連結</button>' : ''}
          </div>
        </div>`
        )
        .join('')}
      <div class="memo-related-add">
        <button type="button" class="memo-add" data-act="new">＋ 新增 Memo 並連結</button>
        ${
          linkable.length
            ? `<div class="memo-related-pick"><select aria-label="連結既有 Memo" data-act="pick"><option value="">連結既有 Memo…</option>${linkable
                .slice(0, 100)
                .map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(memoDisplayTitle(m))}</option>`)
                .join('')}</select></div>`
            : ''
        }
      </div>`;
  };
  render();
  section.addEventListener('click', async (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-act]');
    if (!btn) return;
    const memoId = btn.closest<HTMLElement>('[data-memo-id]')?.dataset.memoId;
    if (btn.dataset.act === 'open' && memoId) {
      openMemoSheet(ctx, memoId, { onClose: render });
    } else if (btn.dataset.act === 'unlink' && memoId) {
      const memo = (ctx.engine.getSnapshot().memos || []).find((m) => m.id === memoId);
      if (!memo) return;
      try {
        await ctx.engine.saveMemo({ id: memo.id, linkedCashflowIds: memo.linkedCashflowIds.filter((id) => id !== item.id) });
        ctx.scheduleSync();
        render();
      } catch (err) {
        showToast(err instanceof Error ? err.message : '儲存失敗', 'error');
      }
    } else if (btn.dataset.act === 'new') {
      const ledgerId = item.ledgerId && !ctx.engine.isLedgerReadOnly(item.ledgerId) ? item.ledgerId : DEFAULT_LEDGER_ID;
      openMemoSheet(ctx, null, { linkCashflowId: item.id, title: item.itemName || item.category, ledgerId, onClose: render });
    }
  });
  section.addEventListener('change', async (e) => {
    const sel = e.target;
    if (!(sel instanceof HTMLSelectElement) || sel.dataset.act !== 'pick' || !sel.value) return;
    const memo = (ctx.engine.getSnapshot().memos || []).find((m) => m.id === sel.value);
    if (!memo) return;
    try {
      await ctx.engine.saveMemo({ id: memo.id, linkedCashflowIds: [...memo.linkedCashflowIds, item.id] });
      ctx.scheduleSync();
      showToast(`已連結「${memoDisplayTitle(memo)}」`, 'success');
      render();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '儲存失敗', 'error');
    }
  });
  return section;
}
