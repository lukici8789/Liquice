import { rotateHandlePosition, showCalibrationChrome } from "@/lib/pool/handles";
import { applyH, tableGridSegments, type Homography } from "@/lib/pool/homography";
import { shouldDrawLine } from "@/lib/pool/prediction";
import type { Point, Prediction, Quad } from "@/lib/pool/types";
import { PALETTE } from "./palette";

export type OverlayBall = { x: number; y: number; role: "cue" | "object"; confidence: number };

export function drawOverlay(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  opts: {
    mode: "edit" | "aim";
    cornersPx: Quad;
    toScreen: Homography | null;
    rows: number;
    cols: number;
    prediction: Prediction;
    diag: boolean;
    balls: OverlayBall[];
  },
) {
  ctx.clearRect(0, 0, w, h);
  const { cornersPx, toScreen, mode } = opts;
  const editing = showCalibrationChrome(mode);

  if (editing) {
    ctx.beginPath();
    ctx.moveTo(cornersPx[0].x, cornersPx[0].y);
    for (let i = 1; i < 4; i++) ctx.lineTo(cornersPx[i].x, cornersPx[i].y);
    ctx.closePath();
    ctx.fillStyle = "rgba(212, 166, 86, 0.12)";
    ctx.fill();
  }

  if (toScreen && editing) {
    ctx.lineWidth = 1;
    ctx.strokeStyle = PALETTE.lineFaint;
    for (const seg of tableGridSegments(opts.rows, opts.cols)) {
      const a = applyH(toScreen, seg.a);
      const b = applyH(toScreen, seg.b);
      if (!Number.isFinite(a.x) || !Number.isFinite(b.x)) continue;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
  }

  ctx.beginPath();
  ctx.moveTo(cornersPx[0].x, cornersPx[0].y);
  for (let i = 1; i < 4; i++) ctx.lineTo(cornersPx[i].x, cornersPx[i].y);
  ctx.closePath();
  ctx.strokeStyle = editing ? PALETTE.brass : "rgba(244, 239, 230, 0.28)";
  ctx.lineWidth = editing ? 2 : 1;
  ctx.stroke();

  if (toScreen && shouldDrawLine(opts.prediction) && opts.prediction.geometry) {
    const geom = opts.prediction.geometry;
    const held = opts.prediction.status === "held";
    strokeTablePath(ctx, geom.cuePath, toScreen, held ? PALETTE.hold : PALETTE.ivory, held ? 2 : 2.5);
    if (geom.objectPath) strokeTablePath(ctx, geom.objectPath, toScreen, PALETTE.brass, 2);
    if (geom.contact) {
      const c = applyH(toScreen, geom.contact);
      if (Number.isFinite(c.x)) {
        ctx.strokeStyle = PALETTE.brass;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(c.x, c.y, 7, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
  }

  if (opts.diag && toScreen) {
    for (const ball of opts.balls) {
      const s = applyH(toScreen, ball);
      if (!Number.isFinite(s.x)) continue;
      ctx.fillStyle = ball.role === "cue" ? PALETTE.ivory : PALETTE.brass;
      ctx.beginPath();
      ctx.arc(s.x, s.y, 3, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  if (!editing) return;

  for (let i = 0; i < 4; i++) {
    const a = cornersPx[i];
    const b = cornersPx[(i + 1) % 4];
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    diamond(ctx, mid.x, mid.y, 7);
  }
  for (const corner of cornersPx) {
    ctx.beginPath();
    ctx.arc(corner.x, corner.y, 11, 0, Math.PI * 2);
    ctx.fillStyle = PALETTE.brass;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = PALETTE.ink;
    ctx.stroke();
  }
  const rot = rotateHandlePosition(cornersPx);
  ctx.beginPath();
  ctx.arc(rot.x, rot.y, 12, 0, Math.PI * 2);
  ctx.fillStyle = PALETTE.ivory;
  ctx.fill();
  ctx.strokeStyle = PALETTE.brass;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(rot.x, rot.y, 6, Math.PI * 0.2, Math.PI * 1.55);
  ctx.stroke();
}

function strokeTablePath(
  ctx: CanvasRenderingContext2D,
  points: Point[],
  toScreen: Homography,
  color: string,
  width: number,
) {
  const screen: Point[] = [];
  for (const p of points) {
    const s = applyH(toScreen, p);
    if (Number.isFinite(s.x) && Number.isFinite(s.y)) screen.push(s);
  }
  if (screen.length < 2) return;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = "rgba(244, 239, 230, 0.22)";
  ctx.lineWidth = width + 5;
  trace(ctx, screen);
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  trace(ctx, screen);
  ctx.stroke();
}

function trace(ctx: CanvasRenderingContext2D, pts: Point[]) {
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
}

function diamond(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.lineTo(x + r, y);
  ctx.lineTo(x, y + r);
  ctx.lineTo(x - r, y);
  ctx.closePath();
  ctx.fillStyle = PALETTE.ivory;
  ctx.fill();
  ctx.strokeStyle = PALETTE.brass;
  ctx.lineWidth = 1.5;
  ctx.stroke();
}
