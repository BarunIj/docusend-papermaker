import { z } from "zod";

export const VDR_MCP_FEATURE_ID = "R35-F71";

export const McpSessionStatusSchema = z.enum([
  "ACTIVE",
  "SUSPENDED",
  "REVOKED",
]);
export type McpSessionStatus = z.infer<typeof McpSessionStatusSchema>;

export const AllowedMcpToolSchema = z.enum([
  "list_documents",
  "read_cited_excerpt",
  "log_diligence_question",
  "search_index",
]);
export type AllowedMcpTool = z.infer<typeof AllowedMcpToolSchema>;

export const CreateMcpSessionSchema = z.object({
  dataroomId: z.string().trim().min(1).max(128),
  agentName: z.string().trim().min(1).max(120),
  oauthScope: z
    .string()
    .trim()
    .min(1)
    .max(256)
    .refine(
      (s) => !s.includes("*") && !/\badmin:write\b/i.test(s),
      "Wildcard or privileged admin:write OAuth scopes are forbidden for MCP agents.",
    ),
  rebacSubject: z.string().trim().min(1).max(128),
  allowedTools: z.array(AllowedMcpToolSchema).min(1).max(10),
  strictPromptSandbox: z.boolean().default(true),
  idempotencyKey: z.string().trim().min(1).max(128).optional(),
});
export type CreateMcpSessionInput = z.infer<typeof CreateMcpSessionSchema>;

export const PatchMcpSessionSchema = z.object({
  id: z.string().trim().min(1).max(128),
  expectedVersion: z.number().int().min(1),
  action: z.enum(["INVOKE_TOOL", "REVOKE_SESSION", "UPDATE_TOOLS"]),
  toolName: AllowedMcpToolSchema.optional(),
  documentExcerpt: z.string().max(100_000).optional(),
  allowedTools: z.array(AllowedMcpToolSchema).min(1).max(10).optional(),
});
export type PatchMcpSessionInput = z.infer<typeof PatchMcpSessionSchema>;

export const DeleteMcpSessionSchema = z.object({
  id: z.string().trim().min(1).max(128),
});

export const ListMcpSessionQuerySchema = z.object({
  status: McpSessionStatusSchema.optional(),
  dataroomId: z.string().trim().min(1).max(128).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export interface VdrMcpSessionRecord {
  id: string;
  teamId: string;
  dataroomId: string;
  agentName: string;
  oauthScope: string;
  rebacSubject: string;
  status: McpSessionStatus;
  allowedToolsJson: AllowedMcpTool[];
  sandboxPolicyJson: Record<string, unknown>;
  attestationSigHex: string;
  lastToolCallAt: string | null;
  idempotencyKey: string | null;
  version: number;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface VdrMcpUsageEventRecord {
  id: string;
  teamId: string;
  sessionId: string | null;
  actorId: string;
  eventType: string;
  units: number;
  idempotencyKey: string;
  eventHash: string;
  metadataJson: Record<string, unknown>;
  createdAt: string;
}

export class VdrMcpError extends Error {
  readonly code: string;
  readonly httpStatus: number;
  readonly details?: Record<string, unknown>;

  constructor(
    code: string,
    message: string,
    httpStatus: number,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "VdrMcpError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }
}
