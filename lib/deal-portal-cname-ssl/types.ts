export type DealPortalSslStatus =
  "PENDING_DNS" | "ACTIVE_SSL" | "DNS_ERROR" | "REVOKED" | "DEGRADED";

export interface DealPortalCnameSslRecord {
  id: string;
  teamId: string;
  idempotencyKey: string;
  hostname: string;
  cnameTarget: string;
  tlsVersion: string;
  hstsEnabled: boolean;
  verifyLatencySec: number;
  status: string;
  version: number;
  auditChecksum: string;
  payloadJson: unknown;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface DealPortalCnameSslCloudEvent<T = Record<string, unknown>> {
  specversion: "1.0";
  id: string;
  source: string;
  type: "com.signet.r35.custom_white_label_deal_portal_cname_edge_ssl.v1";
  time: string;
  datacontenttype: "application/json";
  subject: string;
  data: T;
}

export class DealPortalCnameSslError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode: number) {
    super(message);
    this.name = "DealPortalCnameSslError";
    this.code = code;
    this.statusCode = statusCode;
  }
}
