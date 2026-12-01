import { colorDist, luma, saturation } from "./geom.ts";
import type { AimEstimate, Point, RGB, RawBall } from "./types.ts";

export type DetectInput = {
  data: Uint8ClampedArray;
  width: number;
  height: number;
  polygon: Point[];
  felt: RGB;
  feltThreshold?: number;
  step?: number;
};

type Pix = { x: number; y: number; r: number; g: number; b: number };

function pointInPoly(x: number, y: number, poly: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const yi = poly[i].y;
    const yj = poly[j].y;
    const xi = poly[i].x;
    const xj = poly[j].x;
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function isFeltPixel(r: number, g: number, b: number, felt: RGB, threshold: number): boolean {
  return colorDist({ r, g, b }, felt) <= threshold;
}

function clusterStats(pixels: Pix[], step: number): {
  x: number;
  y: number;
  radius: number;
  confidence: number;
  luma: number;
  saturation: number;
  color: RGB;
} | null {
  const count = pixels.length;
  if (count < 8) return null;
  let sx = 0;
  let sy = 0;
  let sr = 0;
  let sg = 0;
  let sb = 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pixels) {
    sx += p.x;
    sy += p.y;
    sr += p.r;
    sg += p.g;
    sb += p.b;
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  const x = sx / count;
  const y = sy / count;
  const bw = Math.max(step, maxX - minX + step);
  const bh = Math.max(step, maxY - minY + step);
  const aspect = Math.min(bw, bh) / Math.max(bw, bh);
  const fill = (count * step * step) / (bw * bh);
  if (aspect < 0.62 || fill < 0.42) return null;
  const radius = Math.sqrt(count / Math.PI) * step;
  if (radius < 3.5 || radius > 72) return null;
  const color = { r: sr / count, g: sg / count, b: sb / count };
  const L = luma(color.r, color.g, color.b);
  const sat = saturation(color.r, color.g, color.b);
  const circularity = aspect * Math.min(1, fill / 0.55);
  const confidence = Math.max(0, Math.min(1, circularity * 0.85 + 0.15));
  if (confidence < 0.5) return null;
  return { x, y, radius, confidence, luma: L, saturation: sat, color };
}

function splitByColor(pixels: Pix[]): [Pix[], Pix[]] {
  let a = pixels[0];
  let b = pixels[0];
  let maxD = -1;
  for (let i = 0; i < pixels.length; i += Math.max(1, Math.floor(pixels.length / 24))) {
    for (let j = i + 1; j < pixels.length; j += Math.max(1, Math.floor(pixels.length / 24))) {
      const d = colorDist(pixels[i], pixels[j]);
      if (d > maxD) {
        maxD = d;
        a = pixels[i];
        b = pixels[j];
      }
    }
  }
  if (maxD < 50) return [pixels, []];
  let ca = { ...a };
  let cb = { ...b };
  let groupA: Pix[] = [];
  let groupB: Pix[] = [];
  for (let iter = 0; iter < 4; iter++) {
    groupA = [];
    groupB = [];
    for (const p of pixels) {
      if (colorDist(p, ca) <= colorDist(p, cb)) groupA.push(p);
      else groupB.push(p);
    }
    if (groupA.length === 0 || groupB.length === 0) break;
    const mean = (g: Pix[]) => {
      let r = 0;
      let gg = 0;
      let bch = 0;
      for (const p of g) {
        r += p.r;
        gg += p.g;
        bch += p.b;
      }
      return { r: r / g.length, g: gg / g.length, b: bch / g.length, x: 0, y: 0 };
    };
    ca = mean(groupA);
    cb = mean(groupB);
  }
  return [groupA, groupB];
}

function emitFrom(pixels: Pix[], step: number, out: RawBall[]): void {
  const direct = clusterStats(pixels, step);
  if (direct) {
    out.push(direct);
    return;
  }
  if (pixels.length < 20) return;
  const [a, b] = splitByColor(pixels);
  for (const group of [a, b]) {
    const stats = clusterStats(group, step);
    if (stats) out.push(stats);
  }
}

export function detectBalls(input: DetectInput): RawBall[] {
  const { data, width, height, polygon, felt } = input;
  const threshold = input.feltThreshold ?? 52;
  const step = input.step ?? (width > 360 ? 2 : 1);
  if (width < 4 || height < 4 || polygon.length < 3) return [];
  const gw = Math.ceil(width / step);
  const gh = Math.ceil(height / step);
  const mask = new Uint8Array(gw * gh);
  const seen = new Uint8Array(gw * gh);

  for (let gy = 0; gy < gh; gy++) {
    const y = Math.min(height - 1, gy * step + (step >> 1));
    for (let gx = 0; gx < gw; gx++) {
      const x = Math.min(width - 1, gx * step + (step >> 1));
      if (!pointInPoly(x, y, polygon)) continue;
      const o = (y * width + x) * 4;
      const r = data[o];
      const g = data[o + 1];
      const b = data[o + 2];
      if (!isFeltPixel(r, g, b, felt, threshold)) mask[gy * gw + gx] = 1;
    }
  }

  const found: RawBall[] = [];
  const stack: number[] = [];
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i] || seen[i]) continue;
    const pixels: Pix[] = [];
    stack.push(i);
    seen[i] = 1;
    while (stack.length) {
      const cur = stack.pop() as number;
      const gx = cur % gw;
      const gy = (cur - gx) / gw;
      const x = Math.min(width - 1, gx * step + (step >> 1));
      const y = Math.min(height - 1, gy * step + (step >> 1));
      const o = (y * width + x) * 4;
      pixels.push({ x, y, r: data[o], g: data[o + 1], b: data[o + 2] });
      if (pixels.length > 6000) continue;
      const nbs = [cur - 1, cur + 1, cur - gw, cur + gw];
      for (const nb of nbs) {
        if (nb < 0 || nb >= mask.length || seen[nb] || !mask[nb]) continue;
        const nx = nb % gw;
        if (Math.abs(nx - gx) > 1) continue;
        seen[nb] = 1;
        stack.push(nb);
      }
    }
    emitFrom(pixels, step, found);
  }

  found.sort((a, b) => b.confidence - a.confidence);
  const kept: RawBall[] = [];
  for (const ball of found) {
    if (kept.some((k) => Math.hypot(k.x - ball.x, k.y - ball.y) < Math.min(k.radius, ball.radius) * 0.75)) {
      continue;
    }
    kept.push(ball);
  }
  return kept;
}

