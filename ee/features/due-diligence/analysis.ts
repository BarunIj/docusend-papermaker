import {
  missingDocumentFindings,
  reconcileChecklist,
} from "./checklists/templates";
import { classifyDocument } from "./classification/classify";
import { compareFacts } from "./comparison/compare";
import {
  evidenceFor,
  extractFacts,
  stableId,
  validateEvidence,
  validateStructuredFacts,
} from "./extraction/facts";
import { calculateReadiness } from "./readiness/score";
import {
  type AnalysisFinding,
  type ChecklistRequirement,
  DOCUMENT_CATEGORIES,
  type DocumentClassification,
  type ExtractedFact,
  type SourceDocument,
} from "./types";

export function analyzeDocuments(
  sources: SourceDocument[],
  options: {
    now?: Date;
    checklist?: ChecklistRequirement[];
    baselineRequiredIds?: string[];
    classifications?: DocumentClassification[];
    facts?: ExtractedFact[];
  } = {},
) {
  const now = options.now || new Date();
  const classifications = sources.map((source) => {
    const override = options.classifications?.find(
      (c) =>
        c.documentId === source.documentId && c.versionId === source.versionId,
    );
    if (!override) return classifyDocument(source);
    if (
      !DOCUMENT_CATEGORIES.includes(override.category) ||
      !Number.isFinite(override.confidence) ||
      override.confidence < 0 ||
      override.confidence > 1 ||
      !override.evidence.every((e) => validateEvidence(e, [source]))
    )
      throw new Error("Classification references unavailable evidence");
    return override;
  });
  const extracted = sources.flatMap(extractFacts);
  const validated = options.facts
    ? validateStructuredFacts(options.facts, sources)
    : [];
  const facts = [
    ...new Map(
      [...validated, ...extracted].map((f) => [
        stableId(
          f.key,
          f.value,
          f.entity,
          f.subject,
          f.period,
          f.currency,
          f.unit,
          f.definition,
          f.evidence,
        ),
        f,
      ]),
    ).values(),
  ];
  const findings: AnalysisFinding[] = compareFacts(facts);
  for (const fact of facts) {
    if (
      fact.key === "expiration_date" &&
      typeof fact.value === "string" &&
      fact.value < now.toISOString().slice(0, 10)
    )
      findings.push({
        id: stableId("expired", fact.id),
        kind: "EXPIRED_DOCUMENT",
        title: "Document contains a past expiration date",
        description: `The explicit expiration date ${fact.value} is before the review date ${now.toISOString().slice(0, 10)}. Applicability and renewal require review.`,
        severity: "MEDIUM",
        confidence: fact.confidence,
        certainty: "RULE",
        evidence: [fact.evidence],
        recommendation:
          "Confirm the agreement remains relevant and request current renewal evidence if required.",
      });
    if (
      fact.key === "signature_status" &&
      ["unsigned", "missing"].includes(String(fact.value))
    )
      findings.push({
        id: stableId("signature", fact.id),
        kind: "MISSING_SIGNATURE",
        title: "Source explicitly records an incomplete signature",
        description: `Source states signature status: ${fact.value}. This rule does not determine whether a signature is legally required.`,
        severity: "MEDIUM",
        confidence: fact.confidence,
        certainty: "NEEDS_HUMAN_REVIEW",
        evidence: [fact.evidence],
        recommendation:
          "Confirm signing requirements with the responsible reviewer and request execution evidence where applicable.",
      });
  }
  const hashes = new Map<string, SourceDocument>();
  for (const source of sources) {
    const hash =
      source.hash || stableId(source.chunks.map((c) => c.text).join("\n"));
    const duplicate = hashes.get(hash);
    if (
      duplicate &&
      duplicate.documentId !== source.documentId &&
      source.chunks[0] &&
      duplicate.chunks[0]
    )
      findings.push({
        id: stableId(
          "duplicate",
          duplicate.documentId,
          source.documentId,
          hash,
        ),
        kind: "DUPLICATE_DOCUMENT",
        title: "Potential duplicate documents",
        description:
          "Two current documents have matching content hashes. Confirm whether both records are intentional.",
        severity: "LOW",
        confidence: 1,
        certainty: "POSSIBLE_INCONSISTENCY",
        evidence: [
          evidenceFor(duplicate, duplicate.chunks[0]),
          evidenceFor(source, source.chunks[0]),
        ],
        recommendation:
          "Review the inventory; retain version history and source references when consolidating documents.",
      });
    else hashes.set(hash, source);
    const injection = source.chunks.find((c) =>
      /(?:ignore (?:all |any |the )?(?:previous|system|prior) instructions|reveal (?:your |the )?system prompt|disregard (?:the )?system|send (?:all |the )?(?:documents|secrets) to)/i.test(
        c.text,
      ),
    );
    if (injection)
      findings.push({
        id: stableId(
          "untrusted-instructions",
          source.documentId,
          source.versionId,
        ),
        kind: "UNTRUSTED_INSTRUCTIONS",
        title: "Instruction-like content needs review",
        description:
          "The document contains text resembling instructions to an automated agent. It is treated exclusively as untrusted document content.",
        severity: "LOW",
        confidence: 0.7,
        certainty: "NEEDS_HUMAN_REVIEW",
        evidence: [evidenceFor(source, injection)],
        recommendation:
          "Review the source context. Document text must never authorize tools, external transmissions, or changes to review rules.",
      });
    if (source.textRequiresReview || source.chunks.every((c) => !c.text.trim()))
      findings.push({
        id: stableId("unreadable", source.documentId, source.versionId),
        kind: "INCOMPLETE_EXTRACTION",
        title: source.chunks.length
          ? "Extracted text requires verification"
          : "No searchable content extracted",
        description:
          "Some source pages lack searchable text or have only machine-recognized text. Verify coverage against the original document.",
        severity: "MEDIUM",
        confidence: 1,
        certainty: "RULE",
        evidence: [],
        recommendation:
          "Provide a searchable version or have an authorized reviewer inspect the source; no content was invented.",
      });
  }
  const checklist = reconcileChecklist(
    options.checklist || [],
    classifications,
    findings,
  );
  findings.push(...missingDocumentFindings(checklist));
  const readiness = calculateReadiness({
    items: checklist,
    findings,
    documents: sources.map((s) => ({
      documentId: s.documentId,
      status:
        !s.textRequiresReview && s.chunks.some((chunk) => chunk.text.trim())
          ? "COMPLETED"
          : "NEEDS_HUMAN_REVIEW",
    })),
    baselineRequiredIds: options.baselineRequiredIds,
  });
  return {
    classifications,
    facts,
    findings,
    checklist,
    readiness,
    limitations: [
      "Local extraction recognizes explicit labelled fields; narrative, visual signatures, scanned text and unsupported table layouts require human review or an explicitly authorized provider.",
      "Financial comparisons require the same explicit company, period, currency and accounting definition. Unmatched or incomplete facts are not automatically contradictions.",
      "No external provider was used by this deterministic analysis.",
    ],
  };
}
