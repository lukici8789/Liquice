import { Component, type ErrorInfo, type ReactNode } from "react";
import { isAndroidNative, liquiceOverlay } from "@/lib/android/overlay";

type Props = { children: ReactNode };
type State = { error: Error | null };

export class PoolErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    window.dispatchEvent(
      new CustomEvent("liquice:react-error", {
        detail: `${error.name}: ${error.message}\n${info.componentStack ?? ""}`,
      }),
    );
  }

  render() {
    if (!this.state.error) return this.props.children;

    return (
      <main
        style={{
          minHeight: "100dvh",
          padding: "2rem",
          background: "#14120e",
          color: "#f4efe6",
          fontFamily: "system-ui, sans-serif",
        }}
      >
        <section style={{ maxWidth: 680, margin: "10vh auto" }}>
          <p style={{ color: "#d4a656", letterSpacing: ".15em" }}>LIQUICE POOL</p>
          <h1 style={{ fontSize: "1.75rem" }}>The pool interface hit an error.</h1>
          <p style={{ color: "#c5bbaa" }}>
            Your calibration remains stored on this device. Reload the app to try again.
          </p>
          <pre
            style={{
              overflowWrap: "anywhere",
              whiteSpace: "pre-wrap",
              padding: "1rem",
              background: "#241f18",
              border: "1px solid #3a3428",
              borderRadius: 12,
            }}
          >
            {this.state.error.message}
          </pre>
          <button
            type="button"
            onClick={() => window.location.reload()}
            style={{
              minHeight: 44,
              padding: "0 1rem",
              border: 0,
              borderRadius: 999,
              background: "#d4a656",
              color: "#14120e",
              fontWeight: 700,
            }}
          >
            Reload LIQUICE
          </button>
          {isAndroidNative && (
            <button
              type="button"
              onClick={() => {
                void liquiceOverlay.exportDiagnostics().catch((error: unknown) => {
                  console.error("[LIQUICE] Error-boundary diagnostics export failed.", error);
                });
              }}
              style={{
                minHeight: 44,
                marginLeft: 8,
                padding: "0 1rem",
                border: "1px solid #d4a656",
                borderRadius: 999,
                background: "transparent",
                color: "#f4efe6",
                fontWeight: 700,
              }}
            >
              Export diagnostics
            </button>
          )}
        </section>
      </main>
    );
  }
}
