import { applyAppearance, refreshAppearanceMedia } from './appearance';
import { downloadTextFile, showToast } from './helpers';
import { renderGuardian, renderThemedPinDots } from './lockTheme';
import { STICKER_TABS, STICKER_TAB_IDS, STICKER_NAV_SLOTS, resolveStickerPack, stickerSvg } from './navStickerLogic';
import { openImageCropper } from './themeCropperUi';
import {
  APP_WALLPAPER, LOCK_WALLPAPER, exportStickerBackup, importStickerBackup, readMedia, saveMedia, stickerKey,
} from './themeMedia';
import {
  applyWallpaperAdjustments, readWallpaperConfig, storeWallpaperConfig,
} from './themeMediaPrefs';
import { getCurrentUiVariant } from './uiVariant';
import { THEME_OPTIONS, readTheme, writeTheme } from './themeLogic';
import {
  STICKER_PACK_KEY, THEME_PACK_BAR_COLORS, THEME_PACK_IDS, THEME_PACK_KEY, THEME_PACKS, readStickerPack, readThemePack, writeAppearanceValue,
} from './themePackLogic';

function addButton(parent: HTMLElement, label: string, action: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn btn-outline';
  button.textContent = label;
  button.addEventListener('click', action);
  parent.appendChild(button);
  return button;
}

function chooseFile(accept: string, action: (file: File) => void): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = accept;
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (file) action(file);
  }, { once: true });
  input.click();
}

function heading(region: HTMLElement, title: string): void {
  const h = document.createElement('h3');
  h.textContent = title;
  region.appendChild(h);
}

function buildLockPreviewContent(box: HTMLElement): void {
  const pack = readThemePack();
  box.replaceChildren();
  const guardian = document.createElement('div');
  guardian.className = 'lock-badge';
  const title = document.createElement('strong');
  title.className = 'theme-lock-preview-title';
  title.textContent = THEME_PACKS[pack].title;
  const dots = document.createElement('div');
  dots.className = 'pin-dots';
  renderGuardian(guardian, pack);
  renderThemedPinDots(dots, pack, 2);

  const pad = document.createElement('div');
  pad.className = 'pin-pad theme-lock-preview-pad';
  pad.setAttribute('aria-hidden', 'true');
  for (const label of ['1', '2', '3', '4', '5', '6', '7', '8', '9', '刪除', '0', '解鎖']) {
    const key = document.createElement('span');
    key.className = `pin-key${label === '刪除' || label === '解鎖' ? ' ghost' : ''}${label === '解鎖' ? ' submit' : ''}`;
    key.textContent = label;
    pad.appendChild(key);
  }
  for (const node of [guardian, title, dots, pad]) box.appendChild(node);
}

function toggleLockPreview(region: HTMLElement, trigger: HTMLButtonElement): void {
  const existing = region.querySelector<HTMLElement>('.theme-lock-preview');
  if (existing) {
    existing.remove();
    trigger.textContent = '預覽鎖屏效果';
    return;
  }

  const preview = document.createElement('div');
  preview.className = 'theme-lock-preview';
  preview.setAttribute('role', 'region');
  preview.setAttribute('aria-label', '鎖屏效果預覽');

  const content = document.createElement('div');
  content.className = 'lock-content theme-lock-preview-card';
  buildLockPreviewContent(content);

  const remove = () => {
    const focused = preview.contains(document.activeElement);
    preview.remove();
    trigger.textContent = '預覽鎖屏效果';
    if (focused) trigger.focus({ preventScroll: true });
  };
  preview.appendChild(content);
  const close = addButton(preview, '關閉預覽', remove);
  close.className = 'btn btn-outline btn-sm theme-lock-preview-close';
  preview.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      remove();
    }
  });
  trigger.textContent = '收合鎖屏預覽';
  trigger.parentNode?.insertBefore(preview, trigger.nextSibling);
}

function syncOpenLockPreview(region: HTMLElement): void {
  const content = region.querySelector<HTMLElement>('.theme-lock-preview-card');
  if (content) buildLockPreviewContent(content);
}

