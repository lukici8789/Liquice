import { DEFAULT_CORNERS, DEFAULT_FELT, TABLE_H, TABLE_W } from "@/lib/pool/constants";
import { cloneQuad } from "@/lib/pool/calibration";
import { applyH, homographyFromQuad, type Homography } from "@/lib/pool/homography";
import type { Point, Quad, RGB } from "@/lib/pool/types";
import { PALETTE } from "./palette";

export type BenchObject = {
  x: number;
  y: number;
  originX: number;
  originY: number;
  color: RGB;
  radius: number;
};

export type BenchState = {
  quad: Quad;
  cue: Point;
  cueRadius: number;
  aim: number;
  objects: BenchObject[];
  roll: boolean;
  rollPhase: number;
};

const BALL = 0.042;

function obj(x: number, y: number, color: RGB): BenchObject {
  return { x, y, originX: x, originY: y, color, radius: BALL };
}

export type LayoutId = "straight" | "cut" | "rail";

export function makeBench(layout: LayoutId): BenchState {
  const common = {
    quad: cloneQuad(DEFAULT_CORNERS),
    cueRadius: BALL,
    roll: false,
    rollPhase: 0,
  };
  if (layout === "cut") {
    return {
      ...common,
      cue: { x: 0.48, y: 0.62 },
      aim: -0.42,
      objects: [
        obj(1.15, ySafe(0.4), { r: 210, g: 170, b: 40 }),
        obj(1.55, ySafe(0.72), { r: 40, g: 86, b: 190 }),
      ],
    };
  }
  if (layout === "rail") {
    return {
      ...common,
      cue: { x: 0.42, y: 0.22 },
      aim: 0.18,
      objects: [
        obj(1.35, ySafe(0.78), { r: 190, g: 48, b: 42 }),
        obj(1.15, ySafe(0.48), { r: 28, g: 28, b: 30 }),
      ],
    };
  }
  return {
    ...common,
    cue: { x: 0.5, y: 0.5 },
    aim: 0,
    objects: [
      obj(1.15, 0.5, { r: 206, g: 64, b: 48 }),
      obj(1.42, 0.66, { r: 230, g: 150, b: 42 }),
      obj(1.42, 0.34, { r: 46, g: 78, b: 186 }),
    ],
  };
}

function ySafe(y: number): number {
  return Math.min(TABLE_H - 0.08, Math.max(0.08, y));
}

export function nudgeBench(bench: BenchState): void {
  bench.quad = bench.quad.map((p) => ({
    x: Math.min(0.97, Math.max(0.03, p.x + 0.06)),
    y: Math.min(0.94, Math.max(0.08, p.y + 0.05)),
  })) as Quad;
}

function path(ctx: CanvasRenderingContext2D, pts: Point[]) {
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.closePath();
}

function screenRadius(
  toScreen: Homography,
  center: Point,
  radius: number,
): { at: Point; r: number } | null {
  const at = applyH(toScreen, center);
  const ex = applyH(toScreen, { x: center.x + radius, y: center.y });
  const ey = applyH(toScreen, { x: center.x, y: center.y + radius });
  if (!Number.isFinite(at.x) || !Number.isFinite(ex.x) || !Number.isFinite(ey.x)) return null;
  const r = (Math.hypot(ex.x - at.x, ex.y - at.y) + Math.hypot(ey.x - at.x, ey.y - at.y)) / 2;
  return { at, r };
}

export function advanceBench(bench: BenchState, dt: number) {
  if (!bench.roll) return;
  bench.rollPhase += dt;
  const o = bench.objects[0];
  if (!o) return;
  o.x = Math.min(TABLE_W - 0.12, Math.max(0.2, o.originX + Math.sin(bench.rollPhase) * 0.16));
}

