import {
  computePayloadHash,
  decryptSecret,
  encryptSecret,
  signWebhookPayload,
} from "./crypto";
import {
  type CrmSyncRepository,
  PrismaCrmSyncRepository,
} from "./prisma-repository";
import {
  type ConnectProviderInput,
  type CrmConnectionPublic,
  type CrmConnectionRecord,
  type CrmEventType,
  type CrmFieldMapping,
  type CrmProvider,
  CrmSyncError,
  type CrmSyncEventInput,
  type CrmWebhookEndpointPublic,
  type CrmWebhookEndpointRecord,
  type DispatchEventResult,
  type RegisterWebhookEndpointInput,
  type StandardizedCrmPayload,
  type WebhookDispatchOutcome,
  type WebhookHttpRequest,
  type WebhookHttpResponse,
  type WebhookHttpTransport,
  isCrmEventType,
  isCrmProvider,
} from "./types";

const ALLOWED_PROVIDER_SCOPES: Record<CrmProvider, ReadonlySet<string>> = {
  HUBSPOT: new Set([
    "oauth",
    "timeline",
    "crm.objects.contacts.read",
    "crm.objects.contacts.write",
    "crm.objects.deals.read",
    "crm.objects.deals.write",
    "crm.objects.companies.read",
    "crm.objects.companies.write",
  ]),
  PIPEDRIVE: new Set([
    "base",
    "deals:read",
    "deals:full",
    "contacts:read",
    "contacts:full",
    "activities:read",
    "activities:full",
    "webhooks:full",
  ]),
};

const FORBIDDEN_MAPPING_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

async function defaultHttpTransport(
  req: WebhookHttpRequest,
): Promise<WebhookHttpResponse> {
  const response = await fetch(req.url, {
    method: req.method,
    headers: req.headers,
    body: req.body,
  });
  const bodyText = await response.text();
  return {
    ok: response.ok,
    status: response.status,
    bodyText,
  };
}

function assertTeamId(teamId: string): void {
  if (typeof teamId !== "string" || teamId.trim().length === 0) {
    throw new CrmSyncError(400, "INVALID_TEAM_ID", "Team ID is required.");
  }
}

function isPrivateOrLocalHostname(rawHostname: string): boolean {
  const hostname = rawHostname.toLowerCase().replace(/^\[|\]$/g, "");

  if (
    hostname === "localhost" ||
    hostname === "0.0.0.0" ||
    hostname === "::1" ||
    hostname === "::" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    hostname.endsWith(".localdomain")
  ) {
    return true;
  }

  // IPv6 ULA (fc00::/7) and link-local (fe80::/10) and IPv4-mapped loopback
  if (
    hostname.startsWith("fc") ||
    hostname.startsWith("fd") ||
    hostname.startsWith("fe8") ||
    hostname.startsWith("fe9") ||
    hostname.startsWith("fea") ||
    hostname.startsWith("feb") ||
    hostname.startsWith("::ffff:127.") ||
    hostname.startsWith("::ffff:10.") ||
    hostname.startsWith("::ffff:192.168.") ||
    hostname.startsWith("::ffff:169.254.")
  ) {
    return true;
  }

  // IPv4 private / loopback / link-local ranges
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(
    hostname,
  );
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    const c = Number(ipv4Match[3]);
    const d = Number(ipv4Match[4]);
    if (a > 255 || b > 255 || c > 255 || d > 255) {
      return true;
    }
    if (a === 0 || a === 10 || a === 127) {
      return true;
    }
    if (a === 169 && b === 254) {
      return true;
    }
    if (a === 192 && b === 168) {
      return true;
    }
    if (a === 172 && b >= 16 && b <= 31) {
      return true;
    }
    if (a === 100 && b >= 64 && b <= 127) {
      return true;
    }
  }

  return false;
}

