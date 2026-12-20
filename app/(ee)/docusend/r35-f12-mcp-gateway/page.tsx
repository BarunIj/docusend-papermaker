import { McpGatewayPanel } from "@/components/mcp-gateway/McpGatewayPanel";

export const dynamic = "force-dynamic";

export default function Feature12Page() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">R35-F12</p>
        <h1 className="text-2xl font-semibold tracking-tight">Typed MCP Server & Tool-Schema Contract</h1>
      </header>
      <McpGatewayPanel />
    </main>
  );
}
