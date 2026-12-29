import { VdrSemanticSearchPanel } from "@/components/vdr-semantic-search/VdrSemanticSearchPanel";

export const dynamic = "force-dynamic";

export default function Feature46Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F46</p>
        <h1 className="text-2xl font-semibold tracking-tight">Semantic VDR Search & Cited Page Deep-Linker</h1>
      </header>
      <VdrSemanticSearchPanel />
    </main>
  );
}
