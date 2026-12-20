import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import {
  EnvConfigError,
  resolveSigningSecret,
} from "@/lib/api/v2/docusend-env";

export const PITCH_PUBLISH_SECRET_ENV_VARS = [
  "PITCH_PUBLISH_SECRET",
  "DOCUSEND_SIGNING_SECRET",
  "NEXTAUTH_SECRET",
];

export { EnvConfigError };

export function resolvePitchPublishSecret(
  envVarNames: string[] = PITCH_PUBLISH_SECRET_ENV_VARS,
): string {
  return resolveSigningSecret(envVarNames);
}

export function generatePipelineUuid(): string {
  return randomUUID();
}

export function computeBundleChecksumHex(bundlePayload: string): string {
  return createHash("sha256").update(bundlePayload, "utf8").digest("hex");
}

export function buildRevisionSigningPayload(params: {
  teamId: string;
  dataroomId: string;
  linkSlug: string;
  revision: number;
  bundleChecksumHex: string;
  action: string;
}): string {
  return JSON.stringify({
    teamId: params.teamId,
    dataroomId: params.dataroomId,
    linkSlug: params.linkSlug,
    revision: params.revision,
    bundleChecksumHex: params.bundleChecksumHex,
    action: params.action,
  });
}

export function signRevisionEnvelope(
  params: {
    teamId: string;
    dataroomId: string;
    linkSlug: string;
    revision: number;
    bundleChecksumHex: string;
    action: string;
  },
  secret: string,
): string {
  const payload = buildRevisionSigningPayload(params);
  return createHmac("sha256", secret).update(payload, "utf8").digest("hex");
}

export function verifyRevisionSignature(
  params: {
    teamId: string;
    dataroomId: string;
    linkSlug: string;
    revision: number;
    bundleChecksumHex: string;
    action: string;
  },
  expectedHex: string,
  secret: string,
): boolean {
  const actualHex = signRevisionEnvelope(params, secret);
  const actualBuf = Buffer.from(actualHex, "utf8");
  const expectedBuf = Buffer.from(expectedHex, "utf8");
  if (actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(actualBuf, expectedBuf);
}

export function computeUsageEventHash(params: {
  teamId: string;
  pipelineId: string | null;
  actorId: string;
  eventType: string;
  units: number;
  idempotencyKey: string;
  timestampIso: string;
  metadataJson: Record<string, unknown>;
}): string {
  const canonical = JSON.stringify({
    teamId: params.teamId,
    pipelineId: params.pipelineId,
    actorId: params.actorId,
    eventType: params.eventType,
    units: params.units,
    idempotencyKey: params.idempotencyKey,
    timestampIso: params.timestampIso,
    metadataJson: params.metadataJson,
  });
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

export function normalizeLinkSlug(
  title: string,
  preferredSlug?: string,
): string {
  const raw = (preferredSlug && preferredSlug.trim()) || title.trim();
  const base = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);

  if (base.length >= 3) {
    return base;
  }
  const suffix = createHash("sha256")
    .update(raw || "pitch", "utf8")
    .digest("hex")
    .slice(0, 8);
  return `pitch-${suffix}`;
}

export function buildR38TeaserSummary(params: {
  title: string;
  sourceTool: string;
  revision: number;
  bundleChecksumHex: string;
  teaserHighlight?: string;
}): string {
  const shortChecksum = params.bundleChecksumHex.slice(0, 12);
  const cleanTitle = params.title.trim().slice(0, 120);
  const highlight = params.teaserHighlight?.trim().slice(0, 200);
  const base = `[R38] ${cleanTitle} · Rev ${params.revision} (${params.sourceTool}) · sha256:${shortChecksum}`;
  return highlight ? `${base} — ${highlight}` : base;
}
