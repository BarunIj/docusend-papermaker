import {
  evidenceFor,
  extractFacts,
  normalizeEntity,
  stableId,
} from "../extraction/facts";
import {
  type AnalysisFinding,
  type ExtractedFact,
  type SourceDocument,
} from "../types";

const monetaryKeys = new Set(["revenue", "expenses", "profit"]);

/** Match only explicit semantic context. Missing context is never guessed. */
export function factComparisonKey(f: ExtractedFact): string | undefined {
  if (!f.entity?.trim()) return undefined;
  const entity = normalizeEntity(f.entity);
  if (monetaryKeys.has(f.key)) {
    if (!f.period || !f.currency || f.unit !== "amount") return undefined;
    return JSON.stringify([
      f.key,
      entity,
      f.period,
      f.currency,
      f.definition || f.key,
    ]);
  }
  if (f.key === "ownership_percentage") {
    if (!f.subject || !f.period || f.unit !== "percent") return undefined;
    return JSON.stringify([
      f.key,
      entity,
      normalizeEntity(f.subject),
      f.period,
    ]);
  }
  if (f.key === "registration_number") return JSON.stringify([f.key, entity]);
  // Different contracts may legitimately contain different dates or names.
  return undefined;
}

export function compareFacts(
  facts: ExtractedFact[],
  options: { relativeTolerance?: number; maximumFindings?: number } = {},
): AnalysisFinding[] {
  const groups = new Map<string, Map<string, ExtractedFact[]>>();
  for (const fact of facts) {
    const key = factComparisonKey(fact);
    if (!key) continue;
    let values = groups.get(key);
    if (!values) groups.set(key, (values = new Map()));
    const value = JSON.stringify(fact.value);
    const matches = values.get(value);
    if (!matches) {
      if (values.size < 50) values.set(value, [fact]);
    } else if (
      matches.length < 2 &&
      matches[0].evidence.documentId !== fact.evidence.documentId
    ) {
      matches.push(fact);
    }
  }
  const findings: AnalysisFinding[] = [];
  const seen = new Set<string>();
  const tolerance = Math.min(
    0.1,
    Math.max(0, options.relativeTolerance ?? 0.001),
  );
  const maximum = Math.min(1000, Math.max(1, options.maximumFindings ?? 200));
  for (const group of groups.values()) {
    // Keep an alternate citation when a value appears in more than one document.
    const representatives = Array.from(group.values());
    for (let a = 0; a < representatives.length; a++)
      for (let b = a + 1; b < representatives.length; b++) {
        const leftOptions = representatives[a];
        const rightOptions = representatives[b];
        const left =
          leftOptions[0].evidence.documentId ===
            rightOptions[0].evidence.documentId && leftOptions[1]
            ? leftOptions[1]
            : leftOptions[0];
        const right = rightOptions.find(
          (fact) => fact.evidence.documentId !== left.evidence.documentId,
        );
        if (!right) continue;
        const isNumber =
          typeof left.value === "number" && typeof right.value === "number";
        const differs = isNumber
          ? Math.abs((left.value as number) - (right.value as number)) >
            Math.max(
              0.01,
              Math.max(
                Math.abs(left.value as number),
                Math.abs(right.value as number),
              ) * tolerance,
            )
          : normalizeEntity(String(left.value)) !==
            normalizeEntity(String(right.value));
        if (!differs) continue;
        const id = stableId("conflict", ...[left.id, right.id].sort());
        if (seen.has(id)) continue;
        seen.add(id);
        findings.push({
          id,
          kind: "CONFLICTING_FACTS",
          title: `Potential ${left.key.replace(/_/g, " ")} discrepancy`,
          description: `${left.entity}: ${String(left.value)} versus ${String(right.value)}${left.currency ? ` ${left.currency}` : ""}${left.period ? ` for ${left.period}` : ""}. Both records use the same explicit company, reporting context and definition.`,
          severity:
            monetaryKeys.has(left.key) || left.key === "ownership_percentage"
              ? "HIGH"
              : "MEDIUM",
          confidence: Math.min(left.confidence, right.confidence),
          certainty: "POSSIBLE_INCONSISTENCY",
          evidence: [left.evidence, right.evidence],
          recommendation:
            "Review both source excerpts, accounting definitions, periods, currencies and units with the document owner before deciding whether a correction is required.",
        });
        if (findings.length >= maximum) return findings;
      }
  }
  return findings;
}

export interface VersionChange {
  kind: "ADDED" | "REMOVED" | "FIGURE_CHANGED" | "DATE_CHANGED";
  before?: { text: string; evidence: ReturnType<typeof evidenceFor> };
  after?: { text: string; evidence: ReturnType<typeof evidenceFor> };
}

export function compareVersions(
  previous: SourceDocument,
  next: SourceDocument,
): {
  documentId: string;
  previousVersionId: string;
  nextVersionId: string;
  changes: VersionChange[];
  truncated: boolean;
} {
  if (
    previous.documentId !== next.documentId ||
    previous.versionId === next.versionId
  )
    throw new Error(
      "Comparison requires distinct immutable versions of the same document",
    );
  const before = previous.chunks.flatMap((chunk) =>
    chunk.text
      .split(/\r?\n/)
      .filter((l) => l.trim())
      .map((text) => ({ text, evidence: evidenceFor(previous, chunk, text) })),
  );
  const after = next.chunks.flatMap((chunk) =>
    chunk.text
      .split(/\r?\n/)
      .filter((l) => l.trim())
      .map((text) => ({ text, evidence: evidenceFor(next, chunk, text) })),
  );
  const canonical = (v: string) => v.replace(/\s+/g, " ").trim();
  const beforeSet = new Set(before.map((l) => canonical(l.text)));
  const afterSet = new Set(after.map((l) => canonical(l.text)));
  const changes: VersionChange[] = [
    ...before
      .filter((l) => !afterSet.has(canonical(l.text)))
      .map((l) => ({ kind: "REMOVED" as const, before: l })),
    ...after
      .filter((l) => !beforeSet.has(canonical(l.text)))
      .map((l) => ({ kind: "ADDED" as const, after: l })),
  ];
  const comparableFacts = (document: SourceDocument) => {
    const index = new Map<string, ExtractedFact | null>();
    for (const fact of extractFacts(document)) {
      if (typeof fact.value !== "number" && fact.unit !== "date") continue;
      const context = JSON.stringify([
        fact.key,
        fact.definition,
        fact.entity,
        fact.subject,
        fact.period,
        fact.currency,
        fact.unit,
      ]);
      const prior = index.get(context);
      if (prior === undefined) index.set(context, fact);
      else if (prior?.value !== fact.value) index.set(context, null);
    }
    return index;
  };
  const newFacts = comparableFacts(next);
  for (const [context, oldFact] of comparableFacts(previous)) {
    const newFact = newFacts.get(context);
    if (oldFact && newFact && newFact.value !== oldFact.value)
      changes.push({
        kind: oldFact.unit === "date" ? "DATE_CHANGED" : "FIGURE_CHANGED",
        before: { text: oldFact.evidence.quote, evidence: oldFact.evidence },
        after: { text: newFact.evidence.quote, evidence: newFact.evidence },
      });
  }
  return {
    documentId: next.documentId,
    previousVersionId: previous.versionId,
    nextVersionId: next.versionId,
    changes: changes.slice(0, 2000),
    truncated: changes.length > 2000,
  };
}

export function findingHasCurrentEvidence(
  finding: AnalysisFinding,
  currentVersions: Record<string, string>,
): boolean {
  return finding.evidence.every(
    (e) => currentVersions[e.documentId] === e.versionId,
  );
}
