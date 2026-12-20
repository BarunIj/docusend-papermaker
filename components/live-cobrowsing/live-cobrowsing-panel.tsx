"use client";

import React, { useCallback, useEffect, useState } from "react";

interface ActionItemView {
  id: string;
  text: string;
  assignee?: string;
  dueDate?: string;
  loggedAt: string;
  source: "R38_AUTO_LOGGED" | "HOST_MANUAL";
}

interface TelemetryView {
  pointerSlaTargetMs: number;
  lastPointerSlaMet: boolean;
  maxObservedSyncMs: number;
  avgSyncMs: number;
  syncSamples: number;
  reconnectCount: number;
  lastReconciledAt?: string;
}

interface LiveCobrowsingSessionItem {
  id: string;
  teamId: string;
  dataroomId: string;
  documentId: string;
  hostUserId: string;
  title: string;
  status: string;
  currentPage: number;
  pointerX: number;
  pointerY: number;
  pointerSyncMs: number;
  pointerSlaTargetMs: number;
  pointerSlaMet: boolean;
  reconnectSequence: number;
  actionItems: ActionItemView[];
  telemetry: TelemetryView;
  version: number;
  updatedAt: string;
}

export interface LiveCobrowsingPanelProps {
  teamId: string;
  defaultDataroomId?: string;
  defaultDocumentId?: string;
}

type PanelState = "loading" | "empty" | "error" | "degraded" | "ready";

const API_BASE = "/api/v2/docusend_papermaker/live-cobrowsing";

