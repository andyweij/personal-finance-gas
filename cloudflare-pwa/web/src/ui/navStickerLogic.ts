import { THEME_PACKS, type StickerPack, type ThemePack } from './themePackLogic';

export const STICKER_TABS = {
  home: '首頁', log: '記帳', list: '明細', add: '記一筆', stocks: '持股', assets: '資產', overview: '總覽', tools: '工具',
} as const;
export type StickerTab = keyof typeof STICKER_TABS;
export const STICKER_TAB_IDS = Object.keys(STICKER_TABS) as StickerTab[];
export const STICKER_NAV_SLOTS = {
  classic: ['log', 'overview', 'assets', 'stocks', 'tools'],
  simple: ['home', 'list', 'add', 'stocks', 'assets'],
} as const satisfies Record<string, readonly StickerTab[]>;

export function isStickerTab(value: unknown): value is StickerTab {
  return typeof value === 'string' && Object.hasOwn(STICKER_TABS, value);
}

const artwork: Record<Exclude<ThemePack, 'classic'>, Record<StickerTab, string>> = {
  pug: {
    home: 'M2 11 12 3l10 8H20v10H4V11ZM8 21v-5a4 4 0 0 1 8 0v5M10 8h4',
    log: 'M5 3h14v18H5zM3 7h4M3 12h4M3 17h4M10 9h6m-6 5h4',
    list: 'M4 6h5m4 0h7M4 12h5m4 0h7M4 18h5m4 0h7M3 4a2 2 0 1 0 0 4m0 2a2 2 0 1 0 0 4m0 2a2 2 0 1 0 0 4',
    add: 'M6 12a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm4-4a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm5 0a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm4 4a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM7 16q5-8 10 0 4 6-5 3-9 3-5-3Z',
    stocks: 'M2 13h20l-3 7H5zM5 13q0-4 4-3 2-5 6-2 4-1 4 5m-9 3h4',
    assets: 'M5 11q2-6 8-6l4-2v4l4 3h2v6h-3l-2 4h-3v-2H9v2H6l-1-5Q1 15 2 11m8-2h4m3 2h.1',
    overview: 'M11 3v10h10a9 9 0 1 1-10-10Zm3 0a8 8 0 0 1 7 7h-7Z',
    tools: 'M4 9h16l1 11H3zM8 9V6a4 4 0 0 1 8 0v3m-7 5h6m-3-3v6',
  },
  shiba: {
    home: 'M2 4q10 4 20 0l-2 4H4zm2 8h16M7 8l-1 13M17 8l1 13M12 8v4',
    log: 'M3 9l9-6 9 6v11H3zM12 3V1m-5 12 5-3 5 3m-8 3h6',
    list: 'M6 3h11l2 3v15H6zM3 4v14m6-9h7m-7 4h7m-7 4h4',
    add: 'M12 4c3-5 7-1 6 3 5-1 6 5 2 7 3 4-2 8-6 5-2 5-8 3-8-1-5 0-6-6-2-8-1-4 4-7 8-6Z',
    stocks: 'M21 15c0 9-18 9-18 0C3 8 7 3 12 3s9 5 9 12Z M7 12q5-5 10 0l-1 4H8zM10 12h.1m4 0h.1',
    assets: 'M9 6V4a3 3 0 1 1 6 0v2M5 10l4-4h6l4 4v11H5zM9 12h6m-3 0v5',
    overview: 'M12 19 2 9a14 14 0 0 1 20 0L12 19v3M7 8l5 11m5-11-5 11',
    tools: 'M6 3h12l-2 6q6 4 5 9c-2 4-16 4-18 0q-1-5 5-9zm0 6h12m-6 0 3 5',
  },
  chen: {
    home: 'M2 11q6-2 10-8 4 6 10 8zm4 0v9m12-9v9M3 20h18m-11 0v-6h4v6',
    log: 'M4 4h4v16H4zm6-1h4v18h-4zm6 1h4v16h-4zM2 7h20M2 17h20',
    list: 'M5 3h14q3 0 3 3t-3 3h-2v12H5q-3 0-3-3V6q0-3 3-3Zm0 0q3 0 3 3T5 9H2m6 4h6m-6 4h6',
    add: 'M8 2q4 2 3 5a3 3 0 0 1-1 5q5 3 3 7c-2 4-12 3-11-2q0-3 4-5-3-4 2-6ZM22 2l-1 7-6 6-2-2 6-8zM12 12l5 5',
    stocks: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM9 9v6h6V9z',
    assets: 'M6 4h12l-2 5q5 4 5 8c0 6-18 6-18 0q0-4 5-8zM6 9h12m-6 0 3 4m-3 1 2 2-2 2-2-2z',
    overview: 'M2 18 8 8l3 5 4-7 7 12ZM5 21h13m-2-17h3m-11 8 3 1 4-3',
    tools: 'M6 2h12v18l-3 2-3-2-3 2-3-2zM9 7h6m-3-2v10m-3-4h6m-5 6h4',
  },
};

export function resolveStickerPack(theme: ThemePack, stickers: StickerPack): ThemePack {
  return stickers === 'follow' ? theme : stickers;
}

export function stickerSvg(pack: Exclude<ThemePack, 'classic'>, tab: StickerTab): string {
  const plus = tab === 'add' && pack !== 'chen' ? '<path class="sticker-plus" d="M17 14v8m-4-4h8"/>' : '';
  return `<svg viewBox="0 0 24 24" class="nav-sticker-art" aria-hidden="true"><path d="${artwork[pack][tab]}"/>${plus}</svg>`;
}

export function applyNavStickers(
  root: ParentNode,
  pack: ThemePack,
  custom: ReadonlyMap<StickerTab, string> = new Map(),
): void {
  for (const slot of root.querySelectorAll<HTMLElement>('.nav-icon-slot[data-sticker-slot]')) {
    const tab = slot.dataset.stickerSlot;
    if (!isStickerTab(tab)) continue;
    const url = custom.get(tab);
    const variant = url ? 'custom' : pack;
    const current = slot.querySelector<HTMLImageElement>('.nav-sticker-image');
    if (slot.dataset.sticker === variant && (!url || current?.src === url)) continue;
    slot.dataset.sticker = variant;
    slot.querySelector('.nav-sticker-art, .nav-sticker-image')?.remove();
    if (url) {
      const image = slot.ownerDocument.createElement('img');
      image.className = 'nav-sticker-image';
      image.alt = '';
      image.src = url;
      slot.appendChild(image);
    } else if (pack !== 'classic') {
      slot.style.setProperty('--sticker-light', THEME_PACKS[pack].color);
      // The selected sticker pack keeps its own accent when mixed with a different background.
      slot.style.setProperty('--sticker-dark', STICKER_DARK_COLORS[pack]);
      slot.insertAdjacentHTML('beforeend', stickerSvg(pack, tab));
    }
  }
}

const STICKER_DARK_COLORS = {
  pug: '#E89B61', shiba: '#F47B98', chen: '#5CC8AC',
} as const;
