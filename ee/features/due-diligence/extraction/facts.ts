import { createHash } from "node:crypto";

import {
  type EvidenceReference,
  type ExtractedFact,
  FACT_KEYS,
  type SourceChunk,
  type SourceDocument,
} from "../types";

export function stableId(...parts: unknown[]): string {
  return createHash("sha256")
    .update(JSON.stringify(parts))
    .digest("hex")
    .slice(0, 32);
}

export function evidenceFor(
  source: SourceDocument,
  chunk: SourceChunk,
  quote = chunk.text,
): EvidenceReference {
  if (!quote || !chunk.text.includes(quote))
    throw new Error("Evidence must be an exact source excerpt");
  return {
    documentId: source.documentId,
    versionId: source.versionId,
    chunkId: chunk.id,
    quote: quote.slice(0, 2000),
    ...(chunk.page !== undefined && { page: chunk.page }),
    ...(chunk.sheet !== undefined && { sheet: chunk.sheet }),
    ...(chunk.cell !== undefined && { cell: chunk.cell }),
    ...(chunk.paragraph !== undefined && { paragraph: chunk.paragraph }),
    ...(chunk.ocr && { ocr: true }),
  };
}

export function validateEvidence(
  evidence: EvidenceReference,
  sources: SourceDocument[],
): boolean {
  const source = sources.find(
    (s) =>
      s.documentId === evidence.documentId &&
      s.versionId === evidence.versionId,
  );
  const chunk = source?.chunks.find((c) => c.id === evidence.chunkId);
  return Boolean(
    chunk &&
    evidence.quote.trim() &&
    chunk.text.includes(evidence.quote) &&
    ["page", "sheet", "cell", "paragraph", "ocr"].every(
      (key) =>
        evidence[key as keyof EvidenceReference] ===
        chunk[key as keyof SourceChunk],
    ),
  );
}

export function normalizeEntity(value: string): string {
  return value
    .normalize("NFKC")
    .toLocaleLowerCase("en-US")
    .replace(new RegExp("[^\\p{L}\\p{N}]+", "gu"), " ")
    .trim();
}

/** Preserve fiscal/calendar distinctions; do not equate Q1 with a full year. */
export function normalizePeriod(value: string): string | undefined {
  const text = value.trim().toUpperCase().replace(/\s+/g, " ");
  const quarter =
    text.match(/\bQ([1-4])\s*[-/]?\s*(20\d{2})\b/) ||
    text.match(/\b(20\d{2})\s*[-/]?\s*Q([1-4])\b/);
  if (quarter)
    return quarter[1].length === 1
      ? `${quarter[2]}-Q${quarter[1]}`
      : `${quarter[1]}-Q${quarter[2]}`;
  const explicitEnd = text.match(
    /(?:YEAR|PERIOD)\s+ENDED?\s+(\d{4}-\d{2}-\d{2})/,
  );
  if (explicitEnd) return `YEAR-END:${explicitEnd[1]}`;
  const fiscal = text.match(
    /\b(?:FY|FISCAL YEAR|FINANCIAL YEAR)\s*[-:]?\s*(20\d{2})\b/,
  );
  if (fiscal) return `FY${fiscal[1]}`;
  const calendar = text.match(/^(?:CALENDAR YEAR\s*)?(20\d{2})$/);
  if (calendar) return `CY${calendar[1]}`;
  return undefined;
}

