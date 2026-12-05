/**
 * v2.36.0 (Pkg C): 金額欄位的幣別換算。
 *
 * 在金額欄位旁加一顆「⇄」，點開後輸入其他幣別的金額，依設定匯率（或實際成交匯率）換算成欄位的幣別帶入。
 * 計算與備註格式在 shared/currency.ts（crossRate、convertCurrencyAmount、formatFxConversionNote）。
 */
import {
  applyFxConversionNote,
  convertCurrencyAmount,
  crossRate,
  formatCurrencyRaw,
  formatFxConversionNote,
  formatFxRateNumber,
  getCurrencyMeta,
} from '../../../shared/currency';
import { normalizeEnabledCurrencies } from '../../../shared/validation';
import { showToast } from './helpers';
import type { UiContext } from './state';

const LAST_KEY = 'finance_fx_convert_last_v1';
const STALE_MS = 7 * 86_400_000;

function readLast(): string | null {
  try {
    return localStorage.getItem(LAST_KEY);
  } catch {
    return null;
  }
}

function writeLast(code: string): void {
  try {
    localStorage.setItem(LAST_KEY, code);
  } catch {
    // private mode: only remembered for this page view
  }
}

export interface FxConverterOptions {
  ctx: UiContext;
  /** 欄位目前的幣別；幣別會隨下拉選單改變時，每次呼叫都要回傳最新值 */
  targetCurrency: () => string;
  /** 表單有備註欄位時提供，換算資訊可加在備註最後 */
  note?: { input: HTMLInputElement | HTMLTextAreaElement; maxLength: number };
  /** 欄位已在自己的橫列裡（例如記一筆的金額框）：按鈕直接放在欄位後面，面板放在這個元素後面 */
  panelAfter?: HTMLElement;
}

/** 來源幣別的候選（已啟用的幣別，排除目標幣別）。 */
function sourceOptions(ctx: UiContext, target: string): string[] {
  const enabled = normalizeEnabledCurrencies(ctx.engine.getSnapshot().settings.enabledCurrencies);
  const list = enabled.includes('TWD') ? enabled : ['TWD', ...enabled];
  return list.filter((c) => c !== target);
}

function defaultSource(options: string[], target: string): string {
  if (target !== 'TWD' && options.includes('TWD')) return 'TWD';
  const last = readLast();
  if (last && options.includes(last)) return last;
  return options[0];
}

let openPanelClose: (() => void) | null = null;

