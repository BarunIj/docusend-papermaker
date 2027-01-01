import { NlAiExecutionPanel } from "@/components/nl-ai-execution/nl-ai-execution-panel";

export const dynamic = "force-dynamic";

export default function Feature80Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F80</p>
        <h1 className="text-2xl font-semibold tracking-tight">Autonomous Natural-Language AI Execution</h1>
      </header>
      <NlAiExecutionPanel />
    </main>
  );
}
