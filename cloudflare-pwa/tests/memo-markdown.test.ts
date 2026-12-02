/**
 * v2.8.0：Memo 的輕量 Markdown（docs/SDD_memos.md §5）。
 */
import { describe, expect, it } from 'vitest';
import {
  continueListOnEnter,
  indentLines,
  renderMemoInline,
  renderMemoMarkdown,
  safeMemoUrl,
  toggleTaskAt,
} from '../shared/memoMarkdown';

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
