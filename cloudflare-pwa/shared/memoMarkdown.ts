/**
 * v2.8.0: Memo 的輕量 Markdown（規格見 docs/SDD_memos.md §5）。
 *
 * 安全性：每一段文字都先跳脫 HTML，再套用規則；規則只會產生白名單標籤，
 * 連結只接受 http / https / mailto。原始 HTML 一律當成文字顯示。
 * 純函式、不碰 DOM，伺服器與前端都能用，也方便測試。
 */

export interface MemoRenderOptions {
  /**
   * 這台裝置上使用者手動切換過的折疊標題（以「第幾個可折疊標題」計，從 0 開始）。
   * 在這個集合裡的標題，狀態與預設相反（預設展開的變收合，標題結尾有 ` >` 的變展開）。
   */
  toggledFolds?: ReadonlySet<number>;
  /** 待辦勾選框是否可以點（唯讀檢視時傳 false） */
  interactiveTasks?: boolean;
  /**
   * v2.68.0: 檢視畫面可以直接編輯清單項目（Memo 頁、非唯讀時傳 true）。
   * 每個項目帶 `data-line`，文字包在 `.md-li-text`；待辦的勾選框和文字分開，點文字是編輯、點勾選框是勾選。
   */
  editableItems?: boolean;
}

const MAX_LIST_DEPTH = 4;

export function escapeMemoHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function unescapeHtml(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

/** 只允許 http / https / mailto；其他（javascript:、data:、相對路徑…）回傳 null */
export function safeMemoUrl(raw: string): string | null {
  const s = raw.trim();
  if (!/^(https?:\/\/|mailto:)/i.test(s)) return null;
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:' && u.protocol !== 'mailto:') return null;
    return u.href;
  } catch {
    return null;
  }
}

function linkHtml(url: string, textHtml: string): string {
  return `<a href="${escapeMemoHtml(url)}" target="_blank" rel="noopener noreferrer">${textHtml}</a>`;
}

