/**
 * v2.47.2: 陳平安鎖屏頭像載入失敗後可再重試；AI 草稿就地編輯的金額欄不使用原生 min 驗證。
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { renderGuardian } from '../web/src/ui/lockTheme';

function fakeSlot() {
  const created: Array<{ src: string; onLoad?: () => void }> = [];
  let html = '';
  let img: object | null = null;
  const fallback = { replaceWith: (node: object) => { img = node; } };
  const slot = {
    dataset: {} as Record<string, string>,
    set innerHTML(value: string) { html = value; img = null; },
    get innerHTML() { return html; },
    get firstElementChild() { return fallback; },
    querySelector: (sel: string) => (sel === 'img' ? img : null),
    ownerDocument: {
      createElement: () => {
        const el = {
          src: '',
          alt: '',
          onLoad: undefined as undefined | (() => void),
          addEventListener(_type: string, fn: () => void) { el.onLoad = fn; },
        };
        created.push(el);
        return el;
      },
    },
  };
  return { slot: slot as unknown as HTMLElement, created };
}

describe('renderGuardian（陳平安頭像）', () => {
  it('頭像還沒載入成功時，再次呈現會重新嘗試；載入後不再重畫', () => {
    const { slot, created } = fakeSlot();
    renderGuardian(slot, 'chen');
    expect(created).toHaveLength(1);

    // 第一次離線載入失敗（load 沒觸發），之後再開鎖屏要重試
    renderGuardian(slot, 'chen');
    expect(created).toHaveLength(2);

    created[1].onLoad?.();
    renderGuardian(slot, 'chen');
    expect(created).toHaveLength(2);
  });

  it('其他主題維持只畫一次', () => {
    const { slot } = fakeSlot();
    renderGuardian(slot, 'pug');
    slot.innerHTML = 'kept';
    renderGuardian(slot, 'pug');
    expect(slot.innerHTML).toBe('kept');
  });
});

describe('AI 草稿就地編輯', () => {
  it('金額欄不設原生 min，避免卡住下方記帳表單送出', () => {
    const src = readFileSync(new URL('../web/src/ui/aiUi.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/amountInput\.min\s*=/);
  });
});
