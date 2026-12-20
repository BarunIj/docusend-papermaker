import { PluginRuntimePanel } from "@/components/plugin-runtime/PluginRuntimePanel";

export const dynamic = "force-dynamic";

export default function Feature32Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F32</p>
        <h1 className="text-2xl font-semibold tracking-tight">Sandboxed Plugin & Marketplace Hook Runtime</h1>
      </header>
      <PluginRuntimePanel />
    </main>
  );
}
