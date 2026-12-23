import { applyAppearance, refreshAppearanceMedia } from './appearance';
import { downloadTextFile, showToast } from './helpers';
import { renderGuardian, renderThemedPinDots } from './lockTheme';
import { STICKER_TABS, STICKER_TAB_IDS, STICKER_NAV_SLOTS, resolveStickerPack, stickerSvg } from './navStickerLogic';
import { openImageCropper } from './themeCropperUi';
import {
  APP_WALLPAPER, LOCK_WALLPAPER, exportStickerBackup, importStickerBackup, readMedia, saveMedia, stickerKey,
} from './themeMedia';
import {
  BLUR_MAX, DIM_MAX, applyWallpaperAdjustments, readWallpaperConfig, resolveWallpaperInk, storeWallpaperConfig,
} from './themeMediaPrefs';
import { getCurrentUiVariant } from './uiVariant';
import {
  APP_ICONS, APP_ICON_IDS, appIconAssets, appIconInstallUrl, applyAppIcon, readAppIcon, writeAppIcon,
} from './appIconLogic';
import { THEME_OPTIONS, readTheme, writeTheme } from './themeLogic';
import {
  STICKER_PACK_KEY, THEME_PACK_BAR_COLORS, THEME_PACK_IDS, THEME_PACK_KEY, THEME_PACKS, readStickerPack, readThemePack, writeAppearanceValue,
} from './themePackLogic';
import {
  isIosDevice,
  isIosStartupImageEnabled,
  isLaunchSplashEnabled,
  setIosStartupImageEnabled,
  setLaunchSplashEnabled,
} from './launchSplash';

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

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** v2.48.0: App 圖示（主畫面圖示要刪除捷徑再重新加入才會換） */
function renderAppIconPicker(region: HTMLElement): void {
  heading(region, 'App 圖示');
  const note = document.createElement('p');
  note.className = 'muted';
  note.textContent = '主畫面上的圖示是加入時就固定的：選好後，要把主畫面上的金流嶼刪除再重新加入才會換成新圖示（瀏覽器分頁的小圖示會馬上換）。';
  region.appendChild(note);

  const grid = document.createElement('div');
  grid.className = 'app-icon-grid';
  grid.setAttribute('role', 'group');
  grid.setAttribute('aria-label', 'App 圖示');
  const cards = APP_ICON_IDS.map((icon) => {
    const card = addButton(grid, '', () => {
      writeAppIcon(icon);
      applyAppIcon(document, icon);
      if (icon !== 'classic' && typeof fetch === 'function') {
        void fetch(appIconAssets(icon).icon192).catch(() => undefined);
      }
      sync();
      showToast(`已選擇「${APP_ICONS[icon].name}」圖示，重新加入主畫面後生效`, 'success');
    });
    card.className = 'app-icon-card';
    const image = document.createElement('img');
    image.src = appIconAssets(icon).icon192;
    image.alt = '';
    image.loading = 'lazy';
    image.decoding = 'async';
    image.width = 56;
    image.height = 56;
    const name = document.createElement('span');
    // 「陳平安・手繪」→ two lines, so narrow cards don't break mid-word
    name.textContent = APP_ICONS[icon].name.replace('・', '\n');
    card.appendChild(image);
    card.appendChild(name);
    return { icon, card };
  });
  region.appendChild(grid);

  const steps = document.createElement('details');
  steps.className = 'app-icon-steps';
  const summary = document.createElement('summary');
  summary.textContent = '怎麼重新加入主畫面？';
  steps.appendChild(summary);
  for (const line of [
    '重新加入前，先確認資料已同步（離線時記的帳還沒上傳的話，刪除 App 可能會一起刪掉）。',
    'iPhone／iPad：主畫面 App 和 Safari 的資料是分開的。按下方「複製加入主畫面連結」，在 Safari 貼上開啟，再按「分享 → 加入主畫面」。新加入的 App 需要重新登入一次。',
    'Android：Chrome 之後開啟時可能會自動詢問是否更新圖示；沒有的話，移除 App 後用 Chrome 開啟網站，從選單「加到主畫面」重新安裝。部分手機可能仍顯示原本的圖示。',
  ]) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = line;
    steps.appendChild(p);
  }
  const copy = addButton(steps, '複製加入主畫面連結', () => {
    const url = appIconInstallUrl(location.origin, readAppIcon());
    void copyText(url).then((ok) => showToast(ok ? '已複製連結，請在 Safari 貼上開啟' : `請手動複製：${url}`, ok ? 'success' : undefined));
  });
  copy.className = 'btn btn-outline btn-sm';
  region.appendChild(steps);

  function sync(): void {
    const current = readAppIcon();
    for (const { icon, card } of cards) {
      card.classList.toggle('active', icon === current);
      card.setAttribute('aria-pressed', String(icon === current));
      card.setAttribute('aria-label', `${APP_ICONS[icon].name} App 圖示`);
    }
  }
  sync();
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

  const splashToggle = document.createElement('label');
  splashToggle.className = 'theme-switch';
  const splashCheckbox = document.createElement('input');
  splashCheckbox.type = 'checkbox';
  splashCheckbox.id = 'launchSplashToggle';
  splashCheckbox.checked = isLaunchSplashEnabled();
  splashCheckbox.addEventListener('change', () => {
    setLaunchSplashEnabled(splashCheckbox.checked);
  });
  splashToggle.appendChild(splashCheckbox);
  splashToggle.appendChild(document.createTextNode('開啟 App 時播放開場動畫'));
  region.appendChild(splashToggle);
  const splashHint = document.createElement('p');
  splashHint.className = 'muted';
  splashHint.style.marginTop = '-4px';
  splashHint.textContent = '下次開啟 App 時生效';
  region.appendChild(splashHint);

  if (isIosDevice()) {
    const iosToggle = document.createElement('label');
    iosToggle.className = 'theme-switch';
    const iosCheckbox = document.createElement('input');
    iosCheckbox.type = 'checkbox';
    iosCheckbox.id = 'iosStartupImageToggle';
    iosCheckbox.checked = isIosStartupImageEnabled();
    iosCheckbox.addEventListener('change', () => {
      setIosStartupImageEnabled(iosCheckbox.checked);
    });
    iosToggle.appendChild(iosCheckbox);
    iosToggle.appendChild(document.createTextNode('iPhone 主畫面 App 開啟時顯示啟動圖'));
    region.appendChild(iosToggle);
    const iosHint = document.createElement('p');
    iosHint.className = 'muted';
    iosHint.style.marginTop = '-4px';
    iosHint.textContent = '只影響 iPhone。開啟時，從主畫面打開 App 會先顯示開場底色，不會閃白畫面。切換或換主題後要重新加入主畫面才會生效：先確認帳目都已同步（還有待同步的帳目時不要刪除 App），刪除主畫面的金流嶼，再用 Safari 開啟網站，選好主題與這個開關、重新載入頁面後，按「分享 → 加入主畫面」。';
    region.appendChild(iosHint);
  }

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

  renderAppIconPicker(region);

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

  // v2.74.0（Pkg W1）：鎖屏、主畫面各一組遮罩與模糊；（Pkg W2）主畫面桌布上的文字顏色
  type SliderKey = 'lockPanelTransparency' | 'lockDimPct' | 'lockBlurPx' | 'appDimPct' | 'appBlurPx';
  const sliders: { key: SliderKey; slider: HTMLInputElement; output: HTMLOutputElement; unit: string }[] = [];
  const groupNotes: { surface: 'lock' | 'app'; note: HTMLElement }[] = [];
  const addSliderGroup = (surface: 'lock' | 'app', title: string, items: readonly (readonly [SliderKey, string, number, number, string])[]) => {
    const head = document.createElement('div');
    head.className = 'theme-subhead';
    const name = document.createElement('strong');
    name.textContent = title;
    const note = document.createElement('span');
    note.className = 'theme-subhead-note';
    note.textContent = '未套用';
    head.appendChild(name);
    head.appendChild(note);
    region.appendChild(head);
    groupNotes.push({ surface, note });
    for (const [key, label, min, max, unit] of items) {
      const wrapper = document.createElement('label');
      wrapper.className = 'theme-control';
      const slider = document.createElement('input');
      slider.type = 'range';
      slider.min = String(min);
      slider.max = String(max);
      slider.value = String(config[key]);
      slider.dataset.wallpaperSetting = key;
      const output = document.createElement('output');
      output.value = `${slider.value}${unit}`;
      slider.setAttribute('aria-label', `${title}${label}`);
      slider.addEventListener('input', () => {
        config = { ...readWallpaperConfig(), [key]: Number(slider.value) };
        output.value = `${slider.value}${unit}`;
        slider.setAttribute('aria-valuetext', output.value);
        applyWallpaperAdjustments(document, config);
        storeWallpaperConfig(config);
        syncInk();
      });
      slider.setAttribute('aria-valuetext', output.value);
      for (const node of [document.createTextNode(label), slider, output]) wrapper.appendChild(node);
      region.appendChild(wrapper);
      sliders.push({ key, slider, output, unit });
    }
  };
  addSliderGroup('lock', '鎖屏', [
    ['lockPanelTransparency', '密碼區透明度', 0, 100, '%'],
    ['lockDimPct', '遮罩濃度', 0, DIM_MAX, '%'],
    ['lockBlurPx', '模糊', 0, BLUR_MAX, ' px'],
  ]);
  addSliderGroup('app', '主畫面', [
    ['appDimPct', '遮罩濃度', 0, DIM_MAX, '%'],
    ['appBlurPx', '模糊', 0, BLUR_MAX, ' px'],
  ]);

  const inkRow = document.createElement('div');
  inkRow.className = 'theme-control theme-ink-row';
  inkRow.id = 'themeWallpaperInk';
  inkRow.setAttribute('role', 'group');
  inkRow.setAttribute('aria-label', '桌布上的文字');
  inkRow.appendChild(document.createTextNode('桌布上的文字'));
  const inkChoices = document.createElement('div');
  inkChoices.className = 'theme-ink-choices';
  const inkButtons = (([['auto', '自動'], ['light', '淺色'], ['dark', '深色']]) as const).map(([value, label]) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'chip-btn sm';
    button.textContent = label;
    button.dataset.ink = value;
    button.addEventListener('click', () => {
      config = { ...readWallpaperConfig(), appInk: value };
      storeWallpaperConfig(config);
      applyWallpaperAdjustments(document, config);
      syncInk();
    });
    inkChoices.appendChild(button);
    return { value, button };
  });
  inkRow.appendChild(inkChoices);
  const inkNote = document.createElement('span');
  inkNote.className = 'theme-subhead-note';
  inkRow.appendChild(inkNote);
  region.appendChild(inkRow);

  function syncInk(): void {
    const hasApp = document.documentElement.dataset.hasAppWallpaper === 'true';
    inkRow.hidden = !hasApp;
    for (const { value, button } of inkButtons) {
      const chosen = value === config.appInk;
      button.classList.toggle('active', chosen);
      button.setAttribute('aria-pressed', String(chosen));
    }
    const ink = resolveWallpaperInk(config);
    inkNote.textContent = config.appInk === 'auto' && ink ? `目前：${ink === 'light' ? '淺色字' : '深色字'}` : '';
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
    for (const { key, slider, output, unit } of sliders) {
      if (document.activeElement === slider) continue;
      slider.value = String(config[key]);
      output.value = `${slider.value}${unit}`;
      slider.setAttribute('aria-valuetext', output.value);
    }
    for (const { surface, note } of groupNotes) {
      note.hidden = surface === 'lock' ? config.lockEnabled : config.appEnabled;
    }
    syncInk();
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
