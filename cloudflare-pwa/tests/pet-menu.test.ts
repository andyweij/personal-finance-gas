// v2.14.0: 小平安的快捷選單（petLogic.ts 的純函式）
import { describe, expect, it } from 'vitest';
import { petBudgetMessage, petMenuItems, petMenuPlacement, petTaskMessage } from '../web/src/ui/petLogic';

const base = { authenticated: true, online: true, masked: false, hasStocks: true, busy: null } as const;
const actionsOf = (items: ReturnType<typeof petMenuItems>) => items.map((i) => i.action);

describe('petMenuItems', () => {
  it('lists every action when signed in, online, with holdings', () => {
    expect(actionsOf(petMenuItems(base))).toEqual(['add', 'sync', 'stocks', 'afford', 'budget', 'mask', 'sleep']);
    expect(petMenuItems(base).every((i) => !i.disabled)).toBe(true);
  });

  it('hides sync/stocks when signed out, and stocks without holdings', () => {
    expect(actionsOf(petMenuItems({ ...base, authenticated: false }))).toEqual(['add', 'afford', 'budget', 'mask', 'sleep']);
    expect(actionsOf(petMenuItems({ ...base, hasStocks: false }))).toEqual(['add', 'sync', 'afford', 'budget', 'mask', 'sleep']);
  });

  it('disables the server actions offline, and while a task runs', () => {
    const offline = petMenuItems({ ...base, online: false });
    expect(offline.find((i) => i.action === 'sync')).toMatchObject({ disabled: true, hint: '離線' });
    expect(offline.find((i) => i.action === 'add')?.disabled).toBe(false);
    expect(offline.find((i) => i.action === 'afford')?.disabled).toBe(false);
    const busy = petMenuItems({ ...base, busy: 'sync' });
    expect(busy.find((i) => i.action === 'sync')).toMatchObject({ disabled: true, hint: '進行中…' });
    expect(busy.find((i) => i.action === 'stocks')).toMatchObject({ disabled: true, hint: '請稍候' });
  });

  it('adds AI entry and receipt photo when the account has an AI key, disabled offline', () => {
    expect(actionsOf(petMenuItems({ ...base, ai: true })).slice(0, 4)).toEqual(['add', 'ai', 'photo', 'ask']);
    expect(actionsOf(petMenuItems(base))).not.toContain('ai');
    const offline = petMenuItems({ ...base, ai: true, online: false });
    expect(offline.find((i) => i.action === 'photo')).toMatchObject({ disabled: true, hint: '離線' });
  });

  it('labels the mask toggle by the current state', () => {
    expect(petMenuItems(base).find((i) => i.action === 'mask')?.label).toBe('隱藏金額');
    expect(petMenuItems({ ...base, masked: true }).find((i) => i.action === 'mask')?.label).toBe('顯示金額');
  });
});

describe('petMenuPlacement', () => {
  const view = { width: 390, height: 844 };
  const size = { width: 180, height: 300 };

  it('opens above the pet, centred on it', () => {
    const anchor = { left: 150, right: 214, top: 600, bottom: 680 };
    expect(petMenuPlacement(anchor, size, view)).toEqual({ left: 92, top: 292, below: false });
  });

  it('stays inside the screen at the edges', () => {
    expect(petMenuPlacement({ left: 0, right: 64, top: 600, bottom: 680 }, size, view).left).toBe(8);
    expect(petMenuPlacement({ left: 326, right: 390, top: 600, bottom: 680 }, size, view).left).toBe(390 - 8 - 180);
  });

  it('opens below when there is no room above, clamped to the bottom', () => {
    expect(petMenuPlacement({ left: 150, right: 214, top: 40, bottom: 120 }, size, view)).toEqual({ left: 92, top: 128, below: true });
    const tiny = petMenuPlacement({ left: 150, right: 214, top: 100, bottom: 180 }, size, { width: 390, height: 320 });
    expect(tiny).toMatchObject({ below: true, top: 12 });
  });
});

describe('pet menu messages', () => {
  it('never says a percentage while amounts are hidden', () => {
    expect(petBudgetMessage(85.4, false)).toBe('預算用了 85%，要小心');
    expect(petBudgetMessage(85.4, true)).not.toMatch(/\d/);
    expect(petBudgetMessage(120, true)).not.toMatch(/\d/);
    expect(petBudgetMessage(null, false)).toBe('這個月還沒設定預算喔');
  });

  it('has a line for each task phase', () => {
    for (const a of ['sync', 'stocks'] as const)
      for (const p of ['busy', 'done', 'fail'] as const) expect(petTaskMessage(a, p).length).toBeGreaterThan(0);
  });
});

describe('v2.14.1 sprites', () => {
  it('hops sideways with the side-view sprites, and never mirrors directional sprites', async () => {
    const { petHopSprite, petSpriteHasDirection, PET_WIDE_SPRITES } = await import('../web/src/ui/petLogic');
    expect(petHopSprite(-30)).toBe('hop-left');
    expect(petHopSprite(30)).toBe('hop-right');
    expect(petSpriteHasDirection('hop-left')).toBe(true);
    expect(petSpriteHasDirection('look-090')).toBe(true);
    expect(petSpriteHasDirection('sleep-lying')).toBe(false);
    expect([...PET_WIDE_SPRITES].sort()).toEqual(['hop-left', 'hop-right', 'sleep-lying']);
  });
});

describe('v2.14.1 multi-frame actions', () => {
  it('plays 失落 down, holds the lowest frame, then back up', async () => {
    const { petSadSequence, PET_SAD_FRAMES, PET_WORK_FRAMES, PET_ALL_SPRITES } = await import('../web/src/ui/petLogic');
    const seq = petSadSequence(1000, 100);
    expect(seq.map(([f]) => f)).toEqual([...PET_SAD_FRAMES]);
    expect(seq[4]).toEqual(['sad-05', 1000]);
    expect(seq.filter(([, ms]) => ms === 100)).toHaveLength(7);
    for (const f of [...PET_SAD_FRAMES, ...PET_WORK_FRAMES]) expect(PET_ALL_SPRITES).toContain(f);
  });
});
