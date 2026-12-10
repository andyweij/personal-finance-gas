import { CASHFLOW_TYPES, STOCK_TX_TYPES } from '../../../../shared/constants';
import { computeStockPositionSummary } from '../../../../shared/calculations';
import type { AssetItem } from '../../../../shared/types';
import { computeTradeAmounts, isUnitPriceSuspicious, simulateTrade } from '../../../../shared/stockForms';
import { bindSubmit, closeModal, el, fmtMoney, makeInputField, openModal, showToast } from '../helpers';
import { attachFxConverterById } from '../fxConvert';
import type { UiContext } from '../state';
import { fmtCurrencyAmount, fmtPrice, fmtShares, fmtSignedCurrency, todayYmdLocal } from './format';
import { buildSavingsLinkSection } from './savingsLink';

// Pkg K2（SDD_stocks_tab_split.md §4）：自 stocksTab.ts 原樣搬移

/* ==================== Modal 2: 加碼買入 / 賣出減碼 ==================== */

export function openStockTradeModal(
  ctx: UiContext,
  asset: AssetItem,
  mode: 'buy' | 'sell'
): void {
  const snap = ctx.engine.getSnapshot();
  const freshAsset = snap.assetItems.find((a) => a.id === asset.id && !a.deletedAt) || asset;
  const pos = computeStockPositionSummary(freshAsset, snap.stockTransactions || [], snap.settings);
  const curr = freshAsset.currency || 'TWD';
  const isBuy = mode === 'buy';

  const body = openModal(`${isBuy ? '加碼買入' : '賣出減碼'} · ${freshAsset.itemName}`);

  // Current position banner
  const banner = document.createElement('div');
  banner.className = 'stock-live-preview tnum';
  banner.style.marginBottom = '12px';
  banner.textContent = `目前持有 ${fmtShares(pos.currentShares)} 股 ｜ 現價 ${fmtPrice(pos.marketPrice, ctx.state.masked, curr)} ｜ ${
    pos.hasCostBasis ? `原均價 ${fmtPrice(pos.avgCostPerShare, ctx.state.masked, curr)}` : '尚未設定期初成本'
  }`;
  body.appendChild(banner);

  const form = document.createElement('form');

  const r1 = document.createElement('div');
  r1.className = 'row-2';
  r1.appendChild(makeInputField('交易日期', 'trDate', 'date', todayYmdLocal(), '', true));
  r1.appendChild(
    makeInputField(isBuy ? '買入股數（1張=1000）' : '賣出股數', 'trShares', 'number', '', '1000', true)
  );
  form.appendChild(r1);

  if (!isBuy && pos.currentShares > 0) {
    const quickRow = document.createElement('div');
    quickRow.className = 'quick-row';
    quickRow.style.marginBottom = '10px';
    for (const ratio of [
      { label: '賣一半', val: Math.floor(pos.currentShares / 2) },
      { label: '全部出清', val: pos.currentShares },
    ]) {
      if (ratio.val <= 0) continue;
      const qb = document.createElement('button');
      qb.type = 'button';
      qb.className = 'chip-btn sm tnum';
      qb.textContent = `${ratio.label} (${fmtShares(ratio.val)}股)`;
      qb.addEventListener('click', () => {
        const inp = el<HTMLInputElement>('trShares');
        inp.value = String(ratio.val);
        inp.dispatchEvent(new Event('input'));
      });
      quickRow.appendChild(qb);
    }
    form.appendChild(quickRow);
  }

  let inputMode: 'unit' | 'total' = ctx.state.stockPriceViewMode;
  const modeSeg = document.createElement('div');
  modeSeg.className = 'seg-bar';
  modeSeg.style.marginBottom = '10px';
  const unitBtn = document.createElement('button');
  unitBtn.type = 'button';
  unitBtn.className = 'seg-btn' + (inputMode === 'unit' ? ' active' : '');
  unitBtn.textContent = isBuy ? '輸入每股成交價（如 39）' : '輸入每股賣出價';
  const totalBtn = document.createElement('button');
  totalBtn.type = 'button';
  totalBtn.className = 'seg-btn' + (inputMode === 'total' ? ' active' : '');
  totalBtn.textContent = isBuy ? '輸入交割總額（如 39000）' : '輸入實拿總金額';
  modeSeg.appendChild(unitBtn);
  modeSeg.appendChild(totalBtn);
  form.appendChild(modeSeg);

  const r2 = document.createElement('div');
  r2.className = 'row-2';
  const amtField = makeInputField(
    inputMode === 'unit' ? (isBuy ? '每股成交價' : '每股賣出價') : isBuy ? '總投入金額' : '實拿總金額',
    'trAmount',
    'number',
    '',
    inputMode === 'unit' ? String(pos.marketPrice || 39) : '39000',
    true
  );
  const feeField = makeInputField(
    isBuy ? '手續費（選填）' : '手續費＋證交稅（選填）',
    'trFee',
    'number',
    '0',
    '0',
    false
  );
  r2.appendChild(amtField);
  r2.appendChild(feeField);
  form.appendChild(r2);

  const simBox = document.createElement('div');
  simBox.className = 'stock-live-preview tnum';
  simBox.style.display = 'none';
  form.appendChild(simBox);

  const warnBox = document.createElement('div');
  warnBox.className = 'stock-warn-box';
  warnBox.style.display = 'none';
  form.appendChild(warnBox);

  form.appendChild(makeInputField('備註（選填）', 'trNote', 'text', '', isBuy ? '例如：定期定額、逢低加碼' : '例如：部分獲利了結'));
  for (const id of ['trAmount', 'trFee']) {
    attachFxConverterById(id, { ctx, root: form, targetCurrency: () => curr, noteId: 'trNote', noteMaxLength: 200 });
  }

  form.appendChild(
    buildSavingsLinkSection(
      ctx,
      'trSyncCf',
      'trLinkedAcc',
      isBuy ? '同步寫入流水帳（投資流出）並扣減活存' : '同步寫入流水帳（其他收入）並加計活存',
      isBuy ? '僅限「額外臨時加碼」勾選；定期定額已由固定收支扣款請勿重複勾選' : '賣出款項若要直接入帳活存可勾選',
      false
    )
  );

  if (isBuy) {
    const dupHint = document.createElement('div');
    dupHint.className = 'stock-live-preview tnum';
    dupHint.style.cssText = 'display:none;margin-top:8px;font-size:12px;line-height:1.55';
    form.appendChild(dupHint);

    const dateInp = form.querySelector<HTMLInputElement>('#trDate')!;
    const syncCb = form.querySelector<HTMLInputElement>('#trSyncCf')!;

    const refreshDupHint = () => {
      const ym = String(dateInp.value || todayYmdLocal()).slice(0, 7);
      const monthInvLogs = snap.cashflowLogs.filter(
        (l) => !l.deletedAt && l.yearMonth === ym && l.type === CASHFLOW_TYPES.INVESTMENT
      );
      const monthInvTotal = monthInvLogs.reduce((s, l) => s + l.twdAmount, 0);
      const hasAutoRecurringInv = monthInvLogs.some((l) => l.source === '自動入帳');
      const activeRecInvCount = snap.recurringItems.filter(
        (r) => !r.deletedAt && r.status === '啟用' && r.type === CASHFLOW_TYPES.INVESTMENT
      ).length;

      if (monthInvTotal <= 0 && activeRecInvCount === 0) {
        dupHint.style.display = 'none';
        return;
      }

      dupHint.style.display = 'block';
      const checked = syncCb.checked;
      dupHint.className = checked ? 'stock-warn-box tnum' : 'stock-live-preview tnum';

      if (monthInvTotal > 0) {
        const tag = hasAutoRecurringInv ? '（含每月固定排程入帳）' : '';
        dupHint.textContent = checked
          ? `⚠️ ${ym} 流水帳已有投資流出 ${fmtMoney(monthInvTotal, ctx.state.masked)}${tag}！若本次為定期定額請「取消勾選」以免重複扣款；若為額外加碼則可保留勾選。`
          : `💡 ${ym} 流水帳已有投資流出 ${fmtMoney(monthInvTotal, ctx.state.masked)}${tag}。定期定額請維持不勾選（只更新股數與均價，不重複扣款）。`;
      } else {
        dupHint.textContent = checked
          ? `⚠️ 你已有 ${activeRecInvCount} 筆啟用中的固定投資排程，若本次屬於定期定額請取消勾選以免重複計算。`
          : `💡 你已有 ${activeRecInvCount} 筆啟用中的固定投資排程；定期定額維持不勾選即可避免重複扣款。`;
      }
    };

    dateInp.addEventListener('change', refreshDupHint);
    syncCb.addEventListener('change', refreshDupHint);
    refreshDupHint();
  }

  const sharesInp = form.querySelector<HTMLInputElement>('#trShares')!;
  const amtInp = form.querySelector<HTMLInputElement>('#trAmount')!;
  const feeInp = form.querySelector<HTMLInputElement>('#trFee')!;
  const amtLbl = amtField.querySelector<HTMLLabelElement>('label')!;

  const computeTrade = () => {
    const shares = parseFloat(sharesInp.value) || 0;
    const rawAmt = parseFloat(amtInp.value) || 0;
    const fee = Math.max(0, parseFloat(feeInp.value) || 0);
    const { totalAmount, impliedUnitPrice } = computeTradeAmounts({ isBuy, shares, rawAmount: rawAmt, fee, inputMode });
    return { shares, fee, totalAmount, impliedUnitPrice };
  };

  const refreshSim = () => {
    const { shares, totalAmount, impliedUnitPrice } = computeTrade();
    if (!(shares > 0) || !(totalAmount > 0)) {
      simBox.style.display = 'none';
      warnBox.style.display = 'none';
      return;
    }

    simBox.style.display = 'block';
    const sim = simulateTrade(pos, { isBuy, shares, totalAmount });
    if (isBuy) {
      simBox.textContent =
        `總投入 ${fmtCurrencyAmount(totalAmount, curr, false)}（≈ ${fmtPrice(impliedUnitPrice, false, curr)}/股）` +
        (sim.nextAvgCost !== null
          ? ` → 買後持有 ${fmtShares(sim.nextShares)} 股 · 新均價 ${fmtPrice(sim.nextAvgCost, false, curr)}/股`
          : ` → 買後持有 ${fmtShares(sim.nextShares)} 股`);
    } else {
      simBox.textContent =
        `實拿 ${fmtCurrencyAmount(totalAmount, curr, false)} → 剩餘 ${fmtShares(sim.nextShares)} 股` +
        (sim.realizedPnl !== null
          ? ` ｜ 預估本次已實現損益 ${fmtSignedCurrency(sim.realizedPnl, curr, false)}（剩餘均價維持 ${fmtPrice(pos.avgCostPerShare, false, curr)}）`
          : '');
    }

    const warnings: string[] = [];
    if (sim.oversell) {
      warnings.push(`賣出股數 (${fmtShares(shares)}) 超過目前持有股數 (${fmtShares(pos.currentShares)})！`);
    }
    if (isUnitPriceSuspicious(impliedUnitPrice, pos.marketPrice)) {
      warnings.push(
        `反推每股成交價 ${fmtPrice(impliedUnitPrice, false, curr)} 與現價 ${fmtPrice(pos.marketPrice, false, curr)} 落差極大，請確認輸入單位！`
      );
    }
    if (warnings.length) {
      warnBox.style.display = 'block';
      warnBox.textContent = '⚠️ ' + warnings.join(' ');
    } else {
      warnBox.style.display = 'none';
    }
  };

  const switchMode = (next: 'unit' | 'total') => {
    if (next === inputMode) return;
    const prev = computeTrade();
    inputMode = next;
    unitBtn.classList.toggle('active', inputMode === 'unit');
    totalBtn.classList.toggle('active', inputMode === 'total');
    amtLbl.textContent =
      inputMode === 'unit' ? (isBuy ? '每股成交價' : '每股賣出價') : isBuy ? '總投入金額' : '實拿總金額';
    amtInp.placeholder = inputMode === 'unit' ? String(pos.marketPrice || 39) : '39000';
    if (prev.shares > 0 && prev.totalAmount > 0) {
      amtInp.value =
        inputMode === 'unit'
          ? String(Math.round((prev.totalAmount / prev.shares) * 10000) / 10000)
          : String(prev.totalAmount);
    }
    refreshSim();
  };

  unitBtn.addEventListener('click', () => switchMode('unit'));
  totalBtn.addEventListener('click', () => switchMode('total'));
  sharesInp.addEventListener('input', refreshSim);
  amtInp.addEventListener('input', refreshSim);
  feeInp.addEventListener('input', refreshSim);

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
  submit.textContent = isBuy ? '確認加碼並累算成本' : '確認賣出並計入損益';
  btns.appendChild(cancel);
  btns.appendChild(submit);
  form.appendChild(btns);

  bindSubmit(form, async (e) => {
    e.preventDefault();
    const { shares, fee, totalAmount, impliedUnitPrice } = computeTrade();
    if (!isBuy && shares > pos.currentShares) {
      showToast(`賣出股數不可超過目前持有 ${fmtShares(pos.currentShares)} 股`, 'error');
      return;
    }
    if (isUnitPriceSuspicious(impliedUnitPrice, pos.marketPrice)) {
      if (
        !confirm(
          `反推每股成交價為 ${impliedUnitPrice.toFixed(2)}，與現價 ${pos.marketPrice.toFixed(2)} 相差超過 5 倍，確定仍要送出？`
        )
      ) {
        return;
      }
    }
    try {
      const syncToCashflow = el<HTMLInputElement>('trSyncCf').checked;
      const linkedAccountId = el<HTMLSelectElement>('trLinkedAcc').value || null;
      await ctx.engine.addStockTransaction({
        assetId: freshAsset.id,
        date: el<HTMLInputElement>('trDate').value,
        txType: isBuy ? STOCK_TX_TYPES.BUY : STOCK_TX_TYPES.SELL,
        shares,
        totalAmount,
        fee,
        note: el<HTMLInputElement>('trNote').value.trim(),
        syncToCashflow,
        linkedAccountId,
      });
      closeModal();
      showToast(
        `${isBuy ? '已加碼累算' : '已記錄賣出'} ${freshAsset.itemName} (${fmtShares(shares)} 股)${syncToCashflow ? ' ＋ 已同步流水帳' : ''}`,
        'success'
      );
      ctx.scheduleSync();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '儲存失敗', 'error');
    }
  });

  body.appendChild(form);
}