export function validateWebhookTargetUrl(targetUrl: string): string {
  if (typeof targetUrl !== "string" || targetUrl.trim().length === 0) {
    throw new CrmSyncError(
      400,
      "INVALID_WEBHOOK_URL",
      "Webhook target URL is required.",
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(targetUrl.trim());
  } catch {
    throw new CrmSyncError(
      400,
      "INVALID_WEBHOOK_URL",
      "Webhook target URL is not a valid URL.",
    );
  }

  if (parsed.protocol !== "https:") {
    throw new CrmSyncError(
      400,
      "INSECURE_WEBHOOK_URL",
      "Webhook target URL must use HTTPS.",
    );
  }

  if (parsed.username || parsed.password) {
    throw new CrmSyncError(
      400,
      "INVALID_WEBHOOK_URL",
      "Webhook target URL must not include embedded credentials.",
    );
  }

  if (isPrivateOrLocalHostname(parsed.hostname)) {
    throw new CrmSyncError(
      400,
      "SSRF_BLOCKED_HOST",
      "Webhook target URL cannot target localhost or private network addresses.",
    );
  }

  return parsed.toString();
}

function validateScopes(provider: CrmProvider, scopes: string[]): string[] {
  if (!Array.isArray(scopes) || scopes.length === 0) {
    throw new CrmSyncError(
      400,
      "INVALID_SCOPES",
      "At least one OAuth scope is required.",
    );
  }

  const allowed = ALLOWED_PROVIDER_SCOPES[provider];
  const normalized = Array.from(
    new Set(scopes.map((s) => (typeof s === "string" ? s.trim() : ""))),
  ).filter((s) => s.length > 0);

  if (normalized.length === 0) {
    throw new CrmSyncError(
      400,
      "INVALID_SCOPES",
      "At least one valid OAuth scope is required.",
    );
  }

  for (const scope of normalized) {
    if (!allowed.has(scope)) {
      throw new CrmSyncError(
        400,
        "UNSUPPORTED_SCOPE",
        `Scope "${scope}" is not supported for provider ${provider}.`,
      );
    }
  }

  return normalized;
}

function validateFieldMapping(fieldMapping?: CrmFieldMapping): CrmFieldMapping {
  if (fieldMapping === undefined) {
    return {};
  }
  if (
    typeof fieldMapping !== "object" ||
    fieldMapping === null ||
    Array.isArray(fieldMapping)
  ) {
    throw new CrmSyncError(
      400,
      "INVALID_FIELD_MAPPING",
      "Field mapping must be a key-value object.",
    );
  }

  const entries = Object.entries(fieldMapping);
  if (entries.length > 50) {
    throw new CrmSyncError(
      400,
      "INVALID_FIELD_MAPPING",
      "Field mapping cannot exceed 50 entries.",
    );
  }

  const sanitized: CrmFieldMapping = {};
  for (const [key, value] of entries) {
    if (
      FORBIDDEN_MAPPING_KEYS.has(key) ||
      key.trim().length === 0 ||
      typeof value !== "string" ||
      value.trim().length === 0
    ) {
      throw new CrmSyncError(
        400,
        "INVALID_FIELD_MAPPING",
        `Invalid field mapping entry for key "${key}".`,
      );
    }
    sanitized[key.trim()] = value.trim();
  }

  return sanitized;
}

function parseFieldMappingJson(raw: string): CrmFieldMapping {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed)
    ) {
      const result: CrmFieldMapping = {};
      for (const [key, val] of Object.entries(parsed)) {
        if (!FORBIDDEN_MAPPING_KEYS.has(key) && typeof val === "string") {
          result[key] = val;
        }
      }
      return result;
    }
  } catch {
    return {};
  }
  return {};
}

function parseEventsJson(raw: string): CrmEventType[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter(isCrmEventType);
    }
  } catch {
    return [];
  }
  return [];
}

