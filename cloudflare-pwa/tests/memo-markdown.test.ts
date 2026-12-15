/**
 * v2.8.0：Memo 的輕量 Markdown（docs/SDD_memos.md §5）。
 */
import { describe, expect, it } from 'vitest';
import {
  insertMemoLink,
  linkOnPaste,
  adjacentTableCell,
  getListItemText,
  getTableCellText,
  insertListItemAfter,
  removeMemoLine,
  setListItemText,
  setTableCellText,
  addTableColumn,
  addTableRow,
  continueListOnEnter,
  insertHorizontalRule,
  insertTableTemplate,
  moveMemoItem,
  tableCellCaret,
  indentLines,
  renderMemoInline,
  renderMemoMarkdown,
  safeMemoUrl,
  toggleTaskAt,
} from '../shared/memoMarkdown';
import { memoDisplayTitle, memoPreviewLines } from '../shared/memo';

const md = (s: string, opts = {}) => renderMemoMarkdown(s, opts);

describe('Memo Markdown：區塊', () => {
  it('# 是大標，## 與 ### 是可折疊區塊，內容到下一個同級或更高級標題為止', () => {
    const html = md('# 日本行程\n## Day 1\n- 上野\n### 午餐\n拉麵\n## Day 2\n鎌倉');
    expect(html).toBe(
      '<h1 class="md-h1">日本行程</h1>' +
        '<details class="md-fold md-fold-2" data-fold="0" open><summary class="md-h2">Day 1</summary><div class="md-fold-body">' +
        '<ul><li>上野</li></ul>' +
        '<details class="md-fold md-fold-3" data-fold="1" open><summary class="md-h3">午餐</summary><div class="md-fold-body">' +
        '<p>拉麵</p></div></details></div></details>' +
        '<details class="md-fold md-fold-2" data-fold="2" open><summary class="md-h2">Day 2</summary><div class="md-fold-body">' +
        '<p>鎌倉</p></div></details>'
    );
  });

  it('標題結尾 ` >` 預設收合；這台裝置切換過的標題狀態相反', () => {
    const src = '## 預算 >\n- 住宿\n## 行程\n- 東京';
    expect(md(src)).toContain('<details class="md-fold md-fold-2" data-fold="0"><summary class="md-h2">預算</summary>');
    expect(md(src)).toContain('data-fold="1" open>');
    const toggled = md(src, { toggledFolds: new Set([0, 1]) });
    expect(toggled).toContain('data-fold="0" open>');
    expect(toggled).toContain('data-fold="1"><summary');
  });

  it('項目符號、編號（含中文頓號與起始數字）與巢狀清單', () => {
    expect(md('- A\n  - A1\n  - A2\n- B')).toBe('<ul><li>A<ul><li>A1</li><li>A2</li></ul></li><li>B</li></ul>');
    expect(md('1. 一\n2. 二')).toBe('<ol><li>一</li><li>二</li></ol>');
    expect(md('1、一\n2、二')).toBe('<ol><li>一</li><li>二</li></ol>');
    expect(md('3. 三\n4. 四')).toBe('<ol start="3"><li>三</li><li>四</li></ol>');
    expect(md('- 符號\n1. 編號')).toBe('<ul><li>符號</li></ul><ol><li>編號</li></ol>');
  });

  it('待辦勾選框帶行號；唯讀時停用', () => {
    const html = md('標題\n- [ ] 買 Suica\n- [x] 訂機票');
    expect(html).toContain('<li class="md-task"><label><input type="checkbox" data-task-line="1"><span>買 Suica</span></label>');
    expect(html).toContain('<li class="md-task done"><label><input type="checkbox" data-task-line="2" checked><span>訂機票</span></label>');
    expect(md('- [ ] a', { interactiveTasks: false })).toContain('data-task-line="0" disabled>');
  });

  it('引言、分隔線、段落換行', () => {
    expect(md('> 第一行\n> 第二行')).toBe('<blockquote>第一行<br>第二行</blockquote>');
    expect(md('a\n---\nb')).toBe('<p>a</p><hr><p>b</p>');
    expect(md('第一行\n第二行\n\n新段落')).toBe('<p>第一行<br>第二行</p><p>新段落</p>');
  });
});

