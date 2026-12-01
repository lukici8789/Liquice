import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { activeProfile, createProfile, defaultStore, needsRecalibration, parseStore, serializeStore } from "./calibration.ts";
import { DEFAULT_CORNERS, DEFAULT_FELT, defaultPockets, TABLE_CORNERS, TABLE_H, TABLE_W } from "./constants.ts";
import { detectBalls, estimateCueAim, selectCueBall } from "./detect.ts";
import { median, percentile, RateMeter } from "./diagnostics.ts";
import { dragCorner, dragEdge, isValidQuad, rotatePoints, translateQuad } from "./geom.ts";
import { hitTest, overlayCapturesPointers, rotateHandlePosition, showCalibrationChrome } from "./handles.ts";
import { applyH, homographyFromQuad, invertH, solveHomography, tableGridSegments } from "./homography.ts";
import { aimToTable, isNewerFrame, radiusToTable, resolvePrediction, shouldDrawLine } from "./prediction.ts";
import { analysisToCss, ballToMeasurement } from "./project.ts";
import { emptyTracker, freshTracks, stepTracker } from "./tracking.ts";
import { predictShot, reflect, rayCircle } from "./trajectory.ts";
import type { Point, Quad, RGB, Track } from "./types.ts";

function feltImage(w: number, h: number, felt: RGB = DEFAULT_FELT): Uint8ClampedArray {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = felt.r;
    data[i * 4 + 1] = felt.g;
    data[i * 4 + 2] = felt.b;
    data[i * 4 + 3] = 255;
  }
  return data;
}

function disc(data: Uint8ClampedArray, w: number, h: number, cx: number, cy: number, r: number, color: RGB) {
  const r2 = r * r;
  const x0 = Math.max(0, Math.floor(cx - r));
  const y0 = Math.max(0, Math.floor(cy - r));
  const x1 = Math.min(w - 1, Math.ceil(cx + r));
  const y1 = Math.min(h - 1, Math.ceil(cy + r));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      const dy = y - cy;
      if (dx * dx + dy * dy <= r2) {
        const o = (y * w + x) * 4;
        data[o] = color.r;
        data[o + 1] = color.g;
        data[o + 2] = color.b;
        data[o + 3] = 255;
      }
    }
  }
}

function fillRect(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: RGB,
) {
  for (let y = Math.max(0, y0); y <= Math.min(h - 1, y1); y++) {
    for (let x = Math.max(0, x0); x <= Math.min(w - 1, x1); x++) {
      const o = (y * w + x) * 4;
      data[o] = color.r;
      data[o + 1] = color.g;
      data[o + 2] = color.b;
      data[o + 3] = 255;
    }
  }
}

const fullPoly = (w: number, h: number): Point[] => [
  { x: 1, y: 1 },
  { x: w - 2, y: 1 },
  { x: w - 2, y: h - 2 },
  { x: 1, y: h - 2 },
];

function cueTrack(over: Partial<Track> = {}): Track {
  return {
    id: 1,
    x: 0.4,
    y: 0.5,
    radius: 0.03,
    confidence: 0.9,
    luma: 220,
    role: "cue",
    lastSeenTs: 1000,
    freshness: "fresh",
    frameId: 1,
    ...over,
  };
}

