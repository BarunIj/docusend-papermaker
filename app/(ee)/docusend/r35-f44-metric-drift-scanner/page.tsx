import { MetricDriftScannerPanel } from "@/components/metric-drift-scanner/MetricDriftScannerPanel";

export const dynamic = "force-dynamic";

export default function Feature44Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F44</p>
        <h1 className="text-2xl font-semibold tracking-tight">Cross-Document Contradiction & Metric Drift Scanner</h1>
      </header>
      <MetricDriftScannerPanel />
    </main>
  );
}
