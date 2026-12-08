import { describe, expect, it } from 'vitest';
import { parseQuickAction, parseQuickActionMeta, QUICK_ACTIONS } from '../web/src/ui/quickActions';

describe('v2.49.0 parseQuickAction 白名單與安全防護', () => {
  it.each(QUICK_ACTIONS)('接受合法白名單 action：%s', (action) => {
    expect(parseQuickAction(`?action=${action}`)).toBe(action);
    expect(parseQuickAction(`?foo=1&action=${action}&bar=2`)).toBe(action);
  });

  it('拒絕大小寫不符、空白、未知值、重複參數與惡意值', () => {
    expect(parseQuickAction('')).toBeNull();
    expect(parseQuickAction('?')).toBeNull();
    expect(parseQuickAction('?action=')).toBeNull();
    expect(parseQuickAction('?action=ADD-EXPENSE')).toBeNull();
    expect(parseQuickAction('?action=Add-Expense')).toBeNull();
    expect(parseQuickAction('?action=add-expense%20')).toBeNull();
    expect(parseQuickAction('?action=unknown')).toBeNull();
    expect(parseQuickAction('?action=add-expense&action=add-income')).toBeNull();
    expect(parseQuickAction('?action=<script>alert(1)</script>')).toBeNull();
    expect(parseQuickAction('?action=' + 'a'.repeat(500))).toBeNull();
    expect(parseQuickAction('?action=__proto__')).toBeNull();
    expect(parseQuickAction('?action=constructor')).toBeNull();
  });

  it('parseQuickActionMeta 只保留白名單內的 error 與 more 標記', () => {
    expect(parseQuickActionMeta('?action=shared-image&error=offline-sw')).toEqual({
      action: 'shared-image',
      error: 'offline-sw',
      more: undefined,
    });
    expect(parseQuickActionMeta('?action=shared-image&more=1')).toEqual({
      action: 'shared-image',
      error: undefined,
      more: true,
    });
    expect(parseQuickActionMeta('?action=shared-image&error=<img onerror=1>&more=yes')).toEqual({
      action: 'shared-image',
      error: undefined,
      more: undefined,
    });
    expect(parseQuickActionMeta('?action=evil&error=size')).toBeNull();
  });
});
