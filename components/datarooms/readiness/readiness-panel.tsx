import Link from "next/link";

import { useState } from "react";

import { DownloadIcon, RefreshCwIcon } from "lucide-react";
import useSWR from "swr";

import type { ReadinessSnapshot } from "@/lib/dataroom/readiness/room";
import {
  READINESS_SECTIONS,
  type ReadinessChecklist,
  type ReadinessItem,
} from "@/lib/dataroom/readiness/schema";
import {
  READINESS_STATUS_LABELS,
  type ReadinessStatus,
} from "@/lib/dataroom/readiness/scoring";
import { READINESS_TEMPLATES } from "@/lib/dataroom/readiness/templates";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

import { ReadinessChecklistEditor } from "./checklist-editor";
import { ReadinessEvidenceDialog } from "./evidence-dialog";

const INDEX_PAGE_SIZE = 50;

async function readSnapshot(
  url: string,
  init?: RequestInit,
): Promise<ReadinessSnapshot> {
  const response = await fetch(url, { ...init, cache: "no-store" });
  const data = await response.json();
  if (!response.ok)
    throw new Error(data.error || "The readiness report is unavailable.");
  return data;
}

export function ReadinessPanel({ endpoint }: { endpoint: string }) {
  const { data, error, isLoading, isValidating, mutate } = useSWR<
    ReadinessSnapshot,
    Error
  >(endpoint, readSnapshot, { shouldRetryOnError: false });
  const [editorSnapshot, setEditorSnapshot] =
    useState<ReadinessSnapshot | null>(null);
  const [evidence, setEvidence] = useState<{
    id: string;
    snapshot: ReadinessSnapshot;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<ReadinessStatus | "all">(
    "all",
  );
  const [indexLimit, setIndexLimit] = useState(INDEX_PAGE_SIZE);

  async function save(checklist: ReadinessChecklist, revision: number) {
    setSaving(true);
    setSaveError(null);
    setNotice(null);
    try {
      const updated = await readSnapshot(endpoint, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ checklist, revision }),
      });
      await mutate(updated, { revalidate: false });
      setNotice("Readiness checklist saved.");
      return true;
    } catch (cause) {
      setSaveError(
        cause instanceof Error
          ? cause.message
          : "Could not save the checklist.",
      );
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function saveEvidence(confirmation: ReadinessItem["confirmation"]) {
    if (!evidence) return;
    const checklist = {
      ...evidence.snapshot.checklist,
      items: evidence.snapshot.checklist.items.map((item) =>
        item.id === evidence.id ? { ...item, confirmation } : item,
      ),
    };
    if (await save(checklist, evidence.snapshot.revision)) setEvidence(null);
  }

  if (isLoading)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Loading readiness report…
      </p>
    );
  if (!data)
    return (
      <div className="space-y-3">
        <p role="alert" className="text-sm text-destructive">
          {error?.message || "The readiness report is unavailable."}
        </p>
        <Button type="button" variant="outline" onClick={() => void mutate()}>
          Try again
        </Button>
      </div>
    );

  const { room, summary, checklist, results, index, canEdit } = data;
  const template = READINESS_TEMPLATES.find(
    ({ id }) => id === checklist.sector,
  );
  const visible = results.filter(
    (result) => statusFilter === "all" || result.status === statusFilter,
  );
  const activeEvidence = evidence?.snapshot.results.find(
    ({ item }) => item.id === evidence.id,
  );

  return (
    <div className="min-w-0 space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            M&amp;A readiness
          </h1>
          <p className="text-sm text-muted-foreground">
            {room.name} · {template?.name ?? "Industry checklist"}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={isValidating}
            onClick={() => void mutate()}
          >
            <RefreshCwIcon className="mr-2 h-4 w-4" aria-hidden /> Refresh
          </Button>
          <Button asChild variant="outline">
            <a href={`${endpoint}?format=xlsx`} download>
              <DownloadIcon className="mr-2 h-4 w-4" aria-hidden /> Download
              report
            </a>
          </Button>
          {canEdit && (
            <Button
              type="button"
              onClick={() => {
                setSaveError(null);
                setEditorSnapshot(data);
              }}
            >
              Edit checklist
            </Button>
          )}
        </div>
      </div>

      <section
        aria-label="Required checklist coverage"
        className="grid gap-3 sm:grid-cols-3"
      >
        <div className="space-y-2 rounded-lg border p-4">
          <h2 className="text-sm font-medium text-muted-foreground">
            Evidence coverage
          </h2>
          <p className="text-3xl font-semibold tabular-nums">
            {summary.coveragePercent === null
              ? "—"
              : `${summary.coveragePercent}%`}
          </p>
          {summary.coveragePercent !== null && (
            <progress
              className="h-2 w-full accent-primary"
              aria-label="Evidence coverage"
              value={summary.coveragePercent}
              max={100}
            />
          )}
          <p className="text-xs text-muted-foreground">
            {summary.total
              ? `${summary.confirmed} confirmed and ${summary.suggested} suggested of ${summary.total} required`
              : "No required items"}
          </p>
        </div>
        <div className="space-y-2 rounded-lg border p-4">
          <h2 className="text-sm font-medium text-muted-foreground">
            Needs review
          </h2>
          <p className="text-3xl font-semibold tabular-nums">
            {summary.needsReview}
          </p>
          <p className="text-xs text-muted-foreground">
            Required items with tentative or outdated evidence
          </p>
        </div>
        <div className="space-y-2 rounded-lg border p-4">
          <h2 className="text-sm font-medium text-muted-foreground">Missing</h2>
          <p className="text-3xl font-semibold tabular-nums">
            {summary.missing}
          </p>
          <p className="text-xs text-muted-foreground">
            Required items with no candidate file
          </p>
        </div>
      </section>

      {room.isFrozen && (
        <p className="text-sm text-muted-foreground">
          This data room is frozen. The report is available for review.
        </p>
      )}
      {notice && (
        <p role="status" className="text-sm text-muted-foreground">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error.message}
        </p>
      )}

      <Tabs defaultValue="checklist">
        <TabsList>
          <TabsTrigger value="checklist">Checklist</TabsTrigger>
          <TabsTrigger value="index">Document index</TabsTrigger>
        </TabsList>
        <TabsContent value="checklist" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">
              Filenames suggest evidence. Folder-only matches need review.
            </p>
            <select
              className="h-9 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              aria-label="Filter checklist"
              value={statusFilter}
              onChange={(event) =>
                setStatusFilter(event.target.value as typeof statusFilter)
              }
            >
              <option value="all">All statuses</option>
              {Object.entries(READINESS_STATUS_LABELS).map(
                ([status, label]) => (
                  <option key={status} value={status}>
                    {label}
                  </option>
                ),
              )}
            </select>
          </div>
          {visible.length === 0 && (
            <p className="text-sm text-muted-foreground">
              No items match this filter.
            </p>
          )}
          {READINESS_SECTIONS.map((section) => {
            const rows = visible.filter(({ item }) => item.section === section);
            if (!rows.length) return null;
            return (
              <section
                key={section}
                className="overflow-hidden rounded-lg border"
              >
                <h2 className="border-b bg-muted/60 px-4 py-3 text-sm font-semibold">
                  {section}
                </h2>
                <ul className="divide-y">
                  {rows.map(
                    ({
                      item,
                      status,
                      evidence,
                      staleConfirmation,
                      localMatchScore,
                    }) => (
                      <li
                        key={item.id}
                        className="flex flex-wrap items-start justify-between gap-3 px-4 py-3"
                      >
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-sm font-medium">
                              {item.title}
                            </h3>
                            <Badge
                              variant={
                                status === "confirmed" ? "default" : "outline"
                              }
                            >
                              {READINESS_STATUS_LABELS[status]}
                            </Badge>
                            {item.requirement === "optional" && (
                              <span className="text-xs text-muted-foreground">
                                Optional
                              </span>
                            )}
                          </div>
                          {localMatchScore !== undefined && (
                            <p className="text-xs text-muted-foreground">
                              Local AI match · {localMatchScore}/100 relevance.
                              Verify the file before confirming.
                            </p>
                          )}
                          {staleConfirmation && (
                            <p className="text-xs text-muted-foreground">
                              The confirmed file or version has changed. Review
                              the current evidence.
                            </p>
                          )}
                          {evidence.length > 0 && (
                            <div className="flex flex-wrap gap-x-3 gap-y-1">
                              {evidence.map((file) => (
                                <Link
                                  key={file.id}
                                  href={`/datarooms/${room.id}/document/${file.id}`}
                                  className="break-all text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
                                >
                                  {file.name} · v{file.versionNumber}
                                </Link>
                              ))}
                            </div>
                          )}
                        </div>
                        {canEdit && status !== "not-applicable" && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            aria-label={`Review evidence for ${item.title}`}
                            onClick={() => {
                              setSaveError(null);
                              setEvidence({ id: item.id, snapshot: data });
                            }}
                          >
                            Review evidence
                          </Button>
                        )}
                      </li>
                    ),
                  )}
                </ul>
              </section>
            );
          })}
        </TabsContent>
        <TabsContent value="index" className="space-y-3">
          {index.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Add documents in the{" "}
              <Link
                href={`/datarooms/${room.id}/documents`}
                className="underline"
              >
                data room
              </Link>{" "}
              to build the index.
            </p>
          ) : (
            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full min-w-[32rem] text-left text-sm">
                <caption className="sr-only">
                  Current data room folder and document index
                </caption>
                <thead className="border-b bg-muted/60">
                  <tr>
                    <th scope="col" className="px-3 py-2.5 font-medium">
                      Index
                    </th>
                    <th scope="col" className="px-3 py-2.5 font-medium">
                      Name
                    </th>
                    <th scope="col" className="px-3 py-2.5 font-medium">
                      Folder
                    </th>
                    <th scope="col" className="px-3 py-2.5 font-medium">
                      Version
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {index.slice(0, indexLimit).map((entry) => (
                    <tr key={`${entry.type}:${entry.id}`}>
                      <td className="whitespace-nowrap px-3 py-2.5 tabular-nums">
                        {entry.hierarchicalIndex || "—"}
                      </td>
                      <td className="break-all px-3 py-2.5">
                        {entry.type === "document" ? (
                          <Link
                            href={`/datarooms/${room.id}/document/${entry.id}`}
                            className="underline underline-offset-2"
                          >
                            {entry.name}
                          </Link>
                        ) : (
                          <span className="font-medium">{entry.name}</span>
                        )}
                      </td>
                      <td className="break-all px-3 py-2.5 text-muted-foreground">
                        {entry.folderPath}
                      </td>
                      <td className="px-3 py-2.5 tabular-nums text-muted-foreground">
                        {entry.type === "document" ? entry.versionNumber : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {index.length > indexLimit && (
            <Button
              type="button"
              variant="outline"
              onClick={() =>
                setIndexLimit((current) => current + INDEX_PAGE_SIZE)
              }
            >
              Show more entries
            </Button>
          )}
        </TabsContent>
      </Tabs>

      {editorSnapshot && (
        <ReadinessChecklistEditor
          initial={editorSnapshot.checklist}
          saving={saving}
          error={saveError}
          onClose={() => setEditorSnapshot(null)}
          onSave={async (next) => {
            if (await save(next, editorSnapshot.revision))
              setEditorSnapshot(null);
          }}
        />
      )}
      {evidence && activeEvidence && (
        <ReadinessEvidenceDialog
          key={activeEvidence.item.id}
          roomId={room.id}
          index={evidence.snapshot.index}
          result={activeEvidence}
          saving={saving}
          error={saveError}
          onClose={() => setEvidence(null)}
          onSave={saveEvidence}
        />
      )}
    </div>
  );
}
