import Link from "next/link";

import {
  REDACTION_CREATION_UNAVAILABLE,
  type RedactionDialogProps,
  redactionStatusLabel,
} from "@/ee/features/redaction/lib/types";
import { useRedactionJobs } from "@/ee/features/redaction/lib/use-redaction-jobs";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export function RedactionJobsDialog({
  open,
  onOpenChange,
  documentId,
  documentName,
}: RedactionDialogProps) {
  const { data, error } = useRedactionJobs(documentId);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Redaction history</DialogTitle>
          <DialogDescription>
            {documentName}. {REDACTION_CREATION_UNAVAILABLE}
          </DialogDescription>
        </DialogHeader>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            Redaction history could not be loaded.
          </p>
        ) : !data ? (
          <p role="status" className="text-sm text-muted-foreground">
            Loading redaction history…
          </p>
        ) : !data.jobs.length ? (
          <p className="text-sm text-muted-foreground">No previous jobs.</p>
        ) : (
          <ul className="max-h-72 divide-y overflow-y-auto">
            {data.jobs.map((job) => (
              <li key={job.id}>
                <Link
                  className="flex items-center justify-between gap-2 rounded px-2 py-3 text-sm hover:bg-muted"
                  href={`/documents/${encodeURIComponent(documentId)}/redactions/${encodeURIComponent(job.id)}`}
                  onClick={() => onOpenChange(false)}
                >
                  <span>{redactionStatusLabel(job.status)}</span>
                  <time dateTime={job.createdAt}>
                    {new Date(job.createdAt).toLocaleDateString()}
                  </time>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
