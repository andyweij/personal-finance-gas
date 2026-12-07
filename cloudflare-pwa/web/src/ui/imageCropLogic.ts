export type CropFitMode = 'cover' | 'contain';

export interface CropGeometry {
  imageWidth: number;
  imageHeight: number;
  frameWidth: number;
  frameHeight: number;
  fitMode: CropFitMode;
}

export interface CropTransform {
  /** Multiplier on top of baseScaleFor(geo), clamped to [1, maxZoom] */
  zoom: number;
  /** Pan offset in crop-frame CSS pixels relative to center */
  offsetX: number;
  /** Pan offset in crop-frame CSS pixels relative to center */
  offsetY: number;
}

export interface CanvasDrawParams {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  dx: number;
  dy: number;
  dw: number;
  dh: number;
}

export function baseScaleFor(geo: CropGeometry): number {
  const iw = Math.max(1, geo.imageWidth);
  const ih = Math.max(1, geo.imageHeight);
  const fw = Math.max(1, geo.frameWidth);
  const fh = Math.max(1, geo.frameHeight);
  return geo.fitMode === 'cover'
    ? Math.max(fw / iw, fh / ih)
    : Math.min(fw / iw, fh / ih);
}

export function clampTransform(
  geo: CropGeometry,
  transform: CropTransform,
  maxZoom = 5,
): CropTransform {
  const zoom = Number.isFinite(transform.zoom)
    ? Math.min(maxZoom, Math.max(1, transform.zoom))
    : 1;
  const scale = baseScaleFor(geo) * zoom;
  const renderedWidth = geo.imageWidth * scale;
  const renderedHeight = geo.imageHeight * scale;
  const maxOffsetX = Math.max(0, (renderedWidth - geo.frameWidth) / 2);
  const maxOffsetY = Math.max(0, (renderedHeight - geo.frameHeight) / 2);
  const offsetX = Number.isFinite(transform.offsetX)
    ? (Math.min(maxOffsetX, Math.max(-maxOffsetX, transform.offsetX)) || 0)
    : 0;
  const offsetY = Number.isFinite(transform.offsetY)
    ? (Math.min(maxOffsetY, Math.max(-maxOffsetY, transform.offsetY)) || 0)
    : 0;
  return { zoom, offsetX, offsetY };
}

/**
 * Zoom around a focal point `(anchorX, anchorY)` measured in CSS pixels from the crop-frame center,
 * keeping the image point under the user's fingers/cursor stationary.
 */
export function zoomAroundPoint(
  geo: CropGeometry,
  current: CropTransform,
  nextZoom: number,
  anchorX: number,
  anchorY: number,
  maxZoom = 5,
): CropTransform {
  const clampedCur = clampTransform(geo, current, maxZoom);
  const targetZoom = Number.isFinite(nextZoom)
    ? Math.min(maxZoom, Math.max(1, nextZoom))
    : clampedCur.zoom;
  const ratio = targetZoom / clampedCur.zoom;
  const offsetX = anchorX - (anchorX - clampedCur.offsetX) * ratio;
  const offsetY = anchorY - (anchorY - clampedCur.offsetY) * ratio;
  return clampTransform(geo, { zoom: targetZoom, offsetX, offsetY }, maxZoom);
}

/**
 * Compute Safari-safe `ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh)` parameters
 * where `(sx, sy, sw, sh)` is guaranteed to stay inside `[0, imageWidth] x [0, imageHeight]`.
 * In `contain` mode at low zoom, transparent margins are mapped cleanly into `(dx, dy, dw, dh)`.
 */
export function computeCanvasDrawParams(
  geo: CropGeometry,
  transform: CropTransform,
  outWidth: number,
  outHeight: number,
): CanvasDrawParams {
  const safe = clampTransform(geo, transform);
  const scale = baseScaleFor(geo) * safe.zoom;
  const rawSw = geo.frameWidth / scale;
  const rawSh = geo.frameHeight / scale;
  const rawSx = geo.imageWidth / 2 - (geo.frameWidth / 2 + safe.offsetX) / scale;
  const rawSy = geo.imageHeight / 2 - (geo.frameHeight / 2 + safe.offsetY) / scale;

  const sx = Math.max(0, Math.min(geo.imageWidth, rawSx));
  const sy = Math.max(0, Math.min(geo.imageHeight, rawSy));
  const sRight = Math.max(sx, Math.min(geo.imageWidth, rawSx + rawSw));
  const sBottom = Math.max(sy, Math.min(geo.imageHeight, rawSy + rawSh));
  const sw = Math.max(1e-3, sRight - sx);
  const sh = Math.max(1e-3, sBottom - sy);

  const dx = ((sx - rawSx) / rawSw) * outWidth;
  const dy = ((sy - rawSy) / rawSh) * outHeight;
  const dw = (sw / rawSw) * outWidth;
  const dh = (sh / rawSh) * outHeight;

  return { sx, sy, sw, sh, dx, dy, dw, dh };
}

export function computeCropOutputSize(
  frameWidth: number,
  frameHeight: number,
  maxEdge: number,
): [number, number] {
  const fw = Math.max(1, frameWidth);
  const fh = Math.max(1, frameHeight);
  const ratio = fw / fh;
  if (ratio >= 1) {
    return [maxEdge, Math.max(1, Math.round(maxEdge / ratio))];
  }
  return [Math.max(1, Math.round(maxEdge * ratio)), maxEdge];
}
