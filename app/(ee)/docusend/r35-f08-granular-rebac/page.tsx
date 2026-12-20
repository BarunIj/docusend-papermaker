import { GranularRebacPanel } from "@/components/granular-rebac/GranularRebacPanel";

export const dynamic = "force-dynamic";

export default function Feature08Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F08</p>
        <h1 className="text-2xl font-semibold tracking-tight">Granular Rebac</h1>
      </header>
      <GranularRebacPanel />
    </main>
  );
}
