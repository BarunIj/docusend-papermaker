export type AgencyPortalRole = "OWNER" | "ADMIN" | "MANAGER" | "MEMBER";

export type AgencyPortalErrorCode =
  | "MISSING_SECRET"
  | "DNS_UNAVAILABLE"
  | "INVALID_INPUT"
  | "INVALID_HOSTNAME"
  | "INVALID_COLOR"
  | "INVALID_URL"
  | "INVALID_SLUG"
  | "PORTAL_CONFIG_NOT_FOUND"
  | "CUSTOM_DOMAIN_NOT_SET"
  | "DOMAIN_ALREADY_CLAIMED"
  | "VERSION_CONFLICT"
  | "WORKSPACE_SLUG_CONFLICT"
  | "DOMAIN_VERIFICATION_FAILED";

export class AgencyPortalError extends Error {
  public readonly httpStatus: number;
  public readonly code: AgencyPortalErrorCode;

  public constructor(
    httpStatus: number,
    code: AgencyPortalErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "AgencyPortalError";
    this.httpStatus = httpStatus;
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface AgencyPortalConfigRecord {
  id: string;
  teamId: string;
  agencyName: string;
  customDomain: string | null;
  domainVerified: boolean;
  verificationToken: string;
  hidePoweredBy: boolean;
  logoUrl: string | null;
  primaryColor: string;
  customSenderDomain: string | null;
  senderVerified: boolean;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface UpsertAgencyPortalConfigInput {
  agencyName: string;
  customDomain?: string | null;
  hidePoweredBy?: boolean;
  logoUrl?: string | null;
  primaryColor?: string;
  customSenderDomain?: string | null;
  expectedVersion?: number;
}

export interface VerifyCustomDomainInput {
  dnsRecords: readonly string[];
}

export interface VerifyCustomDomainResult {
  verified: boolean;
  expectedTxtRecord: string;
  config: AgencyPortalConfigRecord;
}

export interface AgencyClientWorkspaceRecord {
  id: string;
  agencyTeamId: string;
  clientName: string;
  slug: string;
  brandColor: string | null;
  customLogoUrl: string | null;
  active: boolean;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateClientWorkspaceInput {
  clientName: string;
  slug: string;
  brandColor?: string | null;
  customLogoUrl?: string | null;
  active?: boolean;
}
