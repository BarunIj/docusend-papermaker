import { PortfolioBenchmarkPanel } from "@/components/portfolio-benchmark/portfolio-benchmark-panel";

export const dynamic = "force-dynamic";

export default function Feature78Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F78</p>
        <h1 className="text-2xl font-semibold tracking-tight">Cross-Room Portfolio Benchmark & Telemetry</h1>
      </header>
      <PortfolioBenchmarkPanel />
    </main>
  );
}