export function renderThemeStudio(region: HTMLElement): void {
  heading(region, '外觀與個人主題');
  const note = document.createElement('p');
  note.className = 'muted';
  note.textContent = '主題、桌布和貼圖只儲存在這台裝置。';
  region.appendChild(note);

  const mode = document.createElement('div');
  mode.className = 'mini-seg';
  mode.setAttribute('role', 'group');
  mode.setAttribute('aria-label', '外觀模式');
  const modeButtons = THEME_OPTIONS.map(([id, label]) => {
    const button = addButton(mode, label, () => {
      writeTheme(localStorage, id);
      applyAppearance();
      syncPreferences();
    });
    button.className = 'mini-seg-btn';
    return { id, button };
  });
  region.appendChild(mode);

  heading(region, '個人主題包');
  const cards = document.createElement('div');
  cards.className = 'theme-pack-grid';
  cards.setAttribute('role', 'group');
  cards.setAttribute('aria-label', '個人主題包');
  const packButtons = THEME_PACK_IDS.map((pack) => {
    const { name, mark } = THEME_PACKS[pack];
    const button = addButton(cards, name, () => {
      writeAppearanceValue(THEME_PACK_KEY, pack);
      applyAppearance();
      syncPreferences();
      syncOpenLockPreview(region);
    });
    button.className = 'theme-pack-card';
    const sample = document.createElement('span');
    sample.className = 'theme-pack-swatch';
    sample.style.background = `linear-gradient(130deg, ${THEME_PACK_BAR_COLORS[pack].light} 30%, ${THEME_PACKS[pack].color})`;
    sample.textContent = mark;
    sample.setAttribute('aria-hidden', 'true');
    button.insertBefore(sample, button.firstChild);
    return { id: pack, button };
  });
  region.appendChild(cards);
  const preview = addButton(region, '預覽鎖屏效果', () => toggleLockPreview(region, preview));

  const mix = document.createElement('label');
  mix.className = 'theme-control';
  mix.textContent = '下排貼圖混搭';
  const select = document.createElement('select');
  select.add(new Option('跟隨目前主題包', 'follow'));
  for (const pack of THEME_PACK_IDS) select.add(new Option(THEME_PACKS[pack].name, pack));
  select.addEventListener('change', () => {
    writeAppearanceValue(STICKER_PACK_KEY, select.value);
    applyAppearance();
    updateStickerPreviews();
  });
  mix.appendChild(select);
  region.appendChild(mix);

  let config = readWallpaperConfig();
  let busy = false;
  let hasLockImage = false;
  let hasAppImage = false;
  const actions: HTMLButtonElement[] = [];
  const action = (parent: HTMLElement, label: string, callback: () => void) => {
    const button = addButton(parent, label, callback);
    actions.push(button);
    return button;
  };
  const run = async (operation: () => Promise<void>) => {
    if (busy) return;
    busy = true;
    syncControls();
    try {
      await operation();
    } catch (error) {
      showToast(error instanceof Error ? error.message : '無法儲存外觀設定，請重試', 'error');
    } finally {
      busy = false;
      await updateMediaStatus();
    }
  };
  const saveConfig = async () => {
    storeWallpaperConfig(config);
    await refreshAppearanceMedia();
  };

  heading(region, '自訂鎖屏與背景桌布');
  const wallpaperActions = document.createElement('div');
  wallpaperActions.className = 'theme-actions';
  const chooseWallpaper = (key: string) => chooseFile('image/*', (file) => void run(async () => {
    const cropped = await openImageCropper(
      file,
      key === LOCK_WALLPAPER ? 'lock-wallpaper' : 'app-wallpaper',
    );
    if (!cropped) return;
    await saveMedia(new Map([[key, cropped.blob]]));
    config = key === LOCK_WALLPAPER
      ? { ...readWallpaperConfig(), lockEnabled: true }
      : { ...readWallpaperConfig(), sameAsLock: false, appEnabled: true };
    await saveConfig();
    showToast(key === LOCK_WALLPAPER ? '已更新鎖屏桌布' : '已更新主畫面桌布', 'success');
  }));
  action(wallpaperActions, '選擇鎖屏桌布', () => chooseWallpaper(LOCK_WALLPAPER));
  action(wallpaperActions, '選擇主畫面桌布', () => chooseWallpaper(APP_WALLPAPER));
  const clearLock = action(wallpaperActions, '清除鎖屏桌布', () => void run(async () => {
    await saveMedia(new Map([[LOCK_WALLPAPER, null]]));
    config = readWallpaperConfig();
    config = { ...config, lockEnabled: false, appEnabled: config.appEnabled && !config.sameAsLock };
    await saveConfig();
  }));
  const clearApp = action(wallpaperActions, '清除主畫面桌布', () => void run(async () => {
    await saveMedia(new Map([[APP_WALLPAPER, null]]));
    config = { ...readWallpaperConfig(), appEnabled: false };
    await saveConfig();
  }));
  region.appendChild(wallpaperActions);

  const toggles = ([
    ['lockEnabled', '套用到鎖屏'],
    ['appEnabled', '套用到主畫面'],
    ['sameAsLock', '主畫面共用鎖屏桌布'],
  ] as const).map(([key, title]) => {
    const label = document.createElement('label');
    label.className = 'theme-switch';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.addEventListener('change', () => {
      config = { ...readWallpaperConfig(), [key]: checkbox.checked };
      if (key === 'sameAsLock' && !(config.sameAsLock ? hasLockImage : hasAppImage)) config.appEnabled = false;
      void run(saveConfig);
    });
    label.appendChild(checkbox);
    label.appendChild(document.createTextNode(title));
    region.appendChild(label);
    return { key, checkbox };
  });

  for (const [key, label, min, max, unit] of [
    ['lockPanelTransparency', '密碼區透明度', 0, 100, '%'],
    ['dimPct', '背景遮罩濃度', 0, 75, '%'],
    ['blurPx', '背景模糊', 0, 12, ' px'],
  ] as const) {
    const wrapper = document.createElement('label');
    wrapper.className = 'theme-control';
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = String(min);
    slider.max = String(max);
    slider.value = String(config[key]);
    const output = document.createElement('output');
    output.value = `${slider.value}${unit}`;
    slider.setAttribute('aria-label', label);
    slider.addEventListener('input', () => {
      config = { ...readWallpaperConfig(), [key]: Number(slider.value) };
      output.value = `${slider.value}${unit}`;
      slider.setAttribute('aria-valuetext', output.value);
      applyWallpaperAdjustments(document, config);
      storeWallpaperConfig(config);
    });
    slider.setAttribute('aria-valuetext', output.value);
    for (const node of [document.createTextNode(label), slider, output]) wrapper.appendChild(node);
    region.appendChild(wrapper);
  }

  heading(region, '自訂下排貼圖');
  const list = document.createElement('div');
  list.className = 'theme-sticker-list';
  const moreSlots = document.createElement('details');
  const moreSummary = document.createElement('summary');
  moreSummary.textContent = '另一種導覽列';
  moreSlots.appendChild(moreSummary);
  const otherList = document.createElement('div');
  otherList.className = 'theme-sticker-list';
  moreSlots.appendChild(otherList);
  const rows = STICKER_TAB_IDS.map((tab) => {
    const row = document.createElement('div');
    row.className = 'theme-sticker-row';
    const thumbnail = document.createElement('span');
    thumbnail.className = 'theme-sticker-thumbnail';
    thumbnail.setAttribute('aria-hidden', 'true');
    const name = document.createElement('span');
    name.textContent = STICKER_TABS[tab];
    row.appendChild(thumbnail);
    row.appendChild(name);
    const upload = action(row, '換圖', () => chooseFile('image/*', (file) => void run(async () => {
      const cropped = await openImageCropper(file, 'sticker', `裁切「${STICKER_TABS[tab]}」貼圖`);
      if (!cropped) return;
      await saveMedia(new Map([[stickerKey(tab), cropped.blob]]));
      await refreshAppearanceMedia();
      showToast(`已更新「${STICKER_TABS[tab]}」貼圖`, 'success');
    })));
    upload.setAttribute('aria-label', `更換${STICKER_TABS[tab]}貼圖`);
    const clear = action(row, '清除', () => void run(async () => {
      await saveMedia(new Map([[stickerKey(tab), null]]));
      await refreshAppearanceMedia();
    }));
    clear.setAttribute('aria-label', `清除${STICKER_TABS[tab]}貼圖`);
    return { tab, row, thumbnail, clear };
  });
  region.appendChild(list);
  region.appendChild(moreSlots);
  const positionStickerRows = () => {
    const variant = getCurrentUiVariant();
    const visible = STICKER_NAV_SLOTS[variant];
    const other = STICKER_NAV_SLOTS[variant === 'classic' ? 'simple' : 'classic'];
    const rowByTab = new Map(rows.map(({ tab, row }) => [tab, row]));
    list.replaceChildren(...visible.map((tab) => rowByTab.get(tab)!));
    otherList.replaceChildren(...other.filter((tab) => !visible.some((slot) => slot === tab)).map((tab) => rowByTab.get(tab)!));
  };
  positionStickerRows();
  region.addEventListener('theme-studio-variant-change', positionStickerRows);

  const stickersActions = document.createElement('div');
  stickersActions.className = 'theme-actions';
  const resetStickers = action(stickersActions, '全部還原預設', () => void run(async () => {
    await saveMedia(new Map(STICKER_TAB_IDS.map((tab) => [stickerKey(tab), null])));
    await refreshAppearanceMedia();
  }));
  action(stickersActions, '匯出貼圖包', () => void run(async () => {
    const json = await exportStickerBackup({ mode: readTheme(localStorage), theme: readThemePack(), stickers: readStickerPack() });
    downloadTextFile('金流嶼-個人貼圖包.json', json, 'application/json');
  }));
  action(stickersActions, '匯入貼圖包', () => chooseFile('.json,application/json', (file) => void run(async () => {
    const prefs = await importStickerBackup(file);
    writeTheme(localStorage, prefs.mode);
    writeAppearanceValue(THEME_PACK_KEY, prefs.theme);
    writeAppearanceValue(STICKER_PACK_KEY, prefs.stickers);
    applyAppearance();
    syncPreferences();
    await refreshAppearanceMedia();
    showToast('已匯入貼圖與主題偏好', 'success');
  })));
  region.appendChild(stickersActions);

  function syncControls(): void {
    for (const button of actions) button.disabled = busy;
    clearLock.disabled ||= !hasLockImage && !config.lockEnabled;
    clearApp.disabled ||= !hasAppImage && !config.appEnabled;
    resetStickers.disabled ||= rows.every(({ clear }) => clear.dataset.hasMedia !== 'true');
    for (const { key, checkbox } of toggles) {
      checkbox.checked = config[key];
      checkbox.disabled = busy || (key === 'lockEnabled' ? !hasLockImage && !config.lockEnabled
        : key === 'appEnabled' ? !config.appEnabled && !(config.sameAsLock ? hasLockImage : hasAppImage)
          : !hasLockImage && !hasAppImage);
    }
    for (const { clear } of rows) clear.disabled ||= clear.dataset.hasMedia !== 'true';
  }

  function updateStickerPreviews(): void {
    const pack = resolveStickerPack(readThemePack(), readStickerPack());
    for (const { tab, thumbnail, clear } of rows) {
      const slot = document.querySelector<HTMLElement>(`[data-sticker-slot="${tab}"]`);
      const image = slot?.querySelector('.nav-sticker-image');
      if (image) thumbnail.replaceChildren(image.cloneNode());
      else if (pack !== 'classic') thumbnail.innerHTML = stickerSvg(pack, tab);
      else {
        const classic = slot?.querySelector('svg:first-child');
        thumbnail.replaceChildren(...(classic ? [classic.cloneNode(true)] : []));
      }
      clear.dataset.hasMedia = image ? 'true' : clear.dataset.hasMedia ?? 'false';
    }
  }

  function syncPreferences(): void {
    for (const { id, button } of [...modeButtons, ...packButtons]) {
      const chosen = id === readTheme(localStorage) || id === readThemePack();
      button.classList.toggle('active', chosen);
      button.setAttribute('aria-pressed', String(chosen));
    }
    select.value = readStickerPack();
    updateStickerPreviews();
  }

  async function updateMediaStatus(): Promise<void> {
    const saved = await readMedia([LOCK_WALLPAPER, APP_WALLPAPER, ...STICKER_TAB_IDS.map(stickerKey)]).catch(() => new Map());
    hasLockImage = saved.has(LOCK_WALLPAPER);
    hasAppImage = saved.has(APP_WALLPAPER);
    for (const { tab, clear } of rows) clear.dataset.hasMedia = String(saved.has(stickerKey(tab)));
    updateStickerPreviews();
    syncControls();
  }

  syncPreferences();
  syncControls();
  void refreshAppearanceMedia().catch(() => undefined).then(updateMediaStatus);
}
