import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(resolve(root, path), "utf8");

const service = read("android/app/src/main/java/com/liquice/pool/CaptureOverlayService.kt");
const plugin = read("android/app/src/main/java/com/liquice/pool/LiquiceOverlayPlugin.kt");
const poolApp = read("src/components/pool/PoolApp.tsx");
const overlay = read("src/lib/android/overlay.ts");

test("native capture never encodes or publishes complete frames to the WebView", () => {
  assert.doesNotMatch(service, /Bitmap\.CompressFormat|\.compress\(|publishFrame|encodeJpeg/);
  assert.doesNotMatch(plugin, /Base64|publishFrame|screenFrame/);
  assert.doesNotMatch(overlay, /screenFrame|ScreenFrame/);
  assert.doesNotMatch(poolApp, /screenFrame|screenImage|dataUrl/);
});

test("native prediction status reaches React and native geometry reaches the guide overlay", () => {
  assert.match(service, /LiquiceOverlayPlugin\.publishNativeVision\(/);
  assert.match(plugin, /notifyListeners\("nativeVision", event\)/);
  assert.match(poolApp, /\.addListener\("nativeVision"/);
  assert.match(service, /publishNativePrediction\(/);
  assert.match(service, /guideView\?\.setGeometry\(json\)/);
  assert.match(service, /fun setGeometry\(json: String\?\)/);
});

test("capture frame and processing guards are released on error paths", () => {
  assert.match(service, /finally\s*\{\s*bitmap\?\.recycle\(\)\s*try\s*\{\s*closeImage\(image\)/);
  assert.match(service, /if \(!processingSubmitted\) processingFrame\.set\(false\)/);
  assert.match(service, /finally\s*\{[\s\S]*?processingFrame\.set\(false\)/);
  assert.match(service, /ImageReader frame could not be released/);
});

test("capture pauses and resumes with host visibility and can restart after service teardown", () => {
  assert.match(service, /fun onHostVisibilityChanged\(visible: Boolean\)/);
  assert.match(service, /setSurface\(if \(visible\) null else current\.imageReader\?\.surface\)/);
  assert.match(service, /if \(projection != null\)/);
  assert.match(service, /override fun onDestroy\(\)[\s\S]*?projection = null[\s\S]*?detach\(this\)/);
});

test("worker failures clear busy state and leave later frames on the synchronous path", () => {
  assert.match(poolApp, /worker\.onerror = \(event\) =>/);
  assert.match(poolApp, /worker\.onmessageerror = \(event\) =>/);
  assert.match(poolApp, /worker\?\.terminate\(\);[\s\S]*?worker = null;[\s\S]*?workerBusy = false/);
  assert.match(poolApp, /if \(worker\) \{[\s\S]*?postMessage\(msg/);
  assert.match(poolApp, /runSync\(msg\)/);
});
