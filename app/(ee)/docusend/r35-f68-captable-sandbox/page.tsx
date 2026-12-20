import { CapTableSandboxPanel } from "@/components/captable-sandbox/captable-sandbox-panel";

export const dynamic = "force-dynamic";

export default function Feature68Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F68</p>
        <h1 className="text-2xl font-semibold tracking-tight">Dynamic Cap-Table & Financial Model Sandbox</h1>
      </header>
      <CapTableSandboxPanel />
    </main>
  );
}
