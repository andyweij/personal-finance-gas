import {
  canonicalStockScreenshotTicker, computeStockScreenshotAmounts, inferStockScreenshotMarket, matchStockScreenshotHoldings, normalizeBrokerDate,
  STOCK_SCREENSHOT_MARKETS, stockScreenshotCurrency, tickerForNewHolding, type StockScreenshotDraft,
  type StockScreenshotMarket,
} from '../../../shared/aiStockTx';
import { STOCK_TX_TYPES } from '../../../shared/constants';
import { formatCurrencyRaw, isSupportedCurrency, SUPPORTED_CURRENCY_CODES, type SupportedCurrency } from '../../../shared/currency';
import type { StockTransactionType } from '../../../shared/types';
import { requestStockScreenshot } from './aiClient';
import { prepareReceiptImage } from './aiImage';
import { noteAiUsage } from './aiUi';
import { bindSubmit, closeModal, el, openModal, showToast } from './helpers';
import type { UiContext } from './state';

const TX_LABELS: Record<StockTransactionType, string> = {
  buy: '買入', sell: '賣出', cash_dividend: '現金配息', stock_dividend: '股票股利',
};
const MARKET_LABELS: Record<StockScreenshotMarket, string> = {
  TW: '台灣', US: '美國', UK: '英國', JP: '日本', unknown: '其他／待確認',
};
const LEDGER_ONLY = ':cashflow';

function message(value: string, className = 'muted'): HTMLParagraphElement {
  const node = document.createElement('p');
  node.className = className;
  node.textContent = value;
  return node;
}

function field(label: string, control: HTMLInputElement | HTMLSelectElement): HTMLLabelElement {
  const line = document.createElement('label');
  line.className = 'brokerage-field';
  line.appendChild(document.createTextNode(label));
  line.appendChild(control);
  return line;
}

function input(value: string, maxLength: number): HTMLInputElement {
  const control = document.createElement('input');
  control.value = value;
  control.maxLength = maxLength;
  return control;
}

function numberInput(value: number | null): HTMLInputElement {
  const control = document.createElement('input');
  control.type = 'number';
  control.min = '0';
  control.step = 'any';
  control.value = value === null ? '' : String(value);
  control.inputMode = 'decimal';
  return control;
}

function choice(options: Array<[string, string]>, value: string): HTMLSelectElement {
  const select = document.createElement('select');
  for (const [id, label] of options) select.add(new Option(label, id));
  select.value = value;
  return select;
}

