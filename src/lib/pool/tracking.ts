import { EXPIRE_MS, HOLD_MS } from "./constants.ts";
import type { Freshness, Track, TrackRole } from "./types.ts";

export type Measurement = {
  x: number;
  y: number;
  radius: number;
  confidence: number;
  luma: number;
  role: TrackRole;
};

export type TrackerState = {
  nextId: number;
  tracks: Track[];
};

export function emptyTracker(): TrackerState {
  return { nextId: 1, tracks: [] };
}

function freshnessFor(age: number, holdMs: number): Freshness {
  if (age < holdMs) return "missing";
  return "stale";
}

/**
 * Associates new measurements. A missed track keeps its last measured
 * position but is never relabeled fresh — callers must check `freshness`.
 */
export function stepTracker(
  prev: TrackerState,
  measurements: readonly Measurement[],
  now: number,
  frameId: number,
  holdMs = HOLD_MS,
  expireMs = EXPIRE_MS,
): TrackerState {
  const tracks = prev.tracks.map((t) => ({ ...t }));
  const used = new Set<number>();
  const matchedMeas = new Set<number>();

  const pairs: { ti: number; mi: number; d: number }[] = [];
  for (let ti = 0; ti < tracks.length; ti++) {
    for (let mi = 0; mi < measurements.length; mi++) {
      if (tracks[ti].role !== measurements[mi].role) continue;
      const d = Math.hypot(tracks[ti].x - measurements[mi].x, tracks[ti].y - measurements[mi].y);
      if (d <= 0.18) pairs.push({ ti, mi, d });
    }
  }
  pairs.sort((a, b) => a.d - b.d);
  for (const pair of pairs) {
    if (used.has(pair.ti) || matchedMeas.has(pair.mi)) continue;
    used.add(pair.ti);
    matchedMeas.add(pair.mi);
    const m = measurements[pair.mi];
    const t = tracks[pair.ti];
    t.x = t.x * 0.25 + m.x * 0.75;
    t.y = t.y * 0.25 + m.y * 0.75;
    t.radius = m.radius;
    t.confidence = m.confidence;
    t.luma = m.luma;
    t.lastSeenTs = now;
    t.freshness = "fresh";
    t.frameId = frameId;
  }

  let nextId = prev.nextId;
  for (let mi = 0; mi < measurements.length; mi++) {
    if (matchedMeas.has(mi)) continue;
    const m = measurements[mi];
    tracks.push({
      id: nextId++,
      x: m.x,
      y: m.y,
      radius: m.radius,
      confidence: m.confidence,
      luma: m.luma,
      role: m.role,
      lastSeenTs: now,
      freshness: "fresh",
      frameId,
    });
  }

  const kept: Track[] = [];
  for (let ti = 0; ti < tracks.length; ti++) {
    const t = tracks[ti];
    if (used.has(ti) || !prev.tracks.some((p) => p.id === t.id)) {
      if (t.freshness === "fresh") kept.push(t);
      continue;
    }
    const age = now - t.lastSeenTs;
    if (age >= expireMs) continue;
    t.freshness = freshnessFor(age, holdMs);
    kept.push(t);
  }
  return { nextId, tracks: kept };
}

export function freshTracks(tracks: readonly Track[]): Track[] {
  return tracks.filter((t) => t.freshness === "fresh");
}
