/**
 * v2.56.1: 底部面板「往下滑關閉」手勢（觸控／觸控筆）。
 *
 * - 只回應觸控事件，滑鼠操作不受影響（電腦版維持點背景不關閉的防誤觸設計）。
 * - 面板內容已往下捲動時不啟動，讓使用者先正常捲回頂端；從輸入框、下拉選單、
 *   可橫向捲動的區塊或標記 `data-no-swipe-dismiss` 的元素開始拖曳也不啟動。
 * - 放開時拖曳距離超過門檻，或往下甩的速度夠快，就關閉；否則彈回原位。
 */

/** 開始判定方向前的最小移動距離（px） */
export const SWIPE_SLOP_PX = 8;
/** 快速往下甩時，最少要拖曳的距離（px） */
export const SWIPE_FLICK_MIN_PX = 40;
/** 判定為快速往下甩的速度（px/ms） */
export const SWIPE_FLICK_VELOCITY = 0.6;
const SWIPE_ANIM_MS = 200;

/** 拖曳距離門檻：面板高度的 25%，介於 80～160px */
export function swipeDismissDistance(sheetHeight: number): number {
  const h = Number.isFinite(sheetHeight) && sheetHeight > 0 ? sheetHeight : 0;
  return Math.min(160, Math.max(80, Math.round(h * 0.25)));
}

/** 放開手指時是否關閉面板 */
export function shouldDismissSwipe(dy: number, velocityPxPerMs: number, sheetHeight: number): boolean {
  if (!Number.isFinite(dy) || dy <= 0) return false;
  if (dy >= swipeDismissDistance(sheetHeight)) return true;
  return dy >= SWIPE_FLICK_MIN_PX && Number.isFinite(velocityPxPerMs) && velocityPxPerMs >= SWIPE_FLICK_VELOCITY;
}

/** 初次移動是否為「往下」拖曳（垂直分量大於水平分量）；尚未超過容許誤差時回傳 null */
export function classifySwipeStart(dx: number, dy: number): 'down' | 'other' | null {
  if (Math.abs(dx) < SWIPE_SLOP_PX && Math.abs(dy) < SWIPE_SLOP_PX) return null;
  return dy > 0 && dy > Math.abs(dx) ? 'down' : 'other';
}

const BLOCKING_SELECTOR =
  'input, textarea, select, [contenteditable=""], [contenteditable="true"], [data-no-swipe-dismiss]';

function startsInsideScrolledOrBlocked(target: EventTarget | null, sheet: HTMLElement): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest(BLOCKING_SELECTOR)) return true;
  // 從目標往上到面板（含面板本身）：任何已往下捲動的容器或可橫向捲動的容器都交給原生捲動
  let node: Element | null = target;
  while (node) {
    if (node instanceof HTMLElement) {
      if (node.scrollTop > 0) return true;
      if (node !== sheet && node.scrollWidth > node.clientWidth + 1) {
        const overflowX = getComputedStyle(node).overflowX;
        if (overflowX === 'auto' || overflowX === 'scroll') return true;
      }
    }
    if (node === sheet) break;
    node = node.parentElement;
  }
  return false;
}

export interface SwipeToDismissOptions {
  /** 實際關閉面板（例如 closeModal） */
  onDismiss: () => void;
  /** 目前是否允許手勢（例如面板已開啟） */
  isEnabled?: () => boolean;
}

export function bindSwipeToDismiss(sheet: HTMLElement, opts: SwipeToDismissOptions): void {
  let state: 'idle' | 'pending' | 'dragging' = 'idle';
  let startX = 0;
  let startY = 0;
  let dy = 0;
  let prevY = 0;
  let prevT = 0;
  let lastY = 0;
  let lastT = 0;
  let animTimer: number | undefined;

  const clearStyles = () => {
    sheet.style.transition = '';
    sheet.style.transform = '';
  };

  const springBack = () => {
    sheet.style.transition = `transform ${SWIPE_ANIM_MS}ms ease-out`;
    sheet.style.transform = 'translateY(0)';
    window.clearTimeout(animTimer);
    animTimer = window.setTimeout(clearStyles, SWIPE_ANIM_MS + 20);
  };

  const dismiss = () => {
    sheet.style.transition = `transform ${SWIPE_ANIM_MS}ms ease-out`;
    sheet.style.transform = `translateY(${sheet.offsetHeight + 40}px)`;
    window.clearTimeout(animTimer);
    animTimer = window.setTimeout(() => {
      opts.onDismiss();
      clearStyles();
    }, SWIPE_ANIM_MS);
  };

  sheet.addEventListener(
    'touchstart',
    (e) => {
      state = 'idle';
      if (e.touches.length !== 1) return;
      if (opts.isEnabled && !opts.isEnabled()) return;
      if (startsInsideScrolledOrBlocked(e.target, sheet)) return;
      const t = e.touches[0];
      startX = t.clientX;
      startY = t.clientY;
      dy = 0;
      prevY = lastY = t.clientY;
      prevT = lastT = e.timeStamp;
      state = 'pending';
    },
    { passive: true }
  );

  sheet.addEventListener(
    'touchmove',
    (e) => {
      if (state === 'idle') return;
      if (e.touches.length !== 1) {
        if (state === 'dragging') springBack();
        state = 'idle';
        return;
      }
      const t = e.touches[0];
      const dx = t.clientX - startX;
      const rawDy = t.clientY - startY;
      if (state === 'pending') {
        const dir = classifySwipeStart(dx, rawDy);
        if (dir === null) return;
        if (dir === 'other') {
          state = 'idle';
          return;
        }
        state = 'dragging';
        window.clearTimeout(animTimer);
        sheet.style.transition = 'none';
      }
      // 拖曳中接管手勢，避免同時捲動頁面或觸發下拉重新整理
      if (e.cancelable) e.preventDefault();
      dy = Math.max(0, rawDy);
      prevY = lastY;
      prevT = lastT;
      lastY = t.clientY;
      lastT = e.timeStamp;
      sheet.style.transform = `translateY(${dy}px)`;
    },
    { passive: false }
  );

  const finish = (cancelled: boolean, endT: number) => {
    if (state !== 'dragging') {
      state = 'idle';
      return;
    }
    state = 'idle';
    const dt = lastT - prevT;
    // 停住一下才放開不算甩動
    const velocity = dt > 0 && endT - lastT <= 100 ? (lastY - prevY) / dt : 0;
    if (!cancelled && shouldDismissSwipe(dy, velocity, sheet.offsetHeight)) {
      dismiss();
    } else {
      springBack();
    }
  };

  sheet.addEventListener('touchend', (e) => finish(false, e.timeStamp), { passive: true });
  sheet.addEventListener('touchcancel', (e) => finish(true, e.timeStamp), { passive: true });
}