/** 行內語法：`代碼`、[文字](網址)、純網址、**粗體**、~~刪除線~~、*斜體* */
export function renderMemoInline(raw: string): string {
  const tokens: string[] = [];
  const hold = (html: string) => `\u0000${tokens.push(html) - 1}\u0000`;
  let s = raw.replace(/\u0000/g, '');

  // 1. 代碼：內部不再套用任何規則
  s = s.replace(/`([^`\n]+)`/g, (_m, code: string) => hold(`<code>${escapeMemoHtml(code)}</code>`));
  // 2. [文字](網址)
  s = s.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (m, text: string, url: string) => {
    const safe = safeMemoUrl(url);
    return safe ? hold(linkHtml(safe, renderMemoInline(text))) : m;
  });
  // 3. 純網址（結尾的標點不算在網址裡）
  s = s.replace(/https?:\/\/[^\s<>"'\u0000]+/g, (m) => {
    const trimmed = m.replace(/[.,;:!?，。；：！？）)」』]+$/, '');
    const rest = m.slice(trimmed.length);
    const safe = safeMemoUrl(trimmed);
    return safe ? hold(linkHtml(safe, escapeMemoHtml(trimmed))) + rest : m;
  });

  s = escapeMemoHtml(s);
  s = s.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/~~([^~\n]+?)~~/g, '<del>$1</del>');
  s = s.replace(/(^|[^*\w])\*([^*\s][^*\n]*?)\*(?![*\w])/g, '$1<em>$2</em>');
  return s.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => tokens[Number(i)] ?? '');
}

const LIST_RE = /^(\s*)([-*]\s+|\d+\.\s+|\d+、\s*)(.*)$/;
const TASK_RE = /^\[([ xX])\]\s+(.*)$/;
const HEADING_RE = /^(#{1,3})\s+(.+?)\s*$/;
/** `---`、`***`、`___`，中間可以有空白（`- - -`） */
export const MEMO_HR_RE = /^\s*(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/;
const HR_RE = MEMO_HR_RE;
/** 表格列：去掉縮排後以 `|` 開頭 */
const TABLE_ROW_RE = /^\s*\|/;
const TABLE_SEP_CELL_RE = /^:?-+:?$/;
const QUOTE_RE = /^\s*>\s?(.*)$/;

function indentOf(ws: string): number {
  const width = ws.replace(/\t/g, '  ').length;
  return Math.min(MAX_LIST_DEPTH - 1, Math.floor(width / 2));
}

interface OpenList {
  tag: 'ul' | 'ol';
  depth: number;
}

/** 把 memo 內文轉成安全的 HTML */
export function renderMemoMarkdown(src: string, opts: MemoRenderOptions = {}): string {
  const toggled = opts.toggledFolds ?? new Set<number>();
  const interactive = opts.interactiveTasks !== false;
  const editable = opts.editableItems === true;
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  let skipUntil = 0; // 表格一次吃掉多行
  const out: string[] = [];
  const sections: number[] = []; // 目前開著的折疊區塊層級（2 或 3）
  const lists: OpenList[] = [];
  let paragraph: string[] = [];
  let quote: string[] = [];
  let foldIndex = 0;

  const closeParagraph = () => {
    if (paragraph.length) out.push(`<p>${paragraph.join('<br>')}</p>`);
    paragraph = [];
  };
  const closeQuote = () => {
    if (quote.length) out.push(`<blockquote>${quote.join('<br>')}</blockquote>`);
    quote = [];
  };
  const closeListsTo = (depth: number) => {
    while (lists.length && lists[lists.length - 1].depth >= depth) {
      out.push(`</li></${lists.pop()!.tag}>`);
    }
  };
  const closeBlocks = () => {
    closeParagraph();
    closeQuote();
    closeListsTo(0);
  };

  lines.forEach((line, lineIndex) => {
    if (lineIndex < skipUntil) return;
    const heading = line.match(HEADING_RE);
    if (heading) {
      closeBlocks();
      const level = heading[1].length;
      while (sections.length && sections[sections.length - 1] >= level) {
        sections.pop();
        out.push('</div></details>');
      }
      let text = heading[2];
      if (level === 1) {
        out.push(`<h1 class="md-h1">${renderMemoInline(text)}</h1>`);
        return;
      }
      const collapsedByDefault = /\s>$/.test(text) || text === '>';
      if (collapsedByDefault) text = text.replace(/\s*>$/, '');
      const idx = foldIndex++;
      const open = collapsedByDefault === toggled.has(idx);
      out.push(
        `<details class="md-fold md-fold-${level}" data-fold="${idx}"${open ? ' open' : ''}>` +
          `<summary class="md-h${level}">${renderMemoInline(text) || '&nbsp;'}</summary><div class="md-fold-body">`
      );
      sections.push(level);
      return;
    }

    if (HR_RE.test(line)) {
      closeBlocks();
      // 折疊區塊內的分隔線往左延伸，抵銷內容縮排，畫成完整的一條
      out.push(sections.length ? `<hr class="md-hr-d${sections.length}">` : '<hr>');
      return;
    }

    if (TABLE_ROW_RE.test(line)) {
      closeBlocks();
      const end = tableEnd(lines, lineIndex);
      out.push(renderTable(lines, lineIndex, end, interactive));
      skipUntil = end;
      return;
    }

    const list = line.match(LIST_RE);
    if (list) {
      closeParagraph();
      closeQuote();
      const depth = Math.min(indentOf(list[1]), lists.length);
      const ordered = /\d/.test(list[2]);
      const tag: OpenList['tag'] = ordered ? 'ol' : 'ul';
      closeListsTo(depth + 1);
      const top = lists[lists.length - 1];
      if (top && top.depth === depth && top.tag !== tag) closeListsTo(depth);
      const current = lists[lists.length - 1];
      if (current && current.depth === depth) {
        out.push('</li>');
      } else {
        const start = ordered ? parseInt(list[2], 10) : 1;
        out.push(ordered && start !== 1 ? `<ol start="${start}">` : `<${tag}>`);
        lists.push({ tag, depth });
      }
      const task = !ordered ? list[3].match(TASK_RE) : null;
      if (editable) {
        const attr = ` data-line="${lineIndex}"`;
        if (task) {
          const done = task[1] !== ' ';
          out.push(
            `<li class="md-task${done ? ' done' : ''}"${attr}><div class="md-task-row"><label class="md-task-box">` +
              `<input type="checkbox" data-task-line="${lineIndex}"${done ? ' checked' : ''}${interactive ? '' : ' disabled'}` +
              ` aria-label="${escapeMemoHtml(task[2])}"></label><span class="md-li-text">${renderMemoInline(task[2])}</span></div>`
          );
        } else {
          out.push(`<li${attr}><span class="md-li-text">${renderMemoInline(list[3])}</span>`);
        }
        return;
      }
      if (task) {
        const done = task[1] !== ' ';
        out.push(
          `<li class="md-task${done ? ' done' : ''}"><label><input type="checkbox" data-task-line="${lineIndex}"` +
            `${done ? ' checked' : ''}${interactive ? '' : ' disabled'}><span>${renderMemoInline(task[2])}</span></label>`
        );
      } else {
        out.push(`<li>${renderMemoInline(list[3])}`);
      }
      return;
    }

    const q = line.match(QUOTE_RE);
    if (q) {
      closeParagraph();
      closeListsTo(0);
      quote.push(renderMemoInline(q[1]));
      return;
    }

    if (!line.trim()) {
      closeBlocks();
      return;
    }

    // 縮排的一般文字接在清單項目後面，當成同一項的延續
    if (lists.length && /^\s+\S/.test(line)) {
      out.push(`<br>${renderMemoInline(line.trim())}`);
      return;
    }
    closeQuote();
    closeListsTo(0);
    paragraph.push(renderMemoInline(line));
  });

  closeBlocks();
  while (sections.length) {
    sections.pop();
    out.push('</div></details>');
  }
  return out.join('');
}


// ---------------------------------------------------------------- 表格（v2.66.0）

/** 從 start 開始連續的表格列，回傳結束行（不含） */
function tableEnd(lines: readonly string[], start: number): number {
  let end = start;
  while (end < lines.length && TABLE_ROW_RE.test(lines[end])) end++;
  return end;
}

/** 把一列拆成儲存格原文（已去頭尾空白，`\|` 保留原樣） */
export function splitTableRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && s[i + 1] === '|') {
      cur += '\\|';
      i++;
    } else if (s[i] === '|') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += s[i];
    }
  }
  cells.push(cur.trim());
  return cells;
}

function isTableSeparator(line: string): boolean {
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every((c) => TABLE_SEP_CELL_RE.test(c));
}

function tableColumnCount(lines: readonly string[], start: number, end: number): number {
  let cols = 1;
  for (let i = start; i < end; i++) {
    if (!isTableSeparator(lines[i])) cols = Math.max(cols, splitTableRow(lines[i]).length);
  }
  return cols;
}

function formatTableRow(indent: string, cells: readonly string[]): string {
  return `${indent}| ${cells.join(' | ')} |`;
}

function renderTable(lines: readonly string[], start: number, end: number, interactive: boolean): string {
  const cols = tableColumnCount(lines, start, end);
  const hasHeader = end - start >= 2 && isTableSeparator(lines[start + 1]) && !isTableSeparator(lines[start]);
  const aligns: string[] = Array(cols).fill('');
  if (hasHeader) {
    splitTableRow(lines[start + 1]).forEach((c, i) => {
      if (i >= cols) return;
      const left = c.startsWith(':');
      const right = c.endsWith(':');
      aligns[i] = left && right ? 'center' : right ? 'right' : left ? 'left' : '';
    });
  }
  const rowHtml = (lineIndex: number, tag: 'th' | 'td') => {
    const cells = splitTableRow(lines[lineIndex]);
    let html = '<tr>';
    for (let c = 0; c < cols; c++) {
      const text = (cells[c] ?? '').replace(/\\\|/g, '|');
      const align = aligns[c] ? ` class="md-al-${aligns[c]}"` : '';
      html += `<${tag}${align} data-cell="${lineIndex}:${c}">${renderMemoInline(text)}</${tag}>`;
    }
    return html + '</tr>';
  };
  let body = '';
  let head = '';
  for (let i = start; i < end; i++) {
    if (hasHeader && i === start) head = `<thead>${rowHtml(i, 'th')}</thead>`;
    else if (isTableSeparator(lines[i])) continue;
    else body += rowHtml(i, 'td');
  }
  const table = `<div class="md-table-scroll"><table class="md-table">${head}${body ? `<tbody>${body}</tbody>` : ''}</table></div>`;
  if (!interactive) return `<div class="md-table-wrap">${table}</div>`;
  return (
    `<div class="md-table-wrap" data-table-line="${start}">${table}` +
    `<button type="button" class="md-table-add md-table-add-col" data-table-add="col" data-table-line="${start}" aria-label="新增一欄" title="新增一欄">+</button>` +
    `<button type="button" class="md-table-add md-table-add-row" data-table-add="row" data-table-line="${start}" aria-label="新增一列" title="新增一列">+</button>` +
    '</div>'
  );
}

/** 找出從 startLine 開始的表格；那一行不是表格開頭時回傳 null */
function tableAt(lines: readonly string[], startLine: number): { end: number; cols: number; indent: string } | null {
  if (!TABLE_ROW_RE.test(lines[startLine] ?? '')) return null;
  if (startLine > 0 && TABLE_ROW_RE.test(lines[startLine - 1])) return null;
  const end = tableEnd(lines, startLine);
  return { end, cols: tableColumnCount(lines, startLine, end), indent: lines[startLine].match(/^\s*/)![0] };
}

/** 預覽中表格下方的「+」：在 startLine 開始的表格最後加一列空白列 */
export function addTableRow(src: string, startLine: number): string {
  const lines = src.split('\n');
  const t = tableAt(lines, startLine);
  if (!t) return src;
  lines.splice(t.end, 0, formatTableRow(t.indent, Array(t.cols).fill('')));
  return lines.join('\n');
}

/** 預覽中表格右側的「+」：每一列最後加一個空白欄（分隔列補 `---`），並把欄數補齊 */
export function addTableColumn(src: string, startLine: number): string {
  const lines = src.split('\n');
  const t = tableAt(lines, startLine);
  if (!t) return src;
  for (let i = startLine; i < t.end; i++) {
    const sep = isTableSeparator(lines[i]);
    const cells = splitTableRow(lines[i]);
    while (cells.length < t.cols) cells.push(sep ? '---' : '');
    cells.push(sep ? '---' : '');
    lines[i] = formatTableRow(t.indent, cells);
  }
  return lines.join('\n');
}

/** 點預覽中的儲存格時，編輯器的游標位置：第 lineIndex 行第 col 格內容的結尾 */
export function tableCellCaret(src: string, lineIndex: number, col: number): number {
  const lines = src.split('\n');
  if (lineIndex < 0 || lineIndex >= lines.length) return src.length;
  let offset = 0;
  for (let i = 0; i < lineIndex; i++) offset += lines[i].length + 1;
  const line = lines[lineIndex];
  const pipes: number[] = [];
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '\\' && line[i + 1] === '|') i++;
    else if (line[i] === '|') pipes.push(i);
  }
  const startsWithPipe = pipes[0] === line.match(/^\s*/)![0].length;
  const open = startsWithPipe ? pipes[col] : col === 0 ? -1 : pipes[col - 1];
  if (open === undefined) return offset + line.trimEnd().length;
  const close = pipes.find((p) => p > open) ?? line.length;
  const content = line.slice(open + 1, close);
  return offset + open + 1 + content.trimEnd().length + (content.trim() ? 0 : Math.min(1, content.length));
}

/** 快捷列插入的表格範本；回傳插入後的內容與選取「項目」的範圍 */
export function insertTableTemplate(value: string, caret: number): TextEdit & { selEnd: number } {
  const template = '| 項目 | 內容 |\n| --- | --- |\n|  |  |';
  const lineStart = value.lastIndexOf('\n', caret - 1) + 1;
  const lineEndIdx = value.indexOf('\n', caret);
  const lineEnd = lineEndIdx === -1 ? value.length : lineEndIdx;
  // 空行直接換成範本；有字的行不切開，範本放在下一行
  const before = value.slice(lineStart, lineEnd).trim() ? value.slice(0, lineEnd) + '\n' : value.slice(0, lineStart);
  const after = value.slice(lineEnd);
  const next = before + template + after;
  return { value: next, caret: before.length + 2, selEnd: before.length + 4 };
}

/** 快捷列插入分隔線：獨立一行的 `---`，游標移到下一行 */
export function insertHorizontalRule(value: string, caret: number): TextEdit {
  const lineStart = value.lastIndexOf('\n', caret - 1) + 1;
  const lineEndIdx = value.indexOf('\n', caret);
  const lineEnd = lineEndIdx === -1 ? value.length : lineEndIdx;
  const emptyLine = !value.slice(lineStart, lineEnd).trim();
  if (emptyLine) {
    const next = value.slice(0, lineStart) + '---\n' + value.slice(lineEnd === value.length ? lineEnd : lineEnd + 1);
    return { value: next, caret: lineStart + 4 };
  }
  const next = value.slice(0, lineEnd) + '\n---\n' + value.slice(lineEnd === value.length ? lineEnd : lineEnd + 1);
  return { value: next, caret: lineEnd + 5 };
}

/**
 * 在表格列的行尾按 Enter：補上一列同欄數的空白列，游標移到第一格；
 * 在全部空白的列按 Enter：清掉這列、結束表格。不是表格列或游標不在行尾時回傳 null。
 */
function continueTableOnEnter(value: string, caret: number): TextEdit | null {
  const lineStart = value.lastIndexOf('\n', caret - 1) + 1;
  const lineEndIdx = value.indexOf('\n', caret);
  const lineEnd = lineEndIdx === -1 ? value.length : lineEndIdx;
  const line = value.slice(lineStart, lineEnd);
  if (!TABLE_ROW_RE.test(line) || value.slice(caret, lineEnd).trim()) return null;
  const lines = value.split('\n');
  const lineIndex = value.slice(0, lineStart).split('\n').length - 1;
  let start = lineIndex;
  while (start > 0 && TABLE_ROW_RE.test(lines[start - 1])) start--;
  const end = tableEnd(lines, start);
  if (!isTableSeparator(line) && splitTableRow(line).every((c) => !c) && end - start > 1) {
    return { value: value.slice(0, lineStart) + value.slice(lineEnd), caret: lineStart };
  }
  const indent = line.match(/^\s*/)![0];
  const row = '\n' + formatTableRow(indent, Array(tableColumnCount(lines, start, end)).fill(''));
  const insertAt = lineEnd;
  return { value: value.slice(0, insertAt) + row + value.slice(insertAt), caret: insertAt + 1 + indent.length + 2 };
}


// ---------------------------------------------------------------- 上移／下移（v2.66.0）

const ITEM_MARKER_RE = /^(\s*)([-*]\s+|\d+\.\s+|\d+、\s*)/;

function widthOf(ws: string): number {
  return ws.replace(/\t/g, '  ').length;
}

/** 清單項目的範圍：這一行加上後面縮排更深的子項目與延續行（不含空行） */
function itemBlockEnd(lines: readonly string[], start: number): number {
  const w = widthOf(lines[start].match(/^\s*/)![0]);
  let end = start + 1;
  while (end < lines.length && lines[end].trim() && widthOf(lines[end].match(/^\s*/)![0]) > w) end++;
  return end;
}

/** 同一層的上一個項目開頭；中間只能隔著它的子項目，碰到空行或更淺的行就沒有 */
function prevSiblingStart(lines: readonly string[], start: number): number {
  const w = widthOf(lines[start].match(/^\s*/)![0]);
  for (let i = start - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line.trim()) return -1;
    const lw = widthOf(line.match(/^\s*/)![0]);
    if (lw > w) continue;
    if (lw === w && ITEM_MARKER_RE.test(line) && !MEMO_HR_RE.test(line)) return i;
    return -1;
  }
  return -1;
}

function lineOffset(lines: readonly string[], index: number): number {
  let o = 0;
  for (let i = 0; i < index; i++) o += lines[i].length + 1;
  return o;
}

/**
 * 把游標所在的項目和上一個（或下一個）同層項目互換位置，子項目一起移動。
 * 編號清單的編號留在原位（1. B、2. A），只交換內容。
 * 不是清單時：表格列與相鄰表格列互換（不跨過 `| --- |`），其他文字整行互換。
 * 沒有可以互換的對象時回傳 null。
 */
export function moveMemoItem(value: string, caret: number, direction: 'up' | 'down'): TextEdit | null {
  const lines = value.split('\n');
  const lineIndex = value.slice(0, caret).split('\n').length - 1;
  const line = lines[lineIndex];
  const colInLine = caret - lineOffset(lines, lineIndex);

  let upperStart: number;
  let lowerStart: number;
  let lowerEnd: number;
  let movingIsLower: boolean;

  if (ITEM_MARKER_RE.test(line) && !MEMO_HR_RE.test(line)) {
    // 游標在子項目的延續行時，以那個子項目為準
    if (direction === 'up') {
      const prev = prevSiblingStart(lines, lineIndex);
      if (prev === -1) return null;
      upperStart = prev;
      lowerStart = lineIndex;
      movingIsLower = true;
    } else {
      const next = itemBlockEnd(lines, lineIndex);
      if (next >= lines.length || prevSiblingStart(lines, next) !== lineIndex) return null;
      upperStart = lineIndex;
      lowerStart = next;
      movingIsLower = false;
    }
    lowerEnd = itemBlockEnd(lines, lowerStart);
  } else {
    if (!line.trim()) return null;
    const other = direction === 'up' ? lineIndex - 1 : lineIndex + 1;
    if (other < 0 || other >= lines.length || !lines[other].trim()) return null;
    if (TABLE_ROW_RE.test(line) || TABLE_ROW_RE.test(lines[other])) {
      if (!TABLE_ROW_RE.test(line) || !TABLE_ROW_RE.test(lines[other])) return null;
      if (isTableSeparator(line) || isTableSeparator(lines[other])) return null;
    }
    if (ITEM_MARKER_RE.test(lines[other]) && !MEMO_HR_RE.test(lines[other])) return null;
    upperStart = Math.min(lineIndex, other);
    lowerStart = upperStart + 1;
    lowerEnd = lowerStart + 1;
    movingIsLower = direction === 'up';
  }

  const upper = lines.slice(upperStart, lowerStart);
  const lower = lines.slice(lowerStart, lowerEnd);
  const upperMarker = upper[0].match(ITEM_MARKER_RE)?.[0];
  const lowerMarker = lower[0].match(ITEM_MARKER_RE)?.[0];
  // 編號留在原位：新的上方項目用原本上方的前綴，反之亦然
  if (upperMarker !== undefined && lowerMarker !== undefined) {
    lower[0] = upperMarker + lower[0].slice(lowerMarker.length);
    upper[0] = lowerMarker + upper[0].slice(upperMarker.length);
  }
  const next = [...lines.slice(0, upperStart), ...lower, ...upper, ...lines.slice(lowerEnd)];

  // 游標跟著被移動的項目
  const movingBlock = movingIsLower ? lower : upper;
  const oldStart = movingIsLower ? lowerStart : upperStart;
  const newStart = movingIsLower ? upperStart : upperStart + lower.length;
  const rel = lineIndex - oldStart;
  const markerDelta =
    rel === 0 && upperMarker !== undefined && lowerMarker !== undefined
      ? (movingIsLower ? upperMarker.length - lowerMarker.length : lowerMarker.length - upperMarker.length)
      : 0;
  const newLine = movingBlock[rel];
  const col = Math.max(0, Math.min(newLine.length, colInLine + markerDelta));
  return { value: next.join('\n'), caret: lineOffset(next, newStart + rel) + col };
}


// ---------------------------------------------------------------- 檢視畫面直接編輯（v2.68.0）

/** 清單項目行：前綴（縮排＋符號＋待辦框）與內容 */
const ITEM_PARTS_RE = /^(\s*(?:[-*]\s+|\d+\.\s+|\d+、\s*)(?:\[[ xX]\]\s+)?)(.*)$/;

function itemParts(line: string | undefined): { prefix: string; text: string } | null {
  if (line === undefined || MEMO_HR_RE.test(line)) return null;
  const m = line.match(ITEM_PARTS_RE);
  return m ? { prefix: m[1], text: m[2] } : null;
}

function singleLine(text: string): string {
  return text.replace(/\r?\n/g, ' ');
}

/** 第 line 行清單項目的文字（不含前綴）；不是清單項目時回傳 null */
export function getListItemText(src: string, line: number): string | null {
  return itemParts(src.split('\n')[line])?.text ?? null;
}

/** 改第 line 行清單項目的文字，前綴（符號、編號、勾選狀態）不變 */
export function setListItemText(src: string, line: number, text: string): string {
  const lines = src.split('\n');
  const parts = itemParts(lines[line]);
  if (!parts) return src;
  lines[line] = parts.prefix + singleLine(text);
  return lines.join('\n');
}

/**
 * 在第 line 行的項目（含子項目）後面插入同一層的新項目：項目符號相同、編號 +1、待辦變成未勾選。
 * 回傳新內容與新項目的行號；不是清單項目時回傳 null。
 */
export function insertListItemAfter(src: string, line: number, text = ''): { value: string; line: number } | null {
  const lines = src.split('\n');
  const parts = itemParts(lines[line]);
  if (!parts) return null;
  const m = parts.prefix.match(/^(\s*)(?:([-*])\s+|(\d+)\.\s+|(\d+)、\s*)(\[[ xX]\]\s+)?$/)!;
  const [, indent, bullet, dotNum, commaNum, task] = m;
  const marker = bullet ? `${bullet} ` : dotNum !== undefined ? `${parseInt(dotNum, 10) + 1}. ` : `${parseInt(commaNum, 10) + 1}、`;
  const at = itemBlockEnd(lines, line);
  lines.splice(at, 0, `${indent}${marker}${task ? '[ ] ' : ''}${singleLine(text)}`);
  return { value: lines.join('\n'), line: at };
}

/** 刪掉第 line 行（檢視畫面清空項目後按 Enter 或倒退鍵） */
export function removeMemoLine(src: string, line: number): string {
  const lines = src.split('\n');
  if (line < 0 || line >= lines.length) return src;
  lines.splice(line, 1);
  return lines.join('\n');
}

/** 第 line 行第 col 格的文字（`\|` 還原成 `|`）；不是表格列時回傳 null */
export function getTableCellText(src: string, line: number, col: number): string | null {
  const row = src.split('\n')[line];
  if (row === undefined || !TABLE_ROW_RE.test(row) || isTableSeparator(row)) return null;
  return (splitTableRow(row)[col] ?? '').replace(/\\\|/g, '|');
}

/** 改第 line 行第 col 格的文字；`|` 自動跳脫成 `\|`，欄數不足時補齊 */
export function setTableCellText(src: string, line: number, col: number, text: string): string {
  const lines = src.split('\n');
  const row = lines[line];
  if (row === undefined || !TABLE_ROW_RE.test(row) || isTableSeparator(row) || col < 0) return src;
  let start = line;
  while (start > 0 && TABLE_ROW_RE.test(lines[start - 1])) start--;
  const cols = Math.max(col + 1, tableColumnCount(lines, start, tableEnd(lines, start)));
  const cells = splitTableRow(row);
  while (cells.length < cols) cells.push('');
  cells[col] = singleLine(text).trim().replace(/\\?\|/g, '\\|');
  lines[line] = formatTableRow(row.match(/^\s*/)![0], cells);
  return lines.join('\n');
}

/**
 * 表格裡的下一格：'next' 往右（到行尾換下一列第一格）、'prev' 往左、'down' 同一欄的下一列。
 * 略過分隔列；超出表格時回傳 null。
 */
export function adjacentTableCell(
  src: string,
  line: number,
  col: number,
  dir: 'next' | 'prev' | 'down'
): { line: number; col: number } | null {
  const lines = src.split('\n');
  if (!TABLE_ROW_RE.test(lines[line] ?? '')) return null;
  let start = line;
  while (start > 0 && TABLE_ROW_RE.test(lines[start - 1])) start--;
  const end = tableEnd(lines, start);
  const cols = tableColumnCount(lines, start, end);
  const rows: number[] = [];
  for (let i = start; i < end; i++) if (!isTableSeparator(lines[i])) rows.push(i);
  const r = rows.indexOf(line);
  if (r === -1) return null;
  if (dir === 'down') return r + 1 < rows.length ? { line: rows[r + 1], col } : null;
  if (dir === 'next') {
    if (col + 1 < cols) return { line, col: col + 1 };
    return r + 1 < rows.length ? { line: rows[r + 1], col: 0 } : null;
  }
  if (col > 0) return { line, col: col - 1 };
  return r > 0 ? { line: rows[r - 1], col: cols - 1 } : null;
}


// ---------------------------------------------------------------- 超連結（v2.69.0）

/**
 * 快捷列 🔗：把選取的文字包成 `[文字](https://)` 並選取網址的位置，直接貼上網址就完成。
 * 選取的是網址時反過來：`[連結文字](網址)`，選取「連結文字」讓使用者改。沒有選取時插入範本。
 */
export function insertMemoLink(value: string, selStart: number, selEnd: number): TextEdit & { selEnd: number } {
  const selected = value.slice(selStart, selEnd);
  const before = value.slice(0, selStart);
  const after = value.slice(selEnd);
  const url = safeMemoUrl(selected);
  if (url && !/\s/.test(selected.trim())) {
    const text = '連結文字';
    return { value: `${before}[${text}](${selected.trim()})${after}`, caret: before.length + 1, selEnd: before.length + 1 + text.length };
  }
  const text = selected.replace(/\n/g, ' ') || '連結文字';
  const head = `${before}[${text}](`;
  const placeholder = 'https://';
  return { value: `${head}${placeholder})${after}`, caret: head.length, selEnd: head.length + placeholder.length };
}

/**
 * 選取一段文字後貼上網址：自動變成 `[選取的文字](網址)`。
 * 沒有選取、選取的範圍跨行、選取的本身就是網址或連結、貼上的不是安全網址時回傳 null（照一般貼上）。
 */
export function linkOnPaste(value: string, selStart: number, selEnd: number, pasted: string): TextEdit | null {
  if (selStart === selEnd) return null;
  const selected = value.slice(selStart, selEnd);
  const url = pasted.trim();
  if (!selected.trim() || /\n/.test(selected) || /\s/.test(url)) return null;
  if (safeMemoUrl(selected.trim()) || /\]\(|^\[/.test(selected)) return null;
  const safe = safeMemoUrl(url);
  if (!safe) return null;
  const link = `[${selected}](${url})`;
  return { value: value.slice(0, selStart) + link + value.slice(selEnd), caret: selStart + link.length };
}

/** 切換第 lineIndex 行的待辦勾選；那一行不是待辦時原樣回傳 */
export function toggleTaskAt(src: string, lineIndex: number): string {
  const lines = src.split('\n');
  const line = lines[lineIndex];
  if (line === undefined) return src;
  const m = line.match(/^(\s*[-*]\s+\[)([ xX])(\]\s)/);
  if (!m) return src;
  lines[lineIndex] = m[1] + (m[2] === ' ' ? 'x' : ' ') + m[3] + line.slice(m[0].length);
  return lines.join('\n');
}

export interface TextEdit {
  value: string;
  caret: number;
}

/**
 * 在清單行按 Enter：自動補上下一個前綴（數字遞增、待辦變成未勾選）；
 * 在只有前綴的空項目按 Enter：移除前綴、結束清單。不是清單行時回傳 null（照一般換行）。
 * v2.66.0：表格列也會延續（見 continueTableOnEnter）。
 */
export function continueListOnEnter(value: string, caret: number): TextEdit | null {
  const table = continueTableOnEnter(value, caret);
  if (table) return table;
  const lineStart = value.lastIndexOf('\n', caret - 1) + 1;
  const before = value.slice(lineStart, caret);
  if (MEMO_HR_RE.test(before)) return null;
  const m = before.match(/^(\s*)(?:([-*])\s+|(\d+)\.\s+|(\d+)、\s*)(\[[ xX]\]\s+)?(.*)$/);
  if (!m) return null;
  const [, indent, bullet, dotNum, commaNum, task, content] = m;
  const lineEndIdx = value.indexOf('\n', caret);
  const restOfLine = value.slice(caret, lineEndIdx === -1 ? value.length : lineEndIdx);
  if (!content.trim() && !restOfLine.trim()) {
    // 空項目：移除前綴、結束清單
    return { value: value.slice(0, lineStart) + value.slice(caret), caret: lineStart };
  }
  const marker = bullet
    ? `${bullet} `
    : dotNum !== undefined
      ? `${parseInt(dotNum, 10) + 1}. `
      : `${parseInt(commaNum, 10) + 1}、`;
  const prefix = `\n${indent}${marker}${task ? '[ ] ' : ''}`;
  return { value: value.slice(0, caret) + prefix + value.slice(caret), caret: caret + prefix.length };
}

/** 把游標所在行（或選取的多行）縮排／取消縮排 2 格 */
export function indentLines(value: string, selStart: number, selEnd: number, outdent: boolean): TextEdit & { selEnd: number } {
  const start = value.lastIndexOf('\n', selStart - 1) + 1;
  const endIdx = value.indexOf('\n', selEnd);
  const end = endIdx === -1 ? value.length : endIdx;
  const block = value.slice(start, end).split('\n');
  let firstDelta = 0;
  let total = 0;
  const changed = block.map((line, i) => {
    if (outdent) {
      const remove = line.startsWith('  ') ? 2 : line.startsWith(' ') || line.startsWith('\t') ? 1 : 0;
      if (i === 0) firstDelta = -remove;
      total -= remove;
      return line.slice(remove);
    }
    if (i === 0) firstDelta = 2;
    total += 2;
    return '  ' + line;
  });
  const next = value.slice(0, start) + changed.join('\n') + value.slice(end);
  return {
    value: next,
    caret: Math.max(start, selStart + firstDelta),
    selEnd: Math.max(start, selEnd + total),
  };
}

const TASK_LINE_RE = /^(\s*[-*]\s+\[)([ xX])(\]\s+)(.*)$/;

/**
 * v2.9.0: 合併「只勾選待辦」造成的衝突。以伺服器版本為底，把本機切換過的那幾行設成本機的勾選狀態。
 * 依待辦文字找回伺服器上對應的行（行號相同優先，否則找唯一同文字的行）；任何一行找不到就回傳 null，交給使用者決定。
 */
export function mergeTaskToggles(serverBody: string, clientBody: string, lines: readonly number[]): string | null {
  const server = serverBody.split('\n');
  const client = clientBody.split('\n');
  for (const idx of lines) {
    const c = client[idx]?.match(TASK_LINE_RE);
    if (!c) return null;
    const text = c[4].trim();
    const sameText = (line: string | undefined) => {
      const m = line?.match(TASK_LINE_RE);
      return Boolean(m && m[4].trim() === text);
    };
    let target = sameText(server[idx]) ? idx : -1;
    if (target === -1) {
      const matches = server.map((line, i) => (sameText(line) ? i : -1)).filter((i) => i !== -1);
      if (matches.length !== 1) return null;
      target = matches[0];
    }
    const s = server[target].match(TASK_LINE_RE)!;
    server[target] = `${s[1]}${c[2] === ' ' ? ' ' : 'x'}${s[3]}${s[4]}`;
  }
  return server.join('\n');
}
