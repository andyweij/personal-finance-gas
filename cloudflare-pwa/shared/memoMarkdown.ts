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
const HR_RE = /^\s*(?:-{3,}|\*{3,})\s*$/;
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
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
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
      out.push('<hr>');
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
 */
export function continueListOnEnter(value: string, caret: number): TextEdit | null {
  const lineStart = value.lastIndexOf('\n', caret - 1) + 1;
  const before = value.slice(lineStart, caret);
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
