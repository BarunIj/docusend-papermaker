import { PiiRedactionGatePanel } from "@/components/pii-redaction-gate/PiiRedactionGatePanel";

export const dynamic = "force-dynamic";

export default function Feature54Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F54</p>
        <h1 className="text-2xl font-semibold tracking-tight">Automated PII/MNPI Pre-Publish Redaction Gate</h1>
      </header>
      <PiiRedactionGatePanel />
    </main>
  );
}
