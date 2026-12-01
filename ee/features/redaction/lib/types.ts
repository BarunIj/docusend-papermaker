export const REDACTION_CREATION_UNAVAILABLE =
  "This deployment does not have a PDF redaction worker. You can view previous jobs, but you cannot start or apply a redaction here.";

export interface RedactionJobSummary {
  id: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  _count: { redactions: number };
}

export interface RedactionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  documentId: string;
  documentName: string;
}

const labels: Record<string, string> = {
  PENDING: "Queued",
  DETECTING: "Detecting",
  REVIEW: "Awaiting review",
  APPLYING: "Applying",
  APPLIED: "Applied",
  FAILED: "Failed",
};

export function redactionStatusLabel(status: string) {
  return Object.hasOwn(labels, status) ? labels[status] : "Unknown";
}
