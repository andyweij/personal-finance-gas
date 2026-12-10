import { DEFAULT_STOCK_CATEGORIES, STOCK_TX_TYPES } from '../../../../shared/constants';
import { computeStockPositionSummary } from '../../../../shared/calculations';
import type { AssetItem } from '../../../../shared/types';
import { computeBaselineCost, isUnitPriceSuspicious } from '../../../../shared/stockForms';
import { normalizeStockCategory, resolveStockModalPriceFields } from '../../../../shared/validation';
import {
  bindSubmit,
  closeModal,
  el,
  makeInputField,
  makeSelectField,
  openModal,
  showToast,
} from '../helpers';
import type { UiContext } from '../state';
import { fmtCurrencyAmount, fmtPrice, fmtShares, fmtSignedCurrency } from './format';
import { getAllStockCategories } from './ordering';
import { needsImmediateQuote, refreshQuoteForAsset } from './quotes';

// Pkg K2（SDD_stocks_tab_split.md §4）：自 stocksTab.ts 原樣搬移

/* ==================== Modal 1: 新增持股 / 編輯期初成本 ==================== */

export function openStockBaselineModal(
  ctx: UiContext,
  existing: AssetItem | null,
  opts?: { convertFromWatchlist?: boolean }
): void {
  const isConverting = Boolean(opts?.convertFromWatchlist && existing);
  const snap = ctx.engine.getSnapshot();
  const pos = existing
    ? computeStockPositionSummary(existing, snap.stockTransactions || [], snap.settings)
    : null;

  const modalTitle = isConverting
    ? `轉為正式持股 · ${existing?.itemName}`
    : existing
      ? `期初成本與設定 · ${existing.itemName}`
      : '新增股票持股';
  const body = openModal(modalTitle);
  const form = document.createElement('form');

  if (isConverting) {
    const info = document.createElement('div');
    info.className = 'stock-live-preview';
    info.style.marginBottom = '12px';
    info.textContent = '填入持有股數與平均成本後，將直接從觀察清單轉為正式持股（保留最新報價與昨收價）。';
    form.appendChild(info);
  } else if (pos && pos.transactionCount > 0) {
    const info = document.createElement('div');
    info.className = 'stock-live-preview tnum';
    info.style.marginBottom = '12px';
    info.textContent = `目前含 ${pos.transactionCount} 筆交易後推算總股數為 ${fmtShares(pos.currentShares)} 股。下方「期初股數／期初成本」代表歷史起算基準。`;
    form.appendChild(info);
  }

  const r0 = document.createElement('div');
  r0.className = 'row-2';
  r0.appendChild(
    makeInputField('股票名稱', 'stName', 'text', existing?.itemName || '', '例如：0050、台積電、VOO', true)
  );
  r0.appendChild(
    makeInputField(
      '股票代碼（自動更新行情）',
      'stTicker',
      'text',
      existing?.ticker || '',
      existing?.subCategory === '美股/ETF' ? '如 VOO、NVDA、AAPL、BRK.B' : '台股如 0050；美股如 VOO / NVDA'
    )
  );
  form.appendChild(r0);

  const r1 = document.createElement('div');
  r1.className = 'row-2';
  r1.appendChild(
    makeSelectField('市場', 'stSub', ['台股', '美股/ETF'], existing?.subCategory === '美股/ETF' ? '美股/ETF' : '台股')
  );
  r1.appendChild(
    makeSelectField('幣別', 'stCurr', ['TWD', 'USD'], existing?.currency || 'TWD')
  );
  form.appendChild(r1);

  // Stock category selector (個股 / ETF / 特別股 + custom categories)
  let selectedStockCategory = normalizeStockCategory(existing?.stockCategory);
  const catSection = document.createElement('div');
  catSection.className = 'field';
  const catLbl = document.createElement('label');
  catLbl.textContent = '持股分類（選填，用於圓餅圖分類佔比）';
  catSection.appendChild(catLbl);

  const catChipsWrap = document.createElement('div');
  catChipsWrap.className = 'quick-row';
  catChipsWrap.style.marginBottom = '8px';

  const renderCategoryChips = () => {
    catChipsWrap.innerHTML = '';
    const allCats = getAllStockCategories(ctx);
    const options: Array<{ label: string; value: string }> = [
      { label: '未分類', value: '' },
      ...allCats.map((c) => ({ label: c, value: c })),
    ];
    for (const opt of options) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'chip-btn sm' + (selectedStockCategory === opt.value ? ' active' : '');
      chip.textContent = opt.label;
      chip.addEventListener('click', () => {
        selectedStockCategory = opt.value;
        renderCategoryChips();
      });
      catChipsWrap.appendChild(chip);
    }
  };
  renderCategoryChips();
  catSection.appendChild(catChipsWrap);

  const customCatRow = document.createElement('div');
  customCatRow.className = 'stock-cat-inline-add';
  const customCatInp = document.createElement('input');
  customCatInp.type = 'text';
  customCatInp.maxLength = 24;
  customCatInp.placeholder = '自訂新分類（例如：債券ETF、高股息）';
  const customCatAddBtn = document.createElement('button');
  customCatAddBtn.type = 'button';
  customCatAddBtn.className = 'btn btn-tinted btn-sm';
  customCatAddBtn.textContent = '+ 新增';
  customCatAddBtn.addEventListener('click', async () => {
    const cleaned = normalizeStockCategory(customCatInp.value);
    if (!cleaned) return;
    const curCustom = ctx.engine.getSnapshot().settings.customStockCategories || [];
    if (!DEFAULT_STOCK_CATEGORIES.includes(cleaned) && !curCustom.includes(cleaned)) {
      await ctx.engine.saveCustomStockCategories([...curCustom, cleaned]);
      ctx.scheduleSync();
    }
    selectedStockCategory = cleaned;
    customCatInp.value = '';
    renderCategoryChips();
    showToast(`已新增並套用分類：${cleaned}`, 'success');
  });
  customCatRow.appendChild(customCatInp);
  customCatRow.appendChild(customCatAddBtn);
  catSection.appendChild(customCatRow);
  form.appendChild(catSection);

  const r2 = document.createElement('div');
  r2.className = 'row-2';
  r2.appendChild(
    makeInputField(
      pos && pos.transactionCount > 0 ? '期初基準股數' : '目前持有股數',
      'stShares',
      'number',
      isConverting ? '' : (existing?.quantityOrAmount ?? ''),
      '1000',
      true
    )
  );
  r2.appendChild(
    makeInputField(
      '目前市價（每股）',
      'stPrice',
      'number',
      existing && existing.unitPrice > 0 ? existing.unitPrice : '',
      '40',
      true
    )
  );
  form.appendChild(r2);

  form.appendChild(
    makeInputField(
      '昨收價（選填，修改市價未填將自動清空待更新）',
      'stPrevClose',
      'number',
      existing && existing.previousClose != null && existing.previousClose > 0
        ? existing.previousClose
        : '',
      '留空待自動更新',
      false
    )
  );

  // Cost input mode selector (每股平均成本 vs 期初總成本)
  let costMode: 'unit' | 'total' = ctx.state.stockPriceViewMode;
  const modeLabel = document.createElement('label');
  modeLabel.className = 'section-label';
  modeLabel.textContent = '成本價輸入方式（底層自動精確換算）';
  form.appendChild(modeLabel);

  const modeSeg = document.createElement('div');
  modeSeg.className = 'seg-bar';
  modeSeg.style.marginBottom = '10px';
  const unitBtn = document.createElement('button');
  unitBtn.type = 'button';
  unitBtn.className = 'seg-btn' + (costMode === 'unit' ? ' active' : '');
  unitBtn.textContent = '輸入每股均價（如 39）';
  const totalBtn = document.createElement('button');
  totalBtn.type = 'button';
  totalBtn.className = 'seg-btn' + (costMode === 'total' ? ' active' : '');
  totalBtn.textContent = '輸入總投入成本（如 39000）';
  modeSeg.appendChild(unitBtn);
  modeSeg.appendChild(totalBtn);
  form.appendChild(modeSeg);

  const initialUnitCost =
    existing && existing.costBasis != null && existing.quantityOrAmount > 0
      ? Math.round((existing.costBasis / existing.quantityOrAmount) * 10000) / 10000
      : '';
  const initialTotalCost =
    existing && existing.costBasis != null ? existing.costBasis : '';

  const costField = makeInputField(
    costMode === 'unit' ? '期初每股平均成本（選填）' : '期初總投入成本（選填）',
    'stCostVal',
    'number',
    costMode === 'unit' ? initialUnitCost : initialTotalCost,
    costMode === 'unit' ? '例如：39' : '例如：39000',
    false
  );
  form.appendChild(costField);

  const previewBox = document.createElement('div');
  previewBox.className = 'stock-live-preview tnum';
  previewBox.style.display = 'none';
  form.appendChild(previewBox);

  const warnBox = document.createElement('div');
  warnBox.className = 'stock-warn-box';
  warnBox.style.display = 'none';
  form.appendChild(warnBox);

  form.appendChild(makeInputField('備註（選填）', 'stNote', 'text', existing?.note || '', '例如：存股核心部位'));

  const sharesInp = form.querySelector<HTMLInputElement>('#stShares')!;
  const priceInp = form.querySelector<HTMLInputElement>('#stPrice')!;
  const costInp = form.querySelector<HTMLInputElement>('#stCostVal')!;
  const costLbl = costField.querySelector<HTMLLabelElement>('label')!;
  const currSel = form.querySelector('#stCurr') as unknown as HTMLSelectElement;

  const computeImplied = () => {
    const shares = parseFloat(sharesInp.value) || 0;
    const marketPrice = parseFloat(priceInp.value) || 0;
    return { ...computeBaselineCost({ shares, marketPrice, rawCost: costInp.value, costMode }), shares, marketPrice };
  };

  const refreshPreview = () => {
    const { hasCost, totalCost, unitCost, shares, marketPrice } = computeImplied();
    const curr = currSel.value || 'TWD';
    if (!hasCost || totalCost === null) {
      previewBox.style.display = 'none';
      warnBox.style.display = 'none';
      return;
    }
    previewBox.style.display = 'block';
    const marketVal = shares * marketPrice;
    const pnl = marketVal - totalCost;
    const lotCostHint =
      curr === 'TWD' && unitCost > 0 ? ` ｜ 每張約 ${fmtCurrencyAmount(unitCost * 1000, curr, false)}` : '';
    previewBox.textContent =
      `換算：${fmtShares(shares)} 股 × ${fmtPrice(unitCost, false, curr)}/股 = 總成本 ${fmtCurrencyAmount(totalCost, curr, false)}${lotCostHint}` +
      (marketPrice > 0 ? ` ｜ 預估價差 ${fmtSignedCurrency(pnl, curr, false)}` : '');

    if (isUnitPriceSuspicious(unitCost, marketPrice)) {
      warnBox.style.display = 'block';
      warnBox.textContent = `⚠️ 注意：反推每股成本為 ${fmtPrice(unitCost, false, curr)}，與目前市價 ${fmtPrice(marketPrice, false, curr)} 落差極大，請確認是否選錯「每股均價 / 總投入成本」單位！`;
    } else {
      warnBox.style.display = 'none';
    }
  };

  const switchCostMode = (nextMode: 'unit' | 'total') => {
    if (nextMode === costMode) return;
    const prev = computeImplied();
    costMode = nextMode;
    unitBtn.classList.toggle('active', costMode === 'unit');
    totalBtn.classList.toggle('active', costMode === 'total');
    costLbl.textContent = costMode === 'unit' ? '期初每股平均成本（選填）' : '期初總投入成本（選填）';
    costInp.placeholder = costMode === 'unit' ? '例如：39' : '例如：39000';
    if (prev.hasCost && prev.totalCost !== null) {
      costInp.value =
        costMode === 'unit'
          ? prev.shares > 0
            ? String(Math.round((prev.totalCost / prev.shares) * 10000) / 10000)
            : ''
          : String(prev.totalCost);
    }
    refreshPreview();
  };

  const subSel = form.querySelector('#stSub') as unknown as HTMLSelectElement;
  const tickerInp = form.querySelector<HTMLInputElement>('#stTicker')!;
  const syncMarketPlaceholder = () => {
    const isUs = subSel.value === '美股/ETF';
    tickerInp.placeholder = isUs ? '如 VOO、NVDA、AAPL、BRK.B' : '台股如 0050、2330、00679B';
  };
  subSel.addEventListener('change', () => {
    syncMarketPlaceholder();
    if (!existing) {
      currSel.value = subSel.value === '美股/ETF' ? 'USD' : 'TWD';
      refreshPreview();
    }
  });
  tickerInp.addEventListener('input', () => {
    if (existing) return;
    const raw = tickerInp.value.trim().toUpperCase();
    if (!raw) return;
    const looksUs =
      /^(?:US|NASDAQ|NYSE|NYSEARCA|ARCA|AMEX|BATS|CBOE):/.test(raw) ||
      /\.US$/.test(raw) ||
      (/^[A-Z]{1,5}(?:[.\-][A-Z]{1,2})?$/.test(raw) && !raw.startsWith('TPE'));
    const looksTw =
      /^(?:TPE|TWSE|TPEX|OTC|TWO|TW):/.test(raw) ||
      /\.(?:TW|TWO)$/.test(raw) ||
      /^\d{4,6}[A-Z]?$/.test(raw);
    if (looksUs && subSel.value !== '美股/ETF') {
      subSel.value = '美股/ETF';
      currSel.value = 'USD';
      syncMarketPlaceholder();
      refreshPreview();
    } else if (looksTw && subSel.value !== '台股') {
      subSel.value = '台股';
      currSel.value = 'TWD';
      syncMarketPlaceholder();
      refreshPreview();
    }
  });
  syncMarketPlaceholder();

  unitBtn.addEventListener('click', () => switchCostMode('unit'));
  totalBtn.addEventListener('click', () => switchCostMode('total'));
  sharesInp.addEventListener('input', refreshPreview);
  const stPrevInp = form.querySelector<HTMLInputElement>('#stPrevClose')!;
  if (existing && existing.previousClose != null && existing.previousClose > 0) {
    const initialPrevStr = String(existing.previousClose);
    const initialPriceStr = existing.unitPrice > 0 ? String(existing.unitPrice) : '';
    let prevAutoCleared = false;
    priceInp.addEventListener('input', () => {
      if (!prevAutoCleared && priceInp.value.trim() !== initialPriceStr && stPrevInp.value.trim() === initialPrevStr) {
        stPrevInp.value = '';
        prevAutoCleared = true;
      } else if (prevAutoCleared && priceInp.value.trim() === initialPriceStr && stPrevInp.value.trim() === '') {
        // F6 edge: price typed back to its original value → restore the auto-cleared previous close,
        // otherwise submit would send previousClose: null and wipe the server value.
        stPrevInp.value = initialPrevStr;
        prevAutoCleared = false;
      }
    });
  }
  priceInp.addEventListener('input', refreshPreview);
  costInp.addEventListener('input', refreshPreview);
  currSel.addEventListener('change', refreshPreview);
  refreshPreview();

  const btns = document.createElement('div');
  btns.style.cssText = 'display:grid;grid-template-columns:1fr 2fr;gap:8px;margin-top:14px';
  if (existing && !isConverting) {
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'btn btn-danger';
    del.textContent = '刪除持股';
    del.addEventListener('click', async () => {
      const divCount = (ctx.engine.getSnapshot().stockTransactions || []).filter(
        (t) => !t.deletedAt && t.assetId === existing.id && t.txType === STOCK_TX_TYPES.CASH_DIVIDEND
      ).length;
      const msg =
        divCount > 0
          ? `確定刪除持股「${existing.itemName}」？\n\n此持股尚有 ${divCount} 筆現金配息紀錄。若只是出清，建議改為記「賣出」保留 0 股持股，以完整保留跨裝置配息與稅務試算資訊；刪除後本裝置會保留市場分類供稅務試算，但換新裝置或重新登入時，無對應持股的配息將列為「所得來源待確認」（除非在配息備註註明所得來源）。`
          : `確定刪除持股「${existing.itemName}」？`;
      if (!confirm(msg)) return;
      await ctx.engine.deleteAsset(existing.id);
      closeModal();
      showToast(`已刪除持股：${existing.itemName}`, 'success');
      ctx.scheduleSync();
    });
    btns.appendChild(del);
  } else {
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'btn btn-outline';
    cancel.textContent = '取消';
    cancel.addEventListener('click', closeModal);
    btns.appendChild(cancel);
  }

  const saveBtn = document.createElement('button');
  saveBtn.type = 'submit';
  saveBtn.className = 'btn btn-primary';
  saveBtn.textContent = isConverting ? '確認轉為正式持股' : existing ? '儲存持股成本' : '建立持股';
  btns.appendChild(saveBtn);
  form.appendChild(btns);

  bindSubmit(form, async (e) => {
    e.preventDefault();
    const { hasCost, totalCost, unitCost, shares, marketPrice } = computeImplied();
    if (hasCost && isUnitPriceSuspicious(unitCost, marketPrice)) {
      if (
        !confirm(
          `反推每股成本為 ${unitCost.toFixed(2)}，與目前市價 ${marketPrice.toFixed(2)} 相差超過 5 倍，確定仍要儲存？`
        )
      ) {
        return;
      }
    }
    try {
      const ticker = el<HTMLInputElement>('stTicker').value.trim().toUpperCase();
      const rawPrice = priceInp.value.trim();
      const rawPrev = stPrevInp.value.trim();
      const tickerChanged = Boolean(
        existing && (existing.ticker || '').trim().toUpperCase() !== ticker
      );
      const priceFields = resolveStockModalPriceFields({
        existing,
        rawPrice,
        rawPrevClose: rawPrev,
        hasPrevCloseInput: true,
        tickerChanged,
        newTicker: ticker,
        defaultNewPrice: marketPrice,
      });
      const savedHolding = await ctx.engine.saveAsset({
        id: existing?.id,
        itemName: el<HTMLInputElement>('stName').value.trim(),
        majorType: '資產',
        updateMode: ticker ? '自動更新' : existing?.updateMode || '手動快照',
        subCategory: el<HTMLSelectElement>('stSub').value,
        liquidity: existing?.liquidity || '高流動',
        quantityOrAmount: shares,
        currency: currSel.value,
        ticker,
        ...priceFields,
        costBasis: hasCost ? totalCost : null,
        stockCategory: selectedStockCategory,
        isWatchlist: false,
        note: el<HTMLInputElement>('stNote').value.trim(),
      });
      if (isConverting) {
        ctx.state.stocksSubtab = 'holdings';
      }
      closeModal();
      showToast(
        isConverting ? '已從觀察清單轉為正式持股' : existing ? '已更新持股成本設定' : '已建立新持股',
        'success'
      );
      if (needsImmediateQuote(savedHolding)) {
        void refreshQuoteForAsset(ctx, savedHolding.id);
      } else {
        ctx.scheduleSync();
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '儲存失敗', 'error');
    }
  });

  body.appendChild(form);
}
