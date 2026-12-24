/**
 * v2.79.0 (Pkg NS1): 淨資產快照明細視窗（經典版與簡潔版共用）。
 *
 * 規格：docs/SDD_networth_snapshot_items.md §4.2、§4.3
 * - 所有使用者字串一律以 textContent 顯示，不拼 innerHTML。
 * - 所有金額、股數、價格、匯率、損益與儲蓄率皆遵守隱藏金額（ctx.state.masked）。
 * - 360px 窄螢幕不可橫向捲動，名稱換行、金額不截斷。
 */
import { checkNetWorthItems, normalizeSnapshotSubCategory } from '../../../shared/netWorthItems';
import type { NetWorthHistory, NetWorthSnapshotItem } from '../../../shared/types';
import { fmtMoney, fmtPct, fmtRaw, openModal } from './helpers';
import type { UiContext } from './state';

function formatShares(n: number, masked: boolean): string {
  if (masked) return '•••• 股';
  const rounded = Math.round(n * 10000) / 10000;
  return `${rounded.toLocaleString('zh-TW', { maximumFractionDigits: 4 })} 股`;
}

function formatPrice(n: number, masked: boolean): string {
  if (masked) return '••••';
  return n.toLocaleString('zh-TW', { maximumFractionDigits: 4 });
}

