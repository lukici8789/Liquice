import type { Point, Quad, RGB } from "./types.ts";

/** Table length × width in cloth units. x is the long axis. */
export const TABLE_W = 2;
export const TABLE_H = 1;

export const TABLE_CORNERS: Quad = [
  { x: 0, y: 0 },
  { x: TABLE_W, y: 0 },
  { x: TABLE_W, y: TABLE_H },
  { x: 0, y: TABLE_H },
];

/** Slight keystone so the default grid is a real four-corner shape, not a screen rectangle. */
export const DEFAULT_CORNERS: Quad = [
  { x: 0.14, y: 0.3 },
  { x: 0.86, y: 0.28 },
  { x: 0.9, y: 0.82 },
  { x: 0.1, y: 0.8 },
];

export const DEFAULT_FELT: RGB = { r: 18, g: 92, b: 58 };

export const HOLD_MS = 140;
export const EXPIRE_MS = 240;
export const FRAME_STALE_MS = 280;
export const MIN_CUE_CONFIDENCE = 0.38;

export const POCKET_RADIUS = 0.078;

export function defaultPockets(): Point[] {
  const o = 0.04;
  return [
    { x: o, y: o },
    { x: TABLE_W / 2, y: 0.02 },
    { x: TABLE_W - o, y: o },
    { x: o, y: TABLE_H - o },
    { x: TABLE_W / 2, y: TABLE_H - 0.02 },
    { x: TABLE_W - o, y: TABLE_H - o },
  ];
}

export const REASON_TEXT: Record<string, string> = {
  ok: "Prediction live",
  "no-calibration": "No table calibration",
  "invalid-calibration": "Table shape is invalid — uncross the corners",
  "no-frame": "No new frame",
  "ball-not-detected": "Cue ball not detected",
  "cue-direction-unavailable": "Cue direction unavailable",
  "low-confidence": "Detection confidence too low",
  "invalid-trajectory": "Invalid trajectory",
  "prediction-expired": "Prediction expired",
  "briefly-missing": "Holding last aim — detection blinked",
};
