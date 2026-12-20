import { PitchPublishPipelinePanel } from "@/components/pitch-publish-pipeline/pitch-publish-pipeline-panel";

export const dynamic = "force-dynamic";

export default function Feature74Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F74</p>
        <h1 className="text-2xl font-semibold tracking-tight">Automated Pitch-to-Room Publish Pipeline</h1>
      </header>
      <PitchPublishPipelinePanel />
    </main>
  );
}
