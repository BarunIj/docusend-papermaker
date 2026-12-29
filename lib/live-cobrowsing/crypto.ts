import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { resolveSigningSecret } from "@/lib/api/v2/docusend-env";

export const LIVE_COBROWSING_SECRET_ENV_VARS = [
  "LIVE_COBROWSING_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

export function getLiveCobrowsingSigningSecret(): string {
  return resolveSigningSecret(LIVE_COBROWSING_SECRET_ENV_VARS);
}

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

export function hmacSha256Hex(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload, "utf8").digest("hex");
}

export function safeCompareHex(
  actualHex: string,
  expectedHex: string,
): boolean {
  const actualBuf = Buffer.from(actualHex, "utf8");
  const expectedBuf = Buffer.from(expectedHex, "utf8");
  if (actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(actualBuf, expectedBuf);
}

export function generateOpaqueId(prefix?: string): string {
  const id = randomUUID();
  return prefix ? `${prefix}_${id}` : id;
}

export function canonicalizeForHash(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value !== "object") return JSON.stringify(value);
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeForHash(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(
    ([a], [b]) => a.localeCompare(b),
  );
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalizeForHash(v)}`)
    .join(",")}}`;
}

export function signSessionState(
  state: {
    id: string;
    teamId: string;
    documentId: string;
    status: string;
    currentPage: number;
    pointerX: number;
    pointerY: number;
    reconnectSequence: number;
    version: number;
  },
  secret = getLiveCobrowsingSigningSecret(),
): string {
  const payload = canonicalizeForHash({
    id: state.id,
    teamId: state.teamId,
    documentId: state.documentId,
    status: state.status,
    currentPage: state.currentPage,
    pointerX: state.pointerX,
    pointerY: state.pointerY,
    reconnectSequence: state.reconnectSequence,
    version: state.version,
  });
  return hmacSha256Hex(payload, secret);
}

export function verifySessionStateSignature(
  state: {
    id: string;
    teamId: string;
    documentId: string;
    status: string;
    currentPage: number;
    pointerX: number;
    pointerY: number;
    reconnectSequence: number;
    version: number;
  },
  signature: string,
  secret = getLiveCobrowsingSigningSecret(),
): boolean {
  const expected = signSessionState(state, secret);
  return safeCompareHex(signature, expected);
}

export function computeUsageEventHash(params: {
  teamId: string;
  sessionId: string | null;
  actorId: string;
  eventType: string;
  units: number;
  idempotencyKey: string;
  metadataJson: unknown;
}): string {
  return sha256Hex(
    canonicalizeForHash({
      teamId: params.teamId,
      sessionId: params.sessionId,
      actorId: params.actorId,
      eventType: params.eventType,
      units: params.units,
      idempotencyKey: params.idempotencyKey,
      metadataJson: params.metadataJson,
    }),
  );
}
