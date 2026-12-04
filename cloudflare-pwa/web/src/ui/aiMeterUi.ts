/**
 * v2.21.0: 水電分攤「📷 拍照帶入」—— 拍電錶或台電／自來水帳單，AI 讀出度數或金額，
 * 使用者在彈窗裡核對（可以改數字）、選要填進哪一格；填完照常由使用者按「儲存本期」。
 * 只有設定好 AI 金鑰才顯示按鈕。
 */
import { METER_FIELDS, parseMeterRead, suggestMeterField, type MeterField, type MeterReadResult } from '../../../shared/aiMeterRead';
import { meterDiffUtility } from '../../../shared/rentUtility';
import { prepareReceiptImage, type PreparedImage } from './aiImage';
import { requestMeterRead } from './aiClient';
import { isAiQuickEntryReady, noteAiUsage, onAiStatusChange } from './aiUi';
import { closeModal, openModal, showToast } from './helpers';
import type { UiContext } from './state';

const PREV_ID: Record<MeterField, string> = {
  utCurTotal: 'utPrevTotal',
  utCur6F: 'utPrev6F',
  utCurA: 'utPrevA',
  utCurB: 'utPrevB',
  utCurC: 'utPrevC',
};
const CONFIDENCE: Record<MeterReadResult['confidence'], string> = { high: '清楚', medium: '有點模糊，請核對', low: '看不太清楚，請務必核對' };

function div(className: string, text?: string): HTMLDivElement {
  const d = document.createElement('div');
  d.className = className;
  if (text !== undefined) d.textContent = text;
  return d;
}

