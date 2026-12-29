export type AgentRunStatus =
  "PLANNED" | "RUNNING" | "COMPLETED" | "ABORTED" | "DEGRADED";

export interface PlanGraphNode {
  id: string;
  action: string;
  dependsOn: string[];
}

export interface AutonomousAgentRunRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  goalSummary: string;
  maxSteps: number;
  stepsExecuted: number;
  spinUpMs: number;
  planGraphJson: unknown;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface AutonomousAgentCloudEvent<T = Record<string, unknown>> {
  specversion: "1.0";
  id: string;
  source: string;
  type: "com.signet.r35.self_optimizing_autonomous_domain_agent_v2.v1";
  time: string;
  datacontenttype: "application/json";
  subject: string;
  data: T;
}

export class AutonomousAgentError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode: number) {
    super(message);
    this.name = "AutonomousAgentError";
    this.code = code;
    this.statusCode = statusCode;
  }
}