function createDraftEditor(ctx: UiContext, draft: StockScreenshotDraft, index: number) {
  const engine = ctx.engine;
  const panel = document.createElement('fieldset');
  panel.className = 'brokerage-draft';
  const legend = document.createElement('legend');
  const selected = document.createElement('input');
  selected.type = 'checkbox';
  selected.checked = true;
  const selection = field(`入帳第 ${index + 1} 筆`, selected);
  selection.className = 'brokerage-check';
  legend.appendChild(selection);
  panel.appendChild(legend);

  const symbol = input(draft.ticker, 30);
  const guessedMarket = draft.market === 'unknown' ? inferStockScreenshotMarket(draft.ticker, draft.currency) : draft.market;
  const market = choice(STOCK_SCREENSHOT_MARKETS.map((code) => [code, MARKET_LABELS[code]]), guessedMarket);
  const currency = choice(SUPPORTED_CURRENCY_CODES.map((code) => [code, code]), draft.currency ?? stockScreenshotCurrency(guessedMarket));
  const type = choice([['', '請選擇'], ...Object.entries(TX_LABELS)], draft.txType || '');
  const date = input(normalizeBrokerDate(draft.date), 10);
  date.type = 'date';
  const shares = numberInput(draft.shares);
  const gross = numberInput(draft.grossAmount);
  const fee = numberInput(draft.fee);
  const tax = numberInput(draft.tax);
  const details = document.createElement('div');
  details.className = 'brokerage-fields';
  const sharesField = field('股數', shares);
  const grossField = field('毛額', gross);
  for (const node of [
    field('證券代號', symbol), field('市場', market), field('交易類型', type), field('日期', date), field('幣別', currency),
    sharesField, grossField, field('手續費', fee), field('稅費／扣費', tax),
  ]) details.appendChild(node);
  panel.appendChild(details);

  const result = message('');
  result.setAttribute('aria-live', 'polite');
  panel.appendChild(result);
  const holding = document.createElement('select');
  const holdingField = field('對應持股', holding);
  panel.appendChild(holdingField);
  const newHolding = document.createElement('input');
  newHolding.type = 'checkbox';
  const newField = field('新增持股並入帳', newHolding);
  newField.className = 'brokerage-check';
  panel.appendChild(newField);
  const name = input('', 80);
  name.placeholder = '預設使用證券代號';
  const nameField = field('新持股名稱', name);
  panel.appendChild(nameField);
  const funding = choice([
    ['', '僅記持股交易'],
    [LEDGER_ONLY, '建立流水帳'],
    ...engine.getSnapshot().assetItems
      .filter((asset) => !asset.deletedAt && asset.isLinkedSavings && !engine.getLedgerRole(asset.ledgerId || 'default'))
      .map((asset): [string, string] => [asset.id, `${asset.itemName} · ${asset.currency}`]),
  ], '');
  const fundingField = field('流水帳／活存連動', funding);
  panel.appendChild(fundingField);

  const chosenMarket = () => market.value as StockScreenshotMarket;
  const matches = () => matchStockScreenshotHoldings(symbol.value, chosenMarket(), engine.getSnapshot().assetItems)
    .filter((asset) => !engine.getLedgerRole(asset.ledgerId || 'default'));
  const number = (node: HTMLInputElement) => node.value.trim() ? node.valueAsNumber : null;
  const amounts = () => computeStockScreenshotAmounts({
    txType: type.value as StockTransactionType || null,
    shares: number(shares), grossAmount: number(gross), fee: number(fee), tax: number(tax),
  });

  const renderHolding = () => {
    const candidates = matches();
    const previous = holding.value;
    holding.replaceChildren(new Option(candidates.length > 1 ? '請選擇同代號的持股' : '—', ''));
    for (const asset of candidates) holding.add(new Option(`${asset.itemName} · ${asset.ticker} · ${asset.currency}`, asset.id));
    if (candidates.some((asset) => asset.id === previous)) holding.value = previous;
    else if (candidates.length === 1) holding.value = candidates[0].id;
    holdingField.hidden = !candidates.length;
    newField.hidden = Boolean(candidates.length) || type.value === STOCK_TX_TYPES.SELL;
    nameField.hidden = newField.hidden || !newHolding.checked;
  };

  const renderAmounts = () => {
    sharesField.hidden = type.value === 'cash_dividend';
    grossField.hidden = type.value === 'stock_dividend';
    fundingField.hidden = type.value === 'stock_dividend';
    try {
      const values = amounts();
      const total = formatCurrencyRaw(values.totalAmount, currency.value, ctx.state.masked);
      const fees = formatCurrencyRaw(values.fee, currency.value, ctx.state.masked);
      const label = values.txType === 'buy' ? '含費成本' : values.txType === 'stock_dividend' ? '入帳金額' : '入帳淨額';
      result.textContent = `${label} ${total} · 費稅合計 ${fees}`;
    } catch (error) {
      result.textContent = error instanceof Error ? error.message : '請核對交易數字。';
    }
  };
  const refresh = () => {
    renderHolding();
    renderAmounts();
  };
  symbol.addEventListener('input', () => {
    newHolding.checked = false;
    refresh();
  });
  market.addEventListener('change', () => {
    currency.value = stockScreenshotCurrency(chosenMarket());
    newHolding.checked = false;
    refresh();
  });
  holding.addEventListener('change', () => {
    const candidate = matches().find((asset) => asset.id === holding.value);
    if (candidate && isSupportedCurrency(candidate.currency)) currency.value = candidate.currency;
    renderAmounts();
  });
  newHolding.addEventListener('change', renderHolding);
  type.addEventListener('change', refresh);
  for (const node of [shares, gross, fee, tax, currency]) node.addEventListener('input', renderAmounts);
  selected.addEventListener('change', () => panel.classList.toggle('brokerage-skipped', !selected.checked));
  refresh();

  return {
    panel,
    selected,
    refresh,
    read(allowPendingSale = false) {
      const ticker = tickerForNewHolding(symbol.value, chosenMarket());
      if (!/^[A-Z0-9][A-Z0-9.:-]{0,29}$/.test(ticker)) throw new Error('請確認證券代號。');
      const tradeDate = normalizeBrokerDate(date.value);
      if (!tradeDate) throw new Error('請確認交易日期。');
      if (!isSupportedCurrency(currency.value)) throw new Error('請確認交易幣別。');
      const trade = amounts();
      const candidates = matches();
      const asset = candidates.find((candidate) => candidate.id === holding.value) ?? (candidates.length === 1 ? candidates[0] : undefined);
      if (!asset && candidates.length) throw new Error('請選擇對應的持股。');
      if (!asset && trade.txType === STOCK_TX_TYPES.SELL) {
        if (!allowPendingSale) throw new Error('請先在持股頁建立賣出前的持股及股數。');
      } else if (!asset && !newHolding.checked) {
        throw new Error('請勾選「新增持股並入帳」。');
      }
      if (asset && asset.currency !== currency.value) throw new Error('交易幣別須與所選持股的幣別一致。');
      const canLink = trade.txType !== 'stock_dividend';
      return {
        ...trade, ticker, market: chosenMarket(), assetId: asset?.id || '', date: tradeDate,
        currency: currency.value as SupportedCurrency, name: name.value.trim() || ticker,
        syncToCashflow: canLink && Boolean(funding.value),
        linkedAccountId: canLink && funding.value !== LEDGER_ONLY ? funding.value || null : null,
      };
    },
  };
}

