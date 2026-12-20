import { CloudDeltaMirrorPanel } from "@/components/cloud-delta-mirror/cloud-delta-mirror-panel";

export const dynamic = "force-dynamic";

export default function Feature75Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F75</p>
        <h1 className="text-2xl font-semibold tracking-tight">Bulk S3/Google-Drive/SharePoint Delta Mirror</h1>
      </header>
      <CloudDeltaMirrorPanel />
    </main>
  );
}
