import type { CloudEventEnvelope } from "@/lib/api/v2/docusend-env";

export type WebWorkspaceStatus =
  "ACTIVE" | "STANDALONE" | "DEGRADED" | "ARCHIVED";

export const WEB_WORKSPACE_EVENT_TYPE =
  "com.signet.r35.standalone_web_application.v1" as const;

export const WEB_WORKSPACE_FEATURE_ID = "R35-F38" as const;

export const WEB_WORKSPACE_LCP_SLA_MS = 1200 as const;

export const WEB_WORKSPACE_EVENT_SOURCE =
  "/api/v2/docusend_papermaker/web-workspace" as const;

export interface WebWorkspaceSessionRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  userId: string;
  prefsJson: Record<string, unknown>;
  onboardingDone: boolean;
  lcpMs: number;
  status: WebWorkspaceStatus;
  version: number;
  auditChecksum: string;
  payloadJson: Record<string, unknown>;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateWebWorkspaceInput {
  teamId: string;
  idempotencyKey: string;
  userId: string;
  prefsJson?: Record<string, unknown>;
  onboardingDone?: boolean;
  lcpMs?: number;
  status?: WebWorkspaceStatus;
  payloadJson?: Record<string, unknown>;
  createdByUserId: string;
}

export interface UpdateWebWorkspaceInput {
  teamId: string;
  id: string;
  expectedVersion: number;
  prefsJson?: Record<string, unknown>;
  onboardingDone?: boolean;
  lcpMs?: number;
  status?: WebWorkspaceStatus;
  payloadJson?: Record<string, unknown>;
  updatedByUserId: string;
}

export interface DeleteWebWorkspaceInput {
  teamId: string;
  id: string;
}

export interface LcpSlaEvaluation {
  lcpMs: number;
  thresholdMs: number;
  withinSla: boolean;
  rating: "GOOD" | "DEGRADED";
}

export interface WebWorkspaceEventData {
  featureId: typeof WEB_WORKSPACE_FEATURE_ID;
  action: "CREATED" | "UPDATED" | "DELETED";
  sessionId: string;
  teamId: string;
  userId: string;
  status: WebWorkspaceStatus;
  version: number;
  onboardingDone: boolean;
  lcpMs: number;
  lcpWithinSla: boolean;
  auditChecksum: string;
}

export type WebWorkspaceCloudEvent = CloudEventEnvelope<WebWorkspaceEventData>;

export interface WebWorkspaceMutationResult {
  session: WebWorkspaceSessionRecord;
  event: WebWorkspaceCloudEvent;
  sla: LcpSlaEvaluation;
  idempotentReplay: boolean;
}

export interface WebWorkspaceDeleteResult {
  deleted: boolean;
  id: string;
  teamId: string;
  event: WebWorkspaceCloudEvent;
}

export interface WebWorkspaceListResult {
  sessions: WebWorkspaceSessionRecord[];
  degraded: boolean;
  slaThresholdMs: number;
}
