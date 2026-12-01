import { DEFAULT_CORNERS, defaultPockets } from "./constants.ts";
import type { CalibrationProfile, Orientation, ProfileStore, Quad, RGB, ScreenInfo } from "./types.ts";

export function orientationOf(w: number, h: number): Orientation {
  return w >= h ? "landscape" : "portrait";
}

export function screenInfo(w: number, h: number): ScreenInfo {
  return { w, h, orientation: orientationOf(w, h) };
}

export function createProfile(
  name: string,
  screen: ScreenInfo,
  corners: Quad = DEFAULT_CORNERS.map((p) => ({ ...p })) as Quad,
  felt: RGB | null = null,
): CalibrationProfile {
  return {
    id: `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    name,
    corners,
    rows: 4,
    cols: 8,
    pockets: defaultPockets(),
    screen: { ...screen },
    felt,
    updatedAt: Date.now(),
  };
}

export function defaultStore(screen: ScreenInfo): ProfileStore {
  const profile = createProfile("Table bench", screen);
  return { activeId: profile.id, profiles: [profile] };
}

export function cloneQuad(q: Quad): Quad {
  return q.map((p) => ({ x: p.x, y: p.y })) as Quad;
}

const STORE_VERSION = 1;

export function serializeStore(store: ProfileStore): string {
  return JSON.stringify({ v: STORE_VERSION, activeId: store.activeId, profiles: store.profiles });
}

function isPoint(v: unknown): v is { x: number; y: number } {
  if (!v || typeof v !== "object") return false;
  const p = v as { x?: unknown; y?: unknown };
  return typeof p.x === "number" && typeof p.y === "number" && Number.isFinite(p.x) && Number.isFinite(p.y);
}

function isProfile(v: unknown): v is CalibrationProfile {
  if (!v || typeof v !== "object") return false;
  const p = v as CalibrationProfile;
  if (typeof p.id !== "string" || typeof p.name !== "string") return false;
  if (!Array.isArray(p.corners) || p.corners.length !== 4 || !p.corners.every(isPoint)) return false;
  if (typeof p.rows !== "number" || typeof p.cols !== "number") return false;
  if (!Array.isArray(p.pockets) || !p.pockets.every(isPoint)) return false;
  if (!p.screen || typeof p.screen.w !== "number" || typeof p.screen.h !== "number") return false;
  if (p.screen.orientation !== "portrait" && p.screen.orientation !== "landscape") return false;
  return true;
}

export function parseStore(json: string): ProfileStore | null {
  try {
    const raw = JSON.parse(json) as { v?: number; activeId?: string; profiles?: unknown };
    if (!raw || raw.v !== STORE_VERSION || !Array.isArray(raw.profiles)) return null;
    const profiles = raw.profiles.filter(isProfile);
    if (profiles.length === 0) return null;
    const activeId = profiles.some((p) => p.id === raw.activeId) ? (raw.activeId as string) : profiles[0].id;
    return { activeId, profiles };
  } catch {
    return null;
  }
}

export type Recalibration = { needed: boolean; reason: "orientation" | "resolution" | null };

/** Normalized corners survive a resize; this only flags a change large enough to distrust them. */
export function needsRecalibration(profile: CalibrationProfile, screen: ScreenInfo): Recalibration {
  if (profile.screen.orientation !== screen.orientation) {
    return { needed: true, reason: "orientation" };
  }
  const dw = Math.abs(profile.screen.w - screen.w) / Math.max(1, profile.screen.w);
  const dh = Math.abs(profile.screen.h - screen.h) / Math.max(1, profile.screen.h);
  if (dw > 0.12 || dh > 0.12) return { needed: true, reason: "resolution" };
  return { needed: false, reason: null };
}

export function activeProfile(store: ProfileStore): CalibrationProfile | null {
  return store.profiles.find((p) => p.id === store.activeId) ?? store.profiles[0] ?? null;
}

export function upsertActive(store: ProfileStore, patch: Partial<CalibrationProfile>): ProfileStore {
  const profiles = store.profiles.map((p) =>
    p.id === store.activeId ? { ...p, ...patch, updatedAt: Date.now() } : p,
  );
  return { ...store, profiles };
}
