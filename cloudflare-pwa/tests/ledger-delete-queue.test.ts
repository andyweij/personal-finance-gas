import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CashFlowLog } from '../shared/types';
import { createLedgerDeleteQueue } from '../web/src/ui/ledgerDeleteQueue';

function setup() {
  const first = { id: 'a', updatedAt: '2025-11-01', version: 1 } as CashFlowLog;
  const second = { ...first, id: 'b' };
  const logs = [first, second];
  const remove = vi.fn(async (_log: CashFlowLog) => {});
  const refresh = vi.fn();
  const queue = createLedgerDeleteQueue(() => logs, remove, refresh, vi.fn());
  return { queue, first, second, logs, remove };
}

describe('流水帳延遲刪除', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('立即隱藏，每筆獨立計時，等待五秒才提交', async () => {
    const { queue, remove, first, second } = setup();
    queue.enqueue(first);
    expect(queue.isHidden(first.id)).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    queue.enqueue(second);
    expect(queue.count()).toBe(2);
    expect(queue.latest()).toBe(second);
    await vi.advanceTimersByTimeAsync(3999);
    expect(remove).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(remove.mock.calls).toEqual([[first]]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(remove.mock.calls).toEqual([[first], [second]]);
  });

  it('只復原最新一筆，提早送出其餘待刪項目', async () => {
    const { queue, remove, first, second } = setup();
    queue.enqueue(first);
    queue.enqueue(second);
    queue.undoLatest();
    expect(queue.isHidden(second.id)).toBe(false);
    await queue.flush();
    expect(remove.mock.calls).toEqual([[first]]);
    expect(queue.count()).toBe(0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(remove.mock.calls).toEqual([[first]]);
  });

  it('同步更新或移除紀錄時取消待刪', async () => {
    const { queue, remove, first, second, logs } = setup();
    queue.enqueue(first);
    queue.enqueue(second);
    logs.splice(0, 2, { ...first, updatedAt: '2025-11-02' });
    queue.reconcile();
    expect(queue.isHidden(first.id)).toBe(false);
    expect(queue.isHidden(second.id)).toBe(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(remove).not.toHaveBeenCalled();
  });
});
