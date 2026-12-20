import { DualCustodyReleasePanel } from "@/components/dual-custody-release/DualCustodyReleasePanel";

export const dynamic = "force-dynamic";

export default function Feature59Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F59</p>
        <h1 className="text-2xl font-semibold tracking-tight">Dual-Custody "Two-Key" Release Approval</h1>
      </header>
      <DualCustodyReleasePanel />
    </main>
  );
}
