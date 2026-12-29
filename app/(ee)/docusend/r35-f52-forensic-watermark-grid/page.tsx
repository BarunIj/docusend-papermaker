import { ForensicWatermarkGridPanel } from "@/components/forensic-watermark-grid/ForensicWatermarkGridPanel";

export const dynamic = "force-dynamic";

export default function Feature52Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F52</p>
        <h1 className="text-2xl font-semibold tracking-tight">Dynamic Anti-Camera Forensic Watermark Grid</h1>
      </header>
      <ForensicWatermarkGridPanel />
    </main>
  );
}
