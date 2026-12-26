import { resolveTxt } from "node:dns/promises";

import {
  createDnsVerificationToken,
  createPendingVerificationToken,
  validateHostname,
  verifyDnsTxtRecord,
} from "./domain-verifier";
import {
  type AgencyPortalRepository,
  PrismaAgencyPortalRepository,
} from "./prisma-repository";
import {
  type AgencyClientWorkspaceRecord,
  type AgencyPortalConfigRecord,
  AgencyPortalError,
  type CreateClientWorkspaceInput,
  type UpsertAgencyPortalConfigInput,
  type VerifyCustomDomainResult,
} from "./types";

const HEX_COLOR_PATTERN = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const WORKSPACE_SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const DEFAULT_PRIMARY_COLOR = "#111827";

export interface AgencyPortalServiceOptions {
  repository?: AgencyPortalRepository;
  verificationSecret?: string;
}

function assertNonEmptyTeamId(teamId: string): string {
  if (typeof teamId !== "string" || teamId.trim().length === 0) {
    throw new AgencyPortalError(
      400,
      "INVALID_INPUT",
      "A valid teamId is required.",
    );
  }
  return teamId.trim();
}

function validateColor(
  rawColor: string | null | undefined,
  fallback: string | null,
): string | null {
  if (rawColor === undefined) {
    return fallback;
  }
  if (rawColor === null || rawColor.trim().length === 0) {
    return null;
  }
  const trimmed = rawColor.trim();
  if (!HEX_COLOR_PATTERN.test(trimmed)) {
    throw new AgencyPortalError(
      400,
      "INVALID_COLOR",
      "Color must be a valid 3-digit or 6-digit hex code (e.g. #111827).",
    );
  }
  return trimmed;
}

function validateHttpsUrl(rawUrl: string | null | undefined): string | null {
  if (rawUrl === undefined || rawUrl === null) {
    return null;
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AgencyPortalError(
      400,
      "INVALID_URL",
      "Logo URL must be a valid HTTPS URL.",
    );
  }
  if (parsed.protocol !== "https:") {
    throw new AgencyPortalError(
      400,
      "INVALID_URL",
      "Logo URL must use the https:// protocol.",
    );
  }
  return parsed.toString();
}

function validateWorkspaceSlug(rawSlug: string): string {
  if (typeof rawSlug !== "string") {
    throw new AgencyPortalError(
      400,
      "INVALID_SLUG",
      "Workspace slug must be a string.",
    );
  }
  const normalized = rawSlug.trim().toLowerCase();
  if (!WORKSPACE_SLUG_PATTERN.test(normalized)) {
    throw new AgencyPortalError(
      400,
      "INVALID_SLUG",
      "Workspace slug must contain lowercase letters, numbers, or hyphens (2-63 characters, no leading/trailing hyphens).",
    );
  }
  return normalized;
}

function isUniqueConstraintError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const maybeCode = (error as { code?: unknown }).code;
  return maybeCode === "P2002";
}

export class AgencyPortalService {
  private readonly repository: AgencyPortalRepository;
  private readonly verificationSecret?: string;

  public constructor(options: AgencyPortalServiceOptions = {}) {
    this.repository = options.repository ?? new PrismaAgencyPortalRepository();
    this.verificationSecret = options.verificationSecret;
  }

  public async getPortalConfig(
    teamId: string,
  ): Promise<AgencyPortalConfigRecord | null> {
    const cleanTeamId = assertNonEmptyTeamId(teamId);
    return this.repository.findConfigByTeamId(cleanTeamId);
  }