function inputValue(id: string): number | undefined {
  const v = (document.getElementById(id) as HTMLInputElement | null)?.value.trim();
  if (!v) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

/** 填進表單並觸發重新計算（跟手動輸入一樣） */
function fill(id: string, value: number): void {
  const inp = document.getElementById(id) as HTMLInputElement | null;
  if (!inp) return;
  inp.value = String(value);
  inp.dispatchEvent(new Event('input', { bubbles: true }));
  inp.classList.add('ai-filled');
  window.setTimeout(() => inp.classList.remove('ai-filled'), 1600);
}

function numberInput(value: number | null, label: string): HTMLInputElement {
  const inp = document.createElement('input');
  inp.type = 'number';
  inp.inputMode = 'numeric';
  inp.min = '0';
  inp.className = 'tnum ai-meter-value';
  inp.id = 'aiMeterValue';
  inp.value = value === null ? '' : String(value);
  inp.setAttribute('aria-label', label);
  return inp;
}

function showResult(img: PreparedImage, r: MeterReadResult): void {
  const body = openModal('📷 拍照帶入');
  const wrap = div('ai-meter');
  const top = div('ai-meter-top');
  const pic = document.createElement('img');
  pic.src = img.previewUrl;
  pic.alt = '拍的照片';
  pic.className = 'ai-meter-pic';
  top.appendChild(pic);
  const info = div('ai-meter-info');
  const kindText =
    r.kind === 'meter' ? '電錶' : r.kind === 'electricity_bill' ? '台電電費單' : r.kind === 'water_bill' ? '自來水水費單' : '看不出來';
  info.appendChild(div('ai-meter-kind', `讀到：${kindText}`));
  if (r.kind !== 'unknown') info.appendChild(div('muted ai-meter-conf', `辨識：${CONFIDENCE[r.confidence]}`));
  if (r.label) info.appendChild(div('muted ai-meter-conf', `標示：${r.label}`));
  if (r.period) info.appendChild(div('muted ai-meter-conf', `期間：${r.period}`));
  if (r.kwh !== null) info.appendChild(div('muted ai-meter-conf', `帳單用電：${r.kwh} 度`));
  top.appendChild(info);
  wrap.appendChild(top);

  const done = (msg: string) => {
    closeModal();
    showToast(msg, 'success');
    document.getElementById('utCurTotal')?.closest('.card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  if (r.kind === 'meter' && r.reading !== null) {
    const field = div('field');
    const lab = document.createElement('label');
    lab.className = 'section-label';
    lab.textContent = '度數（可以修改）';
    field.appendChild(lab);
    const value = numberInput(r.reading, '度數');
    field.appendChild(value);
    wrap.appendChild(field);
    wrap.appendChild(div('section-label', '要填進哪一顆錶？'));
    const list = div('ai-meter-fields');
    const prev: Partial<Record<MeterField, number>> = {};
    for (const f of METER_FIELDS) {
      const p = inputValue(PREV_ID[f.id]);
      if (p !== undefined) prev[f.id] = p;
    }
    const render = () => {
      list.innerHTML = '';
      const reading = Number(value.value);
      const valid = value.value.trim() !== '' && Number.isInteger(reading) && reading >= 0;
      const suggested = valid ? suggestMeterField(reading, prev, [r.label]) : null;
      for (const f of METER_FIELDS) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `ai-meter-field${f.id === suggested ? ' suggested' : ''}`;
        b.dataset.meterField = f.id;
        b.disabled = !valid || reading >= f.mod;
        const p = prev[f.id];
        b.appendChild(div('ai-meter-field-name', `${f.label}${f.id === suggested ? '（推薦）' : ''}`));
        b.appendChild(
          div(
            'muted ai-meter-field-sub',
            p !== undefined && valid && reading < f.mod ? `上期 ${p}・本期用 ${meterDiffUtility(reading, p, f.mod)} 度` : p !== undefined ? `上期 ${p}` : '沒有上期'
          )
        );
        b.addEventListener('click', () => {
          fill(f.id, reading);
          done(`已填入 ${f.label}：${reading}`);
        });
        list.appendChild(b);
      }
    };
    value.addEventListener('input', render);
    render();
    wrap.appendChild(list);
  } else if ((r.kind === 'electricity_bill' || r.kind === 'water_bill') && r.amount !== null) {
    const isElec = r.kind === 'electricity_bill';
    const field = div('field');
    const lab = document.createElement('label');
    lab.className = 'section-label';
    lab.textContent = `${isElec ? '台電總電費' : '自來水總水費'}（元，可以修改）`;
    field.appendChild(lab);
    const value = numberInput(r.amount, '金額');
    field.appendChild(value);
    wrap.appendChild(field);
    const go = document.createElement('button');
    go.type = 'button';
    go.id = 'aiMeterFillBill';
    go.className = 'btn btn-primary';
    go.textContent = `填入${isElec ? '台電總電費' : '自來水總水費'}`;
    go.addEventListener('click', () => {
      const n = Number(value.value);
      if (!(n >= 0) || value.value.trim() === '') {
        showToast('請輸入金額', 'error');
        return;
      }
      fill(isElec ? 'utTotalElec' : 'utTotalWater', Math.round(n));
      done(`已填入${isElec ? '總電費' : '總水費'}：${Math.round(n)} 元`);
    });
    wrap.appendChild(go);
  } else {
    wrap.appendChild(div('muted ai-note', '看不出度數或金額。請靠近一點、讓數字填滿畫面、避免反光再拍一次。'));
  }
  wrap.appendChild(div('muted ai-note', '照片只轉交給 Gemini 讀取，不會存在伺服器。填好後記得按「儲存本期並同步」。'));
  body.appendChild(wrap);
}

export function initAiMeterPhoto(_ctx: UiContext): void {
  const header = document.getElementById('utCurTotal')?.closest('.card')?.querySelector('.card-header');
  if (!header || document.getElementById('utAiPhotoBtn')) return;
  const file = document.createElement('input');
  file.type = 'file';
  file.accept = 'image/*';
  file.id = 'utAiPhotoFile';
  file.hidden = true;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.id = 'utAiPhotoBtn';
  btn.className = 'btn btn-tinted btn-sm';
  btn.textContent = '📷 拍照帶入';
  btn.title = '拍電錶或台電／自來水帳單，自動讀出度數或金額';
  btn.addEventListener('click', () => file.click());
  let busy = false;
  file.addEventListener('change', () => {
    const f = file.files?.[0];
    file.value = '';
    if (!f || busy) return;
    if (navigator.onLine === false) {
      showToast('需要網路連線才能用 AI 讀取', 'error');
      return;
    }
    busy = true;
    btn.disabled = true;
    btn.textContent = 'AI 讀取中…';
    void (async () => {
      try {
        const img = await prepareReceiptImage(f);
        const res = await requestMeterRead({ mimeType: img.mimeType, data: img.data }, '');
        noteAiUsage(res.usedToday, res.dailyLimit);
        showResult(img, parseMeterRead(res.reading));
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'AI 讀取失敗', 'error');
      } finally {
        busy = false;
        btn.disabled = false;
        btn.textContent = '📷 拍照帶入';
      }
    })();
  });
  header.appendChild(btn);
  header.appendChild(file);
  const sync = () => (btn.hidden = !isAiQuickEntryReady());
  onAiStatusChange(sync);
  sync();
}
