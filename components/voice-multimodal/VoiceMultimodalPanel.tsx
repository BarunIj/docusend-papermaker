"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AUDIO_CODECS,
  AUDIO_SESSION_STATUSES,
  VOICE_MULTIMODAL_TTFA_SLA_MS,
  type AudioCodec,
  type AudioSessionStatus,
} from "@/lib/voice-multimodal/types";

interface AudioMediaSessionDto {
  id: string;
  teamId: string;
  idempotencyKey: string;
  locale: string;
  voiceProfile: string;
  codec: AudioCodec;
  ttfaMs: number;
  vadEnabled: boolean;
  status: AudioSessionStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

type PanelState = "loading" | "empty" | "error" | "degraded" | "success";

const API_BASE = "/api/v2/docusend_papermaker/voice-multimodal";

const SUPPORTED_LOCALES = [
  "en-US",
  "hi-IN",
  "es-ES",
  "fr-FR",
  "de-DE",
  "ja-JP",
  "pt-BR",
];

function createClientIdempotencyKey(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return `vms_${crypto.randomUUID()}`;
  }
  return `vms_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function VoiceMultimodalPanel({ teamId }: { teamId: string }) {
  const [sessions, setSessions] = useState<AudioMediaSessionDto[]>([]);
  const [panelState, setPanelState] = useState<PanelState>("loading");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [busySessionId, setBusySessionId] = useState<string | null>(null);

  const [locale, setLocale] = useState("en-US");
  const [voiceProfile, setVoiceProfile] = useState("narrator_neutral");
  const [codec, setCodec] = useState<AudioCodec>("OPUS");
  const [ttfaMs, setTtfaMs] = useState<number>(140);
  const [vadEnabled, setVadEnabled] = useState<boolean>(true);

  const deriveState = useCallback(
    (items: AudioMediaSessionDto[]): PanelState => {
      if (items.length === 0) return "empty";
      const hasDegraded = items.some(
        (item) =>
          item.status === "DEGRADED" ||
          item.ttfaMs >= VOICE_MULTIMODAL_TTFA_SLA_MS,
      );
      return hasDegraded ? "degraded" : "success";
    },
    [],
  );

  const fetchSessions = useCallback(async () => {
    setPanelState("loading");
    setErrorMessage(null);
    try {
      const response = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "GET",
          credentials: "include",
          cache: "no-store",
        },
      );
      const data = (await response.json()) as {
        sessions?: AudioMediaSessionDto[];
        message?: string;
        error?: string;
      };
      if (!response.ok) {
        if (response.status === 503) {
          setPanelState("degraded");
          setErrorMessage(
            data.message ??
              "Voice multimodal service is temporarily degraded (circuit open).",
          );
          return;
        }
        setPanelState("error");
        setErrorMessage(
          data.message ?? `Failed to load sessions (HTTP ${response.status}).`,
        );
        return;
      }
      const list = Array.isArray(data.sessions) ? data.sessions : [];
      setSessions(list);
      setPanelState(deriveState(list));
    } catch (err) {
      setPanelState("error");
      setErrorMessage(
        err instanceof Error
          ? err.message
          : "Network error loading voice sessions.",
      );
    }
  }, [deriveState, teamId]);

  useEffect(() => {
    void fetchSessions();
  }, [fetchSessions]);

  async function handleCreateSession(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setErrorMessage(null);
    try {
      const response = await fetch(API_BASE, {
        method: "POST",
        credentials: "include",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          teamId,
          idempotencyKey: createClientIdempotencyKey(),
          locale,
          voiceProfile: voiceProfile.trim() || "narrator_neutral",
          codec,
          ttfaMs,
          vadEnabled,
          status: "ACTIVE",
          payloadJson: {
            commandModeEnabled: true,
          },
        }),
      });
      const data = (await response.json()) as {
        session?: AudioMediaSessionDto;
        message?: string;
      };
      if (!response.ok || !data.session) {
        setPanelState(response.status === 503 ? "degraded" : "error");
        setErrorMessage(
          data.message ?? `Could not create session (HTTP ${response.status}).`,
        );
        return;
      }
      const next = [
        data.session,
        ...sessions.filter((s) => s.id !== data.session!.id),
      ];
      setSessions(next);
      setPanelState(deriveState(next));
    } catch (err) {
      setPanelState("error");
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to create voice session.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleUpdateStatus(
    session: AudioMediaSessionDto,
    nextStatus: AudioSessionStatus,
  ) {
    setBusySessionId(session.id);
    setErrorMessage(null);
    try {
      const response = await fetch(API_BASE, {
        method: "PATCH",
        credentials: "include",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          teamId,
          id: session.id,
          version: session.version,
          status: nextStatus,
        }),
      });
      const data = (await response.json()) as {
        session?: AudioMediaSessionDto;
        message?: string;
      };
      if (!response.ok || !data.session) {
        setPanelState(response.status === 503 ? "degraded" : "error");
        setErrorMessage(
          data.message ?? `Failed to update status (HTTP ${response.status}).`,
        );
        return;
      }
      const next = sessions.map((item) =>
        item.id === data.session!.id ? data.session! : item,
      );
      setSessions(next);
      setPanelState(deriveState(next));
    } catch (err) {
      setPanelState("error");
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to update session status.",
      );
    } finally {
      setBusySessionId(null);
    }
  }

  async function handleDeleteSession(sessionId: string) {
    setBusySessionId(sessionId);
    setErrorMessage(null);
    try {
      const response = await fetch(
        `${API_BASE}?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(sessionId)}`,
        {
          method: "DELETE",
          credentials: "include",
        },
      );
      const data = (await response.json()) as {
        deleted?: boolean;
        message?: string;
      };
      if (!response.ok || !data.deleted) {
        setPanelState(response.status === 503 ? "degraded" : "error");
        setErrorMessage(
          data.message ?? `Failed to delete session (HTTP ${response.status}).`,
        );
        return;
      }
      const next = sessions.filter((item) => item.id !== sessionId);
      setSessions(next);
      setPanelState(deriveState(next));
    } catch (err) {
      setPanelState("error");
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to delete voice session.",
      );
    } finally {
      setBusySessionId(null);
    }
  }

  return (
    <section
      data-testid="voice-multimodal-panel"
      data-panel-state={panelState}
      className="rounded-lg border border-gray-200 bg-white p-6 shadow-sm"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold text-gray-900">
            Multilingual TTS &amp; Voice Command Mode
          </h2>
          <p className="text-xs text-gray-500">
            Feature R35-F29 &middot; Target TTFA SLA &lt;{" "}
            {VOICE_MULTIMODAL_TTFA_SLA_MS}ms &middot; VAD Endpointing
          </p>
        </div>
        <button
          type="button"
          onClick={() => void fetchSessions()}
          disabled={panelState === "loading"}
          className="rounded-md border border-gray-300 px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
        >
          Refresh
        </button>
      </div>

      {panelState === "degraded" && (
        <div
          role="status"
          className="mb-4 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
        >
          <strong>Degraded Mode:</strong>{" "}
          {errorMessage ??
            `One or more audio sessions exceeded the ${VOICE_MULTIMODAL_TTFA_SLA_MS}ms TTFA SLA or entered DEGRADED state.`}
        </div>
      )}

      {panelState === "error" && errorMessage && (
        <div
          role="alert"
          className="mb-4 flex items-center justify-between gap-3 rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800"
        >
          <span>{errorMessage}</span>
          <button
            type="button"
            onClick={() => void fetchSessions()}
            className="rounded bg-red-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-red-700"
          >
            Retry
          </button>
        </div>
      )}

      <form
        onSubmit={(e) => void handleCreateSession(e)}
        className="mb-6 grid grid-cols-1 gap-3 rounded-md border border-gray-100 bg-gray-50 p-4 sm:grid-cols-2 lg:grid-cols-6"
      >
        <label className="flex flex-col text-xs font-medium text-gray-700">
          Locale
          <select
            value={locale}
            onChange={(e) => setLocale(e.target.value)}
            className="mt-1 rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm text-gray-900"
          >
            {SUPPORTED_LOCALES.map((loc) => (
              <option key={loc} value={loc}>
                {loc}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col text-xs font-medium text-gray-700">
          Voice Profile
          <input
            type="text"
            value={voiceProfile}
            onChange={(e) => setVoiceProfile(e.target.value)}
            placeholder="narrator_neutral"
            className="mt-1 rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm text-gray-900"
          />
        </label>

        <label className="flex flex-col text-xs font-medium text-gray-700">
          Codec
          <select
            value={codec}
            onChange={(e) => setCodec(e.target.value as AudioCodec)}
            className="mt-1 rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm text-gray-900"
          >
            {AUDIO_CODECS.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col text-xs font-medium text-gray-700">
          TTFA (ms)
          <input
            type="number"
            min={0}
            max={60000}
            value={ttfaMs}
            onChange={(e) => setTtfaMs(Number(e.target.value))}
            className="mt-1 rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm text-gray-900"
          />
        </label>

        <label className="flex items-center gap-2 self-end pb-2 text-xs font-medium text-gray-700">
          <input
            type="checkbox"
            checked={vadEnabled}
            onChange={(e) => setVadEnabled(e.target.checked)}
            className="h-4 w-4 rounded border-gray-300"
          />
          VAD Endpointing
        </label>

        <div className="flex items-end">
          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-md bg-gray-900 px-3 py-2 text-sm font-medium text-white hover:bg-gray-800 disabled:opacity-50"
          >
            {submitting ? "Creating..." : "Start Session"}
          </button>
        </div>
      </form>

      {panelState === "loading" && (
        <div className="py-8 text-center text-sm text-gray-500">
          Loading voice &amp; TTS sessions...
        </div>
      )}

      {panelState === "empty" && (
        <div className="rounded-md border border-dashed border-gray-300 py-8 text-center text-sm text-gray-500">
          No voice multimodal sessions yet for this team. Start one above.
        </div>
      )}

      {(panelState === "success" ||
        panelState === "degraded" ||
        (panelState === "error" && sessions.length > 0)) &&
        sessions.length > 0 && (
          <ul className="divide-y divide-gray-200">
            {sessions.map((session) => {
              const withinSla = session.ttfaMs < VOICE_MULTIMODAL_TTFA_SLA_MS;
              const isBusy = busySessionId === session.id;
              return (
                <li
                  key={session.id}
                  className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-sm font-semibold text-gray-900">
                        {session.locale}
                      </span>
                      <span className="text-sm text-gray-700">
                        {session.voiceProfile}
                      </span>
                      <span className="rounded bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-700">
                        {session.codec}
                      </span>
                      <span
                        className={`rounded px-2 py-0.5 text-xs font-medium ${
                          session.status === "ACTIVE"
                            ? "bg-green-100 text-green-800"
                            : session.status === "DEGRADED"
                              ? "bg-amber-100 text-amber-800"
                              : session.status === "PAUSED"
                                ? "bg-blue-100 text-blue-800"
                                : "bg-gray-200 text-gray-700"
                        }`}
                      >
                        {session.status}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-3 text-xs text-gray-500">
                      <span
                        className={
                          withinSla
                            ? "text-green-700"
                            : "font-medium text-amber-700"
                        }
                      >
                        TTFA: {session.ttfaMs}ms (
                        {withinSla ? "Within SLA" : "SLA Breach"})
                      </span>
                      <span>VAD: {session.vadEnabled ? "On" : "Off"}</span>
                      <span>v{session.version}</span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label={`Status for session ${session.id}`}
                      value={session.status}
                      disabled={isBusy}
                      onChange={(e) =>
                        void handleUpdateStatus(
                          session,
                          e.target.value as AudioSessionStatus,
                        )
                      }
                      className="rounded-md border border-gray-300 bg-white px-2 py-1 text-xs text-gray-800 disabled:opacity-50"
                    >
                      {AUDIO_SESSION_STATUSES.map((st) => (
                        <option key={st} value={st}>
                          {st}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleDeleteSession(session.id)}
                      className="rounded-md border border-red-200 px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                    >
                      Delete
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
    </section>
  );
}
