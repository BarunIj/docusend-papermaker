"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";

import type {
  NarrationChapter,
  PitchNarrationDeckDTO,
  PitchNarrationDeckStatus,
} from "@/lib/pitch-narration-deck/types";

const API_ENDPOINT = "/api/v2/docusend_papermaker/pitch-narration-deck";

const STATUS_OPTIONS: PitchNarrationDeckStatus[] = [
  "READY",
  "PROCESSING",
  "ARCHIVED",
  "DEGRADED",
];

type PanelState = "loading" | "ready" | "empty" | "error" | "degraded";

const DEFAULT_CHAPTERS_JSON = JSON.stringify(
  [
    { slideNumber: 1, title: "Intro", startSeconds: 0, endSeconds: 30 },
    { slideNumber: 2, title: "Problem", startSeconds: 30, endSeconds: 90 },
    { slideNumber: 3, title: "Solution", startSeconds: 90 },
  ],
  null,
  2,
);

export function PitchNarrationDeckPanel({ teamId }: { teamId: string }) {
  const [items, setItems] = useState<PitchNarrationDeckDTO[]>([]);
  const [panelState, setPanelState] = useState<PanelState>("loading");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [documentId, setDocumentId] = useState("");
  const [mediaStreamUrl, setMediaStreamUrl] = useState("");
  const [watermarkedStream, setWatermarkedStream] = useState(true);
  const [chaptersText, setChaptersText] = useState(DEFAULT_CHAPTERS_JSON);

  const loadDecks = useCallback(async () => {
    setPanelState("loading");
    setErrorMessage(null);
    try {
      const response = await fetch(
        `${API_ENDPOINT}?teamId=${encodeURIComponent(teamId)}`,
        {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
        },
      );

      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as {
          message?: string;
          error?: string;
        };
        if (response.status === 503 || body.error === "CIRCUIT_OPEN") {
          setPanelState("degraded");
          setErrorMessage(
            body.message ?? "Pitch narration service is temporarily degraded.",
          );
          return;
        }
        throw new Error(
          body.message ??
            `Failed to load pitch narration decks (${response.status}).`,
        );
      }

      const data = (await response.json()) as {
        items?: PitchNarrationDeckDTO[];
      };
      const nextItems = data.items ?? [];
      setItems(nextItems);

      if (nextItems.length === 0) {
        setPanelState("empty");
      } else if (nextItems.some((item) => item.status === "DEGRADED")) {
        setPanelState("degraded");
      } else {
        setPanelState("ready");
      }
    } catch (err) {
      setPanelState("error");
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to load narration decks.",
      );
    }
  }, [teamId]);

  useEffect(() => {
    void loadDecks();
  }, [loadDecks]);

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setErrorMessage(null);
    setSuccessMessage(null);

    try {
      let parsedChapters: NarrationChapter[];
      try {
        parsedChapters = JSON.parse(chaptersText) as NarrationChapter[];
      } catch {
        throw new Error("Chapters must be valid JSON.");
      }

      const idempotencyKey =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? `f61-${crypto.randomUUID()}`
          : `f61-${Date.now()}`;

      const response = await fetch(API_ENDPOINT, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          idempotencyKey,
          documentId: documentId.trim(),
          mediaStreamUrl: mediaStreamUrl.trim(),
          chapters: parsedChapters,
          watermarkedStream,
          status: "READY",
        }),
      });

      const body = (await response.json().catch(() => ({}))) as {
        message?: string;
        replayed?: boolean;
      };
      if (!response.ok) {
        throw new Error(
          body.message ?? `Failed to create deck (${response.status}).`,
        );
      }

      setDocumentId("");
      setMediaStreamUrl("");
      setSuccessMessage(
        body.replayed
          ? "Existing narration deck returned (idempotent replay)."
          : "Pitch narration deck created.",
      );
      await loadDecks();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Unable to create narration deck.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleStatusChange(
    deck: PitchNarrationDeckDTO,
    nextStatus: PitchNarrationDeckStatus,
  ) {
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const response = await fetch(API_ENDPOINT, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          teamId,
          id: deck.id,
          expectedVersion: deck.version,
          status: nextStatus,
        }),
      });

      const body = (await response.json().catch(() => ({}))) as {
        message?: string;
      };
      if (!response.ok) {
        throw new Error(
          body.message ?? `Failed to update status (${response.status}).`,
        );
      }

      setSuccessMessage(`Deck ${deck.documentId} updated to ${nextStatus}.`);
      await loadDecks();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Unable to update deck status.",
      );
    }
  }

  async function handleDelete(deck: PitchNarrationDeckDTO) {
    setErrorMessage(null);
    setSuccessMessage(null);
    try {
      const response = await fetch(
        `${API_ENDPOINT}?teamId=${encodeURIComponent(teamId)}&id=${encodeURIComponent(deck.id)}`,
        {
          method: "DELETE",
          credentials: "same-origin",
        },
      );

      const body = (await response.json().catch(() => ({}))) as {
        message?: string;
      };
      if (!response.ok) {
        throw new Error(
          body.message ?? `Failed to delete deck (${response.status}).`,
        );
      }

      setSuccessMessage(`Deck ${deck.documentId} deleted.`);
      await loadDecks();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Unable to delete deck.",
      );
    }
  }

  return (
    <section
      className="space-y-4 rounded-lg border border-gray-200 bg-white p-4"
      aria-label="Video and Audio Pitch Narration Decks"
    >
      <header className="flex items-center justify-between">
        <div>
          <h2 className="text-base font-semibold text-gray-900">
            Pitch Narration &amp; Chapter-Synced Decks (R35-F61)
          </h2>
          <p className="text-xs text-gray-500">
            Team: <span className="font-mono">{teamId}</span>
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadDecks()}
          disabled={panelState === "loading"}
          className="rounded border border-gray-300 px-3 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
        >
          Refresh
        </button>
      </header>

      {errorMessage ? (
        <div
          role="alert"
          className="rounded border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
        >
          {errorMessage}
        </div>
      ) : null}

      {successMessage ? (
        <div
          role="status"
          className="rounded border border-green-200 bg-green-50 px-3 py-2 text-xs text-green-700"
        >
          {successMessage}
        </div>
      ) : null}

      {panelState === "degraded" ? (
        <div
          role="status"
          className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800"
        >
          Degraded state detected: one or more narration decks or upstream
          services require attention.
        </div>
      ) : null}

      <form
        onSubmit={(event) => void handleCreate(event)}
        className="space-y-3 rounded border border-gray-100 bg-gray-50 p-3"
      >
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-xs text-gray-700">
            Document ID
            <input
              type="text"
              required
              value={documentId}
              onChange={(event) => setDocumentId(event.target.value)}
              placeholder="doc_pitch_q1"
              className="rounded border border-gray-300 bg-white px-2 py-1.5 text-xs"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-gray-700">
            Media Stream URL (HLS .m3u8)
            <input
              type="url"
              required
              value={mediaStreamUrl}
              onChange={(event) => setMediaStreamUrl(event.target.value)}
              placeholder="https://cdn.example.com/pitch/master.m3u8"
              className="rounded border border-gray-300 bg-white px-2 py-1.5 text-xs"
            />
          </label>
        </div>

        <label className="flex flex-col gap-1 text-xs text-gray-700">
          Chapters JSON (monotonic startSeconds)
          <textarea
            rows={4}
            required
            value={chaptersText}
            onChange={(event) => setChaptersText(event.target.value)}
            className="rounded border border-gray-300 bg-white px-2 py-1.5 font-mono text-xs"
          />
        </label>

        <div className="flex items-center justify-between">
          <label className="inline-flex items-center gap-2 text-xs text-gray-700">
            <input
              type="checkbox"
              checked={watermarkedStream}
              onChange={(event) => setWatermarkedStream(event.target.checked)}
            />
            Enforce watermarked HLS stream
          </label>
          <button
            type="submit"
            disabled={submitting}
            className="rounded bg-gray-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-gray-800 disabled:opacity-50"
          >
            {submitting ? "Creating..." : "Create Narration Deck"}
          </button>
        </div>
      </form>

      {panelState === "loading" ? (
        <p className="text-xs text-gray-500">
          Loading pitch narration decks...
        </p>
      ) : null}

      {panelState === "empty" ? (
        <p className="text-xs text-gray-500">
          No pitch narration decks yet for this team.
        </p>
      ) : null}

      {items.length > 0 ? (
        <ul className="divide-y divide-gray-200 rounded border border-gray-200">
          {items.map((deck) => (
            <li
              key={deck.id}
              className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="space-y-0.5 text-xs">
                <div className="font-medium text-gray-900">
                  {deck.documentId}{" "}
                  <span className="ml-1 rounded bg-gray-100 px-1.5 py-0.5 font-mono text-[10px] text-gray-600">
                    v{deck.version}
                  </span>
                  {deck.watermarkedStream ? (
                    <span className="ml-1 rounded bg-blue-50 px-1.5 py-0.5 text-[10px] text-blue-700">
                      Watermarked
                    </span>
                  ) : null}
                  {deck.isHlsStream ? (
                    <span className="ml-1 rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] text-emerald-700">
                      HLS
                    </span>
                  ) : null}
                </div>
                <div className="break-all text-gray-500">
                  {deck.mediaStreamUrl}
                </div>
                <div className="text-gray-500">
                  {deck.chapters.length} chapters • Checksum:{" "}
                  <span className="font-mono">
                    {deck.auditChecksum.slice(0, 12)}...
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <select
                  aria-label={`Status for ${deck.documentId}`}
                  value={deck.status}
                  onChange={(event) =>
                    void handleStatusChange(
                      deck,
                      event.target.value as PitchNarrationDeckStatus,
                    )
                  }
                  className="rounded border border-gray-300 bg-white px-2 py-1 text-xs"
                >
                  {STATUS_OPTIONS.map((statusOption) => (
                    <option key={statusOption} value={statusOption}>
                      {statusOption}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => void handleDelete(deck)}
                  className="rounded border border-red-200 px-2 py-1 text-xs text-red-700 hover:bg-red-50"
                >
                  Delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