describe('Memo Markdown：行內', () => {
  it('粗體、斜體、刪除線、代碼', () => {
    expect(renderMemoInline('**粗** *斜* ~~刪~~ `a*b*`')).toBe('<strong>粗</strong> <em>斜</em> <del>刪</del> <code>a*b*</code>');
    expect(renderMemoInline('2*3*4 不是斜體')).toBe('2*3*4 不是斜體');
  });

  it('連結與自動連結', () => {
    expect(renderMemoInline('[官網](https://example.com/a?b=1&c=2)')).toBe(
      '<a href="https://example.com/a?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">官網</a>'
    );
    expect(renderMemoInline('看 https://example.com/x。')).toBe(
      '看 <a href="https://example.com/x" target="_blank" rel="noopener noreferrer">https://example.com/x</a>。'
    );
  });
});

describe('Memo Markdown：安全性', () => {
  const cases = [
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '<details open><summary>x</summary></details>',
    '"><svg onload=alert(1)>',
  ];
  it.each(cases)('原始 HTML 一律當文字：%s', (payload) => {
    const html = md(`${payload}\n- ${payload}\n## ${payload}\n> ${payload}`);
    expect(html).not.toMatch(/<(script|img|svg)/i);
    expect(html).not.toMatch(/<details open><summary>x/);
    expect(html).toContain('&lt;');
  });

  it.each(['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,<b>x</b>', 'vbscript:x', '//evil.com', '/relative'])(
    '不安全的網址不產生連結：%s',
    (url) => {
      expect(safeMemoUrl(url)).toBeNull();
      expect(renderMemoInline(`[點我](${url})`)).not.toContain('<a ');
    }
  );

  it('連結文字與網址中的引號被跳脫', () => {
    const html = renderMemoInline('[a"b](https://example.com/"onmouseover="x)');
    expect(html).not.toContain('"onmouseover="');
  });
});

describe('Memo 編輯輔助', () => {
  it('toggleTaskAt 只改目標行', () => {
    const src = '- [ ] a\n- [x] b\n- c';
    expect(toggleTaskAt(src, 0)).toBe('- [x] a\n- [x] b\n- c');
    expect(toggleTaskAt(src, 1)).toBe('- [ ] a\n- [ ] b\n- c');
    expect(toggleTaskAt(src, 2)).toBe(src);
    expect(toggleTaskAt(src, 9)).toBe(src);
  });

  it('清單行按 Enter 補上下一個前綴；空項目按 Enter 結束清單', () => {
    const at = (v: string) => continueListOnEnter(v, v.length);
    expect(at('- 牛奶')).toEqual({ value: '- 牛奶\n- ', caret: 7 });
    expect(at('1. 一')).toEqual({ value: '1. 一\n2. ', caret: 8 });
    expect(at('9、九')).toEqual({ value: '9、九\n10、', caret: 7 });
    expect(at('  - [x] 已買')).toEqual({ value: '  - [x] 已買\n  - [ ] ', caret: 19 });
    expect(at('a\n- ')).toEqual({ value: 'a\n', caret: 2 });
    expect(at('一般文字')).toBeNull();
  });

  it('縮排與取消縮排', () => {
    expect(indentLines('- a\n- b', 0, 0, false)).toEqual({ value: '  - a\n- b', caret: 2, selEnd: 2 });
    expect(indentLines('  - a\n  - b', 0, 9, true).value).toBe('- a\n- b');
  });
});

describe('v2.66.0 分隔線', () => {
  it('接受 ---、***、___ 與中間有空白的寫法；折疊區塊內的分隔線帶層級 class', () => {
    expect(md('a\n___\nb')).toBe('<p>a</p><hr><p>b</p>');
    expect(md('- - -')).toBe('<hr>');
    expect(md('## A\nx\n---\n### B\n***')).toContain('<hr class="md-hr-d1">');
    expect(md('## A\n### B\n***')).toContain('<hr class="md-hr-d2">');
  });

  it('分隔線不會被清單延續，也不會當成標題或摘要', () => {
    expect(continueListOnEnter('- - -', 5)).toBeNull();
    expect(memoDisplayTitle({ title: '', body: '---\n內容' })).toBe('內容');
  });

  it('快捷列插入獨立一行的 ---', () => {
    expect(insertHorizontalRule('abc', 3)).toEqual({ value: 'abc\n---\n', caret: 8 });
    expect(insertHorizontalRule('abc\n\nxyz', 4)).toEqual({ value: 'abc\n---\nxyz', caret: 8 });
  });
});