export function openStockScreenshot(ctx: UiContext, file: File): void {
  const engine = ctx.engine;
  const body = openModal('券商成交／配息草稿');
  const status = message('正在讀取截圖…');
  status.setAttribute('role', 'status');
  body.appendChild(status);
  void (async () => {
    try {
      const image = await prepareReceiptImage(file);
      const reply = await requestStockScreenshot({ mimeType: image.mimeType, data: image.data });
      noteAiUsage(reply.usedToday, reply.dailyLimit);
      if (!body.contains(status) || !el('modalBackdrop').classList.contains('open') || engine !== ctx.engine) return;
      if (!reply.transactions.length) {
        status.textContent = '這張截圖沒有可辨識的成交或配息，請選擇一張包含交易明細的截圖。';
        return;
      }
      status.textContent = '核對日期、幣別與費稅後再入帳。只看到扣費後金額時，可將實付或實收填入毛額，費稅留空。';
      const form = document.createElement('form');
      form.className = 'reb-modal-form';
      let editors = reply.transactions.map((draft, index) => createDraftEditor(ctx, draft, index));
      for (const editor of editors) form.appendChild(editor.panel);
      const submit = document.createElement('button');
      submit.type = 'submit';
      submit.className = 'btn btn-primary';
      submit.textContent = '確認寫入所選交易';
      form.appendChild(submit);
      body.appendChild(form);
      bindSubmit(form, async (event) => {
        event.preventDefault();
        const selected = editors.filter((editor) => editor.selected.checked);
        if (!selected.length) {
          showToast('請至少勾選一筆交易。', 'error');
          return;
        }
        if (engine !== ctx.engine) return;
        let saved = 0;
        form.inert = true;
        try {
          const pending = selected.map((editor) => ({ editor, transaction: editor.read(true) }));
          // Chronological batches can establish a position before its later sale.
          pending.sort((a, b) => a.transaction.date.localeCompare(b.transaction.date)
            || Number(a.transaction.txType === 'sell') - Number(b.transaction.txType === 'sell'));
          const openingPositions = new Set<string>();
          for (const { transaction } of pending) {
            if (transaction.assetId) continue;
            const { ticker, market, currency, txType } = transaction;
            const key = `${market}:${currency}:${canonicalStockScreenshotTicker(ticker, market)}`;
            if (txType === STOCK_TX_TYPES.BUY || txType === STOCK_TX_TYPES.STOCK_DIVIDEND) {
              openingPositions.add(key);
            } else if (txType === STOCK_TX_TYPES.SELL && !openingPositions.has(key)) {
              throw new Error('請先在持股頁建立賣出前的持股及股數。');
            }
          }
          for (const { editor, transaction } of pending) {
            if (engine !== ctx.engine) break;
            // An earlier row from this same batch may have just established the holding.
            const fresh = editor.read();
            await engine.addStockTransaction({
              assetId: fresh.assetId, date: transaction.date, txType: transaction.txType,
              shares: transaction.shares, totalAmount: transaction.totalAmount, fee: transaction.fee,
              syncToCashflow: transaction.syncToCashflow, linkedAccountId: transaction.linkedAccountId,
              screenshot: {
                currency: transaction.currency,
                ...(!fresh.assetId ? { newHolding: { name: transaction.name, ticker: transaction.ticker, market: transaction.market } } : {}),
              },
            });
            saved++;
            editor.panel.remove();
            editors = editors.filter((row) => row !== editor);
            for (const row of editors) row.refresh();
          }
          if (engine !== ctx.engine) return;
          if (!editors.length && form.isConnected) closeModal();
          else status.textContent = `已寫入 ${saved} 筆，可繼續核對其餘草稿。`;
          showToast(`已寫入 ${saved} 筆券商交易。`, 'success');
        } catch (error) {
          if (saved) status.textContent = `已寫入 ${saved} 筆，請修正剩餘草稿後再試。`;
          showToast(error instanceof Error ? error.message : '寫入券商交易失敗。', 'error');
          for (const row of editors) row.refresh();
        } finally {
          form.inert = false;
          if (saved && engine === ctx.engine) ctx.scheduleSync();
        }
      });
    } catch (error) {
      if (body.contains(status)) status.textContent = error instanceof Error ? error.message : '券商截圖讀取失敗。';
    }
  })();
}