describe("grid and four-corner calibration", () => {
  it("moves one corner without dragging the others", () => {
    const next = dragCorner(DEFAULT_CORNERS, 2, { x: 0.7, y: 0.6 });
    assert.deepEqual(next[2], { x: 0.7, y: 0.6 });
    assert.deepEqual(next[0], DEFAULT_CORNERS[0]);
    assert.deepEqual(next[1], DEFAULT_CORNERS[1]);
    assert.deepEqual(next[3], DEFAULT_CORNERS[3]);
  });

  it("drags an edge by moving only its two corners", () => {
    const next = dragEdge(DEFAULT_CORNERS, 0, 0, 0.05);
    assert.ok(Math.abs(next[0].y - (DEFAULT_CORNERS[0].y + 0.05)) < 1e-9);
    assert.ok(Math.abs(next[1].y - (DEFAULT_CORNERS[1].y + 0.05)) < 1e-9);
    assert.equal(next[2].y, DEFAULT_CORNERS[2].y);
    assert.equal(next[3].y, DEFAULT_CORNERS[3].y);
  });

  it("translates the whole quad and rejects a bowtie", () => {
    const moved = translateQuad(DEFAULT_CORNERS, 0.02, -0.02);
    assert.ok(isValidQuad(moved));
    assert.ok(moved[0].x > DEFAULT_CORNERS[0].x);
    const bow: Quad = [
      { x: 0.1, y: 0.1 },
      { x: 0.9, y: 0.9 },
      { x: 0.9, y: 0.1 },
      { x: 0.1, y: 0.9 },
    ];
    assert.equal(isValidQuad(bow), false);
  });

  it("rotates corners around their centroid without changing radius", () => {
    const center = { x: 100, y: 80 };
    const pts = [
      { x: 140, y: 80 },
      { x: 100, y: 120 },
    ];
    const spun = rotatePoints(pts, center, Math.PI / 2);
    for (let i = 0; i < pts.length; i++) {
      const before = Math.hypot(pts[i].x - center.x, pts[i].y - center.y);
      const after = Math.hypot(spun[i].x - center.x, spun[i].y - center.y);
      assert.ok(Math.abs(before - after) < 1e-6);
    }
    assert.ok(Math.abs(spun[0].x - 100) < 1e-6);
    assert.ok(Math.abs(spun[0].y - 120) < 1e-6);
  });

  it("builds a perspective grid in table space", () => {
    const segs = tableGridSegments(4, 8);
    assert.equal(segs.length, 9 + 5);
    assert.ok(segs.some((s) => s.a.x === 0 && s.b.x === TABLE_W));
    assert.ok(segs.some((s) => s.a.y === 0 && s.b.y === TABLE_H));
  });
});

describe("homography", () => {
  it("maps a rectangle onto the cloth and round-trips", () => {
    const screen: Quad = [
      { x: 0, y: 0 },
      { x: 200, y: 0 },
      { x: 200, y: 100 },
      { x: 0, y: 100 },
    ];
    const pair = homographyFromQuad(screen);
    assert.ok(pair);
    const mid = applyH(pair.toTable, { x: 100, y: 50 });
    assert.ok(Math.abs(mid.x - 1) < 1e-6);
    assert.ok(Math.abs(mid.y - 0.5) < 1e-6);
    const back = applyH(pair.toScreen, mid);
    assert.ok(Math.abs(back.x - 100) < 1e-4);
    assert.ok(Math.abs(back.y - 50) < 1e-4);
    const corner = applyH(pair.toTable, screen[2]);
    assert.ok(Math.abs(corner.x - TABLE_CORNERS[2].x) < 1e-6);
    assert.ok(Math.abs(corner.y - TABLE_CORNERS[2].y) < 1e-6);
  });

  it("round-trips a perspective quad", () => {
    const screen: Quad = [
      { x: 10, y: 12 },
      { x: 210, y: 28 },
      { x: 196, y: 120 },
      { x: 24, y: 104 },
    ];
    const H = solveHomography(screen, TABLE_CORNERS);
    assert.ok(H);
    const inv = invertH(H);
    assert.ok(inv);
    const sample = { x: 100, y: 70 };
    const back = applyH(inv, applyH(H, sample));
    assert.ok(Math.abs(back.x - sample.x) < 1e-3);
    assert.ok(Math.abs(back.y - sample.y) < 1e-3);
    assert.ok(isValidQuad(screen));
  });

  it("keeps the same cloth coordinate when the table moves on screen", () => {
    const layouts: { quad: Quad; ball: Point }[] = [
      {
        quad: [
          { x: 0, y: 0 },
          { x: 100, y: 0 },
          { x: 100, y: 50 },
          { x: 0, y: 50 },
        ],
        ball: { x: 50, y: 25 },
      },
      {
        quad: [
          { x: 40, y: 30 },
          { x: 280, y: 30 },
          { x: 280, y: 150 },
          { x: 40, y: 150 },
        ],
        ball: { x: 160, y: 90 },
      },
    ];
    const mapped = layouts.map(({ quad, ball }) => {
      const pair = homographyFromQuad(quad);
      assert.ok(pair);
      return applyH(pair.toTable, ball);
    });
    assert.ok(Math.abs(mapped[0].x - mapped[1].x) < 1e-6);
    assert.ok(Math.abs(mapped[0].y - mapped[1].y) < 1e-6);
    assert.ok(Math.abs(mapped[0].x - 1) < 1e-6);
  });
});

