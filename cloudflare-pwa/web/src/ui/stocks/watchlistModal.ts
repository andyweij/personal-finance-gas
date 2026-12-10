import type { AssetItem } from '../../../../shared/types';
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
import { getAllStockCategories } from './ordering';
import { needsImmediateQuote, refreshQuoteForAsset } from './quotes';

// Pkg K2（SDD_stocks_tab_split.md §4）：自 stocksTab.ts 原樣搬移

/* ==================== Modal 0: 新增 / 編輯觀察清單 ==================== */

export function openWatchlistModal(ctx: UiContext, existing: AssetItem | null): void {
  const body = openModal(existing ? `編輯觀察標的 · ${existing.itemName}` : '新增觀察標的');
  const form = document.createElement('form');

  const hint = document.createElement('div');
  hint.className = 'stock-live-preview';
  hint.textContent = '觀察清單僅追蹤最新報價與今日漲跌，不會計入持股市值、資產配置或個人總淨值；隨時可一鍵轉為正式持股。';
  form.appendChild(hint);

  const r0 = document.createElement('div');
  r0.className = 'row-2';
  r0.appendChild(
    makeInputField('股票名稱', 'wlName', 'text', existing?.itemName || '', '例如：台積電、NVDA、0050', true)
  );
  r0.appendChild(
    makeInputField(
      '股票代碼（自動抓報價與昨收）',
      'wlTicker',
      'text',
      existing?.ticker || '',
      '台股如 2330；美股如 NVDA / VOO',
      true
    )
  );
  form.appendChild(r0);

  const r1 = document.createElement('div');
  r1.className = 'row-2';
  r1.appendChild(
    makeSelectField('市場', 'wlSub', ['台股', '美股/ETF'], existing?.subCategory === '美股/ETF' ? '美股/ETF' : '台股')
  );
  r1.appendChild(makeSelectField('幣別', 'wlCurr', ['TWD', 'USD'], existing?.currency || 'TWD'));
  form.appendChild(r1);

  let selectedStockCategory = normalizeStockCategory(existing?.stockCategory);
  const catSection = document.createElement('div');
  catSection.className = 'field';
  const catLbl = document.createElement('label');
  catLbl.textContent = '分類標籤（選填）';
  catSection.appendChild(catLbl);
  const catChipsWrap = document.createElement('div');
  catChipsWrap.className = 'quick-row';
  const renderCatChips = () => {
    catChipsWrap.innerHTML = '';
    const opts = [{ label: '未分類', value: '' }, ...getAllStockCategories(ctx).map((c) => ({ label: c, value: c }))];
    for (const opt of opts) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'chip-btn sm' + (selectedStockCategory === opt.value ? ' active' : '');
      chip.textContent = opt.label;
      chip.addEventListener('click', () => {
        selectedStockCategory = opt.value;
        renderCatChips();
      });
      catChipsWrap.appendChild(chip);
    }
  };
  renderCatChips();
  catSection.appendChild(catChipsWrap);
  form.appendChild(catSection);

  const r2 = document.createElement('div');
  r2.className = 'row-2';
  r2.appendChild(
    makeInputField(
      '目前市價（選填，留空則自動更新）',
      'wlPrice',
      'number',
      existing && existing.unitPrice > 0 ? existing.unitPrice : '',
      '留空或填參考價'
    )
  );
  r2.appendChild(
    makeInputField(
      '昨收價（選填，自動更新帶入）',
      'wlPrevClose',
      'number',
      existing && existing.previousClose ? existing.previousClose : '',
      '自動更新將帶入'
    )
  );
  form.appendChild(r2);

  form.appendChild(
    makeInputField('觀察備註（選填）', 'wlNote', 'text', existing?.note || '', '例如：目標買進價 950、等季線回測')
  );

  const subSel = form.querySelector('#wlSub') as unknown as HTMLSelectElement;
  const currSel = form.querySelector('#wlCurr') as unknown as HTMLSelectElement;
  const tickerInp = form.querySelector<HTMLInputElement>('#wlTicker')!;
  const wlPriceInp = form.querySelector<HTMLInputElement>('#wlPrice')!;
  const wlPrevInp = form.querySelector<HTMLInputElement>('#wlPrevClose')!;

  // F6: When editing an existing watchlist item and modifying market price, clear stale previousClose immediately
  if (existing && existing.previousClose != null && existing.previousClose > 0) {
    const initialPrevStr = String(existing.previousClose);
    const initialPriceStr = existing.unitPrice > 0 ? String(existing.unitPrice) : '';
    let prevAutoCleared = false;
    wlPriceInp.addEventListener('input', () => {
      if (!prevAutoCleared && wlPriceInp.value.trim() !== initialPriceStr && wlPrevInp.value.trim() === initialPrevStr) {
        wlPrevInp.value = '';
        prevAutoCleared = true;
      } else if (prevAutoCleared && wlPriceInp.value.trim() === initialPriceStr && wlPrevInp.value.trim() === '') {
        // F6 edge: price typed back to its original value → restore the auto-cleared previous close,
        // otherwise submit would send previousClose: null and wipe the server value.
        wlPrevInp.value = initialPrevStr;
        prevAutoCleared = false;
      }
    });
  }

  subSel.addEventListener('change', () => {
    if (!existing) {
      currSel.value = subSel.value === '美股/ETF' ? 'USD' : 'TWD';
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
    } else if (looksTw && subSel.value !== '台股') {
      subSel.value = '台股';
      currSel.value = 'TWD';
    }
  });

  const btns = document.createElement('div');
  btns.style.cssText = 'display:grid;grid-template-columns:1fr 2fr;gap:8px;margin-top:14px';
  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'btn btn-outline';
  cancelBtn.textContent = '取消';
  cancelBtn.addEventListener('click', closeModal);
  const saveBtn = document.createElement('button');
  saveBtn.type = 'submit';
  saveBtn.className = 'btn btn-primary';
  saveBtn.textContent = existing ? '儲存觀察標的' : '加入觀察清單';
  btns.appendChild(cancelBtn);
  btns.appendChild(saveBtn);
  form.appendChild(btns);

  bindSubmit(form, async (e) => {
    e.preventDefault();
    try {
      const ticker = tickerInp.value.trim().toUpperCase();
      const rawPrice = wlPriceInp.value.trim();
      const rawPrev = wlPrevInp.value.trim();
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
        defaultNewPrice: 0,
      });
      const savedWatch = await ctx.engine.saveAsset({
        id: existing?.id,
        itemName: el<HTMLInputElement>('wlName').value.trim(),
        majorType: '資產',
        updateMode: ticker ? '自動更新' : '手動快照',
        subCategory: subSel.value,
        liquidity: '高流動',
        quantityOrAmount: 0,
        currency: currSel.value,
        ticker,
        ...priceFields,
        costBasis: null,
        stockCategory: selectedStockCategory,
        isWatchlist: true,
        note: el<HTMLInputElement>('wlNote').value.trim(),
      });
      closeModal();
      const fetchWatchQuote = needsImmediateQuote(savedWatch);
      showToast(
        existing
          ? fetchWatchQuote
            ? '已更新觀察標的（正在取得新代號報價）'
            : '已更新觀察標的'
          : fetchWatchQuote
            ? '已加入觀察清單（正在取得報價）'
            : '已加入觀察清單',
        'success'
      );
      if (fetchWatchQuote) {
        void refreshQuoteForAsset(ctx, savedWatch.id);
      } else {
        ctx.scheduleSync();
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '儲存失敗', 'error');
    }
  });

  body.appendChild(form);
}
