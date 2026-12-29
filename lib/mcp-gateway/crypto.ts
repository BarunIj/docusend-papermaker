import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { resolveSigningSecret } from "@/lib/api/v2/docusend-env";
import { capabilityTokenClaimsSchema, getToolDescriptor } from "./schema";
import type { McpCapabilityTokenClaims, McpToolName } from "./types";

export const MCP_SIGNING_SECRET_ENV_VARS = [
  "DOCUSEND_MCP_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

export function getMcpSigningSecret(): string {
  return resolveSigningSecret(MCP_SIGNING_SECRET_ENV_VARS);
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sortedKeys = Object.keys(record).sort();
    const result: Record<string, unknown> = {};
    for (const key of sortedKeys) {
      if (record[key] !== undefined) {
        result[key] = canonicalizeValue(record[key]);
      }
    }
    return result;
  }
  return value;
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalizeValue(value));
}

function computeHmacHex(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload, "utf8").digest("hex");
}

function constantTimeHexEqual(actualHex: string, expectedHex: string): boolean {
  const actualBuf = Buffer.from(actualHex, "utf8");
  const expectedBuf = Buffer.from(expectedHex, "utf8");
  if (actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(actualBuf, expectedBuf);
}

export function hashCapabilityToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function signCapabilityToken(claims: McpCapabilityTokenClaims): string {
  const validated = capabilityTokenClaimsSchema.parse(claims);
  const secret = getMcpSigningSecret();
  const encodedPayload = Buffer.from(canonicalJson(validated), "utf8").toString(
    "base64url",
  );
  const signature = computeHmacHex(encodedPayload, secret);
  return `${encodedPayload}.${signature}`;
}

export interface CapabilityTokenVerificationResult {
  valid: boolean;
  reason?: string;
  claims?: McpCapabilityTokenClaims;
  tokenHash: string;
}

export function verifyCapabilityToken(
  token: string,
  expectedTeamId: string,
  expectedToolName: McpToolName,
  nowMs = Date.now(),
): CapabilityTokenVerificationResult {
  const tokenHash = hashCapabilityToken(token);
  const secret = getMcpSigningSecret();

  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return {
      valid: false,
      reason: "Malformed capability token structure.",
      tokenHash,
    };
  }

  const [encodedPayload, providedSig] = parts;
  const expectedSig = computeHmacHex(encodedPayload, secret);
  if (!constantTimeHexEqual(expectedSig, providedSig)) {
    return {
      valid: false,
      reason: "Capability token HMAC-SHA256 signature mismatch.",
      tokenHash,
    };
  }

  let rawClaims: unknown;
  try {
    const decoded = Buffer.from(encodedPayload, "base64url").toString("utf8");
    rawClaims = JSON.parse(decoded);
  } catch {
    return {
      valid: false,
      reason: "Capability token payload is not valid JSON.",
      tokenHash,
    };
  }

  const parsed = capabilityTokenClaimsSchema.safeParse(rawClaims);
  if (!parsed.success) {
    return {
      valid: false,
      reason: "Capability token claims failed schema validation.",
      tokenHash,
    };
  }

  const claims = parsed.data;
  const nowSec = Math.floor(nowMs / 1000);
  if (claims.exp <= nowSec) {
    return {
      valid: false,
      reason: "Capability token has expired.",
      tokenHash,
    };
  }

  if (claims.teamId !== expectedTeamId) {
    return {
      valid: false,
      reason: "Capability token teamId does not match target team.",
      tokenHash,
    };
  }

  if (!claims.allowedTools.includes(expectedToolName)) {
    return {
      valid: false,
      reason: `Capability token does not authorize tool "${expectedToolName}".`,
      tokenHash,
    };
  }

  const descriptor = getToolDescriptor(expectedToolName);
  const missingScope = descriptor.requiredScopes.find(
    (scope) => !claims.scopes.includes(scope),
  );
  if (missingScope) {
    return {
      valid: false,
      reason: `Capability token is missing required scope "${missingScope}".`,
      tokenHash,
    };
  }

  return {
    valid: true,
    claims,
    tokenHash,
  };
}

export interface AuditChecksumInput {
  teamId: string;
  idempotencyKey: string;
  toolName: string;
  capabilityTokenHash: string;
  approvalStatus: string;
  status: string;
  version: number;
  payloadJson: Record<string, unknown>;
}

export function computeAuditChecksum(input: AuditChecksumInput): string {
  const secret = getMcpSigningSecret();
  return computeHmacHex(canonicalJson(input), secret);
}

export function verifyAuditChecksum(
  input: AuditChecksumInput,
  expectedChecksum: string,
): boolean {
  const actual = computeAuditChecksum(input);
  return constantTimeHexEqual(actual, expectedChecksum);
}
