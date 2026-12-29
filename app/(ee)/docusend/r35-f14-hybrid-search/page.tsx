import { HybridSearchPanel } from "@/components/hybrid-search/HybridSearchPanel";

export const dynamic = "force-dynamic";

export default function Feature14Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F14</p>
        <h1 className="text-2xl font-semibold tracking-tight">R24 Hybrid Lexical-Vector Search Adapter</h1>
      </header>
      <HybridSearchPanel />
    </main>
  );
}
