import Link from "next/link";

import { useState } from "react";

import type { ReadinessSnapshot } from "@/lib/dataroom/readiness/room";
import type { ReadinessItem } from "@/lib/dataroom/readiness/schema";
import type { ReadinessResult } from "@/lib/dataroom/readiness/scoring";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

export function ReadinessEvidenceDialog({
  roomId,
  index,
  result,
  saving,
  error,
  onSave,
  onClose,
}: {
  roomId: string;
  index: ReadinessSnapshot["index"];
  result: ReadinessResult;
  saving: boolean;
  error: string | null;
  onSave: (confirmation: ReadinessItem["confirmation"]) => Promise<void>;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState(result.evidence[0]?.id ?? "");
  const documents = index.filter((item) => item.type === "document");
  const selected = documents.find(({ id }) => id === selectedId);
  const matches = documents.filter((entry) =>
    `${entry.name} ${entry.folderPath}`
      .toLowerCase()
      .includes(query.toLowerCase().trim()),
  );
  const preferredIds = new Set(result.evidence.map(({ id }) => id));
  const choices = query.trim()
    ? matches
    : [
        ...matches.filter(({ id }) => preferredIds.has(id)),
        ...matches.filter(({ id }) => !preferredIds.has(id)),
      ];

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent className="max-h-[85vh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Review evidence</DialogTitle>
          <DialogDescription>
            {result.item.title}. Open and review the document, then confirm its
            current version.
          </DialogDescription>
        </DialogHeader>
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label="Find an evidence file"
          placeholder="Search filenames and folders"
        />
        <fieldset className="max-h-72 space-y-1 overflow-y-auto rounded-md border p-2">
          <legend className="sr-only">Evidence files</legend>
          {choices.slice(0, 30).map((entry) => (
            <div
              key={entry.id}
              className="flex min-w-0 items-center justify-between gap-2 rounded-md p-2 hover:bg-muted"
            >
              <label className="flex min-w-0 items-start gap-2 text-sm">
                <input
                  type="radio"
                  name="readiness-evidence"
                  className="mt-1"
                  value={entry.id}
                  checked={entry.id === selectedId}
                  onChange={() => setSelectedId(entry.id)}
                />
                <span className="break-all">
                  {entry.name}
                  <span className="block text-xs text-muted-foreground">
                    {entry.folderPath} · v{entry.versionNumber}
                  </span>
                </span>
              </label>
              <Link
                href={`/datarooms/${roomId}/document/${entry.id}`}
                target="_blank"
                rel="noreferrer"
                className="shrink-0 text-sm underline underline-offset-2"
                aria-label={`Open ${entry.name}`}
              >
                Open
              </Link>
            </div>
          ))}
          {choices.length === 0 && (
            <p className="p-2 text-sm text-muted-foreground">
              No matching documents.
            </p>
          )}
        </fieldset>
        {choices.length > 30 && (
          <p className="text-xs text-muted-foreground">
            Showing 30 files. Search to narrow the list.
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          {result.item.confirmation && (
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={() => void onSave(undefined)}
            >
              Clear confirmation
            </Button>
          )}
          <Button
            type="button"
            disabled={!selected || saving}
            onClick={() => {
              if (selected)
                void onSave({
                  documentId: selected.id,
                  version: selected.version,
                });
            }}
          >
            {saving ? "Saving…" : "Confirm document"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
