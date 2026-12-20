export type PerfBenchmarkStatus =
  "ACTIVE" | "VERIFIED" | "REGRESSED" | "DEGRADED";

export type CacheStrategy =
  | "SINGLEFLIGHT_LRU"
  | "EDGE_STALE_WHILE_REVALIDATE"
  | "REDIS_READ_THROUGH"
  | "STREAMING_CHUNKED";

export interface PerfBenchmarkRunRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  routeKey: string;
  cacheStrategy: string;
  baselineP95Ms: number;
  optimizedP95Ms: number;
  reductionPct: number;
  cacheHitRatio: number;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface PerfBenchmarkCloudEvent<T = Record<string, unknown>> {
  specversion: "1.0";
  id: string;
  source: string;
  type: "com.signet.r35.edge_caching_streaming_latency_optimization.v1";
  time: string;
  datacontenttype: "application/json";
  subject: string;
  data: T;
}

export class PerfBenchmarkError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode: number) {
    super(message);
    this.name = "PerfBenchmarkError";
    this.code = code;
    this.statusCode = statusCode;
  }
}