export function normalizeDate(value: string): string | undefined {
  const iso = value.trim().match(/^(20\d{2})-(\d{2})-(\d{2})$/);
  if (!iso) return undefined;
  const date = new Date(`${value.trim()}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, 10) === value.trim()
    ? value.trim()
    : undefined;
}

export function parseAmount(
  input: string,
  context: { currency?: string; multiplier?: number } = {},
): { value: number; currency?: string } | undefined {
  const text = input.trim();
  // Reject ambiguous decimal/comma conventions rather than silently changing magnitude.
  const match = text.match(
    /^(?:(USD|EUR|GBP|INR|CAD|AUD|JPY|CHF|SGD|HKD)\s*)?([€£$₹¥]?)\s*(\(?-?\d[\d,]*(?:\.\d+)?\)?)\s*(thousand|million|billion|k|m|bn)?\s*(USD|EUR|GBP|INR|CAD|AUD|JPY|CHF|SGD|HKD)?$/i,
  );
  if (!match) return undefined;
  const numeric = match[3].replace(/[()]/g, "");
  if (numeric.includes(",") && !/^-?\d{1,3}(,\d{3})*(\.\d+)?$/.test(numeric))
    return undefined;
  const scales: Record<string, number> = {
    k: 1e3,
    thousand: 1e3,
    m: 1e6,
    million: 1e6,
    bn: 1e9,
    billion: 1e9,
  };
  const value =
    Number(numeric.replace(/,/g, "")) *
    (match[3].startsWith("(") ? -1 : 1) *
    (match[4] ? scales[match[4].toLowerCase()] : (context.multiplier ?? 1));
  if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER)
    return undefined;
  const symbolCurrency: Record<string, string> = {
    "€": "EUR",
    "£": "GBP",
    "₹": "INR",
  };
  if (match[1] && match[5] && match[1].toUpperCase() !== match[5].toUpperCase())
    return undefined;
  const currency = (
    match[1] ||
    match[5] ||
    context.currency ||
    symbolCurrency[match[2]]
  )?.toUpperCase();
  if (
    currency &&
    symbolCurrency[match[2]] &&
    currency !== symbolCurrency[match[2]]
  )
    return undefined;
  // Dollar and yen symbols alone cannot establish a currency.
  return { value, ...(currency && { currency }) };
}

const financialLabels: Record<string, "revenue" | "expenses" | "profit"> = {
  revenue: "revenue",
  "annual revenue": "revenue",
  "total revenue": "revenue",
  "net revenue": "revenue",
  arr: "revenue",
  "annual recurring revenue": "revenue",
  expenses: "expenses",
  "total expenses": "expenses",
  "operating expenses": "expenses",
  profit: "profit",
  "net profit": "profit",
  "gross profit": "profit",
  "operating profit": "profit",
};

/** Conservative local extraction. Unsupported prose is left for human/optional AI review. */
export function extractFacts(source: SourceDocument): ExtractedFact[] {
  const lines = source.chunks.flatMap((chunk) =>
    chunk.ocr
      ? []
      : chunk.text.split(/\r?\n/).map((text) => ({ text: text.trim(), chunk })),
  );
  const allText = lines.map((l) => l.text).join("\n");
  const companies = [
    ...new Set(
      [
        ...allText.matchAll(
          /(?:^|\n)\s*(?:Company(?: name)?|Legal entity|Entity)\s*[:=\t]\s*([^\n;|\t]{2,180})/gi,
        ),
      ].map((m) => m[1].trim()),
    ),
  ];
  const company = companies.length === 1 ? companies[0] : undefined;
  const periodValues = [
    ...new Set(
      [
        ...allText.matchAll(
          /(?:^|\n)\s*(?:Reporting period|Fiscal year|Financial year|Period)\s*[:=\t]\s*([^\n;|\t]+)/gi,
        ),
      ].map((m) => m[1]),
    ),
  ];
  const periodRaw = periodValues.length === 1 ? periodValues[0] : undefined;
  const period = periodRaw ? normalizePeriod(periodRaw) : undefined;
  const fiscalHeader = !period
    ? allText.match(/\bFY\s*(20\d{2})\b/i)?.[0]
    : undefined;
  const documentPeriod =
    period || (fiscalHeader ? normalizePeriod(fiscalHeader) : undefined);
  const currencies = [
    ...new Set(
      [
        ...allText.matchAll(
          /(?:^|\n)\s*Currency\s*[:=\t]\s*(USD|EUR|GBP|INR|CAD|AUD|JPY|CHF|SGD|HKD)\b/gi,
        ),
      ].map((m) => m[1].toUpperCase()),
    ),
  ];
  const currency = currencies.length === 1 ? currencies[0] : undefined;
  const unitsRaw = allText
    .match(
      /(?:^|\n)\s*(?:Units|Amounts in)\s*[:=\t]?\s*(thousands?|millions?|billions?)\b/i,
    )?.[1]
    ?.toLowerCase();
  const multiplier = unitsRaw?.startsWith("thousand")
    ? 1e3
    : unitsRaw?.startsWith("million")
      ? 1e6
      : unitsRaw?.startsWith("billion")
        ? 1e9
        : 1;
  const facts: ExtractedFact[] = [];
  const add = (
    chunk: SourceChunk,
    quote: string,
    fact: Omit<ExtractedFact, "id" | "confidence" | "evidence">,
  ) => {
    const evidence = evidenceFor(source, chunk, quote);
    facts.push({
      ...fact,
      id: stableId(
        source.documentId,
        source.versionId,
        chunk.id,
        fact.key,
        quote,
      ),
      confidence: 0.9,
      evidence,
    });
  };
  for (const { text, chunk } of lines) {
    const companyMatch = text.match(
      /^(?:Company(?: name)?|Legal entity|Entity)\s*[:=\t]\s*(.+)$/i,
    );
    if (companyMatch)
      add(chunk, text, {
        key: "company_name",
        value: companyMatch[1].trim(),
        entity: companyMatch[1].trim(),
        unit: "text",
      });
    const registration = text.match(
      /^(?:Registration (?:number|no\.?|ID)|Company (?:number|registration))\s*[:=\t]\s*([A-Z0-9\-/ ]{2,80})$/i,
    );
    if (registration)
      add(chunk, text, {
        key: "registration_number",
        value: registration[1].trim(),
        entity: company,
        unit: "text",
      });
    const periodMatch = text.match(
      /^(?:Reporting period|Period)\s*[:=\t]\s*(.+)$/i,
    );
    if (periodMatch && normalizePeriod(periodMatch[1]))
      add(chunk, text, {
        key: "reporting_period",
        value: normalizePeriod(periodMatch[1])!,
        entity: company,
        unit: "text",
      });
    const financial = text.match(
      /^(Annual recurring revenue|Annual revenue|Total revenue|Net revenue|Revenue|ARR|Operating expenses|Total expenses|Expenses|Net profit|Gross profit|Operating profit|Profit)\s*(?:\(([^)]+)\))?\s*[:=|\t]\s*(.+)$/i,
    );
    if (financial) {
      const label = financial[1].toLowerCase();
      const inlineContext = financial[2];
      const inlinePeriod = inlineContext
        ? normalizePeriod(inlineContext)
        : undefined;
      const inlineCurrency = inlineContext
        ?.match(/\b(USD|EUR|GBP|INR|CAD|AUD|JPY|CHF|SGD|HKD)\b/i)?.[1]
        ?.toUpperCase();
      const amount = parseAmount(financial[3], {
        currency: inlineCurrency || currency,
        multiplier,
      });
      if (amount)
        add(chunk, text, {
          key: financialLabels[label],
          value: amount.value,
          entity: company,
          period: inlinePeriod || documentPeriod,
          currency: amount.currency,
          unit: "amount",
          definition:
            label === "annual revenue" || label === "total revenue"
              ? "revenue"
              : label === "annual recurring revenue"
                ? "arr"
                : label,
        });
    }
    const ownership = text.match(
      /^Shareholder\s*[:=\t]\s*([^;|]+)\s*[;|]\s*Ownership\s*[:=\t]\s*(\d+(?:\.\d+)?)\s*%$/i,
    );
    if (ownership && Number(ownership[2]) <= 100) {
      add(chunk, text, {
        key: "shareholder",
        value: ownership[1].trim(),
        entity: company,
        period: documentPeriod,
        unit: "text",
      });
      add(chunk, text, {
        key: "ownership_percentage",
        value: Number(ownership[2]),
        entity: company,
        subject: ownership[1].trim(),
        period: documentPeriod,
        unit: "percent",
      });
    }
    const date = text.match(
      /^(Contract date|Effective date|Expiration date|Expiry date|Expires)\s*[:=\t]\s*(20\d{2}-\d{2}-\d{2})$/i,
    );
    if (date && normalizeDate(date[2]))
      add(chunk, text, {
        key: /expir/i.test(date[1]) ? "expiration_date" : "contract_date",
        value: date[2],
        entity: company,
        unit: "date",
        definition: date[1].toLowerCase(),
      });
    const signature = text.match(
      /^Signature status\s*[:=\t]\s*(unsigned|missing|signed|not required)$/i,
    );
    if (signature)
      add(chunk, text, {
        key: "signature_status",
        value: signature[1].toLowerCase(),
        entity: company,
        unit: "text",
      });
  }
  return [...new Map(facts.map((f) => [f.id, f])).values()];
}

/** Validate optional provider output against exact locatable source text; never trust a model citation. */
export function validateStructuredFacts(
  input: unknown,
  sources: SourceDocument[],
): ExtractedFact[] {
  if (!Array.isArray(input) || input.length > 20_000)
    throw new Error("Invalid structured fact list");
  const contexts = new Map<
    string,
    {
      sourceText: string;
      normalizedSource: string;
      localFacts: ExtractedFact[];
    }
  >();
  return input.map((candidate: unknown) => {
    if (!candidate || typeof candidate !== "object")
      throw new Error("Invalid fact");
    const f = candidate as ExtractedFact;
    if (
      !FACT_KEYS.includes(f.key) ||
      !["string", "number"].includes(typeof f.value) ||
      (typeof f.value === "string" &&
        (!f.value.trim() || f.value.length > 4000)) ||
      (typeof f.value === "number" && !Number.isFinite(f.value)) ||
      !Number.isFinite(f.confidence) ||
      f.confidence < 0 ||
      f.confidence > 1 ||
      !f.evidence ||
      f.evidence.ocr ||
      !validateEvidence(f.evidence, sources)
    )
      throw new Error("Unverified fact evidence");
    for (const key of [
      "entity",
      "subject",
      "period",
      "currency",
      "definition",
    ] as const) {
      if (
        f[key] !== undefined &&
        (typeof f[key] !== "string" || f[key]!.length > 500)
      )
        throw new Error("Invalid fact context");
    }
    if (f.unit && !["amount", "percent", "date", "text"].includes(f.unit))
      throw new Error("Invalid fact unit");
    if (f.currency && !/^[A-Z]{3}$/.test(f.currency))
      throw new Error("Invalid currency");
    const quote = f.evidence.quote;
    const source = sources.find(
      (s) =>
        s.documentId === f.evidence.documentId &&
        s.versionId === f.evidence.versionId,
    )!;
    const contextKey = `${source.documentId}:${source.versionId}`;
    let context = contexts.get(contextKey);
    if (!context) {
      const sourceText = source.chunks
        .filter((c) => !c.ocr)
        .map((c) => c.text)
        .join("\n");
      context = {
        sourceText,
        normalizedSource: normalizeEntity(sourceText),
        localFacts: extractFacts(source),
      };
      contexts.set(contextKey, context);
    }
    const { sourceText, normalizedSource, localFacts } = context;
    if (f.entity && !normalizedSource.includes(normalizeEntity(f.entity)))
      throw new Error("Unsupported fact entity");
    if (f.subject && !normalizedSource.includes(normalizeEntity(f.subject)))
      throw new Error("Unsupported fact subject");
    const currencySymbol = f.currency
      ? ({ EUR: "€", GBP: "£", INR: "₹" } as Record<string, string>)[f.currency]
      : undefined;
    if (
      f.currency &&
      !new RegExp(`\\b${f.currency}\\b`, "i").test(sourceText) &&
      !(currencySymbol && sourceText.includes(currencySymbol))
    )
      throw new Error("Unsupported fact currency");
    if (
      f.period &&
      !localFacts.some(
        (local) =>
          local.period === f.period ||
          (local.key === "reporting_period" && local.value === f.period),
      ) &&
      ![
        ...sourceText.matchAll(
          /\b(?:FY\s*20\d{2}|Q[1-4]\s*20\d{2}|20\d{2}\s*Q[1-4])\b/gi,
        ),
      ].some((m) => normalizePeriod(m[0]) === f.period)
    )
      throw new Error("Unsupported fact reporting period");
    if (typeof f.value === "number") {
      const numbers = [
        ...quote.matchAll(
          /(?:(?:USD|EUR|GBP|INR|CAD|AUD|JPY|CHF|SGD|HKD)\s*)?[€£$₹¥]?\s*\(?-?\d[\d,]*(?:\.\d+)?\)?\s*(?:thousand|million|billion|k|m|bn)?/gi,
        ),
      ].map((m) => parseAmount(m[0].trim(), { currency: f.currency })?.value);
      if (
        !numbers.some(
          (n) => n !== undefined && Math.abs(n - (f.value as number)) < 0.001,
        ) &&
        !localFacts.some(
          (local) =>
            local.key === f.key &&
            local.value === f.value &&
            local.evidence.chunkId === f.evidence.chunkId &&
            local.evidence.quote === quote,
        )
      )
        throw new Error("Fact value is absent from cited evidence");
    } else if (!normalizeEntity(quote).includes(normalizeEntity(f.value))) {
      throw new Error("Fact value is absent from cited evidence");
    }
    return {
      id: stableId(f.evidence, f.key, f.value),
      key: f.key,
      value: f.value,
      confidence: f.confidence,
      evidence: f.evidence,
      ...(f.entity !== undefined && { entity: f.entity }),
      ...(f.subject !== undefined && { subject: f.subject }),
      ...(f.period !== undefined && { period: f.period }),
      ...(f.currency !== undefined && { currency: f.currency }),
      ...(f.definition !== undefined && { definition: f.definition }),
      ...(f.unit !== undefined && { unit: f.unit }),
    };
  });
}
