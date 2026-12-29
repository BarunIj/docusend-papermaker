import { z } from "zod";
import type {
  McpApprovalStatus,
  McpToolName,
  McpToolSchemaDescriptor,
} from "./types";

export const MCP_TOOL_NAMES = [
  "document.read",
  "document.export",
  "dataroom.grant_access",
  "envelope.send",
  "audit.query",
] as const;

export const MCP_APPROVAL_STATUSES = [
  "PENDING_APPROVAL",
  "APPROVED",
  "REJECTED",
  "EXECUTED",
] as const;

export const MCP_APPROVAL_ACTIONS = ["APPROVE", "REJECT", "EXECUTE"] as const;

export const mcpToolNameSchema = z.enum(MCP_TOOL_NAMES);
export const mcpApprovalStatusSchema = z.enum(MCP_APPROVAL_STATUSES);
export const mcpApprovalActionSchema = z.enum(MCP_APPROVAL_ACTIONS);

export const mcpCapabilityTokenSchema = z
  .string()
  .trim()
  .min(32, "Capability token must be at least 32 characters.")
  .max(4096, "Capability token exceeds maximum length.")
  .regex(
    /^[A-Za-z0-9_-]+\.[a-f0-9]{64}$/,
    "Capability token must follow <base64url-payload>.<hmac-sha256-hex> format.",
  );

export const toolArgsSchemas: Record<
  McpToolName,
  z.ZodObject<z.ZodRawShape>
> = {
  "document.read": z
    .object({
      documentId: z.string().trim().min(1).max(128),
      includeMetadata: z.boolean().optional(),
      pageRange: z
        .object({
          start: z.number().int().min(1),
          end: z.number().int().min(1),
        })
        .optional(),
    })
    .strict(),
  "document.export": z
    .object({
      documentId: z.string().trim().min(1).max(128),
      format: z.enum(["pdf", "pdfa", "zip"]),
      watermark: z.boolean().default(true),
    })
    .strict(),
  "dataroom.grant_access": z
    .object({
      dataroomId: z.string().trim().min(1).max(128),
      recipientEmail: z.string().trim().email().max(254),
      permission: z.enum(["VIEW", "DOWNLOAD", "UPLOAD"]),
      expiresInHours: z.number().int().min(1).max(720).default(24),
    })
    .strict(),
  "envelope.send": z
    .object({
      envelopeId: z.string().trim().min(1).max(128),
      recipientEmails: z.array(z.string().trim().email()).min(1).max(20),
      message: z.string().trim().max(1000).optional(),
    })
    .strict(),
  "audit.query": z
    .object({
      fromIso: z.string().datetime(),
      toIso: z.string().datetime(),
      eventTypes: z.array(z.string().trim().min(1).max(128)).max(25).optional(),
      limit: z.number().int().min(1).max(200).default(50),
    })
    .strict(),
};

export const MCP_TOOL_SCHEMA_REGISTRY: ReadonlyArray<McpToolSchemaDescriptor> =
  [
    {
      name: "document.read",
      version: "1.0.0",
      description: "Read a scoped document or page range with audit tracking.",
      requiresHumanApproval: true,
      requiredScopes: ["mcp:document:read"],
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["documentId"],
        properties: {
          documentId: { type: "string", minLength: 1, maxLength: 128 },
          includeMetadata: { type: "boolean" },
          pageRange: {
            type: "object",
            required: ["start", "end"],
            properties: {
              start: { type: "integer", minimum: 1 },
              end: { type: "integer", minimum: 1 },
            },
          },
        },
      },
    },
    {
      name: "document.export",
      version: "1.0.0",
      description:
        "Export a document bundle with mandatory watermark controls.",
      requiresHumanApproval: true,
      requiredScopes: ["mcp:document:export"],
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["documentId", "format"],
        properties: {
          documentId: { type: "string", minLength: 1, maxLength: 128 },
          format: { type: "string", enum: ["pdf", "pdfa", "zip"] },
          watermark: { type: "boolean", default: true },
        },
      },
    },
    {
      name: "dataroom.grant_access",
      version: "1.0.0",
      description: "Grant time-bounded recipient access to a dataroom.",
      requiresHumanApproval: true,
      requiredScopes: ["mcp:dataroom:write"],
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["dataroomId", "recipientEmail", "permission"],
        properties: {
          dataroomId: { type: "string", minLength: 1, maxLength: 128 },
          recipientEmail: { type: "string", format: "email" },
          permission: { type: "string", enum: ["VIEW", "DOWNLOAD", "UPLOAD"] },
          expiresInHours: { type: "integer", minimum: 1, maximum: 720 },
        },
      },
    },
    {
      name: "envelope.send",
      version: "1.0.0",
      description:
        "Dispatch a signature envelope after human-in-the-loop approval.",
      requiresHumanApproval: true,
      requiredScopes: ["mcp:envelope:send"],
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["envelopeId", "recipientEmails"],
        properties: {
          envelopeId: { type: "string", minLength: 1, maxLength: 128 },
          recipientEmails: {
            type: "array",
            minItems: 1,
            maxItems: 20,
            items: { type: "string", format: "email" },
          },
          message: { type: "string", maxLength: 1000 },
        },
      },
    },
    {
      name: "audit.query",
      version: "1.0.0",
      description:
        "Query immutable team audit records for a bounded time window.",
      requiresHumanApproval: true,
      requiredScopes: ["mcp:audit:read"],
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["fromIso", "toIso"],
        properties: {
          fromIso: { type: "string", format: "date-time" },
          toIso: { type: "string", format: "date-time" },
          eventTypes: { type: "array", items: { type: "string" } },
          limit: { type: "integer", minimum: 1, maximum: 200 },
        },
      },
    },
  ];