function toPublicConnection(record: CrmConnectionRecord): CrmConnectionPublic {
  return {
    id: record.id,
    teamId: record.teamId,
    provider: record.provider,
    scopes: record.scopes
      .split(/\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0),
    status: record.status,
    fieldMapping: parseFieldMappingJson(record.fieldMappingJson),
    version: record.version,
    hasRefreshToken: Boolean(
      record.encryptedRefreshToken && record.encryptedRefreshToken.length > 0,
    ),
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

function toPublicWebhook(
  record: CrmWebhookEndpointRecord,
): CrmWebhookEndpointPublic {
  return {
    id: record.id,
    teamId: record.teamId,
    targetUrl: record.targetUrl,
    events: parseEventsJson(record.eventsJson),
    active: record.active,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

function applyFieldMapping(
  baseFields: Record<string, unknown>,
  mapping: CrmFieldMapping,
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...baseFields };
  for (const [sourceKey, targetKey] of Object.entries(mapping)) {
    if (sourceKey in baseFields && baseFields[sourceKey] !== undefined) {
      result[targetKey] = baseFields[sourceKey];
    }
  }
  return result;
}

export interface CrmSyncServiceOptions {
  repository?: CrmSyncRepository;
  encryptionKey?: string;
  transport?: WebhookHttpTransport;
}

export class CrmSyncService {
  private readonly repository: CrmSyncRepository;
  private readonly encryptionKey?: string;
  private readonly transport: WebhookHttpTransport;

  constructor(options: CrmSyncServiceOptions = {}) {
    this.repository = options.repository ?? new PrismaCrmSyncRepository();
    this.encryptionKey = options.encryptionKey;
    this.transport = options.transport ?? defaultHttpTransport;
  }

  async listConnections(teamId: string): Promise<CrmConnectionPublic[]> {
    assertTeamId(teamId);
    const records = await this.repository.listConnections(teamId);
    return records.map(toPublicConnection);
  }

  async connectProvider(
    teamId: string,
    input: ConnectProviderInput,
  ): Promise<CrmConnectionPublic> {
    assertTeamId(teamId);

    if (!isCrmProvider(input.provider)) {
      throw new CrmSyncError(
        400,
        "INVALID_PROVIDER",
        'CRM provider must be "HUBSPOT" or "PIPEDRIVE".',
      );
    }

    if (
      typeof input.accessToken !== "string" ||
      input.accessToken.trim().length < 8
    ) {
      throw new CrmSyncError(
        400,
        "INVALID_ACCESS_TOKEN",
        "OAuth access token must be at least 8 characters.",
      );
    }

    const validatedScopes = validateScopes(input.provider, input.scopes);
    const validatedMapping = validateFieldMapping(input.fieldMapping);

    const encryptedAccessToken = encryptSecret(
      input.accessToken.trim(),
      this.encryptionKey,
    );
    const encryptedRefreshToken =
      typeof input.refreshToken === "string" &&
      input.refreshToken.trim().length > 0
        ? encryptSecret(input.refreshToken.trim(), this.encryptionKey)
        : null;

    const saved = await this.repository.upsertConnection({
      teamId,
      provider: input.provider,
      encryptedAccessToken,
      encryptedRefreshToken,
      scopes: validatedScopes.join(" "),
      status: "ACTIVE",
      fieldMappingJson: JSON.stringify(validatedMapping),
    });

    return toPublicConnection(saved);
  }

  async revokeConnection(
    teamId: string,
    provider: CrmProvider,
  ): Promise<CrmConnectionPublic> {
    assertTeamId(teamId);
    if (!isCrmProvider(provider)) {
      throw new CrmSyncError(
        400,
        "INVALID_PROVIDER",
        'CRM provider must be "HUBSPOT" or "PIPEDRIVE".',
      );
    }

    const revoked = await this.repository.revokeConnection(teamId, provider);
    if (!revoked) {
      throw new CrmSyncError(
        404,
        "CONNECTION_NOT_FOUND",
        `No ${provider} connection found for team.`,
      );
    }

    return toPublicConnection(revoked);
  }

  async listWebhookEndpoints(
    teamId: string,
  ): Promise<CrmWebhookEndpointPublic[]> {
    assertTeamId(teamId);
    const records = await this.repository.listWebhookEndpoints(teamId);
    return records.map(toPublicWebhook);
  }

  async registerWebhookEndpoint(
    teamId: string,
    input: RegisterWebhookEndpointInput,
  ): Promise<CrmWebhookEndpointPublic> {
    assertTeamId(teamId);

    const validatedUrl = validateWebhookTargetUrl(input.targetUrl);

    if (
      typeof input.signingSecret !== "string" ||
      input.signingSecret.trim().length < 16
    ) {
      throw new CrmSyncError(
        400,
        "INVALID_SIGNING_SECRET",
        "Webhook signing secret must be at least 16 characters.",
      );
    }

    if (!Array.isArray(input.events) || input.events.length === 0) {
      throw new CrmSyncError(
        400,
        "INVALID_EVENTS",
        "At least one CRM event type is required.",
      );
    }

    const validEvents: CrmEventType[] = [];
    for (const evt of input.events) {
      if (!isCrmEventType(evt)) {
        throw new CrmSyncError(
          400,
          "UNSUPPORTED_EVENT_TYPE",
          `Unsupported CRM event type: "${String(evt)}".`,
        );
      }
      if (!validEvents.includes(evt)) {
        validEvents.push(evt);
      }
    }

    const signingSecretEnc = encryptSecret(
      input.signingSecret.trim(),
      this.encryptionKey,
    );

    const created = await this.repository.createWebhookEndpoint({
      teamId,
      targetUrl: validatedUrl,
      signingSecretEnc,
      eventsJson: JSON.stringify(validEvents),
      active: input.active !== false,
    });

    return toPublicWebhook(created);
  }

  async dispatchEvent(
    teamId: string,
    event: CrmSyncEventInput,
  ): Promise<DispatchEventResult> {
    assertTeamId(teamId);

    if (
      typeof event.eventId !== "string" ||
      event.eventId.trim().length === 0
    ) {
      throw new CrmSyncError(400, "INVALID_EVENT_ID", "eventId is required.");
    }

    if (!isCrmEventType(event.eventType)) {
      throw new CrmSyncError(
        400,
        "UNSUPPORTED_EVENT_TYPE",
        `Unsupported CRM event type: "${String(event.eventType)}".`,
      );
    }

    const [connections, endpoints] = await Promise.all([
      this.repository.listConnections(teamId),
      this.repository.listWebhookEndpoints(teamId),
    ]);

    const hubspotConn = connections.find(
      (c) => c.provider === "HUBSPOT" && c.status === "ACTIVE",
    );
    const pipedriveConn = connections.find(
      (c) => c.provider === "PIPEDRIVE" && c.status === "ACTIVE",
    );

    const hubspotMapping = hubspotConn
      ? parseFieldMappingJson(hubspotConn.fieldMappingJson)
      : {};
    const pipedriveMapping = pipedriveConn
      ? parseFieldMappingJson(pipedriveConn.fieldMappingJson)
      : {};

    const occurredAt = event.occurredAt ?? new Date().toISOString();
    const baseData = {
      documentId: event.documentId ?? null,
      documentTitle: event.documentTitle ?? null,
      contactEmail: event.contactEmail ?? null,
      contactName: event.contactName ?? null,
      companyName: event.companyName ?? null,
      dealValueCents:
        typeof event.dealValueCents === "number" ? event.dealValueCents : null,
      currency: event.currency ?? null,
      metadata: event.metadata ?? {},
    };

    const hubspotObjectType: "deal" | "contact" | "engagement" =
      event.eventType === "payment.completed" ||
      event.eventType === "nda.signed"
        ? "deal"
        : event.eventType === "lead.hot"
          ? "contact"
          : "engagement";

    const pipedriveEntity: "deal" | "person" | "activity" =
      event.eventType === "payment.completed" ||
      event.eventType === "nda.signed"
        ? "deal"
        : event.eventType === "lead.hot"
          ? "person"
          : "activity";

    const payload: StandardizedCrmPayload = {
      schemaVersion: "1.0",
      eventId: event.eventId.trim(),
      eventType: event.eventType,
      teamId,
      occurredAt,
      data: baseData,
      providers: {
        hubspot: {
          objectType: hubspotObjectType,
          properties: applyFieldMapping(
            {
              docusend_event: event.eventType,
              document_id: baseData.documentId,
              document_title: baseData.documentTitle,
              email: baseData.contactEmail,
              contact_name: baseData.contactName,
              company: baseData.companyName,
              amount_cents: baseData.dealValueCents,
              currency: baseData.currency,
            },
            hubspotMapping,
          ),
        },
        pipedrive: {
          entity: pipedriveEntity,
          fields: applyFieldMapping(
            {
              event_type: event.eventType,
              document_id: baseData.documentId,
              title: baseData.documentTitle,
              person_email: baseData.contactEmail,
              person_name: baseData.contactName,
              org_name: baseData.companyName,
              value_cents: baseData.dealValueCents,
              currency: baseData.currency,
            },
            pipedriveMapping,
          ),
        },
        automation: {
          zapierEvent: event.eventType,
          makeEvent: event.eventType,
          flatFields: {
            event_id: event.eventId.trim(),
            event_type: event.eventType,
            team_id: teamId,
            occurred_at: occurredAt,
            document_id: baseData.documentId,
            document_title: baseData.documentTitle,
            contact_email: baseData.contactEmail,
            contact_name: baseData.contactName,
            company_name: baseData.companyName,
            deal_value_cents: baseData.dealValueCents,
            currency: baseData.currency,
          },
        },
      },
    };

    const payloadJson = JSON.stringify(payload);
    const payloadHash = computePayloadHash(payloadJson);

    const subscribedEndpoints = endpoints.filter(
      (ep) =>
        ep.active && parseEventsJson(ep.eventsJson).includes(event.eventType),
    );

    const outcomes: WebhookDispatchOutcome[] = [];

    for (const endpoint of subscribedEndpoints) {
      const idempotencyKey = `${teamId}:${endpoint.id}:${event.eventType}:${event.eventId.trim()}`;
      const existing =
        await this.repository.findDeliveryByIdempotencyKey(idempotencyKey);

      if (existing) {
        outcomes.push({
          endpointId: endpoint.id,
          targetUrl: endpoint.targetUrl,
          idempotencyKey,
          status: existing.status,
          httpStatus: existing.httpStatus,
          deduplicated: true,
          lastError: existing.lastError,
        });
        continue;
      }

      const signingSecret = decryptSecret(
        endpoint.signingSecretEnc,
        this.encryptionKey,
      );
      const signature = signWebhookPayload(payloadJson, signingSecret);

      let status: "DELIVERED" | "FAILED" = "FAILED";
      let httpStatus: number | null = null;
      let lastError: string | null = null;

      try {
        const response = await this.transport({
          url: endpoint.targetUrl,
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-docusend-signature": signature,
            "x-docusend-event": event.eventType,
            "x-docusend-delivery-id": idempotencyKey,
          },
          body: payloadJson,
        });

        httpStatus = response.status;
        if (response.ok && response.status >= 200 && response.status < 300) {
          status = "DELIVERED";
        } else {
          status = "FAILED";
          lastError = `HTTP ${response.status}${
            response.bodyText ? `: ${response.bodyText.slice(0, 200)}` : ""
          }`;
        }
      } catch (err) {
        status = "FAILED";
        httpStatus = null;
        lastError =
          err instanceof Error
            ? err.message
            : "Unknown webhook transport error";
      }

      await this.repository.createDeliveryAttempt({
        teamId,
        endpointId: endpoint.id,
        eventType: event.eventType,
        idempotencyKey,
        payloadHash,
        status,
        httpStatus,
        attemptCount: 1,
        lastError,
      });

      outcomes.push({
        endpointId: endpoint.id,
        targetUrl: endpoint.targetUrl,
        idempotencyKey,
        status,
        httpStatus,
        deduplicated: false,
        lastError,
      });
    }

    return {
      eventId: event.eventId.trim(),
      eventType: event.eventType,
      teamId,
      payloadHash,
      outcomes,
    };
  }
}
