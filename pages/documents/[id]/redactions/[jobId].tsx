import { useRouter } from "next/router";

import { RedactionWorkspace } from "@/ee/features/redaction/components/redaction-workspace";

import { useDocumentOverview } from "@/lib/swr/use-document-overview";

import AppLayout from "@/components/layouts/app";
import LoadingSpinner from "@/components/ui/loading-spinner";

export default function DocumentRedactionJobPage() {
  const router = useRouter();
  const { id, jobId } = router.query as { id?: string; jobId?: string };
  const { document: prismaDocument, loading, error } = useDocumentOverview();

  if (error) {
    return (
      <AppLayout>
        <p role="alert" className="p-6 text-sm text-destructive">
          The document could not be loaded. Check that you have access.
        </p>
      </AppLayout>
    );
  }

  if (!id || !jobId || loading || !prismaDocument) {
    return (
      <AppLayout>
        <div className="flex h-[calc(100vh-4rem)] items-center justify-center">
          <LoadingSpinner className="h-10 w-10" />
        </div>
      </AppLayout>
    );
  }

  return (
    <AppLayout>
      <RedactionWorkspace
        documentId={id}
        documentName={prismaDocument.name}
        jobId={jobId}
      />
    </AppLayout>
  );
}