describe('v2.66.0 表格', () => {
  const src = '| 品項 | 金額 |\n| :--- | ---: |\n| 住宿 | 24,000 |';

  it('有分隔列時第一列是表頭，對齊方式、儲存格行號與加欄／加列按鈕', () => {
    const html = md(src);
    expect(html).toContain('<thead><tr><th class="md-al-left" data-cell="0:0">品項</th><th class="md-al-right" data-cell="0:1">金額</th></tr></thead>');
    expect(html).toContain('<td class="md-al-right" data-cell="2:1">24,000</td>');
    expect(html).toContain('data-table-add="col" data-table-line="0"');
    expect(html).toContain('data-table-add="row" data-table-line="0"');
  });

  it('唯讀時沒有「+」；沒有分隔列時全部是內容列；欄數不足補空格', () => {
    const ro = md(src, { interactiveTasks: false });
    expect(ro).not.toContain('data-table-add');
    const html = md('| a | b |\n| c |');
    expect(html).not.toContain('<thead>');
    expect(html).toContain('<td data-cell="1:1"></td>');
  });

  it('儲存格內套用行內語法並跳脫 HTML，\\| 是文字', () => {
    const html = md('| **粗** | <img onerror=x> | a\\|b |');
    expect(html).toContain('<strong>粗</strong>');
    expect(html).toContain('&lt;img onerror=x&gt;');
    expect(html).not.toContain('<img');
    expect(html).toContain('>a|b<');
  });

  it('表格前後的段落與清單正確結束', () => {
    expect(md('前言\n| a |\n後記')).toMatch(/^<p>前言<\/p><div class="md-table-wrap".*<\/div><p>後記<\/p>$/);
    expect(md('- x\n| a |')).toMatch(/^<ul><li>x<\/li><\/ul><div class="md-table-wrap"/);
  });

  it('addTableRow 在表格最後加空白列；addTableColumn 每列補一欄、分隔列補 ---', () => {
    const body = `前言\n${src}\n後記`;
    expect(addTableRow(body, 1)).toBe(`前言\n${src}\n|  |  |\n後記`);
    expect(addTableColumn(body, 1)).toBe('前言\n| 品項 | 金額 |  |\n| :--- | ---: | --- |\n| 住宿 | 24,000 |  |\n後記');
    expect(addTableColumn('| a | b |\n| c |', 0)).toBe('| a | b |  |\n| c |  |  |');
    // 行號不是表格開頭（內容已變動）時不改
    expect(addTableRow(body, 2)).toBe(body);
    expect(addTableRow(body, 0)).toBe(body);
  });

  it('tableCellCaret 指向儲存格內容結尾，空白格在 "| " 之後', () => {
    const body = '標題\n| 品項 | 金額 |\n|  |  |';
    expect(body.slice(0, tableCellCaret(body, 1, 1))).toBe('標題\n| 品項 | 金額');
    expect(body.slice(0, tableCellCaret(body, 2, 1))).toBe('標題\n| 品項 | 金額 |\n|  | ');
    expect(tableCellCaret(body, 1, 5)).toBe('標題\n| 品項 | 金額 |'.length);
  });

  it('快捷列插入範本並選取「項目」', () => {
    const r = insertTableTemplate('abc', 3);
    expect(r.value).toBe('abc\n| 項目 | 內容 |\n| --- | --- |\n|  |  |');
    expect(r.value.slice(r.caret, r.selEnd)).toBe('項目');
    expect(insertTableTemplate('', 0).value).toBe('| 項目 | 內容 |\n| --- | --- |\n|  |  |');
    // 游標在一行中間也不會把那行切開
    expect(insertTableTemplate('abc\nxyz', 1).value).toBe('abc\n| 項目 | 內容 |\n| --- | --- |\n|  |  |\nxyz');
    expect(insertTableTemplate('abc\n\nxyz', 4).value).toBe('abc\n| 項目 | 內容 |\n| --- | --- |\n|  |  |\nxyz');
  });

  it('表格列行尾按 Enter 補一列；空白列按 Enter 結束表格', () => {
    const v = '| a | b |\n| --- | --- |\n| 1 | 2 |';
    const r = continueListOnEnter(v, v.length)!;
    expect(r.value).toBe(`${v}\n|  |  |`);
    expect(r.value.slice(0, r.caret)).toBe(`${v}\n| `);
    const end = continueListOnEnter(r.value, r.value.length)!;
    expect(end.value).toBe(`${v}\n`);
    // 游標不在行尾時照一般換行
    expect(continueListOnEnter(v, 3)).toBeNull();
  });

  it('列表摘要與標題把表格列變成文字、略過分隔列', () => {
    const lines = memoPreviewLines({ title: 'T', body: src }, 3);
    expect(lines).toEqual([
      { kind: 'text', text: '品項 · 金額' },
      { kind: 'text', text: '住宿 · 24,000' },
    ]);
    expect(memoDisplayTitle({ title: '', body: src })).toBe('品項 · 金額');
  });
});

