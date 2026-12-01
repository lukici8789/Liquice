export type Point = { x: number; y: number };

export type RGB = { r: number; g: number; b: number };

export type Quad = [Point, Point, Point, Point];

export type Orientation = "portrait" | "landscape";

export type ScreenInfo = {
  w: number;
  h: number;
  orientation: Orientation;
};

export type CalibrationProfile = {
  id: string;
  name: string;
  /** Viewport-normalized corners: TL, TR, BR, BL. */
  corners: Quad;
  rows: number;
  cols: number;
  /** Pocket centers in table space (x 0–2, y 0–1). */
  pockets: Point[];
  screen: ScreenInfo;
  felt: RGB | null;
  updatedAt: number;
};

export type ProfileStore = {
  activeId: string;
  profiles: CalibrationProfile[];
};

export type RawBall = {
  x: number;
  y: number;
  radius: number;
  confidence: number;
  luma: number;
  saturation: number;
  color: RGB;
};

export type AimEstimate = {
  /** Unit direction in the same pixel space as the ball. */
  dirX: number;
  dirY: number;
  confidence: number;
  samples: number;
  source: "shaft" | "aim-line";
};

export type Freshness = "fresh" | "missing" | "stale";

export type TrackRole = "cue" | "object";

export type Track = {
  id: number;
  x: number;
  y: number;
  radius: number;
  confidence: number;
  luma: number;
  role: TrackRole;
  lastSeenTs: number;
  freshness: Freshness;
  frameId: number;
};

export type ShotGeometry = {
  cuePath: Point[];
  objectPath: Point[] | null;
  contact: Point | null;
  bounces: number;
  pocketed: "cue" | "object" | null;
};

export type Reason =
  | "ok"
  | "no-calibration"
  | "invalid-calibration"
  | "no-frame"
  | "ball-not-detected"
  | "cue-direction-unavailable"
  | "low-confidence"
  | "invalid-trajectory"
  | "prediction-expired"
  | "briefly-missing";

export type PredictionStatus = "valid" | "held" | "hidden";

export type HeldShot = {
  geometry: ShotGeometry;
  at: number;
  frameId: number;
  confidence: number;
};

export type Prediction = {
  status: PredictionStatus;
  reason: Reason;
  geometry: ShotGeometry | null;
  held: HeldShot | null;
  frameId: number | null;
  confidence: number;
};
