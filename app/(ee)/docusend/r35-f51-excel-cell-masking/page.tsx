import { ExcelCellMaskingPanel } from "@/components/excel-cell-masking/ExcelCellMaskingPanel";

export const dynamic = "force-dynamic";

export default function Feature51Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F51</p>
        <h1 className="text-2xl font-semibold tracking-tight">Cell-Level Excel/CSV Formula & Tab Masking Viewer</h1>
      </header>
      <ExcelCellMaskingPanel />
    </main>
  );
}
