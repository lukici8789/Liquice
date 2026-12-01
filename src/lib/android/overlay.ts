import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import type { Reason } from "../pool/types";

export type ScreenFrame = {
  dataUrl: string;
  frameId: number;
  captureTimestampMs: number;
};

export type NativeGuidePath = {
  cuePath: { x: number; y: number }[];
  objectPath: { x: number; y: number }[] | null;
  contact: { x: number; y: number } | null;
  held: boolean;
};

export type NativeVisionResult = {
  frameId: number;
  captureTimestampMs: number;
  processMs: number;
  objectCount: number;
  predictionStatus: "valid" | "held" | "hidden";
  predictionReason: Reason;
};

type LiquiceOverlayPlugin = {
  exportDiagnostics(): Promise<void>;
  logDiagnostic(options: { message: string }): Promise<void>;
  logWebError(options: { message: string }): Promise<void>;
  requestOverlayPermission(): Promise<{ granted: boolean }>;
  startCapture(): Promise<{ granted: boolean; reason?: string }>;
  stopCapture(): Promise<void>;
  setGuides(options: { geometry: NativeGuidePath | null }): Promise<void>;
  setVisionCalibration(options: {
    corners: { x: number; y: number }[];
    felt: { r: number; g: number; b: number };
    pockets: { x: number; y: number }[];
  }): Promise<void>;
  addListener(eventName: "screenFrame", listener: (event: ScreenFrame) => void): Promise<PluginListenerHandle>;
  addListener(
    eventName: "nativeVision",
    listener: (event: NativeVisionResult) => void,
  ): Promise<PluginListenerHandle>;
};

export const isAndroidNative = Capacitor.getPlatform() === "android";

export const liquiceOverlay = registerPlugin<LiquiceOverlayPlugin>("LiquiceOverlay");
