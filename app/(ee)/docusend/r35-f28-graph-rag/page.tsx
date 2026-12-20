import { GraphRagPanel } from "@/components/graph-rag/GraphRagPanel";

export const dynamic = "force-dynamic";

export default function Feature28Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F28</p>
        <h1 className="text-2xl font-semibold tracking-tight">R42 LightRAG Multi-Hop Context Enrichment</h1>
      </header>
      <GraphRagPanel />
    </main>
  );
}
