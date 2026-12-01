import type { Point, Quad } from "./types.ts";
import { TABLE_CORNERS } from "./constants.ts";

/** Row-major 3×3 homography. */
export type Homography = { m: number[] };

function solveLinear(aIn: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = aIn.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
    }
    if (Math.abs(M[pivot][col]) < 1e-12) return null;
    if (pivot !== col) {
      const tmp = M[col];
      M[col] = M[pivot];
      M[pivot] = tmp;
    }
    const div = M[col][col];
    for (let c = col; c <= n; c++) M[col][c] /= div;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r][col];
      if (f === 0) continue;
      for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
    }
  }
  return M.map((row) => row[n]);
}

export function invert3(m: number[]): number[] | null {
  const a = m[0];
  const b = m[1];
  const c = m[2];
  const d = m[3];
  const e = m[4];
  const f = m[5];
  const g = m[6];
  const h = m[7];
  const i = m[8];
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const D = -(b * i - c * h);
  const E = a * i - c * g;
  const F = -(a * h - b * g);
  const G = b * f - c * e;
  const H = -(a * f - c * d);
  const I = a * e - b * d;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-12) return null;
  const s = 1 / det;
  return [A * s, D * s, G * s, B * s, E * s, H * s, C * s, F * s, I * s];
}

/** Map src pixels/points onto dst. Both arrays are exactly 4 correspondences. */
export function solveHomography(src: readonly Point[], dst: readonly Point[]): Homography | null {
  if (src.length !== 4 || dst.length !== 4) return null;
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const x = src[i].x;
    const y = src[i].y;
    const u = dst[i].x;
    const v = dst[i].y;
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  const h = solveLinear(A, b);
  if (!h) return null;
  for (const v of h) {
    if (!Number.isFinite(v)) return null;
  }
  return { m: [...h, 1] };
}

export function applyH(H: Homography, p: Point): Point {
  const m = H.m;
  const w = m[6] * p.x + m[7] * p.y + m[8];
  if (Math.abs(w) < 1e-12) return { x: NaN, y: NaN };
  return {
    x: (m[0] * p.x + m[1] * p.y + m[2]) / w,
    y: (m[3] * p.x + m[4] * p.y + m[5]) / w,
  };
}

export function invertH(H: Homography): Homography | null {
  const inv = invert3(H.m);
  if (!inv) return null;
  if (Math.abs(inv[8]) > 1e-12) {
    const s = inv[8];
    return { m: inv.map((v) => v / s) };
  }
  return { m: inv };
}

export function homographyFromQuad(cornersPx: Quad): { toTable: Homography; toScreen: Homography } | null {
  const toTable = solveHomography(cornersPx, TABLE_CORNERS);
  if (!toTable) return null;
  const toScreen = invertH(toTable);
  if (!toScreen) return null;
  return { toTable, toScreen };
}

/** Constant-x / constant-y lines in table space — a perspective grid once mapped. */
export function tableGridSegments(rows: number, cols: number): { a: Point; b: Point }[] {
  const r = Math.max(1, Math.round(rows));
  const c = Math.max(1, Math.round(cols));
  const segs: { a: Point; b: Point }[] = [];
  for (let i = 0; i <= c; i++) {
    const x = (i / c) * TABLE_CORNERS[1].x;
    segs.push({ a: { x, y: 0 }, b: { x, y: TABLE_CORNERS[2].y } });
  }
  for (let j = 0; j <= r; j++) {
    const y = (j / r) * TABLE_CORNERS[2].y;
    segs.push({ a: { x: 0, y }, b: { x: TABLE_CORNERS[1].x, y } });
  }
  return segs;
}
