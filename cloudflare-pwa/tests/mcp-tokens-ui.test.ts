/** v2.65.0 (Pkg N §8.1): 連接 AI 助理設定頁的純邏輯。畫面操作由 tests/e2e/ui-variants.e2e.mjs 檢查。 */
import { describe, expect, it } from 'vitest';
import { MCP_SCOPES, type McpTokenSummary } from '../shared/mcpTokens';
import {
  SCOPE_OPTIONS, claudeCodeCommand, formatLastUsed, formatTokenDate, isExpiringSoon, shouldShowEntry,
} from '../web/src/ui/mcpTokensLogic';

const NOW = Date.parse('2026-12-14T10:00:00Z');
const token = (patch: Partial<McpTokenSummary> = {}): McpTokenSummary => ({
  id: 'a', name: 'n', hint: 'abcd', scopes: ['summary:read'], createdAt: '2026-12-01T00:00:00.000Z',
  expiresAt: '2027-03-01T00:00:00.000Z', lastUsedAt: null, status: 'active', ...patch,
});

describe('連接 AI 助理設定頁', () => {
  it('四項權限都有開關，只有彙總預設開啟', () => {
    expect(SCOPE_OPTIONS.map((o) => o.scope)).toEqual([...MCP_SCOPES]);
    expect(SCOPE_OPTIONS.filter((o) => o.defaultOn).map((o) => o.scope)).toEqual(['summary:read']);
  });

  it('功能關閉時，只有仍有有效權杖才保留入口（§4.8）', () => {
    expect(shouldShowEntry({ enabled: true, tokens: [] })).toBe(true);
    expect(shouldShowEntry({ enabled: false, tokens: [token()] })).toBe(true);
    expect(shouldShowEntry({ enabled: false, tokens: [] })).toBe(false);
    expect(shouldShowEntry({ enabled: false, tokens: [token({ status: 'revoked' }), token({ status: 'expired' })] })).toBe(false);
  });

  it('Claude Code 指令指向目前網域，並以標頭帶權杖', () => {
    expect(claudeCodeCommand('https://app.example', 'pfm_X')).toBe(
      'claude mcp add --transport http jinliuyu https://app.example/api/mcp --header "Authorization: Bearer pfm_X"'
    );
  });

  it('日期用台灣時間，最後使用時間不假裝精確', () => {
    expect(formatTokenDate('2026-12-31T17:00:00.000Z')).toBe('2027/01/01');
    expect(formatLastUsed(null, NOW)).toBe('尚未使用');
    expect(formatLastUsed('2026-12-14T09:30:00.000Z', NOW)).toBe('1 小時內');
    expect(formatLastUsed('2026-12-14T05:00:00.000Z', NOW)).toBe('5 小時前');
    expect(formatLastUsed('2026-12-10T05:00:00.000Z', NOW)).toBe('2026/12/10');
  });

  it('7 天內到期的有效權杖會提醒', () => {
    expect(isExpiringSoon(token({ expiresAt: '2026-12-20T00:00:00.000Z' }), NOW)).toBe(true);
    expect(isExpiringSoon(token({ expiresAt: '2026-12-30T00:00:00.000Z' }), NOW)).toBe(false);
    expect(isExpiringSoon(token({ expiresAt: '2026-12-20T00:00:00.000Z', status: 'revoked' }), NOW)).toBe(false);
  });
});
