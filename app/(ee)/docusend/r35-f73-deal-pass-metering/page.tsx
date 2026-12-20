import { DealPassMeteringPanel } from "@/components/deal-pass-metering/deal-pass-metering-panel";

export const dynamic = "force-dynamic";

export default function Feature73Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F73</p>
        <h1 className="text-2xl font-semibold tracking-tight">Per-Deal "90-Day Pass" & Usage Metering Hook</h1>
      </header>
      <DealPassMeteringPanel />
    </main>
  );
}
