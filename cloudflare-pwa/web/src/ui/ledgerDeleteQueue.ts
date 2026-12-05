import type { CashFlowLog } from '../../../shared/types';

export function createLedgerDeleteQueue(
  currentLogs: () => CashFlowLog[],
  remove: (log: CashFlowLog) => Promise<void>,
  refresh: () => void,
  failed: (error: unknown) => void
) {
  const pending = new Map<string, { log: CashFlowLog; timer: ReturnType<typeof setTimeout> }>();
  const committing = new Set<string>();

  function take(id: string) {
    const entry = pending.get(id);
    if (entry) {
      clearTimeout(entry.timer);
      pending.delete(id);
    }
    return entry;
  }

  function reconcile() {
    if (!pending.size) return;
    const current = new Map(currentLogs().map((log) => [log.id, log]));
    for (const { log } of pending.values()) {
      const latest = current.get(log.id);
      if (!latest || latest.deletedAt || latest.version !== log.version || latest.updatedAt !== log.updatedAt) {
        take(log.id);
      }
    }
  }

  async function commit(id: string) {
    reconcile();
    const entry = take(id);
    if (!entry) {
      refresh();
      return;
    }
    committing.add(id);
    refresh();
    try {
      await remove(entry.log);
    } catch (error) {
      failed(error);
    } finally {
      committing.delete(id);
      refresh();
    }
  }

  return {
    reconcile,
    enqueue(log: CashFlowLog) {
      if (pending.has(log.id) || committing.has(log.id)) return;
      pending.set(log.id, { log, timer: setTimeout(() => void commit(log.id), 5000) });
      refresh();
    },
    isHidden: (id: string) => pending.has(id) || committing.has(id),
    latest: () => [...pending.values()].at(-1)?.log,
    count: () => pending.size,
    undoLatest() {
      const latest = [...pending.keys()].at(-1);
      if (latest && take(latest)) refresh();
    },
    async flush() {
      await Promise.all([...pending.keys()].map(commit));
    },
  };
}
