import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { createTestD1 } from './helpers/mockD1';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

describe('PWA assets & D1 migration integrity', () => {
  it('provides a valid standalone PWA manifest for iOS and Android home screen install', () => {
    const manifestPath = resolve(rootDir, 'web/public/manifest.webmanifest');
    expect(existsSync(manifestPath)).toBe(true);

    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url).toBe('/');
    expect(manifest.short_name).toBe('金流嶼');
    expect(manifest.name).toContain('金流嶼');
    expect(Array.isArray(manifest.icons)).toBe(true);
    expect(manifest.icons.length).toBeGreaterThanOrEqual(2);
    expect(manifest.icons.some((i: { src: string; type: string }) => i.src.endsWith('.png') && i.type === 'image/png')).toBe(true);
  });

  it('ships real PNG icons for iOS apple-touch-icon (avoiding Safari SVG letter fallback)', () => {
    for (const file of ['apple-touch-icon.png', 'icon-192.png', 'icon-512.png']) {
      const iconPath = resolve(rootDir, 'web/public/icons', file);
      expect(existsSync(iconPath)).toBe(true);
      const buf = readFileSync(iconPath);
      // PNG magic bytes: 89 50 4E 47
      expect(buf[0]).toBe(0x89);
      expect(buf[1]).toBe(0x50);
      expect(buf[2]).toBe(0x4e);
      expect(buf[3]).toBe(0x47);
    }

    const html = readFileSync(resolve(rootDir, 'web/index.html'), 'utf8');
    expect(html).toContain('rel="apple-touch-icon"');
    expect(html).toContain('/icons/apple-touch-icon.png');
  });

  it('provides a syntactically valid Service Worker that caches app shell and bypasses /api/', () => {
    const swPath = resolve(rootDir, 'web/public/sw.js');
    expect(existsSync(swPath)).toBe(true);

    const code = readFileSync(swPath, 'utf8');
    expect(() => new vm.Script(code, { filename: 'sw.js' })).not.toThrow();
    expect(code).toContain('/api/');
    expect(code).toContain('caches.open');
  });

  it('initializes all 36 D1 tables cleanly from migrations (including multi-tenant users, invites, resets, ledgers, shared ledgers, financial goals, split receivables, installment plans, memos, push subscriptions, AI keys and usage, MCP tokens and usage, and sync state)', async () => {
    const db = createTestD1();
    const res = await db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
      .all<{ name: string }>();
    const names = res.results.map((r) => r.name).sort();

    expect(names).toEqual([
      'ai_keys',
      'ai_usage',
      'app_settings',
      'asset_items',
      'auth_challenges',
      'auth_invites',
      'auth_owner',
      'auth_passkeys',
      'auth_password_resets',
      'auth_rate_limits',
      'auth_security_events',
      'auth_sessions',
      'automation_runs',
      'cashflow_logs',
      'dividend_schedule',
      'financial_goals',
      'installment_plans',
      'ledger_invites',
      'ledger_members',
      'ledgers',
      'mcp_tokens',
      'mcp_usage',
      'memos',
      'networth_history',
      'push_subscriptions',
      'recurring_items',
      'rent_utility_records',
      'rent_utility_settings',
      'savings_adjustments',
      'sinking_fund_items',
      'split_receivables',
      'stock_transactions',
      'sync_idempotency',
      'sync_lww_timestamps',
      'user_sync_state',
      'users',
    ]);

    // Verify seeded confirmed history (11409 baseline + 11411~11509)
    const countRow = await db
      .prepare('SELECT COUNT(*) as cnt FROM rent_utility_records')
      .first<{ cnt: number }>();
    expect(countRow?.cnt).toBe(7);
  });

  it('includes Scheme B 5-tab layout (log, overview, assets, stocks, tools with utility subtab) in index.html', () => {
    const html = readFileSync(resolve(rootDir, 'web/index.html'), 'utf8');
    expect(html).toContain('id="tab-stocks"');
    expect(html).toContain('data-tab="stocks"');
    expect(html).toContain('id="tab-tools"');
    expect(html).toContain('data-tab="tools"');
    expect(html).toContain('id="subtab-utility"');
    expect(html).toContain('data-tools-sub="utility"');
  });
});
