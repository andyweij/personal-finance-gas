/**
 * v2.67.0: Memo 內文的「復原／重做」（docs/SDD_memos.md §5.7）。
 *
 * 快捷列、清單延續、表格「+」等功能會用程式改寫 textarea 的內容，瀏覽器內建的 Ctrl+Z
 * 在這之後就失效了，所以由這裡統一記錄。純資料結構、不碰 DOM，方便測試。
 *
 * - 連續打字（同一種動作、間隔不到 coalesceMs）合併成一步，不會一個字一個字退回。
 * - 快捷列、Enter 延續、表格「+」、勾選待辦等「動作」每次都是獨立的一步。
 * - 做了新的修改後，重做紀錄清空。
 */

export interface MemoHistoryState {
  value: string;
  selStart: number;
  selEnd: number;
}

export type MemoHistoryKind = 'typing' | 'action';

export interface MemoHistoryOptions {
  /** 最多保留幾步（預設 100） */
  limit?: number;
  /** 連續打字間隔少於這個毫秒數就合併成一步（預設 1000） */
  coalesceMs?: number;
}

export class MemoEditHistory {
  private undoStack: MemoHistoryState[] = [];
  private redoStack: MemoHistoryState[] = [];
  private lastKind: MemoHistoryKind | null = null;
  private lastAt = 0;
  private readonly limit: number;
  private readonly coalesceMs: number;

  constructor(opts: MemoHistoryOptions = {}) {
    this.limit = Math.max(1, opts.limit ?? 100);
    this.coalesceMs = opts.coalesceMs ?? 1000;
  }

  /**
   * 修改「之前」呼叫，記下修改前的狀態。
   * 打字時若和上一步都是打字且間隔夠短，就併入上一步（不另外記）。
   */
  record(before: MemoHistoryState, kind: MemoHistoryKind, now = Date.now()): void {
    const merge =
      kind === 'typing' &&
      this.lastKind === 'typing' &&
      this.undoStack.length > 0 &&
      now - this.lastAt < this.coalesceMs;
    this.lastKind = kind;
    this.lastAt = now;
    this.redoStack = [];
    if (merge) return;
    const top = this.undoStack[this.undoStack.length - 1];
    if (top && top.value === before.value) return;
    this.undoStack.push({ ...before });
    if (this.undoStack.length > this.limit) this.undoStack.shift();
  }

  /** 退回上一步；current 是目前狀態（會放進重做紀錄）。沒有可以退回的就回傳 null */
  undo(current: MemoHistoryState): MemoHistoryState | null {
    const prev = this.undoStack.pop();
    if (!prev) return null;
    this.redoStack.push({ ...current });
    this.lastKind = null;
    return prev;
  }

  /** 重做；沒有可以重做的就回傳 null */
  redo(current: MemoHistoryState): MemoHistoryState | null {
    const next = this.redoStack.pop();
    if (!next) return null;
    this.undoStack.push({ ...current });
    this.lastKind = null;
    return next;
  }

  /** 打斷打字合併（例如移動游標、切換模式後），下一次打字算新的一步 */
  breakCoalescing(): void {
    this.lastKind = null;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }
}
