export const FEATURE_ID = "R35-F62" as const;

export const EVENT_TYPE =
  "com.signet.r35.interactive_cad_3d_code_repo_sandboxed_previewer.v1" as const;

export const EVENT_SOURCE =
  "/api/v2/docusend_papermaker/sandboxed-asset-previewer" as const;

export const MAX_ASSET_SIZE_BYTES = 50 * 1024 * 1024; // 50 MB
export const INLINE_SIZE_THRESHOLD_BYTES = 5 * 1024 * 1024; // 5 MB
export const LOAD_SLA_MS = 3_000;
export const MAX_ESTIMATED_LOAD_MS = 2_950;

export const ASSET_KINDS = ["CAD_STEP", "MESH_3D", "CODE_REPO"] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

export const PREVIEW_STATUSES = [
  "READY",
  "TILED",
  "REVOKED",
  "DEGRADED",
] as const;
export type PreviewStatus = (typeof PREVIEW_STATUSES)[number];

export type TileStrategy =
  "INLINE" | "CAD_BREP_TILE" | "MESH_TILE" | "AST_TILE";

export interface PreviewLoadPlan {
  assetKind: AssetKind;
  sizeBytes: number;
  estimatedLoadMs: number;
  readOnlyWatermark: true;
  zeroClone: true;
  tiled: boolean;
  tileCount: number;
  tileSizeBytes: number;
  strategy: TileStrategy;
  initialStatus: "READY" | "TILED";
}

export interface SandboxedAssetPreviewRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  assetId: string;
  assetKind: AssetKind;
  sizeBytes: number;
  estimatedLoadMs: number;
  readOnlyWatermark: boolean;
  status: PreviewStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreatePreviewInput {
  teamId: string;
  idempotencyKey: string;
  assetId: string;
  assetKind: AssetKind;
  sizeBytes: number;
  readOnlyWatermark?: boolean;
  payloadJson?: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdatePreviewStatusInput {
  teamId: string;
  id: string;
  status: PreviewStatus;
  expectedVersion: number;
  payloadJson?: Record<string, unknown>;
}

export interface DeletePreviewInput {
  teamId: string;
  id: string;
}

export class PreviewServiceError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;
  public readonly retryAfterSec?: number;

  constructor(
    httpStatus: number,
    code: string,
    message: string,
    options?: { retryAfterSec?: number },
  ) {
    super(message);
    this.name = "PreviewServiceError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSec = options?.retryAfterSec;
  }
}
