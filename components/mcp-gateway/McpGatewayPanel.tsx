"use client";

import React, { useCallback, useEffect, useState } from "react";

interface McpToolSchemaView {
  name: string;
  version: string;
  description: string;
  requiresHumanApproval: boolean;
  requiredScopes: string[];
}

interface McpInvocationView {
  id: string;
  teamId: string;
  idempotencyKey: string;
  toolName: string;
  approvalStatus: "PENDING_APPROVAL" | "APPROVED" | "REJECTED" | "EXECUTED";
  status: string;
  version: number;
  auditChecksum: string;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
  payloadJson?: {
    args?: Record<string, unknown>;
    reason?: string;
    reviewerNote?: string;
  };
}

export interface McpGatewayPanelProps {
  teamId: string;
}

const API_BASE = "/api/v2/docusend_papermaker/mcp-gateway";

const DEFAULT_ARGS_BY_TOOL: Record<string, string> = {
  "document.read": JSON.stringify(
    { documentId: "doc_001", includeMetadata: true },
    null,
    2,
  ),
  "document.export": JSON.stringify(
    { documentId: "doc_001", format: "pdf", watermark: true },
    null,
    2,
  ),
  "dataroom.grant_access": JSON.stringify(
    {
      dataroomId: "dr_001",
      recipientEmail: "reviewer@example.com",
      permission: "VIEW",
      expiresInHours: 24,
    },
    null,
    2,
  ),
  "envelope.send": JSON.stringify(
    {
      envelopeId: "env_001",
      recipientEmails: ["signer@example.com"],
      message: "Please review and sign.",
    },
    null,
    2,
  ),
  "audit.query": JSON.stringify(
    {
      fromIso: "2026-01-01T00:00:00.000Z",
      toIso: "2026-12-31T23:59:59.000Z",
      limit: 50,
    },
    null,
    2,
  ),
};

