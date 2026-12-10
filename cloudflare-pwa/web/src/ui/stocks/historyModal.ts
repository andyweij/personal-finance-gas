import { computeStockPositionSummary } from '../../../../shared/calculations';
import type { AssetItem, StockTransaction } from '../../../../shared/types';
import { fmtNum, openModal, showToast, TRASH_SVG } from '../helpers';
import type { UiContext } from '../state';
import { openStockBaselineModal } from './baselineModal';
import { fmtCurrencyAmount, fmtPrice, fmtShares } from './format';

// Pkg K2（SDD_stocks_tab_split.md §4）：自 stocksTab.ts 原樣搬移

/* ==================== Modal 4: 交易明細與期初設定入口 ==================== */

export function txTypeMeta(txType: StockTransaction['txType']): { label: string; cls: string } {
  if (txType === 'buy') return { label: '買入加碼', cls: 'badge' };
  if (txType === 'sell') return { label: '賣出減碼', cls: 'badge red' };
  if (txType === 'cash_dividend') return { label: '現金配息', cls: 'badge green' };
  return { label: '股票配股', cls: 'badge green' };
}

export function openStockHistoryModal(ctx: UiContext, asset: AssetItem): void {
  const snap = ctx.engine.getSnapshot();
  const freshAsset = snap.assetItems.find((a) => a.id === asset.id && !a.deletedAt) || asset;
  const pos = computeStockPositionSummary(freshAsset, snap.stockTransactions || [], snap.settings);
  const curr = freshAsset.currency || 'TWD';
  const masked = ctx.state.masked;

  const body = openModal(`${freshAsset.itemName} · 異動明細與成本`);

  // Baseline summary & edit button
  const baseCard = document.createElement('div');
  baseCard.className = 'stock-baseline-bar';
  const baseInfo = document.createElement('div');
  baseInfo.className = 'tnum';
  const baseTitle = document.createElement('div');
  baseTitle.style.cssText = 'font-size:13px;font-weight:700;color:var(--text)';
  baseTitle.textContent = `期初基準：${fmtShares(pos.baselineShares)} 股`;
  const baseSub = document.createElement('div');
  baseSub.className = 'muted';
  baseSub.textContent = pos.hasCostBasis
    ? `期初總成本 ${fmtCurrencyAmount(pos.baselineCostBasis, curr, masked)}（目前總計 ${fmtShares(pos.currentShares)} 股）`
    : '尚未設定期初成本';
  baseInfo.appendChild(baseTitle);
  baseInfo.appendChild(baseSub);

  const editBaseBtn = document.createElement('button');
  editBaseBtn.type = 'button';
  editBaseBtn.className = 'btn btn-outline btn-sm';
  editBaseBtn.textContent = '編輯期初/設定';
  editBaseBtn.addEventListener('click', () => openStockBaselineModal(ctx, freshAsset));

  baseCard.appendChild(baseInfo);
  baseCard.appendChild(editBaseBtn);
  body.appendChild(baseCard);

  // Transaction list
  const txs = (snap.stockTransactions || [])
    .filter((t) => !t.deletedAt && t.assetId === freshAsset.id)
    .slice()
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));

  const listWrap = document.createElement('div');
  listWrap.className = 'savings-adj-list';
  listWrap.style.marginTop = '12px';
  listWrap.style.borderTop = 'none';
  listWrap.style.paddingTop = '0';

  const head = document.createElement('div');
  head.style.cssText = 'font-size:12px;font-weight:700;color:var(--text-secondary);margin-bottom:4px';
  head.textContent = `歷史買賣與配息/配股紀錄（共 ${txs.length} 筆）`;
  listWrap.appendChild(head);

  if (!txs.length) {
    const empty = document.createElement('div');
    empty.className = 'muted';
    empty.style.padding = '12px 2px';
    empty.textContent = '尚無買賣或配息/配股異動紀錄';
    listWrap.appendChild(empty);
  } else {
    for (const tx of txs) {
      const row = document.createElement('div');
      row.className = 'savings-adj-item';

      const info = document.createElement('div');
      info.style.minWidth = '0';

      const title = document.createElement('div');
      title.style.cssText = 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-weight:600';
      const meta = txTypeMeta(tx.txType);
      const badge = document.createElement('span');
      badge.className = meta.cls;
      badge.style.marginRight = '0';
      badge.textContent = meta.label;
      title.appendChild(badge);

      const descText =
        tx.txType === 'buy'
          ? `+${fmtShares(tx.shares)} 股 (@ ${fmtPrice(tx.shares > 0 ? tx.totalAmount / tx.shares : 0, masked, curr)})`
          : tx.txType === 'sell'
            ? `-${fmtShares(tx.shares)} 股 (@ ${fmtPrice(tx.shares > 0 ? tx.totalAmount / tx.shares : 0, masked, curr)})`
            : tx.txType === 'stock_dividend'
              ? `+${fmtShares(tx.shares)} 股（稀釋均價）`
              : '現金股利（扣未回本成本）';
      title.appendChild(document.createTextNode(descText));

      const sub = document.createElement('div');
      sub.className = 'muted tnum';
      const subParts = [tx.date];
      if (tx.fee > 0) subParts.push(`費用 ${fmtNum(tx.fee)}`);
      if (tx.linkedCashflowId) subParts.push('已連動流水帳');
      if (tx.note) subParts.push(tx.note);
      sub.textContent = subParts.join(' · ');

      info.appendChild(title);
      info.appendChild(sub);

      const right = document.createElement('div');
      right.style.cssText = 'display:flex;align-items:center;gap:8px;flex-shrink:0';
      const amt = document.createElement('span');
      amt.className = 'tnum';
      amt.style.fontWeight = '700';
      if (tx.txType === 'stock_dividend') {
        amt.style.color = 'var(--stock-pos)';
        amt.textContent = `+${fmtShares(tx.shares)}股`;
      } else {
        amt.style.color =
          tx.txType === 'cash_dividend' || tx.txType === 'sell' ? 'var(--stock-pos)' : 'var(--text)';
        amt.textContent =
          (tx.txType === 'cash_dividend' || tx.txType === 'sell' ? '+' : '') +
          fmtCurrencyAmount(tx.totalAmount, curr, masked);
      }

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'icon-btn sm';
      delBtn.style.color = 'var(--text-muted)';
      delBtn.title = '刪除此筆異動';
      delBtn.innerHTML = TRASH_SVG;
      delBtn.addEventListener('click', async () => {
        if (!confirm(`確定刪除 ${tx.date} 的「${meta.label}」紀錄？系統將立即重算股數與成本。`)) {
          return;
        }
        let deleteCf = false;
        if (tx.linkedCashflowId) {
          deleteCf = confirm('此筆紀錄曾同步寫入流水帳，是否一併刪除對應的流水帳紀錄？');
        }
        await ctx.engine.deleteStockTransaction(tx.id, deleteCf);
        showToast('已刪除異動並即時重算持股成本', 'success');
        ctx.scheduleSync();
        openStockHistoryModal(ctx, freshAsset);
      });

      right.appendChild(amt);
      right.appendChild(delBtn);
      row.appendChild(info);
      row.appendChild(right);
      listWrap.appendChild(row);
    }
  }

  body.appendChild(listWrap);
}
