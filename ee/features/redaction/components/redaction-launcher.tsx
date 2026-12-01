import { useState } from "react";

import { useFeatureFlags } from "@/lib/hooks/use-feature-flags";

import { Button } from "@/components/ui/button";

import { RedactionJobsDialog } from "./redaction-jobs-dialog";

export function RedactionLauncher({
  documentId,
  documentName,
  documentType,
}: {
  documentId: string;
  documentName: string;
  documentType?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const { isFeatureEnabled } = useFeatureFlags();
  if (documentType !== "pdf" || !isFeatureEnabled("redaction")) return null;

  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        Redactions
      </Button>
      {open && (
        <RedactionJobsDialog
          open={open}
          onOpenChange={setOpen}
          documentId={documentId}
          documentName={documentName}
        />
      )}
    </>
  );
}
