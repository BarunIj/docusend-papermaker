import { SmartFolderIndexerPanel } from "@/components/smart-folder-indexer/SmartFolderIndexerPanel";

export const dynamic = "force-dynamic";

export default function Feature48Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F48</p>
        <h1 className="text-2xl font-semibold tracking-tight">Smart Folder Auto-Classification & Numbered Indexer</h1>
      </header>
      <SmartFolderIndexerPanel />
    </main>
  );
}
