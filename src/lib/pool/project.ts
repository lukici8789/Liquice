import { applyH, type Homography } from "./homography.ts";
import type { Measurement } from "./tracking.ts";
import type { Point, RawBall, TrackRole } from "./types.ts";

export function analysisToCss(
  x: number,
  y: number,
  radius: number,
  bbox: Point,
  scale: number,
): { x: number; y: number; radius: number } {
  return {
    x: bbox.x + x / scale,
    y: bbox.y + y / scale,
    radius: radius / scale,
  };
}

export function ballToMeasurement(
  css: Point,
  radiusCss: number,
  raw: Pick<RawBall, "confidence" | "luma">,
  role: TrackRole,
  toTable: Homography,
): Measurement | null {
  const p = applyH(toTable, css);
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
  const bx = applyH(toTable, { x: css.x + radiusCss, y: css.y });
  const by = applyH(toTable, { x: css.x, y: css.y + radiusCss });
  if (!Number.isFinite(bx.x) || !Number.isFinite(by.x)) return null;
  const radius =
    (Math.hypot(bx.x - p.x, bx.y - p.y) + Math.hypot(by.x - p.x, by.y - p.y)) / 2;
  if (!Number.isFinite(radius)) return null;
  return {
    x: p.x,
    y: p.y,
    radius: Math.min(0.12, Math.max(0.018, radius)),
    confidence: raw.confidence,
    luma: raw.luma,
    role,
  };
}
