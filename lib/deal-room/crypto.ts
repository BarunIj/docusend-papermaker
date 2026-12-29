import crypto from "node:crypto";

import { DealRoomError } from "./types";

export interface BuyerTokenPayload {
  dealRoomId: string;
  buyerEmail: string;
  exp: number;
}

function getSigningKey(secret?: string): string {
  const key =
    secret ||
    process.env.DEAL_ROOM_SIGNING_SECRET ||
    process.env.NEXTAUTH_SECRET;
  if (!key || key.length < 16) {
    throw new DealRoomError(
      500,
      "MISSING_SIGNING_SECRET",
      "Server signing secret is not configured.",
    );
  }
  return key;
}

export function createBuyerSessionToken(
  payload: BuyerTokenPayload,
  secret?: string,
): string {
  const key = getSigningKey(secret);
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const sig = crypto
    .createHmac("sha256", key)
    .update(encoded)
    .digest("base64url");
  return `${encoded}.${sig}`;
}

export function verifyBuyerSessionToken(
  token: string,
  secret?: string,
): BuyerTokenPayload {
  const key = getSigningKey(secret);
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new DealRoomError(
      401,
      "INVALID_BUYER_TOKEN",
      "Malformed buyer session token.",
    );
  }
  const [encoded, providedSig] = parts;
  const expectedSig = crypto
    .createHmac("sha256", key)
    .update(encoded)
    .digest("base64url");

  const providedBuf = Buffer.from(providedSig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    throw new DealRoomError(
      401,
      "INVALID_BUYER_TOKEN",
      "Buyer session token signature mismatch.",
    );
  }

  let parsed: BuyerTokenPayload;
  try {
    parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    throw new DealRoomError(
      401,
      "INVALID_BUYER_TOKEN",
      "Corrupt buyer session payload.",
    );
  }

  if (
    !parsed.dealRoomId ||
    !parsed.buyerEmail ||
    typeof parsed.exp !== "number" ||
    parsed.exp <= Date.now()
  ) {
    throw new DealRoomError(
      401,
      "EXPIRED_BUYER_TOKEN",
      "Buyer session token has expired.",
    );
  }
  return parsed;
}

export function verifyProviderCallbackSignature(
  rawBody: string,
  providedHexSignature: string,
  secret: string,
): boolean {
  if (!secret || !providedHexSignature) return false;
  const expectedHex = crypto
    .createHmac("sha256", secret)
    .update(rawBody, "utf8")
    .digest("hex");
  const cleanProvided = providedHexSignature.replace(/^sha256=/i, "").trim();
  const a = Buffer.from(cleanProvided, "utf8");
  const b = Buffer.from(expectedHex, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
