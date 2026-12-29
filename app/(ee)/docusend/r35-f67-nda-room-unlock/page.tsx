import { NdaRoomUnlockPanel } from "@/components/nda-room-unlock/nda-room-unlock-panel";

export const dynamic = "force-dynamic";

export default function Feature67Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F67</p>
        <h1 className="text-2xl font-semibold tracking-tight">Automated NDA Clickwrap-to-Room Unlock</h1>
      </header>
      <NdaRoomUnlockPanel />
    </main>
  );
}
