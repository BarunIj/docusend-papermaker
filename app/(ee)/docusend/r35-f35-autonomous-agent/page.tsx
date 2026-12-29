import { AutonomousAgentPanel } from "@/components/autonomous-agent/AutonomousAgentPanel";

export const dynamic = "force-dynamic";

export default function Feature35Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F35</p>
        <h1 className="text-2xl font-semibold tracking-tight">Self-Optimizing Autonomous Domain Agent v2</h1>
      </header>
      <AutonomousAgentPanel />
    </main>
  );
}
