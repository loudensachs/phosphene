// NERVE — output crop: a rectangle of the output frame, in 0..1 of its width and height, that the export,
// the output window and the viewer's preview are cut down to.
import type { Settings } from './types';

export interface CropRect { x: number; y: number; w: number; h: number }

/** Smallest crop, as a fraction of each side. */
export const MIN_CROP = 0.02;

/** The project's crop, or null when it is missing or covers the whole frame. */
export function activeCrop(s: Settings): CropRect | null {
  const c = s.crop;
  if (!c) return null;
  if (c.x <= 1e-4 && c.y <= 1e-4 && c.w >= 1 - 1e-4 && c.h >= 1 - 1e-4) return null;
  return c;
}

/** Keep a crop inside the frame and above the minimum size. */
export function clampCrop(c: CropRect): CropRect {
  const w = Math.min(1, Math.max(MIN_CROP, c.w)), h = Math.min(1, Math.max(MIN_CROP, c.h));
  return { x: Math.min(1 - w, Math.max(0, c.x)), y: Math.min(1 - h, Math.max(0, c.y)), w, h };
}

/** The crop in pixels of a W × H frame, with even width and height (4:2:0 encoders need them) and inside the frame. */
export function cropPixels(c: CropRect | null, W: number, H: number): { x: number; y: number; w: number; h: number } {
  if (!c) return { x: 0, y: 0, w: W, h: H };
  const w = Math.max(2, Math.min(W, Math.round((c.w * W) / 2) * 2)), h = Math.max(2, Math.min(H, Math.round((c.h * H) / 2) * 2));
  const x = Math.min(W - w, Math.max(0, Math.round(c.x * W))), y = Math.min(H - h, Math.max(0, Math.round(c.y * H)));
  return { x, y, w, h };
}

/** The largest centred crop of aspect `a` (width / height, in pixels) in a W × H frame. */
export function cropForAspect(a: number, W: number, H: number): CropRect {
  let w = 1, h = (W / a) / H;
  if (h > 1) { h = 1; w = (H * a) / W; }
  return { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
}

/** As a [x, y, w, h] tuple for shaders; the whole frame when there is no crop. */
export const cropVec = (c: CropRect | null): [number, number, number, number] => (c ? [c.x, c.y, c.w, c.h] : [0, 0, 1, 1]);