describe('v2.66.0 項目上移／下移', () => {
  const up = (v: string, line: number) => {
    const caret = v.split('\n').slice(0, line).join('\n').length + (line ? 1 : 0) + 3;
    return moveMemoItem(v, caret, 'up');
  };

  it('編號清單只換內容，編號留在原位', () => {
    expect(up('1. A\n2. B\n3. C', 1)!.value).toBe('1. B\n2. A\n3. C');
    expect(moveMemoItem('1. A\n2. B\n3. C', 1, 'down')!.value).toBe('1. B\n2. A\n3. C');
    expect(up('1、甲\n2、乙', 1)!.value).toBe('1、乙\n2、甲');
  });

  it('項目符號與待辦', () => {
    expect(up('* 1\n* 2', 1)!.value).toBe('* 2\n* 1');
    expect(up('- [x] a\n- [ ] b', 1)!.value).toBe('- [ ] b\n- [x] a');
  });

  it('游標跟著被移動的項目', () => {
    const v = '1. A\n2. B';
    const r = moveMemoItem(v, v.length, 'up')!;
    expect(r.value.slice(0, r.caret)).toBe('1. B');
    const d = moveMemoItem(v, 4, 'down')!;
    expect(d.value.slice(0, d.caret)).toBe('1. B\n2. A');
  });

  it('子項目跟著父項目移動；只和同一層互換', () => {
    const v = '- A\n  - a1\n- B\n  - b1';
    expect(up(v, 2)!.value).toBe('- B\n  - b1\n- A\n  - a1');
    expect(moveMemoItem(v, 0, 'down')!.value).toBe('- B\n  - b1\n- A\n  - a1');
    // 子項目在第一個時不能往上跳出父項目
    expect(up(v, 1)).toBeNull();
    expect(up('- A\n  - a1\n  - a2', 2)!.value).toBe('- A\n  - a2\n  - a1');
  });

  it('碰到空行、清單第一項或最後一項時不動', () => {
    expect(up('- A\n\n- B', 2)).toBeNull();
    expect(moveMemoItem('- A\n- B', 0, 'up')).toBeNull();
    expect(moveMemoItem('- A\n- B', 5, 'down')).toBeNull();
  });

  it('表格列互換，但不跨過分隔列；一般文字整行互換', () => {
    const t = '| h |\n| --- |\n| 1 |\n| 2 |';
    expect(moveMemoItem(t, t.length, 'up')!.value).toBe('| h |\n| --- |\n| 2 |\n| 1 |');
    expect(moveMemoItem(t, t.indexOf('| 1'), 'up')).toBeNull();
    expect(moveMemoItem('甲\n乙', 3, 'up')!.value).toBe('乙\n甲');
  });
});

