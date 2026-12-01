import { EXPIRE_MS, FRAME_STALE_MS, MIN_CUE_CONFIDENCE } from "./constants.ts";
import { applyH, type Homography } from "./homography.ts";
import { predictShot, type TableBall } from "./trajectory.ts";
import type { AimEstimate, HeldShot, Point, Prediction, Reason, ShotGeometry, Track } from "./types.ts";

export type FrameStamp = { id: number; timestamp: number };

export type ResolveInput = {
  now: number;
  calibrated: boolean;
  quadValid: boolean;
  frame: FrameStamp | null;
  tracks: readonly Track[];
  aim: { dir: Point; confidence: number } | null;
  pockets: readonly Point[];
  previous: HeldShot | null;
};

function hidden(reason: Reason, frameId: number | null = null): Prediction {
  return { status: "hidden", reason, geometry: null, held: null, frameId, confidence: 0 };
}

function holdOr(previous: HeldShot | null, now: number, reason: Reason, frameId: number | null): Prediction {
  if (previous && now >= previous.at && now - previous.at > EXPIRE_MS) {
    return hidden("prediction-expired", frameId);
  }
  if (previous && now >= previous.at && now - previous.at <= EXPIRE_MS) {
    return {
      status: "held",
      reason: "briefly-missing",
      geometry: previous.geometry,
      held: previous,
      frameId: previous.frameId,
      confidence: previous.confidence,
    };
  }
  return hidden(reason, frameId);
}

function geometryOk(g: ShotGeometry): boolean {
  const pts = g.cuePath;
  if (pts.length < 2) return false;
  for (const p of pts) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return false;
    if (Math.abs(p.x) > 8 || Math.abs(p.y) > 8) return false;
  }
  return true;
}

export function resolvePrediction(input: ResolveInput): Prediction {
  const { now, frame, previous } = input;
  if (!input.calibrated) return hidden("no-calibration");
  if (!input.quadValid) return hidden("invalid-calibration");

  const frameFresh =
    frame !== null && now >= frame.timestamp && now - frame.timestamp <= FRAME_STALE_MS;
  if (!frameFresh) return holdOr(previous, now, "no-frame", frame?.id ?? null);

  const cue = input.tracks.find((t) => t.role === "cue" && t.freshness === "fresh") ?? null;
  if (!cue) return holdOr(previous, now, "ball-not-detected", frame.id);
  if (cue.confidence < MIN_CUE_CONFIDENCE) return holdOr(previous, now, "low-confidence", frame.id);
  if (!input.aim || input.aim.confidence < 0.15) {
    return holdOr(previous, now, "cue-direction-unavailable", frame.id);
  }
  const dir = input.aim.dir;
  if (!Number.isFinite(dir.x) || !Number.isFinite(dir.y) || Math.hypot(dir.x, dir.y) < 0.5) {
    return holdOr(previous, now, "cue-direction-unavailable", frame.id);
  }

  const objects: TableBall[] = input.tracks
    .filter((t) => t.role === "object" && t.freshness === "fresh")
    .map((t) => ({ x: t.x, y: t.y, radius: t.radius }));

  const geometry = predictShot(
    { x: cue.x, y: cue.y, radius: cue.radius },
    { x: dir.x, y: dir.y },
    objects,
    input.pockets,
  );
  if (!geometry || !geometryOk(geometry)) {
    return holdOr(previous, now, "invalid-trajectory", frame.id);
  }

  const held: HeldShot = {
    geometry,
    at: frame.timestamp,
    frameId: frame.id,
    confidence: Math.min(cue.confidence, input.aim.confidence),
  };
  return {
    status: "valid",
    reason: "ok",
    geometry,
    held,
    frameId: frame.id,
    confidence: held.confidence,
  };
}

export function shouldDrawLine(prediction: Prediction): boolean {
  if (prediction.status === "hidden") return false;
  const g = prediction.geometry;
  return g !== null && g.cuePath.length >= 2;
}

export function aimToTable(cueCss: Point, aim: AimEstimate, toTable: Homography): Point | null {
  const ahead = { x: cueCss.x + aim.dirX * 48, y: cueCss.y + aim.dirY * 48 };
  const a = applyH(toTable, cueCss);
  const b = applyH(toTable, ahead);
  if (!Number.isFinite(a.x) || !Number.isFinite(b.x)) return null;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return null;
  return { x: dx / len, y: dy / len };
}

export function radiusToTable(cueCss: Point, radiusCss: number, toTable: Homography): number {
  const a = applyH(toTable, cueCss);
  const bx = applyH(toTable, { x: cueCss.x + radiusCss, y: cueCss.y });
  const by = applyH(toTable, { x: cueCss.x, y: cueCss.y + radiusCss });
  if (!Number.isFinite(a.x) || !Number.isFinite(bx.x) || !Number.isFinite(by.x)) return 0.03;
  const r = (Math.hypot(bx.x - a.x, bx.y - a.y) + Math.hypot(by.x - a.x, by.y - a.y)) / 2;
  if (!Number.isFinite(r)) return 0.03;
  return Math.min(0.12, Math.max(0.018, r));
}

export function isNewerFrame(frameId: number, lastApplied: number): boolean {
  return frameId >= lastApplied;
}
