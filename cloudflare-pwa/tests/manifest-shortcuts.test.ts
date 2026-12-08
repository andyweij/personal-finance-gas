import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseQuickAction } from '../web/src/ui/quickActions';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = resolve(rootDir, 'web/public');

describe('v2.49.0 多 manifest 的 shortcuts 與 share_target 一致性', () => {
  const manifestFiles = readdirSync(publicDir)
    .filter((name) => /^manifest(?:-[a-z0-9-]+)?\.webmanifest$/.test(name))
    .sort();

  it('存在 7 份 manifest 且 shortcuts 與 share_target 完全相同', () => {
    expect(manifestFiles).toHaveLength(7);
    const base = JSON.parse(readFileSync(resolve(publicDir, 'manifest.webmanifest'), 'utf8')) as {
      shortcuts?: Array<{ name: string; short_name?: string; url: string; icons?: Array<{ src: string; sizes: string; type: string }> }>;
      share_target?: {
        action: string;
        method: string;
        enctype: string;
        params: { title?: string; text?: string; files?: Array<{ name: string; accept: string[] }> };
      };
    };

    expect(Array.isArray(base.shortcuts)).toBe(true);
    expect(base.shortcuts!.length).toBeGreaterThanOrEqual(3);
    expect(base.share_target).toBeDefined();
    expect(base.share_target!.action).toBe('/share-target');
    expect(base.share_target!.method).toBe('POST');
    expect(base.share_target!.enctype).toBe('multipart/form-data');

    for (const file of manifestFiles) {
      const m = JSON.parse(readFileSync(resolve(publicDir, file), 'utf8'));
      expect(m.shortcuts, `${file} shortcuts mismatch`).toEqual(base.shortcuts);
      expect(m.share_target, `${file} share_target mismatch`).toEqual(base.share_target);
    }
  });

  it('每個 shortcut 的 action 都在 parseQuickAction 白名單內，且對應的圖示檔案存在且為 PNG', () => {
    const base = JSON.parse(readFileSync(resolve(publicDir, 'manifest.webmanifest'), 'utf8')) as {
      shortcuts: Array<{ url: string; icons: Array<{ src: string; sizes: string; type: string }> }>;
    };
    for (const shortcut of base.shortcuts) {
      const parsed = new URL(shortcut.url, 'https://app.test');
      const action = parseQuickAction(parsed.search);
      expect(action, `invalid action in ${shortcut.url}`).not.toBeNull();
      expect(shortcut.icons.length).toBeGreaterThan(0);
      for (const icon of shortcut.icons) {
        expect(icon.type).toBe('image/png');
        const filePath = resolve(publicDir, icon.src.replace(/^\//, ''));
        expect(existsSync(filePath), `missing icon ${icon.src}`).toBe(true);
        const bytes = readFileSync(filePath);
        expect(bytes.subarray(1, 4).toString('ascii')).toBe('PNG');
      }
    }
  });
});
