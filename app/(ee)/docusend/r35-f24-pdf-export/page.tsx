import { PdfExportPanel } from "@/components/pdf-export/PdfExportPanel";

export const dynamic = "force-dynamic";

export default function Feature24Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F24</p>
        <h1 className="text-2xl font-semibold tracking-tight">R01 Deterministic PDF & Branded Report Export</h1>
      </header>
      <PdfExportPanel />
    </main>
  );
}
