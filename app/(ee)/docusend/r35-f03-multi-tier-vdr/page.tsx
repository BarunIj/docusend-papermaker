import { MultiTierVdrPanel } from "@/components/multi-tier-vdr/MultiTierVdrPanel";

export const dynamic = "force-dynamic";

export default function Feature03Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F03</p>
        <h1 className="text-2xl font-semibold tracking-tight">Multi-Tier Virtual Data Rooms (VDR)</h1>
      </header>
      <MultiTierVdrPanel />
    </main>
  );
}
