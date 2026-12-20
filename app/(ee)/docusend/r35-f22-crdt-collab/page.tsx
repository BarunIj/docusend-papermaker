import { CrdtCollabPanel } from "@/components/crdt-collab/CrdtCollabPanel";

export const dynamic = "force-dynamic";

export default function Feature22Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F22</p>
        <h1 className="text-2xl font-semibold tracking-tight">R11 CRDT Multiplayer Co-Editing & Presence</h1>
      </header>
      <CrdtCollabPanel />
    </main>
  );
}
