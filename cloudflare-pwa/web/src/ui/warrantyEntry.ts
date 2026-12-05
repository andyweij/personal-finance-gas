import { buildWarrantyMemo, type WarrantyMemoDraft } from '../../../shared/warrantyMemo';
import type { CashFlowLog } from '../../../shared/types';
import type { Editor } from './aiWarrantyUi';
import type { UiContext } from './state';

export const WARRANTY_SAVE_ERROR = 'Memo 建立失敗，可稍後從明細手動新增';

export async function saveWarrantyMemo(
  engine: Pick<UiContext['engine'], 'saveMemo'>, entry: CashFlowLog | null, draft: WarrantyMemoDraft | undefined
): Promise<string | undefined> {
  if (!draft) return;
  if (!entry) return '保固 Memo 需要連結個人消費紀錄';
  try {
    await engine.saveMemo({
      ...buildWarrantyMemo(draft, entry.date),
      ledgerId: entry.ledgerId,
      linkedCashflowIds: [entry.id],
    });
  } catch {
    return WARRANTY_SAVE_ERROR;
  }
}

let manualWarranty: { engine: UiContext['engine']; ledgerId: string; editor: Editor } | null = null;

export function clearManualWarranty(): void {
  manualWarranty?.editor.element.remove();
  manualWarranty = null;
}

export function attachManualWarranty(ctx: UiContext, editor: Editor | undefined): void {
  clearManualWarranty();
  if (!editor) return;
  manualWarranty = { engine: ctx.engine, ledgerId: ctx.state.activeLedgerId, editor };
  const anchor = document.getElementById('aiQuickEntry');
  if (anchor) anchor.parentNode?.insertBefore(editor.element, anchor.nextSibling);
}

export function syncManualWarrantyScope(ctx: UiContext): void {
  if (manualWarranty && (manualWarranty.engine !== ctx.engine || manualWarranty.ledgerId !== ctx.state.activeLedgerId)) {
    clearManualWarranty();
  }
}

export function readManualWarranty(ctx: UiContext): WarrantyMemoDraft | undefined {
  syncManualWarrantyScope(ctx);
  return manualWarranty?.editor.read();
}
