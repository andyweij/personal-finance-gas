import {
  WARRANTY_CHECKLIST_MAX, WARRANTY_CHECKLIST_ITEM_MAX, WARRANTY_MONTHS_MAX, WARRANTY_SERIAL_MAX, WARRANTY_SPEC_MAX,
  type WarrantyMemoDraft,
} from '../../../shared/warrantyMemo';
import { MEMO_TITLE_MAX } from '../../../shared/memo';

export interface Editor {
  element: HTMLDivElement;
  read: () => WarrantyMemoDraft | undefined;
}

export function createWarrantyEditor(draft: WarrantyMemoDraft, itemName: string): Editor {
  const element = document.createElement('div');
  element.className = 'ai-warranty';
  const label = document.createElement('label');
  label.className = 'ai-warranty-toggle';
  const enabled = document.createElement('input');
  enabled.type = 'checkbox';
  enabled.checked = true;
  label.appendChild(enabled);
  label.appendChild(document.createTextNode('📝 同步建立保固／規格 Memo 並連結此筆帳'));
  element.appendChild(label);

  const details = document.createElement('details');
  const summary = document.createElement('summary');
  summary.textContent = '編輯保固資料';
  details.appendChild(summary);
  const fields = document.createElement('div');
  fields.className = 'ai-warranty-fields';
  details.appendChild(fields);
  element.appendChild(details);

  const field = (name: string, control: HTMLInputElement | HTMLTextAreaElement, value: string, limit: number) => {
    const wrap = document.createElement('label');
    wrap.className = 'ai-warranty-field';
    wrap.appendChild(document.createTextNode(name));
    control.value = value;
    control.maxLength = limit;
    wrap.appendChild(control);
    fields.appendChild(wrap);
  };
  const title = document.createElement('input');
  const model = document.createElement('input');
  const serial = document.createElement('input');
  const months = document.createElement('input');
  months.inputMode = 'numeric';
  months.placeholder = '選填';
  const checklist = document.createElement('textarea');
  checklist.rows = 3;
  field('Memo 標題', title, draft.title || `${itemName}｜保固／規格`.slice(0, MEMO_TITLE_MAX), MEMO_TITLE_MAX);
  field('型號／規格', model, draft.modelOrSpec, WARRANTY_SPEC_MAX);
  field('序號／訂單編號', serial, draft.serialOrOrderNo, WARRANTY_SERIAL_MAX);
  field('保固月數', months, draft.warrantyMonths === null ? '' : String(draft.warrantyMonths), 12);
  field('待辦（每行一項）', checklist, draft.checklistItems.join('\n'), WARRANTY_CHECKLIST_MAX * (WARRANTY_CHECKLIST_ITEM_MAX + 1));
  enabled.addEventListener('change', () => { details.hidden = !enabled.checked; });
  element.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.preventDefault();
  });

  return {
    element,
    read: () => {
      if (!enabled.checked) return undefined;
      const input = months.value.trim();
      if (input && (!/^\d+$/.test(input) || Number(input) < 1 || Number(input) > WARRANTY_MONTHS_MAX)) {
        details.open = true;
        months.focus();
        throw new Error(`保固月數請填 1～${WARRANTY_MONTHS_MAX} 的整數，未知可留空。`);
      }
      const items = checklist.value.split('\n').map((line) => line.trim()).filter(Boolean);
      if (items.length > WARRANTY_CHECKLIST_MAX || items.some((item) => item.length > WARRANTY_CHECKLIST_ITEM_MAX)) {
        details.open = true;
        checklist.focus();
        throw new Error(`待辦最多 ${WARRANTY_CHECKLIST_MAX} 項，每項最多 ${WARRANTY_CHECKLIST_ITEM_MAX} 字。`);
      }
      return {
        title: title.value,
        modelOrSpec: model.value,
        serialOrOrderNo: serial.value,
        warrantyMonths: input ? Number(input) : null,
        checklistItems: items,
      };
    },
  };
}
