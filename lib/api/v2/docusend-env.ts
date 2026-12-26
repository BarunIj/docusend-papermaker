import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

export class EnvConfigError extends Error {
  public readonly httpStatus = 500;
  public readonly code = "ENV_CONFIG_ERROR";

  constructor(message: string) {
    super(message);
    this.name = "EnvConfigError";
  }
}

export function resolveSigningSecret(envVarNames: string[]): string {
  for (const name of envVarNames) {
    const value = process.env[name]?.trim();
    if (value && value.length >= 16) {
      return value;
    }
  }
  throw new EnvConfigError(
    `Missing required signing secret environment variable (checked: ${envVarNames.join(", ")}, minimum 16 chars).`,
  );
}

export function computeHmacSha256Hex(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload, "utf8").digest("hex");
}

export function verifyHmacSha256Hex(
  payload: string,
  expectedHex: string,
  secret: string,
): boolean {
  const actualHex = computeHmacSha256Hex(payload, secret);
  const a = Buffer.from(actualHex, "utf8");
  const b = Buffer.from(expectedHex, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export interface CloudEventEnvelope<TData = Record<string, unknown>> {
  specversion: "1.0";
  id: string;
  source: string;
  type: string;
  subject: string;
  time: string;
  datacontenttype: "application/json";
  data: TData;
}

export function createCloudEvent<TData = Record<string, unknown>>(params: {
  type: string;
  source: string;
  subject: string;
  data: TData;
}): CloudEventEnvelope<TData> {
  return {
    specversion: "1.0",
    id: randomUUID(),
    source: params.source,
    type: params.type,
    subject: params.subject,
    time: new Date().toISOString(),
    datacontenttype: "application/json",
    data: params.data,
  };
}

export interface SseProgressFrame {
  event: string;
  data: Record<string, unknown>;
}

export function createSseProgressResponse(
  frames: SseProgressFrame[],
  status = 200,
): Response {
  if (frames.some((frame) => !frame.event || /[\r\n]/.test(frame.event)))
    throw new TypeError("Invalid SSE event name");
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) {
        const chunk = `event: ${frame.event}\ndata: ${JSON.stringify(frame.data)}\n\n`;
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      connection: "keep-alive",
    },
  });
}

export class TenantSlidingWindowCircuitBreaker {
  private readonly failuresByTenant = new Map<string, number[]>();
  private readonly openUntilByTenant = new Map<string, number>();

  constructor(
    private readonly failureThreshold = 5,
    private readonly windowMs = 30_000,
    private readonly openDurationMs = 15_000,
  ) {}

  isOpen(teamId: string, nowMs = Date.now()): boolean {
    const openUntil = this.openUntilByTenant.get(teamId) ?? 0;
    if (openUntil > nowMs) return true;
    if (openUntil > 0 && openUntil <= nowMs) {
      this.openUntilByTenant.delete(teamId);
    }
    return false;
  }

  recordFailure(teamId: string, nowMs = Date.now()): boolean {
    const cutoff = nowMs - this.windowMs;
    const recent = (this.failuresByTenant.get(teamId) ?? []).filter(
      (ts) => ts >= cutoff,
    );
    recent.push(nowMs);
    this.failuresByTenant.set(teamId, recent);
    if (recent.length >= this.failureThreshold) {
      this.openUntilByTenant.set(teamId, nowMs + this.openDurationMs);
      return true;
    }
    return false;
  }

  recordSuccess(teamId: string): void {
    this.failuresByTenant.delete(teamId);
    this.openUntilByTenant.delete(teamId);
  }

  reset(teamId?: string): void {
    if (teamId) {
      this.failuresByTenant.delete(teamId);
      this.openUntilByTenant.delete(teamId);
    } else {
      this.failuresByTenant.clear();
      this.openUntilByTenant.clear();
    }
  }
}

export class TenantTokenBucketRateLimiter {
  private readonly buckets = new Map<
    string,
    { tokens: number; lastRefillMs: number }
  >();

  constructor(
    private readonly capacity = 60,
    private readonly refillPerSecond = 1,
  ) {}

  consume(
    teamId: string,
    cost = 1,
    nowMs = Date.now(),
  ): { allowed: boolean; remaining: number; retryAfterSec: number } {
    if (
      !Number.isFinite(cost) ||
      cost <= 0 ||
      cost > this.capacity ||
      !(this.refillPerSecond > 0)
    )
      throw new RangeError("Invalid token bucket parameters");
    const existing = this.buckets.get(teamId) ?? {
      tokens: this.capacity,
      lastRefillMs: nowMs,
    };
    nowMs = Math.max(existing.lastRefillMs, nowMs);
    const elapsedSec = Math.max(0, (nowMs - existing.lastRefillMs) / 1000);
    const refilled = Math.min(
      this.capacity,
      existing.tokens + elapsedSec * this.refillPerSecond,
    );
    if (refilled < cost) {
      this.buckets.set(teamId, { tokens: refilled, lastRefillMs: nowMs });
      const deficit = cost - refilled;
      return {
        allowed: false,
        remaining: Math.floor(refilled),
        retryAfterSec: Math.max(1, Math.ceil(deficit / this.refillPerSecond)),
      };
    }
    const nextTokens = refilled - cost;
    this.buckets.set(teamId, { tokens: nextTokens, lastRefillMs: nowMs });
    return {
      allowed: true,
      remaining: Math.floor(nextTokens),
      retryAfterSec: 0,
    };
  }

  reset(teamId?: string): void {
    if (teamId) {
      this.buckets.delete(teamId);
    } else {
      this.buckets.clear();
    }
  }
}
