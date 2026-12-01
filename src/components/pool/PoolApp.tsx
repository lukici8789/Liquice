import { useEffect, useRef, useState, type PointerEvent } from "react";
import {
  Activity,
  Camera,
  Crosshair,
  Info,
  Plus,
  RotateCcw,
  Save,
  ScanLine,
  Trash2,
} from "lucide-react";
import {
  activeProfile,
  createProfile,
  defaultStore,
  needsRecalibration,
  parseStore,
  screenInfo,
  serializeStore,
  upsertActive,
} from "@/lib/pool/calibration";
import {
  DEFAULT_FELT,
  REASON_TEXT,
} from "@/lib/pool/constants";
import { detectBalls, estimateCueAim, selectCueBall } from "@/lib/pool/detect";
import { RateMeter, SampleWindow, median, percentile } from "@/lib/pool/diagnostics";
import { boundsOf, centroid, dragCorner, dragEdge, isValidQuad, rotatePoints, translateQuad } from "@/lib/pool/geom";
import { hitTest, overlayCapturesPointers, rotateHandlePosition } from "@/lib/pool/handles";
import { applyH, homographyFromQuad, type Homography } from "@/lib/pool/homography";
import { aimToTable, resolvePrediction } from "@/lib/pool/prediction";
import { analysisToCss, ballToMeasurement } from "@/lib/pool/project";
import { emptyTracker, freshTracks, stepTracker, type Measurement } from "@/lib/pool/tracking";
import type { HeldShot, Point, Prediction, ProfileStore, Quad, RGB } from "@/lib/pool/types";
import type { VisionIn, VisionOut } from "@/lib/pool/vision.worker";
import { isAndroidNative, liquiceOverlay, type NativeGuidePath } from "@/lib/android/overlay";
import { advanceBench, makeBench, nudgeBench, renderBench, type BenchState, type LayoutId } from "./bench";
import { drawOverlay, type OverlayBall } from "./drawOverlay";

const STORAGE_KEY = "liquice.pool.calibration.v1";

type Snap = {
  prediction: Prediction;
  balls: OverlayBall[];
  processMs: number;
  cueConfidence: number | null;
  ballCount: number;
};

const EMPTY_PREDICTION: Prediction = {
  status: "hidden",
  reason: "no-frame",
  geometry: null,
  held: null,
  frameId: null,
  confidence: 0,
};

function reportAndroidDiagnostic(message: string) {
  if (!isAndroidNative) return;
  void liquiceOverlay.logDiagnostic({ message }).catch((error: unknown) => {
    console.error("[LIQUICE] Android diagnostic event could not be persisted.", error);
  });
}

function fmtMs(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "—";
  return v < 10 ? `${v.toFixed(1)} ms` : `${Math.round(v)} ms`;
}

function fmtFps(v: number): string {
  if (!Number.isFinite(v) || v <= 0.05) return "—";
  return v.toFixed(1);
}

