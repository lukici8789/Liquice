import type { Point, Quad } from "./types.ts";

export function clamp01(v: number): number {
  if (v < 0) return 0;
  if (v > 1) return 1;
  return v;
}

export function clampPoint(p: Point): Point {
  return { x: clamp01(p.x), y: clamp01(p.y) };
}

export function hypot(ax: number, ay: number): number {
  return Math.hypot(ax, ay);
}

export function sub(a: Point, b: Point): Point {
  return { x: a.x - b.x, y: a.y - b.y };
}

export function add(a: Point, b: Point): Point {
  return { x: a.x + b.x, y: a.y + b.y };
}

export function mul(a: Point, s: number): Point {
  return { x: a.x * s, y: a.y * s };
}

export function normalize(p: Point): Point | null {
  const l = Math.hypot(p.x, p.y);
  if (l < 1e-8) return null;
  return { x: p.x / l, y: p.y / l };
}

export function centroid(pts: readonly Point[]): Point {
  let x = 0;
  let y = 0;
  for (const p of pts) {
    x += p.x;
    y += p.y;
  }
  const n = pts.length || 1;
  return { x: x / n, y: y / n };
}

export function polygonArea(pts: readonly Point[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

function cross(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx;
}

function properIntersect(a: Point, b: Point, c: Point, d: Point): boolean {
  const d1 = cross(b.x - a.x, b.y - a.y, c.x - a.x, c.y - a.y);
  const d2 = cross(b.x - a.x, b.y - a.y, d.x - a.x, d.y - a.y);
  const d3 = cross(d.x - c.x, d.y - c.y, a.x - c.x, a.y - c.y);
  const d4 = cross(d.x - c.x, d.y - c.y, b.x - c.x, b.y - c.y);
  return d1 * d2 < 0 && d3 * d4 < 0;
}

/** True when the corner loop does not bowtie. */
export function isSimpleQuad(q: Quad): boolean {
  return (
    !properIntersect(q[0], q[1], q[2], q[3]) && !properIntersect(q[1], q[2], q[3], q[0])
  );
}

export function isValidQuad(q: Quad): boolean {
  if (!isSimpleQuad(q)) return false;
  if (Math.abs(polygonArea(q)) < 0.02) return false;
  return true;
}

export function pointInPoly(p: Point, poly: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const yi = poly[i].y;
    const yj = poly[j].y;
    const xi = poly[i].x;
    const xj = poly[j].x;
    const intersect =
      yi > p.y !== yj > p.y && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function dragCorner(q: Quad, index: number, p: Point): Quad {
  const n = q.map((c) => ({ x: c.x, y: c.y })) as Quad;
  n[index] = clampPoint(p);
  return n;
}

/** Translate both endpoints of an edge by the same delta (normalized). */
export function dragEdge(q: Quad, edge: number, dx: number, dy: number): Quad {
  const n = q.map((c) => ({ x: c.x, y: c.y })) as Quad;
  const i = ((edge % 4) + 4) % 4;
  const j = (i + 1) % 4;
  n[i] = clampPoint({ x: n[i].x + dx, y: n[i].y + dy });
  n[j] = clampPoint({ x: n[j].x + dx, y: n[j].y + dy });
  return n;
}

export function translateQuad(q: Quad, dx: number, dy: number): Quad {
  return q.map((c) => clampPoint({ x: c.x + dx, y: c.y + dy })) as Quad;
}

export function rotatePoints(pts: readonly Point[], center: Point, radians: number): Point[] {
  const c = Math.cos(radians);
  const s = Math.sin(radians);
  return pts.map((p) => {
    const x = p.x - center.x;
    const y = p.y - center.y;
    return { x: center.x + x * c - y * s, y: center.y + x * s + y * c };
  });
}

export function boundsOf(pts: readonly Point[]): { x: number; y: number; w: number; h: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { x: minX, y: minY, w: Math.max(0, maxX - minX), h: Math.max(0, maxY - minY) };
}

export function colorDist(a: { r: number; g: number; b: number }, b: { r: number; g: number; b: number }): number {
  const dr = a.r - b.r;
  const dg = a.g - b.g;
  const db = a.b - b.b;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

export function luma(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function saturation(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max <= 0) return 0;
  return (max - min) / max;
}
