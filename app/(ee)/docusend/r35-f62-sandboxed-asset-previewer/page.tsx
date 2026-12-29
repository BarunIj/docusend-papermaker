import { SandboxedAssetPreviewerPanel } from "@/components/sandboxed-asset-previewer/SandboxedAssetPreviewerPanel";

export const dynamic = "force-dynamic";

export default function Feature62Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F62</p>
        <h1 className="text-2xl font-semibold tracking-tight">Interactive CAD/3D/Code-Repo Sandboxed Previewer</h1>
      </header>
      <SandboxedAssetPreviewerPanel />
    </main>
  );
}
