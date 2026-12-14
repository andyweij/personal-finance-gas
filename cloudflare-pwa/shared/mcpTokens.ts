/** Pkg N (docs/SDD_mcp_server.md §4.2, §4.3): rules for MCP access tokens shared by the Worker and the settings page. */
export const MCP_SCOPES = ['summary:read', 'forecast:read', 'transactions:read', 'portfolio:read'] as const;
export type McpScope = (typeof MCP_SCOPES)[number];

export const MCP_TOKEN_TTL_DAYS = [30, 90, 365] as const;
export const MCP_DEFAULT_TTL_DAYS = 90;
export const MCP_MAX_ACTIVE_TOKENS = 5;
export const MCP_TOKEN_NAME_MAX = 40;

export interface McpTokenSummary {
  id: string;
  name: string;
  /** Last four characters; the token itself is never stored */
  hint: string;
  scopes: McpScope[];
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  status: 'active' | 'expired' | 'revoked';
}
