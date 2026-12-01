import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { PoolApp } from "@/components/pool/PoolApp";
import "@/styles.css";

const rootElement = document.getElementById("root");

if (!rootElement) {
  throw new Error("Android app root element is missing.");
}

createRoot(rootElement).render(
  <StrictMode>
    <PoolApp />
  </StrictMode>,
);
