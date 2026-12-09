import Link from "next/link";

import {
  REDACTION_CREATION_UNAVAILABLE,
  redactionStatusLabel,
} from "@/ee/features/redaction/lib/types";
import { useRedactionJobs } from "@/ee/features/redaction/lib/use-redaction-jobs";

export function RedactionWorkspace({
  documentId,
  documentName,
  jobId,
}: {
  documentId: string;
  documentName: string;
  jobId: string;
}) {
  const { data, error } = useRedactionJobs(documentId, jobId);
  const job = data?.jobs[0];

  return (
    <section className="mx-auto max-w-3xl space-y-5 p-6">
      <Link
        className="text-sm font-medium underline"
        href={`/documents/${encodeURIComponent(documentId)}`}
      >
        Back to document
      </Link>
      <h1 className="text-2xl font-semibold">Redaction job</h1>
      <p className="text-sm text-muted-foreground">{documentName}</p>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          This job could not be loaded. Check that you have access.
        </p>
      ) : !job ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading job…
        </p>
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-4 rounded-lg border p-4 text-sm">
            <dt>Status recorded by worker</dt>
            <dd>{redactionStatusLabel(job.status)}</dd>
            <dt>Last updated</dt>
            <dd>
              <time dateTime={job.updatedAt}>
                {new Date(job.updatedAt).toLocaleString()}
              </time>
            </dd>
            <dt>Redaction entries</dt>
            <dd>{job._count.redactions}</dd>
          </dl>
          <p className="rounded-lg bg-muted p-4 text-sm">
            {REDACTION_CREATION_UNAVAILABLE} This history does not verify the
            contents of the document.
          </p>
        </>
      )}
    </section>
  );
}
