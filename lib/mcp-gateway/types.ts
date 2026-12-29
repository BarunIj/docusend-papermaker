import type { CloudEventEnvelope } from "@/lib/api/v2/docusend-env";

export type McpApprovalStatus =
  "PENDING_APPROVAL" | "APPROVED" | "REJECTED" | "EXECUTED";

export type McpApprovalAction = "APPROVE" | "REJECT" | "EXECUTE";

export type McpToolName =
  | "document.read"
  | "document.export"
  | "dataroom.grant_access"
  | "envelope.send"
  | "audit.query";

export interface McpToolSchemaDescriptor {
  name: McpToolName;
  version: string;
  description: string;
  requiresHumanApproval: boolean;
  requiredScopes: string[];
  inputSchema: Record<string, unknown>;
}

export interface McpCapabilityTokenClaims {
  teamId: string;
  sub: string;
  allowedTools: McpToolName[];
  scopes: string[];
  iat: number;
  exp: number;
  jti: string;
}

export interface McpInvocationPayload {
  args: Record<string, unknown>;
  reason?: string;
  capabilitySubject: string;
  capabilityScopes: string[];
  capabilityJti: string;
  reviewerUserId?: string;
  reviewerNote?: string;
  reviewedAt?: string;
  executedByUserId?: string;
  executedAt?: string;
  executionResult?: Record<string, unknown>;
}

export interface McpToolInvocationRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  toolName: McpToolName;
  capabilityTokenHash: string;
  approvalStatus: McpApprovalStatus;
  status: McpApprovalStatus;
  version: number;
  auditChecksum: string;
  payloadJson: McpInvocationPayload;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateMcpInvocationInput {
  teamId: string;
  idempotencyKey: string;
  toolName: McpToolName;
  args: Record<string, unknown>;
  capabilityToken: string;
  reason?: string;
}

export interface TransitionMcpApprovalInput {
  teamId: string;
  id: string;
  expectedVersion: number;
  action: McpApprovalAction;
  reviewerNote?: string;
}

export interface DeleteMcpInvocationInput {
  teamId: string;
  id: string;
  expectedVersion?: number;
}

export interface ListMcpInvocationsFilter {
  status?: McpApprovalStatus;
  toolName?: McpToolName;
  limit?: number;
}

export interface McpGatewayEventData {
  action:
    | "INVOCATION_CREATED"
    | "INVOCATION_REPLAYED"
    | "INVOCATION_APPROVED"
    | "INVOCATION_REJECTED"
    | "INVOCATION_EXECUTED"
    | "INVOCATION_DELETED";
  invocationId: string;
  teamId: string;
  toolName: McpToolName;
  approvalStatus: McpApprovalStatus;
  status: McpApprovalStatus;
  version: number;
  actorUserId: string;
  auditChecksum: string;
}

export type McpGatewayCloudEvent = CloudEventEnvelope<McpGatewayEventData>;

export interface McpOperationResult {
  invocation: McpToolInvocationRecord;
  idempotentReplay: boolean;
  event: McpGatewayCloudEvent;
}

export interface McpDeleteResult {
  deletedId: string;
  teamId: string;
  event: McpGatewayCloudEvent;
}

export class McpGatewayError extends Error {
  public readonly httpStatus: number;
  public readonly code: string;
  public readonly details?: Record<string, unknown>;
  public readonly retryAfterSec?: number;

  constructor(
    httpStatus: number,
    code: string,
    message: string,
    options?: { details?: Record<string, unknown>; retryAfterSec?: number },
  ) {
    super(message);
    this.name = "McpGatewayError";
    this.httpStatus = httpStatus;
    this.code = code;
    this.details = options?.details;
    this.retryAfterSec = options?.retryAfterSec;
  }
}
