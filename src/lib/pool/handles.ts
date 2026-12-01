import { centroid, pointInPoly } from "./geom.ts";
import type { Point } from "./types.ts";

export type HandleHit =
  | { kind: "rotate" }
  | { kind: "corner"; index: number }
  | { kind: "edge"; index: number }
  | { kind: "move" }
  | { kind: "none" };

export type OverlayMode = "edit" | "aim";

export function rotateHandlePosition(corners: readonly Point[]): Point {
  const c = centroid(corners);
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of corners) {
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const above = minY - 36;
  if (above >= 8) return { x: c.x, y: above };
  return { x: c.x, y: maxY + 36 };
}

export function hitTest(
  corners: readonly Point[],
  rotateAt: Point,
  p: Point,
  radius = 24,
): HandleHit {
  if (Math.hypot(p.x - rotateAt.x, p.y - rotateAt.y) <= radius) return { kind: "rotate" };
  for (let i = 0; i < corners.length; i++) {
    if (Math.hypot(p.x - corners[i].x, p.y - corners[i].y) <= radius) {
      return { kind: "corner", index: i };
    }
  }
  for (let i = 0; i < corners.length; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % corners.length];
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    if (Math.hypot(p.x - mid.x, p.y - mid.y) <= radius) return { kind: "edge", index: i };
  }
  if (pointInPoly(p, corners)) return { kind: "move" };
  return { kind: "none" };
}

/** Edit mode owns touches so the game underneath does not move. Aim mode does not. */
export function overlayCapturesPointers(mode: OverlayMode): boolean {
  return mode === "edit";
}

export function showCalibrationChrome(mode: OverlayMode): boolean {
  return mode === "edit";
}
