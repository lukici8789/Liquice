export class RateMeter {
  times: number[] = [];

  mark(t: number): void {
    this.times.push(t);
    const cutoff = t - 1000;
    while (this.times.length > 0 && this.times[0] < cutoff) this.times.shift();
  }

  /** Frames per second from intervals inside the last second. Not a display refresh guess. */
  fps(): number {
    if (this.times.length < 2) return 0;
    const span = this.times[this.times.length - 1] - this.times[0];
    if (span <= 0) return 0;
    return ((this.times.length - 1) * 1000) / span;
  }
}

export class SampleWindow {
  values: number[] = [];
  cap: number;

  constructor(cap = 240) {
    this.cap = cap;
  }

  push(v: number): void {
    if (!Number.isFinite(v)) return;
    this.values.push(v);
    if (this.values.length > this.cap) this.values.shift();
  }

  count(): number {
    return this.values.length;
  }

  snapshot(): number[] {
    return this.values.slice();
  }
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  if (s.length % 2 === 1) return s[mid];
  return (s[mid - 1] + s[mid]) / 2;
}

/** Null until there are enough samples for a high percentile to mean something. */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length < 8) return null;
  const s = [...values].sort((a, b) => a - b);
  const rank = Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1));
  return s[rank];
}