import { PitchNarrationDeckPanel } from "@/components/pitch-narration-deck/PitchNarrationDeckPanel";

export const dynamic = "force-dynamic";

export default function Feature61Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F61</p>
        <h1 className="text-2xl font-semibold tracking-tight">Video/Audio Pitch Narration & Chapter-Synced Deck</h1>
      </header>
      <PitchNarrationDeckPanel />
    </main>
  );
}