export function McpGatewayPanel({ teamId }: McpGatewayPanelProps) {
  const [toolSchemas, setToolSchemas] = useState<McpToolSchemaView[]>([]);
  const [invocations, setInvocations] = useState<McpInvocationView[]>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const [selectedTool, setSelectedTool] = useState("document.read");
  const [argsJson, setArgsJson] = useState(
    DEFAULT_ARGS_BY_TOOL["document.read"],
  );
  const [capabilityToken, setCapabilityToken] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [reason, setReason] = useState("");

  const loadGatewayState = useCallback(async () => {
    if (!teamId) return;
    setLoading(true);
    setErrorMessage(null);
    try {
      const response = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "GET",
          headers: { Accept: "application/json" },
          cache: "no-store",
        },
      );
      const data = await response.json();
      if (!response.ok) {
        setErrorMessage(data?.error?.message ?? "Failed to load MCP gateway.");
        return;
      }
      setToolSchemas(Array.isArray(data.toolSchemas) ? data.toolSchemas : []);
      setInvocations(Array.isArray(data.invocations) ? data.invocations : []);
    } catch (err) {
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Network error loading MCP gateway.",
      );
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    void loadGatewayState();
  }, [loadGatewayState]);

  const handleToolChange = (nextTool: string) => {
    setSelectedTool(nextTool);
    if (DEFAULT_ARGS_BY_TOOL[nextTool]) {
      setArgsJson(DEFAULT_ARGS_BY_TOOL[nextTool]);
    }
  };

  const handleCreateInvocation = async (event: React.FormEvent) => {
    event.preventDefault();
    setErrorMessage(null);
    setStatusMessage(null);

    let parsedArgs: Record<string, unknown>;
    try {
      parsedArgs = JSON.parse(argsJson) as Record<string, unknown>;
    } catch {
      setErrorMessage("Tool arguments must be valid JSON.");
      return;
    }

    const effectiveKey =
      idempotencyKey.trim() ||
      `mcp-ui-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    setSubmitting(true);
    try {
      const response = await fetch(API_BASE, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          teamId,
          idempotencyKey: effectiveKey,
          toolName: selectedTool,
          args: parsedArgs,
          capabilityToken: capabilityToken.trim(),
          ...(reason.trim() ? { reason: reason.trim() } : {}),
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        setErrorMessage(data?.error?.message ?? "Failed to submit invocation.");
        return;
      }
      setStatusMessage(
        data.idempotentReplay
          ? `Replayed existing invocation ${data.invocation?.id ?? ""}.`
          : `Queued invocation ${data.invocation?.id ?? ""} for approval.`,
      );
      setIdempotencyKey("");
      await loadGatewayState();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to submit MCP invocation.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleTransition = async (
    invocation: McpInvocationView,
    action: "APPROVE" | "REJECT" | "EXECUTE",
  ) => {
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const response = await fetch(API_BASE, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          teamId,
          id: invocation.id,
          expectedVersion: invocation.version,
          action,
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        setErrorMessage(
          data?.error?.message ??
            `Failed to ${action.toLowerCase()} invocation.`,
        );
        return;
      }
      setStatusMessage(
        `Invocation ${invocation.id} transitioned to ${data.invocation?.approvalStatus ?? action}.`,
      );
      await loadGatewayState();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to transition invocation.",
      );
    }
  };

  const handleDelete = async (invocation: McpInvocationView) => {
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const response = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(invocation.id)}&expectedVersion=${invocation.version}`,
        {
          method: "DELETE",
          headers: { Accept: "application/json" },
        },
      );
      const data = await response.json();
      if (!response.ok) {
        setErrorMessage(data?.error?.message ?? "Failed to delete invocation.");
        return;
      }
      setStatusMessage(`Deleted invocation ${invocation.id}.`);
      await loadGatewayState();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to delete invocation.",
      );
    }
  };

  return (
    <section className="space-y-6 rounded-lg border border-neutral-200 bg-white p-6 shadow-sm">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-neutral-900">
            Typed MCP Server &amp; Tool-Schema Gateway
          </h2>
          <p className="text-sm text-neutral-600">
            Team <span className="font-mono">{teamId}</span> &middot; Strict
            tool-schema validation, R22 capability tokens, and human-in-the-loop
            approvals.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadGatewayState()}
          disabled={loading}
          className="rounded-md border border-neutral-300 px-3 py-1.5 text-sm font-medium text-neutral-700 hover:bg-neutral-50 disabled:opacity-50"
        >
          {loading ? "Refreshing..." : "Refresh"}
        </button>
      </div>

      {errorMessage ? (
        <div
          role="alert"
          className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
        >
          {errorMessage}
        </div>
      ) : null}

      {statusMessage ? (
        <div className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
          {statusMessage}
        </div>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-2">
        <form
          onSubmit={handleCreateInvocation}
          className="space-y-3 rounded-md border border-neutral-200 p-4"
        >
          <h3 className="text-sm font-semibold text-neutral-900">
            Submit Typed Tool Invocation
          </h3>

          <label className="block space-y-1">
            <span className="text-xs font-medium text-neutral-700">Tool</span>
            <select
              value={selectedTool}
              onChange={(e) => handleToolChange(e.target.value)}
              className="w-full rounded-md border border-neutral-300 px-2.5 py-1.5 text-sm"
            >
              {(toolSchemas.length > 0
                ? toolSchemas.map((schema) => schema.name)
                : Object.keys(DEFAULT_ARGS_BY_TOOL)
              ).map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1">
            <span className="text-xs font-medium text-neutral-700">
              R22 Capability Token (HMAC-SHA256)
            </span>
            <input
              type="password"
              value={capabilityToken}
              onChange={(e) => setCapabilityToken(e.target.value)}
              placeholder="<base64url-payload>.<hmac-sha256-hex>"
              required
              className="w-full rounded-md border border-neutral-300 px-2.5 py-1.5 font-mono text-xs"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-xs font-medium text-neutral-700">
              Idempotency Key (optional)
            </span>
            <input
              type="text"
              value={idempotencyKey}
              onChange={(e) => setIdempotencyKey(e.target.value)}
              placeholder="Auto-generated if left blank"
              className="w-full rounded-md border border-neutral-300 px-2.5 py-1.5 font-mono text-xs"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-xs font-medium text-neutral-700">
              Tool Arguments (JSON)
            </span>
            <textarea
              value={argsJson}
              onChange={(e) => setArgsJson(e.target.value)}
              rows={5}
              className="w-full rounded-md border border-neutral-300 px-2.5 py-1.5 font-mono text-xs"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-xs font-medium text-neutral-700">
              Reason (optional)
            </span>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Business justification for human reviewer"
              className="w-full rounded-md border border-neutral-300 px-2.5 py-1.5 text-sm"
            />
          </label>

          <button
            type="submit"
            disabled={submitting}
            className="rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-50"
          >
            {submitting ? "Submitting..." : "Queue for Approval"}
          </button>
        </form>

        <div className="space-y-3 rounded-md border border-neutral-200 p-4">
          <h3 className="text-sm font-semibold text-neutral-900">
            Registered Tool Contracts ({toolSchemas.length})
          </h3>
          <ul className="space-y-2 text-xs">
            {toolSchemas.map((schema) => (
              <li
                key={schema.name}
                className="rounded border border-neutral-100 bg-neutral-50 p-2.5"
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono font-semibold text-neutral-900">
                    {schema.name}
                  </span>
                  <span className="text-neutral-500">v{schema.version}</span>
                </div>
                <p className="mt-1 text-neutral-600">{schema.description}</p>
                <p className="mt-1 font-mono text-[11px] text-neutral-500">
                  Scopes: {schema.requiredScopes.join(", ")}
                </p>
              </li>
            ))}
          </ul>
        </div>
      </div>

      <div className="space-y-3">
        <h3 className="text-sm font-semibold text-neutral-900">
          Tool Invocations ({invocations.length})
        </h3>
        {invocations.length === 0 ? (
          <p className="text-sm text-neutral-500">
            No MCP tool invocations recorded for this team yet.
          </p>
        ) : (
          <div className="space-y-2">
            {invocations.map((inv) => (
              <div
                key={inv.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-neutral-200 p-3 text-sm"
              >
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-semibold text-neutral-900">
                      {inv.toolName}
                    </span>
                    <span className="rounded bg-neutral-100 px-2 py-0.5 font-mono text-xs text-neutral-800">
                      {inv.approvalStatus}
                    </span>
                    <span className="text-xs text-neutral-500">
                      v{inv.version}
                    </span>
                  </div>
                  <p className="font-mono text-xs text-neutral-500">
                    ID: {inv.id} &middot; Key: {inv.idempotencyKey}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {inv.approvalStatus === "PENDING_APPROVAL" ? (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleTransition(inv, "APPROVE")}
                        className="rounded bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-700"
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleTransition(inv, "REJECT")}
                        className="rounded bg-amber-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-amber-700"
                      >
                        Reject
                      </button>
                    </>
                  ) : null}

                  {inv.approvalStatus === "APPROVED" ? (
                    <button
                      type="button"
                      onClick={() => void handleTransition(inv, "EXECUTE")}
                      className="rounded bg-blue-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-blue-700"
                    >
                      Execute
                    </button>
                  ) : null}

                  <button
                    type="button"
                    onClick={() => void handleDelete(inv)}
                    className="rounded border border-red-300 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50"
                  >
                    Delete
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

export default McpGatewayPanel;
