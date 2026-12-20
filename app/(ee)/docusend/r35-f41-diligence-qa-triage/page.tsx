import { DiligenceQaTriagePanel } from "@/components/diligence-qa-triage/DiligenceQaTriagePanel";

export const dynamic = "force-dynamic";

export default function Feature41Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F41</p>
        <h1 className="text-2xl font-semibold tracking-tight">AI Diligence Q&A Auto-Triage & Citation Router</h1>
      </header>
      <DiligenceQaTriagePanel />
    </main>
  );
}
