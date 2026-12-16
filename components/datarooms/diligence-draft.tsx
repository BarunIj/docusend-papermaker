import { useState } from "react";

import { ExternalLinkIcon, Loader2 } from "lucide-react";

import type { DiligenceDraft } from "@/lib/diligence-qa/draft";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

export function DiligenceDraftPanel({
  endpoint,
  questionId,
}: {
  endpoint: string;
  questionId: string;
}) {
  const [draft, setDraft] = useState<DiligenceDraft | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState<string | null>(null);

  async function prepareDraft() {
    setLoading(true);
    setDraft(null);
    setError(null);
    setCopyStatus(null);
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        cache: "no-store",
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Draft unavailable.");
      if (result.questionId !== questionId) {
        throw new Error(
          "A newer question arrived. Reload the conversation to review it.",
        );
      }
      setDraft(result);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Draft unavailable.");
    } finally {
      setLoading(false);
    }
  }

  async function copyDraft() {
    if (!draft) return;
    const text = draft.citations
      .map(
        (source) =>
          `“${source.quote}”\n${source.documentName}, page ${source.page} (v${source.versionNumber})\n${source.href}`,
      )
      .join("\n\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopyStatus("Draft copied.");
    } catch {
      setCopyStatus("Select the excerpts and links to copy them manually.");
    }
  }

  return (
    <section
      aria-label="Cited diligence draft"
      className="space-y-3 rounded-lg border bg-background p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Cited diligence draft</h3>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={loading}
          onClick={() => void prepareDraft()}
        >
          {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {loading
            ? "Searching PDFs…"
            : draft
              ? "Refresh draft"
              : "Draft from room PDFs"}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {draft && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <Badge variant="outline">{draft.category}</Badge>
            {draft.priority === "high" && (
              <Badge variant="secondary">High priority</Badge>
            )}
          </div>
          {draft.citations.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No matching excerpt in the PDFs searched. Review the question
              manually.
            </p>
          ) : (
            <>
              <ul className="space-y-3">
                {draft.citations.map((source) => (
                  <li
                    key={`${source.versionId}:${source.page}`}
                    className="space-y-1.5 border-l-2 pl-3"
                  >
                    <blockquote className="whitespace-pre-line break-words text-sm">
                      {source.quote}
                    </blockquote>
                    <a
                      href={source.href}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 text-sm font-medium underline underline-offset-2"
                    >
                      {source.documentName} · page {source.page} · v
                      {source.versionNumber}
                      <ExternalLinkIcon
                        className="h-3.5 w-3.5 shrink-0"
                        aria-hidden
                      />
                    </a>
                  </li>
                ))}
              </ul>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void copyDraft()}
              >
                Copy draft with citations
              </Button>
            </>
          )}
          {draft.partial && (
            <p className="text-xs text-muted-foreground">
              Searched {draft.searched} PDFs. Some files or pages could not be
              searched.
            </p>
          )}
          {copyStatus && (
            <p role="status" className="text-xs text-muted-foreground">
              {copyStatus}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
