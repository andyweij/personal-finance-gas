import {
  baseScaleFor,
  clampTransform,
  zoomAroundPoint,
  type CropFitMode,
  type CropGeometry,
  type CropTransform,
} from './imageCropLogic';
import { compressCroppedImage, MAX_IMAGE_FILE } from './themeMedia';

export type CropTargetKind = 'lock-wallpaper' | 'app-wallpaper' | 'sticker';

export interface CropResult {
  blob: Blob;
}

type WallpaperPreset = 'screen' | 'portrait' | 'original';

const MAX_ZOOM = 5;

function clampAspect(aspect: number): number {
  if (!Number.isFinite(aspect) || aspect <= 0) return 9 / 16;
  return Math.min(1.85, Math.max(0.42, aspect));
}

function screenAspect(): number {
  const w = window.innerWidth || 390;
  const h = window.innerHeight || 844;
  return clampAspect(w / h);
}

export async function openImageCropper(
  file: File,
  kind: CropTargetKind,
  customTitle?: string,
): Promise<CropResult | null> {
  if (!file.size || file.size > MAX_IMAGE_FILE) {
    throw new Error('請選擇 15 MB 以下的圖片');
  }

  const objectUrl = URL.createObjectURL(file);
  const sourceImage = new Image();
  sourceImage.src = objectUrl;
  try {
    await sourceImage.decode();
  } catch {
    URL.revokeObjectURL(objectUrl);
    throw new Error('無法讀取圖片，請改選 JPG、PNG 或 WebP');
  }

  const isSticker = kind === 'sticker';
  const isLockWallpaper = kind === 'lock-wallpaper';
  const prevFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  return new Promise<CropResult | null>((resolve, reject) => {
    let settled = false;
    let encoding = false;
    let preset: WallpaperPreset = 'screen';
    let fitMode: CropFitMode = isSticker ? 'contain' : 'cover';
    let frameWidth = 260;
    let frameHeight = 260;
    let transform: CropTransform = { zoom: 1, offsetX: 0, offsetY: 0 };

    const backdrop = document.createElement('div');
    backdrop.className = 'theme-cropper-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    const modalTitle = customTitle
      ?? (isSticker ? '裁切下排貼圖' : isLockWallpaper ? '裁切鎖屏桌布' : '裁切主畫面桌布');
    backdrop.setAttribute('aria-label', modalTitle);

    const dialog = document.createElement('div');
    dialog.className = 'theme-cropper-modal';

    // Header
    const head = document.createElement('div');
    head.className = 'theme-cropper-head';
    const titleEl = document.createElement('strong');
    titleEl.textContent = modalTitle;
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'icon-btn sm';
    closeBtn.setAttribute('aria-label', '取消裁切');
    closeBtn.textContent = '✕';
    head.appendChild(titleEl);
    head.appendChild(closeBtn);

    // Preset / Fit mode bar
    const modeBar = document.createElement('div');
    modeBar.className = 'theme-cropper-modes';
    const modeButtons: Array<{ id: string; btn: HTMLButtonElement }> = [];
    const options: Array<[string, string]> = isSticker
      ? [
          ['contain', '完整塞入'],
          ['cover', '填滿裁切'],
        ]
      : [
          ['screen', '符合螢幕'],
          ['portrait', '9:16 直式'],
          ['original', '原圖比例'],
        ];

    for (const [id, label] of options) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chip-btn';
      btn.textContent = label;
      btn.addEventListener('click', () => {
        if (encoding) return;
        if (isSticker) {
          fitMode = id as CropFitMode;
        } else {
          preset = id as WallpaperPreset;
        }
        transform = { zoom: 1, offsetX: 0, offsetY: 0 };
        syncModeButtons();
        layoutFrame();
      });
      modeBar.appendChild(btn);
      modeButtons.push({ id, btn });
    }

    // Interactive stage
    const stage = document.createElement('div');
    stage.className = 'theme-cropper-stage';

    const frame = document.createElement('div');
    frame.className = `theme-cropper-frame${isSticker ? ' is-sticker' : ''}`;

    const imgEl = document.createElement('img');
    imgEl.src = objectUrl;
    imgEl.alt = '預覽裁切圖片';
    imgEl.draggable = false;
    imgEl.className = 'theme-cropper-img';

    const grid = document.createElement('div');
    grid.className = 'theme-cropper-grid';
    grid.setAttribute('aria-hidden', 'true');

    frame.appendChild(imgEl);
    frame.appendChild(grid);

    // Optional lock-screen guide overlay so user can position face/subject cleanly around PIN pad
    let lockGuideEl: HTMLElement | null = null;
    if (isLockWallpaper) {
      lockGuideEl = document.createElement('div');
      lockGuideEl.className = 'theme-cropper-lock-guide';
      lockGuideEl.setAttribute('aria-hidden', 'true');
      lockGuideEl.innerHTML =
        '<div class="tcg-avatar"></div>' +
        '<div class="tcg-dots"><span></span><span></span><span></span><span></span></div>' +
        '<div class="tcg-pad">' +
        '<span></span><span></span><span></span>' +
        '<span></span><span></span><span></span>' +
        '<span></span><span></span><span></span>' +
        '<i></i><span></span><i></i>' +
        '</div>';
      frame.appendChild(lockGuideEl);
    }

    stage.appendChild(frame);

    // Hint + guide toggle row
    const hintRow = document.createElement('div');
    hintRow.className = 'theme-cropper-hint-row';
    const hint = document.createElement('span');
    hint.className = 'muted';
    hint.textContent = '拖曳調整位置，雙指或滑桿縮放';
    hintRow.appendChild(hint);

    if (isLockWallpaper && lockGuideEl) {
      const guideLabel = document.createElement('label');
      guideLabel.className = 'theme-switch theme-cropper-guide-toggle';
      const guideCheck = document.createElement('input');
      guideCheck.type = 'checkbox';
      guideCheck.checked = true;
      guideCheck.addEventListener('change', () => {
        lockGuideEl?.classList.toggle('hidden', !guideCheck.checked);
      });
      guideLabel.appendChild(guideCheck);
      guideLabel.appendChild(document.createTextNode('密碼區參考線'));
      hintRow.appendChild(guideLabel);
    }

    // Zoom slider + reset
    const controls = document.createElement('div');
    controls.className = 'theme-control theme-cropper-controls';
    const zoomLabel = document.createElement('span');
    zoomLabel.textContent = '縮放';
    const zoomSlider = document.createElement('input');
    zoomSlider.type = 'range';
    zoomSlider.min = '1';
    zoomSlider.max = String(MAX_ZOOM);
    zoomSlider.step = '0.02';
    zoomSlider.value = '1';
    zoomSlider.setAttribute('aria-label', '裁切縮放倍率');
    const zoomOut = document.createElement('output');
    zoomOut.value = '1.0×';
    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'btn btn-outline btn-sm';
    resetBtn.textContent = '重設';
    for (const node of [zoomLabel, zoomSlider, zoomOut, resetBtn]) controls.appendChild(node);

    // Footer actions
    const footer = document.createElement('div');
    footer.className = 'theme-cropper-footer';
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn btn-outline';
    cancelBtn.textContent = '取消';
    const confirmBtn = document.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.className = 'btn btn-primary';
    confirmBtn.textContent = '套用裁切';
    footer.appendChild(cancelBtn);
    footer.appendChild(confirmBtn);

    for (const node of [head, modeBar, stage, hintRow, controls, footer]) dialog.appendChild(node);
    backdrop.appendChild(dialog);
    document.body.appendChild(backdrop);

    function currentGeometry(): CropGeometry {
      return {
        imageWidth: sourceImage.naturalWidth,
        imageHeight: sourceImage.naturalHeight,
        frameWidth,
        frameHeight,
        fitMode,
      };
    }

    function currentAspect(): number {
      if (isSticker) return 1;
      if (preset === 'portrait') return 9 / 16;
      if (preset === 'original') {
        return clampAspect(sourceImage.naturalWidth / Math.max(1, sourceImage.naturalHeight));
      }
      return screenAspect();
    }

    function syncModeButtons(): void {
      const activeId = isSticker ? fitMode : preset;
      for (const { id, btn } of modeButtons) {
        const active = id === activeId;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
      }
    }

    function renderTransform(): void {
      const geo = currentGeometry();
      transform = clampTransform(geo, transform, MAX_ZOOM);
      const baseScale = baseScaleFor(geo);
      const baseW = geo.imageWidth * baseScale;
      const baseH = geo.imageHeight * baseScale;
      imgEl.style.width = `${baseW}px`;
      imgEl.style.height = `${baseH}px`;
      imgEl.style.marginLeft = `${-baseW / 2}px`;
      imgEl.style.marginTop = `${-baseH / 2}px`;
      imgEl.style.transform = `translate(${transform.offsetX}px, ${transform.offsetY}px) scale(${transform.zoom})`;
      zoomSlider.value = transform.zoom.toFixed(2);
      zoomOut.value = `${transform.zoom.toFixed(1)}×`;
      zoomSlider.setAttribute('aria-valuetext', zoomOut.value);
    }

    function layoutFrame(): void {
      const rect = stage.getBoundingClientRect();
      const maxW = Math.max(160, (rect.width || 300) - 16);
      const maxH = Math.max(180, (rect.height || 320) - 16);
      const aspect = currentAspect();
      let w = maxW;
      let h = w / aspect;
      if (h > maxH) {
        h = maxH;
        w = h * aspect;
      }
      frameWidth = Math.max(120, Math.round(w));
      frameHeight = Math.max(120, Math.round(h));
      frame.style.width = `${frameWidth}px`;
      frame.style.height = `${frameHeight}px`;
      renderTransform();
    }

    // Pointer drag & pinch-to-zoom
    const pointers = new Map<number, { x: number; y: number }>();
    let pinchStartDist = 0;
    let pinchStartZoom = 1;
    let lastPanX = 0;
    let lastPanY = 0;

    function pointerMidpoint(): { x: number; y: number; dist: number } {
      const pts = Array.from(pointers.values());
      const a = pts[0];
      const b = pts[1];
      return {
        x: (a.x + b.x) / 2,
        y: (a.y + b.y) / 2,
        dist: Math.hypot(b.x - a.x, b.y - a.y),
      };
    }

    frame.addEventListener('pointerdown', (e) => {
      if (encoding) return;
      e.preventDefault();
      try { frame.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      frame.classList.add('dragging');
      if (pointers.size === 1) {
        lastPanX = e.clientX;
        lastPanY = e.clientY;
      } else if (pointers.size === 2) {
        const mid = pointerMidpoint();
        pinchStartDist = Math.max(10, mid.dist);
        pinchStartZoom = transform.zoom;
        lastPanX = mid.x;
        lastPanY = mid.y;
      }
    });

    frame.addEventListener('pointermove', (e) => {
      if (!pointers.has(e.pointerId) || encoding) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 1) {
        const dx = e.clientX - lastPanX;
        const dy = e.clientY - lastPanY;
        lastPanX = e.clientX;
        lastPanY = e.clientY;
        transform = {
          ...transform,
          offsetX: transform.offsetX + dx,
          offsetY: transform.offsetY + dy,
        };
        renderTransform();
      } else if (pointers.size === 2) {
        const mid = pointerMidpoint();
        const rect = frame.getBoundingClientRect();
        const anchorX = mid.x - (rect.left + rect.width / 2);
        const anchorY = mid.y - (rect.top + rect.height / 2);
        const nextZoom = pinchStartZoom * (mid.dist / pinchStartDist);
        const panDx = mid.x - lastPanX;
        const panDy = mid.y - lastPanY;
        lastPanX = mid.x;
        lastPanY = mid.y;
        const zoomed = zoomAroundPoint(currentGeometry(), transform, nextZoom, anchorX, anchorY, MAX_ZOOM);
        transform = {
          zoom: zoomed.zoom,
          offsetX: zoomed.offsetX + panDx,
          offsetY: zoomed.offsetY + panDy,
        };
        renderTransform();
      }
    });

    const releasePointer = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      if (pointers.size === 1) {
        const [remaining] = Array.from(pointers.values());
        lastPanX = remaining.x;
        lastPanY = remaining.y;
      } else if (pointers.size === 0) {
        frame.classList.remove('dragging');
      }
    };
    frame.addEventListener('pointerup', releasePointer);
    frame.addEventListener('pointercancel', releasePointer);

    // Mouse wheel zoom
    frame.addEventListener('wheel', (e) => {
      if (encoding) return;
      e.preventDefault();
      const rect = frame.getBoundingClientRect();
      const anchorX = e.clientX - (rect.left + rect.width / 2);
      const anchorY = e.clientY - (rect.top + rect.height / 2);
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      transform = zoomAroundPoint(currentGeometry(), transform, transform.zoom * factor, anchorX, anchorY, MAX_ZOOM);
      renderTransform();
    }, { passive: false });

    zoomSlider.addEventListener('input', () => {
      if (encoding) return;
      const nextZoom = Number(zoomSlider.value);
      transform = zoomAroundPoint(currentGeometry(), transform, nextZoom, 0, 0, MAX_ZOOM);
      renderTransform();
    });

    resetBtn.addEventListener('click', () => {
      if (encoding) return;
      transform = { zoom: 1, offsetX: 0, offsetY: 0 };
      renderTransform();
    });

    const onResize = () => layoutFrame();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !encoding) {
        e.stopPropagation();
        finish(null);
      }
    };

    function cleanup(): void {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKeyDown, true);
      backdrop.remove();
      URL.revokeObjectURL(objectUrl);
      if (prevFocused && document.contains(prevFocused)) {
        prevFocused.focus({ preventScroll: true });
      }
    }

    function finish(result: CropResult | null, err?: unknown): void {
      if (settled) return;
      settled = true;
      cleanup();
      if (err !== undefined) reject(err);
      else resolve(result);
    }

    cancelBtn.addEventListener('click', () => { if (!encoding) finish(null); });
    closeBtn.addEventListener('click', () => { if (!encoding) finish(null); });
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop && !encoding) finish(null); });

    confirmBtn.addEventListener('click', async () => {
      if (encoding) return;
      encoding = true;
      confirmBtn.disabled = true;
      cancelBtn.disabled = true;
      closeBtn.disabled = true;
      confirmBtn.textContent = '處理中…';
      try {
        const blob = await compressCroppedImage(
          sourceImage,
          isSticker ? 'sticker' : 'wallpaper',
          currentGeometry(),
          transform,
        );
        finish({ blob });
      } catch (err) {
        finish(null, err);
      }
    });

    window.addEventListener('resize', onResize);
    window.addEventListener('keydown', onKeyDown, true);
    syncModeButtons();
    layoutFrame();
    confirmBtn.focus({ preventScroll: true });
  });
}
