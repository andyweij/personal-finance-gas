import { computeAllSavingsSummary } from '../../../../shared/calculations';
import { fmtMoney } from '../helpers';
import type { UiContext } from '../state';

// Pkg K2（SDD_stocks_tab_split.md §4）：自 stocksTab.ts 原樣搬移

export function buildSavingsLinkSection(
  ctx: UiContext,
  checkboxId: string,
  selectId: string,
  labelText: string,
  subText: string,
  defaultChecked: boolean
): HTMLDivElement {
  const snap = ctx.engine.getSnapshot();
  const savings = computeAllSavingsSummary(
    snap.assetItems,
    snap.cashflowLogs,
    snap.savingsAdjustments || [],
    snap.settings
  );

  const wrap = document.createElement('div');
  wrap.className = 'stock-link-box';

  const label = document.createElement('label');
  label.className = 'stock-link-check';
  const cb = document.createElement('input');
  cb.id = checkboxId;
  cb.type = 'checkbox';
  cb.checked = defaultChecked;
  const textSpan = document.createElement('span');
  const strong = document.createElement('strong');
  strong.textContent = labelText;
  const small = document.createElement('small');
  small.textContent = subText;
  textSpan.appendChild(strong);
  textSpan.appendChild(small);
  label.appendChild(cb);
  label.appendChild(textSpan);
  wrap.appendChild(label);

  const accWrap = document.createElement('div');
  accWrap.style.marginTop = '8px';
  accWrap.style.display = defaultChecked ? 'block' : 'none';

  const accLabel = document.createElement('label');
  accLabel.className = 'section-label';
  accLabel.htmlFor = selectId;
  accLabel.style.marginBottom = '4px';
  accLabel.textContent = '連動活存帳戶（選填）';

  const sel = document.createElement('select');
  sel.id = selectId;
  const noneOpt = document.createElement('option');
  noneOpt.value = '';
  noneOpt.textContent = '不連動活存帳戶（僅寫入流水帳）';
  sel.appendChild(noneOpt);
  for (const s of savings.accounts) {
    const opt = document.createElement('option');
    opt.value = s.account.id;
    opt.textContent = `${s.account.isDefaultSavings ? '★ ' : ''}${s.account.itemName} (${fmtMoney(s.currentBalanceTwd, ctx.state.masked)})`;
    if (s.account.id === savings.defaultAccountId) opt.selected = true;
    sel.appendChild(opt);
  }
  accWrap.appendChild(accLabel);
  accWrap.appendChild(sel);
  wrap.appendChild(accWrap);

  cb.addEventListener('change', () => {
    accWrap.style.display = cb.checked ? 'block' : 'none';
  });

  return wrap;
}
