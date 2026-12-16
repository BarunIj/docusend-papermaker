import { useEffect, useRef, useState } from "react";

import { ArrowUpRight, FileText, Loader2, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

import type { collectEvidence } from "../lib/briefing/evidence";
import type { generateBriefing } from "../lib/briefing/generate";

type Briefing = Awaited<ReturnType<typeof generateBriefing>> &
  Pick<Awaited<ReturnType<typeof collectEvidence>>, "coverage">;
type Citation = Briefing["summary"][number]["citation"];

function BriefingBody({
  briefing,
  basePath,
}: {
  briefing: Briefing;
  basePath: string;
}) {
  const { summary, metrics, checklist, omitted, coverage } = briefing;
  const [showQuotes, setShowQuotes] = useState(false);
  function source({
    name,
    dataroomDocumentId,
    versionNumber,
    page,
    quote,
  }: Citation) {
    return (
      <>
        <a
          className="inline-flex max-w-full items-center gap-1 rounded bg-blue-50 px-1.5 py-0.5 align-middle text-xs font-medium text-blue-800 hover:underline dark:bg-blue-950 dark:text-blue-200"
          href={
            basePath +
            "/d/" +
            encodeURIComponent(dataroomDocumentId) +
            "?p=" +
            page +
            "&citationVersionNumber=" +
            versionNumber
          }
          target="_blank"
          rel="noopener noreferrer"
          title={quote}
          aria-label={"Open " + name + ", page " + page + " in a new tab"}
        >
          <span className="max-w-40 truncate">{name}</span>
          <span className="shrink-0">p. {page}</span>
          <ArrowUpRight aria-hidden className="size-3 shrink-0" />
        </a>
        {showQuotes && (
          <span className="mt-1 block border-l-2 pl-2 text-xs leading-5 text-muted-foreground">
            “{quote}”
          </span>
        )}
      </>
    );
  }
  return (
    <div className="min-w-0 space-y-5 text-sm [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3 text-xs text-muted-foreground">
        <p>
          {coverage.reviewed} of {coverage.total} files reviewed ·{" "}
          {coverage.readablePages} readable{" "}
          {coverage.readablePages === 1 ? "page" : "pages"}
        </p>
        <button
          type="button"
          className="font-medium text-foreground underline underline-offset-4"
          aria-pressed={showQuotes}
          onClick={() => setShowQuotes((value) => !value)}
        >
          {showQuotes ? "Hide quotes" : "Show quotes"}
        </button>
        {(coverage.reviewed < coverage.total ||
          coverage.unreadablePages > 0 ||
          omitted) && (
          <p className="w-full leading-5">
            {coverage.nonPdfFiles > 0 && (
              <>Non-PDF files excluded · {coverage.nonPdfFiles}. </>
            )}
            {coverage.unindexedFiles > 0 && (
              <>
                Files without a current PDF index · {coverage.unindexedFiles}
                .{" "}
              </>
            )}
            {coverage.unreadablePages > 0 && (
              <>
                {coverage.unreadablePages}{" "}
                {coverage.unreadablePages === 1 ? "page had" : "pages had"} no
                readable text. Scans may need OCR.{" "}
              </>
            )}
            {omitted &&
              "Some items were omitted because their citations could not be verified."}
          </p>
        )}
      </div>
      <section>
        <h3 className="mb-2 font-semibold">Executive summary</h3>
        <ul className="list-disc space-y-2 pl-4 marker:text-muted-foreground">
          {summary.map(({ text, citation }, i) => (
            <li key={i}>
              {text} {source(citation)}
            </li>
          ))}
        </ul>
      </section>
      <section>
        <h3 className="mb-2 font-semibold">Key metrics</h3>
        {metrics.length ? (
          <table
            className="w-full table-fixed text-left text-sm"
            aria-label="Key metrics"
          >
            <thead className="bg-muted text-xs text-muted-foreground">
              <tr>
                <th className="w-[34%] p-2 font-medium">Metric</th>
                <th className="w-1/4 p-2 font-medium">Value</th>
                <th className="p-2 font-medium">Source</th>
              </tr>
            </thead>
            <tbody>
              {metrics.map(({ label, value, citation }, i) => (
                <tr key={i} className="border-b">
                  <th scope="row" className="p-2 font-normal">
                    {label}
                  </th>
                  <td className="p-2 font-medium tabular-nums">{value}</td>
                  <td className="p-2">{source(citation)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="text-muted-foreground">
            No metrics with verified citations.
          </p>
        )}
      </section>
      <section>
        <h3 className="mb-2 font-semibold">
          Missing documents &amp; red flags
        </h3>
        {checklist.length ? (
          <ul className="space-y-3">
            {checklist.map(({ kind, text, citation }, i) => (
              <li key={i} className="flex items-start gap-2">
                <input
                  type="checkbox"
                  id={"briefing-item-" + i}
                  className="peer mt-1 size-4 shrink-0 cursor-pointer"
                />
                <div className="min-w-0 peer-checked:[&_label]:line-through">
                  <label
                    htmlFor={"briefing-item-" + i}
                    className="cursor-pointer"
                  >
                    <span
                      className={
                        kind === "Request"
                          ? "mr-2 font-semibold"
                          : "mr-2 font-semibold text-red-600 dark:text-red-400"
                      }
                    >
                      {kind === "Request" ? "Supporting file" : kind}
                    </span>
                    {text}
                  </label>{" "}
                  {source(citation)}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground">
            No follow-ups with verified citations.
          </p>
        )}
      </section>
    </div>
  );
}

export function ExecutiveBriefing({
  linkId,
  dataroomId,
  customSlug,
  triggerClassName,
}: {
  linkId: string;
  dataroomId: string;
  customSlug?: string;
  triggerClassName?: string;
}) {
  const [briefing, setBriefing] = useState<Briefing>();
  const [error, setError] = useState<string>();
  const request = useRef<AbortController>();
  const basePath = customSlug
    ? "/" + encodeURIComponent(customSlug)
    : "/view/" + encodeURIComponent(linkId);
  useEffect(() => () => request.current?.abort(), []);

  async function generate() {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setError(undefined);
    setBriefing(undefined);
    try {
      const response = await fetch("/api/ai/store/briefing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ linkId, dataroomId }),
        signal: controller.signal,
      });
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (response.ok) setBriefing(data);
      else setError(data.error || "The briefing is unavailable.");
    } catch {
      if (!controller.signal.aborted)
        setError(
          "Could not load the briefing. Check your connection and try again.",
        );
    }
  }

  return (
    <Dialog
      onOpenChange={(open) => {
        if (open && !briefing) void generate();
        if (!open) request.current?.abort();
      }}
    >
      <DialogTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className={triggerClassName}
          aria-label="Executive briefing"
          title="Executive briefing"
        >
          <FileText aria-hidden />
          <span className="hidden lg:inline">Briefing</span>
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] grid-cols-1 overflow-y-auto border-border p-5 text-foreground sm:max-w-2xl sm:p-6 md:w-[90vw]">
        <header className="pr-6">
          <DialogTitle>Executive briefing</DialogTitle>
          <DialogDescription className="mt-1 text-xs">
            AI-generated from this data room. Check the cited pages before
            making decisions.
          </DialogDescription>
        </header>
        {briefing ? (
          <>
            <BriefingBody briefing={briefing} basePath={basePath} />
            <footer className="flex items-center justify-between gap-3 border-t pt-3">
              <p className="text-xs text-muted-foreground">
                Requests suggest supporting files to check. They may already be
                available.
              </p>
              <Button size="sm" variant="outline" onClick={generate}>
                <RefreshCw aria-hidden />
                Refresh
              </Button>
            </footer>
          </>
        ) : error ? (
          <div className="space-y-4">
            <p role="alert" className="text-sm">
              {error}
            </p>
            <Button size="sm" onClick={generate}>
              Try again
            </Button>
          </div>
        ) : (
          <div
            role="status"
            className="flex items-center gap-3 py-10 text-sm text-muted-foreground"
          >
            <Loader2 className="size-5 shrink-0 animate-spin" aria-hidden />
            Reviewing indexed PDFs and checking page citations…
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
