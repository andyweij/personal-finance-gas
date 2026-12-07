import { describe, expect, it } from 'vitest';
import {
  baseScaleFor,
  clampTransform,
  computeCanvasDrawParams,
  computeCropOutputSize,
  zoomAroundPoint,
  type CropGeometry,
} from '../web/src/ui/imageCropLogic';

describe('imageCropLogic', () => {
  const landscapeWallpaper: CropGeometry = {
    imageWidth: 1600,
    imageHeight: 900,
    frameWidth: 200,
    frameHeight: 400,
    fitMode: 'cover',
  };

  const tallSticker: CropGeometry = {
    imageWidth: 200,
    imageHeight: 400,
    frameWidth: 200,
    frameHeight: 200,
    fitMode: 'contain',
  };

  it('computes cover and contain base scales accurately', () => {
    expect(baseScaleFor(landscapeWallpaper)).toBeCloseTo(400 / 900, 6);
    expect(baseScaleFor(tallSticker)).toBeCloseTo(200 / 400, 6);
  });

  it('clamps pan offsets to keep image covering the frame in cover mode', () => {
    // At zoom=1 in cover mode: renderedW = 1600*(400/900) = 711.11, frameW = 200 -> maxOffsetX = 255.555
    // renderedH = 400, frameH = 400 -> maxOffsetY = 0
    const clamped = clampTransform(landscapeWallpaper, { zoom: 1, offsetX: 999, offsetY: -200 });
    expect(clamped.zoom).toBe(1);
    expect(clamped.offsetX).toBeCloseTo((1600 * (400 / 900) - 200) / 2, 4);
    expect(clamped.offsetY).toBe(0);
  });

  it('keeps undersized contain dimension centered until zoomed past frame edge', () => {
    const atOne = clampTransform(tallSticker, { zoom: 1, offsetX: 80, offsetY: 80 });
    expect(atOne.offsetX).toBe(0);
    expect(atOne.offsetY).toBe(0);

    // At zoom=3, renderedW = 200*0.5*3 = 300 (>200), renderedH = 400*0.5*3 = 600 (>200)
    const atThree = clampTransform(tallSticker, { zoom: 3, offsetX: 500, offsetY: -500 });
    expect(atThree.offsetX).toBeCloseTo(50, 4);
    expect(atThree.offsetY).toBeCloseTo(-200, 4);
  });

  it('zooms around an off-center anchor while respecting clamp bounds', () => {
    const start = { zoom: 2, offsetX: 0, offsetY: 0 };
    const zoomed = zoomAroundPoint(landscapeWallpaper, start, 4, 40, -60, 5);
    expect(zoomed.zoom).toBe(4);
    // Point at (40, -60) moves away from center by 2x -> offset shifts by (-40, +60)
    expect(zoomed.offsetX).toBeCloseTo(-40, 4);
    expect(zoomed.offsetY).toBeCloseTo(60, 4);
  });

  it('produces Safari-safe in-bounds drawImage parameters for cover wallpaper crop', () => {
    const draw = computeCanvasDrawParams(
      landscapeWallpaper,
      { zoom: 1, offsetX: 0, offsetY: 0 },
      720,
      1440,
    );
    expect(draw.sx).toBeGreaterThanOrEqual(0);
    expect(draw.sy).toBeCloseTo(0, 4);
    expect(draw.sw).toBeCloseTo(450, 4);
    expect(draw.sh).toBeCloseTo(900, 4);
    expect(draw.dx).toBeCloseTo(0, 4);
    expect(draw.dy).toBeCloseTo(0, 4);
    expect(draw.dw).toBeCloseTo(720, 4);
    expect(draw.dh).toBeCloseTo(1440, 4);
  });

  it('maps contain sticker transparent padding cleanly into destination rect without negative sx', () => {
    const draw = computeCanvasDrawParams(
      tallSticker,
      { zoom: 1, offsetX: 0, offsetY: 0 },
      128,
      128,
    );
    expect(draw.sx).toBe(0);
    expect(draw.sy).toBe(0);
    expect(draw.sw).toBe(200);
    expect(draw.sh).toBe(400);
    expect(draw.dx).toBeCloseTo(32, 4);
    expect(draw.dy).toBeCloseTo(0, 4);
    expect(draw.dw).toBeCloseTo(64, 4);
    expect(draw.dh).toBeCloseTo(128, 4);
  });

  it('crops cleanly into the upper region of a zoomed sticker', () => {
    // At zoom=4, scale=2, frame(200x200) covers 100x100 natural px; maxOffsetY = (800-200)/2 = 300 (top edge)
    const draw = computeCanvasDrawParams(
      tallSticker,
      { zoom: 4, offsetX: 0, offsetY: 300 },
      128,
      128,
    );
    expect(draw.sx).toBeCloseTo(50, 4);
    expect(draw.sy).toBeCloseTo(0, 4);
    expect(draw.sw).toBeCloseTo(100, 4);
    expect(draw.sh).toBeCloseTo(100, 4);
    expect(draw.dx).toBeCloseTo(0, 4);
    expect(draw.dy).toBeCloseTo(0, 4);
    expect(draw.dw).toBeCloseTo(128, 4);
    expect(draw.dh).toBeCloseTo(128, 4);
  });

  it('computes proportional output sizes bounded by maxEdge', () => {
    expect(computeCropOutputSize(180, 320, 1440)).toEqual([810, 1440]);
    expect(computeCropOutputSize(320, 180, 1440)).toEqual([1440, 810]);
    expect(computeCropOutputSize(200, 200, 128)).toEqual([128, 128]);
  });
});
