import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import {
  applyNavStickers, isStickerTab, resolveStickerPack, STICKER_TAB_IDS, type StickerTab,
} from '../web/src/ui/navStickerLogic';
import { THEME_PACK_IDS } from '../web/src/ui/themePackLogic';

const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');

function slotsFor(id: string) {
  const start = html.indexOf(`id="${id}"`);
  return Array.from(html.slice(start, html.indexOf('</nav>', start)).matchAll(/data-sticker-slot="([^"]+)"/g), (match) => match[1]);
}

function fakeSlot(tab: string) {
  let element: { src?: string; remove: () => void } | undefined;
  let artwork = '';
  return {
    dataset: { stickerSlot: tab, sticker: '' },
    insertAdjacentHTML(_position: string, svg: string) {
      artwork = svg;
      element = { remove: () => { element = undefined; artwork = ''; } };
    },
    style: { setProperty() {} },
    querySelector: () => element,
    ownerDocument: { createElement: () => ({ src: '', remove: () => { element = undefined; } }) },
    appendChild: (image: { src: string; remove: () => void }) => { element = image; },
    get artwork() { return artwork; },
    get src() { return element?.src; },
  };
}

it('wires every slot in each navigation bar, including the simple add button', () => {
  expect(slotsFor('bottomNav')).toEqual(['log', 'overview', 'assets', 'stocks', 'tools']);
  expect(slotsFor('simpleNav')).toEqual(['home', 'list', 'add', 'stocks', 'assets']);
  expect(new Set([...slotsFor('bottomNav'), ...slotsFor('simpleNav')])).toEqual(new Set(STICKER_TAB_IDS));
  expect(html).toMatch(/class="simple-nav-add" id="simpleAddBtn" aria-label="記一筆">\s*<span[^>]+data-sticker-slot="add"/);
  expect(html).toMatch(/data-simple-tab="log">\s*<span[^>]+data-sticker-slot="list"/);
});

it('renders all packs and shares each local override across both bars', () => {
  const slots = [...slotsFor('bottomNav'), ...slotsFor('simpleNav')].map(fakeSlot);
  const parent = { querySelectorAll: () => slots } as unknown as ParentNode;
  expect(resolveStickerPack('chen', 'follow')).toBe('chen');
  expect(resolveStickerPack('chen', 'pug')).toBe('pug');
  expect(isStickerTab('constructor')).toBe(false);
  for (const pack of THEME_PACK_IDS) {
    applyNavStickers(parent, pack);
    for (const slot of slots) {
      expect(slot.dataset.sticker).toBe(pack);
      expect(slot.artwork.includes('<svg')).toBe(pack !== 'classic');
    }
  }
  const custom = new Map<StickerTab, string>([['log', 'blob:log'], ['list', 'blob:list'], ['assets', 'blob:assets'], ['add', 'blob:add']]);
  applyNavStickers(parent, 'pug', custom);
  expect(slots.filter((slot) => slot.src === 'blob:log')).toHaveLength(1);
  expect(slots.find((slot) => slot.dataset.stickerSlot === 'list')?.src).toBe('blob:list');
  expect(slots.filter((slot) => slot.src === 'blob:assets')).toHaveLength(2);
  expect(slots.find((slot) => slot.dataset.stickerSlot === 'add')?.src).toBe('blob:add');
  applyNavStickers(parent, 'classic');
  expect(slots.every((slot) => !slot.src && !slot.artwork)).toBe(true);
});
