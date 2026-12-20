import { WebWorkspacePanel } from "@/components/web-workspace/WebWorkspacePanel";

export const dynamic = "force-dynamic";

export default function Feature38Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F38</p>
        <h1 className="text-2xl font-semibold tracking-tight">Standalone Web Application Bootstrap & Workspace Session</h1>
      </header>
      <WebWorkspacePanel />
    </main>
  );
}
