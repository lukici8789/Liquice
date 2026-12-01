import { createFileRoute } from "@tanstack/react-router";
import { PoolApp } from "@/components/pool/PoolApp";

export const Route = createFileRoute("/")({
  component: Home,
});

function Home() {
  return <PoolApp />;
}
