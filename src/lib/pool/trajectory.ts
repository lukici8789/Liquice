import { POCKET_RADIUS, TABLE_H, TABLE_W } from "./constants.ts";
import { normalize } from "./geom.ts";
import type { Point, ShotGeometry } from "./types.ts";

export type TableBall = { x: number; y: number; radius: number };

const MIN_T = 1e-4;
const MAX_BOUNCES = 4;
const MAX_TRAVEL = 6;

export function reflect(dir: Point, axis: "x" | "y"): Point {
  return axis === "x" ? { x: -dir.x, y: dir.y } : { x: dir.x, y: -dir.y };
}

/** Smallest positive ray hit against a circle, or null. `dir` must be a unit vector. */
export function rayCircle(origin: Point, dir: Point, center: Point, radius: number): number | null {
  const fx = origin.x - center.x;
  const fy = origin.y - center.y;
  const b = 2 * (fx * dir.x + fy * dir.y);
  const c = fx * fx + fy * fy - radius * radius;
  const disc = b * b - 4 * c;
  if (disc < 0) return null;
  const s = Math.sqrt(disc);
  const t1 = (-b - s) / 2;
  const t2 = (-b + s) / 2;
  if (t1 > MIN_T) return t1;
  if (t2 > MIN_T) return t2;
  return null;
}

function cushionTime(pos: Point, dir: Point, radius: number): { t: number; axis: "x" | "y" } | null {
  const insetL = radius;
  const insetR = TABLE_W - radius;
  const insetB = radius;
  const insetT = TABLE_H - radius;
  let best: { t: number; axis: "x" | "y" } | null = null;
  const consider = (t: number, axis: "x" | "y") => {
    if (t > MIN_T && (!best || t < best.t)) best = { t, axis };
  };
  if (dir.x > 1e-8) consider((insetR - pos.x) / dir.x, "x");
  else if (dir.x < -1e-8) consider((insetL - pos.x) / dir.x, "x");
  if (dir.y > 1e-8) consider((insetT - pos.y) / dir.y, "y");
  else if (dir.y < -1e-8) consider((insetB - pos.y) / dir.y, "y");
  return best;
}

type Trace = {
  points: Point[];
  bounces: number;
  pocketed: boolean;
  hitBall: number | null;
  dir: Point;
};

function trace(
  origin: Point,
  dirIn: Point,
  radius: number,
  balls: readonly TableBall[],
  pockets: readonly Point[],
  allowBalls: boolean,
): Trace | null {
  const dir0 = normalize(dirIn);
  if (!dir0) return null;
  if (!Number.isFinite(origin.x) || !Number.isFinite(origin.y)) return null;
  let pos = { x: origin.x, y: origin.y };
  let dir = dir0;
  const points: Point[] = [{ x: pos.x, y: pos.y }];
  let bounces = 0;
  let traveled = 0;

  for (let guard = 0; guard < 16 && traveled < MAX_TRAVEL; guard++) {
    const cush = cushionTime(pos, dir, radius);
    let tBall = Infinity;
    let ballI = -1;
    if (allowBalls) {
      for (let i = 0; i < balls.length; i++) {
        const t = rayCircle(pos, dir, balls[i], radius + balls[i].radius);
        if (t !== null && t < tBall) {
          tBall = t;
          ballI = i;
        }
      }
    }
    let tPocket = Infinity;
    for (const pocket of pockets) {
      const t = rayCircle(pos, dir, pocket, POCKET_RADIUS);
      if (t !== null && t < tPocket) tPocket = t;
    }
    const tCush = cush ? cush.t : Infinity;
    const tLimit = MAX_TRAVEL - traveled;
    const t = Math.min(tCush, tBall, tPocket, tLimit);
    if (!Number.isFinite(t) || t <= MIN_T) break;

    const hitPocket = tPocket <= tCush && tPocket <= tBall && tPocket <= tLimit;
    const hitBall = allowBalls && tBall <= tCush && tBall < tPocket && tBall <= tLimit;
    const hitCush = !hitPocket && !hitBall && cush !== null && tCush <= tLimit;

    pos = { x: pos.x + dir.x * t, y: pos.y + dir.y * t };
    traveled += t;
    points.push({ x: pos.x, y: pos.y });

    if (hitPocket) {
      return { points, bounces, pocketed: true, hitBall: null, dir };
    }
    if (hitBall) {
      return { points, bounces, pocketed: false, hitBall: ballI, dir };
    }
    if (!hitCush || !cush) break;
    dir = reflect(dir, cush.axis);
    bounces += 1;
    pos = { x: pos.x + dir.x * 1e-4, y: pos.y + dir.y * 1e-4 };
    if (bounces > MAX_BOUNCES) break;
  }

  return { points, bounces, pocketed: false, hitBall: null, dir };
}

function finitePath(pts: Point[]): boolean {
  return pts.length >= 2 && pts.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
}

/**
 * Equal-mass collision, no spin. Cue keeps the tangent component; the object
 * takes the component along the line of centers. Further ball-ball hits are
 * not chased — both paths only reflect off cushions after first contact.
 */
export function predictShot(
  cue: TableBall,
  dirIn: Point,
  objects: readonly TableBall[],
  pockets: readonly Point[],
): ShotGeometry | null {
  const first = trace(cue, dirIn, cue.radius, objects, pockets, true);
  if (!first || !finitePath(first.points)) return null;

  if (first.hitBall === null) {
    return {
      cuePath: first.points,
      objectPath: null,
      contact: null,
      bounces: first.bounces,
      pocketed: first.pocketed ? "cue" : null,
    };
  }

  const ball = objects[first.hitBall];
  const cueAt = first.points[first.points.length - 1];
  const n = normalize({ x: ball.x - cueAt.x, y: ball.y - cueAt.y });
  const approach = first.dir;
  if (!n || approach.x * n.x + approach.y * n.y <= 0.02) {
    return {
      cuePath: first.points,
      objectPath: null,
      contact: { x: ball.x, y: ball.y },
      bounces: first.bounces,
      pocketed: null,
    };
  }
  const dot = approach.x * n.x + approach.y * n.y;
  const cueOut = { x: approach.x - n.x * dot, y: approach.y - n.y * dot };
  const cueOutLen = Math.hypot(cueOut.x, cueOut.y);
  let cuePath = first.points;
  let extraBounces = 0;
  if (cueOutLen > 0.08) {
    const rest = trace(cueAt, cueOut, cue.radius, [], pockets, false);
    if (rest && rest.points.length > 1) {
      cuePath = first.points.concat(rest.points.slice(1));
      extraBounces = rest.bounces;
    }
  }
  const obj = trace(ball, n, ball.radius, [], pockets, false);
  return {
    cuePath,
    objectPath: obj && finitePath(obj.points) ? obj.points : null,
    contact: { x: ball.x, y: ball.y },
    bounces: first.bounces + extraBounces + (obj?.bounces ?? 0),
    pocketed: obj?.pocketed ? "object" : null,
  };
}
