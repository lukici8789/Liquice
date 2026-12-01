import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";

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

type LiquiceOverlayPlugin = {
  exportDiagnostics(): Promise<void>;
  logDiagnostic(options: { message: string }): Promise<void>;
  logWebError(options: { message: string }): Promise<void>;
  requestOverlayPermission(): Promise<{ granted: boolean }>;
  startCapture(): Promise<{ granted: boolean; reason?: string }>;
  stopCapture(): Promise<void>;
  setGuides(options: { geometry: NativeGuidePath | null }): Promise<void>;
  addListener(
    eventName: "screenFrame",
    listener: (event: ScreenFrame) => void,
  ): Promise<PluginListenerHandle>;
};

export const isAndroidNative = Capacitor.getPlatform() === "android";

export const liquiceOverlay = registerPlugin<LiquiceOverlayPlugin>("LiquiceOverlay");
