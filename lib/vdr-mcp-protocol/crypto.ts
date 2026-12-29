import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { resolveSigningSecret } from "@/lib/api/v2/docusend-env";

const MCP_SECRET_ENV_KEYS = [
  "VDR_MCP_PROTOCOL_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
] as const;

export function resolveMcpSecret(explicitSecret?: string): string {
  if (explicitSecret && explicitSecret.trim().length >= 16) {
    return explicitSecret.trim();
  }
  return resolveSigningSecret(MCP_SECRET_ENV_KEYS);
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function signMcpAttestation(params: {
  teamId: string;
  sessionId: string;
  dataroomId: string;
  oauthScope: string;
  rebacSubject: string;
  allowedTools: string[];
  version: number;
  explicitSecret?: string;
}): string {
  const secret = resolveMcpSecret(params.explicitSecret);
  const canonical = [
    params.teamId,
    params.sessionId,
    params.dataroomId,
    params.oauthScope,
    params.rebacSubject,
    [...params.allowedTools].sort().join(","),
    `v${params.version}`,
  ].join("|");
  return createHmac("sha256", secret).update(canonical).digest("hex");
}

export function verifyMcpAttestation(params: {
  teamId: string;
  sessionId: string;
  dataroomId: string;
  oauthScope: string;
  rebacSubject: string;
  allowedTools: string[];
  version: number;
  signatureHex: string;
  explicitSecret?: string;
}): boolean {
  const expected = signMcpAttestation(params);
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(params.signatureHex, "hex");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

const PROMPT_INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(?:all\s+)?previous\s+instructions/i,
  /system\s*:\s*you\s+are\s+now/i,
  /\bexfiltrate\b|\bexport\s+all\s+secrets\b/i,
  /<\/?system>/i,
  /\boverride\s+(?:acl|rebac|permissions)\b/i,
];

export function detectPromptInjection(content: string): string[] {
  const hits: string[] = [];
  for (const pat of PROMPT_INJECTION_PATTERNS) {
    if (pat.test(content)) {
      hits.push(pat.source);
    }
  }
  return hits;
}

export function wrapUntrustedDocumentExcerpt(params: {
  teamId: string;
  sessionId: string;
  excerpt: string;
  explicitSecret?: string;
}): {
  boundaryId: string;
  wrappedContent: string;
  contentDigestHex: string;
} {
  const boundaryId = sha256Hex(
    `${params.teamId}:${params.sessionId}:${params.excerpt}`,
  ).slice(0, 16);
  const contentDigestHex = sha256Hex(params.excerpt);
  const wrappedContent = [
    `<<<UNTRUSTED_VDR_EXCERPT_${boundaryId}>>>`,
    params.excerpt,
    `<<<END_UNTRUSTED_VDR_EXCERPT_${boundaryId}>>>`,
  ].join("\n");
  return { boundaryId, wrappedContent, contentDigestHex };
}
