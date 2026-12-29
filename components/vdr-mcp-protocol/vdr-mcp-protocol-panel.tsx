"use client";

import React, { useCallback, useEffect, useState } from "react";

interface McpSessionItem {
  id: string;
  dataroomId: string;
  agentName: string;
  oauthScope: string;
  rebacSubject: string;
  status: string;
  allowedToolsJson: string[];
  version: number;
}

export function VdrMcpProtocolPanel({ teamId }: { teamId: string }) {
  const [sessions, setSessions] = useState<McpSessionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [degraded, setDegraded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dataroomId, setDataroomId] = useState("");
  const [agentName, setAgentName] = useState("");
  const [oauthScope, setOauthScope] = useState("vdr:read_cited");
  const [rebacSubject, setRebacSubject] = useState("bidder:agent-1");
  const [submitting, setSubmitting] = useState(false);

  const loadSessions = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/v2/docusend_papermaker/vdr-mcp-protocol?teamId=${encodeURIComponent(teamId)}`,
        { cache: "no-store" },
      );
      if (res.status === 503) {
        setDegraded(true);
        setError("VDR MCP service is temporarily degraded.");
        return;
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Request failed (${res.status})`);
      }
      const data = await res.json();
      setSessions(Array.isArray(data.sessions) ? data.sessions : []);
      setDegraded(Boolean(data.degraded));
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load MCP sessions.",
      );
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/v2/docusend_papermaker/vdr-mcp-protocol?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            dataroomId,
            agentName,
            oauthScope,
            rebacSubject,
            allowedTools: ["list_documents", "read_cited_excerpt"],
            strictPromptSandbox: true,
          }),
        },
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Create failed (${res.status})`);
      }
      setDataroomId("");
      setAgentName("");
      await loadSessions();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to create MCP session.",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleRevoke = async (item: McpSessionItem) => {
    setError(null);
    try {
      const res = await fetch(
        `/api/v2/docusend_papermaker/vdr-mcp-protocol?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            id: item.id,
            expectedVersion: item.version,
            action: "REVOKE_SESSION",
          }),
        },
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Revoke failed (${res.status})`);
      }
      await loadSessions();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to revoke MCP session.",
      );
    }
  };

  return (
    <section
      aria-label="R35-F71 VDR MCP Server & Autonomous Diligence Protocol"
      className="rounded-lg border p-4 space-y-4"
    >
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold">
            R35-F71 · VDR MCP Server &amp; Autonomous Diligence Protocol
          </h2>
          <p className="text-sm text-gray-500">
            Scoped OAuth + ReBAC MCP agent grants with untrusted-document
            prompt-injection sandboxing.
          </p>
        </div>
        {degraded && (
          <span
            role="status"
            className="rounded bg-amber-100 px-2 py-1 text-xs font-medium text-amber-800"
          >
            Degraded Mode
          </span>
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-700"
        >
          {error}
        </div>
      )}

      <form
        onSubmit={handleCreate}
        className="grid grid-cols-1 gap-2 sm:grid-cols-2"
      >
        <input
          aria-label="Dataroom ID"
          placeholder="Dataroom ID"
          value={dataroomId}
          onChange={(e) => setDataroomId(e.target.value)}
          required
          className="rounded border px-3 py-2 text-sm"
        />
        <input
          aria-label="Agent Name"
          placeholder="Agent name (e.g. DiligenceCopilot)"
          value={agentName}
          onChange={(e) => setAgentName(e.target.value)}
          required
          className="rounded border px-3 py-2 text-sm"
        />
        <input
          aria-label="OAuth Scope"
          placeholder="OAuth scope (least privilege)"
          value={oauthScope}
          onChange={(e) => setOauthScope(e.target.value)}
          required
          className="rounded border px-3 py-2 text-sm"
        />
        <input
          aria-label="ReBAC Subject"
          placeholder="ReBAC subject"
          value={rebacSubject}
          onChange={(e) => setRebacSubject(e.target.value)}
          required
          className="rounded border px-3 py-2 text-sm"
        />
        <button
          type="submit"
          disabled={submitting}
          className="rounded bg-black px-4 py-2 text-sm font-medium text-white disabled:opacity-50 sm:col-span-2"
        >
          {submitting
            ? "Granting MCP Session..."
            : "Grant Sandboxed MCP Session"}
        </button>
      </form>

      {loading ? (
        <p className="text-sm text-gray-500">Loading MCP agent sessions...</p>
      ) : sessions.length === 0 ? (
        <p className="text-sm text-gray-500">No MCP sessions granted yet.</p>
      ) : (
        <ul className="divide-y rounded border">
          {sessions.map((s) => (
            <li
              key={s.id}
              className="flex items-center justify-between p-3 text-sm"
            >
              <div>
                <p className="font-medium">{s.agentName}</p>
                <p className="text-xs text-gray-500">
                  Scope: {s.oauthScope} · ReBAC: {s.rebacSubject} · Status:{" "}
                  {s.status} · v{s.version}
                </p>
              </div>
              {s.status === "ACTIVE" && (
                <button
                  type="button"
                  onClick={() => handleRevoke(s)}
                  className="rounded border border-red-400 px-2 py-1 text-xs font-medium text-red-700"
                >
                  Revoke
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
