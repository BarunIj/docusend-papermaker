import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import {
  EnvConfigError,
  computeHmacSha256Hex,
  resolveSigningSecret,
  verifyHmacSha256Hex,
} from "@/lib/api/v2/docusend-env";
import {
  EMBEDDED_BI_FEATURE_ID,
  MAX_JWT_TTL_SECONDS,
  MIN_JWT_TTL_SECONDS,
  type EmbedJwtClaims,
  type EmbedJwtHeader,
  type MintedEmbedToken,
  type ReportScheduleStatus,
  type VerifyEmbedTokenResult,
} from "./types";

export const EMBEDDED_BI_SIGNING_SECRET_ENV_VARS = [
  "DOCUSEND_EMBEDDED_BI_SIGNING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

export function resolveEmbeddedBiSigningSecret(
  secretOverride?: string,
): string {
  if (secretOverride !== undefined) {
    const trimmed = secretOverride.trim();
    if (trimmed.length < 16) {
      throw new EnvConfigError(
        "Provided embedded BI signing secret must be at least 16 characters.",
      );
    }
    return trimmed;
  }
  return resolveSigningSecret(EMBEDDED_BI_SIGNING_SECRET_ENV_VARS);
}

export function hashEmbedToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  return buf
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function base64UrlDecode(input: string): Buffer {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const padLength = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(normalized + "=".repeat(padLength), "base64");
}

function canonicalizeValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(
    ([a], [b]) => a.localeCompare(b),
  );
  const sorted: Record<string, unknown> = {};
  for (const [key, val] of entries) {
    sorted[key] = canonicalizeValue(val);
  }
  return sorted;
}

function buildAuditChecksumPayload(fields: {
  teamId: string;
  idempotencyKey: string;
  dashboardSlug: string;
  cronExpression: string;
  jwtTtlSeconds: number;
  embedTokenHash: string;
  status: ReportScheduleStatus;
  version: number;
  payloadJson: Record<string, unknown>;
}): string {
  return JSON.stringify(
    canonicalizeValue({
      featureId: EMBEDDED_BI_FEATURE_ID,
      teamId: fields.teamId,
      idempotencyKey: fields.idempotencyKey,
      dashboardSlug: fields.dashboardSlug,
      cronExpression: fields.cronExpression,
      jwtTtlSeconds: fields.jwtTtlSeconds,
      embedTokenHash: fields.embedTokenHash,
      status: fields.status,
      version: fields.version,
      payloadJson: fields.payloadJson,
    }),
  );
}

export function computeAuditChecksum(
  fields: {
    teamId: string;
    idempotencyKey: string;
    dashboardSlug: string;
    cronExpression: string;
    jwtTtlSeconds: number;
    embedTokenHash: string;
    status: ReportScheduleStatus;
    version: number;
    payloadJson: Record<string, unknown>;
  },
  secretOverride?: string,
): string {
  const secret = resolveEmbeddedBiSigningSecret(secretOverride);
  return computeHmacSha256Hex(buildAuditChecksumPayload(fields), secret);
}

export function verifyAuditChecksum(
  fields: {
    teamId: string;
    idempotencyKey: string;
    dashboardSlug: string;
    cronExpression: string;
    jwtTtlSeconds: number;
    embedTokenHash: string;
    status: ReportScheduleStatus;
    version: number;
    payloadJson: Record<string, unknown>;
  },
  expectedChecksum: string,
  secretOverride?: string,
): boolean {
  const secret = resolveEmbeddedBiSigningSecret(secretOverride);
  return verifyHmacSha256Hex(
    buildAuditChecksumPayload(fields),
    expectedChecksum,
    secret,
  );
}

export interface MintEmbedJwtParams {
  teamId: string;
  userId: string;
  scheduleId: string;
  dashboardSlug: string;
  ttlSeconds: number;
  nowMs?: number;
  secret?: string;
}

