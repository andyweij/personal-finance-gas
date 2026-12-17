import type { UserRole } from '../shared/types';

export interface WorkerEnv {
  DB: D1Database;
  ASSETS?: Fetcher;
  SETUP_SECRET?: string;
  APP_TIMEZONE?: string;
  /** H5 / H6: D1 queries allowed per invocation (default 50 = Workers Free; Paid allows 1000) */
  D1_QUERY_BUDGET?: string;
  /** H6: external subrequests allowed per invocation (default 50 = Workers Free) */
  SUBREQUEST_BUDGET?: string;
  /** v2.13.0 Web Push (VAPID) keys — Worker secrets; push is off until all three are set. `npm run push:keys` */
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  /** contact the push services can reach, e.g. "mailto:you@example.com" */
  VAPID_SUBJECT?: string;
  /** v2.15.0: 32 bytes base64url; encrypts each account's Gemini key in D1 (`npm run ai:keys`) */
  AI_KEY_ENCRYPTION_KEY?: string;
  /** v2.15.0: AI requests per account per day (default 60) */
  AI_DAILY_LIMIT?: string;
  /** v2.15.0: default Gemini model (default gemini-2.5-flash) */
  AI_GEMINI_MODEL?: string;
  /** v2.70.0: Decisions API model for AI category suggestions (default gemini-decision-2) */
  AI_DECISION_MODEL?: string;
  /** v2.70.0: category-suggestion requests per account per day (default 300), counted apart from AI_DAILY_LIMIT */
  AI_DECISION_DAILY_LIMIT?: string;
  /**
   * v2.44.0: Google Apps Script relay for TWSE MIS (scripts/twse-mis-proxy.gs) — both are Worker secrets.
   * mis.twse.com.tw rejects requests from Workers; without these, Taiwan quotes come from Yahoo Finance (~20 min delayed).
   */
  TWSE_MIS_PROXY_URL?: string;
  TWSE_MIS_PROXY_KEY?: string;
  /** Pkg N: Worker secret; only the exact value `true` allows creating MCP tokens */
  MCP_ENABLED?: string;
}

export interface UserRow {
  id: string;
  username: string;
  display_name: string;
  role: UserRole;
  password_hash: string;
  password_salt: string;
  pin_enabled: number;
  pin_hash: string | null;
  pin_salt: string | null;
  pin_rev?: number;
  show_utility_tab: number;
  is_active: number;
  created_at: string;
  updated_at: string;
  last_login_at: string | null;
}

export interface PasskeyRow {
  credential_id: string;
  user_id: string;
  public_key: string;
  counter: number;
  transports: string;
  device_name: string;
  created_at: string;
}

export interface InviteRow {
  id: string;
  code_hash: string;
  note: string;
  created_by: string;
  expires_at: string;
  used_by: string | null;
  used_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface PasswordResetRow {
  id: string;
  target_user_id: string;
  token_hash: string;
  created_by: string;
  expires_at: string;
  used_at: string | null;
  created_at: string;
}