function formatFx(n: number, masked: boolean): string {
  if (masked) return '••••';
  return n.toLocaleString('zh-TW', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
}

function isForeign(currency: string): boolean {
  return String(currency || 'TWD').trim().toUpperCase() !== 'TWD';
}

function isStockItem(item: NetWorthSnapshotItem): boolean {
  return item.shares !== undefined;
}

function makeEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function renderItemRow(item: NetWorthSnapshotItem, masked: boolean): HTMLElement {
  const row = makeEl('div', 'nws-item');
  const left = makeEl('div', 'nws-item-main');

  const titleText =
    isStockItem(item) && item.ticker && !item.name.includes(item.ticker)
      ? `${item.name} (${item.ticker})`
      : item.name || item.assetId;
  const title = makeEl('div', 'nws-item-name', titleText);
  left.appendChild(title);

  const foreign = isForeign(item.currency);
  const metaLines: string[] = [];

  if (!item.mergedCount) {
    if (isStockItem(item)) {
      const sharesPart = formatShares(item.shares ?? 0, masked);
      const pricePart = formatPrice(item.price ?? 0, masked);
      const fxPart = foreign ? ` × ${formatFx(item.fxRate, masked)}` : '';
      metaLines.push(`${sharesPart} × ${foreign ? `${item.currency} ` : ''}${pricePart}${fxPart}`);
      if (item.costBasis !== null && item.costBasis !== undefined && item.amount !== null) {
        const pnl = item.amount - item.costBasis;
        const sign = !masked && pnl > 0 ? '+' : '';
        const pnlText = foreign
          ? `${sign}${fmtRaw(pnl, item.currency, masked)}`
          : `${sign}${fmtMoney(Math.round(pnl), masked)}`;
        const pnlEl = makeEl('div', 'nws-item-sub tnum', `未實現損益 ${pnlText}`);
        if (!masked) {
          pnlEl.style.color = pnl > 0 ? 'var(--pos)' : pnl < 0 ? 'var(--neg)' : 'var(--text-secondary)';
        }
        left.appendChild(metaLines.length ? makeEl('div', 'nws-item-sub tnum', metaLines.shift()!) : pnlEl);
        left.appendChild(pnlEl);
      }
    } else if (foreign && item.amount !== null) {
      metaLines.push(`${fmtRaw(item.amount, item.currency, masked)} × ${formatFx(item.fxRate, masked)}`);
    }
  }

  for (const line of metaLines) {
    left.appendChild(makeEl('div', 'nws-item-sub tnum', line));
  }

  if (!item.included && item.ledgerName) {
    left.appendChild(makeEl('div', 'nws-item-sub', item.ledgerName));
  }

  const right = makeEl('div', 'nws-item-amount tnum', fmtMoney(item.twdValue, masked));
  if (!masked && item.side === 'liability' && item.twdValue > 0 && item.included) {
    right.classList.add('neg');
  }
  row.appendChild(left);
  row.appendChild(right);
  return row;
}

interface GroupedSection {
  subCategory: string;
  subtotal: number;
  items: NetWorthSnapshotItem[];
}

function buildGroups(
  items: NetWorthSnapshotItem[],
  side: 'asset' | 'liability',
  breakdownMap: Record<string, number> | null
): GroupedSection[] {
  const byCat = new Map<string, NetWorthSnapshotItem[]>();
  for (const it of items) {
    const k = normalizeSnapshotSubCategory(it.subCategory, side);
    const list = byCat.get(k);
    if (list) list.push(it);
    else byCat.set(k, [it]);
  }
  const allCats = new Set<string>(byCat.keys());
  if (breakdownMap) {
    for (const [k, v] of Object.entries(breakdownMap)) {
      if (Math.round(v) !== 0 || byCat.has(k)) allCats.add(k);
    }
  }

  const groups: GroupedSection[] = [];
  for (const cat of allCats) {
    const list = (byCat.get(cat) || []).slice().sort((a, b) => b.twdValue - a.twdValue || a.name.localeCompare(b.name));
    const subtotal = breakdownMap
      ? Math.round(breakdownMap[cat] ?? 0)
      : Math.round(list.reduce((s, it) => s + it.twdValue, 0));
    groups.push({ subCategory: cat, subtotal, items: list });
  }
  groups.sort((a, b) => b.subtotal - a.subtotal || a.subCategory.localeCompare(b.subCategory));
  return groups;
}

function renderGroupedItems(
  title: string,
  groups: GroupedSection[],
  masked: boolean,
  emptyFallback?: string
): HTMLElement {
  const section = makeEl('div', 'nws-section');
  section.appendChild(makeEl('div', 'nws-section-title', title));
  if (!groups.length) {
    if (emptyFallback) section.appendChild(makeEl('div', 'nws-empty muted', emptyFallback));
    return section;
  }
  for (const g of groups) {
    const box = makeEl('div', 'nws-group');
    const head = makeEl('div', 'nws-group-head');
    head.appendChild(makeEl('span', 'nws-group-name', g.subCategory));
    head.appendChild(makeEl('span', 'nws-group-total tnum', fmtMoney(g.subtotal, masked)));
    box.appendChild(head);
    if (g.items.length > 0) {
      const list = makeEl('div', 'nws-group-items');
      for (const it of g.items) list.appendChild(renderItemRow(it, masked));
      box.appendChild(list);
    }
    section.appendChild(box);
  }
  return section;
}

function renderBreakdownOnly(
  title: string,
  map: Record<string, number>,
  masked: boolean
): HTMLElement | null {
  const entries = Object.entries(map)
    .filter(([, v]) => Math.round(v) !== 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (!entries.length) return null;

  const section = makeEl('div', 'nws-section');
  section.appendChild(makeEl('div', 'nws-section-title', title));
  const box = makeEl('div', 'nws-group');
  const list = makeEl('div', 'nws-group-items');
  for (const [cat, val] of entries) {
    const row = makeEl('div', 'nws-item');
    row.appendChild(makeEl('div', 'nws-item-name', cat));
    row.appendChild(makeEl('div', 'nws-item-amount tnum', fmtMoney(val, masked)));
    list.appendChild(row);
  }
  box.appendChild(list);
  section.appendChild(box);
  return section;
}

function renderStatGrid(
  title: string,
  pairs: Array<[string, string, string?]>,
  cols: 2 | 3 = 3
): HTMLElement {
  const section = makeEl('div', 'nws-section');
  section.appendChild(makeEl('div', 'nws-section-title', title));
  const grid = makeEl('div', `nws-stats cols-${cols}`);
  for (const [k, v, cls] of pairs) {
    const cell = makeEl('div', 'nws-stat-cell');
    cell.appendChild(makeEl('span', 'nws-stat-k', k));
    const valEl = makeEl('strong', 'nws-stat-v tnum', v);
    if (cls) valEl.classList.add(cls);
    cell.appendChild(valEl);
    grid.appendChild(cell);
  }
  section.appendChild(grid);
  return section;
}

export function openNetWorthSnapshotModal(ctx: UiContext, yearMonth: string): void {
  const history = (ctx.engine.getSnapshot().netWorthHistory || [])
    .slice()
    .sort((a, b) => b.yearMonth.localeCompare(a.yearMonth));
  const idx = history.findIndex((x) => x.yearMonth === yearMonth);
  const h: NetWorthHistory | undefined = idx >= 0 ? history[idx] : undefined;
  if (!h) return;

  const masked = ctx.state.masked;
  const body = openModal(`${h.yearMonth} 淨資產快照`);
  const root = makeEl('div', 'nws-modal');

  // Top month navigation (history sorted newest-first: idx+1 is older, idx-1 is newer)
  const nav = makeEl('div', 'nws-nav');
  const prevBtn = makeEl('button', 'btn btn-outline btn-sm', '‹ 上個月');
  prevBtn.type = 'button';
  prevBtn.disabled = idx >= history.length - 1;
  prevBtn.addEventListener('click', () => {
    const older = history[idx + 1];
    if (older) openNetWorthSnapshotModal(ctx, older.yearMonth);
  });
  const nextBtn = makeEl('button', 'btn btn-outline btn-sm', '下個月 ›');
  nextBtn.type = 'button';
  nextBtn.disabled = idx <= 0;
  nextBtn.addEventListener('click', () => {
    const newer = history[idx - 1];
    if (newer) openNetWorthSnapshotModal(ctx, newer.yearMonth);
  });
  nav.appendChild(prevBtn);
  nav.appendChild(makeEl('span', 'nws-nav-ym tnum', h.yearMonth));
  nav.appendChild(nextBtn);
  root.appendChild(nav);

  // 1. Net worth hero
  const hero = makeEl('div', 'nws-hero');
  hero.appendChild(makeEl('div', 'nws-hero-label', '淨資產'));
  const heroVal = makeEl('div', 'nws-hero-value tnum', fmtMoney(h.netWorth, masked));
  if (!masked) heroVal.classList.add(h.netWorth >= 0 ? 'pos' : 'neg');
  hero.appendChild(heroVal);
  hero.appendChild(makeEl('div', 'nws-hero-date muted tnum', `快照日期 ${h.snapshotDate}`));
  root.appendChild(hero);

  // 2. Totals
  root.appendChild(
    renderStatGrid('合計', [
      ['總資產', fmtMoney(h.totalAssets, masked)],
      ['總負債', fmtMoney(h.totalLiabilities, masked), !masked && h.totalLiabilities > 0 ? 'neg' : undefined],
      ['高流動資產', fmtMoney(h.highLiquidityAssets, masked)],
      ['投資資產', fmtMoney(h.investmentAssets, masked)],
      ['保單', fmtMoney(h.insuranceAssets, masked)],
    ])
  );

  // 3. Monthly cashflow
  root.appendChild(
    renderStatGrid('當月收支', [
      ['收入', fmtMoney(h.monthlyIncome, masked)],
      ['消費', fmtMoney(h.monthlyConsumption, masked)],
      ['儲蓄率', masked ? '••%' : fmtPct(h.savingsRate * 100, 1)],
    ])
  );

  // 4-6. Items / Breakdown / Legacy notices (§4.2, §4.3)
  const check = checkNetWorthItems(h);
  const breakdown = h.breakdown || null;

  if (check === 'none') {
    if (breakdown) {
      root.appendChild(
        makeEl('div', 'nws-banner', '這個月的快照只記錄到分類，沒有各帳戶與持股明細。')
      );
      const aSec = renderBreakdownOnly('資產分類', breakdown.assets || {}, masked);
      if (aSec) root.appendChild(aSec);
      const lSec = renderBreakdownOnly('負債分類', breakdown.liabilities || {}, masked);
      if (lSec) root.appendChild(lSec);
    } else {
      root.appendChild(makeEl('div', 'nws-banner', '這個月的快照只記錄合計。'));
    }
  } else {
    if (check === 'mismatch') {
      root.appendChild(
        makeEl(
          'div',
          'nws-warn',
          '這個月的明細不完整，加總與快照合計不符。請以合計與分類金額為準。'
        )
      );
    }
    const items = h.items || [];
    const includedAssets = items.filter((it) => it.included && it.side === 'asset');
    const includedLiabs = items.filter((it) => it.included && it.side === 'liability');
    const excludedItems = items.filter((it) => !it.included);

    const assetBreakdown = check === 'mismatch' && breakdown ? breakdown.assets || {} : null;
    const liabBreakdown = check === 'mismatch' && breakdown ? breakdown.liabilities || {} : null;

    const assetGroups = buildGroups(includedAssets, 'asset', assetBreakdown);
    if (assetGroups.length) {
      root.appendChild(renderGroupedItems('資產明細', assetGroups, masked));
    }
    const liabGroups = buildGroups(includedLiabs, 'liability', liabBreakdown);
    if (liabGroups.length) {
      root.appendChild(renderGroupedItems('負債明細', liabGroups, masked));
    }
    if (excludedItems.length > 0) {
      const details = makeEl('details', 'nws-excluded');
      const summary = makeEl('summary', 'nws-excluded-summary', `未計入淨資產（${excludedItems.length} 筆）`);
      details.appendChild(summary);
      const list = makeEl('div', 'nws-group-items');
      const sortedEx = excludedItems
        .slice()
        .sort((a, b) => Math.abs(b.twdValue) - Math.abs(a.twdValue) || a.name.localeCompare(b.name));
      for (const it of sortedEx) list.appendChild(renderItemRow(it, masked));
      details.appendChild(list);
      root.appendChild(details);
    }
  }

  // 7. Note
  const noteText = String(h.note || '').trim();
  if (noteText) {
    const noteSec = makeEl('div', 'nws-section');
    noteSec.appendChild(makeEl('div', 'nws-section-title', '備註'));
    noteSec.appendChild(makeEl('div', 'nws-note', noteText));
    root.appendChild(noteSec);
  }

  body.appendChild(root);
}
