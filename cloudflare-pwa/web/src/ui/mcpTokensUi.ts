/**
 * v2.65.0 (Pkg N, docs/SDD_mcp_server.md §8.1): 連接 AI 助理（MCP）的管理畫面（按需載入）。
 *
 * 權杖明文只在建立後顯示一次：不寫入任何儲存空間或快照，關閉視窗時從畫面移除。
 * 所有限制都由伺服器執行，這裡的停用只是提示。
 */
import './mcpTokensUi.css';
import { authedHeaders } from '../auth/authClient';
import {
  MCP_DEFAULT_TTL_DAYS,
  MCP_MAX_ACTIVE_TOKENS,
  MCP_TOKEN_NAME_MAX,
  MCP_TOKEN_TTL_DAYS,
  type McpTokenSummary,
} from '../../../shared/mcpTokens';
import { openHelpGuideModal } from './helpGuideEntry';
import { bindSubmit, copyTextToClipboard, el, makeInputField, openModal, showToast } from './helpers';
import { fetchMcpTokenStatus } from './mcpTokensEntry';
import {
  SCOPE_LABELS,
  SCOPE_OPTIONS,
  activeTokens,
  claudeCodeCommand,
  formatLastUsed,
  formatTokenDate,
  isExpiringSoon,
  mcpEndpointUrl,
  type McpTokenStatus,
} from './mcpTokensLogic';
import type { UiContext } from './state';

const TITLE = '連接 AI 助理（MCP）';

function node<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text = '',
  children: Node[] = []
): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text) n.textContent = text;
  for (const c of children) n.appendChild(c);
  return n;
}

function button(text: string, className: string, onClick?: () => void): HTMLButtonElement {
  const b = node('button', `btn ${className}`, text);
  b.type = onClick ? 'button' : 'submit';
  if (onClick) b.addEventListener('click', onClick);
  return b;
}

async function send(method: 'POST' | 'DELETE', path: string, payload?: object): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetch(`/api/mcp-tokens${path}`, {
      method,
      credentials: 'same-origin',
      headers: authedHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify(payload ?? {}),
    });
  } catch {
    throw new Error('無法連線到伺服器，請確認網路後再試。');
  }
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(typeof body.error === 'string' ? body.error : '操作失敗，請稍後再試。');
  return body;
}

