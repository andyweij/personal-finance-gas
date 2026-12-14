/** v2.65.0 (Pkg N, docs/SDD_mcp_server.md §8.1): 連接 AI 助理設定頁的純邏輯，不碰 DOM。 */
import { getDatePartsInTimeZone } from '../../../shared/dates';
import type { McpScope, McpTokenSummary } from '../../../shared/mcpTokens';

export interface McpTokenStatus {
  /** 伺服器是否開放此功能（MCP_ENABLED） */
  enabled: boolean;
  tokens: McpTokenSummary[];
}

/** 只有彙總預設開啟（§4.3）。文字須說明實際會送出什麼，不可宣稱彙總完全無法推回單筆。 */
export const SCOPE_OPTIONS: ReadonlyArray<{ scope: McpScope; label: string; detail: string; defaultOn: boolean }> = [
  {
    scope: 'summary:read',
    label: '彙總',
    detail: '淨資產、每月收支、分類統計、預算，以及未來收支的合計。期間內只有一筆收支時，合計就等於那一筆的金額。',
    defaultOn: true,
  },
  {
    scope: 'forecast:read',
    label: '未來收支明細',
    detail: '每一筆即將到期的帳單、貸款、保費與固定收支，以及各帳戶的預估餘額。',
    defaultOn: false,
  },
  {
    scope: 'transactions:read',
    label: '逐筆帳目',
    detail: '每一筆流水帳的日期、項目、分類、金額與帳戶名稱。備註預設不送出，AI 主動要求時才會附上。',
    defaultOn: false,
  },
  { scope: 'portfolio:read', label: '持股', detail: '每一檔持股的股數、成本、市值、損益與股利。', defaultOn: false },
];

export const SCOPE_LABELS = Object.fromEntries(SCOPE_OPTIONS.map((o) => [o.scope, o.label])) as Record<McpScope, string>;

export const activeTokens = (status: McpTokenStatus): McpTokenSummary[] => status.tokens.filter((t) => t.status === 'active');

/** §4.8: 功能關閉時，仍有有效權杖才保留入口，讓使用者可以撤銷 */
export const shouldShowEntry = (status: McpTokenStatus): boolean => status.enabled || activeTokens(status).length > 0;

export const mcpEndpointUrl = (origin: string): string => `${origin}/api/mcp`;

export const claudeCodeCommand = (origin: string, token: string): string =>
  `claude mcp add --transport http jinliuyu ${mcpEndpointUrl(origin)} --header "Authorization: Bearer ${token}"`;

/** 台灣時間的 YYYY/MM/DD */
export const formatTokenDate = (iso: string): string => getDatePartsInTimeZone(new Date(iso)).ymd.replace(/-/g, '/');

/** 伺服器最多每小時記錄一次使用時間，所以一小時內都顯示「1 小時內」 */
export function formatLastUsed(iso: string | null, now: number): string {
  if (!iso) return '尚未使用';
  const hours = Math.floor((now - Date.parse(iso)) / 3_600_000);
  if (hours < 1) return '1 小時內';
  return hours < 24 ? `${hours} 小時前` : formatTokenDate(iso);
}

export const isExpiringSoon = (token: McpTokenSummary, now: number): boolean =>
  token.status === 'active' && Date.parse(token.expiresAt) - now <= 7 * 86_400_000;
