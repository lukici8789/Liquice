import { useEffect, useState } from "react";

export function RuntimeErrorNotice({ initialMessage }: { initialMessage: string }) {
  const [message, setMessage] = useState(initialMessage);

  useEffect(() => {
    const onRuntimeError = (event: Event) => {
      if (event instanceof CustomEvent && typeof event.detail === "string") {
        setMessage(event.detail);
      }
    };
    window.addEventListener("liquice:runtime-error", onRuntimeError);
    return () => window.removeEventListener("liquice:runtime-error", onRuntimeError);
  }, []);

  if (!message) return null;
  return (
    <aside
      role="alert"
      style={{
        position: "fixed",
        zIndex: 1000,
        inset: "auto 12px 12px",
        maxHeight: "35vh",
        overflow: "auto",
        padding: "12px",
        border: "1px solid #d4a656",
        borderRadius: 12,
        background: "#241f18",
        color: "#f4efe6",
        font: "12px/1.5 system-ui, sans-serif",
      }}
    >
      <strong>LIQUICE encountered a runtime error.</strong>
      <pre style={{ margin: "8px 0 0", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
        {message}
      </pre>
    </aside>
  );
}