describe('v2.68.0 檢視畫面直接編輯', () => {
  it('editableItems：項目帶 data-line、文字包在 .md-li-text；待辦勾選框和文字分開', () => {
    const html = md('- a\n- [x] b', { editableItems: true });
    expect(html).toContain('<li data-line="0"><span class="md-li-text">a</span>');
    expect(html).toContain('<li class="md-task done" data-line="1"><div class="md-task-row"><label class="md-task-box"><input type="checkbox" data-task-line="1" checked aria-label="b"></label><span class="md-li-text">b</span></div>');
    // 沒開時輸出不變
    expect(md('- a')).toBe('<ul><li>a</li></ul>');
  });

  it('讀寫清單項目文字，前綴與勾選狀態不變', () => {
    const src = '前言\n  1. 一\n- [x] 完成';
    expect(getListItemText(src, 1)).toBe('一');
    expect(getListItemText(src, 0)).toBeNull();
    expect(getListItemText('- - -', 0)).toBeNull();
    expect(setListItemText(src, 1, '壹\n貳')).toBe('前言\n  1. 壹 貳\n- [x] 完成');
    expect(setListItemText(src, 2, '改')).toBe('前言\n  1. 一\n- [x] 改');
    expect(setListItemText(src, 0, 'x')).toBe(src);
  });

  it('新增下一項：放在子項目之後，編號 +1、待辦未勾選', () => {
    expect(insertListItemAfter('1. A\n2. B', 0)).toEqual({ value: '1. A\n2. \n2. B', line: 1 });
    expect(insertListItemAfter('- [x] A\n  - a1\n- B', 0, '新')).toEqual({ value: '- [x] A\n  - a1\n- [ ] 新\n- B', line: 2 });
    expect(insertListItemAfter('3、甲', 0)!.value).toBe('3、甲\n4、');
    expect(insertListItemAfter('文字', 0)).toBeNull();
    expect(removeMemoLine('a\nb\nc', 1)).toBe('a\nc');
  });

  it('讀寫儲存格：| 自動跳脫、欄數補齊，分隔列不能改', () => {
    const t = '| a | b |\n| --- | --- |\n| 1 |';
    expect(getTableCellText(t, 0, 1)).toBe('b');
    expect(getTableCellText(t, 1, 0)).toBeNull();
    expect(getTableCellText('| a\\|b |', 0, 0)).toBe('a|b');
    expect(setTableCellText(t, 2, 1, 'x|y')).toBe('| a | b |\n| --- | --- |\n| 1 | x\\|y |');
    expect(setTableCellText(t, 1, 0, 'x')).toBe(t);
    // 寫回去再讀出來一樣
    expect(getTableCellText(setTableCellText(t, 2, 0, 'p|q'), 2, 0)).toBe('p|q');
  });

  it('下一格：往右換列、往左、往下，略過分隔列', () => {
    const t = '| a | b |\n| --- | --- |\n| 1 | 2 |';
    expect(adjacentTableCell(t, 0, 0, 'next')).toEqual({ line: 0, col: 1 });
    expect(adjacentTableCell(t, 0, 1, 'next')).toEqual({ line: 2, col: 0 });
    expect(adjacentTableCell(t, 2, 1, 'next')).toBeNull();
    expect(adjacentTableCell(t, 2, 0, 'prev')).toEqual({ line: 0, col: 1 });
    expect(adjacentTableCell(t, 0, 1, 'down')).toEqual({ line: 2, col: 1 });
    expect(adjacentTableCell(t, 2, 1, 'down')).toBeNull();
  });
});

describe('v2.69.0 超連結', () => {
  it('🔗 把選取的文字包起來並選取網址位置；沒選取時插入範本', () => {
    const r = insertMemoLink('看官網', 1, 3);
    expect(r.value).toBe('看[官網](https://)');
    expect(r.value.slice(r.caret, r.selEnd)).toBe('https://');
    const empty = insertMemoLink('ab', 1, 1);
    expect(empty.value).toBe('a[連結文字](https://)b');
  });

  it('選取的是網址時，網址放進括號、選取「連結文字」', () => {
    const r = insertMemoLink('x https://a.com/p y', 2, 17);
    expect(r.value).toBe('x [連結文字](https://a.com/p) y');
    expect(r.value.slice(r.caret, r.selEnd)).toBe('連結文字');
  });

  it('選取文字後貼上網址自動變成連結，渲染成安全的 <a>', () => {
    const r = linkOnPaste('訂房網站', 0, 2, ' https://booking.example/x?a=1 ')!;
    expect(r.value).toBe('[訂房](https://booking.example/x?a=1)網站');
    expect(r.caret).toBe('[訂房](https://booking.example/x?a=1)'.length);
    expect(md(r.value)).toContain('<a href="https://booking.example/x?a=1" target="_blank" rel="noopener noreferrer">訂房</a>');
  });

  it('不符合時照一般貼上：沒選取、貼的不是網址或不安全、選取跨行或本身是網址／連結', () => {
    expect(linkOnPaste('abc', 1, 1, 'https://a.com')).toBeNull();
    expect(linkOnPaste('abc', 0, 3, '一般文字')).toBeNull();
    expect(linkOnPaste('abc', 0, 3, 'javascript:alert(1)')).toBeNull();
    expect(linkOnPaste('a\nb', 0, 3, 'https://a.com')).toBeNull();
    expect(linkOnPaste('https://old.com', 0, 15, 'https://a.com')).toBeNull();
    expect(linkOnPaste('[x](https://o.com)', 0, 18, 'https://a.com')).toBeNull();
  });
});
