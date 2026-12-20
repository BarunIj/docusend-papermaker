import { HashChainedAuditPanel } from "@/components/hash-chained-audit/HashChainedAuditPanel";

export const dynamic = "force-dynamic";

export default function Feature58Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F58</p>
        <h1 className="text-2xl font-semibold tracking-tight">Immutable Hash-Chained Audit Trail & Court Export</h1>
      </header>
      <HashChainedAuditPanel />
    </main>
  );
}
