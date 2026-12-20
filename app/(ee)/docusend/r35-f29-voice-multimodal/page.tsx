import { VoiceMultimodalPanel } from "@/components/voice-multimodal/VoiceMultimodalPanel";

export const dynamic = "force-dynamic";

export default function Feature29Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F29</p>
        <h1 className="text-2xl font-semibold tracking-tight">R02 Multilingual TTS & R10 Voice Command Mode</h1>
      </header>
      <VoiceMultimodalPanel />
    </main>
  );
}
