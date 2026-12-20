import type { CloudEventEnvelope } from "@/lib/api/v2/docusend-env";

export const FEATURE_ID = "R35-F32" as const;

export const EVENT_TYPE =
  "com.signet.r35.sandboxed_plugin_marketplace_hook_runtime.v1" as const;

export const EVENT_SOURCE =
  "/api/v2/docusend_papermaker/plugin-runtime" as const;

export const COLD_START_SLA_MS = 20 as const;

export const ALLOWED_CAPABILITIES = [
  "document.read",
  "webhook.emit",
  "watermark.render",
  "analytics.read",
] as const;

export const DISALLOWED_CAPABILITIES = [
  "fs.write",
  "net.raw",
  "env.read",
] as const;

export const EXTENSION_STATUSES = [
  "ENABLED",
  "DISABLED",
  "SUSPENDED",
  "DEGRADED",
] as const;

export type AllowedCapability = (typeof ALLOWED_CAPABILITIES)[number];
export type DisallowedCapability = (typeof DISALLOWED_CAPABILITIES)[number];
export type ExtensionStatus = (typeof EXTENSION_STATUSES)[number];

export interface InstalledExtensionRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  pluginKey: string;
  hookPoint: string;
  capabilitiesJson: AllowedCapability[];
  coldStartMs: number;
  status: ExtensionStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateExtensionRecordData {
  teamId: string;
  idempotencyKey: string;
  pluginKey: string;
  hookPoint: string;
  capabilitiesJson: AllowedCapability[];
  coldStartMs: number;
  status: ExtensionStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateExtensionRecordData {
  hookPoint?: string;
  capabilitiesJson?: AllowedCapability[];
  coldStartMs?: number;
  status?: ExtensionStatus;
  auditChecksum: string;
  payloadJson?: Record<string, unknown>;
}

export interface ListExtensionsFilter {
  teamId: string;
  pluginKey?: string;
  status?: ExtensionStatus;
  limit?: number;
}

export interface ExtensionEventPayload {
  featureId: typeof FEATURE_ID;
  action: "installed" | "replayed" | "updated" | "deleted";
  extensionId: string;
  teamId: string;
  pluginKey: string;
  hookPoint: string;
  status: ExtensionStatus;
  version: number;
  coldStartMs: number;
  coldStartSlaBreached: boolean;
  auditChecksum: string;
  actorUserId: string;
}

export interface ExtensionMutationResult {
  record: InstalledExtensionRecord;
  event: CloudEventEnvelope<ExtensionEventPayload>;
  idempotentReplay: boolean;
  coldStartSlaBreached: boolean;
}

export interface ExtensionDeleteResult {
  deleted: true;
  id: string;
  teamId: string;
  event: CloudEventEnvelope<ExtensionEventPayload>;
}

export class PluginRuntimeError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;
  public readonly details?: Record<string, unknown>;
  public readonly retryAfterSec?: number;

  constructor(
    httpStatus: number,
    code: string,
    message: string,
    options?: {
      details?: Record<string, unknown>;
      retryAfterSec?: number;
    },
  ) {
    super(message);
    this.name = "PluginRuntimeError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.details = options?.details;
    this.retryAfterSec = options?.retryAfterSec;
  }
}
