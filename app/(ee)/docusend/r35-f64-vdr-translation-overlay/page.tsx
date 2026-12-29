import { VdrTranslationOverlayPanel } from "@/components/vdr-translation-overlay/VdrTranslationOverlayPanel";

export const dynamic = "force-dynamic";

export default function Feature64Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F64</p>
        <h1 className="text-2xl font-semibold tracking-tight">Multi-Language Instant VDR Overlay & Glossary Lock</h1>
      </header>
      <VdrTranslationOverlayPanel />
    </main>
  );
}
