import { VdrMcpProtocolPanel } from "@/components/vdr-mcp-protocol/vdr-mcp-protocol-panel";

export const dynamic = "force-dynamic";

export default function Feature71Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F71</p>
        <h1 className="text-2xl font-semibold tracking-tight">VDR MCP Server & Autonomous Diligence Protocol</h1>
      </header>
      <VdrMcpProtocolPanel />
    </main>
  );
}