  public async upsertPortalConfig(
    teamId: string,
    input: UpsertAgencyPortalConfigInput,
  ): Promise<AgencyPortalConfigRecord> {
    const cleanTeamId = assertNonEmptyTeamId(teamId);

    if (
      typeof input.agencyName !== "string" ||
      input.agencyName.trim().length === 0 ||
      input.agencyName.trim().length > 120
    ) {
      throw new AgencyPortalError(
        400,
        "INVALID_INPUT",
        "Agency name is required and must be 120 characters or fewer.",
      );
    }

    const agencyName = input.agencyName.trim();
    const existing = await this.repository.findConfigByTeamId(cleanTeamId);

    const normalizedCustomDomain =
      input.customDomain === undefined
        ? existing
          ? existing.customDomain
          : null
        : input.customDomain === null || input.customDomain.trim().length === 0
          ? null
          : validateHostname(input.customDomain);

    const normalizedSenderDomain =
      input.customSenderDomain === undefined
        ? existing
          ? existing.customSenderDomain
          : null
        : input.customSenderDomain === null ||
            input.customSenderDomain.trim().length === 0
          ? null
          : validateHostname(input.customSenderDomain);

    const normalizedLogoUrl =
      input.logoUrl === undefined
        ? existing
          ? existing.logoUrl
          : null
        : validateHttpsUrl(input.logoUrl);

    const validatedPrimaryColor = validateColor(
      input.primaryColor,
      existing ? existing.primaryColor : DEFAULT_PRIMARY_COLOR,
    );
    const primaryColor = validatedPrimaryColor ?? DEFAULT_PRIMARY_COLOR;

    if (normalizedCustomDomain !== null) {
      const claimed = await this.repository.findConfigByCustomDomain(
        normalizedCustomDomain,
      );
      if (claimed !== null && claimed.teamId !== cleanTeamId) {
        throw new AgencyPortalError(
          409,
          "DOMAIN_ALREADY_CLAIMED",
          `Custom domain "${normalizedCustomDomain}" is already claimed by another agency.`,
        );
      }
    }

    if (existing === null) {
      if (input.expectedVersion !== undefined && input.expectedVersion !== 0) {
        throw new AgencyPortalError(
          409,
          "VERSION_CONFLICT",
          "Portal configuration version mismatch during creation.",
        );
      }

      const verificationToken =
        normalizedCustomDomain !== null
          ? createDnsVerificationToken(
              cleanTeamId,
              normalizedCustomDomain,
              this.verificationSecret,
            )
          : createPendingVerificationToken(
              cleanTeamId,
              this.verificationSecret,
            );

      try {
        return await this.repository.createConfig({
          teamId: cleanTeamId,
          agencyName,
          customDomain: normalizedCustomDomain,
          domainVerified: false,
          verificationToken,
          hidePoweredBy: Boolean(input.hidePoweredBy),
          logoUrl: normalizedLogoUrl,
          primaryColor,
          customSenderDomain: normalizedSenderDomain,
          senderVerified: false,
        });
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          throw new AgencyPortalError(
            409,
            "DOMAIN_ALREADY_CLAIMED",
            "A conflicting portal configuration or custom domain already exists.",
          );
        }
        throw error;
      }
    }

    if (
      input.expectedVersion !== undefined &&
      input.expectedVersion !== existing.version
    ) {
      throw new AgencyPortalError(
        409,
        "VERSION_CONFLICT",
        `Stale portal configuration version: expected ${input.expectedVersion}, current is ${existing.version}.`,
      );
    }

    const expectedVersionToLock =
      input.expectedVersion !== undefined
        ? input.expectedVersion
        : existing.version;

    const domainChanged = normalizedCustomDomain !== existing.customDomain;
    const senderDomainChanged =
      normalizedSenderDomain !== existing.customSenderDomain;

    const nextVerificationToken = domainChanged
      ? normalizedCustomDomain !== null
        ? createDnsVerificationToken(
            cleanTeamId,
            normalizedCustomDomain,
            this.verificationSecret,
          )
        : createPendingVerificationToken(cleanTeamId, this.verificationSecret)
      : existing.verificationToken;

    const nextDomainVerified = domainChanged ? false : existing.domainVerified;
    const nextSenderVerified = senderDomainChanged
      ? false
      : existing.senderVerified;
    const nextHidePoweredBy =
      input.hidePoweredBy !== undefined
        ? Boolean(input.hidePoweredBy)
        : existing.hidePoweredBy;

    const updated = await this.repository.updateConfigWithVersion(
      cleanTeamId,
      expectedVersionToLock,
      {
        agencyName,
        customDomain: normalizedCustomDomain,
        domainVerified: nextDomainVerified,
        verificationToken: nextVerificationToken,
        hidePoweredBy: nextHidePoweredBy,
        logoUrl: normalizedLogoUrl,
        primaryColor,
        customSenderDomain: normalizedSenderDomain,
        senderVerified: nextSenderVerified,
      },
    );

