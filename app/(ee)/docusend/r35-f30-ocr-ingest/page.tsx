import { OcrIngestPanel } from "@/components/ocr-ingest/OcrIngestPanel";

export const dynamic = "force-dynamic";

export default function Feature30Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F30</p>
        <h1 className="text-2xl font-semibold tracking-tight">R34 Neural OCR & R43 Attachment Ingestion</h1>
      </header>
      <OcrIngestPanel />
    </main>
  );
}
