import { describe, expect, it } from 'vitest';
import {
  classifySwipeStart,
  shouldDismissSwipe,
  SWIPE_FLICK_MIN_PX,
  SWIPE_FLICK_VELOCITY,
  swipeDismissDistance,
} from '../web/src/ui/sheetSwipe';

describe('v2.56.1 往下滑關閉面板', () => {
  it('距離門檻為面板高度 25%，介於 80～160px', () => {
    expect(swipeDismissDistance(200)).toBe(80);
    expect(swipeDismissDistance(480)).toBe(120);
    expect(swipeDismissDistance(1200)).toBe(160);
    expect(swipeDismissDistance(Number.NaN)).toBe(80);
  });

  it('拖過門檻就關閉，未達門檻且慢速放開則彈回', () => {
    expect(shouldDismissSwipe(120, 0, 480)).toBe(true);
    expect(shouldDismissSwipe(119, 0.1, 480)).toBe(false);
    expect(shouldDismissSwipe(0, 5, 480)).toBe(false);
    expect(shouldDismissSwipe(-50, 5, 480)).toBe(false);
  });

  it('快速往下甩時，短距離也能關閉', () => {
    expect(shouldDismissSwipe(SWIPE_FLICK_MIN_PX, SWIPE_FLICK_VELOCITY, 800)).toBe(true);
    expect(shouldDismissSwipe(SWIPE_FLICK_MIN_PX - 1, 3, 800)).toBe(false);
    expect(shouldDismissSwipe(SWIPE_FLICK_MIN_PX, SWIPE_FLICK_VELOCITY - 0.01, 800)).toBe(false);
  });

  it('只有往下為主的拖曳才算關閉手勢', () => {
    expect(classifySwipeStart(2, 3)).toBeNull();
    expect(classifySwipeStart(2, 20)).toBe('down');
    expect(classifySwipeStart(30, 20)).toBe('other');
    expect(classifySwipeStart(0, -20)).toBe('other');
  });
});
