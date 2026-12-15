/**
 * v2.67.0：Memo 的復原／重做與計算機帶入的數字解析（docs/SDD_memos.md §5.7、§6.3）。
 */
import { describe, expect, it } from 'vitest';
import { MemoEditHistory } from '../shared/memoHistory';
import { parseMemoNumber } from '../shared/memo';

const st = (value: string, caret = value.length) => ({ value, selStart: caret, selEnd: caret });

describe('MemoEditHistory', () => {
  it('動作各自一步；復原回到動作前的內容與游標，重做回到動作後', () => {
    const h = new MemoEditHistory();
    h.record(st('a'), 'action', 0);
    h.record(st('ab'), 'action', 10);
    expect(h.undo(st('abc'))).toEqual(st('ab'));
    expect(h.undo(st('ab'))).toEqual(st('a'));
    expect(h.undo(st('a'))).toBeNull();
    expect(h.redo(st('a'))).toEqual(st('ab'));
    expect(h.redo(st('ab'))).toEqual(st('abc'));
    expect(h.canRedo).toBe(false);
  });

  it('連續打字合併成一步；間隔太久或中間有動作就分開', () => {
    const h = new MemoEditHistory({ coalesceMs: 1000 });
    h.record(st(''), 'typing', 0);
    h.record(st('a'), 'typing', 200);
    h.record(st('ab'), 'typing', 400);
    h.record(st('abc'), 'typing', 3000); // 停頓後新的一步
    expect(h.undo(st('abcd'))).toEqual(st('abc'));
    expect(h.undo(st('abc'))).toEqual(st(''));
    expect(h.canUndo).toBe(false);

    const h2 = new MemoEditHistory();
    h2.record(st(''), 'typing', 0);
    h2.record(st('a'), 'action', 100);
    h2.record(st('a\n- '), 'typing', 200);
    expect(h2.undo(st('a\n- x'))).toEqual(st('a\n- '));
    expect(h2.undo(st('a\n- '))).toEqual(st('a'));
    expect(h2.undo(st('a'))).toEqual(st(''));
  });

  it('breakCoalescing 之後的打字是新的一步', () => {
    const h = new MemoEditHistory();
    h.record(st(''), 'typing', 0);
    h.breakCoalescing();
    h.record(st('a'), 'typing', 10);
    expect(h.undo(st('ab'))).toEqual(st('a'));
  });

  it('新的修改清空重做；相同內容不重複記；超過上限丟掉最舊的', () => {
    const h = new MemoEditHistory({ limit: 2 });
    h.record(st('1'), 'action', 0);
    h.undo(st('2'));
    expect(h.canRedo).toBe(true);
    h.record(st('1'), 'action', 1);
    expect(h.canRedo).toBe(false);
    h.record(st('1'), 'action', 2); // 和上一步一樣
    h.record(st('2'), 'action', 3);
    h.record(st('3'), 'action', 4);
    expect(h.undo(st('4'))).toEqual(st('3'));
    expect(h.undo(st('3'))).toEqual(st('2'));
    expect(h.undo(st('2'))).toBeNull();
  });
});

describe('parseMemoNumber', () => {
  it('接受千分位、$、NT$、元與小數、負數', () => {
    expect(parseMemoNumber('24,000')).toBe(24000);
    expect(parseMemoNumber(' NT$1,234.5 ')).toBe(1234.5);
    expect(parseMemoNumber('$-3')).toBe(-3);
    expect(parseMemoNumber('800元')).toBe(800);
  });
  it('不是數字時回傳 null', () => {
    expect(parseMemoNumber('')).toBeNull();
    expect(parseMemoNumber('住宿')).toBeNull();
    expect(parseMemoNumber('1+2')).toBeNull();
  });
});
