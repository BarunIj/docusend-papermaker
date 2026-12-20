import { PerfBenchmarksPanel } from "@/components/perf-benchmarks/PerfBenchmarksPanel";

export const dynamic = "force-dynamic";

export default function Feature21Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F21</p>
        <h1 className="text-2xl font-semibold tracking-tight">Edge Caching, Streaming & Latency Optimization</h1>
      </header>
      <PerfBenchmarksPanel />
    </main>
  );
}
