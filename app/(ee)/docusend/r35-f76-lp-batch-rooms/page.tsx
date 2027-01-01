import { LpBatchRoomsPanel } from "@/components/lp-batch-rooms/lp-batch-rooms-panel";

export const dynamic = "force-dynamic";

export default function Feature76Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F76</p>
        <h1 className="text-2xl font-semibold tracking-tight">LP Quarterly Reporting & Batch Room Generator</h1>
      </header>
      <LpBatchRoomsPanel />
    </main>
  );
}
