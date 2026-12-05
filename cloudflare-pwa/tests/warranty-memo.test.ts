import { describe, expect, it, vi } from 'vitest';
import { buildWarrantyMemo, normalizeWarrantyMemoDraft } from '../shared/warrantyMemo';
import type { CashFlowLog, Memo } from '../shared/types';
import { saveWarrantyMemo, WARRANTY_SAVE_ERROR } from '../web/src/ui/warrantyEntry';

const warranty = {
  title: '相機保固',
  modelOrSpec: 'Model X',
  warrantyMonths: 1,
  serialOrOrderNo: 'AB–123',
  checklistItems: ['註冊產品', '保留原始發票'],
};

describe('保固 Memo', () => {
  it.each([
    ['2024-01-31', 1, '2024-02-29'],
    ['2025-01-31', 1, '2025-02-28'],
    ['2024-02-29', 12, '2025-02-28'],
    ['2025-12-17', 3, '2026-03-17'],
  ])('從 %s 計算 %s 個月保固到期日', (date, months, expected) => {
    const memo = buildWarrantyMemo({ ...warranty, warrantyMonths: months }, date);
    expect(memo).toEqual({
      title: '相機保固',
      body: [
        '型號／規格：Model X',
        '序號／訂單編號：AB–123',
        `購買日：${date}`,
        `保固到期日：${expected}`,
        '',
        '- [ ] 註冊產品',
        '- [ ] 保留原始發票',
      ].join('\n'),
      tags: ['保固'],
    });
  });

  it('保留未知的保固期限，拒絕不合法日期', () => {
    expect(buildWarrantyMemo({ ...warranty, warrantyMonths: null }, '2026-12-01').body).toContain('保固到期日：未提供');
    expect(() => buildWarrantyMemo(warranty, '2026-02-30')).toThrow('無效的日期');
  });

  it('整理模型欄位並限制長度與待辦數量', () => {
    expect(normalizeWarrantyMemoDraft({ warrantyMonths: '1', checklistItems: [1, [], {}] })).toBeUndefined();
    const result = normalizeWarrantyMemoDraft({
      title: '  家電\n保固  ',
      modelOrSpec: 'A'.repeat(500),
      serialOrOrderNo: 'B'.repeat(500),
      warrantyMonths: -1,
      checklistItems: ['註冊\n型號', ...Array.from({ length: 20 }, (_, i) => `${i}`.padEnd(200, 'x'))],
    })!;
    expect(result).toMatchObject({
      title: '家電 保固', modelOrSpec: 'A'.repeat(200), serialOrOrderNo: 'B'.repeat(100), warrantyMonths: null,
    });
    expect(result.checklistItems).toHaveLength(12);
    expect(result.checklistItems[0]).toBe('註冊 型號');
    expect(result.checklistItems[1]).toHaveLength(120);
  });

  it('依已儲存流水帳的日期、帳本及 id 寫入 Memo，並獨立回報 Memo 失敗', async () => {
    const engine = { saveMemo: vi.fn<(data: Partial<Memo>) => Promise<Memo>>() };
    const entry = { id: 'cf-1', date: '2024-01-31', ledgerId: 'shared-ledger' } as CashFlowLog;
    expect(await saveWarrantyMemo(engine, entry, warranty)).toBeUndefined();
    expect(engine.saveMemo).toHaveBeenCalledWith({
      title: '相機保固', body: expect.stringContaining('2024-02-29'), tags: ['保固'],
      ledgerId: 'shared-ledger', linkedCashflowIds: ['cf-1'],
    });
    engine.saveMemo.mockRejectedValueOnce(new Error('local write failed'));
    expect(await saveWarrantyMemo(engine, entry, warranty)).toBe(WARRANTY_SAVE_ERROR);
    expect(await saveWarrantyMemo(engine, null, warranty)).toContain('需要連結');
    await saveWarrantyMemo(engine, entry, undefined);
    expect(engine.saveMemo).toHaveBeenCalledTimes(2);
  });
});