describe("calibration profiles", () => {
  it("saves and loads profiles, pockets, and grid density", () => {
    const screen = { w: 1440, h: 900, orientation: "landscape" as const };
    const store = defaultStore(screen);
    const profile = activeProfile(store);
    assert.ok(profile);
    profile.name = "Game A";
    profile.rows = 6;
    profile.cols = 10;
    profile.pockets = defaultPockets();
    const parsed = parseStore(serializeStore(store));
    assert.ok(parsed);
    assert.equal(parsed.activeId, store.activeId);
    assert.equal(parsed.profiles[0].name, "Game A");
    assert.equal(parsed.profiles[0].rows, 6);
    assert.equal(parsed.profiles[0].cols, 10);
    assert.equal(parsed.profiles[0].pockets.length, 6);
    assert.equal(parsed.profiles[0].corners.length, 4);
    assert.equal(parseStore("{not json"), null);
    assert.equal(parseStore(JSON.stringify({ v: 1, profiles: [] })), null);
  });

  it("asks for recalibration on rotation or a large resolution change only", () => {
    const profile = createProfile("T", { w: 1920, h: 1080, orientation: "landscape" });
    assert.equal(needsRecalibration(profile, { w: 1900, h: 1060, orientation: "landscape" }).needed, false);
    const turned = needsRecalibration(profile, { w: 1080, h: 1920, orientation: "portrait" });
    assert.equal(turned.needed, true);
    assert.equal(turned.reason, "orientation");
    const shrunk = needsRecalibration(profile, { w: 1280, h: 720, orientation: "landscape" });
    assert.equal(shrunk.needed, true);
    assert.equal(shrunk.reason, "resolution");
  });
});

describe("ball detection inside the calibrated table", () => {
  it("finds balls inside the quad and ignores one outside it", () => {
    const w = 180;
    const h = 100;
    const data = feltImage(w, h);
    disc(data, w, h, 40, 50, 9, { r: 244, g: 242, b: 236 });
    disc(data, w, h, 78, 62, 8, { r: 40, g: 80, b: 190 });
    disc(data, w, h, 150, 50, 9, { r: 200, g: 40, b: 40 });
    const poly = [
      { x: 4, y: 4 },
      { x: 110, y: 4 },
      { x: 110, y: 96 },
      { x: 4, y: 96 },
    ];
    const balls = detectBalls({ data, width: w, height: h, polygon: poly, felt: DEFAULT_FELT, step: 1 });
    assert.equal(balls.length, 2);
    assert.ok(balls.every((b) => b.x < 110));
    const cue = selectCueBall(balls);
    assert.ok(cue !== null);
    assert.ok(Math.abs(balls[cue].x - 40) < 3);
    assert.ok(Math.abs(balls[cue].y - 50) < 3);
    assert.ok(balls[cue].confidence >= 0.38);
    assert.ok(balls[cue].luma > 175);
  });

  it("still sees a cue ball when the shaft touches it", () => {
    const w = 160;
    const h = 90;
    const data = feltImage(w, h);
    disc(data, w, h, 90, 45, 10, { r: 246, g: 244, b: 238 });
    fillRect(data, w, h, 20, 40, 92, 50, { r: 198, g: 124, b: 68 });
    const balls = detectBalls({
      data,
      width: w,
      height: h,
      polygon: fullPoly(w, h),
      felt: DEFAULT_FELT,
      step: 1,
    });
    const cue = selectCueBall(balls);
    assert.ok(cue !== null);
    assert.ok(Math.abs(balls[cue].x - 90) < 4);
    const aim = estimateCueAim(data, w, h, balls[cue], [], DEFAULT_FELT);
    assert.ok(aim);
    assert.equal(aim.source, "shaft");
    assert.ok(aim.dirX > 0.8, `dir ${aim.dirX},${aim.dirY}`);
    assert.ok(Math.abs(aim.dirY) < 0.35);
  });

  it("estimates aim from a separated shaft", () => {
    const w = 160;
    const h = 80;
    const data = feltImage(w, h);
    disc(data, w, h, 100, 40, 8, { r: 250, g: 250, b: 250 });
    fillRect(data, w, h, 30, 36, 86, 44, { r: 190, g: 120, b: 64 });
    const balls = detectBalls({
      data,
      width: w,
      height: h,
      polygon: fullPoly(w, h),
      felt: DEFAULT_FELT,
      step: 1,
    });
    const cueIndex = selectCueBall(balls);
    assert.ok(cueIndex !== null);
    const aim = estimateCueAim(data, w, h, balls[cueIndex], [], DEFAULT_FELT);
    assert.ok(aim);
    assert.ok(aim.confidence > 0.15);
    assert.ok(aim.dirX > 0.7);
  });
});

