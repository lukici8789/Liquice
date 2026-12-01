import { detectBalls, estimateCueAim, selectCueBall } from "./detect.ts";
import type { AimEstimate, Point, RGB, RawBall } from "./types.ts";

export type VisionIn = {
  frameId: number;
  captureTs: number;
  width: number;
  height: number;
  buffer: ArrayBuffer;
  polygon: Point[];
  felt: RGB;
};

export type VisionOut = {
  frameId: number;
  captureTs: number;
  processMs: number;
  balls: RawBall[];
  cueIndex: number | null;
  aim: AimEstimate | null;
};

interface WorkerScope {
  onmessage: ((event: MessageEvent<VisionIn>) => void) | null;
  postMessage: (message: VisionOut) => void;
}

const scope = self as unknown as WorkerScope;

scope.onmessage = (event: MessageEvent<VisionIn>) => {
  const msg = event.data;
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
  let aim: AimEstimate | null = null;
  if (cueIndex !== null) {
    const cue = balls[cueIndex];
    const others = balls.filter((_, i) => i !== cueIndex);
    aim = estimateCueAim(data, msg.width, msg.height, cue, others, msg.felt);
  }
  const out: VisionOut = {
    frameId: msg.frameId,
    captureTs: msg.captureTs,
    processMs: performance.now() - t0,
    balls,
    cueIndex,
    aim,
  };
  scope.postMessage(out);
};