export function openMcpTokensModal(ctx: UiContext): void {
  const engine = ctx.engine;
  const root = node('div', 'mcp-modal');
  root.id = 'mcpTokensModal';
  openModal(TITLE).appendChild(root);
  /** 視窗仍是這一個，且沒有換帳號 */
  const alive = () => root.isConnected && ctx.engine === engine;

  const load = async () => {
    root.replaceChildren(node('div', 'muted', '讀取中…'));
    try {
      const status = await fetchMcpTokenStatus();
      if (alive()) renderList(status);
    } catch (err) {
      if (!alive()) return;
      const offline = navigator.onLine === false;
      root.replaceChildren(
        node('div', 'mcp-text', offline ? '需要網路連線才能管理 AI 助理的連線。' : err instanceof Error ? err.message : '讀取失敗'),
        button('重試', 'btn-outline btn-sm', () => void load())
      );
    }
  };

  const tokenCard = (token: McpTokenSummary): HTMLElement => {
    const now = Date.now();
    const head = node('div', 'mcp-token-head', '', [node('div', 'mcp-token-name', token.name)]);
    if (isExpiringSoon(token, now)) head.appendChild(node('span', 'badge warn', '即將到期'));
    if (token.status === 'active') {
      const revoke = button('撤銷', 'btn-danger btn-sm', async () => {
        if (!window.confirm(`撤銷「${token.name}」後，使用它的 AI 助理會立即無法查詢，且無法復原。確定嗎？`)) return;
        revoke.disabled = true;
        try {
          await send('DELETE', `/${encodeURIComponent(token.id)}`);
          showToast(`已撤銷「${token.name}」`, 'success');
          if (alive()) await load();
        } catch (err) {
          revoke.disabled = false;
          showToast(err instanceof Error ? err.message : '撤銷失敗', 'error');
        }
      });
      revoke.setAttribute('aria-label', `撤銷「${token.name}」`);
      head.appendChild(revoke);
    } else {
      head.appendChild(node('span', 'badge red', token.status === 'expired' ? '已過期' : '已撤銷'));
    }
    const rows = node('dl', 'mcp-token-rows');
    for (const [k, v] of [
      ['權杖末四碼', token.hint],
      ['可以讀取', token.scopes.map((s) => SCOPE_LABELS[s] ?? s).join('、') || '無'],
      ['到期日', formatTokenDate(token.expiresAt)],
      ['最後使用', formatLastUsed(token.lastUsedAt, now)],
    ]) {
      rows.appendChild(node('dt', '', k));
      rows.appendChild(node('dd', 'tnum', v));
    }
    const card = node('div', 'mcp-box', '', [head, rows]);
    card.dataset.mcpToken = token.status;
    return card;
  };

  const renderList = (status: McpTokenStatus) => {
    const active = activeTokens(status);
    const old = status.tokens.filter((t) => t.status !== 'active');
    const parts: Node[] = [];
    if (!status.enabled) {
      parts.push(
        node('div', 'mcp-box mcp-warn mcp-text', '管理員已關閉此功能，AI 助理目前無法查詢，也不能建立新的權杖。你仍可撤銷既有的權杖；沒有撤銷的權杖，在功能重新開放後會恢復可用。')
      );
    } else {
      parts.push(
        node('div', 'mcp-box mcp-text', '連接後，你授權的帳務資料會傳送給你使用的 AI 服務。App 上鎖時，連線仍然有效。AI 助理只能讀取，不能新增或修改帳目。')
      );
    }
    const list = node('div', 'mcp-list', '', [node('div', 'mcp-title', `有效的權杖（${active.length}／${MCP_MAX_ACTIVE_TOKENS}）`)]);
    if (!active.length) list.appendChild(node('div', 'muted', '還沒有任何權杖。'));
    for (const t of active) list.appendChild(tokenCard(t));
    parts.push(list);
    if (status.enabled) {
      const full = active.length >= MCP_MAX_ACTIVE_TOKENS;
      const create = button('＋ 建立權杖', 'btn-primary btn-block', renderForm);
      create.id = 'mcpCreateBtn';
      create.disabled = full;
      parts.push(create);
      if (full) parts.push(node('div', 'muted', `最多 ${MCP_MAX_ACTIVE_TOKENS} 個有效權杖，請先撤銷不用的。`));
    }
    if (old.length) {
      const fold = node('details', 'mcp-old', '', [node('summary', 'muted', `已撤銷或過期（${old.length}），30 天後自動刪除`)]);
      fold.appendChild(node('div', 'mcp-list', '', old.map(tokenCard)));
      parts.push(fold);
    }
    parts.push(button('📖 連接步驟說明', 'btn-tinted btn-sm', () => openHelpGuideModal('mcp')));
    root.replaceChildren(...parts);
  };

  const renderForm = () => {
    const form = node('form', 'mcp-form');
    const name = makeInputField('名稱（方便辨識用途）', 'mcpName', 'text', '', '例如：我的 Claude', true);
    name.querySelector('input')!.maxLength = MCP_TOKEN_NAME_MAX;
    form.appendChild(name);

    form.appendChild(node('div', 'section-label', 'AI 助理可以讀取的資料'));
    const scopeInputs = SCOPE_OPTIONS.map((o) => {
      const input = node('input');
      input.type = 'checkbox';
      input.id = `mcpScope-${o.scope.split(':')[0]}`;
      input.checked = o.defaultOn;
      input.setAttribute('aria-describedby', `${input.id}-detail`);
      const label = node('label', 'mcp-scope-label', o.label);
      label.htmlFor = input.id;
      const detail = node('div', 'muted mcp-scope-detail', o.detail);
      detail.id = `${input.id}-detail`;
      const sw = node('label', 'switch', '', [input, node('span', 'slider')]);
      form.appendChild(node('div', 'mcp-scope', '', [node('div', '', '', [label, detail]), sw]));
      return { scope: o.scope, input };
    });

    const ttl = node('select');
    ttl.id = 'mcpTtl';
    for (const days of MCP_TOKEN_TTL_DAYS) {
      const opt = node('option', '', `${days} 天`);
      opt.value = String(days);
      opt.selected = days === MCP_DEFAULT_TTL_DAYS;
      ttl.appendChild(opt);
    }
    const ttlLabel = node('label', 'section-label', '有效期限');
    ttlLabel.htmlFor = ttl.id;
    form.appendChild(node('div', 'field', '', [ttlLabel, ttl]));

    const pwd = makeInputField('主密碼（確認是你本人）', 'mcpPassword', 'password', '', '輸入目前的主密碼', true);
    pwd.querySelector('input')!.autocomplete = 'current-password';
    form.appendChild(pwd);
    const error = node('div', 'mcp-text ai-danger');
    error.setAttribute('role', 'alert');
    form.appendChild(error);
    const submit = button('建立權杖', 'btn-primary btn-block');
    form.appendChild(submit);
    const back = button('取消', 'btn-outline btn-block', () => void load());
    back.style.marginTop = '8px';
    form.appendChild(back);

    bindSubmit(form, async (e) => {
      e.preventDefault();
      const scopes = scopeInputs.filter((s) => s.input.checked).map((s) => s.scope);
      error.textContent = scopes.length ? '' : '請至少開啟一項可以讀取的資料。';
      if (!scopes.length) return;
      const password = el<HTMLInputElement>('mcpPassword');
      back.disabled = true;
      try {
        const body = await send('POST', '', {
          name: el<HTMLInputElement>('mcpName').value.trim(),
          scopes,
          expiresInDays: Number(ttl.value),
          password: password.value,
        });
        if (typeof body.token !== 'string') throw new Error('伺服器回應不正確，請重新開啟此頁確認。');
        if (alive() && form.isConnected) renderCreated(body.token, body.tokenInfo as McpTokenSummary);
      } catch (err) {
        error.textContent = err instanceof Error ? err.message : '建立失敗';
      } finally {
        password.value = '';
        back.disabled = false;
      }
    });
    root.replaceChildren(form);
    if (!window.matchMedia?.('(pointer: coarse)').matches) name.querySelector('input')!.focus();
  };

  const renderCreated = (token: string, info: McpTokenSummary) => {
    const copyRow = (label: string, hint: string, value: string) => {
      const copy = button('複製', 'btn-outline btn-sm', async () => {
        const ok = await copyTextToClipboard(value);
        showToast(ok ? `已複製${label}` : '複製失敗，請手動選取文字', ok ? 'success' : 'error');
      });
      copy.setAttribute('aria-label', `複製${label}`);
      return node('div', 'mcp-copy', '', [
        node('div', 'mcp-copy-info', '', [node('div', 'mcp-scope-label', label), node('div', 'muted mcp-scope-detail', hint), node('code', '', value)]),
        copy,
      ]);
    };
    const origin = window.location.origin;
    const view = node('div', 'mcp-modal');
    view.id = 'mcpCreated';
    for (const part of [
      node('div', 'mcp-box mcp-warn mcp-text', `「${info.name}」已建立。權杖只會顯示這一次，關閉後無法再查看。請像密碼一樣保管，不要貼到公開的地方，也不要把含有權杖的設定檔提交到 git。`),
      node('div', 'mcp-box', '', [
        node('div', 'mcp-title', 'Claude Code'),
        copyRow('指令', '在終端機執行。權杖會留在終端機的歷史紀錄與 Claude Code 的設定檔。', claudeCodeCommand(origin, token)),
      ]),
      node('div', 'mcp-box', '', [
        node('div', 'mcp-title', 'claude.ai 或其他 AI 助理'),
        copyRow('連線網址', '新增自訂連接器時填入。', mcpEndpointUrl(origin)),
        copyRow('標頭內容', '標頭名稱填 Authorization，內容填這一整段。', `Bearer ${token}`),
        copyRow('權杖', 'AI 助理只要求權杖、不需要 Bearer 時使用。', token),
      ]),
      button('我已保存，完成', 'btn-primary btn-block', () => void load()),
    ]) view.appendChild(part);
    root.replaceChildren(view);

    // 視窗關閉時只會隱藏內容，所以要主動移除明文
    const backdrop = el('modalBackdrop');
    const observer = new MutationObserver(() => {
      if (backdrop.classList.contains('open') && view.isConnected) return;
      observer.disconnect();
      view.remove();
    });
    observer.observe(backdrop, { attributes: true, attributeFilter: ['class'] });
  };

  void load();
}
