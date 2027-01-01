export type GhostBuyerAlertStatus =
  | "OPEN"
  | "VPN_SUPPRESSED"
  | "ACKNOWLEDGED"
  | "DISMISSED"
  | "DEGRADED";

export interface GhostBuyerAlertRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  dataroomId: string;
  asnConfidence: number;
  alertLatencyMin: number;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface GhostBuyerCloudEvent<T = Record<string, unknown>> {
  specversion: "1.0";
  id: string;
  source: string;
  type: "com.signet.r35.executive_diligence_digest_ghost_buyer_alert.v1";
  time: string;
  datacontenttype: "application/json";
  subject: string;
  data: T;
}

export class GhostBuyerAlertError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode: number) {
    super(message);
    this.name = "GhostBuyerAlertError";
    this.code = code;
    this.statusCode = statusCode;
  }
}
