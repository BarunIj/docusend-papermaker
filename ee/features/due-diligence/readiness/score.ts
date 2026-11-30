import {
  type AnalysisFinding,
  type ChecklistRequirement,
  REVIEW_LIMITATION,
  type ReadinessResult,
} from "../types";

export interface ReadinessInput {
  items: ChecklistRequirement[];
  findings: Pick<AnalysisFinding, "severity" | "status">[];
  documents?: { documentId: string; status?: string }[];
  /** Immutable required-item snapshot recorded when audit was created. */
  baselineRequiredIds?: string[];
}

export function calculateReadiness({
  items,
  findings,
  documents,
  baselineRequiredIds,
}: ReadinessInput): ReadinessResult {
  const applicable = items.filter(
    (i) =>
      i.required &&
      !(
        i.status === "NOT_APPLICABLE" &&
        i.exclusionApproved &&
        i.reviewReason?.trim()
      ),
  );
  // Deleted requirements remain in the denominator unless explicitly excluded by an authorized reviewer.
  const removedCount = (baselineRequiredIds || []).filter(
    (id) => !items.some((i) => i.id === id),
  ).length;
  // A legacy ID-only baseline cannot recover deleted weights. Use the allowed
  // maximum, conservatively, so deleting a high-weight missing item never helps.
  const denominator =
    applicable.reduce(
      (n, i) => n + Math.max(1, Math.min(10, Number(i.weight) || 1)),
      0,
    ) +
    removedCount * 10;
  const availableIds = documents
    ? new Set(
        documents
          .filter((d) => d.status === undefined || d.status === "COMPLETED")
          .map((d) => d.documentId),
      )
    : undefined;
  const hasDocument = (i: ChecklistRequirement) =>
    i.documentIds.length > 0 &&
    (!availableIds || i.documentIds.some((id) => availableIds.has(id)));
  const weighted = (test: (i: ChecklistRequirement) => boolean) =>
    applicable.reduce(
      (n, i) =>
        n + (test(i) ? Math.max(1, Math.min(10, Number(i.weight) || 1)) : 0),
      0,
    );
  const ratio = (n: number) => (denominator ? n / denominator : 0);
  const available = weighted((i) => hasDocument(i) && i.status !== "MISSING");
  const complete = weighted(
    (i) =>
      hasDocument(i) &&
      ["PRESENT", "VERIFIED", "VERIFIED_BY_REVIEWER"].includes(i.status),
  );
  const fresh = weighted(
    (i) =>
      hasDocument(i) &&
      ![
        "MISSING",
        "EXPIRED",
        "INCOMPLETE",
        "NEEDS_HUMAN_REVIEW",
        "INCONSISTENT",
        "NOT_APPLICABLE",
      ].includes(i.status),
  );
  const verified = weighted(
    (i) =>
      hasDocument(i) && ["VERIFIED", "VERIFIED_BY_REVIEWER"].includes(i.status),
  );
  const severityWeights: Record<string, number> = {
    CRITICAL: 20,
    HIGH: 10,
    MEDIUM: 5,
    LOW: 2,
    INFORMATIONAL: 0.5,
  };
  const open = findings.filter(
    (f) => !["RESOLVED", "DISMISSED"].includes(f.status || "OPEN"),
  );
  const findingPoints = denominator
    ? Math.max(
        0,
        20 - open.reduce((n, f) => n + (severityWeights[f.severity] ?? 5), 0),
      )
    : 0;
  const factors = [
    {
      key: "availability",
      label: "Required document availability",
      points: 40 * ratio(available),
      maximum: 40,
      explanation: `${available} of ${denominator} weighted requirements have current documents.`,
    },
    {
      key: "completion",
      label: "Checklist completeness",
      points: 20 * ratio(complete),
      maximum: 20,
      explanation:
        "Missing, incomplete, inconsistent and uncertain items receive no completion credit.",
    },
    {
      key: "findings",
      label: "Unresolved findings",
      points: findingPoints,
      maximum: 20,
      explanation: `${open.length} unresolved findings; stale findings still require review.`,
    },
    {
      key: "freshness",
      label: "Document freshness",
      points: 10 * ratio(fresh),
      maximum: 10,
      explanation:
        "Expired or uncertain required evidence receives no freshness credit.",
    },
    {
      key: "verification",
      label: "Human verification",
      points: 10 * ratio(verified),
      maximum: 10,
      explanation: "Only reviewer-verified items earn verification credit.",
    },
  ].map((f) => ({ ...f, points: Math.round(f.points * 100) / 100 }));
  return {
    score: denominator
      ? Math.round(
          Math.min(
            100,
            factors.reduce((n, f) => n + f.points, 0),
          ),
        )
      : 0,
    confidence: !denominator
      ? "INSUFFICIENT"
      : verified === denominator && open.length === 0
        ? "REVIEWED"
        : "PARTIAL",
    factors,
    requiredItems: applicable.length + removedCount,
    completedItems: applicable.filter(
      (i) =>
        hasDocument(i) &&
        ["PRESENT", "VERIFIED", "VERIFIED_BY_REVIEWER"].includes(i.status),
    ).length,
    limitation: REVIEW_LIMITATION,
  };
}
