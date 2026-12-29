export const MULTI_REGION_FEATURE_ID = "R35-F36" as const;

export const MULTI_REGION_EVENT_TYPE =
  "com.signet.r35.active_active_multi_region_geo_replication.v1" as const;

export const MULTI_REGION_EVENT_SOURCE =
  "urn:docusend:papermaker:r35-f36:multi-region" as const;

export const GLOBAL_TTFB_P95_SLA_MS = 80 as const;

export const REGIONAL_SHARD_STATUSES = [
  "ACTIVE_ACTIVE",
  "FAILOVER",
  "DRAINING",
  "DEGRADED",
] as const;

export type RegionalShardStatus = (typeof REGIONAL_SHARD_STATUSES)[number];

export const SUPPORTED_REGIONS = [
  "us-east-1",
  "us-west-2",
  "eu-west-1",
  "eu-central-1",
  "ap-south-1",
  "ap-northeast-1",
  "ap-southeast-1",
  "sa-east-1",
] as const;

export type SupportedRegion = (typeof SUPPORTED_REGIONS)[number];

export interface RegionalShardRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  homeRegion: string;
  replicaRegions: string[];
  ttfbP95Ms: number;
  status: RegionalShardStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateRegionalShardInput {
  teamId: string;
  idempotencyKey: string;
  homeRegion: SupportedRegion;
  replicaRegions: SupportedRegion[];
  ttfbP95Ms?: number;
  status?: RegionalShardStatus;
  payloadJson?: Record<string, unknown>;
}

export interface UpdateRegionalShardInput {
  id: string;
  teamId: string;
  expectedVersion: number;
  homeRegion?: SupportedRegion;
  replicaRegions?: SupportedRegion[];
  ttfbP95Ms?: number;
  status?: RegionalShardStatus;
  payloadJson?: Record<string, unknown>;
}

export interface DeleteRegionalShardInput {
  id: string;
  teamId: string;
  expectedVersion?: number;
}

export interface ListRegionalShardsFilter {
  teamId: string;
  homeRegion?: SupportedRegion;
  status?: RegionalShardStatus;
  limit?: number;
}

export class MultiRegionError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;
  public readonly retryAfterSec?: number;

  constructor(
    httpStatus: number,
    code: string,
    message: string,
    retryAfterSec?: number,
  ) {
    super(message);
    this.name = "MultiRegionError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}
