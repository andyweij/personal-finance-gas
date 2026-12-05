import { MEMO_TITLE_MAX, validateMemoInput, type MemoInput } from './memo';
import { parseLocalDate } from './validation';

export const WARRANTY_SPEC_MAX = 200;
export const WARRANTY_SERIAL_MAX = 100;
export const WARRANTY_MONTHS_MAX = 1200;
export const WARRANTY_CHECKLIST_MAX = 12;
export const WARRANTY_CHECKLIST_ITEM_MAX = 120;

export interface WarrantyMemoDraft {
  title: string;
  modelOrSpec: string;
  warrantyMonths: number | null;
  serialOrOrderNo: string;
  checklistItems: string[];
}

function singleLine(value: unknown, limit: number): string {
  return typeof value === 'string'
    ? value.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ').trim().slice(0, limit)
    : '';
}

export function normalizeWarrantyMemoDraft(input: unknown): WarrantyMemoDraft | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const row = input as Record<string, unknown>;
  const title = singleLine(row.title, MEMO_TITLE_MAX);
  const modelOrSpec = singleLine(row.modelOrSpec, WARRANTY_SPEC_MAX);
  const serialOrOrderNo = singleLine(row.serialOrOrderNo, WARRANTY_SERIAL_MAX);
  const months = row.warrantyMonths;
  const warrantyMonths = typeof months === 'number' && Number.isInteger(months)
    && months >= 1 && months <= WARRANTY_MONTHS_MAX ? months : null;
  const checklistItems = Array.isArray(row.checklistItems)
    ? [...new Set(row.checklistItems.slice(0, WARRANTY_CHECKLIST_MAX)
      .map((item) => singleLine(item, WARRANTY_CHECKLIST_ITEM_MAX)).filter(Boolean))]
    : [];
  if (!title && !modelOrSpec && !serialOrOrderNo && warrantyMonths === null && !checklistItems.length) return undefined;
  return { title, modelOrSpec, serialOrOrderNo, warrantyMonths, checklistItems };
}

export function buildWarrantyMemo(
  draft: WarrantyMemoDraft, purchaseDate: string
): Pick<MemoInput, 'title' | 'body' | 'tags'> {
  const { year, month, day } = parseLocalDate(purchaseDate);
  const value = normalizeWarrantyMemoDraft(draft);
  const term = value?.warrantyMonths;
  let expiry = '未提供';
  if (term) {
    const target = new Date(Date.UTC(year, month - 1 + term, 1));
    const endOfMonth = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
    target.setUTCDate(Math.min(day, endOfMonth));
    if (target.getUTCFullYear() > 9999) throw new Error('保固到期日超出日期範圍。');
    expiry = target.toISOString().slice(0, 10);
  }
  const body = [
    `型號／規格：${value?.modelOrSpec || '未提供'}`,
    `序號／訂單編號：${value?.serialOrOrderNo || '未提供'}`,
    `購買日：${purchaseDate.trim()}`,
    `保固到期日：${expiry}`,
    ...(value?.checklistItems.length ? ['', ...value.checklistItems.map((item) => `- [ ] ${item}`)] : []),
  ].join('\n');
  const { title, tags } = validateMemoInput({ title: value?.title || '保固／規格 Memo', body, tags: ['保固'] });
  return { title, body, tags };
}
