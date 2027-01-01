import { AiModelLicensingPanel } from "@/components/ai-model-licensing/ai-model-licensing-panel";

export const dynamic = "force-dynamic";

export default function Feature79Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F79</p>
        <h1 className="text-2xl font-semibold tracking-tight">Open-Weight AI Model Research & Licensing Audit</h1>
      </header>
      <AiModelLicensingPanel />
    </main>
  );
}