describe("tracking", () => {
  it("follows a moving ball and does not call a miss a new detection", () => {
    let tracker = emptyTracker();
    tracker = stepTracker(
      tracker,
      [{ x: 0.4, y: 0.5, radius: 0.03, confidence: 0.9, luma: 210, role: "cue" }],
      1000,
      1,
    );
    tracker = stepTracker(
      tracker,
      [{ x: 0.48, y: 0.51, radius: 0.03, confidence: 0.88, luma: 210, role: "cue" }],
      1040,
      2,
    );
    assert.equal(tracker.tracks.length, 1);
    assert.equal(tracker.tracks[0].id, 1);
    assert.equal(tracker.tracks[0].freshness, "fresh");
    assert.ok(tracker.tracks[0].x > 0.44);
    assert.equal(tracker.tracks[0].frameId, 2);
    tracker = stepTracker(tracker, [], 1100, 3);
    assert.equal(tracker.tracks[0].freshness, "missing");
    assert.equal(tracker.tracks[0].frameId, 2);
    assert.equal(tracker.tracks[0].lastSeenTs, 1040);
    assert.equal(freshTracks(tracker.tracks).length, 0);
    tracker = stepTracker(tracker, [], 1040 + 200, 4);
    assert.equal(tracker.tracks[0].freshness, "stale");
    tracker = stepTracker(tracker, [], 1040 + 240, 5);
    assert.equal(tracker.tracks.length, 0);
  });
});

describe("trajectory", () => {
  it("reflects off a cushion with a mirrored angle", () => {
    assert.deepEqual(reflect({ x: 0.6, y: -0.8 }, "y"), { x: 0.6, y: 0.8 });
    const shot = predictShot({ x: 0.55, y: 0.5, radius: 0.03 }, { x: 0.2, y: -1 }, [], []);
    assert.ok(shot);
    const path = shot.cuePath;
    let minI = 0;
    for (let i = 1; i < path.length; i++) if (path[i].y < path[minI].y) minI = i;
    assert.ok(path[minI].y < 0.06);
    assert.ok(minI > 0 && minI < path.length - 1);
    const incoming = { x: path[minI].x - path[minI - 1].x, y: path[minI].y - path[minI - 1].y };
    const outgoing = { x: path[minI + 1].x - path[minI].x, y: path[minI + 1].y - path[minI].y };
    assert.ok(incoming.y < 0);
    assert.ok(outgoing.y > 0);
    const inRatio = Math.abs(incoming.x / incoming.y);
    const outRatio = Math.abs(outgoing.x / outgoing.y);
    assert.ok(Math.abs(inRatio - outRatio) < 0.08, `${inRatio} vs ${outRatio}`);
  });

  it("stops a head-on cue and sends the object ball forward", () => {
    const shot = predictShot(
      { x: 0.4, y: 0.5, radius: 0.03 },
      { x: 1, y: 0 },
      [{ x: 1.0, y: 0.5, radius: 0.03 }],
      [],
    );
    assert.ok(shot);
    assert.ok(shot.contact);
    assert.ok(Math.abs(shot.cuePath[shot.cuePath.length - 1].x - 0.94) < 0.03);
    assert.ok(shot.objectPath);
    const far = Math.max(...shot.objectPath.map((p) => p.x));
    assert.ok(far > 1.7);
    const hit = rayCircle({ x: 0.4, y: 0.5 }, { x: 1, y: 0 }, { x: 1, y: 0.5 }, 0.06);
    assert.ok(hit !== null && Math.abs(hit - 0.54) < 1e-6);
  });

  it("cuts an object ball off the aim line", () => {
    const shot = predictShot(
      { x: 0.4, y: 0.5, radius: 0.03 },
      { x: 1, y: 0 },
      [{ x: 1.0, y: 0.55, radius: 0.03 }],
      [],
    );
    assert.ok(shot?.objectPath);
    const start = shot.objectPath[0];
    const step = shot.objectPath[1];
    assert.ok(step.y > start.y + 0.02);
    const peak = Math.max(...shot.objectPath.map((p) => p.y));
    assert.ok(peak > start.y + 0.15);
    assert.ok(shot.cuePath.length > 2);
    assert.ok(shot.cuePath[2].x > shot.cuePath[1].x);
  });

  it("pockets a ball that reaches a pocket", () => {
    const shot = predictShot({ x: 0.4, y: 0.5, radius: 0.03 }, { x: 1, y: 0 }, [], [{ x: 1.1, y: 0.5 }]);
    assert.equal(shot?.pocketed, "cue");
  });
});

