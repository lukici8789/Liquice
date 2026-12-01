import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { PoolErrorBoundary } from "@/components/pool/PoolErrorBoundary";
import { liquiceOverlay } from "@/lib/android/overlay";
import { RuntimeErrorNotice } from "./RuntimeErrorNotice";

const runtimeErrors: string[] = [];

function describeError(value: unknown): string {
  if (value instanceof Error) return value.stack ?? value.message;
  return String(value);
}

function sanitizeDiagnostic(value: string): string {
  return value
    .replace(
      /((?:authorization|api[_-]?key|token|secret|password)\s*[:=]\s*)(?:bearer\s+)?[^\s,"']+/gi,
      "$1[redacted]",
    )
    .replace(/(https?:\/\/[^\s?]+)\?[^\s]+/g, "$1?[redacted]")
    .slice(0, 1000);
}

function reportRuntimeError(message: string, error?: unknown) {
  const detail = sanitizeDiagnostic(
    error === undefined ? message : `${message}: ${describeError(error)}`,
  );
  runtimeErrors.push(detail);
  console.error(`[LIQUICE] ${detail}`);
  void liquiceOverlay.logWebError({ message: detail }).catch((nativeError: unknown) => {
    console.warn("[LIQUICE] Android runtime diagnostic could not be sent to native logs.", nativeError);
  });
  window.dispatchEvent(new CustomEvent("liquice:runtime-error", { detail }));
}

window.onerror = (message, source, line, column, error) => {
  reportRuntimeError(
    `Uncaught JavaScript error (${source ?? "unknown"}:${line ?? 0}:${column ?? 0}): ${String(message)}`,
    error,
  );
  return false;
};

window.addEventListener("unhandledrejection", (event) => {
  reportRuntimeError("Unhandled promise rejection", event.reason);
});

window.addEventListener("vite:preloadError", (event) => {
  reportRuntimeError("A required application module failed to load", event);
});

window.addEventListener("liquice:react-error", (event) => {
  if (event instanceof CustomEvent && typeof event.detail === "string") {
    reportRuntimeError("React error boundary caught a rendering error", event.detail);
  }
});

function showBootstrapError(error: unknown) {
  reportRuntimeError("Application initialization failed", error);
  const root = document.getElementById("root") ?? document.body;
  root.replaceChildren();
  const fallback = document.createElement("main");
  fallback.setAttribute("role", "alert");
  fallback.style.cssText =
    "min-height:100dvh;padding:2rem;background:#14120e;color:#f4efe6;font:16px/1.5 system-ui,sans-serif";
  const heading = document.createElement("h1");
  heading.textContent = "LIQUICE POOL could not start";
  const details = document.createElement("pre");
  details.style.cssText =
    "padding:1rem;background:#241f18;border:1px solid #3a3428;border-radius:12px;white-space:pre-wrap;overflow-wrap:anywhere";
  details.textContent = sanitizeDiagnostic(describeError(error));
  const retry = document.createElement("button");
  retry.textContent = "Reload LIQUICE";
  retry.style.cssText =
    "min-height:44px;padding:0 1rem;border:0;border-radius:999px;background:#d4a656;color:#14120e;font-weight:700";
  retry.addEventListener("click", () => window.location.reload());
  fallback.append(heading, details, retry);
  root.append(fallback);
}

const rootElement = document.getElementById("root");

if (!rootElement) {
  showBootstrapError(new Error("Android application root element is missing."));
} else if (rootElement.dataset.liquiceMounted === "true") {
  reportRuntimeError("Android application attempted to mount React more than once.");
} else {
  rootElement.dataset.liquiceMounted = "true";
  const root = createRoot(rootElement);
  void Promise.all([import("@/components/pool/PoolApp"), import("@/styles.css")])
    .then(([{ PoolApp }]) => {
      root.render(
        <StrictMode>
          <PoolErrorBoundary>
            <PoolApp />
          </PoolErrorBoundary>
          <RuntimeErrorNotice initialMessage={runtimeErrors.at(-1) ?? ""} />
        </StrictMode>,
      );
    })
    .catch(showBootstrapError);
}