/** 在 `input` 旁掛上換算按鈕。同一個欄位重複呼叫只會掛一次。 */
export function attachFxConverter(input: HTMLInputElement, options: FxConverterOptions): void {
  if (input.dataset.fxConverter === '1' || !input.parentElement) return;
  input.dataset.fxConverter = '1';
  const { ctx } = options;

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'fx-convert-btn';
  btn.setAttribute('aria-label', '用其他幣別換算');
  btn.setAttribute('aria-expanded', 'false');
  btn.title = '用其他幣別換算';
  btn.textContent = '⇄';

  let row: HTMLElement;
  const parent = input.parentElement!;
  if (options.panelAfter) {
    row = options.panelAfter;
    input.insertAdjacentElement('afterend', btn);
  } else if (parent.classList.contains('input-with-calc') || parent.classList.contains('fx-input-row')) {
    row = parent;
    input.insertAdjacentElement('afterend', btn);
  } else {
    row = document.createElement('div');
    row.className = 'fx-input-row';
    parent.insertBefore(row, input);
    row.appendChild(input);
    row.appendChild(btn);
  }

  const panel = document.createElement('div');
  panel.className = 'fx-convert-panel';
  panel.hidden = true;
  // 兩欄並排的欄位：面板放在整列下方，手機上才不會太窄
  const panelAnchor = options.panelAfter || row.closest<HTMLElement>('.row-2') || row;
  panelAnchor.insertAdjacentElement('afterend', panel);

  /** 同一次編輯中上次加入備註的那段，再次換算時取代 */
  let lastNoteLine: string | null = null;

  const close = () => {
    panel.hidden = true;
    panel.replaceChildren();
    btn.setAttribute('aria-expanded', 'false');
    if (openPanelClose === close) openPanelClose = null;
  };

  const open = () => {
    const target = String(options.targetCurrency() || 'TWD').toUpperCase();
    const sources = sourceOptions(ctx, target);
    if (!sources.length) {
      showToast('請先在「多幣別與匯率」啟用其他幣別', 'error');
      return;
    }
    if (openPanelClose && openPanelClose !== close) openPanelClose();
    openPanelClose = close;
    const settings = ctx.engine.getSnapshot().settings;
    panel.replaceChildren();
    panel.hidden = false;
    btn.setAttribute('aria-expanded', 'true');

    const title = document.createElement('div');
    title.className = 'fx-convert-title';
    title.textContent = `換算成 ${target}（${getCurrencyMeta(target).label}）`;
    panel.appendChild(title);

    const top = document.createElement('div');
    top.className = 'fx-convert-row';
    const fromSel = document.createElement('select');
    fromSel.className = 'fx-convert-from';
    fromSel.setAttribute('aria-label', '來源幣別');
    for (const c of sources) {
      const o = document.createElement('option');
      o.value = c;
      o.textContent = c;
      fromSel.appendChild(o);
    }
    fromSel.value = defaultSource(sources, target);
    const amt = document.createElement('input');
    amt.type = 'number';
    amt.step = 'any';
    amt.inputMode = 'decimal';
    amt.className = 'fx-convert-amount tnum';
    amt.placeholder = '來源金額';
    amt.setAttribute('aria-label', '來源金額');
    top.appendChild(fromSel);
    top.appendChild(amt);
    panel.appendChild(top);

    const rateLine = document.createElement('div');
    rateLine.className = 'fx-convert-rate';
    const rateText = document.createElement('span');
    const manualBtn = document.createElement('button');
    manualBtn.type = 'button';
    manualBtn.className = 'bank-link-btn fx-convert-manual-toggle';
    manualBtn.textContent = '改用實際成交匯率';
    rateLine.appendChild(rateText);
    rateLine.appendChild(manualBtn);
    panel.appendChild(rateLine);

    const manualRow = document.createElement('div');
    manualRow.className = 'fx-convert-row';
    manualRow.hidden = true;
    const manualLabel = document.createElement('span');
    manualLabel.className = 'fx-convert-manual-label';
    const manualInput = document.createElement('input');
    manualInput.type = 'number';
    manualInput.step = 'any';
    manualInput.inputMode = 'decimal';
    manualInput.className = 'fx-convert-manual tnum';
    manualInput.setAttribute('aria-label', '實際成交匯率');
    manualRow.appendChild(manualLabel);
    manualRow.appendChild(manualInput);
    panel.appendChild(manualRow);

    const stale = document.createElement('div');
    stale.className = 'fx-convert-stale';
    const updatedAt = settings.fxUpdatedAt ? Date.parse(settings.fxUpdatedAt) : NaN;
    if (Number.isFinite(updatedAt)) {
      const d = new Date(updatedAt);
      stale.textContent = `匯率更新於 ${d.getMonth() + 1}/${d.getDate()}${Date.now() - updatedAt > STALE_MS ? '，匯率可能過舊' : ''}`;
      if (Date.now() - updatedAt > STALE_MS) stale.classList.add('warn');
    } else {
      stale.textContent = settings.autoFxEnabled === false ? '使用手動設定的匯率' : '';
    }
    panel.appendChild(stale);

    const preview = document.createElement('div');
    preview.className = 'fx-convert-preview tnum';
    preview.setAttribute('aria-live', 'polite');
    panel.appendChild(preview);

    let noteCb: HTMLInputElement | null = null;
    if (options.note) {
      const lbl = document.createElement('label');
      lbl.className = 'fx-convert-note';
      noteCb = document.createElement('input');
      noteCb.type = 'checkbox';
      noteCb.checked = true;
      lbl.appendChild(noteCb);
      lbl.appendChild(document.createTextNode('把換算資訊加入備註'));
      panel.appendChild(lbl);
    }

    const actions = document.createElement('div');
    actions.className = 'fx-convert-actions';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'btn btn-outline btn-sm';
    cancel.textContent = '取消';
    cancel.addEventListener('click', () => {
      close();
      btn.focus();
    });
    const apply = document.createElement('button');
    apply.type = 'button';
    apply.className = 'btn btn-primary btn-sm fx-convert-apply';
    apply.textContent = '帶入';
    actions.appendChild(cancel);
    actions.appendChild(apply);
    panel.appendChild(actions);

    const compute = (): { result: number; rate: number; manual: boolean; from: string; amount: number } | null => {
      const from = fromSel.value;
      const to = String(options.targetCurrency() || 'TWD').toUpperCase();
      const setRate = crossRate(from, to, settings);
      rateText.textContent = `1 ${from} ≈ ${formatFxRateNumber(setRate)} ${to}`;
      manualLabel.textContent = `1 ${from} =`;
      const manual = !manualRow.hidden && manualInput.value.trim() !== '';
      const rate = manual ? Number(manualInput.value) : setRate;
      const amount = Number(amt.value);
      if (amt.value.trim() === '' || !Number.isFinite(amount)) {
        preview.textContent = '';
        return null;
      }
      try {
        const result = convertCurrencyAmount(amount, from, to, settings, manual ? rate : undefined);
        preview.textContent = `≈ ${formatCurrencyRaw(result, to, false)}`;
        return { result, rate, manual, from, amount };
      } catch (err) {
        preview.textContent = err instanceof Error ? err.message : '無法換算';
        return null;
      }
    };

    fromSel.addEventListener('change', compute);
    amt.addEventListener('input', compute);
    manualInput.addEventListener('input', compute);
    manualBtn.addEventListener('click', () => {
      manualRow.hidden = !manualRow.hidden;
      manualBtn.textContent = manualRow.hidden ? '改用實際成交匯率' : '改用設定匯率';
      if (!manualRow.hidden) {
        const to = String(options.targetCurrency() || 'TWD').toUpperCase();
        manualInput.value = formatFxRateNumber(crossRate(fromSel.value, to, settings));
        manualInput.focus();
      }
      compute();
    });
    const doApply = () => {
      const r = compute();
      if (!r) {
        showToast('請輸入有效的來源金額與匯率', 'error');
        amt.focus();
        return;
      }
      const to = String(options.targetCurrency() || 'TWD').toUpperCase();
      input.value = String(r.result);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      if (options.note && noteCb?.checked) {
        const noteEl = options.note.input;
        const line = formatFxConversionNote({
          fromAmount: r.amount, fromCurrency: r.from, toAmount: r.result, toCurrency: to, rate: r.rate, manual: r.manual,
        });
        const separator = noteEl.tagName === 'TEXTAREA' ? '\n' : '｜';
        const next = applyFxConversionNote(noteEl.value, line, options.note.maxLength, lastNoteLine, separator);
        if (next === null) {
          showToast('備註已滿，換算資訊未加入', 'error');
        } else {
          noteEl.value = next;
          lastNoteLine = line;
          noteEl.dispatchEvent(new Event('input', { bubbles: true }));
        }
      }
      writeLast(r.from);
      close();
      input.focus();
    };
    apply.addEventListener('click', doApply);
    for (const field of [amt, manualInput]) {
      field.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          doApply();
        }
      });
    }
    compute();
    amt.focus();
  };

  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
      btn.focus();
    }
  });
  btn.addEventListener('click', () => (panel.hidden ? open() : close()));
}

/** 便利版：用元素 id 掛上換算（找不到元素時略過）。`root` 為尚未放進頁面的表單時用它來找元素。 */
export function attachFxConverterById(
  inputId: string,
  options: Omit<FxConverterOptions, 'note' | 'panelAfter'> & {
    noteId?: string; noteMaxLength?: number; root?: { querySelector(selectors: string): Element | null };
  }
): void {
  const find = <T extends Element>(id: string): T | null =>
    (options.root ? (options.root.querySelector(`#${CSS.escape(id)}`) as T | null) : (document.getElementById(id) as T | null));
  const input = find<HTMLInputElement>(inputId);
  if (!input) return;
  const noteEl = options.noteId ? find<HTMLInputElement | HTMLTextAreaElement>(options.noteId) : null;
  attachFxConverter(input, {
    ctx: options.ctx,
    targetCurrency: options.targetCurrency,
    ...(noteEl ? { note: { input: noteEl, maxLength: options.noteMaxLength ?? 200 } } : {}),
  });
}