describe("prediction stability", () => {
  const pockets = defaultPockets();
  const base = {
    calibrated: true,
    quadValid: true,
    pockets,
  };

  it("draws only a valid fresh shot", () => {
    const pred = resolvePrediction({
      ...base,
      now: 1000,
      frame: { id: 4, timestamp: 990 },
      tracks: [
        cueTrack(),
        { ...cueTrack({ id: 2, role: "object", x: 1, y: 0.5, luma: 40, confidence: 0.8 }) },
      ],
      aim: { dir: { x: 1, y: 0 }, confidence: 0.7 },
      previous: null,
    });
    assert.equal(pred.status, "valid");
    assert.equal(pred.reason, "ok");
    assert.equal(shouldDrawLine(pred), true);
    assert.equal(isNewerFrame(4, 4), true);
    assert.equal(isNewerFrame(3, 4), false);
  });

  it("holds through one miss, then expires instead of flashing off early", () => {
    const fresh = resolvePrediction({
      ...base,
      now: 1000,
      frame: { id: 1, timestamp: 1000 },
      tracks: [cueTrack()],
      aim: { dir: { x: 1, y: 0 }, confidence: 0.8 },
      previous: null,
    });
    assert.equal(fresh.status, "valid");
    const held = resolvePrediction({
      ...base,
      now: 1080,
      frame: { id: 2, timestamp: 1080 },
      tracks: [{ ...cueTrack(), freshness: "missing", lastSeenTs: 1000 }],
      aim: null,
      previous: fresh.held,
    });
    assert.equal(held.status, "held");
    assert.equal(held.reason, "briefly-missing");
    assert.equal(shouldDrawLine(held), true);
    assert.deepEqual(held.geometry, fresh.geometry);
    const expired = resolvePrediction({
      ...base,
      now: 1000 + 250,
      frame: { id: 3, timestamp: 1250 },
      tracks: [],
      aim: null,
      previous: fresh.held,
    });
    assert.equal(expired.status, "hidden");
    assert.equal(expired.reason, "prediction-expired");
    assert.equal(shouldDrawLine(expired), false);
  });

  it("rejects stale frames, low confidence, missing aim, and a missing calibration", () => {
    const stale = resolvePrediction({
      ...base,
      now: 2000,
      frame: { id: 1, timestamp: 1000 },
      tracks: [cueTrack()],
      aim: { dir: { x: 1, y: 0 }, confidence: 1 },
      previous: null,
    });
    assert.equal(stale.reason, "no-frame");
    assert.equal(shouldDrawLine(stale), false);
    const low = resolvePrediction({
      ...base,
      now: 1000,
      frame: { id: 1, timestamp: 1000 },
      tracks: [cueTrack({ confidence: 0.2 })],
      aim: { dir: { x: 1, y: 0 }, confidence: 1 },
      previous: null,
    });
    assert.equal(low.reason, "low-confidence");
    const noAim = resolvePrediction({
      ...base,
      now: 1000,
      frame: { id: 1, timestamp: 1000 },
      tracks: [cueTrack()],
      aim: null,
      previous: null,
    });
    assert.equal(noAim.reason, "cue-direction-unavailable");
    const bare = resolvePrediction({
      ...base,
      calibrated: false,
      now: 1000,
      frame: { id: 1, timestamp: 1000 },
      tracks: [cueTrack()],
      aim: { dir: { x: 1, y: 0 }, confidence: 1 },
      previous: null,
    });
    assert.equal(bare.reason, "no-calibration");
    const twisted = resolvePrediction({
      ...base,
      quadValid: false,
      now: 1000,
      frame: { id: 1, timestamp: 1000 },
      tracks: [cueTrack()],
      aim: { dir: { x: 1, y: 0 }, confidence: 1 },
      previous: null,
    });
    assert.equal(twisted.reason, "invalid-calibration");
  });

  it("maps screen aim through the homography, including a shifted table", () => {
    const quad: Quad = [
      { x: 20, y: 10 },
      { x: 220, y: 10 },
      { x: 220, y: 110 },
      { x: 20, y: 110 },
    ];
    const pair = homographyFromQuad(quad);
    assert.ok(pair);
    const css = analysisToCss(50, 25, 6, { x: 20, y: 10 }, 1);
    assert.deepEqual(css, { x: 70, y: 35, radius: 6 });
    const measurement = ballToMeasurement(css, css.radius, { confidence: 0.8, luma: 200 }, "cue", pair.toTable);
    assert.ok(measurement);
    assert.ok(Math.abs(measurement.x - 0.5) < 1e-6);
    assert.ok(Math.abs(measurement.y - 0.25) < 1e-6);
    const aim = aimToTable({ x: 120, y: 60 }, { dirX: 1, dirY: 0, confidence: 0.9, samples: 20, source: "shaft" }, pair.toTable);
    assert.ok(aim);
    assert.ok(aim.x > 0.9);
    assert.ok(Math.abs(aim.y) < 1e-6);
    const radius = radiusToTable({ x: 120, y: 60 }, 10, pair.toTable);
    assert.ok(radius > 0.018 && radius < 0.12);
  });
});

