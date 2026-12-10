import { STOCK_TX_TYPES } from '../../../../shared/constants';
import { computeStockPositionSummary } from '../../../../shared/calculations';
import type { AssetItem } from '../../../../shared/types';
import { computeDividendInput } from '../../../../shared/stockForms';
import { bindSubmit, closeModal, el, fmtPct, makeInputField, openModal, showToast } from '../helpers';
import { attachFxConverterById } from '../fxConvert';
import type { UiContext } from '../state';
import { fmtCurrencyAmount, fmtPrice, fmtShares, todayYmdLocal } from './format';
import { buildSavingsLinkSection } from './savingsLink';

// Pkg K2（SDD_stocks_tab_split.md §4）：自 stocksTab.ts 原樣搬移

/* ==================== Modal 3: 登錄配息 / 配股 ==================== */

export function openStockDividendModal(ctx: UiContext, asset: AssetItem): void {
  const snap = ctx.engine.getSnapshot();
  const freshAsset = snap.assetItems.find((a) => a.id === asset.id && !a.deletedAt) || asset;
  const pos = computeStockPositionSummary(freshAsset, snap.stockTransactions || [], snap.settings);
  const curr = freshAsset.currency || 'TWD';

  const body = openModal(`登錄配息 / 配股 · ${freshAsset.itemName}`);

  let divKind: 'cash' | 'stock' = 'cash';
  const kindSeg = document.createElement('div');
  kindSeg.className = 'seg-bar';
  kindSeg.style.marginBottom = '12px';
  const cashKindBtn = document.createElement('button');
  cashKindBtn.type = 'button';
  cashKindBtn.className = 'seg-btn active';
  cashKindBtn.textContent = '💰 現金配息（扣成本）';
  const stockKindBtn = document.createElement('button');
  stockKindBtn.type = 'button';
  stockKindBtn.className = 'seg-btn';
  stockKindBtn.textContent = '📈 股票配股（增股數）';
  kindSeg.appendChild(cashKindBtn);
  kindSeg.appendChild(stockKindBtn);
  body.appendChild(kindSeg);

  const form = document.createElement('form');
  form.appendChild(makeInputField('入帳 / 除權息日期', 'dvDate', 'date', todayYmdLocal(), '', true));

  // Cash dividend section
  const cashSection = document.createElement('div');
  let cashInputMode: 'total' | 'per_share' = 'total';
  const cashModeSeg = document.createElement('div');
  cashModeSeg.className = 'seg-bar';
  cashModeSeg.style.marginBottom = '10px';
  const cashTotalBtn = document.createElement('button');
  cashTotalBtn.type = 'button';
  cashTotalBtn.className = 'seg-btn active';
  cashTotalBtn.textContent = '實領總配息（如 400）';
  const cashPerShareBtn = document.createElement('button');
  cashPerShareBtn.type = 'button';
  cashPerShareBtn.className = 'seg-btn';
  cashPerShareBtn.textContent = '每股配息（如 0.4）';
  cashModeSeg.appendChild(cashTotalBtn);
  cashModeSeg.appendChild(cashPerShareBtn);
  cashSection.appendChild(cashModeSeg);

  const cr = document.createElement('div');
  cr.className = 'row-2';
  const cashValField = makeInputField('現金配息總額', 'dvCashVal', 'number', '', '400', false);
  const cashFeeField = makeInputField('匯費 / 二代健保（選填）', 'dvCashFee', 'number', '0', '10', false);
  cr.appendChild(cashValField);
  cr.appendChild(cashFeeField);
  cashSection.appendChild(cr);

  const cashLinkBox = buildSavingsLinkSection(
    ctx,
    'dvSyncCf',
    'dvLinkedAcc',
    '同步寫入流水帳（股息/配息）並加計活存',
    '勾選後將自動記為「其他收入 → 股息/配息」',
    false
  );
  cashSection.appendChild(cashLinkBox);
  form.appendChild(cashSection);

  // Stock dividend section
  const stockSection = document.createElement('div');
  stockSection.style.display = 'none';
  let stockInputMode: 'shares' | 'yuan' = 'shares';
  const stockModeSeg = document.createElement('div');
  stockModeSeg.className = 'seg-bar';
  stockModeSeg.style.marginBottom = '10px';
  const stSharesBtn = document.createElement('button');
  stSharesBtn.type = 'button';
  stSharesBtn.className = 'seg-btn active';
  stSharesBtn.textContent = '實領配股股數（如 100 股）';
  const stYuanBtn = document.createElement('button');
  stYuanBtn.type = 'button';
  stYuanBtn.className = 'seg-btn';
  stYuanBtn.textContent = '每股配股元數（如 1.0 元）';
  stockModeSeg.appendChild(stSharesBtn);
  stockModeSeg.appendChild(stYuanBtn);
  stockSection.appendChild(stockModeSeg);

  const stockValField = makeInputField('配得股數（股）', 'dvStockVal', 'number', '', '100', false);
  stockSection.appendChild(stockValField);
  form.appendChild(stockSection);

  const previewBox = document.createElement('div');
  previewBox.className = 'stock-live-preview tnum';
  previewBox.style.marginBottom = '12px';
  form.appendChild(previewBox);

  form.appendChild(makeInputField('備註（選填）', 'dvNote', 'text', '', '例如：2026 Q2 配息'));
  for (const id of ['dvCashVal', 'dvCashFee']) {
    attachFxConverterById(id, { ctx, root: form, targetCurrency: () => curr, noteId: 'dvNote', noteMaxLength: 200 });
  }

  const cashValInp = cashValField.querySelector<HTMLInputElement>('input')!;
  const cashValLbl = cashValField.querySelector<HTMLLabelElement>('label')!;
  const cashFeeInp = cashFeeField.querySelector<HTMLInputElement>('input')!;
  const stockValInp = stockValField.querySelector<HTMLInputElement>('input')!;
  const stockValLbl = stockValField.querySelector<HTMLLabelElement>('label')!;

  const computeDividend = () => {
    if (divKind === 'cash') {
      return computeDividendInput({
        kind: 'cash',
        mode: cashInputMode,
        raw: parseFloat(cashValInp.value) || 0,
        fee: Math.max(0, parseFloat(cashFeeInp.value) || 0),
        currentShares: pos.currentShares,
      });
    }
    return computeDividendInput({
      kind: 'stock',
      mode: stockInputMode,
      raw: parseFloat(stockValInp.value) || 0,
      currentShares: pos.currentShares,
    });
  };

  const refreshPreview = () => {
    const { netCash, stockShares } = computeDividend();
    if (divKind === 'cash') {
      if (!(netCash > 0)) {
        previewBox.textContent = pos.hasCostBasis
          ? `目前持有 ${fmtShares(pos.currentShares)} 股 · 未回本成本 ${fmtCurrencyAmount(pos.unrecoveredCost, curr, false)}（已回本 ${fmtPct(pos.costRecoveryPct, 1)}）`
          : `目前持有 ${fmtShares(pos.currentShares)} 股 · 累計配息 ${fmtCurrencyAmount(pos.cumulativeCashDividends, curr, false)}`;
        return;
      }
      if (!pos.hasCostBasis) {
        previewBox.textContent = `本次實領配息 ${fmtCurrencyAmount(netCash, curr, false)} → 累計配息 ${fmtCurrencyAmount(pos.cumulativeCashDividends + netCash, curr, false)}`;
        return;
      }
      const nextCumDiv = pos.cumulativeCashDividends + netCash;
      const nextUnrecovered = Math.max(0, pos.costBasis - nextCumDiv);
      const nextExcess = Math.max(0, nextCumDiv - pos.costBasis);
      const nextPct =
        pos.costBasis > 0 ? Math.min(100, (nextCumDiv / pos.costBasis) * 100) : 100;
      previewBox.textContent =
        nextUnrecovered === 0
          ? `實領 ${fmtCurrencyAmount(netCash, curr, false)} → 🎉 成本已完全歸零（100%）` +
            (nextExcess > 0 ? ` · 超額回收 +${fmtCurrencyAmount(nextExcess, curr, false)}` : '')
          : `實領 ${fmtCurrencyAmount(netCash, curr, false)} → 未回本成本 ${fmtCurrencyAmount(pos.unrecoveredCost, curr, false)} → ${fmtCurrencyAmount(nextUnrecovered, curr, false)}（回本 ${fmtPct(nextPct, 1)}）`;
    } else {
      if (!(stockShares > 0)) {
        previewBox.textContent = `股票配股會增加持有股數、總投入成本不變，自動稀釋每股平均成本（目前 ${fmtShares(pos.currentShares)} 股）`;
        return;
      }
      const nextShares = pos.currentShares + stockShares;
      const nextAvg = pos.hasCostBasis && nextShares > 0 ? pos.costBasis / nextShares : 0;
      previewBox.textContent =
        `配得 +${fmtShares(stockShares)} 股 → 總股數 ${fmtShares(pos.currentShares)} → ${fmtShares(nextShares)} 股` +
        (pos.hasCostBasis
          ? ` ｜ 原始均價 ${fmtPrice(pos.avgCostPerShare, false, curr)} → ${fmtPrice(nextAvg, false, curr)}/股（總成本維持不變）`
          : '');
    }
  };

  const switchKind = (next: 'cash' | 'stock') => {
    divKind = next;
    cashKindBtn.classList.toggle('active', divKind === 'cash');
    stockKindBtn.classList.toggle('active', divKind === 'stock');
    cashSection.style.display = divKind === 'cash' ? 'block' : 'none';
    stockSection.style.display = divKind === 'stock' ? 'block' : 'none';
    refreshPreview();
  };

  cashKindBtn.addEventListener('click', () => switchKind('cash'));
  stockKindBtn.addEventListener('click', () => switchKind('stock'));

  cashTotalBtn.addEventListener('click', () => {
    cashInputMode = 'total';
    cashTotalBtn.classList.add('active');
    cashPerShareBtn.classList.remove('active');
    cashValLbl.textContent = '現金配息總額';
    cashValInp.placeholder = '400';
    refreshPreview();
  });
  cashPerShareBtn.addEventListener('click', () => {
    cashInputMode = 'per_share';
    cashPerShareBtn.classList.add('active');
    cashTotalBtn.classList.remove('active');
    cashValLbl.textContent = `每股配息（× ${fmtShares(pos.currentShares)} 股）`;
    cashValInp.placeholder = '0.4';
    refreshPreview();
  });

  stSharesBtn.addEventListener('click', () => {
    stockInputMode = 'shares';
    stSharesBtn.classList.add('active');
    stYuanBtn.classList.remove('active');
    stockValLbl.textContent = '配得股數（股）';
    stockValInp.placeholder = '100';
    refreshPreview();
  });
  stYuanBtn.addEventListener('click', () => {
    stockInputMode = 'yuan';
    stYuanBtn.classList.add('active');
    stSharesBtn.classList.remove('active');
    stockValLbl.textContent = `每股配股元數（每張配 元×100 股）`;
    stockValInp.placeholder = '1.0';
    refreshPreview();
  });

  cashValInp.addEventListener('input', refreshPreview);
  cashFeeInp.addEventListener('input', refreshPreview);
  stockValInp.addEventListener('input', refreshPreview);
  refreshPreview();

  const btns = document.createElement('div');
  btns.style.cssText = 'display:grid;grid-template-columns:1fr 2fr;gap:8px;margin-top:14px';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'btn btn-outline';
  cancel.textContent = '取消';
  cancel.addEventListener('click', closeModal);
  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.className = 'btn btn-primary';
  submit.textContent = '確認寫入配息/配股';
  btns.appendChild(cancel);
  btns.appendChild(submit);
  form.appendChild(btns);

  bindSubmit(form, async (e) => {
    e.preventDefault();
    const { netCash, fee, stockShares } = computeDividend();
    try {
      if (divKind === 'cash') {
        if (!(netCash > 0)) {
          showToast('請輸入大於 0 的現金配息金額', 'error');
          return;
        }
        const syncToCashflow = el<HTMLInputElement>('dvSyncCf').checked;
        const linkedAccountId = el<HTMLSelectElement>('dvLinkedAcc').value || null;
        await ctx.engine.addStockTransaction({
          assetId: freshAsset.id,
          date: el<HTMLInputElement>('dvDate').value,
          txType: STOCK_TX_TYPES.CASH_DIVIDEND,
          shares: 0,
          totalAmount: netCash,
          fee,
          note: el<HTMLInputElement>('dvNote').value.trim(),
          syncToCashflow,
          linkedAccountId,
        });
        closeModal();
        showToast(
          `已登錄現金配息 ${fmtCurrencyAmount(netCash, curr, ctx.state.masked)}${syncToCashflow ? ' ＋ 已同步流水帳' : ''}`,
          'success'
        );
      } else {
        if (!(stockShares > 0)) {
          showToast('請輸入大於 0 的配股股數', 'error');
          return;
        }
        await ctx.engine.addStockTransaction({
          assetId: freshAsset.id,
          date: el<HTMLInputElement>('dvDate').value,
          txType: STOCK_TX_TYPES.STOCK_DIVIDEND,
          shares: stockShares,
          totalAmount: 0,
          fee: 0,
          note: el<HTMLInputElement>('dvNote').value.trim(),
        });
        closeModal();
        showToast(`已登錄股票配股 +${fmtShares(stockShares)} 股，並自動重算均價`, 'success');
      }
      ctx.scheduleSync();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '儲存失敗', 'error');
    }
  });

  body.appendChild(form);
}