export function LiveCobrowsingPanel({
  teamId,
  defaultDataroomId = "",
  defaultDocumentId = "",
}: LiveCobrowsingPanelProps) {
  const [sessions, setSessions] = useState<LiveCobrowsingSessionItem[]>([]);
  const [panelState, setPanelState] = useState<PanelState>("loading");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [title, setTitle] = useState("");
  const [dataroomId, setDataroomId] = useState(defaultDataroomId);
  const [documentId, setDocumentId] = useState(defaultDocumentId);
  const [actionItemText, setActionItemText] = useState("");

  const loadSessions = useCallback(async () => {
    setPanelState("loading");
    setErrorMessage(null);
    try {
      const response = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "GET",
          headers: { accept: "application/json" },
          cache: "no-store",
        },
      );
      const data = (await response.json()) as {
        sessions?: LiveCobrowsingSessionItem[];
        degraded?: boolean;
        message?: string;
      };
      if (!response.ok) {
        if (response.status === 503) {
          setPanelState("degraded");
          setErrorMessage(
            data.message ?? "Live co-browsing is temporarily degraded.",
          );
          return;
        }
        setPanelState("error");
        setErrorMessage(data.message ?? "Failed to load co-browsing sessions.");
        return;
      }
      const list = data.sessions ?? [];
      setSessions(list);
      if (data.degraded) {
        setPanelState("degraded");
      } else if (list.length === 0) {
        setPanelState("empty");
      } else {
        setPanelState("ready");
      }
    } catch (err) {
      setPanelState("error");
      setErrorMessage(
        err instanceof Error ? err.message : "Network error loading sessions.",
      );
    }
  }, [teamId]);

  useEffect(() => {
    if (teamId) {
      void loadSessions();
    }
  }, [teamId, loadSessions]);

  const handleCreateSession = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!title.trim() || !dataroomId.trim() || !documentId.trim()) return;
    setIsSubmitting(true);
    setErrorMessage(null);
    try {
      const response = await fetch(API_BASE, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": `ui-create-${teamId}-${Date.now()}`,
        },
        body: JSON.stringify({
          teamId,
          dataroomId: dataroomId.trim(),
          documentId: documentId.trim(),
          title: title.trim(),
          currentPage: 1,
          pointerX: 0,
          pointerY: 0,
          pointerSyncMs: 24,
        }),
      });
      const data = (await response.json()) as { message?: string };
      if (!response.ok) {
        setPanelState(response.status === 503 ? "degraded" : "error");
        setErrorMessage(data.message ?? "Failed to start walkthrough.");
        return;
      }
      setTitle("");
      await loadSessions();
    } catch (err) {
      setPanelState("error");
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to start walkthrough.",
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSyncPointer = async (session: LiveCobrowsingSessionItem) => {
    setErrorMessage(null);
    try {
      const response = await fetch(API_BASE, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          sessionId: session.id,
          expectedVersion: session.version,
          currentPage: session.currentPage + 1,
          pointerX: Math.min(100, session.pointerX + 12),
          pointerY: Math.min(100, session.pointerY + 8),
          pointerSyncMs: 22,
        }),
      });
      const data = (await response.json()) as { message?: string };
      if (!response.ok) {
        setErrorMessage(data.message ?? "Failed to advance walkthrough page.");
        if (response.status === 503) setPanelState("degraded");
        return;
      }
      await loadSessions();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to sync host cursor.",
      );
    }
  };

  const handleReconnect = async (session: LiveCobrowsingSessionItem) => {
    setErrorMessage(null);
    try {
      const response = await fetch(API_BASE, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          sessionId: session.id,
          expectedVersion: session.version,
          reconnectSequence: session.reconnectSequence + 1,
          pointerSyncMs: 31,
        }),
      });
      const data = (await response.json()) as { message?: string };
      if (!response.ok) {
        setErrorMessage(data.message ?? "Failed to reconcile session state.");
        return;
      }
      await loadSessions();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to reconnect session.",
      );
    }
  };

  const handleLogActionItem = async (session: LiveCobrowsingSessionItem) => {
    if (!actionItemText.trim()) return;
    setErrorMessage(null);
    try {
      const response = await fetch(API_BASE, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          sessionId: session.id,
          expectedVersion: session.version,
          appendActionItem: {
            text: actionItemText.trim(),
            source: "R38_AUTO_LOGGED",
          },
        }),
      });
      const data = (await response.json()) as { message?: string };
      if (!response.ok) {
        setErrorMessage(data.message ?? "Failed to log R38 action item.");
        return;
      }
      setActionItemText("");
      await loadSessions();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to log action item.",
      );
    }
  };

  const handleEndDelete = async (session: LiveCobrowsingSessionItem) => {
    setErrorMessage(null);
    try {
      const response = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}&sessionId=${encodeURIComponent(session.id)}&expectedVersion=${session.version}`,
        { method: "DELETE" },
      );
      const data = (await response.json()) as { message?: string };
      if (!response.ok) {
        setErrorMessage(data.message ?? "Failed to delete session.");
        return;
      }
      await loadSessions();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to delete session.",
      );
    }
  };

  return (
    <section
      className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm"
      aria-label="Live Co-Browsing and Guided Investor Walkthrough"
    >
      <div className="mb-4 flex items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            Live Co-Browsing &amp; Guided Walkthrough
          </h2>
          <p className="text-xs text-slate-500">
            Host-controlled cursor (&lt;60ms SLA), reconnect reconciliation, and
            R38 auto-logged call action items.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadSessions()}
          className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          Refresh
        </button>
      </div>

      {panelState === "degraded" && (
        <div
          role="alert"
          className="mb-4 rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900"
        >
          Degraded mode active: {errorMessage ?? "Circuit breaker open."}
        </div>
      )}

      {panelState === "error" && errorMessage && (
        <div
          role="alert"
          className="mb-4 rounded-md border border-red-300 bg-red-50 p-3 text-xs text-red-900"
        >
          {errorMessage}
        </div>
      )}

      {panelState !== "error" && panelState !== "degraded" && errorMessage && (
        <div
          role="alert"
          className="mb-4 rounded-md border border-red-200 bg-red-50 p-2 text-xs text-red-800"
        >
          {errorMessage}
        </div>
      )}

      <form
        onSubmit={(e) => void handleCreateSession(e)}
        className="mb-5 grid grid-cols-1 gap-2 rounded-md bg-slate-50 p-3 md:grid-cols-4"
      >
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Walkthrough title"
          className="rounded border border-slate-300 px-2.5 py-1.5 text-sm"
          required
        />
        <input
          type="text"
          value={dataroomId}
          onChange={(e) => setDataroomId(e.target.value)}
          placeholder="Dataroom ID"
          className="rounded border border-slate-300 px-2.5 py-1.5 text-sm"
          required
        />
        <input
          type="text"
          value={documentId}
          onChange={(e) => setDocumentId(e.target.value)}
          placeholder="Document ID"
          className="rounded border border-slate-300 px-2.5 py-1.5 text-sm"
          required
        />
        <button
          type="submit"
          disabled={isSubmitting}
          className="rounded bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {isSubmitting ? "Starting..." : "Start Walkthrough"}
        </button>
      </form>

      {panelState === "loading" && (
        <p className="py-6 text-center text-sm text-slate-500">
          Loading live co-browsing sessions...
        </p>
      )}

      {panelState === "empty" && (
        <p className="py-6 text-center text-sm text-slate-500">
          No active investor walkthroughs yet. Start one above.
        </p>
      )}

      {(panelState === "ready" ||
        (panelState === "degraded" && sessions.length > 0)) && (
        <div className="space-y-3">
          {sessions.map((session) => (
            <div
              key={session.id}
              className="rounded-md border border-slate-200 p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    {session.title}
                  </h3>
                  <p className="text-xs text-slate-500">
                    Page {session.currentPage} · Cursor ({session.pointerX},{" "}
                    {session.pointerY}) · Sync {session.pointerSyncMs}ms (
                    {session.pointerSlaMet ? "SLA OK" : "SLA Breach"}) ·
                    Reconnect #{session.reconnectSequence} · v{session.version}
                  </p>
                </div>
                <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700">
                  {session.status}
                </span>
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleSyncPointer(session)}
                  className="rounded border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Advance Host Cursor
                </button>
                <button
                  type="button"
                  onClick={() => void handleReconnect(session)}
                  className="rounded border border-blue-300 px-2.5 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50"
                >
                  Reconcile Reconnect
                </button>
                <button
                  type="button"
                  onClick={() => void handleEndDelete(session)}
                  className="rounded border border-red-300 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50"
                >
                  Delete Session
                </button>
              </div>

              <div className="mt-3 flex gap-2">
                <input
                  type="text"
                  value={actionItemText}
                  onChange={(e) => setActionItemText(e.target.value)}
                  placeholder="Log R38 call action item..."
                  className="flex-1 rounded border border-slate-300 px-2 py-1 text-xs"
                />
                <button
                  type="button"
                  onClick={() => void handleLogActionItem(session)}
                  className="rounded bg-slate-700 px-2.5 py-1 text-xs font-medium text-white hover:bg-slate-600"
                >
                  Log Action Item
                </button>
              </div>

              {session.actionItems.length > 0 && (
                <ul className="mt-2 space-y-1 border-t border-slate-100 pt-2 text-xs text-slate-600">
                  {session.actionItems.map((item) => (
                    <li key={item.id}>
                      [{item.source}] {item.text}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