describe("overlay and touch policy", () => {
  it("captures touches only while calibrating", () => {
    assert.equal(overlayCapturesPointers("edit"), true);
    assert.equal(overlayCapturesPointers("aim"), false);
    assert.equal(showCalibrationChrome("edit"), true);
    assert.equal(showCalibrationChrome("aim"), false);
  });

  it("hits corners before the table body and keeps the rotate handle off the cloth", () => {
    const corners = [
      { x: 100, y: 80 },
      { x: 300, y: 80 },
      { x: 300, y: 220 },
      { x: 100, y: 220 },
    ];
    const rotate = rotateHandlePosition(corners);
    assert.ok(rotate.y < 80);
    assert.equal(hitTest(corners, rotate, { x: 100, y: 80 }).kind, "corner");
    assert.equal(hitTest(corners, rotate, { x: 200, y: 80 }).kind, "edge");
    assert.equal(hitTest(corners, rotate, { x: 200, y: 150 }).kind, "move");
    assert.equal(hitTest(corners, rotate, rotate).kind, "rotate");
    assert.equal(hitTest(corners, rotate, { x: 10, y: 10 }).kind, "none");
  });
});

describe("diagnostics timebase", () => {
  it("computes source rate, median, and p95 without treating a short window as p95", () => {
    const meter = new RateMeter();
    for (let t = 0; t <= 1000; t += 100) meter.mark(t);
    assert.ok(Math.abs(meter.fps() - 10) < 1e-6);
    assert.equal(median([4, 1, 3]), 3);
    assert.equal(median([1, 2, 3, 4]), 2.5);
    assert.equal(percentile([1, 2, 3, 4, 5, 6, 7], 0.95), null);
    const values = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    assert.equal(percentile(values, 0.5), 5);
    assert.equal(percentile(values, 0.95), 10);
  });
});
