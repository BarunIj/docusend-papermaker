import crypto from "crypto";

export interface ViewerEntitlementClaims {
  linkId: string;
  purchaseId: string;
  buyerEmail: string;
  exp: number;
}

export const PAYWALL_COOKIE_NAME = "docusend_paywall_access";
const DEFAULT_STRIPE_TOLERANCE_SECONDS = 300;

export function resolvePaywallSigningSecret(explicitSecret?: string): string {
  const secret =
    explicitSecret ??
    process.env.PAYWALL_TOKEN_SECRET ??
    process.env.NEXTAUTH_SECRET ??
    "";
  if (!secret || secret.trim().length < 16) {
    throw new Error(
      "PAYWALL_SIGNING_SECRET_MISSING: configure PAYWALL_TOKEN_SECRET or NEXTAUTH_SECRET (>= 16 chars)",
    );
  }
  return secret.trim();
}

export function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

export function timingSafeHexEqual(aHex: string, bHex: string): boolean {
  if (!aHex || !bHex || aHex.length !== bHex.length) {
    return false;
  }
  try {
    const aBuf = Buffer.from(aHex, "hex");
    const bBuf = Buffer.from(bHex, "hex");
    if (aBuf.length !== bBuf.length || aBuf.length === 0) {
      return false;
    }
    return crypto.timingSafeEqual(aBuf, bBuf);
  } catch {
    return false;
  }
}

export function signViewerEntitlementToken(
  claims: ViewerEntitlementClaims,
  secret?: string,
): string {
  const signingKey = resolvePaywallSigningSecret(secret);
  const payloadJson = JSON.stringify({
    linkId: claims.linkId,
    purchaseId: claims.purchaseId,
    buyerEmail: claims.buyerEmail.toLowerCase(),
    exp: claims.exp,
  });
  const payloadB64 = Buffer.from(payloadJson, "utf8").toString("base64url");
  const sigHex = crypto
    .createHmac("sha256", signingKey)
    .update(payloadB64, "utf8")
    .digest("hex");
  return `${payloadB64}.${sigHex}`;
}

export function verifyViewerEntitlementToken(
  token: string,
  expectedLinkId: string,
  nowMs: number = Date.now(),
  secret?: string,
): ViewerEntitlementClaims | null {
  if (!token || typeof token !== "string") {
    return null;
  }
  const dotIdx = token.indexOf(".");
  if (dotIdx <= 0 || dotIdx === token.length - 1) {
    return null;
  }
  const payloadB64 = token.slice(0, dotIdx);
  const sigHex = token.slice(dotIdx + 1);

  let signingKey: string;
  try {
    signingKey = resolvePaywallSigningSecret(secret);
  } catch {
    return null;
  }

  const expectedSig = crypto
    .createHmac("sha256", signingKey)
    .update(payloadB64, "utf8")
    .digest("hex");
  if (!timingSafeHexEqual(sigHex, expectedSig)) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(payloadB64, "base64url").toString("utf8"),
    ) as Partial<ViewerEntitlementClaims>;
    if (
      typeof parsed.linkId !== "string" ||
      typeof parsed.purchaseId !== "string" ||
      typeof parsed.buyerEmail !== "string" ||
      typeof parsed.exp !== "number"
    ) {
      return null;
    }
    if (parsed.linkId !== expectedLinkId) {
      return null;
    }
    if (Math.floor(nowMs / 1000) >= parsed.exp) {
      return null;
    }
    return {
      linkId: parsed.linkId,
      purchaseId: parsed.purchaseId,
      buyerEmail: parsed.buyerEmail,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

export function buildPaywallAccessCookie(
  token: string,
  maxAgeSeconds: number = 60 * 60 * 24 * 30,
): string {
  const safeMaxAge = Math.max(60, Math.floor(maxAgeSeconds));
  return `${PAYWALL_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${safeMaxAge}`;
}

export function extractCookieValue(
  cookieHeader: string | null | undefined,
  cookieName: string,
): string | null {
  if (!cookieHeader) {
    return null;
  }
  const parts = cookieHeader.split(";");
  for (let i = 0; i < parts.length; i++) {
    const item = parts[i].trim();
    const eq = item.indexOf("=");
    if (eq > 0 && item.slice(0, eq).trim() === cookieName) {
      try {
        return decodeURIComponent(item.slice(eq + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function verifyStripeWebhookSignature(
  rawBody: string,
  signatureHeader: string | null | undefined,
  webhookSecret: string | undefined,
  nowMs: number = Date.now(),
  toleranceSeconds: number = DEFAULT_STRIPE_TOLERANCE_SECONDS,
): { valid: boolean; reason?: string } {
  if (!webhookSecret || webhookSecret.trim().length < 8) {
    return { valid: false, reason: "STRIPE_WEBHOOK_SECRET_NOT_CONFIGURED" };
  }
  if (!signatureHeader) {
    return { valid: false, reason: "MISSING_STRIPE_SIGNATURE_HEADER" };
  }
  const parts = signatureHeader.split(",");
  let timestampStr = "";
  const v1Sigs: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const kv = parts[i].trim();
    const eq = kv.indexOf("=");
    if (eq <= 0) continue;
    const k = kv.slice(0, eq).trim();
    const v = kv.slice(eq + 1).trim();
    if (k === "t") timestampStr = v;
    if (k === "v1") v1Sigs.push(v);
  }
  const ts = Number(timestampStr);
  if (!Number.isFinite(ts) || ts <= 0 || v1Sigs.length === 0) {
    return { valid: false, reason: "MALFORMED_STRIPE_SIGNATURE_HEADER" };
  }
  const nowSec = Math.floor(nowMs / 1000);
  if (Math.abs(nowSec - ts) > toleranceSeconds) {
    return { valid: false, reason: "STRIPE_SIGNATURE_TIMESTAMP_OUT_OF_RANGE" };
  }

  const signedPayload = `${ts}.${rawBody}`;
  const expectedHex = crypto
    .createHmac("sha256", webhookSecret.trim())
    .update(signedPayload, "utf8")
    .digest("hex");

  for (let i = 0; i < v1Sigs.length; i++) {
    if (timingSafeHexEqual(v1Sigs[i], expectedHex)) {
      return { valid: true };
    }
  }
  return { valid: false, reason: "STRIPE_SIGNATURE_MISMATCH" };
}

export function verifyHmacSha256WebhookSignature(
  rawBody: string,
  signatureHeader: string | null | undefined,
  webhookSecret: string | undefined,
): { valid: boolean; reason?: string } {
  if (!webhookSecret || webhookSecret.trim().length < 8) {
    return { valid: false, reason: "WEBHOOK_SECRET_NOT_CONFIGURED" };
  }
  if (!signatureHeader) {
    return { valid: false, reason: "MISSING_WEBHOOK_SIGNATURE_HEADER" };
  }
  const cleaned = signatureHeader.trim().replace(/^sha256=/i, "");
  const expectedHex = crypto
    .createHmac("sha256", webhookSecret.trim())
    .update(rawBody, "utf8")
    .digest("hex");
  if (!timingSafeHexEqual(cleaned, expectedHex)) {
    return { valid: false, reason: "WEBHOOK_SIGNATURE_MISMATCH" };
  }
  return { valid: true };
}