export function renderBench(ctx: CanvasRenderingContext2D, w: number, h: number, bench: BenchState) {
  ctx.clearRect(0, 0, w, h);
  const room = ctx.createLinearGradient(0, 0, 0, h);
  room.addColorStop(0, PALETTE.room);
  room.addColorStop(1, PALETTE.ink);
  ctx.fillStyle = room;
  ctx.fillRect(0, 0, w, h);

  const px = bench.quad.map((p) => ({ x: p.x * w, y: p.y * h })) as Quad;
  const map = homographyFromQuad(px);
  if (!map) return;

  const c = px.reduce((a, p) => ({ x: a.x + p.x, y: a.y + p.y }), { x: 0, y: 0 });
  c.x /= 4;
  c.y /= 4;
  const rail = px.map((p) => ({ x: c.x + (p.x - c.x) * 1.07, y: c.y + (p.y - c.y) * 1.1 }));
  path(ctx, rail);
  ctx.fillStyle = PALETTE.rail;
  ctx.fill();
  ctx.strokeStyle = PALETTE.railLip;
  ctx.lineWidth = 3;
  ctx.stroke();

  path(ctx, px);
  ctx.fillStyle = `rgb(${DEFAULT_FELT.r}, ${DEFAULT_FELT.g}, ${DEFAULT_FELT.b})`;
  ctx.fill();

  const pockets = [
    { x: 0.02, y: 0.02 },
    { x: TABLE_W / 2, y: 0 },
    { x: TABLE_W - 0.02, y: 0.02 },
    { x: 0.02, y: TABLE_H - 0.02 },
    { x: TABLE_W / 2, y: TABLE_H },
    { x: TABLE_W - 0.02, y: TABLE_H - 0.02 },
  ];
  ctx.fillStyle = "#140e0c";
  for (const pocket of pockets) {
    const s = screenRadius(map.toScreen, pocket, 0.055);
    if (!s) continue;
    ctx.beginPath();
    ctx.arc(s.at.x, s.at.y, s.r, 0, Math.PI * 2);
    ctx.fill();
  }

  const drawBall = (center: Point, radius: number, color: RGB) => {
    const s = screenRadius(map.toScreen, center, radius);
    if (!s) return;
    const g = ctx.createRadialGradient(
      s.at.x - s.r * 0.35,
      s.at.y - s.r * 0.4,
      s.r * 0.1,
      s.at.x,
      s.at.y,
      s.r,
    );
    g.addColorStop(0, `rgb(${Math.min(255, color.r + 40)}, ${Math.min(255, color.g + 40)}, ${Math.min(255, color.b + 40)})`);
    g.addColorStop(1, `rgb(${color.r}, ${color.g}, ${color.b})`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(s.at.x, s.at.y, s.r, 0, Math.PI * 2);
    ctx.fill();
  };

  for (const o of bench.objects) drawBall(o, o.radius, o.color);
  drawBall(bench.cue, bench.cueRadius, { r: 244, g: 242, b: 234 });

  const gap = bench.cueRadius * 1.35;
  const length = 0.62;
  const cos = Math.cos(bench.aim);
  const sin = Math.sin(bench.aim);
  const tailA = applyH(map.toScreen, {
    x: bench.cue.x - cos * (bench.cueRadius + gap),
    y: bench.cue.y - sin * (bench.cueRadius + gap),
  });
  const tailB = applyH(map.toScreen, {
    x: bench.cue.x - cos * (bench.cueRadius + gap + length),
    y: bench.cue.y - sin * (bench.cueRadius + gap + length),
  });
  const widthAt = screenRadius(map.toScreen, bench.cue, bench.cueRadius * 0.42);
  if (Number.isFinite(tailA.x) && Number.isFinite(tailB.x) && widthAt) {
    ctx.strokeStyle = "#c47c45";
    ctx.lineWidth = Math.max(3, widthAt.r * 2);
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(tailA.x, tailA.y);
    ctx.lineTo(tailB.x, tailB.y);
    ctx.stroke();
  }
}