/** Prefer a bright, low-saturation ball. Returns null when none qualifies — never invents one. */
export function selectCueBall(balls: readonly RawBall[]): number | null {
  let best = -1;
  let bestScore = 0;
  for (let i = 0; i < balls.length; i++) {
    const b = balls[i];
    if (b.luma < 175 || b.saturation > 0.28) continue;
    const score = b.luma * b.confidence;
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best >= 0 ? best : null;
}

function isShaft(r: number, g: number, b: number, felt: RGB): boolean {
  if (colorDist({ r, g, b }, felt) < 46) return false;
  return r > 130 && g > 55 && g < r * 0.9 && b < g * 0.82 && r - b > 45;
}

function isAimLine(r: number, g: number, b: number, felt: RGB): boolean {
  if (luma(r, g, b) < 214) return false;
  if (colorDist({ r, g, b }, felt) < 46) return false;
  return saturation(r, g, b) < 0.18;
}

/**
 * Shaft pixels sit behind the cue ball, so aim is centroid → ball.
 * A painted aim line sits in front, so aim is ball → centroid.
 */
export function estimateCueAim(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  cue: { x: number; y: number; radius: number },
  others: readonly { x: number; y: number; radius: number }[],
  felt: RGB,
): AimEstimate | null {
  const r0 = Math.max(4, cue.radius);
  const r1 = r0 * 1.15;
  const r2 = r0 * 9;
  const shaft: Point[] = [];
  const line: Point[] = [];
  const x0 = Math.max(0, Math.floor(cue.x - r2));
  const y0 = Math.max(0, Math.floor(cue.y - r2));
  const x1 = Math.min(width - 1, Math.ceil(cue.x + r2));
  const y1 = Math.min(height - 1, Math.ceil(cue.y + r2));
  const step = r2 > 80 ? 2 : 1;

  for (let y = y0; y <= y1; y += step) {
    for (let x = x0; x <= x1; x += step) {
      const dx = x - cue.x;
      const dy = y - cue.y;
      const d = Math.hypot(dx, dy);
      if (d < r1 || d > r2) continue;
      let blocked = false;
      for (const o of others) {
        if (Math.hypot(x - o.x, y - o.y) < o.radius * 1.05) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      const p = (y * width + x) * 4;
      const r = data[p];
      const g = data[p + 1];
      const b = data[p + 2];
      if (isShaft(r, g, b, felt)) shaft.push({ x, y });
      else if (isAimLine(r, g, b, felt)) line.push({ x, y });
    }
  }

  const useShaft = shaft.length >= Math.max(12, r0 * 2);
  const samples = useShaft ? shaft : line;
  if (!useShaft && line.length < Math.max(10, r0 * 1.5)) return null;

  let sx = 0;
  let sy = 0;
  for (const p of samples) {
    sx += p.x;
    sy += p.y;
  }
  const cx = sx / samples.length;
  const cy = sy / samples.length;
  const raw = useShaft
    ? { x: cue.x - cx, y: cue.y - cy }
    : { x: cx - cue.x, y: cy - cue.y };
  const len = Math.hypot(raw.x, raw.y);
  if (len < 1) return null;
  const dirX = raw.x / len;
  const dirY = raw.y / len;

  let along = 0;
  let across = 0;
  for (const p of samples) {
    const vx = p.x - cx;
    const vy = p.y - cy;
    const a = vx * dirX + vy * dirY;
    const c = vx * -dirY + vy * dirX;
    along += a * a;
    across += c * c;
  }
  const elong = along / Math.max(1, across);
  if (elong < 1.35) return null;
  const confidence = Math.max(0, Math.min(1, (elong - 1.2) / 3)) * Math.min(1, samples.length / (r0 * 6));
  if (confidence < 0.15) return null;
  return {
    dirX,
    dirY,
    confidence,
    samples: samples.length,
    source: useShaft ? "shaft" : "aim-line",
  };
}