export function PoolApp() {
  const rootRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const benchRef = useRef<BenchState>(makeBench("straight"));
  const storeRef = useRef<ProfileStore | null>(null);
  const [store, setStore] = useState<ProfileStore | null>(null);
  const [mode, setMode] = useState<"edit" | "aim">("aim");
  const [source, setSource] = useState<"bench" | "camera" | "screen">("bench");
  const [diagOn, setDiagOn] = useState(false);
  const [findings, setFindings] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [screenRequesting, setScreenRequesting] = useState(false);
  const [layout, setLayout] = useState<LayoutId>("straight");
  const [roll, setRoll] = useState(false);
  const [viewport, setViewport] = useState({ w: 0, h: 0 });
  const [ui, setUi] = useState<Snap>({
    prediction: EMPTY_PREDICTION,
    balls: [],
    processMs: 0,
    cueConfidence: null,
    ballCount: 0,
  });
  const [rates, setRates] = useState({
    sourceFps: 0,
    visionFps: 0,
    overlayFps: 0,
    dropped: 0,
    frameAge: null as number | null,
    frameAgeMed: null as number | null,
    frameAgeP95: null as number | null,
    trackMed: null as number | null,
    trackP95: null as number | null,
    predictMed: null as number | null,
    predictP95: null as number | null,
    overlayMed: null as number | null,
    overlayP95: null as number | null,
    method: "Optical bench",
  });

  const readRef = useRef({ mode, source, diagOn });
  readRef.current = { mode, source, diagOn };
  const uiRef = useRef(ui);
  uiRef.current = ui;

  const runtime = useRef({
    tracker: emptyTracker(),
    held: null as HeldShot | null,
    lastFrame: 0,
    felt: { ...DEFAULT_FELT } as RGB,
    workerBusy: false,
    dropped: 0,
    dropNoted: false,
    sourceMeter: new RateMeter(),
    visionMeter: new RateMeter(),
    overlayMeter: new RateMeter(),
    frameAge: new SampleWindow(),
    trackLatency: new SampleWindow(),
    predictLatency: new SampleWindow(),
    overlayLatency: new SampleWindow(),
    frameSeq: 0,
    cameraFresh: false,
    meta: new Map<number, { bbox: Point; scale: number; corners: Quad }>(),
  });

  function commit(recipe: (current: ProfileStore) => ProfileStore, persist = false) {
    const prev = storeRef.current;
    if (!prev) return;
    const next = recipe(prev);
    storeRef.current = next;
    setStore(next);
    if (persist) {
      try {
        localStorage.setItem(STORAGE_KEY, serializeStore(next));
      } catch (error) {
        console.error("[LIQUICE] Calibration could not be saved to local storage.", error);
        setCameraError("Calibration changed in memory but could not be saved on this device.");
      }
    }
  }

  useEffect(() => {
    const root = rootRef.current;
    const scene = sceneRef.current;
    const overlay = overlayRef.current;
    const video = videoRef.current;
    if (!root || !scene || !overlay || !video) return;
    const screenImage = new Image();

    const screen = screenInfo(window.innerWidth, window.innerHeight);
    let storedCalibration = "";
    try {
      storedCalibration = localStorage.getItem(STORAGE_KEY) ?? "";
    } catch (error) {
      console.error("[LIQUICE] Calibration storage could not be read.", error);
      setCameraError("Saved calibration could not be read. A temporary default grid is in use.");
    }
    const parsed = parseStore(storedCalibration);
    const initial = parsed ?? defaultStore(screen);
    if (!parsed) {
      try {
        localStorage.setItem(STORAGE_KEY, serializeStore(initial));
      } catch (error) {
        console.error("[LIQUICE] Default calibration could not be stored.", error);
        setCameraError("Calibration storage is unavailable. Changes will remain temporary.");
      }
    }
    storeRef.current = initial;
    setStore(initial);
    if (initial.profiles[0]?.felt) runtime.current.felt = { ...initial.profiles[0].felt };

    const analysis = document.createElement("canvas");
    const actx = analysis.getContext("2d", { willReadFrequently: true });
    let worker: Worker | null = null;
    let processedWorkerFrames = 0;
    try {
      worker = new Worker(new URL("../../lib/pool/vision.worker.ts", import.meta.url), { type: "module" });
      reportAndroidDiagnostic("Vision worker started");
    } catch (error) {
      console.error("[LIQUICE] Vision worker could not start; using the synchronous detector.", error);
      reportAndroidDiagnostic("Vision worker failed to start; using synchronous detection");
      worker = null;
    }

    let stopped = false;
    let lastPaint = performance.now();
    let grabScreenFrame: ((timestamp: number) => void) | null = null;
    let screenTimestampOffset: number | null = null;
    let screenCaptureTs = performance.now();
    let frameListener: { remove: () => Promise<void> } | null = null;
    let nativeVisionListener: { remove: () => Promise<void> } | null = null;
    let nativeGuideErrorShown = false;

    if (isAndroidNative) {
      void liquiceOverlay
        .addListener("screenFrame", (frame) => {
          if (document.visibilityState !== "hidden") return;
          if (frame.frameId % 60 === 0) {
            reportAndroidDiagnostic(`Screen-frame event delivered to WebView; frameId=${frame.frameId}`);
          }
          const receivedAt = performance.now();
          screenTimestampOffset ??= receivedAt - frame.captureTimestampMs;
          screenCaptureTs = frame.captureTimestampMs + screenTimestampOffset;
          screenImage.src = frame.dataUrl;
        })
        .then((listener) => {
          if (stopped) void listener.remove();
          else frameListener = listener;
        })
        .catch((error: unknown) => {
          console.error("[Liquice] Android screen-frame listener failed.", error);
          setCameraError("Android screen capture events could not be connected.");
        });
      void liquiceOverlay
        .addListener("nativeVision", (event) => {
          if (readRef.current.source !== "screen") return;
          const now = performance.now();
          const rt = runtime.current;
          rt.visionMeter.mark(now);
          rt.frameAge.push(Math.max(0, now - (event.captureTimestampMs + (screenTimestampOffset ?? 0))));
          uiRef.current = {
            ...uiRef.current,
            prediction: {
              ...EMPTY_PREDICTION,
              status: event.predictionStatus,
              reason: event.predictionReason,
              frameId: event.frameId,
            },
            processMs: event.processMs,
            ballCount: event.objectCount,
          };
        })
        .then((listener) => {
          if (stopped) void listener.remove();
          else nativeVisionListener = listener;
        })
        .catch((error: unknown) => {
          console.error("[Liquice] Native vision result listener failed.", error);
          setCameraError("Android native vision results could not be connected.");
        });
      screenImage.onload = () => {
        if (readRef.current.source !== "screen" || document.visibilityState !== "hidden") return;
        const w = Math.max(1, scene.width);
        const h = Math.max(1, scene.height);
        const sctx = scene.getContext("2d");
        if (!sctx) return;
        const scale = Math.max(w / screenImage.naturalWidth, h / screenImage.naturalHeight);
        const dw = screenImage.naturalWidth * scale;
        const dh = screenImage.naturalHeight * scale;
        sctx.fillStyle = "#14120e";
        sctx.fillRect(0, 0, w, h);
        sctx.drawImage(screenImage, (w - dw) / 2, (h - dh) / 2, dw, dh);
        const now = performance.now();
        runtime.current.sourceMeter.mark(now);
        runtime.current.cameraFresh = false;
        if (isAndroidNative) return;
        if (!runtime.current.workerBusy) {
          grabScreenFrame?.(screenCaptureTs);
        } else if (!runtime.current.dropNoted) {
          runtime.current.dropped += 1;
          runtime.current.dropNoted = true;
        }
      };
    }

    const publishNativeGuides = (prediction: Prediction, toScreen: Homography | null) => {
      if (!isAndroidNative || readRef.current.source !== "screen") return;
      let geometry: NativeGuidePath | null = null;
      if (toScreen && prediction.geometry) {
        const normalizePath = (points: Point[] | null) =>
          points?.map((point) => {
            const screenPoint = applyH(toScreen, point);
            return { x: screenPoint.x / scene.width, y: screenPoint.y / scene.height };
          }) ?? null;
        const contact = prediction.geometry.contact
          ? applyH(toScreen, prediction.geometry.contact)
          : null;
        geometry = {
          cuePath: normalizePath(prediction.geometry.cuePath) ?? [],
          objectPath: normalizePath(prediction.geometry.objectPath),
          contact: contact ? { x: contact.x / scene.width, y: contact.y / scene.height } : null,
          held: prediction.status === "held",
        };
        const points = [
          ...geometry.cuePath,
          ...(geometry.objectPath ?? []),
          ...(geometry.contact ? [geometry.contact] : []),
        ];
        if (points.some((point) => !Number.isFinite(point.x) || !Number.isFinite(point.y))) {
          geometry = null;
        }
      }
      void liquiceOverlay.setGuides({ geometry }).catch((error: unknown) => {
        if (nativeGuideErrorShown) return;
        nativeGuideErrorShown = true;
        console.error("[Liquice] Android overlay guide update failed.", error);
        setCameraError("The Android floating guide could not be updated.");
      });
    };

    const applyOut = (out: VisionOut) => {
      const rt = runtime.current;
      if (out.frameId < rt.lastFrame) return;
      rt.lastFrame = out.frameId;
      const meta = rt.meta.get(out.frameId);
      rt.meta.delete(out.frameId);
      const stored = storeRef.current;
      const profile = stored ? activeProfile(stored) : null;
      if (!meta || !profile) return;
      const now = performance.now();
      const age = now - out.captureTs;
      rt.frameAge.push(age);
      rt.trackLatency.push(age);
      rt.visionMeter.mark(now);

      const pair = homographyFromQuad(meta.corners);
      const quadValid = isValidQuad(profile.corners) && pair !== null;
      const measurements: Measurement[] = [];
      if (pair) {
        for (let i = 0; i < out.balls.length; i++) {
          const ball = out.balls[i];
          const css = analysisToCss(ball.x, ball.y, ball.radius, meta.bbox, meta.scale);
          const role = i === out.cueIndex ? "cue" : "object";
          if (out.cueIndex === null) {
            const m = ballToMeasurement(css, css.radius, ball, "object", pair.toTable);
            if (m) measurements.push(m);
            continue;
          }
          const m = ballToMeasurement({ x: css.x, y: css.y }, css.radius, ball, role, pair.toTable);
          if (m) measurements.push(m);
        }
      }
      rt.tracker = stepTracker(rt.tracker, measurements, out.captureTs, out.frameId);

      let aim: { dir: Point; confidence: number } | null = null;
      if (out.aim && out.cueIndex !== null && pair) {
        const cue = out.balls[out.cueIndex];
        const css = analysisToCss(cue.x, cue.y, cue.radius, meta.bbox, meta.scale);
        const dir = aimToTable({ x: css.x, y: css.y }, out.aim, pair.toTable);
        if (dir) aim = { dir, confidence: out.aim.confidence };
      }

      const t0 = performance.now();
      const prediction = resolvePrediction({
        now,
        calibrated: true,
        quadValid,
        frame: { id: out.frameId, timestamp: out.captureTs },
        tracks: rt.tracker.tracks,
        aim,
        pockets: profile.pockets,
        previous: rt.held,
      });
      publishNativeGuides(prediction, pair?.toScreen ?? null);
      rt.predictLatency.push(performance.now() - t0);
      rt.held = prediction.held;
      const fresh = freshTracks(rt.tracker.tracks);
      const cue = fresh.find((t) => t.role === "cue");
      uiRef.current = {
        prediction,
        balls: fresh.map((t) => ({ x: t.x, y: t.y, role: t.role, confidence: t.confidence })),
        processMs: out.processMs,
        cueConfidence: cue ? cue.confidence : null,
        ballCount: fresh.length,
      };
    };

    const runSync = (msg: VisionIn) => {
      try {
        const data = new Uint8ClampedArray(msg.buffer);
        const t0 = performance.now();
        const balls = detectBalls({
          data,
          width: msg.width,
          height: msg.height,
          polygon: msg.polygon,
          felt: msg.felt,
        });
        const cueIndex = selectCueBall(balls);
        const aim =
          cueIndex === null
            ? null
            : estimateCueAim(
                data,
                msg.width,
                msg.height,
                balls[cueIndex],
                balls.filter((_, i) => i !== cueIndex),
                msg.felt,
              );
        applyOut({
          frameId: msg.frameId,
          captureTs: msg.captureTs,
          processMs: performance.now() - t0,
          balls,
          cueIndex,
          aim,
        });
      } catch (error) {
        console.error("[LIQUICE] Synchronous vision processing failed.", error);
        reportAndroidDiagnostic("Synchronous vision processing failed");
        setCameraError("Frame processing failed. LIQUICE will continue with the next frame.");
      }
    };

    if (worker) {
      worker.onmessage = (event: MessageEvent<VisionOut>) => {
        const rt = runtime.current;
        rt.workerBusy = false;
        rt.dropNoted = false;
        try {
          applyOut(event.data);
        } catch (error) {
          console.error("[LIQUICE] Vision result could not be applied.", error);
          reportAndroidDiagnostic("Vision result could not be applied");
          setCameraError("A vision result could not be applied. Processing will continue.");
        }
        processedWorkerFrames += 1;
        if (processedWorkerFrames % 60 === 0) {
          reportAndroidDiagnostic(
            `Vision worker processed ${processedWorkerFrames} frames; latestFrameId=${event.data.frameId}`,
          );
        }
      };
      worker.onerror = (event) => {
        console.error("[LIQUICE] Vision worker failed; switching to the synchronous detector.", event.message);
        reportAndroidDiagnostic("Vision worker failed; switching to synchronous detection");
        worker?.terminate();
        worker = null;
        runtime.current.workerBusy = false;
        setCameraError("The vision worker failed. LIQUICE is using its built-in detector.");
      };
      worker.onmessageerror = (event) => {
        console.error("[LIQUICE] Vision worker returned an unreadable message.", event);
        reportAndroidDiagnostic("Vision worker message could not be decoded; switching to synchronous detection");
        worker?.terminate();
        worker = null;
        runtime.current.workerBusy = false;
        setCameraError("The vision worker returned invalid data. LIQUICE is using its built-in detector.");
      };
    }

    const submit = (msg: VisionIn) => {
      const rt = runtime.current;
      rt.workerBusy = true;
      if (worker) {
        try {
          worker.postMessage(msg, [msg.buffer]);
          return;
        } catch (error) {
          console.error("[LIQUICE] Vision worker rejected a frame; switching to synchronous detection.", error);
          reportAndroidDiagnostic("Vision worker rejected frame; switching to synchronous detection");
          worker.terminate();
          worker = null;
          rt.workerBusy = false;
          rt.dropNoted = false;
          setCameraError("The vision worker rejected a frame. LIQUICE will retry with its built-in detector.");
          return;
        }
      }
      runSync(msg);
      rt.workerBusy = false;
      rt.dropNoted = false;
    };

    const grab = (now: number) => {
      const rt = runtime.current;
      const stored = storeRef.current;
      const profile = stored ? activeProfile(stored) : null;
      if (!profile || !actx) return;
      const w = scene.width;
      const h = scene.height;
      if (w < 8 || h < 8) return;
      const corners = profile.corners.map((c) => ({ x: c.x * w, y: c.y * h })) as Quad;
      if (!isValidQuad(profile.corners)) {
        uiRef.current = {
          ...uiRef.current,
          prediction: { ...EMPTY_PREDICTION, reason: "invalid-calibration" },
          balls: [],
          ballCount: 0,
          cueConfidence: null,
        };
        return;
      }
      const box = boundsOf(corners);
      const x0 = Math.max(0, Math.floor(box.x));
      const y0 = Math.max(0, Math.floor(box.y));
      const x1 = Math.min(w, Math.ceil(box.x + box.w));
      const y1 = Math.min(h, Math.ceil(box.y + box.h));
      const bw = x1 - x0;
      const bh = y1 - y0;
      if (bw < 8 || bh < 8) return;
      const scale = Math.min(1, 420 / Math.max(bw, bh));
      const aw = Math.max(2, Math.round(bw * scale));
      const ah = Math.max(2, Math.round(bh * scale));
      if (analysis.width !== aw) analysis.width = aw;
      if (analysis.height !== ah) analysis.height = ah;
      actx.drawImage(scene, x0, y0, bw, bh, 0, 0, aw, ah);
      const image = actx.getImageData(0, 0, aw, ah);
      const cx = (Math.floor(ah / 2) * aw + Math.floor(aw / 2)) * 4;
      const sample = { r: image.data[cx], g: image.data[cx + 1], b: image.data[cx + 2] };
      if (sample.g > sample.r + 12 && sample.g > sample.b + 8) {
        rt.felt = {
          r: rt.felt.r * 0.85 + sample.r * 0.15,
          g: rt.felt.g * 0.85 + sample.g * 0.15,
          b: rt.felt.b * 0.85 + sample.b * 0.15,
        };
      }
      const frameId = ++rt.frameSeq;
      rt.meta.set(frameId, { bbox: { x: x0, y: y0 }, scale, corners });
      if (rt.meta.size > 8) {
        const first = rt.meta.keys().next().value;
        if (first !== undefined) rt.meta.delete(first);
      }
      const polygon = corners.map((p) => ({ x: (p.x - x0) * scale, y: (p.y - y0) * scale }));
      submit({
        frameId,
        captureTs: now,
        width: aw,
        height: ah,
        buffer: image.data.buffer,
        polygon,
        felt: rt.felt,
      });
    };
    grabScreenFrame = grab;

    const paint = (now: number) => {
      if (stopped) return;
      const rect = root.getBoundingClientRect();
      const w = Math.max(1, Math.round(rect.width));
      const h = Math.max(1, Math.round(rect.height));
      if (scene.width !== w) scene.width = w;
      if (scene.height !== h) scene.height = h;
      if (overlay.width !== w) overlay.width = w;
      if (overlay.height !== h) overlay.height = h;
      const sctx = scene.getContext("2d");
      const octx = overlay.getContext("2d");
      if (!sctx || !octx) {
        requestAnimationFrame(paint);
        return;
      }
      const read = readRef.current;
      const rt = runtime.current;
      let produced = false;
      if (read.source === "bench") {
        advanceBench(benchRef.current, Math.min(0.05, (now - lastPaint) / 1000));
        renderBench(sctx, w, h, benchRef.current);
        rt.sourceMeter.mark(now);
        produced = true;
      } else if (
        (read.source === "camera" && video.readyState >= 2) ||
        (read.source === "screen" && screenImage.complete && screenImage.naturalWidth > 0)
      ) {
        const sourceImage = read.source === "screen" ? screenImage : video;
        const vw = read.source === "screen" ? screenImage.naturalWidth : video.videoWidth || w;
        const vh = read.source === "screen" ? screenImage.naturalHeight : video.videoHeight || h;
        const cover = Math.max(w / vw, h / vh);
        const dw = vw * cover;
        const dh = vh * cover;
        sctx.fillStyle = "#14120e";
        sctx.fillRect(0, 0, w, h);
        sctx.drawImage(sourceImage, (w - dw) / 2, (h - dh) / 2, dw, dh);
        if (
          rt.cameraFresh ||
          (read.source === "camera" && !("requestVideoFrameCallback" in video))
        ) {
          if (read.source === "camera" && !("requestVideoFrameCallback" in video)) rt.sourceMeter.mark(now);
          produced = true;
        }
      } else {
        sctx.fillStyle = "#14120e";
        sctx.fillRect(0, 0, w, h);
      }
      lastPaint = now;

      if (produced) {
        rt.cameraFresh = false;
        if (!rt.workerBusy) {
          grab(now);
        } else if (!rt.dropNoted) {
          rt.dropped += 1;
          rt.dropNoted = true;
        }
      }

      const stored = storeRef.current;
      const profile = stored ? activeProfile(stored) : null;
      const corners = profile
        ? (profile.corners.map((c) => ({ x: c.x * w, y: c.y * h })) as Quad)
        : null;
      const map = corners && profile && isValidQuad(profile.corners) ? homographyFromQuad(corners) : null;
      const tDraw = performance.now();
      if (corners && profile) {
        drawOverlay(octx, w, h, {
          mode: read.mode,
          cornersPx: corners,
          toScreen: map?.toScreen ?? null,
          rows: profile.rows,
          cols: profile.cols,
          prediction: uiRef.current.prediction,
          diag: read.diagOn,
          balls: uiRef.current.balls,
        });
      }
      rt.overlayLatency.push(performance.now() - tDraw);
      rt.overlayMeter.mark(now);
      requestAnimationFrame(paint);
    };

    requestAnimationFrame(paint);

    let rvfcId = 0;
    const onVideoFrame = () => {
      if (stopped) return;
      runtime.current.sourceMeter.mark(performance.now());
      runtime.current.cameraFresh = true;
      const v = video as HTMLVideoElement & {
        requestVideoFrameCallback?: (cb: () => void) => number;
      };
      if (v.requestVideoFrameCallback) rvfcId = v.requestVideoFrameCallback(onVideoFrame);
    };
    const v = video as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number };
    if (v.requestVideoFrameCallback) rvfcId = v.requestVideoFrameCallback(onVideoFrame);

    const publish = window.setInterval(() => {
      const rt = runtime.current;
      const read = readRef.current;
      setUi(uiRef.current);
      setRates({
        sourceFps: rt.sourceMeter.fps(),
        visionFps: rt.visionMeter.fps(),
        overlayFps: rt.overlayMeter.fps(),
        dropped: rt.dropped,
        frameAge: rt.frameAge.values.at(-1) ?? null,
        frameAgeMed: median(rt.frameAge.values),
        frameAgeP95: percentile(rt.frameAge.values, 0.95),
        trackMed: median(rt.trackLatency.values),
        trackP95: percentile(rt.trackLatency.values, 0.95),
        predictMed: median(rt.predictLatency.values),
        predictP95: percentile(rt.predictLatency.values, 0.95),
        overlayMed: median(rt.overlayLatency.values),
        overlayP95: percentile(rt.overlayLatency.values, 0.95),
        method:
          read.source === "bench"
            ? "Optical bench"
            : read.source === "screen"
              ? "Android screen capture"
              : "Camera",
      });
    }, 250);

    return () => {
      stopped = true;
      window.clearInterval(publish);
      worker?.terminate();
      if (rvfcId && video.cancelVideoFrameCallback) video.cancelVideoFrameCallback(rvfcId);
      if (frameListener) {
        void frameListener.remove().catch((error: unknown) => {
          console.error("[LIQUICE] Android screen-frame listener cleanup failed.", error);
        });
      }
      if (nativeVisionListener) {
        void nativeVisionListener.remove().catch((error: unknown) => {
          console.error("[LIQUICE] Android native vision listener cleanup failed.", error);
        });
      }
      stopStream(video);
    };
  }, []);

  useEffect(() => {
    const onResize = () => setViewport({ w: window.innerWidth, h: window.innerHeight });
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    if (mode !== "edit") return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "SELECT" || target.tagName === "TEXTAREA")) {
        return;
      }
      const step = event.shiftKey ? 0.01 : 0.002;
      let dx = 0;
      let dy = 0;
      if (event.key === "ArrowLeft") dx = -step;
      else if (event.key === "ArrowRight") dx = step;
      else if (event.key === "ArrowUp") dy = -step;
      else if (event.key === "ArrowDown") dy = step;
      else if (event.key === "Escape") {
        setMode("aim");
        return;
      } else return;
      event.preventDefault();
      commit((current) => {
        const profile = activeProfile(current);
        if (!profile) return current;
        return upsertActive(current, { corners: translateQuad(profile.corners, dx, dy) });
      });
      setDirty(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mode]);

  const profile = store ? activeProfile(store) : null;
  useEffect(() => {
    if (!isAndroidNative || !profile || !isValidQuad(profile.corners)) return;
    const timer = window.setTimeout(() => {
      void liquiceOverlay
        .setVisionCalibration({
          corners: profile.corners,
          felt: profile.felt ?? runtime.current.felt,
          pockets: profile.pockets,
        })
        .catch((error: unknown) => {
          console.error("[LIQUICE] Native vision calibration could not be synchronized.", error);
          reportAndroidDiagnostic("Native vision calibration synchronization failed");
          if (readRef.current.source === "screen") {
            setCameraError("Android native vision needs a valid table calibration.");
          }
        });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [profile]);
  const recalc =
    profile && viewport.w > 0
      ? needsRecalibration(profile, screenInfo(viewport.w, viewport.h))
      : { needed: false, reason: null };

  function pointerPoint(event: PointerEvent<HTMLCanvasElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top, w: rect.width, h: rect.height };
  }

  const drag = useRef<{ last: Point; hit: ReturnType<typeof hitTest> } | null>(null);

  function onOverlayDown(event: PointerEvent<HTMLCanvasElement>) {
    if (!overlayCapturesPointers(mode) || !profile) return;
    const p = pointerPoint(event);
    const corners = profile.corners.map((c) => ({ x: c.x * p.w, y: c.y * p.h }));
    const hit = hitTest(corners, rotateHandlePosition(corners), p, 26);
    if (hit.kind === "none") return;
    drag.current = { last: p, hit };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onOverlayMove(event: PointerEvent<HTMLCanvasElement>) {
    if (!drag.current || !profile) return;
    const p = pointerPoint(event);
    const last = drag.current.last;
    const hit = drag.current.hit;
    const dx = (p.x - last.x) / p.w;
    const dy = (p.y - last.y) / p.h;
    commit((current) => {
      const active = activeProfile(current);
      if (!active) return current;
      let corners = active.corners;
      if (hit.kind === "corner") corners = dragCorner(corners, hit.index, { x: corners[hit.index].x + dx, y: corners[hit.index].y + dy });
      else if (hit.kind === "edge") corners = dragEdge(corners, hit.index, dx, dy);
      else if (hit.kind === "move") corners = translateQuad(corners, dx, dy);
      else if (hit.kind === "rotate") {
        const px = corners.map((c) => ({ x: c.x * p.w, y: c.y * p.h }));
        const c = centroid(px);
        const a0 = Math.atan2(last.y - c.y, last.x - c.x);
        const a1 = Math.atan2(p.y - c.y, p.x - c.x);
        const spun = rotatePoints(px, c, a1 - a0);
        corners = spun.map((pt) => ({
          x: Math.min(1, Math.max(0, pt.x / p.w)),
          y: Math.min(1, Math.max(0, pt.y / p.h)),
        })) as Quad;
      }
      return upsertActive(current, { corners });
    });
    drag.current.last = p;
    setDirty(true);
  }

  function aimFrom(event: PointerEvent<HTMLCanvasElement>) {
    if (mode !== "aim" || source !== "bench") return;
    const p = pointerPoint(event);
    const bench = benchRef.current;
    const corners = bench.quad.map((c) => ({ x: c.x * p.w, y: c.y * p.h })) as Quad;
    const map = homographyFromQuad(corners);
    if (!map) return;
    const t = applyH(map.toTable, p);
    if (!Number.isFinite(t.x)) return;
    bench.aim = Math.atan2(t.y - bench.cue.y, t.x - bench.cue.x);
  }

  async function useCamera() {
    const video = videoRef.current;
    if (!video) return;
    if (source === "camera") {
      stopStream(video);
      setSource("bench");
      return;
    }
    if (source === "screen" && isAndroidNative) {
      try {
        await liquiceOverlay.stopCapture();
      } catch (error) {
        console.error("[LIQUICE] Could not stop Android screen capture.", error);
        setCameraError("Android screen capture could not be stopped.");
        return;
      }
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError("This browser has no camera API.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 } },
      });
      video.srcObject = stream;
      await video.play();
      setCameraError(null);
      setSource("camera");
    } catch (error) {
      console.error("[LIQUICE] Camera could not be started.", error);
      setCameraError("Camera permission was denied. The optical bench is still available.");
      setSource("bench");
    }
  }

  async function useBenchSource() {
    if (source === "camera" && videoRef.current) stopStream(videoRef.current);
    if (source === "screen" && isAndroidNative) {
      try {
        await liquiceOverlay.stopCapture();
      } catch (error) {
        console.error("[LIQUICE] Could not stop Android screen capture.", error);
        setCameraError("Android screen capture could not be stopped.");
        return;
      }
    }
    setCameraError(null);
    setSource("bench");
  }

  async function useScreenCapture() {
    if (!isAndroidNative) return;
    if (source === "screen") {
      try {
        await liquiceOverlay.stopCapture();
        setSource("bench");
        setCameraError(null);
      } catch (error) {
        console.error("[LIQUICE] Could not stop Android screen capture.", error);
        setCameraError("Android screen capture could not be stopped.");
      }
      return;
    }
    if (screenRequesting) return;
    if (source === "camera" && videoRef.current) {
      stopStream(videoRef.current);
      setSource("bench");
    }
    setScreenRequesting(true);
    try {
      const overlayPermission = await liquiceOverlay.requestOverlayPermission();
      if (!overlayPermission.granted) {
        setCameraError("Allow LIQUICE POOL to display over other apps to use the floating guide.");
        return;
      }
      if (!profile || !isValidQuad(profile.corners)) {
        setCameraError("Set a valid table calibration before starting native vision.");
        return;
      }
      await liquiceOverlay.setVisionCalibration({
        corners: profile.corners,
        felt: profile.felt ?? runtime.current.felt,
        pockets: profile.pockets,
      });
      const result = await liquiceOverlay.startCapture();
      if (!result.granted) {
        setCameraError(
          result.reason === "overlay-permission-required"
            ? "Display-over-other-apps permission is required."
            : result.reason === "capture-request-pending"
              ? "Screen capture is already being started."
              : result.reason === "capture-service-start-failed"
                ? "Android could not start the capture service. Check LIQUICE diagnostics."
                : "Screen capture was not started. Android requires your consent each session.",
        );
        return;
      }
      setCameraError(null);
      setSource("screen");
    } catch (error) {
      console.error("[LIQUICE] Android screen capture could not start.", error);
      setCameraError("Android screen capture could not start. Check the overlay and capture permissions.");
    } finally {
      setScreenRequesting(false);
    }
  }

  function saveProfile() {
    commit((current) => {
      const screen = screenInfo(window.innerWidth, window.innerHeight);
      return upsertActive(current, { screen, felt: { ...runtime.current.felt } });
    }, true);
    setDirty(false);
  }

  function addProfile() {
    const screen = screenInfo(window.innerWidth, window.innerHeight);
    const name = `Table ${ (store?.profiles.length ?? 0) + 1 }`;
    const created = createProfile(name, screen, profile ? profile.corners.map((p) => ({ ...p })) as Quad : undefined);
    commit((current) => ({ activeId: created.id, profiles: [...current.profiles, created] }), true);
    setDirty(false);
  }

  function removeProfile() {
    if (!store || store.profiles.length < 2) return;
    commit((current) => {
      const profiles = current.profiles.filter((p) => p.id !== current.activeId);
      return { activeId: profiles[0].id, profiles };
    }, true);
    setDirty(false);
  }

  const reason = ui.prediction.reason;
  const live = ui.prediction.status === "valid" || ui.prediction.status === "held";

  return (
    <div ref={rootRef} className="relative h-dvh w-full overflow-hidden bg-ink text-ivory">
      <canvas
        ref={sceneRef}
        className="absolute inset-0 h-full w-full touch-none"
        onPointerDown={aimFrom}
        onPointerMove={(event) => {
          if (event.buttons === 1) aimFrom(event);
        }}
      />
      <canvas
        ref={overlayRef}
        className={
          mode === "edit"
            ? "absolute inset-0 z-10 h-full w-full touch-none"
            : "pointer-events-none absolute inset-0 z-10 h-full w-full"
        }
        onPointerDown={onOverlayDown}
        onPointerMove={onOverlayMove}
        onPointerUp={() => {
          drag.current = null;
        }}
      />
      <video ref={videoRef} className="hidden" playsInline muted />

      <header className="absolute inset-x-0 top-0 z-20 flex items-center gap-3 overflow-x-auto border-b border-line bg-ink/90 px-3 py-2 backdrop-blur-sm">
        <div className="min-w-0 shrink-0">
          <p className="font-display text-2xl leading-none text-ivory">Liquice</p>
          <p className="text-xs tracking-widest text-muted uppercase">Pool</p>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <button type="button" className={source === "bench" ? "chip chip-on" : "chip"} onClick={useBenchSource}>
            <ScanLine className="size-4" /> Bench
          </button>
          <button type="button" className={source === "camera" ? "chip chip-on" : "chip"} onClick={useCamera}>
            <Camera className="size-4" /> Camera
          </button>
          {isAndroidNative && (
            <button
              type="button"
              className={source === "screen" ? "chip chip-on" : "chip"}
              onClick={useScreenCapture}
              disabled={screenRequesting}
            >
              <ScanLine className="size-4" /> Screen
            </button>
          )}
          <button type="button" className={mode === "aim" ? "chip chip-on" : "chip"} onClick={() => setMode("aim")}>
            <Crosshair className="size-4" /> Aim
          </button>
          <button type="button" className={mode === "edit" ? "chip chip-on" : "chip"} onClick={() => setMode("edit")}>
            Calibrate
          </button>
          <button type="button" className={diagOn ? "chip chip-on" : "chip"} onClick={() => setDiagOn((v) => !v)}>
            <Activity className="size-4" /> Stats
          </button>
          <button type="button" className="chip" onClick={() => setFindings(true)}>
            <Info className="size-4" /> Capture
          </button>
        </div>
      </header>

      <div className="absolute top-16 right-3 left-3 z-20 flex flex-wrap items-center gap-2">
        <p className={live ? "status status-live" : "status"}>
          <span className={live ? "live-dot" : "live-dot live-dot-off"} />
          {REASON_TEXT[reason] ?? reason}
        </p>
        {dirty && <p className="status">Unsaved grid</p>}
        {recalc.needed && (
          <p className="status">
            {recalc.reason === "orientation" ? "Orientation changed — check the grid" : "Screen size changed — check the grid"}
          </p>
        )}
        {cameraError && <p className="status">{cameraError}</p>}
      </div>

      {mode === "edit" && profile && store && (
        <section className="absolute inset-x-3 top-28 z-20 max-h-52 overflow-auto rounded-xl border border-line bg-panel/95 p-3 shadow-lg">
          <div className="flex flex-wrap items-end gap-2">
            <label className="grid gap-1 text-xs text-muted">
              Profile
              <select
                className="field"
                value={store.activeId}
                onChange={(event) => {
                  const id = event.target.value;
                  commit((current) => ({ ...current, activeId: id }), true);
                  setDirty(false);
                }}
              >
                {store.profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="grid gap-1 text-xs text-muted">
              Name
              <input
                className="field"
                value={profile.name}
                onChange={(event) => {
                  const name = event.target.value;
                  commit((current) => upsertActive(current, { name }));
                  setDirty(true);
                }}
              />
            </label>
            <button type="button" className="chip chip-on" onClick={saveProfile}>
              <Save className="size-4" /> Save
            </button>
            <button
              type="button"
              className="chip"
              onClick={() => {
                commit((current) => upsertActive(current, { corners: makeBench("straight").quad }));
                setDirty(true);
              }}
            >
              <RotateCcw className="size-4" /> Reset
            </button>
            <button type="button" className="chip" onClick={addProfile}>
              <Plus className="size-4" /> New
            </button>
            <button type="button" className="chip" onClick={removeProfile} disabled={store.profiles.length < 2}>
              <Trash2 className="size-4" /> Delete
            </button>
          </div>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-xs text-muted">
              Columns {profile.cols}
              <input
                type="range"
                min={2}
                max={12}
                value={profile.cols}
                onChange={(event) => {
                  const cols = Number(event.target.value);
                  commit((current) => upsertActive(current, { cols }));
                  setDirty(true);
                }}
              />
            </label>
            <label className="grid gap-1 text-xs text-muted">
              Rows {profile.rows}
              <input
                type="range"
                min={2}
                max={10}
                value={profile.rows}
                onChange={(event) => {
                  const rows = Number(event.target.value);
                  commit((current) => upsertActive(current, { rows }));
                  setDirty(true);
                }}
              />
            </label>
          </div>
          <p className="mt-2 text-xs text-muted">
            Drag corners, edge diamonds, the cloth, or the rotate handle. Arrow keys nudge. Shift moves faster.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              className="chip"
              onClick={() => {
                commit((current) => upsertActive(current, { corners: benchRef.current.quad.map((p) => ({ ...p })) as Quad }));
                setDirty(true);
              }}
            >
              Snap to bench
            </button>
            <button type="button" className="chip" onClick={() => nudgeBench(benchRef.current)}>
              Shift bench table
            </button>
            <button
              type="button"
              className="chip"
              onClick={() => {
                commit((current) => upsertActive(current, { felt: { ...runtime.current.felt } }));
                setDirty(true);
              }}
            >
              Sample felt
            </button>
          </div>
        </section>
      )}

      {mode === "aim" && source === "bench" && (
        <div className="absolute bottom-3 left-3 z-20 flex max-w-full flex-wrap gap-2">
          {(["straight", "cut", "rail"] as LayoutId[]).map((id) => (
            <button
              key={id}
              type="button"
              className={layout === id ? "chip chip-on" : "chip"}
              onClick={() => {
                const quad = benchRef.current.quad.map((p) => ({ ...p })) as Quad;
                const next = makeBench(id);
                next.quad = quad;
                next.roll = roll;
                benchRef.current = next;
                setLayout(id);
              }}
            >
              {id === "straight" ? "Straight" : id === "cut" ? "Cut" : "Rail"}
            </button>
          ))}
          <button
            type="button"
            className={roll ? "chip chip-on" : "chip"}
            onClick={() => {
              const next = !roll;
              benchRef.current.roll = next;
              setRoll(next);
            }}
          >
            Roll
          </button>
          <p className="self-center text-xs text-muted">Drag the cloth to aim. The line comes from the cue, not the drag.</p>
        </div>
      )}

      {diagOn && (
        <aside className="absolute right-3 bottom-3 z-20 w-72 max-w-full rounded-xl border border-line bg-panel/95 p-3 text-xs">
          <p className="font-display text-lg leading-none text-ivory">Diagnostics</p>
          <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-muted">
            <dt>Capture</dt>
            <dd className="text-right text-ivory">{rates.method}</dd>
            <dt>Source FPS</dt>
            <dd className="text-right text-ivory">{fmtFps(rates.sourceFps)}</dd>
            <dt>Vision FPS</dt>
            <dd className="text-right text-ivory">{fmtFps(rates.visionFps)}</dd>
            <dt>Overlay FPS</dt>
            <dd className="text-right text-ivory">{fmtFps(rates.overlayFps)}</dd>
            <dt>Dropped</dt>
            <dd className="text-right text-ivory">{rates.dropped}</dd>
            <dt>Frame age</dt>
            <dd className="text-right text-ivory">{fmtMs(rates.frameAge)}</dd>
            <dt>Age median / p95</dt>
            <dd className="text-right text-ivory">
              {fmtMs(rates.frameAgeMed)} / {fmtMs(rates.frameAgeP95)}
            </dd>
            <dt>Balls</dt>
            <dd className="text-right text-ivory">{ui.ballCount}</dd>
            <dt>Cue confidence</dt>
            <dd className="text-right text-ivory">{ui.cueConfidence === null ? "—" : ui.cueConfidence.toFixed(2)}</dd>
            <dt>Track median / p95</dt>
            <dd className="text-right text-ivory">
              {fmtMs(rates.trackMed)} / {fmtMs(rates.trackP95)}
            </dd>
            <dt>Predict median / p95</dt>
            <dd className="text-right text-ivory">
              {fmtMs(rates.predictMed)} / {fmtMs(rates.predictP95)}
            </dd>
            <dt>Overlay median / p95</dt>
            <dd className="text-right text-ivory">
              {fmtMs(rates.overlayMed)} / {fmtMs(rates.overlayP95)}
            </dd>
            <dt>Vision CPU</dt>
            <dd className="text-right text-ivory">{fmtMs(ui.processMs)}</dd>
            <dt>Calibration</dt>
            <dd className="text-right text-ivory">{profile ? profile.name : "None"}</dd>
            <dt>Prediction</dt>
            <dd className="text-right text-ivory">{ui.prediction.status}</dd>
          </dl>
          <p className="mt-2 text-muted">Source FPS counts bench paints or camera frames. Overlay FPS is only the redraw.</p>
        </aside>
      )}

      {findings && (
        <div className="absolute inset-0 z-30 overflow-auto bg-ink/92 px-4 py-6">
          <div className="mx-auto max-w-2xl">
            <div className="flex items-start justify-between gap-3">
              <h2 className="font-display text-4xl text-ivory">Capture findings</h2>
              <div className="flex flex-wrap gap-2">
                {isAndroidNative && (
                  <button
                    type="button"
                    className="chip"
                    onClick={() => {
                      void liquiceOverlay.exportDiagnostics().catch((error: unknown) => {
                        console.error("[LIQUICE] Diagnostics export could not be opened.", error);
                        setCameraError("LIQUICE diagnostics could not be exported.");
                      });
                    }}
                  >
                    Export logs
                  </button>
                )}
                <button type="button" className="chip chip-on" onClick={() => setFindings(false)}>
                  Close
                </button>
              </div>
            </div>
            <p className="mt-3 text-sm leading-relaxed text-muted">
              Android screen capture uses MediaProjection and requires your confirmation every session. LIQUICE keeps a foreground notification visible while capture is active; the movable guide controls can be minimized or stopped at any time.
            </p>
            <div className="mt-4 overflow-hidden rounded-xl border border-line">
              <table className="w-full text-left text-sm">
                <thead className="bg-panel text-xs tracking-wide text-muted uppercase">
                  <tr>
                    <th className="px-3 py-2 font-medium">API</th>
                    <th className="px-3 py-2 font-medium">Other apps</th>
                    <th className="px-3 py-2 font-medium">Continuous</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  <tr>
                    <td className="px-3 py-2">Accessibility takeScreenshot</td>
                    <td className="px-3 py-2">Yes, one display</td>
                    <td className="px-3 py-2">No. Platform interval is 333 ms. Error 3 if faster.</td>
                  </tr>
                  <tr>
                    <td className="px-3 py-2">takeScreenshotOfWindow</td>
                    <td className="px-3 py-2">One window, API 34</td>
                    <td className="px-3 py-2">No. Same interval limit.</td>
                  </tr>
                  <tr>
                    <td className="px-3 py-2">PixelCopy</td>
                    <td className="px-3 py-2">No. Own window or Surface only.</td>
                    <td className="px-3 py-2">Only for a surface you already have.</td>
                  </tr>
                  <tr>
                    <td className="px-3 py-2">ImageReader / HardwareBuffer</td>
                    <td className="px-3 py-2">Not a source</td>
                    <td className="px-3 py-2">Needs a producer. That producer is MediaProjection for other apps.</td>
                  </tr>
                  <tr>
                    <td className="px-3 py-2">Accessibility node tree</td>
                    <td className="px-3 py-2">Views, not GL pixels</td>
                    <td className="px-3 py-2">Billiard games do not expose balls as nodes.</td>
                  </tr>
                  <tr>
                    <td className="px-3 py-2">Camera2 / CameraX</td>
                    <td className="px-3 py-2">No. Physical light only.</td>
                    <td className="px-3 py-2">Yes. This is the camera source here.</td>
                  </tr>
                  <tr>
                    <td className="px-3 py-2">MediaProjection</td>
                    <td className="px-3 py-2">Yes, after system consent</td>
                    <td className="px-3 py-2">Yes, while the foreground capture session is active</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p className="mt-4 text-sm leading-relaxed text-muted">
              Signature permissions such as CAPTURE_VIDEO_OUTPUT are not available to a normal app. Hidden screenshot APIs are out of bounds.
              A prediction line is drawn only from a fresh, confident detection of the cue ball and a visible shaft. A blink holds the last valid line briefly, then expires it.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}

function stopStream(video: HTMLVideoElement) {
  const stream = video.srcObject;
  if (stream instanceof MediaStream) stream.getTracks().forEach((track) => track.stop());
  video.srcObject = null;
}