export function mintEmbedJwt(params: MintEmbedJwtParams): MintedEmbedToken {
  if (
    !Number.isInteger(params.ttlSeconds) ||
    params.ttlSeconds < MIN_JWT_TTL_SECONDS ||
    params.ttlSeconds > MAX_JWT_TTL_SECONDS
  ) {
    throw new RangeError(
      `ttlSeconds must be an integer between ${MIN_JWT_TTL_SECONDS} and ${MAX_JWT_TTL_SECONDS}.`,
    );
  }

  const secret = resolveEmbeddedBiSigningSecret(params.secret);
  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  const expSec = nowSec + params.ttlSeconds;

  const header: EmbedJwtHeader = {
    alg: "HS256",
    typ: "JWT",
  };

  const claims: EmbedJwtClaims = {
    iss: "docusend-papermaker",
    aud: "embedded-bi",
    sub: params.userId,
    tid: params.teamId,
    sid: params.scheduleId,
    slug: params.dashboardSlug,
    jti: randomUUID(),
    iat: nowSec,
    exp: expSec,
    fid: EMBEDDED_BI_FEATURE_ID,
  };

  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedClaims = base64UrlEncode(JSON.stringify(claims));
  const signingInput = `${encodedHeader}.${encodedClaims}`;
  const signatureDigest = createHmac("sha256", secret)
    .update(signingInput, "utf8")
    .digest();
  const encodedSignature = base64UrlEncode(signatureDigest);
  const token = `${signingInput}.${encodedSignature}`;

  return {
    token,
    tokenHash: hashEmbedToken(token),
    claims,
    expiresAt: new Date(expSec * 1000).toISOString(),
  };
}

export interface VerifyEmbedJwtParams {
  token: string;
  expectedTeamId?: string;
  expectedDashboardSlug?: string;
  nowMs?: number;
  secret?: string;
}

export function verifyEmbedJwt(
  params: VerifyEmbedJwtParams,
): VerifyEmbedTokenResult {
  const parts = params.token.trim().split(".");
  if (parts.length !== 3 || parts.some((p) => p.length === 0)) {
    return { valid: false, reason: "MALFORMED_TOKEN" };
  }

  const [encodedHeader, encodedClaims, encodedSignature] = parts;

  let parsedHeader: Partial<EmbedJwtHeader>;
  let parsedClaims: Partial<EmbedJwtClaims>;
  try {
    parsedHeader = JSON.parse(
      base64UrlDecode(encodedHeader).toString("utf8"),
    ) as Partial<EmbedJwtHeader>;
    parsedClaims = JSON.parse(
      base64UrlDecode(encodedClaims).toString("utf8"),
    ) as Partial<EmbedJwtClaims>;
  } catch {
    return { valid: false, reason: "MALFORMED_TOKEN" };
  }

  if (parsedHeader.alg !== "HS256" || parsedHeader.typ !== "JWT") {
    return { valid: false, reason: "UNSUPPORTED_ALGORITHM" };
  }

  const secret = resolveEmbeddedBiSigningSecret(params.secret);
  const signingInput = `${encodedHeader}.${encodedClaims}`;
  const expectedSig = base64UrlEncode(
    createHmac("sha256", secret).update(signingInput, "utf8").digest(),
  );

  const actualBuf = Buffer.from(encodedSignature, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (
    actualBuf.length !== expectedBuf.length ||
    !timingSafeEqual(actualBuf, expectedBuf)
  ) {
    return { valid: false, reason: "INVALID_SIGNATURE" };
  }

  if (
    parsedClaims.iss !== "docusend-papermaker" ||
    parsedClaims.aud !== "embedded-bi" ||
    parsedClaims.fid !== EMBEDDED_BI_FEATURE_ID ||
    typeof parsedClaims.sub !== "string" ||
    typeof parsedClaims.tid !== "string" ||
    typeof parsedClaims.sid !== "string" ||
    typeof parsedClaims.slug !== "string" ||
    typeof parsedClaims.jti !== "string" ||
    typeof parsedClaims.iat !== "number" ||
    typeof parsedClaims.exp !== "number"
  ) {
    return { valid: false, reason: "INVALID_CLAIMS" };
  }

  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  if (nowSec >= parsedClaims.exp) {
    return { valid: false, reason: "TOKEN_EXPIRED" };
  }

  if (
    params.expectedTeamId !== undefined &&
    parsedClaims.tid !== params.expectedTeamId
  ) {
    return { valid: false, reason: "TEAM_MISMATCH" };
  }

  if (
    params.expectedDashboardSlug !== undefined &&
    parsedClaims.slug !== params.expectedDashboardSlug
  ) {
    return { valid: false, reason: "SLUG_MISMATCH" };
  }

  return {
    valid: true,
    claims: parsedClaims as EmbedJwtClaims,
  };
}