    if (updated === null) {
      throw new AgencyPortalError(
        409,
        "VERSION_CONFLICT",
        "Portal configuration was modified concurrently. Refresh and retry.",
      );
    }

    return updated;
  }

  public async verifyCustomDomain(
    teamId: string,
    dnsRecords?: readonly string[],
  ): Promise<VerifyCustomDomainResult> {
    const cleanTeamId = assertNonEmptyTeamId(teamId);
    const existing = await this.repository.findConfigByTeamId(cleanTeamId);

    if (existing === null) {
      throw new AgencyPortalError(
        404,
        "PORTAL_CONFIG_NOT_FOUND",
        "Agency portal configuration was not found for this team.",
      );
    }

    if (existing.customDomain === null) {
      throw new AgencyPortalError(
        400,
        "CUSTOM_DOMAIN_NOT_SET",
        "Configure a custom domain before running DNS TXT verification.",
      );
    }

    if (!dnsRecords) {
      try {
        dnsRecords = (await resolveTxt(existing.customDomain)).map((chunks) =>
          chunks.join(""),
        );
      } catch (error) {
        if (
          !["ENODATA", "ENOTFOUND"].includes(
            (error as NodeJS.ErrnoException).code ?? "",
          )
        ) {
          throw new AgencyPortalError(
            503,
            "DNS_UNAVAILABLE",
            "DNS lookup failed. Please retry.",
          );
        }
        dnsRecords = [];
      }
    }
    const isVerified = verifyDnsTxtRecord(
      existing.verificationToken,
      dnsRecords,
    );

    if (!isVerified) {
      return {
        verified: false,
        expectedTxtRecord: existing.verificationToken,
        config: existing,
      };
    }

    if (existing.domainVerified) {
      return {
        verified: true,
        expectedTxtRecord: existing.verificationToken,
        config: existing,
      };
    }

    const updated = await this.repository.updateConfigWithVersion(
      cleanTeamId,
      existing.version,
      {
        domainVerified: true,
      },
    );

    if (updated === null) {
      throw new AgencyPortalError(
        409,
        "VERSION_CONFLICT",
        "Portal configuration changed during domain verification. Retry verification.",
      );
    }

    return {
      verified: true,
      expectedTxtRecord: updated.verificationToken,
      config: updated,
    };
  }

  public async listClientWorkspaces(
    agencyTeamId: string,
  ): Promise<AgencyClientWorkspaceRecord[]> {
    const cleanTeamId = assertNonEmptyTeamId(agencyTeamId);
    return this.repository.listWorkspacesByAgencyTeamId(cleanTeamId);
  }

  public async createClientWorkspace(
    agencyTeamId: string,
    input: CreateClientWorkspaceInput,
  ): Promise<AgencyClientWorkspaceRecord> {
    const cleanTeamId = assertNonEmptyTeamId(agencyTeamId);

    if (
      typeof input.clientName !== "string" ||
      input.clientName.trim().length === 0 ||
      input.clientName.trim().length > 120
    ) {
      throw new AgencyPortalError(
        400,
        "INVALID_INPUT",
        "Client name is required and must be 120 characters or fewer.",
      );
    }

    const clientName = input.clientName.trim();
    const slug = validateWorkspaceSlug(input.slug);
    const brandColor = validateColor(input.brandColor, null);
    const customLogoUrl = validateHttpsUrl(input.customLogoUrl);
    const active = input.active !== undefined ? Boolean(input.active) : true;

    const existing = await this.repository.findWorkspaceBySlug(
      cleanTeamId,
      slug,
    );
    if (existing !== null) {
      throw new AgencyPortalError(
        409,
        "WORKSPACE_SLUG_CONFLICT",
        `Workspace slug "${slug}" already exists for this agency.`,
      );
    }

    try {
      return await this.repository.createWorkspace({
        agencyTeamId: cleanTeamId,
        clientName,
        slug,
        brandColor,
        customLogoUrl,
        active,
      });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new AgencyPortalError(
          409,
          "WORKSPACE_SLUG_CONFLICT",
          `Workspace slug "${slug}" already exists for this agency.`,
        );
      }
      throw error;
    }
  }
}