export const createMcpInvocationSchema = z
  .object({
    teamId: z.string().trim().min(1, "teamId is required.").max(128),
    idempotencyKey: z
      .string()
      .trim()
      .min(8, "idempotencyKey must be at least 8 characters.")
      .max(128),
    toolName: mcpToolNameSchema,
    args: z.record(z.string(), z.unknown()),
    capabilityToken: mcpCapabilityTokenSchema,
    reason: z.string().trim().min(1).max(500).optional(),
  })
  .strict();

export const transitionMcpApprovalSchema = z
  .object({
    teamId: z.string().trim().min(1, "teamId is required.").max(128),
    id: z.string().trim().min(1, "id is required.").max(128),
    expectedVersion: z.number().int().min(1, "expectedVersion must be >= 1."),
    action: mcpApprovalActionSchema,
    reviewerNote: z.string().trim().max(500).optional(),
  })
  .strict();

export const deleteMcpInvocationSchema = z
  .object({
    teamId: z.string().trim().min(1, "teamId is required.").max(128),
    id: z.string().trim().min(1, "id is required.").max(128),
    expectedVersion: z.number().int().min(1).optional(),
  })
  .strict();

export const listMcpInvocationsQuerySchema = z
  .object({
    teamId: z.string().trim().min(1, "teamId is required.").max(128),
    status: mcpApprovalStatusSchema.optional(),
    toolName: mcpToolNameSchema.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();

export const capabilityTokenClaimsSchema = z
  .object({
    teamId: z.string().trim().min(1).max(128),
    sub: z.string().trim().min(1).max(128),
    allowedTools: z.array(mcpToolNameSchema).min(1),
    scopes: z.array(z.string().trim().min(1).max(128)).min(1),
    iat: z.number().int().positive(),
    exp: z.number().int().positive(),
    jti: z.string().trim().min(4).max(128),
  })
  .strict();

export function validateToolArguments(
  toolName: McpToolName,
  args: Record<string, unknown>,
): Record<string, unknown> {
  const schema = toolArgsSchemas[toolName];
  return schema.parse(args) as Record<string, unknown>;
}

export function getToolDescriptor(
  toolName: McpToolName,
): McpToolSchemaDescriptor {
  const descriptor = MCP_TOOL_SCHEMA_REGISTRY.find((t) => t.name === toolName);
  if (!descriptor) {
    throw new Error(`Unknown MCP tool: ${toolName}`);
  }
  return descriptor;
}

export function resolveNextApprovalStatus(
  current: McpApprovalStatus,
  action: "APPROVE" | "REJECT" | "EXECUTE",
): McpApprovalStatus | null {
  if (current === "PENDING_APPROVAL") {
    if (action === "APPROVE") return "APPROVED";
    if (action === "REJECT") return "REJECTED";
    return null;
  }
  if (current === "APPROVED" && action === "EXECUTE") {
    return "EXECUTED";
  }
  return null;
}
